import type { BacktestReport, BookSnapshot, MakerInput, MakerMarket, ReplayTape } from '../../src/index.mts';
import { BinaryBook, printIdentity, yesOrder } from '../../src/orderBook.mts';
import { recording } from '../../src/recording.mts';
import { parseTape } from '../../src/tape.mts';

import type { Depth, Frame, Print } from '../src/schema.mts';

type Update = Extract<MakerInput, { kind: 'feed' | 'gap' }>;
const levels = (rows: BookSnapshot['bids']) => rows.slice(0, 5).map(({ price, size }) => [price, size]);
const same = (a: number[][], b: number[][]) =>
  a.length === b.length && a.every(([price, size], i) => price === b[i][0] && size === b[i][1]);

/** Public leg-0 display, independent of simulated orders and scenario queue assumptions. */
function projectMarket(spec: MakerMarket, updates: Update[]): Depth {
  const trades = new Map<string, Print>();

  function collectPrint(row: Extract<Update, { kind: 'feed' }>) {
    const event = row.event;
    if (event.type !== 'last_trade_price') return;
    const leg = spec.tokens.indexOf(event.assetId);
    const { side, price } = yesOrder(leg, event.side, event.price);
    const id = printIdentity(event, leg);
    const prev = trades.get(id);
    if (!prev) trades.set(id, [event.timestamp, row.at, side, price, event.size]);
    else {
      if (prev[2] !== side || prev[3] !== price || prev[4] !== event.size)
        throw Error('Conflicting public trade identity');
      // A mirrored copy can be delivered before the first copy in venue order.
      prev[1] = Math.min(prev[1], row.at);
    }
  }

  function project(local: boolean) {
    const book = new BinaryBook(spec.tokens, true, undefined, spec.depthLeg);
    const latest = new Map<string, number>();
    const frames: Frame[] = [],
      mismatch: number[] = [];
    const time = (row: Update) => (local || row.kind === 'gap' ? row.at : row.event.timestamp);
    // At a tie the venue processes public events before a disconnect. Local events
    // keep the original receipt order. A cursor shows the last state at its time.
    const ordered = updates
      .slice()
      .sort((a, b) => time(a) - time(b) || (local ? 0 : Number(a.kind === 'gap') - Number(b.kind === 'gap')));
    let diverged = false;
    for (let i = 0; i < ordered.length;) {
      const at = time(ordered[i]);
      let changed = false;
      do {
        const row = ordered[i++];
        if (row.kind === 'gap') {
          book.disconnect();
          latest.clear();
        } else {
          const e = row.event;
          if (e.type === 'last_trade_price') {
            if (local) continue;
            collectPrint(row);
          } else if (local) {
            if (e.timestamp < (latest.get(e.assetId) ?? -Infinity)) continue;
            latest.set(e.assetId, e.timestamp);
          }
          // BinaryBook invalidates depth on a sequence gap until fresh snapshots.
          book.publicEvent(e, () => {});
          if (e.type === 'last_trade_price') continue;
        }
        changed = true;
      } while (i < ordered.length && time(ordered[i]) === at);
      if (!changed) continue;
      const snap = book.ready ? book.queue.snapshot(spec.tokens[0]) : null;
      const bids = snap ? levels(snap.bids) : [],
        asks = snap ? levels(snap.asks) : [];
      const conflict =
        !!snap &&
        (book.crossed || snap.bestBid !== (bids[0]?.[0] ?? null) || snap.bestAsk !== (asks[0]?.[0] ?? null));
      const prev = frames.at(-1);
      if (prev && diverged === conflict && same(prev[1], bids) && same(prev[2], asks)) continue;
      frames.push([at, bids, asks]);
      if (conflict) mismatch.push(at);
      diverged = conflict;
    }
    return { frames, mismatch };
  }

  const venue = project(false),
    local = project(true);
  return {
    market: spec.id,
    venue: venue.frames,
    local: local.frames,
    trades: [...trades.values()],
    venueMismatch: venue.mismatch,
    localMismatch: local.mismatch,
  };
}

/** Bind the original normalized tape to this run before exposing any chart data.
 * Neither strategy inputs nor order details are copied to this projection. */
export function projectTape(
  input: ReplayTape,
  report: Pick<BacktestReport, 'metadata' | 'markets'>,
): Depth[] {
  const tape = parseTape(input);
  const { metadata, markets } = report;
  if (metadata.until !== null && !Number.isFinite(metadata.until)) throw Error('Invalid recording horizon');
  if (
    markets.length !== tape.markets.length ||
    tape.markets.some((spec, i) => {
      const m = markets[i];
      return (
        m.id !== spec.id ||
        m.openMs !== spec.openMs ||
        m.endMs !== spec.endMs ||
        m.tokens[0] !== spec.tokens[0] ||
        m.tokens[1] !== spec.tokens[1] ||
        m.depthLeg !== spec.depthLeg
      );
    })
  )
    throw Error('Market definitions do not match the report');
  const until = metadata.until ?? Infinity;
  const source = recording(tape, until, metadata.tickPolicy === 'infer-extremes');
  const session = source.open();
  const byMarket = new Map(tape.markets.map((spec) => [spec.id, { spec, updates: [] as Update[] }]));
  function collect(inputs: MakerInput[]) {
    for (const row of inputs) {
      if (row.at > until || (row.kind !== 'feed' && row.kind !== 'gap')) continue;
      const { spec, updates } = byMarket.get(row.market)!;
      if (row.kind === 'feed' && (row.event.timestamp > row.at || row.event.timestamp >= spec.endMs))
        continue;
      updates.push(row);
    }
  }
  collect(source.inputs);
  for (const feed of session.feeds) if (feed.fromMs <= until) collect(feed.load());
  session.finish();
  if (source.identity().tapeSha256 !== metadata.tapeSha256)
    throw Error('Tape fingerprint does not match the report');
  return [...byMarket.values()].map(({ spec, updates }) => projectMarket(spec, updates));
}
