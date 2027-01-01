import type { Audit } from './contracts.mts';
import { micro, units } from './wallet.mts';

export function distribution(values: number[]) {
  values.sort((a,b) => a-b);
  const q = (p: number) => values[Math.ceil(p * values.length)-1] ?? null;
  return {
    n: values.length, min: values[0] ?? null, p50: q(.50), p90: q(.90), p95: q(.95), p99: q(.99), max: q(1),
    mean: values.length ? values.reduce((s,v) => s + v, 0) / values.length : null,
  };
}
type Extreme = { at: number; market: string; id: string | null; value: number };
/** Retain compact rank samples and a bounded list of attributable extremes. */
export class Samples {
  private counts = new Map<number,number>();
  private n = 0;
  private sum = 0;
  private largest: Extreme[] = [];
  add(value: number, at: number, market: string, id?: unknown) {
    if (!Number.isFinite(value) || value < 0) throw Error('Invalid observation for ' + market);
    this.n++; this.sum += value;
    this.counts.set(value,(this.counts.get(value) ?? 0)+1);
    if (this.largest.length === 10 && value <= this.largest[9].value) return;
    this.largest.push({ value, at, market, id: typeof id === 'string' ? id : null });
    this.largest.sort((a,b) => b.value - a.value || a.at - b.at);
    if (this.largest.length > 10) this.largest.pop();
  }
  result() {
    // Count identical delays once in memory, with exact nearest ranks even for large archives.
    const {n,counts}=this;
    const sorted=[...counts.keys()].sort((a,b)=>a-b);
    const q=(p:number)=>{
      let rank=Math.ceil(p*n);
      for (const value of sorted) if ((rank-=counts.get(value)!)<=0) return value;
      return null;
    };
    const p99=q(.99);
    let countAtOrAboveP99=0;
    if (p99!==null) for (const [value,count] of counts) if (value>=p99) countAtOrAboveP99+=count;
    return { n, min:sorted[0] ?? null, p50:q(.5), p90:q(.9), p95:q(.95), p99,
      max:sorted.at(-1) ?? null, mean:n ? this.sum/n : null, countAtOrAboveP99,
      tail:this.largest.filter(e => e.value >= p99!) };
  }
}

export function executionSummary(audit: Audit[], cutoff: number, feed: ReturnType<Samples['result']>, pendingOrders: string[]) {
  const names = ['decisionToSend','orderEffect','orderAck','cancelWait','cancelEffect','cancelAck','bookAge',
    'firstFill','matchToNotice','noticeToMined','split','merge','resolutionToCredit'] as const;
  type Name = typeof names[number];
  const series = new Map(names.map(name => [name, new Samples()]));
  const count = { attempted: 0, submitted: 0, resting: 0, filled: 0, partial: 0, unfilled: 0,
    makerFills: 0, takerFills: 0, cancels: 0, cancelled: 0, cancelRaceFills: 0, skippedCancels: 0,
    splits: 0, merges: 0, failedOperations: 0, missingAcks: 0, missingOrderAcks: 0, missingCancelAcks: 0,
    pendingAcks: 0, pendingOrders: pendingOrders.length, localRejects: 0, venueRejects: 0, autoCancelledRemainders: 0 };
  const status = new Map<string,number>(), rejection = (s: string) => status.set(s,(status.get(s) ?? 0)+1);
  const orders = new Map<string, { sent: number; target: number; byValue: boolean; done: number }>();
  const operations = new Map<string, Audit>(), outcomes = new Map<string, number>(), cancels = new Map<string, number>();
  const perMarket = new Map<string, { fills: number; makerShares: number; takerShares: number; volumeUsd: number }>();
  let maker = 0, taker = 0, makerVolume = 0, takerVolume = 0, takerFees = 0, split = 0, merged = 0;
  const queue = new Samples(), tradeSize = new Samples(), priceImprovement = new Samples();
  const limits = new Map<string, number>();
  for (const row of audit) {
    const { at, kind, market } = row, id = String(row.id);
    const add = (key: Name, from: number, to: unknown) => {
      if (typeof to === 'number' && to <= cutoff) series.get(key)!.add(to-from, to, market, row.id);
    };
    if (kind === 'dispatch') {
      add('decisionToSend', Number(row.decidedAt), at);
      if (row.action === 'place' || row.action === 'take') count.attempted++;
    }
    if (kind === 'placeIntent' || kind === 'cancelIntent') {
      const cancel = kind === 'cancelIntent';
      if (cancel && row.sentAt === null) { count.skippedCancels++; continue; }
      const sent = cancel ? Number(row.sentAt) : at;
      if (cancel) {
        count.cancels++; add('cancelWait', at, sent); cancels.set(id, sent);
      } else {
        count.submitted++;
        limits.set(id, Number(row.price));
        orders.set(id, { sent, target: micro(Number(row.amountUsd ?? row.size)), byValue: row.amountUsd !== undefined, done: 0 });
      }
      add(cancel ? 'cancelEffect' : 'orderEffect', sent, row.effectiveAt);
      add(cancel ? 'cancelAck' : 'orderAck', sent, row.ackAt);
      if (row.ackAt === null) { count.missingAcks++; if (cancel) count.missingCancelAcks++; else count.missingOrderAcks++; }
      else if (Number(row.ackAt) > cutoff) count.pendingAcks++;
    } else if (kind === 'arrival') {
      if (row.ageMs != null) series.get('bookAge')!.add(Number(row.ageMs), at, market, id);
      if (row.ahead != null) queue.add(Number(row.ahead), at, market, id);
      if (row.status === 'resting') count.resting++;
      else if (!['filled','partial','fokUnfilled','noLiquidity'].includes(String(row.status))) count.venueRejects++;
      if (!['resting','filled','partial'].includes(String(row.status))) rejection(String(row.status));
    } else if (kind === 'localReject') { count.localRejects++; rejection(String(row.reason)); }
    else if (kind === 'cancelSkipped') count.skippedCancels++;
    else if (kind === 'remainderCancelled') count.autoCancelledRemainders++;
    else if (kind === 'cancelResult') {
      if (row.status === 'cancelled') count.cancelled++;
      cancels.delete(id);
    } else if (kind === 'match') {
      const order = orders.get(id)!;
      if (!order.done) add('firstFill',order.sent,at);
      const qty = micro(Number(row.size)), usd = micro(Number(row.valueUsd));
      order.done += order.byValue ? usd : qty;
      if (order.done > order.target) throw Error('Overfill on ' + id);
      if (at >= (cancels.get(id) ?? Infinity)) count.cancelRaceFills++;
      add('matchToNotice',at,row.reportAt);
      add('noticeToMined',Number(row.reportAt),row.minedAt);
      tradeSize.add(units(qty), at, market, id);
      const total = perMarket.get(market) ?? { fills: 0, makerShares: 0, takerShares: 0, volumeUsd: 0 };
      total.fills++;
      total.volumeUsd = units(micro(total.volumeUsd) + usd);
      if (row.liquidity === 'maker') {
        maker += qty; makerVolume += usd; count.makerFills++;
        total.makerShares = units(micro(total.makerShares) + qty);
      } else {
        taker += qty; takerVolume += usd; takerFees += micro(Number(row.feeUsd)); count.takerFills++;
        total.takerShares = units(micro(total.takerShares) + qty);
        priceImprovement.add(Math.abs(micro(limits.get(id)!) - micro(Number(row.price))) / 1e6, at, market, id);
      }
      perMarket.set(market, total);
    } else if (kind === 'chainRequested') operations.set(id, row);
    else if (kind === 'chainResult') {
      const op = operations.get(id)!;
      add(op.action === 'split' ? 'split' : 'merge', op.at, at);
      if (!row.success) count.failedOperations++;
      else if (op.action === 'split') { count.splits++; split += micro(Number(op.size)); }
      else { count.merges++; merged += micro(Number(op.size)); }
    } else if (kind === 'resolution') outcomes.set(market,at);
    else if (kind === 'credit' && row.source === 'payout') add('resolutionToCredit',outcomes.get(market)!,at);
  }
  const pending = new Set(pendingOrders);
  for (const [id,{done,target}] of orders) {
    if (pending.has(id)) continue;
    if (!done) count.unfilled++; else if (done === target) count.filled++; else count.partial++;
  }
  const sampled = Object.fromEntries(names.map(n => [n,series.get(n)!.result()])) as Record<Name,ReturnType<Samples['result']>>;
  return { perMarket, latencyMs: { feed, ...sampled }, execution: { ...count,
    anyFillRate: count.submitted && !pending.size ? (count.filled + count.partial) / count.submitted : null,
    reasons: Object.fromEntries(status), makerShares: units(maker), takerShares: units(taker),
    makerVolumeUsd: units(makerVolume), takerVolumeUsd: units(takerVolume), takerFeesUsd: units(takerFees),
    splitPairs: units(split), mergedPairs: units(merged), queueAheadShares: queue.result(),
    fillShares: tradeSize.result(), priceImprovementUsdPerShare: priceImprovement.result() } };
}
