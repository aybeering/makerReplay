import { MakerQueue } from './makerQueue.mts';
import type { Intent, MarketEvent, Side } from './makerQueue.mts';

const tick = (p: number | string) => Math.round(Number(p) * 10_000);
const flip = (s: Side): Side => s === 'BUY' ? 'SELL' : 'BUY';
export function yesOrder(leg: number, side: Side, price: number) {
  return { side: leg === 0 ? side : flip(side), price: (leg === 0 ? tick(price) : 10_000 - tick(price)) / 10_000 };
}

export function printIdentity(e: Extract<MarketEvent, {type: 'last_trade_price'}>, leg: number) {
  if (e.executionId != null) return e.executionId;
  const norm = yesOrder(leg, e.side, e.price);
  return [e.transactionHash || e.timestamp, norm.side, tick(norm.price), Math.round(e.size * 1e6)].join('/');
}

class NativeBook {
  levels = { BUY: new Map<number, number>(), SELL: new Map<number, number>() };
  top: Partial<Record<Side, number | null>> = {};
  seen = false;
  sequence?: bigint;
  best(side: Side) {
    if (this.top[side] !== undefined) return this.top[side];
    const prices = this.levels[side].keys();
    let best: number | null = null;
    for (const p of prices) if (best === null || (side === 'BUY' ? p > best : p < best)) best = p;
    return best;
  }
}

/** Both outcomes share one economic price queue. The wallet still trades the native token.
 * A print consumes one volume budget, including when both token subscriptions carry it. */
export class BinaryBook {
  private native = [new NativeBook(), new NativeBook()];
  private resting = new Set<ReturnType<MakerQueue['place']>>();
  private coarseIds = new Map<string, { leg: number; affected: boolean }>();
  readonly tokens: [string, string];
  readonly queue: MakerQueue;
  readonly overlap: boolean;
  constructor(tokens: [string, string], overlap = false) {
    this.tokens = tokens; this.queue = new MakerQueue(tokens); this.overlap = overlap;
  }
  get ready() { return this.native.every(b => b.seen); }
  disconnect() {
    this.native = [new NativeBook(), new NativeBook()];
    this.queue.invalidate(this.tokens[0]);
  }
  place(intent: Intent, at: number) {
    const leg = this.tokens.indexOf(intent.assetId);
    const order = this.queue.place({ ...intent, assetId: this.tokens[0], ...yesOrder(leg, intent.side, intent.price) }, at);
    this.queue.advance(at);
    if (order.status === 'resting') this.resting.add(order);
    return order;
  }
  cancel(id: string, at: number) {
    this.queue.cancel(id, at);
    this.queue.advance(at);
    this.resting.delete(this.queue.orders.get(id)!);
  }
  crossedResting() {
    const ids: string[] = [];
    if (!this.ready || !this.resting.size) return ids;
    const { bestBid, bestAsk } = this.queue.top(this.tokens[0]);
    for (const o of this.resting) {
      if (o.status !== 'resting') this.resting.delete(o);
      else if (o.side === 'BUY' ? bestAsk !== null && bestAsk <= o.price : bestBid !== null && bestBid >= o.price) ids.push(o.id);
    }
    return ids;
  }
  private depth(side: Side, p: number) {
    const a = this.native[0].levels[side].get(p) ?? 0, b = this.native[1].levels[flip(side)].get(10_000 - p) ?? 0;
    return this.overlap ? Math.max(a, b) : a + b;
  }
  private best(side: Side) {
    const same = this.native[0].best(side), other = this.native[1].best(flip(side));
    const mirror = other == null ? null : 10_000 - other;
    if (same == null) return mirror;
    if (mirror === null) return same;
    return side === 'BUY' ? Math.max(mirror, same) : Math.min(mirror, same);
  }
  publicEvent(e: MarketEvent, onIssue: (issue: string) => void) {
    const leg = this.tokens.indexOf(e.assetId);
    if (leg < 0) return;
    const b = this.native[leg], stamp = { assetId: this.tokens[0], timestamp: e.timestamp };
    if (e.type === 'last_trade_price') {
      if (!this.ready) return;
      const norm = yesOrder(leg, e.side, e.price);
      const evidence = printIdentity(e, leg);
      const makerSide = e.makerSide ? yesOrder(leg, e.makerSide, e.price).side : flip(norm.side);
      if (!e.executionId) {
        const affected = Array.from(this.resting).some(o => o.status === 'resting' && o.side === makerSide &&
          (makerSide === 'BUY' ? o.price >= norm.price : o.price <= norm.price));
        const earlier = this.coarseIds.get(evidence);
        if ((!e.transactionHash && affected) || (earlier?.leg === leg && (affected || earlier.affected))) onIssue('ambiguousPrintIdentity');
        if (!earlier) this.coarseIds.set(evidence, { leg, affected });
      }
      if (!this.queue.event({ ...e, ...stamp, ...norm, makerSide, executionId: evidence })) return;
      const through: string[] = [];
      for (const order of this.resting) {
        if (order.status !== 'resting') this.resting.delete(order);
        else if (order.side === makerSide && (makerSide === 'BUY' ? order.price > norm.price : order.price < norm.price)) through.push(order.id);
      }
      return { evidence, through };
    }
    if (e.sequence !== undefined) {
      const seq = BigInt(e.sequence);
      if (b.sequence !== undefined && seq <= b.sequence) return;
      if (e.type !== 'book' && b.sequence !== undefined && seq > b.sequence + 1n) {
        b.seen = false;
        this.queue.invalidate(this.tokens[0]);
        onIssue('sequenceGap');
      }
      b.sequence = seq;
    }
    const publishTop = () => {
      const bid = this.best('BUY'), ask = this.best('SELL');
      this.queue.event({ ...stamp, type: 'best_bid_ask', bestBid: (bid ?? 0) / 10_000, bestAsk: (ask ?? 10_000) / 10_000 });
    };
    if (e.type === 'book') {
      b.top = {};
      for (const [side, levels] of [['BUY', e.bids], ['SELL', e.asks]] as const) {
        b.levels[side].clear();
        for (const l of levels) if (Number(l.size) > 0) b.levels[side].set(tick(l.price), Math.max(0, Number(l.size) - (l.ownSize ?? 0)));
      }
      b.seen = true;
      if (!this.ready) return;
      const levels = (side: Side) => {
        const keys = new Set([...this.native[0].levels[side].keys(), ...Array.from(this.native[1].levels[flip(side)].keys(), p => 10_000 - p)]);
        return Array.from(keys, p => ({ price: p / 10_000, size: this.depth(side, p) }));
      };
      this.queue.event({ ...stamp, type: 'book', bids: levels('BUY'), asks: levels('SELL') });
    } else if (e.type === 'price_change') {
      const changes = e.changes.map(c => {
        const p = tick(c.price), qty = Math.max(0, Number(c.size) - (c.ownSize ?? 0));
        if (qty > 0) b.levels[c.side].set(p, qty);
        else b.levels[c.side].delete(p);
        delete b.top[c.side];
        if (c.bestBid !== undefined) b.top.BUY = tick(c.bestBid) || null;
        if (c.bestAsk !== undefined) b.top.SELL = tick(c.bestAsk) < 10_000 && tick(c.bestAsk) > 0 ? tick(c.bestAsk) : null;
        const norm = yesOrder(leg, c.side, Number(c.price));
        return { ...norm, size: this.depth(norm.side, tick(norm.price)) };
      });
      if (!this.ready) return;
      this.queue.event({ ...stamp, type: 'price_change', changes });
    } else {
      b.top = { BUY: tick(e.bestBid) || null, SELL: e.bestAsk > 0 && e.bestAsk < 1 ? tick(e.bestAsk) : null };
      if (!this.ready) return;
    }
    publishTop();
  }
}
