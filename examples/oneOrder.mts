import { orders } from '../src/index.mts';
import type { MakerStrategy } from '../src/index.mts';

/** An execution example on synthetic data. Create independent state for every scenario. */
export default function createStrategy(): MakerStrategy {
  const sent = new Set<string>();
  return (event, wallet, market, book) => {
    if (event.kind !== 'feed' || event.at < (market.quoteFromMs ?? market.openMs) ||
        event.at >= market.endMs || sent.has(market.id)) return;
    const ask = book()?.bestAsk;
    if (!ask || wallet().availableUsd < market.minSize) return;
    sent.add(market.id);
    return [{ afterMs: 0, action: orders.limit(market.id + '/one', 0, 'BUY', ask, market.minSize) }];
  };
}
