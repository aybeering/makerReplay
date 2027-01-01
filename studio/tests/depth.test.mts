import assert from 'node:assert/strict';
import test from 'node:test';
import { runBacktest } from '../../src/index.mts';
import type { MakerInput, MakerMarket, MarketEvent, ReplayTape } from '../../src/index.mts';
import { projectTape } from '../scripts/depth.mts';

const market: MakerMarket = {
  id: 'm',
  tokens: ['A', 'B'],
  openMs: 100,
  endMs: 500,
  minSize: 1,
  tickSize: 0.01,
  depthLeg: 0,
};
const feed = (event: MarketEvent, at = event.timestamp): MakerInput => ({
  kind: 'feed',
  market: market.id,
  at,
  event,
});
const book = (timestamp: number, size = 1, at = timestamp, sequence?: number) =>
  feed(
    {
      type: 'book',
      assetId: 'A',
      timestamp,
      sequence,
      bids: [{ price: 0.3, size }],
      asks: [{ price: 0.6, size: 2 }],
    },
    at,
  );
const tape = (inputs: MakerInput[]): ReplayTape => ({
  version: 1,
  cashUsd: 10,
  markets: [market],
  inputs: [...inputs, { kind: 'outcome', market: 'm', at: 510, winner: 0 }],
});
function project(inputs: MakerInput[], until?: number) {
  const source = tape(inputs);
  return projectTape(source, runBacktest(source, { until }))[0];
}

test('the original tape, calendar and recording horizon bind the projection', () => {
  const source = tape([book(100)]);
  const report = runBacktest(source);
  assert.throws(() => projectTape(tape([book(100, 2)]), report), /fingerprint/);
  assert.throws(
    () => projectTape(source, { ...report, markets: [{ ...market, endMs: 501 }] }),
    /definitions/,
  );
  const result = project([book(99, 1, 100.5), book(111, 2, 140), book(114, 3, 120)], 120);
  assert.deepEqual(
    result.venue.map((r) => r[0]),
    [99, 114],
  );
  assert.deepEqual(
    result.local.map((r) => r[0]),
    [100.5, 120],
  );
  const boundary = project([book(100), book(200, 4, 199), book(500, 3)]);
  assert.deepEqual(
    boundary.venue.map((r) => r[0]),
    [100],
  );
});

test('each clock retains fractional times and stable ties, with no local backfill', () => {
  const data = project([
    book(100, 1, 100.75),
    book(102, 2, 121.5),
    book(102.25, 3, 110),
    book(125, 4, 126),
    book(125, 5, 126),
  ]);
  const bids = (frames: typeof data.venue) => frames.map(([at, bids]) => [at, bids[0][1]]);
  assert.deepEqual(bids(data.venue), [
    [100, 1],
    [102, 2],
    [102.25, 3],
    [125, 5],
  ]);
  assert.deepEqual(bids(data.local), [
    [100.75, 1],
    [110, 3],
    [126, 5],
  ]);
});

test('dual-token L2 takes the larger equivalent size and sorts the best five levels', () => {
  const source = tape([
    book(100, 3),
    feed({
      type: 'book',
      assetId: 'B',
      timestamp: 101,
      bids: [{ price: 0.4, size: 4 }],
      asks: [0.8, 0.7, 0.68, 0.66, 0.65, 0.64, 0.62].map((price) => ({ price, size: 6 })),
    }),
  ]);
  source.markets = [{ ...market, depthLeg: undefined }];
  const data = projectTape(source, runBacktest(source))[0];
  assert.deepEqual(data.local, [
    [100, [], []],
    [
      101,
      [
        [0.38, 6],
        [0.36, 6],
        [0.35, 6],
        [0.34, 6],
        [0.32, 6],
      ],
      [[0.6, 4]],
    ],
  ]);
  assert.deepEqual(data.venue, data.local);
});

test('top-only quotes flag divergent levels without synthesizing depth', () => {
  const data = project([
    book(100),
    feed({ type: 'best_bid_ask', assetId: 'A', timestamp: 101, bestBid: 0.4, bestAsk: 0.6 }, 120),
    book(130),
  ]);
  assert.deepEqual(data.venueMismatch, [101]);
  assert.deepEqual(data.localMismatch, [120]);
  assert.deepEqual(
    data.local.map(([at, bids]) => [at, bids[0][0]]),
    [
      [100, 0.3],
      [120, 0.3],
      [130, 0.3],
    ],
  );
});

test('sequence jumps and disconnects clear both views until a fresh snapshot', () => {
  const data = project([
    book(100, 1, 100, 1),
    feed(
      {
        type: 'price_change',
        assetId: 'A',
        timestamp: 110,
        sequence: 3,
        changes: [{ price: 0.3, size: 3, side: 'BUY' }],
      },
      115,
    ),
    book(120, 1, 120, 4),
    { kind: 'gap', market: 'm', at: 130, reason: 'disconnected' },
    feed({
      type: 'price_change',
      assetId: 'A',
      timestamp: 135,
      changes: [{ price: 0.3, size: 5, side: 'BUY' }],
    }),
    book(140, 7, 145),
  ]);
  assert.deepEqual(
    data.venue.map(([t, bids]) => [t, bids[0]?.[1]]),
    [
      [100, 1],
      [110, undefined],
      [120, 1],
      [130, undefined],
      [140, 7],
    ],
  );
  assert.deepEqual(
    data.local.map(([t, bids]) => [t, bids[0]?.[1]]),
    [
      [100, 1],
      [115, undefined],
      [120, 1],
      [130, undefined],
      [145, 7],
    ],
  );
});

test('mirrored trade reports become one public print at the earliest receipt', () => {
  const first = feed(
    {
      type: 'last_trade_price',
      timestamp: 115,
      assetId: 'A',
      side: 'BUY',
      price: 0.6,
      size: 4,
      executionId: 'trade',
    },
    124,
  );
  const mirror = feed(
    {
      type: 'last_trade_price',
      timestamp: 115,
      assetId: 'B',
      side: 'SELL',
      price: 0.4,
      size: 4,
      executionId: 'trade',
    },
    119.75,
  );
  assert.deepEqual(project([book(100), first, mirror]).trades, [[115, 119.75, 'BUY', 0.6, 4]]);
  assert.deepEqual(project([book(100), first, mirror], 119.5).trades, []);
});

test('a lazy source is checked against the recorded digest, including pre-open depth', () => {
  const source = tape([]);
  let size = 2;
  source.marketFeeds = [{ market: 'm', fromMs: 90, load: () => [book(95, size)] }];
  const report = runBacktest(source);
  assert.equal(projectTape(source, report)[0].venue[0][0], 95);
  size++;
  assert.throws(() => projectTape(source, report), /fingerprint/);
});

test('projection never copies arbitrary inputs or identifiers into public depth', () => {
  const marker = 'excluded-synthetic-detail';
  const source = tape([
    book(100),
    { kind: 'signal', at: 101, market: 'm', payload: { label: marker } },
    { kind: 'command', at: 102, market: 'm', action: { kind: 'cancel', id: marker } },
    feed({
      type: 'last_trade_price',
      timestamp: 104,
      assetId: 'A',
      side: 'BUY',
      price: 0.6,
      size: 1,
      executionId: marker,
    }),
  ]);
  const projection = projectTape(source, runBacktest(source));
  assert.equal(projection[0].trades.length, 1);
  assert.equal(JSON.stringify(projection).includes(marker), false);
});
