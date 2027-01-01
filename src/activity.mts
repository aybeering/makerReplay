import type { MarketEvent } from './makerQueue.mts';
import { printIdentity } from './orderBook.mts';

export type Regime = 'quiet' | 'pulse';
export type Activity = { regime: Regime; bookUpdates: number; trades: number; tradeShares: number;
  usualBookUpdates: number; usualTradeShares: number };
type Totals = { at: number; books: number; trades: number; microShares: number };
export interface ActivityOptions { blockMs: number; referenceBlocks: number; quantile: number }
export function checkActivityOptions(o: ActivityOptions) {
  if (!(Number.isSafeInteger(o.blockMs) && o.blockMs > 0 && Number.isSafeInteger(o.referenceBlocks) && o.referenceBlocks > 0 &&
      Number.isSafeInteger(o.blockMs * (o.referenceBlocks + 1)) && o.quantile > 0 && o.quantile <= 1)) throw Error('Invalid activity window or quantile');
}
const zero: Totals = { at: -Infinity, books: 0, trades: 0, microShares: 0 };
const percentile = (xs: number[], q: number) => xs.sort((a, b) => a - b)[Math.ceil(q * xs.length) - 1];

/** One market, in local receive order. A dispatch at t only uses messages strictly before t. */
export class MakerActivity {
  private rows: Totals[] = [];
  private seenPrints = new Set<string>();
  private ready = [false, false];
  private sequence: (bigint | undefined)[] = [];
  private readyAt = Infinity;
  readonly tokens: readonly string[];
  readonly options: Readonly<ActivityOptions>;
  readonly historyMs: number;
  private readonly depthLeg?: 0 | 1;
  constructor(tokens: readonly string[], options: ActivityOptions, depthLeg?: 0 | 1) {
    checkActivityOptions(options);
    this.depthLeg = depthLeg;
    this.tokens = tokens; this.options = Object.freeze({ ...options });
    this.historyMs = (options.referenceBlocks + 1) * options.blockMs;
  }
  gap() {
    this.rows = []; this.ready = [false, false]; this.sequence = [];
    this.readyAt = Infinity; this.seenPrints.clear();
  }
  feed(at: number, event: MarketEvent) {
    const leg = this.tokens.indexOf(event.assetId);
    if (leg < 0) return;
    let book = 0, trade = 0, microShares = 0;
    if (event.type === 'last_trade_price') {
      if (!Number.isFinite(this.readyAt)) return;
      const id = printIdentity(event, leg);
      if (this.seenPrints.has(id)) return;
      this.seenPrints.add(id); trade = 1; microShares = Math.round(1e6 * event.size);
    } else {
      if (event.sequence !== undefined) {
        const seq = BigInt(event.sequence), previous = this.sequence[leg];
        if (previous !== undefined && seq <= previous) return;
        if (previous !== undefined && seq > previous + 1n && event.type !== 'book') {
          this.ready[leg] = false; this.readyAt = Infinity;
        }
        this.sequence[leg] = seq;
      }
      if (event.type === 'book') {
        this.ready[leg] = true;
        const ready = this.depthLeg === undefined ? this.ready.every(Boolean) : this.ready[this.depthLeg];
        if (ready && this.readyAt === Infinity) this.readyAt = at;
      }
      if (event.type === 'best_bid_ask' || this.readyAt === Infinity) return;
      book = 1;
    }
    const prev = this.rows.at(-1) ?? zero;
    const row = { at, books: prev.books + book, trades: prev.trades + trade, microShares: prev.microShares + microShares };
    if (at === prev.at) this.rows[this.rows.length - 1] = row;
    else this.rows.push(row);
    if (this.rows.length % 8192 === 0) {
      const first = this.lowerBound(at - this.historyMs);
      if (first > 1) this.rows.splice(0, first - 1);
    }
  }
  private lowerBound(at: number) {
    let lo = 0, hi = this.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.rows[mid].at < at) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  before(at: number): Activity | undefined {
    const { blockMs, referenceBlocks, quantile } = this.options;
    if (at - this.readyAt < this.historyMs) return;
    const totals = (t: number) => this.rows[this.lowerBound(t) - 1] ?? zero;
    const end = totals(at), start = totals(at - blockMs);
    const bookUpdates = end.books - start.books, trades = end.trades - start.trades;
    const currentVolume = end.microShares - start.microShares;
    const books: number[] = [], volumes: number[] = [];
    let right = start;
    for (let i = 2; i <= referenceBlocks + 1; i++) {
      const left = totals(at - i * blockMs);
      books.push(right.books - left.books); volumes.push(right.microShares - left.microShares);
      right = left;
    }
    const usualBookUpdates = percentile(books, quantile), normalVolume = percentile(volumes, quantile);
    return { regime: bookUpdates > usualBookUpdates || currentVolume > normalVolume ? 'pulse' : 'quiet',
      bookUpdates, trades, tradeShares: currentVolume / 1e6, usualBookUpdates, usualTradeShares: normalVolume / 1e6 };
  }
}
