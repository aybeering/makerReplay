// A synthetic execution comparison. The same generated market history feeds every callback.
import { orders, runBacktest } from '../../src/index.mts';
import type { MakerStrategy, MarketEvent, ReplayTape } from '../../src/index.mts';

const spacing = 600;
const entry = 6 * spacing;
const hedge = 14 * spacing;
const labels = ['Join bid', 'Take ask', 'Pair hedge'] as const;

function syntheticTape(): ReplayTape {
  // A reproducible stream of small integers with no external inputs.
  let state = 42;
  const roll = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  const tape: ReplayTape = { version: 1, cashUsd: 200, markets: [], inputs: [] };
  for (let i = 0; i < 52; i++) {
    const market = 'trial-' + String(i + 1).padStart(2, '0');
    const openMs = i * 15_000,
      endMs = openMs + 12_000;
    const assetId = market + '-A';
    tape.markets.push({
      id: market,
      openMs,
      endMs,
      tokens: [assetId, market + '-B'],
      minSize: 1,
      tickSize: 0.01,
      takerFeeRate: 0.02,
      depthLeg: 0,
    });
    const publish = (event: MarketEvent) => {
      tape.inputs.push({ market, kind: 'feed', event, at: event.timestamp + 8 + roll(24) });
    };

    let bid = 38 + roll(21);
    for (let offset = 0; openMs + offset < endMs; offset += spacing) {
      // A brief plateau isolates queue timing. Hold this bid until the slowest cancel
      // takes effect so no unresolved trade-through assumptions enter the example.
      if (offset <= entry || offset >= entry + 3 * spacing) {
        bid = Math.max(8, Math.min(88, bid + roll(11) - 5));
      }
      const ask = bid + 1 + roll(3);
      const levels = (price: number, direction: number) =>
        Array.from({ length: 5 }, (_, j) => ({
          price: (price + direction * j) / 100,
          size: 2 + j * 2 + roll(8),
        }));
      const timestamp = openMs + offset;
      publish({ type: 'book', assetId, timestamp, bids: levels(bid, -1), asks: levels(ask, 1) });
      const bursts = offset === entry ? [78, 230, 492] : [70 + roll(440)];
      for (const elapsed of bursts) {
        const side = roll(3) === 0 ? 'BUY' : 'SELL';
        publish({
          type: 'last_trade_price',
          assetId,
          timestamp: timestamp + elapsed,
          side,
          price: (side === 'SELL' ? bid : ask) / 100,
          size: 1 + roll(7),
          executionId: market + '/' + (offset + elapsed),
        });
      }
    }
    tape.inputs.push({ kind: 'outcome', market, at: endMs + 80, winner: roll(100) < bid ? 0 : 1 });
  }
  return tape;
}

// Each policy uses only the current observed quote at preselected times.
function instructions(policy: (typeof labels)[number]): MakerStrategy {
  return (input, wallet, market, view) => {
    if (input.kind !== 'feed' || input.event.type !== 'book') return;
    const offset = input.event.timestamp - market.openMs;
    if (offset !== entry && !(policy === 'Pair hedge' && offset === hedge)) return;
    const book = view();
    if (!book || book.bestBid === null || book.bestAsk === null) return;
    const id = market.id + '/open';
    if (policy === 'Join bid') {
      return [
        { afterMs: 0, action: orders.maker(id, 0, 'BUY', book.bestBid, 4) },
        { afterMs: 700, action: orders.cancel(id) },
      ];
    }
    if (offset === hedge) {
      const shares = Math.min(2, wallet().ownedShares[0]);
      if (shares < market.minSize) return;
      const otherAsk = (100 - Math.round(100 * book.bestBid)) / 100;
      return [{ afterMs: 0, action: orders.taker(market.id + '/other', 1, 'BUY', otherAsk, shares) }];
    }
    return [{ afterMs: 0, action: orders.taker(id, 0, 'BUY', book.bestAsk, 4) }];
  };
}

export function demo() {
  const tape = syntheticTape();
  const runs = labels.map((label) => ({
    label,
    report: runBacktest(tape, {
      strategyId: 'synthetic/' + label,
      strategyFactory: () => instructions(label),
    }),
  }));
  return { tape, runs };
}
