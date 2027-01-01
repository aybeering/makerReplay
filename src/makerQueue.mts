import { minimumRemainder } from './rules.mts';

/** One binary market. Public prices are dollars, internal price keys are 1/10,000 dollar. */
export type Side = 'BUY' | 'SELL';
type Level = { price: number | string; size: number | string; ownSize?: number };
type Change = Level & { side: Side; bestBid?: number | string; bestAsk?: number | string };
type Sequence = number | string;
type Stamp = { assetId: string; timestamp: number; sequence?: Sequence };
export type MarketEvent = Stamp & (
  | { type: 'book'; bids: Level[]; asks: Level[] }
  | { type: 'price_change'; changes: Change[] }
  | { type: 'best_bid_ask'; bestBid: number; bestAsk: number }
  | { type: 'last_trade_price'; side: Side; price: number; size: number; executionId?: string; transactionHash?: string; makerSide?: Side }
);
export type Intent = { id: string; assetId: string; side: Side; price: number; size: number };
export type QueueProfile = { aheadFraction: number; joinAheadFraction: number; cancelCreditFraction?: number;
  entryLatencyMs: number; cancelLatencyMs: number };
// Unsampled FIFO: join at the back and credit trades; an unclassified L2 decrease alone earns no fill priority.
export const initialProfile: QueueProfile = { aheadFraction: 1, joinAheadFraction: 0, cancelCreditFraction: 0,
  entryLatencyMs: 0, cancelLatencyMs: 0 };
const ticks = (price: number | string) => Math.round(Number(price) * 10_000);
const opposite = (side: Side): Side => side === 'BUY' ? 'SELL' : 'BUY';
const epsilon = 1e-9;
const shares = (n: number) => Math.round(n * 1e6) / 1e6;

export interface BookSnapshot {
  sequence: number;
  fullDepth: boolean;
  sourceSequence?: Sequence;
  timestamp?: number;
  bids: { price: number; size: number }[];
  asks: { price: number; size: number }[];
  bestBid: number | null;
  bestAsk: number | null;
}
export interface Ticket extends Intent {
  sentAt: number;
  arrivedAt?: number;
  arrivalBook?: BookSnapshot;
  queueAheadAtArrival?: number;
  cancelledRemainder?: number;
  externalAhead: number;
  flowAhead: number;
  filled: number;
  status: 'pending' | 'resting' | 'filled' | 'cancelled' | 'rejected' | 'expired';
}
export interface MakerFill { orderId: string; timestamp: number; price: number; size: number; through?: true }

// External shares and our own earlier orders are consumed from one FIFO budget.
class PriceQueue {
  known: boolean;
  depthAt?: number;
  published = 0;
  externalPublished = 0;
  shown = 0;
  orders: Ticket[] = [];

  constructor(known: boolean) { this.known = known; }

  join(order: Ticket, fraction: number, visible?: number) {
    const earlier = this.orders.at(-1);
    const remaining = visible ?? this.shown;
    order.externalAhead = shares(Math.max(remaining * fraction, earlier?.externalAhead ?? 0));
    order.flowAhead = shares(order.externalAhead + (earlier ? earlier.flowAhead - earlier.externalAhead : 0));
    if (this.known) order.queueAheadAtArrival = order.externalAhead + this.orders.reduce((sum, o) => sum + o.size - o.filled, 0);
    this.orders.push(order);
  }

  resize(size: number, profile: QueueProfile) {
    for (const order of this.orders) {
      const next = shares(this.known ? this.estimate(order.externalAhead, size, profile.joinAheadFraction) : size * profile.aheadFraction);
      const change = next - order.externalAhead;
      // Public depth can disappear before its trade prints. Only the fitted cancellation
      // fraction advances executable priority; the rest must be paid by a subsequent print.
      order.flowAhead = shares(order.flowAhead + (change >= 0 ? change : change * (profile.cancelCreditFraction ?? 0)));
      order.externalAhead = next;
    }
    this.known = true;
    this.shown = size;
  }

  estimate(ahead: number, size: number, joinFraction: number) {
    // An unassigned withdrawal is distributed proportionally ahead/behind.
    return size >= this.shown ? ahead + (size - this.shown) * joinFraction : ahead * size / this.shown;
  }

  consume(budget: number, fill: (order: Ticket, size: number) => void) {
    let externalSpent = 0;
    for (const order of this.orders) {
      const gap = Math.max(0, order.flowAhead - externalSpent);
      const consumed = Math.min(gap, budget);
      externalSpent += consumed;
      budget -= consumed;
      order.flowAhead = shares(gap - consumed);
      order.externalAhead = Math.min(order.externalAhead, order.flowAhead);
      const size = shares(Math.min(budget, order.size - order.filled));
      if (size > epsilon) {
        fill(order, size);
        budget -= size;
      }
    }
    this.orders = this.orders.filter(order => order.status === 'resting');
    return shares(budget);
  }
}

class AssetBook {
  sides = { BUY: new Map<number, PriceQueue>(), SELL: new Map<number, PriceQueue>() };
  sequence = 0;
  fullDepth = false;
  sourceSequence?: Sequence;
  timestamp?: number;
  snapshotAt?: number;
  top: Partial<Record<Side, number | null>> = {};
  cached?: BookSnapshot;

  level(side: Side, tick: number) {
    const levels = this.sides[side];
    let level = levels.get(tick);
    if (!level) levels.set(tick, level = new PriceQueue(this.fullDepth));
    return level;
  }

  best(side: Side): number | null {
    if (this.top[side] !== undefined) return this.top[side];
    let best: number | null = null;
    for (const [tick, level] of this.sides[side]) {
      if (level.published > 0 && (best === null || (side === 'BUY' ? tick > best : tick < best))) best = tick;
    }
    return best === null ? null : best / 10_000;
  }

  snapshot(): BookSnapshot {
    if (this.cached) return this.cached;
    const levels = (side: Side) => Array.from(this.sides[side], ([tick, level]) =>
      ({ price: tick / 10_000, size: level.published })).filter(level => level.size > 0)
      .sort((a, b) => side === 'BUY' ? b.price - a.price : a.price - b.price);
    this.cached = { sequence: this.sequence, fullDepth: this.fullDepth, sourceSequence: this.sourceSequence, timestamp: this.timestamp,
      bids: levels('BUY'), asks: levels('SELL'), bestBid: this.best('BUY'), bestAsk: this.best('SELL') };
    return this.cached;
  }
}

type Command = { at: number; kind: 'place' | 'cancel'; order: Ticket; accepted?: boolean; visible?: number };
export class MakerQueue {
  readonly tokens: readonly [string, string];
  readonly profile: QueueProfile;
  readonly orders = new Map<string, Ticket>();
  readonly fills: MakerFill[] = [];
  private books: Map<string, AssetBook>;
  private commands: Command[] = [];
  private executions = new Set<string>();
  private depths = new Set<PriceQueue>();
  private depthTime?: number;
  readonly gaps: { token: string; expected: string; received: string; timestamp: number }[] = [];
  onGap?: (gap: { token: string; expected: string; received: string; timestamp: number }) => void;
  lastEventAt?: number;

  constructor(tokens: readonly [string, string], profile = initialProfile) {
    this.tokens = tokens;
    this.profile = profile;
    this.books = new Map(tokens.map(token => [token, new AssetBook()]));
  }

  top(token: string) {
    const book = this.books.get(token)!;
    return { fullDepth: book.fullDepth, bestBid: book.best('BUY'), bestAsk: book.best('SELL') };
  }

  applyFills(fills: MakerFill[], tickets: Pick<Ticket, 'id' | 'filled' | 'status'>[]) {
    this.fills.length = 0;
    for (const f of fills) this.fills.push(f);
    for (const observed of tickets) {
      const order = this.orders.get(observed.id);
      if (!order) continue;
      order.filled = observed.filled;
      if (order.status === 'expired' || order.status === 'cancelled' || observed.status === 'pending') continue;
      const level = this.books.get(order.assetId)!.level(order.side, ticks(order.price));
      if (observed.status === 'resting' && !level.orders.includes(order)) level.orders.push(order);
      if (observed.status !== 'resting') level.orders = level.orders.filter(o => o !== order);
      order.status = observed.status;
    }
  }
  invalidate(token: string) {
    const book = this.books.get(token)!;
    book.fullDepth = false;
    book.cached = undefined;
  }

  snapshot(token: string) { return this.books.get(token)!.snapshot(); }

  mid(token: string) {
    const book = this.books.get(token)!;
    const bid = book.best('BUY'), ask = book.best('SELL');
    return bid !== null && ask !== null ? (bid + ask) / 2 : null;
  }

  queueAhead(id: string) {
    const order = this.orders.get(id)!;
    if (order.status !== 'resting') return undefined;
    const level = this.books.get(order.assetId)!.level(order.side, ticks(order.price));
    if (!level.known) return undefined;
    let ahead = this.depths.has(level)
      ? level.estimate(order.externalAhead, level.externalPublished, this.profile.joinAheadFraction) : order.externalAhead;
    for (const earlier of level.orders) {
      if (earlier === order) break;
      ahead += earlier.size - earlier.filled;
    }
    return ahead;
  }

  place(intent: Intent, sentAt: number, venueArrival?: number, visible?: number) {
    const { id, assetId, side, price, size } = intent;
    const order: Ticket = { id, assetId, side, price, size, sentAt, externalAhead: 0, flowAhead: 0, filled: 0, status: 'pending' };
    this.orders.set(order.id, order);
    this.schedule({ at: venueArrival ?? sentAt + this.profile.entryLatencyMs, kind: 'place', order,
      accepted: venueArrival !== undefined, visible });
    return order;
  }

  cancel(id: string, sentAt: number, venueCancel?: number) {
    this.schedule({ at: venueCancel ?? sentAt + this.profile.cancelLatencyMs, kind: 'cancel', order: this.orders.get(id)! });
  }

  private schedule(command: Command) {
    const last = this.commands.at(-1);
    this.commands.push(command);
    if (last && last.at > command.at) this.commands.sort((a, b) => a.at - b.at);
  }

  private activate(order: Ticket, at: number, accepted?: boolean, visible?: number) {
    const book = this.books.get(order.assetId)!;
    const other = this.books.get(this.tokens[0] === order.assetId ? this.tokens[1] : this.tokens[0])!;
    order.arrivedAt = at;
    order.arrivalBook = book.snapshot();
    const tick = ticks(order.price);
    if (!accepted) {
      const crosses = (contra: number) => order.side === 'BUY' ? tick >= contra : tick <= contra;
      for (const [venue, side] of [[book, opposite(order.side)], [other, order.side]] as const) {
        const marketable = (px: number) => crosses(venue === book ? px : 10_000 - px);
        const top = venue.best(side);
        if ((top !== null && marketable(ticks(top))) ||
            Array.from(venue.sides[side]).some(([px, level]) => level.orders.length && marketable(px))) {
          order.status = 'rejected';
          return;
        }
      }
    }
    order.status = 'resting';
    const level = book.level(order.side, tick);
    const best = book.best(order.side);
    if (!level.known && best !== null && (order.side === 'BUY' ? order.price > best : order.price < best)) level.known = true;
    level.join(order, this.profile.aheadFraction, visible);
  }

  /** Public prints at a timestamp precede venue commands at that same timestamp. */
  advance(at: number, inclusive = true) {
    if (this.depthTime !== undefined && (this.depthTime < at || (inclusive && this.depthTime === at))) {
      for (const level of this.depths) level.resize(level.externalPublished, this.profile);
      this.depths.clear();
      this.depthTime = undefined;
    }
    while (this.commands.length && (inclusive ? this.commands[0].at <= at : this.commands[0].at < at)) {
      const { kind, at: due, order, accepted, visible } = this.commands.shift()!;
      if (kind === 'place' && order.status === 'pending') this.activate(order, due, accepted, visible);
      else if (kind === 'cancel' && order.status === 'pending') order.status = 'cancelled';
      else if (kind === 'cancel' && order.status === 'resting') {
        const level = this.books.get(order.assetId)!.level(order.side, ticks(order.price));
        level.orders = level.orders.filter(earlier => earlier !== order);
        order.status = 'cancelled';
      }
    }
  }

  finish(endMs: number) {
    this.advance(endMs, false);
    this.commands.length = 0;
    for (const o of this.orders.values()) {
      if (o.status === 'resting' || o.status === 'pending') o.status = 'expired';
    }
  }

  event(event: MarketEvent, betterTicks: readonly number[] = []) {
    const book = this.books.get(event.assetId)!;
    if (event.type !== 'last_trade_price' && event.sequence !== undefined && book.sourceSequence !== undefined &&
        BigInt(event.sequence) <= BigInt(book.sourceSequence) && (event.type !== 'book' || book.fullDepth)) return false;
    const older = event.sequence === undefined && book.timestamp !== undefined && event.timestamp < book.timestamp;
    if (older && (event.type === 'best_bid_ask' ||
        (event.type === 'book' && book.fullDepth && book.snapshotAt !== undefined && event.timestamp < book.snapshotAt))) return false;
    this.advance(event.timestamp, false);
    this.lastEventAt = Math.max(this.lastEventAt ?? event.timestamp, event.timestamp);
    if (event.type !== 'last_trade_price' && event.type !== 'book' && event.sequence !== undefined &&
        book.sourceSequence !== undefined && BigInt(event.sequence) > BigInt(book.sourceSequence) + 1n) {
      const gap = { token: event.assetId, expected: String(BigInt(book.sourceSequence) + 1n),
        received: String(event.sequence), timestamp: event.timestamp };
      this.gaps.push(gap);
      this.onGap?.(gap);
    }
    if (event.type === 'last_trade_price') {
      if (event.executionId !== undefined) {
        if (this.executions.has(event.executionId)) return false;
        this.executions.add(event.executionId);
      }
      this.trade(book, event.makerSide ?? opposite(event.side), ticks(event.price), event.size, event.timestamp, betterTicks);
      return true;
    }
    if (event.sequence !== undefined || (event.type === 'book' && !older)) book.sourceSequence = event.sequence;
    book.sequence++;
    if (!older) book.timestamp = event.timestamp;
    book.cached = undefined;
    this.depthTime = Math.max(this.depthTime ?? event.timestamp, event.timestamp);
    const publish = (side: Side, tick: number, size: number, ownSize = 0) => {
      const level = book.level(side, tick);
      // An unsequenced snapshot can follow newer deltas. Merge by price level.
      if (older && (event.timestamp < (level.depthAt ?? -Infinity) || event.timestamp < (book.snapshotAt ?? -Infinity))) return;
      level.depthAt = event.timestamp;
      level.published = size;
      level.externalPublished = Math.max(0, size - ownSize);
      this.depths.add(level);
    };
    if (event.type === 'book') {
      for (let i = this.gaps.length - 1; i >= 0; i--) if (this.gaps[i].token === event.assetId) this.gaps.splice(i, 1);
      if (!older) book.top = {};
      book.fullDepth = true;
      for (const [side, rows] of [['BUY', event.bids], ['SELL', event.asks]] as const) {
        for (const [tick, level] of book.sides[side]) if (level.published || !level.known) publish(side, tick, 0);
        for (const row of rows) publish(side, ticks(row.price), Number(row.size), row.ownSize);
      }
      book.snapshotAt = Math.max(book.snapshotAt ?? event.timestamp, event.timestamp);
    } else if (event.type === 'price_change') {
      for (const row of event.changes) {
        publish(row.side, ticks(row.price), Number(row.size), row.ownSize);
        if (older) continue;
        delete book.top[row.side];
        if (row.bestBid !== undefined) book.top.BUY = Number(row.bestBid) || null;
        if (row.bestAsk !== undefined) {
          const ask = Number(row.bestAsk);
          book.top.SELL = ask > 0 && ask < 1 ? ask : null;
        }
      }
    } else {
      book.top = { BUY: event.bestBid || null, SELL: event.bestAsk > 0 && event.bestAsk < 1 ? event.bestAsk : null };
    }
    return true;
  }

  stale(now: number, thresholdMs: number) {
    return this.lastEventAt !== undefined && now - this.lastEventAt > thresholdMs;
  }

  private trade(book: AssetBook, side: Side, price: number, size: number, timestamp: number, betterTicks: readonly number[]) {
    const level = book.level(side, price);
    if (!level.known || !(size > 0)) return;
    const fill = (order: Ticket, quantity: number) => {
      order.filled = shares(order.filled + quantity);
      const remaining = shares(order.size - order.filled);
      if (remaining < epsilon) order.status = 'filled';
      else if (remaining < minimumRemainder) {
        order.status = 'cancelled';
        order.cancelledRemainder = remaining;
      }
      this.fills.push({ orderId: order.id, timestamp, price: order.price, size: quantity,
        ...(ticks(order.price) !== price && { through: true as const }) });
    };
    // Opt-in counterfactual. Infer that the external queue at better prices cleared.
    // Every simulated fill still has to spend shares from this one identified print.
    let budget = size;
    for (const tick of betterTicks) {
      if (budget <= epsilon) break;
      const better = book.level(side, tick);
      for (const order of better.orders) order.flowAhead = order.externalAhead = 0;
      budget = better.consume(budget, fill);
    }
    if (budget > epsilon) level.consume(budget, fill);
    // Historical displayed depth reflects the original print, regardless of the scenario.
    level.shown = Math.max(0, level.shown - size);
    for (const order of level.orders) order.externalAhead = Math.min(order.externalAhead, level.shown);
  }
}
