import type { MarketEvent, Side, Ticket } from './makerQueue.mts';
import { BinaryBook } from './orderBook.mts';
import { MakerActivity } from './activity.mts';
import { fixedLatency } from './latency.mts';
import type { MakerLatency, RequestDelay } from './latency.mts';
import { ReplayWallet, Position, micro, notional, units } from './wallet.mts';
import type { Leg } from './wallet.mts';

export interface MakerMarket {
  id: string; tokens: [string, string]; openMs: number; endMs: number; minSize: number; tickSize: number;
  slug?: string;
  quoteFromMs?: number;
}
export type MakerAction =
  | { kind: 'place'; id: string; leg: Leg; side: Side; price: number; size: number }
  | { kind: 'cancel'; id: string }
  | { kind: 'merge'; id: string; size: number }
  | { kind: 'split'; id: string; size: number; upBasis: number };
/** A missing reply has unknown venue effect. Use effectiveAt only with independent venue evidence. */
export type MakerRequestEvidence = { ackAt: number; effectiveAt?: number; rejected?: boolean } | { ackAt: null };
export type MakerInput = { market: string; at: number } & (
  | { kind: 'feed'; event: MarketEvent }
  | { kind: 'command'; action: MakerAction; timing?: MakerRequestEvidence }
  | { kind: 'signal'; payload: unknown }
  | { kind: 'gap'; reason: string }
  | { kind: 'rules'; tickSize: number; minSize: number; exchangeAt?: number }
  | { kind: 'outcome'; winner: Leg }
  | { kind: 'chainReceipt'; receipt: string; operation: string; success: boolean; feeUsd: number;
      cashDeltaUsd?: number; shareDeltas?: [number, number] }
  | { kind: 'payout'; receipt: string; shares: number; cashUsd: number; feeUsd: number }
  | { kind: 'rebate'; receipt: string; cashUsd: number }
);
type Audit = { kind: string; market: string; at: number; [key: string]: unknown };
type Report = { kind: 'marketClosed' } | { kind: 'localReject'; id: string; reason: string } |
  { kind: 'placeResult' | 'cancelResult'; id: string; status: string } | { kind: 'orderClosed'; id: string; matched: number } |
  { kind: 'fillNotice'; id: string; leg: Leg; side: Side; price: number; size: number; matchTimeMs: number } |
  { kind: 'mined'; id: string; leg: Leg; size: number } | { kind: 'chainResult'; id: string; receipt: string; success: boolean; feeUsd: number } |
  { kind: 'credit'; receipt: string; cashUsd: number; feeUsd?: number; source: 'rebate' | 'payout' };
export type MakerObservation = Extract<MakerInput, {kind: 'feed' | 'signal' | 'gap' | 'rules' | 'outcome'}> |
  ({ market: string; at: number } & Report);
export type MakerDecision = { afterMs: number; action: MakerAction };
type KnownMarket = Readonly<Omit<MakerMarket, 'tokens'>> & { readonly tokens: readonly [string, string] };
export type MakerStrategy = (event: MakerObservation, wallet: () => ReturnType<ReplayWallet['view']>, market: KnownMarket) => readonly MakerDecision[] | void;
type Post = Extract<MakerAction, {kind: 'place'}>;
type Order = { post: Post; delays: ReturnType<MakerLatency['order']>; ackAt: number;
  index: number; lastReportAt: number; venue?: Ticket; noticedQty: number; cancelSent: boolean; closed: boolean };
type Op = { action: Extract<MakerAction, {kind: 'split' | 'merge'}>; market: string };
type Task = { at: number; phase: number; seq: number; run: () => void };
const compare = (left: Task, right: Task) => left.at - right.at || left.phase - right.phase || left.seq - right.seq;
const validQty = (v: number) => Number.isFinite(v) && v > 0 && Math.abs(v * 1e6 - micro(v)) < 1e-6;
function requestTimes(sent: number, sampled: RequestDelay, observed?: MakerRequestEvidence) {
  if (observed?.ackAt === null) return { effectiveAt: Infinity, ackAt: Infinity, audit: { effectiveAt: null, ackAt: null, timingSource: 'unanswered' } };
  const effectiveAt = observed ? observed.effectiveAt ?? observed.ackAt : sent + sampled.effectiveMs;
  const ackAt = observed ? observed.ackAt : sent + sampled.ackMs;
  if (!(effectiveAt >= sent && ackAt >= effectiveAt && Number.isFinite(ackAt))) throw Error('Venue effect must fall between dispatch and acknowledgement');
  const timingSource = observed ? (observed.effectiveAt === undefined ? 'recordedAckBound' : 'recordedVenueTime') : 'sampled';
  return { effectiveAt, ackAt, audit: { effectiveAt, ackAt, timingSource, ...(!observed && sampled.draw && { draw: sampled.draw }) } };
}

export interface ReplayOptions {
  cashUsd: number; markets: MakerMarket[]; inputs: readonly MakerInput[];
  latency?: MakerLatency; until?: number; strategy?: MakerStrategy;
  /** Enable only for hypothetical merges; by default chain requests wait for an explicit receipt. */
  modelMergeReceipts?: boolean;
  /** Same external order reflected on both native books: charge the larger depth instead of their sum. */
  mirroredDepth?: boolean;
}

/** Frozen inputs and profile determine the entire run. Only local observations can call a strategy.
 * Ties: public exchange events, expiry, venue commands, private notices, local inputs. */
export function replayMaker(options: ReplayOptions) {
  if (!Number.isFinite(options.cashUsd) || options.cashUsd < 0) throw Error('Opening cash must be finite and nonnegative');
  if (!options.markets.length || new Set(options.markets.map(m => m.id)).size !== options.markets.length) throw Error('Specify unique markets');
  if (options.until !== undefined && !Number.isFinite(options.until)) throw Error('Invalid replay end time');
  if (options.strategy && options.inputs.some(e => e.kind === 'command')) throw Error('Choose captured intents or a strategy for this replay');
  const wallet = new ReplayWallet(options.cashUsd);
  const latency = options.latency ?? fixedLatency();
  const markets = new Map(options.markets.map(spec => [spec.id, {
    spec: { ...spec }, book: new BinaryBook(spec.tokens, options.mirroredDepth), pos: new Position(), issues: new Set<string>(),
    known: Object.freeze({ ...spec, tokens: Object.freeze([...spec.tokens] as [string,string]) }),
    orders: new Map<string, Order>(), hadFullBook: false, unmined: 0,
    activity: latency.activityOptions ? new MakerActivity(spec.tokens, latency.activityOptions) : undefined,
    payouts: new Map<string, Extract<MakerInput, {kind: 'payout'}>>(),
    crossCheckedAt: -Infinity, crossedOrders: new Set<string>(),
  }]));
  type Market = NonNullable<ReturnType<typeof markets.get>>;
  const audit: Audit[] = [], commands: MakerInput[] = [];
  const globallyUsed = new Set<string>(), receipts = new Set<string>(), chain = new Map<string, Op>();
  let sequence = 0, orderIndex = 0, fillIndex = 0, mergeIndex = 0, inputIndex = 0;
  const source: Task[] = [], deadlines: Task[] = [];
  const stage = (at: number, phase: number, run: () => void) => source.push({ at, phase, seq: sequence++, run });
  function later(at: number, phase: number, run: () => void) {
    const task = { at, phase, seq: sequence++, run };
    let i = deadlines.length;
    while (i && compare(deadlines[i - 1], task) < 0) i--;
    deadlines.splice(i, 0, task);
  }
  const until = options.until ?? options.inputs.reduce((last, e) => Math.max(last, e.at), -Infinity);
  const recorded = (market: Market, at: number, kind: string, fields: Record<string, unknown> = {}) => {
    const row: Audit = { kind, market: market.spec.id, at, ...fields }; audit.push(row); return row;
  };
  function observe(market: Market, observation: MakerObservation) {
    for (const decision of options.strategy?.(observation, () => wallet.view(market.pos), market.known) ?? []) {
      if (!(Number.isFinite(decision.afterMs) && decision.afterMs >= 0)) throw Error('Specify a nonnegative observation-to-intent delay');
      if (!decision.afterMs) submit(market, observation.at, decision.action);
      else later(observation.at + decision.afterMs, 4, () => submit(market, observation.at + decision.afterMs, decision.action));
    }
  }
  function notice(market: Market, at: number, report: Report) {
    const row = { market: market.spec.id, at, ...report };
    audit.push(row); observe(market, row);
  }
  function applyPayouts(market: Market, at: number) {
    const winner = market.pos.winner;
    if (winner === undefined) return;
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
    const { size, price, side, leg } = order.post, qty = micro(size), matched = micro(order.venue?.filled ?? 0);
    wallet.release(market.pos, side, leg, qty - matched, notional(price, qty) - notional(price, matched));
    order.closed = true;
  }
  function reconcile(market: Market, order: Order, at: number) {
    // CLOB cancellation acknowledges IDs. Only a subsequent private terminal state conveys the matched quantity.
    const due = Math.max(at + latency.fill(order.index).noticeMs, order.lastReportAt);
    later(due, 3, () => {
      if (order.closed) return;
      release(market, order);
      notice(market, due, { kind: 'orderClosed', id: order.post.id, matched: units(order.noticedQty) });
    });
  }
  function fill(market: Market, order: Order, size: number, exchangeAt: number, receivedAt: number, evidence: string) {
    const post = order.post, qty = micro(size), sampleIndex = fillIndex++, delay = latency.fill(sampleIndex);
    if (!(delay.noticeMs >= 0 && delay.minedAfterNoticeMs >= 0)) throw Error('Fill notices must follow matching');
    const reportAt = Math.max(receivedAt, exchangeAt + delay.noticeMs);
    const minedAt = reportAt + delay.minedAfterNoticeMs;
    order.lastReportAt = Math.max(order.lastReportAt, reportAt);
    market.unmined++;
    recorded(market, exchangeAt, 'match', { id: post.id, evidence, leg: post.leg, side: post.side, price: post.price, size, receivedAt, reportAt, minedAt });
    later(reportAt, 3, () => {
      const value = notional(post.price, order.noticedQty + qty) - notional(post.price, order.noticedQty);
      order.noticedQty += qty;
      wallet.fill(market.pos, post.side, post.leg, qty, value);
      if (order.noticedQty === micro(post.size)) order.closed = true;
      notice(market, reportAt, { kind: 'fillNotice', id: post.id, leg: post.leg, side: post.side,
        price: post.price, size, matchTimeMs: Math.floor(exchangeAt / 1000) * 1000 });
      later(minedAt, 3, () => {
        wallet.mined(market.pos, post.side, post.leg, qty, value);
        market.unmined--;
        notice(market, minedAt, { kind: 'mined', id: post.id, size, leg: post.leg });
        applyPayouts(market, minedAt);
      });
    });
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
    if (success && (cashDeltaUsd === undefined || micro(cashDeltaUsd) !== expectedCash || shareDeltas?.length !== 2 ||
        shareDeltas.some(n => micro(n) !== -expectedCash))) {
      recorded(market, at, 'unverifiedChainTransfer', { id: operation, receipt, cashDeltaUsd, shareDeltas });
      return;
    }
    receipts.add(receipt); chain.delete(operation);
    if (action.kind === 'merge') {
      if (success) wallet.merge(market.pos, qty);
      else for (const leg of [0,1] as const) market.pos.locked[leg] -= qty;
    } else {
      wallet.reservedCash -= qty;
      if (success) {
        wallet.cash -= qty;
        const up = notional(action.upBasis, qty);
        for (const leg of [0,1] as const) {
          market.pos.mined[leg] += qty;
          market.pos.lots[leg].push({ qty, cost: leg === 0 ? up : qty - up });
        }
      }
    }
    wallet.cash -= micro(fee); market.pos.fees += micro(fee);
    notice(market, at, { kind: 'chainResult', id: operation, receipt, success, feeUsd: fee });
    applyPayouts(market, at);
  }
  function submit(market: Market, at: number, action: MakerAction, timing?: MakerRequestEvidence) {
    const id = action.id;
    const dispatch = (time: number) => ({ at: time, market: market.spec.id, id, slug: market.spec.slug,
      activity: market.issues.has('uncalibratedClock') || market.issues.has('inconsistentClockAnchors') ? undefined : market.activity?.before(time) });
    if (action.kind !== 'cancel' && globallyUsed.has(id)) return;
    if (action.kind === 'cancel') {
      const order = market.orders.get(id);
      if (!order || order.closed || order.cancelSent) return;
      order.cancelSent = true;
      const sentAt = timing ? at : Math.max(at, order.ackAt); // A recorded dispatch can use a precomputed order hash.
      commands.push({ kind: 'command', market: market.spec.id, at, action, timing });
      if (!Number.isFinite(sentAt)) { recorded(market, at, 'cancelAwaitingOrderId', {id}); return; }
      const intent = recorded(market, at, 'cancelIntent', { id, sentAt: null });
      const send = () => {
        if (!timing && order.closed) { intent.timingSource = 'closedBeforeDispatch'; return; }
        const sample = latency.cancel?.(order.index, dispatch(sentAt)) ?? order.delays.cancel;
        const { effectiveAt, ackAt, audit: times } = requestTimes(sentAt, sample, timing);
        Object.assign(intent, { sentAt, ...times });
        if (!Number.isFinite(ackAt)) { market.issues.add('unconfirmedCancellation'); return; }
        const rejected = timing?.ackAt != null && timing.rejected;
        later(effectiveAt, 2, () => {
          if (rejected) return;
          if (order.venue) market.book.cancel(id, effectiveAt);
          else if (timing) market.issues.add('cancelBeforeObservedAdmission');
        });
        later(ackAt, 3, () => {
          if (!order.venue || order.venue.status === 'rejected') return;
          if (rejected) { order.cancelSent = false; notice(market, ackAt, {kind:'cancelResult',id,status:'recordedRejection'}); return; }
          notice(market, ackAt, { kind: 'cancelResult', id, status: order.venue.status === 'cancelled' ? 'cancelled' : 'notCancelled' });
          reconcile(market, order, ackAt);
        });
      };
      if (sentAt === at) send(); else later(sentAt, 4, send);
      return;
    }
    globallyUsed.add(id);
    commands.push({ kind: 'command', market: market.spec.id, at, action, timing });
    const reject = (reason: string) => later(at, 4, () => notice(market, at, { kind: 'localReject', id, reason }));
    if (action.kind === 'place' && (at < (market.spec.quoteFromMs ?? market.spec.openMs) || at >= market.spec.endMs)) { reject('outsideMarket'); return; }
    if (!validQty(action.size)) { reject('size'); return; }
    const qty = micro(action.size);
    if (action.kind === 'merge' || action.kind === 'split') {
      if (action.kind === 'merge') {
        if (Math.min(market.pos.free(0), market.pos.free(1)) < qty) { reject('shares'); return; }
        for (const leg of [0,1] as const) market.pos.locked[leg] += qty;
      } else {
        if (!(action.upBasis >= 0 && action.upBasis <= 1)) { reject('splitBasis'); return; }
        if (!wallet.lock(market.pos, 'BUY', 0, 0, qty)) { reject('cash'); return; }
      }
      chain.set(id, { market: market.spec.id, action });
      recorded(market, at, 'chainRequested', { id, action: action.kind, size: action.size });
      if (action.kind === 'merge' && options.modelMergeReceipts) {
        const due = at + latency.merge(mergeIndex++);
        later(due, 3, () => chainReceipt(market, due, id, true, 0, 'modeled:' + id, action.size, [-action.size, -action.size]));
      }
      return;
    }
    if (!(action.price > 0 && action.price < 1) || (action.leg !== 0 && action.leg !== 1) || (action.side !== 'BUY' && action.side !== 'SELL')) { reject('order'); return; }
    if (!wallet.lock(market.pos, action.side, action.leg, qty, notional(action.price, qty))) { reject(action.side === 'BUY' ? 'cash' : 'shares'); return; }
    const index = orderIndex++, delays = latency.order(index, dispatch(at));
    const { effectiveAt, ackAt, audit: times } = requestTimes(at, delays.place, timing);
    const order: Order = { post: action, delays, ackAt, index, lastReportAt: at, noticedQty: 0, cancelSent: false, closed: false };
    market.orders.set(id, order);
    recorded(market, at, 'placeIntent', { id, leg: action.leg, side: action.side, price: action.price, size: action.size, ...times });
    if (!Number.isFinite(ackAt)) { market.issues.add('unconfirmedPlacement'); return; }
    let status = 'expired';
    later(effectiveAt, 2, () => {
      if (effectiveAt >= market.spec.endMs || order.closed) return;
      const priceInTicks = action.price / market.spec.tickSize;
      if (timing?.ackAt != null && timing.rejected) status = 'recordedRejection';
      else if (action.size < market.spec.minSize || Math.abs(priceInTicks - Math.round(priceInTicks)) > 1e-7) status = 'venueRules';
      else if (!market.book.ready) { status = 'bookUnknown'; market.issues.add(status); }
      else {
        order.venue = market.book.place({ id, assetId: market.spec.tokens[action.leg], side: action.side, price: action.price, size: action.size }, effectiveAt);
        status = order.venue.status === 'rejected' ? 'postOnlyCrossed' : 'resting';
      }
      if (timing?.ackAt != null && timing.rejected === false && status !== 'resting') market.issues.add('admissionDisagreesWithBook');
      recorded(market, effectiveAt, 'arrival', { id, status, ahead: order.venue?.queueAheadAtArrival ?? null });
    });
    later(ackAt, 3, () => {
      if (status !== 'resting') release(market, order);
      notice(market, ackAt, { kind: 'placeResult', id, status: status === 'resting' ? 'accepted' : status });
    });
  }
  for (const market of markets.values()) stage(market.spec.endMs, 1, () => {
    market.book.queue.finish(market.spec.endMs);
    for (const order of market.orders.values()) if (!order.closed && Number.isFinite(order.ackAt)) reconcile(market, order, market.spec.endMs);
    notice(market, market.spec.endMs, { kind: 'marketClosed' });
  });
  for (const input of options.inputs) {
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
        const before = market.book.queue.fills.length;
        const print = market.book.publicEvent(input.event, reason => market.issues.add(reason));
        market.hadFullBook ||= market.book.ready;
        if (market.orders.size && market.crossCheckedAt !== exchangeAt && input.event.type !== 'last_trade_price') {
          market.crossCheckedAt = exchangeAt;
          later(exchangeAt, 1, () => {
            const ids = market.book.crossedResting().filter(id => !market.crossedOrders.has(id));
            if (!ids.length) return;
            for (const id of ids) market.crossedOrders.add(id);
            market.issues.add('restingQuoteCrossedWithoutPrint');
            recorded(market, exchangeAt, 'restingQuoteCrossedWithoutPrint', { orderIds: ids });
          });
        }
        if (!print) return;
        for (const match of market.book.queue.fills.slice(before))
          fill(market, market.orders.get(match.orderId)!, match.size, exchangeAt, input.at, print.evidence);
        if (print.through.length) {
          market.issues.add('tradeThroughUnresolved');
          recorded(market, exchangeAt, 'tradeThroughUnresolved', { evidence: print.evidence, orderIds: print.through });
        }
      });
      if (options.strategy) stage(input.at, 4, () => observe(market, input));
      continue;
    }
    if (input.kind === 'gap' && market.activity) stage(input.at, 5, () => market.activity!.gap());
    if (input.kind === 'rules') {
      const effectiveAt = input.exchangeAt ?? input.at;
      if (!Number.isFinite(effectiveAt) || effectiveAt > input.at) { stage(input.at, 4, () => { market.issues.add('clock'); }); continue; }
      stage(effectiveAt, 0, () => { market.spec.tickSize = input.tickSize; market.spec.minSize = input.minSize; });
    }
    stage(input.at, 4, () => {
      switch (input.kind) {
        case 'command': submit(market, input.at, input.action, input.timing); break;
        case 'signal': observe(market, input); break;
        case 'rules':
          market.known = Object.freeze({ ...market.known, minSize: input.minSize, tickSize: input.tickSize });
          observe(market, input); break;
        case 'gap': market.book.disconnect(); market.issues.add(input.reason); observe(market, input); break;
        case 'outcome':
          if (input.at < market.spec.endMs || (market.pos.winner !== undefined && market.pos.winner !== input.winner)) { market.issues.add('conflictingResolution'); break; }
          if (market.pos.winner === undefined) { market.pos.winner = input.winner; observe(market, input); applyPayouts(market, input.at); }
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
  source.sort(compare);
  while (inputIndex < source.length || deadlines.length) {
    const input = source[inputIndex], due = deadlines.at(-1);
    const useInput = input && (!due || compare(input, due) <= 0);
    const next = useInput ? input : due!;
    if (next.at > until) break;
    if (useInput) inputIndex++; else deadlines.pop();
    next.run();
  }
  const results = [...markets.values()].map(market => {
    const pnl = market.pos.summary(), issues = [...market.issues];
    if (!market.hadFullBook) issues.push('missingBook');
    if (market.pos.winner === undefined) issues.push('missingOutcome');
    if (market.unmined) issues.push('pendingFill');
    if (market.payouts.size) issues.push('pendingPayout');
    if (Array.from(chain.values()).some(op => op.market === market.spec.id)) issues.push('pendingChain');
    return { market: market.spec.id, ...wallet.view(market.pos), ...pnl, issues, scoredNetExRebate: issues.length ? null : pnl.netExRebate };
  });
  const scored = results.every(market => market.scoredNetExRebate !== null) && results.length > 0;
  const latencyPools: Record<string, number> = {};
  for (const row of audit) {
    const draw = row.draw as RequestDelay['draw'];
    if (draw) latencyPools[draw.pool] = (latencyPools[draw.pool] ?? 0) + 1;
  }
  return {
    latencySource: latency.source, latencySeed: latency.seed, latencyPools, cashUsd: units(wallet.cash), availableUsd: units(wallet.cash - wallet.reservedCash),
    reservedUsd: units(wallet.reservedCash), pendingSaleUsd: units(wallet.pendingSale), pendingChain: [...chain.keys()],
    markets: results, scoredNetExRebate: scored ? units(results.reduce((s, market) => s + micro(market.scoredNetExRebate!), 0)) : null,
    audit, commands,
  };
}
