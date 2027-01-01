import type { MakerAction, MakerInput, MakerMarket } from '../src/contracts.mts';
import type { MarketEvent } from '../src/makerQueue.mts';
import { replayMaker } from '../src/replay.mts';
import type { ReplayOptions } from '../src/replay.mts';

export const market: MakerMarket = {
  id: 'example', tokens: ['a','b'], openMs: 0, endMs: 1000, minSize: 1, tickSize: .01, takerFeeRate: .02,
};
export const cmd = (at: number, action: MakerAction): MakerInput => ({ kind: 'command', at, action, market: market.id });
export const feed = (event: MarketEvent, at = event.timestamp): MakerInput => ({ kind: 'feed', event, market: market.id, at });
export const book = (timestamp = 0): MakerInput[] => [
  feed({ type: 'book', assetId: 'a', timestamp, bids: [{price: .35, size: 5}],
    asks: [{price: .5, size: 2}, {price: .6, size: 4}] }),
  feed({ type: 'book', assetId: 'b', timestamp, bids: [{price: .5, size: 2}], asks: [{price: .65, size: 5}] }),
];
export const print = (timestamp: number, price: number, size = 1, at = timestamp) =>
  feed({ type: 'last_trade_price', assetId: 'a', timestamp, price, size, side: 'SELL', executionId: 'print/' + timestamp }, at);
export const signal = (at: number): MakerInput => ({ kind: 'signal', market: market.id, at, payload: {} });
export const outcome = (winner: 0 | 1 = 0, at = 1001): MakerInput => ({ kind: 'outcome', winner, market: market.id, at });
export const run = (inputs: MakerInput[], extra: Partial<ReplayOptions> = {}) => replayMaker({
  inputs, markets: [market], cashUsd: 10, drain: true, redemptionMs: 0,
  operations: { splitMs: 0, splitFeeUsd: 0, mergeFeeUsd: 0 }, ...extra,
});
export const matches = (r: ReturnType<typeof run>) => r.audit.filter(x => x.kind === 'match').map(x => [x.id, x.price, x.size, x.feeUsd]);
export const statuses = (r: ReturnType<typeof run>) => r.audit.filter(x => x.kind === 'placeResult').map(x => x.status);
