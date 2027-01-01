import { MakerQueue, initialProfile } from './makerQueue.mts';
import type { QueueProfile } from './makerQueue.mts';
import type { ImmediateOrder } from './contracts.mts';
import type { Liquidity } from './taker.mts';
import { micro, units } from './wallet.mts';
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
  depthAt?: number;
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
  private used = { BUY: new Map<number, number>(), SELL: new Map<number, number>() };
  private prints = { BUY: new Map<number, number>(), SELL: new Map<number, number>() };
  private publishedAt = { BUY: new Map<number, number>(), SELL: new Map<number, number>() };
  private snapshotAt = -Infinity;
  private identified = new Map<string, string>();
  private native = [new NativeBook(), new NativeBook()];
  private resting = new Set<ReturnType<MakerQueue['place']>>();
  private coarseIds = new Map<string, { leg: number; affected: boolean }>();
  readonly tokens: [string, string];
  readonly queue: MakerQueue;
  readonly overlap: boolean;
  private readonly depthLeg?: 0 | 1;
  constructor(tokens: [string, string], overlap = false, profile: QueueProfile = initialProfile, depthLeg?: 0 | 1) {
    this.tokens = tokens; this.queue = new MakerQueue(tokens, profile); this.overlap = overlap; this.depthLeg = depthLeg;
  }
  get ready() { return this.depthLeg === undefined ? this.native.every(b => b.seen) : this.native[this.depthLeg].seen; }
  get crossed() {
    const bid = this.best('BUY'), ask = this.best('SELL');
    return bid !== null && ask !== null && bid >= ask;
  }
  age(at: number) {
    if (!this.ready) return null;
    return at - (this.depthLeg === undefined ? Math.min(...this.native.map(b => b.depthAt!)) : this.native[this.depthLeg].depthAt!);
  }
  disconnect() {
    this.native = [new NativeBook(), new NativeBook()];
    for (const side of ['BUY', 'SELL'] as const) {
      this.used[side].clear(); this.prints[side].clear(); this.publishedAt[side].clear();
    }
    this.snapshotAt = -Infinity;
    this.queue.invalidate(this.tokens[0]);
  }
  place(intent: Intent, at: number, afterSweep = false) {
    const leg = this.tokens.indexOf(intent.assetId);
    const normalized = yesOrder(leg, intent.side, intent.price);
    // Historical L2 still shows levels removed by our own earlier sweeps.
    const contra = flip(normalized.side);
    const cleared = (this.used[contra].size > 0 || this.prints[contra].size > 0) && !this.wouldCross(normalized,1);
    const swept = units(this.used[normalized.side].get(tick(normalized.price)) ?? 0);
    const order = this.queue.place({ ...intent, assetId: this.tokens[0], ...normalized },
      at, afterSweep || cleared ? at : undefined, swept);
    this.queue.advance(at);
    if (order.status === 'resting') this.resting.add(order);
    return order;
  }
  cancel(id: string, at: number) {
    this.queue.cancel(id, at);
    this.queue.advance(at);
    this.resting.delete(this.queue.orders.get(id)!);
  }
  private wouldCross({side,price}: Pick<Intent,'side'|'price'>, fraction: number) {
    const levels = this.liquidity({leg:0,side,price},fraction);
    return !levels || levels.some(l => (l.self || l.available>0) && (side==='BUY' ? l.price <= price : l.price >= price));
  }
  crossedResting(fraction = 1) {
    const ids: string[] = [];
    if (!this.ready || !this.resting.size) return ids;
    const { bestBid, bestAsk } = this.queue.top(this.tokens[0]);
    for (const o of this.resting) {
      if (o.status !== 'resting') this.resting.delete(o);
      else if (o.side === 'BUY' ? bestAsk !== null && bestAsk <= o.price : bestBid !== null && bestBid >= o.price) {
        if (this.wouldCross(o,fraction)) ids.push(o.id);
      }
    }
    return ids;
  }
  private depth(side: Side, p: number) {
    const a = this.native[0].levels[side].get(p) ?? 0, b = this.native[1].levels[flip(side)].get(10_000 - p) ?? 0;
    return this.overlap ? Math.max(a, b) : a + b;
  }
  // Equivalent asks on the two streams may be the same liquidity. Never add them for a taker.
  private displayed(side: Side, p: number) {
    return micro(Math.max(this.native[0].levels[side].get(p) ?? 0, this.native[1].levels[flip(side)].get(10_000 - p) ?? 0));
  }
  private refresh(side: Side, p: number) {
    const depth = this.displayed(side, p);
    const used = Math.min(depth, this.used[side].get(p) ?? 0);
    if (used) this.used[side].set(p, used); else this.used[side].delete(p);
    this.prints[side].delete(p);
  }
  /** Immutable historical quotes plus a local consumption overlay shared by all orders in the path. */
  liquidity(order: Pick<ImmediateOrder,'leg'|'side'|'price'>, fraction: number): Liquidity[] | null {
    const side = flip(yesOrder(order.leg, order.side, order.price).side);
    const prices = new Set([...this.native[0].levels[side].keys(),
      ...Array.from(this.native[1].levels[flip(side)].keys(), p => 10_000 - p)]);
    const self = new Set<number>();
    for (const o of this.resting) {
      if (o.status !== 'resting') this.resting.delete(o);
      else if (o.side === side) { self.add(tick(o.price)); prices.add(tick(o.price)); }
    }
    const sorted = [...prices].sort((a,b) => side === 'BUY' ? b-a : a-b);
    // A top-only change cannot supply executable depth at a new best price.
    if ((sorted.find(p => this.displayed(side, p) > 0) ?? null) !== this.best(side)) return null;
    return sorted.map(p => {
      const displayed = this.displayed(side, p);
      const remaining = Math.max(0, displayed - (this.prints[side].get(p) ?? 0));
      const used = this.used[side].get(p) ?? 0;
      return {
        price: (order.leg === 0 ? p : 10_000 - p) / 10_000,
        available: Math.max(0, Math.floor(remaining * fraction) - used), self: self.has(p),
        debit: (qty: number) => this.used[side].set(p, used + qty),
      };
    });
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
    if (this.depthLeg !== undefined && leg !== this.depthLeg && e.type !== 'last_trade_price')
      throw Error('Unexpected depth source for single-token recording');
    const b = this.native[leg], stamp = { assetId: this.tokens[0], timestamp: e.timestamp };
    if (e.type === 'last_trade_price') {
      if (!this.ready) return;
      const norm = yesOrder(leg, e.side, e.price);
      const evidence = printIdentity(e, leg);
      const makerSide = e.makerSide ? yesOrder(leg, e.makerSide, e.price).side : flip(norm.side);
      if (e.executionId) {
        const trade = [norm.side,makerSide,tick(norm.price),micro(e.size)].join('/');
        const prev = this.identified.get(evidence);
        if (prev && prev !== trade) onIssue('conflictingPrintIdentity');
        this.identified.set(evidence,trade);
      } else {
        const affected = Array.from(this.resting).some(o => o.status === 'resting' && o.side === makerSide &&
          (makerSide === 'BUY' ? o.price >= norm.price : o.price <= norm.price));
        const earlier = this.coarseIds.get(evidence);
        if ((!e.transactionHash && affected) || (earlier?.leg === leg && (affected || earlier.affected))) onIssue('ambiguousPrintIdentity');
        if (!earlier) this.coarseIds.set(evidence, { leg, affected });
      }
      if (!this.queue.event({ ...e, ...stamp, ...norm, makerSide, executionId: evidence })) return;
      const px = tick(norm.price);
      // A same-timestamp absolute update is authoritative regardless of frame order.
      if (this.snapshotAt !== e.timestamp && this.publishedAt[makerSide].get(px) !== e.timestamp)
        this.prints[makerSide].set(px, (this.prints[makerSide].get(px) ?? 0) + micro(e.size));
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
    if (e.type === 'book' || (e.type === 'price_change' && e.changes.length)) b.depthAt = e.timestamp;
    if (e.type === 'book') {
      this.snapshotAt = e.timestamp;
      b.top = {};
      for (const [side, levels] of [['BUY', e.bids], ['SELL', e.asks]] as const) {
        b.levels[side].clear();
        for (const l of levels) {
          const size = Number(l.size) - (l.ownSize ?? 0);
          if (size > 0) b.levels[side].set(tick(l.price), size);
        }
      }
      b.seen = true;
      if (!this.ready) return;
      for (const side of ['BUY','SELL'] as const) {
        for (const p of new Set([...this.used[side].keys(), ...this.prints[side].keys()])) this.refresh(side, p);
      }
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
        this.refresh(norm.side, tick(norm.price));
        this.publishedAt[norm.side].set(tick(norm.price),e.timestamp);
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
