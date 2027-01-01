import assert from 'node:assert/strict';
import test from 'node:test';
import { asOf, csv, difference, elapsed, usd, visible } from '../src/metrics.mts';
import type { MarketRow, Point } from '../src/schema.mts';

const row = (market: string, scoredNetExRebate: number | null) =>
  ({ market, scoredNetExRebate }) as MarketRow;

test('pair by market and split sign reversals into profit and loss changes in microdollars', () => {
  const left = [row('a', 3), row('b', -5), row('c', 0.3), row('d', -2), row('e', -1)];
  const right = [row('e', -1.1), row('a', -2), row('b', 4), row('d', -1), row('c', 0.299999)];
  const other = new Map(right.map((r) => [r.market, r]));
  assert.deepEqual(difference(left, other), [3.000001, -6, 2.1, -4, -4.899999]);
  assert.equal(difference([row('a', null)], other), null);
  assert.equal(difference([row('missing', 0)], other), null);
  other.set('a', row('a', null));
  assert.equal(difference(left, other), null);
});

test('the cursor uses the last visible observation, including fractional ties', () => {
  const points = [10.1, 10.25, 10.25, 10.5];
  const seek = (at: number) => asOf(points, at, (n) => n);
  assert.equal(seek(10), -1);
  assert.equal(seek(10.249), 0);
  assert.equal(seek(10.25), 2);
  assert.equal(seek(12), 3);
});

test('retain the nearest predecessor and intrapixel peak, trough and deepest drawdown in ledger order', () => {
  const point = (at: number, pnlUsd: number, drawdownUsd: number): Point => ({
    market: 'm',
    at,
    pnlUsd,
    drawdownUsd,
  });
  const points = [
    point(1, 0, 0),
    point(2.125, 1, 0),
    point(2.25, 1, 0),
    point(2.25, -2, 3),
    point(2.25, 8, 0),
    point(2.25, 6, 2),
    point(2.25, 2, 6),
    point(2.25, 7, 1),
    point(3, 9, 0),
    point(3.01, 10, 0),
  ];
  assert.deepEqual(
    visible(points, 2.25, 3, 1),
    [1, 2, 3, 4, 6, 7, 8].map((i) => points[i]),
  );
  assert.deepEqual(visible(points, 0, 0.99, 1), []);
});

test('format missing, tiny signed amounts and sub-millisecond times without losing precision', () => {
  assert.equal(usd(null), '—');
  assert.equal(usd(-0.000001), '−$0.000001');
  assert.equal(usd(0), '$0.00');
  assert.equal(elapsed(-3_600_001.125), '−01:00:00.001125');
});

test('CSV quotes text, keeps numeric losses numeric and protects formula-like labels', () => {
  assert.equal(csv([['a,"b"', ' =x', '@x', -1, null], ['c']]), '\uFEFF"a,""b""","\' =x","\'@x",-1,\r\n"c"');
});
