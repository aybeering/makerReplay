import { initialProfile } from './makerQueue.mts';
import type { Ticket } from './makerQueue.mts';
import { checkInput } from './validation.mts';
import { admit, immediatePart } from './admission.mts';
import { buyReserve } from './taker.mts';
import type { Execution } from './taker.mts';
import { timeline } from './clock.mts';
import { ruleViolation } from './rules.mts';
import { BinaryBook } from './orderBook.mts';
import { MakerActivity } from './activity.mts';
import { fixedLatency } from './latency.mts';
import type { MakerLatency, RequestDelay } from './latency.mts';
import { ReplayWallet, Position, micro, notional, quantized, units } from './wallet.mts';
import type { Leg } from './wallet.mts';

import type { Audit, MakerAction, MakerInput, MakerMarket, MakerObservation, MakerRequestEvidence, MakerStrategy, Report } from './contracts.mts';
export type * from './contracts.mts';

type Post = Extract<MakerAction, {kind: 'place' | 'take'}>;
type Order = { post: Post; delays: ReturnType<MakerLatency['order']>; ackAt: number;
  index: number; lastReportAt: number; venue?: Ticket; noticedQty: number; matchedQty: number; aggressiveQty: number; aggressiveCost: number;
  reserved: number; cancelSent: boolean; closed: boolean };
type Op = { action: Extract<MakerAction, {kind: 'split' | 'merge'}>; market: string; reservedFee: number };
const validQty = (v: number) => Number.isFinite(v) && v > 0 && quantized(v, 1e6);
function knownRules({id,tokens,openMs,endMs,tickSize,minSize,quoteFromMs,slug,depthLeg,takerFeeRate,takerFeeExponent,minBuyUsd}: MakerMarket) {
  return Object.freeze({id,openMs,endMs,tickSize,minSize,quoteFromMs,slug,depthLeg,takerFeeRate,takerFeeExponent,minBuyUsd,
    tokens:Object.freeze([...tokens] as [string,string])});
}
function requestTimes(sent: number, sampled: RequestDelay, source: string, observed?: MakerRequestEvidence) {
  if (observed?.ackAt === null) return { effectiveAt: Infinity, ackAt: Infinity, audit: { effectiveAt: null, ackAt: null, timingSource: 'unanswered' } };
  const effectiveAt = observed ? observed.effectiveAt ?? observed.ackAt : sent + sampled.effectiveMs;
  const ackAt = observed ? observed.ackAt : sent + sampled.ackMs;
  if (!(effectiveAt >= sent && ackAt >= effectiveAt && Number.isFinite(ackAt))) throw Error('Venue effect must fall between dispatch and acknowledgement');
  const timingSource = observed ? (observed.effectiveAt === undefined ? 'recordedAckBound' : 'recordedVenueTime') : source === 'fixed' ? 'fixed' : 'sampled';
  return { effectiveAt, ackAt, audit: { effectiveAt, ackAt, timingSource, ...(!observed && sampled.draw && { draw: sampled.draw }) } };
}

export interface ReplayOptions {
  cashUsd: number; markets: MakerMarket[]; inputs: readonly MakerInput[];
  latency?: MakerLatency; until?: number; strategy?: MakerStrategy;
  /** Enable only for hypothetical merges; by default chain requests wait for an explicit receipt. */
  modelMergeReceipts?: boolean;
  /** Same external order reflected on both native books: charge the larger depth instead of their sum. */
  mirroredDepth?: boolean;
  queueAheadFraction?: number;
  cancelCreditFraction?: number;
  takerDepthFraction?: number;
  maxBookAgeMs?: number;
  maxRestingGapMs?: number;
  /** Model operations and winning-share credits only on hypothetical paths. */
  operations?: { splitMs: number; splitFeeUsd: number; mergeFeeUsd: number };
  redemptionMs?: number;
  /** With no explicit cutoff, drain pending notices and settlement after the last input. */
  drain?: boolean;
}

/** Frozen inputs and profile determine the entire run. Only local observations can call a strategy.
 * Ties: public exchange events, expiry, venue commands, private notices, local inputs. */
export function replayMaker(options: ReplayOptions) {
  return replayWithFeeds(options,[]);
}

export type CrossingPolicy = 'strict' | 'samePrice' | 'throughVolume';

/** A new feed cannot have work earlier than its lower bound on either clock. */
export function replayWithFeeds(options: ReplayOptions, feeds: {fromMs:number; load():MakerInput[]}[],
                                policy: CrossingPolicy = 'strict') {
  if (!Number.isFinite(options.cashUsd) || options.cashUsd < 0) throw Error('Opening cash must be finite and nonnegative');
  if (!options.markets.length || new Set(options.markets.map(m => m.id)).size !== options.markets.length) throw Error('Specify unique markets');
  if (options.until !== undefined && !Number.isFinite(options.until)) throw Error('Invalid replay end time');
  if (options.strategy && options.inputs.some(e => e.kind === 'command')) throw Error('Choose captured intents or a strategy for this replay');
  for (const ratio of [options.queueAheadFraction, options.cancelCreditFraction, options.takerDepthFraction])
    if (ratio !== undefined && !(ratio >= 0 && ratio <= 1)) throw Error('Expected a fraction in [0,1]');
  for (const n of [options.maxBookAgeMs, options.maxRestingGapMs, options.redemptionMs, ...Object.values(options.operations ?? {})])
    if (n !== undefined && (!Number.isFinite(n) || n < 0)) throw Error('Invalid delay or operation cost');
  if (options.operations && options.inputs.some(i => i.kind === 'chainReceipt') ||
      options.redemptionMs !== undefined && options.inputs.some(i => i.kind === 'payout'))
    throw Error('Choose modeled or recorded receipts, not both');
  const profile = { ...initialProfile, aheadFraction: options.queueAheadFraction ?? 1,
    cancelCreditFraction: options.cancelCreditFraction ?? 0 };
  const wallet = new ReplayWallet(options.cashUsd);
  const latency = options.latency ?? fixedLatency();
  const markets = new Map(options.markets.map(spec => [spec.id, {
    spec: { ...spec }, book: new BinaryBook(spec.tokens, options.mirroredDepth, profile, spec.depthLeg),
    local: options.strategy ? new BinaryBook(spec.tokens, true, initialProfile, spec.depthLeg) : undefined,
    localTimes: new Map<string, number>(), ruleAt: -Infinity, redeemable: false,
    pos: new Position(), issues: new Set<string>(), assumptions: new Set<string>(),
    known: knownRules(spec), requestedQuote:false, requestedOperation:false,
    orders: new Map<string, Order>(), hadFullBook: false, unmined: 0,
    activity: latency.activityOptions ? new MakerActivity(spec.tokens, latency.activityOptions, spec.depthLeg) : undefined,
    payouts: new Map<string, Extract<MakerInput, {kind: 'payout'}>>(),
    crossCheckedAt: -Infinity, crossedOrders: new Set<string>(), lastFeedAt: -Infinity,
  }]));
  type Market = NonNullable<ReturnType<typeof markets.get>>;
  const audit: Audit[] = [], commands: MakerInput[] = [];
  const globallyUsed = new Set<string>(), receipts = new Set<string>(), chain = new Map<string, Op>();
  const receiptEvidence = new Map<string,string>();
  let orderIndex = 0, fillIndex = 0, mergeIndex = 0, decisionCount = 0, decisionTime = -Infinity;
  const { stage, later, run } = timeline();
  const until = options.until ?? (options.drain ? Infinity : options.inputs.reduce((last, e) => Math.max(last, e.at), -Infinity));
  const recorded = (market: Market, at: number, kind: string, fields: Record<string, unknown> = {}) => {
    const row: Audit = { ...fields, kind, market: market.spec.id, at, availableUsd: units(wallet.cash - wallet.reservedCash) };
    audit.push(row);
    return row;
  };
  function checkSilence(market:Market,at:number) {
    const limit=options.maxRestingGapMs;
    if (limit===undefined || at-market.lastFeedAt<=limit || market.issues.has('restingFeedGap')) return;
    for (const order of market.orders.values()) {
      if (order.venue?.status!=='resting') continue;
      const from=Math.max(order.venue.arrivedAt!,market.lastFeedAt);
      if (at-from<=limit) continue;
      market.issues.add('restingFeedGap');
      recorded(market,at,'restingFeedGap',{id:order.post.id,from,gapMs:at-from});
    }
  }
  function observe(market: Market, observation: MakerObservation) {
    if (!options.strategy) return;
    const at = observation.at;
    const snapshot = () => market.local?.ready ? structuredClone(market.local.queue.snapshot(market.spec.tokens[0])) : null;
    for (const decision of options.strategy(structuredClone(observation), () => wallet.view(market.pos), market.known, snapshot) ?? []) {
      if (!(Number.isFinite(decision.afterMs) && decision.afterMs >= 0)) throw Error('Specify a nonnegative observation-to-intent delay');
      if (at !== decisionTime) { decisionTime = at; decisionCount = 0; }
      if (++decisionCount > 10_000) throw Error('More than 10,000 decisions at one timestamp. Check for a callback loop');
      const action = structuredClone(decision.action);
      checkInput({ kind: 'command', at, market: market.spec.id, action }, market.spec);
      const sentAt = at + decision.afterMs;
      const send = () => submit(market, sentAt, action, undefined, at);
      if (!decision.afterMs) send(); else later(at + decision.afterMs, 4, send);
    }
  }
  function notice(market: Market, at: number, report: Report) {
    const row = { market: market.spec.id, at, ...report };
    audit.push({ ...row, availableUsd: units(wallet.cash - wallet.reservedCash) });
    observe(market, row);
  }
  function applyPayouts(market: Market, at: number) {
    const winner = market.pos.winner;
    if (winner === undefined) return;
    if (market.redeemable && market.pos.free(winner) > 0) {
      const qty = market.pos.free(winner);
      market.pos.redeemed += qty;
      market.pos.mined[winner] -= qty;
      wallet.cash += qty;
      notice(market, at, { kind: 'credit', receipt: 'auto/' + market.spec.id + '/' + market.pos.redeemed,
        cashUsd: units(qty), feeUsd: 0, source: 'payout' });
    }
    for (const [id, payout] of market.payouts) {
      const qty = micro(payout.shares);
      if (qty > market.pos.free(winner)) continue;
      market.payouts.delete(id); receipts.add(id);
      market.pos.redeemed += qty; market.pos.mined[winner] -= qty;
      market.pos.fees += micro(payout.feeUsd); wallet.cash += qty - micro(payout.feeUsd);
      notice(market, at, { kind: 'credit', receipt: id, cashUsd: payout.cashUsd, feeUsd: payout.feeUsd, source: 'payout' });
    }
  }
  function release(market: Market, order: Order) {
    if (order.closed) return;
    const { size, side, leg } = order.post;
    wallet.release(market.pos, side, leg, micro(size ?? 0) - order.noticedQty, order.reserved);
    order.reserved = 0;
    order.closed = true;
  }
  function reconcile(market: Market, order: Order, at: number) {
    // A cancel acknowledgement names an ID. Wait for the private terminal state for matched quantity.
    const lag = order.post.kind === 'take' ? 0 : latency.fill(order.index).noticeMs;
    const due = Math.max(at + lag, order.lastReportAt);
    later(due, 3, () => {
      if (order.closed) return;
      release(market, order);
      notice(market, due, { kind: 'orderClosed', id: order.post.id, matched: units(order.noticedQty) });
      applyPayouts(market, due);
    });
  }
  function fill(market: Market, order: Order, size: number, exchangeAt: number, receivedAt: number,
                evidence: string, execution?: Execution, through = false) {
    const post = order.post, qty = micro(size), delay = latency.fill(fillIndex++);
    if (!qty) return;
    if (!(delay.noticeMs >= 0 && delay.minedAfterNoticeMs >= 0)) throw Error('Fill notices must follow matching');
    const reportAt = Math.max(receivedAt, exchangeAt + delay.noticeMs);
    const minedAt = reportAt + delay.minedAfterNoticeMs;
    const price = execution?.price ?? post.price, fee = execution?.fee ?? 0;
    const passive = order.matchedQty - order.aggressiveQty;
    const value = execution?.value ?? (notional(price, passive + qty) - notional(price, passive));
    const liquidity = execution ? 'taker' : 'maker';
    if (execution) { order.aggressiveQty += qty; order.aggressiveCost += value + fee; }
    order.matchedQty += qty;
    order.lastReportAt = Math.max(order.lastReportAt, reportAt);
    market.unmined++;
    recorded(market, exchangeAt, 'match', { id: post.id, evidence, leg: post.leg, side: post.side, liquidity, price,
      ...(through && { allocation:'throughVolume' }), size: units(qty), valueUsd: units(value), feeUsd: units(fee), ...(execution && { available: execution.available }), receivedAt, reportAt, minedAt });
    later(reportAt, 3, () => {
      order.noticedQty += qty;
      if (post.side === 'BUY') order.reserved -= value + fee;
      wallet.fill(market.pos, post.side, post.leg, qty, value, fee);
      if (post.kind === 'place' && order.noticedQty === micro(post.size)) release(market,order);
      notice(market, reportAt, { kind: 'fillNotice', id: post.id, leg: post.leg, side: post.side, liquidity,
        price, size: units(qty), feeUsd: units(fee), matchTimeMs: Math.floor(exchangeAt / 1000) * 1000 });
      later(minedAt, 3, () => {
        wallet.mined(market.pos, post.side, post.leg, qty, value, fee);
        market.unmined--;
        notice(market, minedAt, { kind: 'mined', id: post.id, size: units(qty), leg: post.leg });
        applyPayouts(market, minedAt);
      });
    });
    if (!execution && order.venue?.cancelledRemainder !== undefined) {
      recorded(market,exchangeAt,'remainderCancelled',{id:post.id,size:order.venue.cancelledRemainder});
      reconcile(market,order,exchangeAt);
    }
  }
  function chainReceipt(market: Market, at: number, operation: string, success: boolean, fee: number, receipt: string,
                        cashDeltaUsd?: number, shareDeltas?: [number, number]) {
    const op = chain.get(operation);
    if (receipts.has(receipt)) return;
    if (!op || op.market !== market.spec.id || !(Number.isFinite(fee) && fee >= 0)) {
      market.issues.add('unreconciledChainReceipt'); return;
    }
    const action = op.action, qty = micro(action.size);
    const expectedCash = action.kind === 'merge' ? qty : -qty;
    if (success ? (cashDeltaUsd === undefined || micro(cashDeltaUsd) !== expectedCash || shareDeltas?.length !== 2 ||
        shareDeltas.some(n => micro(n) !== -expectedCash)) :
        ((cashDeltaUsd ?? 0) !== 0 || shareDeltas?.some(n => n !== 0))) {
      market.issues.add('unverifiedChainTransfer');
      recorded(market, at, 'unverifiedChainTransfer', { id: operation, receipt, cashDeltaUsd, shareDeltas });
      return;
    }
    receipts.add(receipt); chain.delete(operation);
    wallet.reservedCash -= op.reservedFee;
    if (action.kind === 'merge') {
      if (success) wallet.merge(market.pos, qty);
      else for (const leg of [0,1] as const) market.pos.locked[leg] -= qty;
    } else {
      wallet.reservedCash -= qty;
      if (success) {
        wallet.cash -= qty;
        const up = notional(action.upBasis ?? 0.5, qty);
        for (const leg of [0,1] as const) {
          market.pos.mined[leg] += qty;
          market.pos.lots[leg].push({ qty, cost: leg === 0 ? up : qty - up });
        }
      }
    }
    wallet.cash -= micro(fee); market.pos.fees += micro(fee);
    if (options.drain && wallet.cash < wallet.reservedCash) market.issues.add('unfundedFee');
    notice(market, at, { kind: 'chainResult', id: operation, receipt, success, feeUsd: fee });
    applyPayouts(market, at);
  }
  function submit(market: Market, at: number, action: MakerAction, timing?: MakerRequestEvidence, decidedAt = at) {
    const id = action.id;
    const dispatch = (time: number) => ({ at: time, market: market.spec.id, id, slug: market.spec.slug,
      activity: market.issues.has('uncalibratedClock') || market.issues.has('inconsistentClockAnchors') ? undefined : market.activity?.before(time) });
    if (action.kind !== 'cancel' && globallyUsed.has(id)) throw Error('Duplicate action id: ' + id);
    recorded(market, at, 'dispatch', { id, action: action.kind, decidedAt, availableUsd: units(wallet.cash - wallet.reservedCash) });
    if (action.kind === 'cancel') {
      const order = market.orders.get(id);
      if (!order || order.closed || order.cancelSent || order.post.kind === 'take') {
        recorded(market, at, 'cancelSkipped', { id, reason: !order ? 'unknown' : order.closed ? 'closed' : 'notCancellable' });
        return;
      }
      order.cancelSent = true;
      const sentAt = timing ? at : Math.max(at, order.ackAt); // A recorded dispatch can use a precomputed order hash.
      commands.push({ kind: 'command', market: market.spec.id, at, action, timing });
      if (!Number.isFinite(sentAt)) { recorded(market, at, 'cancelAwaitingOrderId', {id}); return; }
      const intent = recorded(market, at, 'cancelIntent', { id, sentAt: null });
      const send = () => {
        if (!timing && order.closed) { intent.timingSource = 'closedBeforeDispatch'; return; }
        const sample = latency.cancel?.(order.index, dispatch(sentAt)) ?? order.delays.cancel;
        const { effectiveAt, ackAt, audit: times } = requestTimes(sentAt, sample, latency.source, timing);
        Object.assign(intent, { sentAt, ...times });
        if (!Number.isFinite(ackAt)) { market.issues.add('unconfirmedCancellation'); return; }
        const rejected = timing?.ackAt != null && timing.rejected;
        later(effectiveAt, 2, () => {
          if (rejected) return;
          checkSilence(market,effectiveAt);
          if (order.venue) market.book.cancel(id, effectiveAt);
          else if (timing) market.issues.add('cancelBeforeObservedAdmission');
        });
        later(ackAt, 3, () => {
          if (!order.venue || order.venue.status === 'rejected') { order.cancelSent = false; return; }
          if (rejected) { order.cancelSent = false; notice(market, ackAt, {kind:'cancelResult',id,status:'recordedRejection'}); return; }
          const stillLive = order.venue.status === 'resting';
          if (stillLive) order.cancelSent = false;
          const byRequest = order.venue.status === 'cancelled' && order.venue.cancelledRemainder === undefined;
          notice(market, ackAt, { kind: 'cancelResult', id, status: byRequest ? 'cancelled' : 'notCancelled' });
          if (!stillLive) reconcile(market, order, ackAt);
        });
      };
      if (sentAt === at) send(); else later(sentAt, 4, send);
      return;
    }
    globallyUsed.add(id);
    if (action.kind === 'split' || action.kind === 'merge') market.requestedOperation = true;
    else market.requestedQuote = true;
    commands.push({ kind: 'command', market: market.spec.id, at, action, timing });
    const reject = (reason: string) => later(at, 4, () => notice(market, at, { kind: 'localReject', id, reason }));
    if ((action.kind === 'place' || action.kind === 'take') && (at < (market.spec.quoteFromMs ?? market.spec.openMs) || at >= market.spec.endMs)) { reject('outsideMarket'); return; }
    const quantity = action.kind === 'take' ? action.amountUsd ?? action.size! : action.size;
    if (!validQty(quantity)) { reject('size'); return; }
    const qty = micro(quantity);
    if (action.kind === 'merge' || action.kind === 'split') {
      if (at >= market.spec.endMs && options.operations) { reject('outsideMarket'); return; }
      const fee = (action.kind === 'merge' ? options.operations?.mergeFeeUsd : options.operations?.splitFeeUsd) ?? 0;
      const reservedFee = micro(fee);
      if (reservedFee && wallet.cash - wallet.reservedCash < reservedFee) { reject('cash'); return; }
      if (action.kind === 'merge') {
        if (Math.min(market.pos.free(0), market.pos.free(1)) < qty) { reject('shares'); return; }
        for (const leg of [0,1] as const) market.pos.locked[leg] += qty;
      } else {
        const basis = action.upBasis ?? 0.5;
        if (!(basis >= 0 && basis <= 1)) { reject('splitBasis'); return; }
        if (wallet.cash - wallet.reservedCash < qty + reservedFee) { reject('cash'); return; }
        wallet.reservedCash += qty;
      }
      wallet.reservedCash += reservedFee;
      chain.set(id, { market: market.spec.id, action, reservedFee });
      recorded(market, at, 'chainRequested', { id, action: action.kind, size: action.size });
      if (options.operations || (action.kind === 'merge' && options.modelMergeReceipts)) {
        const due = at + (action.kind === 'merge' ? latency.merge(mergeIndex++) : options.operations!.splitMs);
        if (due < at) throw Error('Chain completion before dispatch');
        const cash = action.kind === 'merge' ? action.size : -action.size;
        later(due, 3, () => chainReceipt(market, due, id, true, fee, 'modeled:' + id, cash, [-cash, -cash]));
      }
      return;
    }
    if (!(action.price > 0 && action.price < 1) || (action.leg !== 0 && action.leg !== 1) ||
        (action.side !== 'BUY' && action.side !== 'SELL')) { reject('order'); return; }
    const immediate = immediatePart(action);
    if (immediate && market.spec.takerFeeRate === undefined)
      throw Error('Set takerFeeRate on market ' + market.spec.id + ' (explicit zero for fee-free trading)');
    const reserved = action.side === 'SELL' ? 0 : immediate
      ? buyReserve(immediate, market.spec.takerFeeRate!, market.spec.takerFeeExponent) : notional(action.price, qty);
    if (!wallet.lock(market.pos, action.side, action.leg, qty, reserved)) { reject(action.side === 'BUY' ? 'cash' : 'shares'); return; }
    const index = orderIndex++, delays = latency.order(index, dispatch(at));
    const { effectiveAt, ackAt, audit: times } = requestTimes(at, delays.place, latency.source, timing);
    const order: Order = { post: action, delays, ackAt, index, lastReportAt: at, noticedQty: 0, matchedQty: 0, aggressiveQty: 0, aggressiveCost: 0, reserved, cancelSent: false, closed: false };
    market.orders.set(id, order);
    recorded(market, at, 'placeIntent', { ...action, route: action.kind, reservedUsd: units(reserved), ...times });
    if (!Number.isFinite(ackAt)) { market.issues.add('unconfirmedPlacement'); return; }
    let status = 'expired';
    later(effectiveAt, 2, () => {
      const ageMs = market.book.age(effectiveAt);
      const arrival = recorded(market, effectiveAt, 'arrival', { id, ageMs, tickSize: market.spec.tickSize });
      const violation = ruleViolation(action, market.spec, effectiveAt);
      if (timing?.ackAt != null && timing.rejected) status = 'recordedRejection';
      else if (effectiveAt >= market.spec.endMs || order.closed) status = 'expired';
      else if (violation) status = violation;
      else if (ageMs === null) { status = 'bookUnknown'; market.issues.add(status); }
      else if (market.book.crossed) { status = 'crossedBook'; market.issues.add(status); }
      else if (ageMs > (options.maxBookAgeMs ?? Infinity)) { status = 'staleBook'; market.issues.add(status); }
      else {
        const result = admit(action,market.spec,market.book,effectiveAt,reserved,options.takerDepthFraction ?? 1);
        status = result.status;
        if (result.issue) market.issues.add(result.issue);
        order.venue = result.ticket;
        for (const exec of result.fills)
          fill(market, order, units(exec.quantity), effectiveAt, effectiveAt, 'arrivalDepth', exec);
        if (status === 'partial' && action.kind === 'place')
          recorded(market,effectiveAt,'remainderCancelled',{id,size:units(micro(action.size)-order.matchedQty)});
        if (status === 'resting' && action.kind === 'place' && action.expirationMs !== undefined && action.expirationMs - 60_000 < market.spec.endMs) {
          const expires = action.expirationMs - 60_000;
          later(expires, -1, () => {
            if (order.venue?.status !== 'resting') return;
            checkSilence(market,expires);
            market.book.cancel(id, expires);
            order.venue.status = 'expired';
            recorded(market, expires, 'orderExpired', { id });
            reconcile(market, order, expires);
          });
        }
      }
      if (timing?.ackAt != null && timing.rejected === false && !['resting','filled','partial'].includes(status))
        market.issues.add('admissionDisagreesWithBook');
      Object.assign(arrival, {status,ahead:order.venue?.queueAheadAtArrival ?? null});
    });
    later(ackAt, 3, () => {
      if (action.kind === 'place' && action.postOnly === false && action.side === 'BUY' && status === 'resting' && !order.closed) {
        const improvement = reserved - order.aggressiveCost - notional(action.price,micro(action.size)-order.aggressiveQty);
        if (improvement < 0 || improvement > order.reserved) throw Error('Insufficient order reservation');
        wallet.reservedCash -= improvement;
        order.reserved -= improvement;
      }
      if (status !== 'resting' && order.matchedQty) reconcile(market, order, ackAt);
      else if (status !== 'resting') { release(market, order); applyPayouts(market, ackAt); }
      notice(market, ackAt, { kind: 'placeResult', id, status: status === 'resting' ? 'accepted' : status });
    });
  }
  for (const market of markets.values()) stage(market.spec.endMs, 1, () => {
    checkSilence(market,market.spec.endMs);
    market.book.queue.finish(market.spec.endMs);
    for (const order of market.orders.values()) if (!order.closed && order.venue?.status === 'expired') reconcile(market, order, market.spec.endMs);
    notice(market, market.spec.endMs, { kind: 'marketClosed' });
  });
  function* scheduleInputs() {
    yield* options.inputs;
    for (const feed of feeds) {
      if (feed.fromMs > until) break;
      run(feed.fromMs,false);
      yield* feed.load();
    }
  }
  for (const input of scheduleInputs()) {
    if (input.at > until) continue;
    const market = markets.get(input.market);
    if (!market) throw Error('Missing market specification: ' + input.market);
    if (input.kind === 'feed') {
      // Apply local activity after every dispatch tied at this timestamp, independent of venue ordering.
      if (market.activity) stage(input.at, 5, () => market.activity!.feed(input.at, input.event));
      const exchangeAt = input.event.timestamp;
      if (!Number.isFinite(exchangeAt) || input.at < exchangeAt) {
        stage(input.at, 4, () => { market.issues.add('clock'); });
        continue;
      }
      if (exchangeAt < market.spec.endMs) stage(exchangeAt, 0, () => {
        checkSilence(market,exchangeAt);
        market.lastFeedAt=exchangeAt;
        const before = market.book.queue.fills.length;
        const print = market.book.publicEvent(input.event, reason => market.issues.add(reason), policy === 'throughVolume');
        market.hadFullBook ||= market.book.ready;
        if (market.orders.size && market.crossCheckedAt !== exchangeAt && input.event.type !== 'last_trade_price') {
          market.crossCheckedAt = exchangeAt;
          later(exchangeAt, 1, () => {
            const ids = market.book.crossedResting(options.takerDepthFraction).filter(id => !market.crossedOrders.has(id));
            if (!ids.length) return;
            for (const id of ids) market.crossedOrders.add(id);
            (policy === 'strict' ? market.issues : market.assumptions).add('restingQuoteCrossedWithoutPrint');
            recorded(market, exchangeAt, 'restingQuoteCrossedWithoutPrint', { policy, orderIds: ids });
          });
        }
        if (!print) return;
        for (const match of market.book.queue.fills.slice(before))
          fill(market, market.orders.get(match.orderId)!, match.size, exchangeAt, input.at, print.evidence, undefined, match.through);
        if (print.through.length) {
          (policy === 'strict' ? market.issues : market.assumptions).add('tradeThroughUnresolved');
          recorded(market, exchangeAt, 'tradeThroughUnresolved', { policy, evidence: print.evidence, orderIds: print.through,
            normalizedPrice: print.price, printShares: print.size });
        }
      });
      if (options.strategy) stage(input.at, 4, () => {
        const event = input.event;
        if (event.type !== 'last_trade_price' && event.timestamp >= (market.localTimes.get(event.assetId) ?? -Infinity)) {
          market.localTimes.set(event.assetId, event.timestamp);
          market.local!.publicEvent(event, () => {});
        }
        observe(market, input);
      });
      continue;
    }
    if (input.kind === 'gap' && market.activity) stage(input.at, 5, () => market.activity!.gap());
    if (input.kind === 'rules') {
      const effectiveAt = input.exchangeAt ?? input.at;
      if (!Number.isFinite(effectiveAt) || effectiveAt > input.at) { stage(input.at, 4, () => { market.issues.add('clock'); }); continue; }
      stage(effectiveAt, 0, () => {
        market.spec.tickSize = input.tickSize; market.spec.minSize = input.minSize;
        recorded(market, effectiveAt, 'ruleChange', { tickSize: input.tickSize, minSize: input.minSize, receivedAt: input.at });
      });
    }
    stage(input.at, 4, () => {
      if (input.kind === 'payout' || input.kind === 'rebate' || input.kind === 'chainReceipt') {
        const fingerprint = JSON.stringify([input.kind,input.market,input.kind === 'chainReceipt'
          ? [input.operation,input.success,input.cashDeltaUsd,input.shareDeltas,input.feeUsd]
          : [input.cashUsd,...(input.kind === 'payout' ? [input.shares,input.feeUsd] : [])]]);
        const existing = receiptEvidence.get(input.receipt);
        if (existing !== undefined) {
          if (existing !== fingerprint) market.issues.add('conflictingReceipt');
          return;
        }
        receiptEvidence.set(input.receipt,fingerprint);
      }
      switch (input.kind) {
        case 'command': submit(market, input.at, input.action, input.timing); break;
        case 'signal': observe(market, input); break;
        case 'rules':
          if ((input.exchangeAt ?? input.at) < market.ruleAt) break;
          market.ruleAt = input.exchangeAt ?? input.at;
          market.known = Object.freeze({ ...market.known, minSize: input.minSize, tickSize: input.tickSize });
          observe(market, input); break;
        case 'gap': market.book.disconnect(); market.local?.disconnect(); market.localTimes.clear(); market.issues.add(input.reason); observe(market, input); break;
        case 'outcome':
          if (input.at < market.spec.endMs || (market.pos.winner !== undefined && market.pos.winner !== input.winner)) { market.issues.add('conflictingResolution'); break; }
          if (market.pos.winner === undefined) {
            market.pos.winner = input.winner;
            recorded(market, input.at, 'resolution', { winner: input.winner });
            observe(market, input);
            if (options.redemptionMs !== undefined) {
              const due = input.at + options.redemptionMs;
              later(due, 3, () => { market.redeemable = true; applyPayouts(market, due); });
            } else applyPayouts(market, input.at);
          }
          break;
        case 'chainReceipt': chainReceipt(market, input.at, input.operation, input.success, input.feeUsd, input.receipt, input.cashDeltaUsd, input.shareDeltas); break;
        case 'payout': {
          if (receipts.has(input.receipt)) break;
          if (!validQty(input.shares) || micro(input.cashUsd) !== micro(input.shares) || !(Number.isFinite(input.feeUsd) && input.feeUsd >= 0)) { market.issues.add('unreconciledPayout'); break; }
          market.payouts.set(input.receipt, input); applyPayouts(market, input.at);
          break;
        }
        case 'rebate': {
          if (receipts.has(input.receipt)) break;
          if (!(Number.isFinite(input.cashUsd) && input.cashUsd >= 0)) { market.issues.add('unreconciledRebate'); break; }
          market.pos.rebates += micro(input.cashUsd);
          receipts.add(input.receipt); wallet.cash += micro(input.cashUsd);
          notice(market, input.at, { kind: 'credit', receipt: input.receipt, cashUsd: input.cashUsd, source: input.kind });
          break;
        }
      }
    });
  }
  run(until);
  const results = [...markets.values()].map(market => {
    const pnl = market.pos.summary(), issues = [...market.issues];
    if (!market.hadFullBook && (!options.drain || market.requestedQuote || !market.requestedOperation)) issues.push('missingBook');
    if (options.drain && Array.from(market.orders.values()).some(o => !o.closed && Number.isFinite(o.ackAt))) issues.push('pendingOrder');
    if (market.pos.winner === undefined) issues.push('missingOutcome');
    if (market.unmined) issues.push('pendingFill');
    if (market.payouts.size) issues.push('pendingPayout');
    if (Array.from(chain.values()).some(op => op.market === market.spec.id)) issues.push('pendingChain');
    return { market: market.spec.id, ...wallet.view(market.pos), ...pnl, issues, modeledCrossings: [...market.assumptions], scoredNetExRebate: issues.length ? null : pnl.netExRebate };
  });
  const scored = results.every(market => market.scoredNetExRebate !== null) && results.length > 0;
  const latencyPools: Record<string, number> = {};
  for (const row of audit) {
    const draw = row.draw as RequestDelay['draw'];
    if (draw) latencyPools[draw.pool] = (latencyPools[draw.pool] ?? 0) + 1;
  }
  const pendingOrders = [...markets.values()].flatMap(m => [...m.orders.values()].filter(o=>!o.closed).map(o=>o.post.id));
  return {
    latencySource: latency.source, latencySeed: latency.seed, latencyPools, cashUsd: units(wallet.cash), availableUsd: units(wallet.cash - wallet.reservedCash),
    reservedUsd: units(wallet.reservedCash), pendingSaleUsd: units(wallet.pendingSale), pendingChain: [...chain.keys()],pendingOrders,
    markets: results, scoredNetExRebate: scored ? units(results.reduce((s, market) => s + micro(market.scoredNetExRebate!), 0)) : null,
    audit, commands,
  };
}
