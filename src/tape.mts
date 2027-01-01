import type { MakerInput, MakerMarket } from './contracts.mts';
import { checkInput, checkMarket, requireValue, object, name, number, quantity } from './validation.mts';
import { decodePublicFrame } from './publicFeed.mts';
export { checkInput, checkMarket } from './validation.mts';

/** A full market's public events, loaded on demand by runBacktest. */
export interface MarketFeed { market: string; fromMs: number; load(): readonly unknown[] }
export interface ReplayTape { version: 1; cashUsd: number; markets: MakerMarket[]; inputs: MakerInput[]; marketFeeds?: MarketFeed[] }
export function parseTape(value: unknown): ReplayTape {
  requireValue(object(value) && value.version === 1 && number(value.cashUsd) && quantity(value.cashUsd), 'tape version or opening cash');
  requireValue(Array.isArray(value.markets) && value.markets.length && Array.isArray(value.inputs), 'market or input list');
  const byId = new Map<string, MakerMarket>();
  for (const market of value.markets) {
    checkMarket(market); requireValue(!byId.has(market.id), 'duplicate market'); byId.set(market.id, market);
  }
  const inputs: MakerInput[] = [];
  for (const [i, e] of value.inputs.entries()) {
    try {
      requireValue(object(e) && name(e.market) && byId.has(e.market), 'input market');
      const spec = byId.get(e.market)!;
      if (e.kind === 'public') {
        requireValue(number(e.at) && (object(e.frame) || Array.isArray(e.frame) || typeof e.frame === 'string'), 'public frame');
        const raw = typeof e.frame === 'string' ? e.frame : JSON.stringify(e.frame);
        for (const normalized of decodePublicFrame(raw,spec,e.at)) inputs.push(normalized);
      } else {
        checkInput(e,spec); inputs.push(e);
      }
    }
    catch (err) { throw Error('inputs[' + i + '] ' + (err as Error).message); }
  }
  const tape: ReplayTape = { version: 1, cashUsd: value.cashUsd, markets: [...byId.values()], inputs };
  if (value.marketFeeds !== undefined) {
    requireValue(Array.isArray(value.marketFeeds),'market feeds');
    const seen = new Set<string>();
    tape.marketFeeds = [];
    for (const feed of value.marketFeeds) {
      requireValue(object(feed) && name(feed.market) && byId.has(feed.market) && number(feed.fromMs) &&
        typeof feed.load === 'function','market feed');
      requireValue(!seen.has(feed.market),'duplicate market feed');
      seen.add(feed.market);
      tape.marketFeeds.push({market:feed.market,fromMs:feed.fromMs,load:feed.load.bind(feed)});
    }
    requireValue(!inputs.some(i=>seen.has(i.market) && (i.kind==='feed'||i.kind==='rules')),'mixed inline and lazy market feed');
    tape.marketFeeds.sort((a,b)=>a.fromMs-b.fromMs);
  }
  return tape;
}
