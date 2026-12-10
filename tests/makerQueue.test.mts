import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MakerQueue, initialProfile } from '../src/makerQueue.mts';
import type { Intent, MarketEvent } from '../src/makerQueue.mts';

const tokens: [string, string] = ['up', 'down'];
const buy = (id: string, size = 5): Intent => ({ id, assetId: 'up', side: 'BUY', price: 0.48, size });
const book = (timestamp: number, depth = 10): MarketEvent => ({ type: 'book', timestamp, assetId: 'up',
  bids: [{ price: 0.48, size: depth }, { price: 0.471, size: 4 }], asks: [{ price: 0.5, size: 20 }] });
const print = (timestamp: number, size: number, executionId?: string): MarketEvent => ({
  type: 'last_trade_price', timestamp, assetId: 'up', side: 'SELL', price: 0.48, size, executionId,
});
const delta = (timestamp: number, size: number): MarketEvent => ({ type: 'price_change', timestamp,
  assetId: 'up', changes: [{ side: 'BUY', price: 0.48, size }] });

test('full sequenced book, absolute updates, top-only event and a stable arrival snapshot', () => {
  const q = new MakerQueue(tokens);
  q.event({ ...book(0), sequence: 80 });
  q.event({ ...delta(1, 6), sequence: 83 });
  q.event({ ...delta(2, 50), sequence: 82 });
  q.event({ type: 'best_bid_ask', assetId: 'up', timestamp: 3, bestBid: .481, bestAsk: .501 });
  const a = q.place(buy('a'), 4);
  q.advance(4);
  const snapshot = a.arrivalBook!;
  assert.deepEqual([snapshot.sequence, snapshot.sourceSequence, snapshot.bestBid], [3, 83, .481]);
  assert.deepEqual(snapshot.bids, [{ price: .48, size: 6 }, { price: .471, size: 4 }]);
  assert.equal(a.queueAheadAtArrival, 6);
  q.event({ type: 'book', assetId: 'up', timestamp: 5, bids: [], asks: [{ price: .51, size: 7 }] });
  assert.deepEqual(q.snapshot('up').bids, []);
  assert.equal(snapshot.bids.length, 2);
  assert.equal(q.queueAhead('a'), 0);
  assert.equal(q.fills.length, 0);
});

test('a delayed snapshot updates untouched depths without rewinding a newer bid or its queue', () => {
  const q = new MakerQueue(tokens);
  q.event({type:'book',assetId:'up',timestamp:100,bids:[{price:.31,size:30}],asks:[{price:.41,size:25}]});
  q.event({type:'price_change',assetId:'up',timestamp:120,
    changes:[{side:'BUY',price:.39,size:12,bestBid:.39,bestAsk:.41}]});
  q.event({type:'book',assetId:'up',timestamp:112,bids:[{price:.31,size:16}],asks:[{price:.41,size:10}]});
  q.event({type:'price_change',assetId:'up',timestamp:108,
    changes:[{side:'BUY',price:.31,size:99,bestBid:.31,bestAsk:.42}]});
  q.event({type:'best_bid_ask',assetId:'up',timestamp:111,bestBid:.31,bestAsk:.42});
  const o = q.place({...buy('maker'),price:.39},121);
  q.advance(121);
  assert.deepEqual([o.arrivalBook!.timestamp,o.arrivalBook!.bestBid,o.arrivalBook!.bestAsk,o.queueAheadAtArrival],
    [120,.39,.41,12]);
  assert.deepEqual(o.arrivalBook!.bids,[{price:.39,size:12},{price:.31,size:16}]);
  q.event({type:'last_trade_price',assetId:'up',timestamp:122,side:'SELL',price:.39,size:14});
  assert.equal(o.filled,2);
});

test('a pending arrival between two sequenced books records the earlier source sequence', () => {
  const q = new MakerQueue(tokens);
  q.event({ ...book(0), sequence: 10 });
  const order = q.place(buy('between'), 5);
  q.event({ ...delta(6, 20), sequence: 11 });
  assert.deepEqual([order.arrivalBook!.sourceSequence, order.queueAheadAtArrival], [10, 10]);
});

test('one print spends the common external ten shares only once, then fills five and three', () => {
  const q = new MakerQueue(tokens);
  q.event(book(0));
  const a = q.place(buy('a'), 1), b = q.place(buy('b'), 2);
  q.event(print(3, 18, 'tx:1'));
  q.event(print(4, 18, 'tx:1'));
  assert.deepEqual([a.queueAheadAtArrival, b.queueAheadAtArrival, a.filled, b.filled], [10, 15, 5, 3]);
  assert.equal(b.status, 'resting');
  q.event(print(5, 1, 'tx:2'));
  assert.equal(b.filled, 4);
});

test('absolute size and its same-time print debit ahead once in either arrival order', () => {
  for (const depthFirst of [false, true]) {
    const q = new MakerQueue(tokens);
    q.event(book(0));
    const a = q.place(buy('a'), 1);
    for (const e of depthFirst ? [delta(2, 4), print(2, 6)] : [print(2, 6), delta(2, 4)]) q.event(e);
    q.event(print(3, 5));
    assert.equal(a.filled, 1);
  }
});

test('partial match during cancel flight, print wins tie, replacement takes a fresh position', () => {
  const q = new MakerQueue(tokens, { ...initialProfile, entryLatencyMs: 5, cancelLatencyMs: 5 });
  q.event(book(0, 0));
  const a = q.place(buy('a'), 1);
  q.event(print(6, 4));
  q.cancel('a', 9);
  q.event(print(14, 2));
  q.event(delta(14, 8));
  const b = q.place(buy('b'), 15);
  q.event(print(21, 9));
  assert.deepEqual([a.arrivedAt, a.status, a.filled, b.queueAheadAtArrival, b.filled], [6, 'cancelled', 2, 8, 1]);
});

test('native maker side, complementary post-only rejection, exact print price and cutoff', () => {
  const q = new MakerQueue(tokens);
  q.event(book(0, 1));
  const crossed = q.place({ ...buy('cross'), assetId: 'down', price: .52 }, 1);
  const first = q.place({ ...buy('first', 2), side: 'SELL', price: .49 }, 1);
  const second = q.place({ ...buy('second', 5), side: 'SELL', price: .495 }, 1);
  q.event({ type: 'last_trade_price', assetId: 'up', timestamp: 2, side: 'SELL', makerSide: 'SELL', price: .50, size: 5 });
  assert.equal(q.fills.length, 0);
  q.event({ type: 'last_trade_price', assetId: 'up', timestamp: 3, side: 'SELL', makerSide: 'SELL', price: .49, size: 2 });
  q.event({ type: 'last_trade_price', assetId: 'up', timestamp: 4, side: 'BUY', price: .495, size: 3 });
  const late = q.place(buy('late'), 9);
  q.finish(9);
  assert.deepEqual([crossed.status, first.filled, second.filled, late.status], ['rejected', 2, 3, 'expired']);
});

test('a prequote arrives before depth, then takes the first measured rank without a fictitious fill', () => {
  const q = new MakerQueue(tokens);
  const order = q.place(buy('early'), 0);
  q.event(print(1, 4));
  assert.equal(order.status, 'resting');
  assert.equal(order.arrivalBook!.fullDepth, false);
  assert.equal(order.queueAheadAtArrival, undefined);
  q.event({ ...book(2, 10), sequence: String(2n ** 55n) });
  q.event({ ...delta(3, 8), sequence: String(2n ** 55n + 1n) });
  q.event(print(4, 9));
  assert.equal(q.snapshot('up').sourceSequence, String(2n ** 55n + 1n));
  assert.equal(order.filled, 0);
  q.event(print(5, 2));
  assert.equal(order.filled, 1);
});

test('an absolute depth reduction followed by a later print advances matching priority only once', () => {
  for (const [credit, expected] of [[0, 0], [1, 3]]) {
    const q = new MakerQueue(tokens, { ...initialProfile, cancelCreditFraction: credit });
    q.event(book(0, 10));
    const order = q.place(buy('a'), 1);
    q.event(delta(2, 2));
    q.event(print(12, 5));
    assert.equal(order.filled, expected);
  }
});

test('our displayed shares are counted once and the arrival snapshot keeps the gross depth', () => {
  const queue = new MakerQueue(tokens);
  queue.event(book(0, 10));
  const a = queue.place(buy('a'), 1);
  queue.event({ type: 'price_change', assetId: 'up', timestamp: 2,
    changes: [{ side: 'BUY', price: .48, size: 15, ownSize: 5 }] });
  const b = queue.place(buy('b'), 3);
  queue.event(print(4, 18, 'trade'));
  assert.deepEqual([a, b].map(o => [o.queueAheadAtArrival, o.filled]), [[10, 5], [15, 3]]);
  assert.equal(b.arrivalBook!.bids[0].size, 15);
});
