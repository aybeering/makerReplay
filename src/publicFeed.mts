import type { MakerInput, MakerMarket } from './contracts.mts';
import { checkInput } from './validation.mts';

/** Normalize public CLOB market frames. No private channel, authentication or order routing. */
export function decodePublicFrame(raw: string, market: MakerMarket, receivedAt: number): MakerInput[] {
  if (raw === 'PONG' || raw === 'PING') return [];
  const results: MakerInput[] = [];
  const gap = (): MakerInput => ({kind:'gap',market:market.id,at:receivedAt,reason:'invalidPublicFrame'});
  let frame;
  try { frame = JSON.parse(raw); } catch { return [gap()]; }
  for (const p of Array.isArray(frame) ? frame : [frame]) {
    try {
      if (!p || typeof p !== 'object') throw Error();
      if (p.market && p.market !== market.id) continue;
      const type = p.event_type;
      if (type === 'new_market') continue;
      const stamp = p.timestamp;
      const timestamp = typeof stamp === 'string' && stamp.trim() && !Number.isFinite(Number(stamp))
        ? Date.parse(stamp) : stamp === null || stamp === undefined || stamp === '' ? NaN : Number(stamp);
      const row = (o: Record<string, unknown>) => {
        const input = { ...o, market: market.id, at: receivedAt };
        checkInput(input, market); results.push(input);
      };
      const feed = (assetId: string, data: Record<string, unknown>) =>
        row({kind:'feed',event:{assetId,timestamp,sequence:p.sequence,...data}});
      if (type === 'market_resolved') {
        const winner = market.tokens.indexOf(p.winning_asset_id);
        if (winner >= 0) row({kind:'outcome',winner});
      } else if (type === 'price_change') {
        if (!Array.isArray(p.price_changes)) throw Error();
        for (const asset of market.tokens) {
          const changes = p.price_changes.filter((c: {asset_id: string}) => c.asset_id === asset)
            .map((c: {side: string; price: string; size: string; best_bid?: string; best_ask?: string}) =>
              ({side:c.side,price:c.price,size:c.size,bestBid:c.best_bid,bestAsk:c.best_ask}));
          if (changes.length) feed(asset,{type,changes});
        }
      } else if (market.tokens.includes(p.asset_id)) {
        const num = (v: unknown) => v === null || v === undefined || v === '' ? NaN : Number(v);
        if (type === 'book') feed(p.asset_id,{type,bids:p.bids,asks:p.asks});
        else if (type === 'best_bid_ask') feed(p.asset_id,{type,bestBid:num(p.best_bid),bestAsk:num(p.best_ask)});
        else if (type === 'last_trade_price') {
          const id = p.executionId ?? (p.transaction_hash && p.log_index != null ? String(p.transaction_hash) + '/' + p.log_index : undefined);
          feed(p.asset_id,{type,side:p.side,price:num(p.price),size:num(p.size),transactionHash:p.transaction_hash ?? undefined,
            executionId:id === undefined ? undefined : String(id)});
        } else if (type === 'tick_size_change') row({kind:'rules',tickSize:num(p.new_tick_size),minSize:market.minSize,exchangeAt:timestamp});
      }
    } catch { results.push(gap()); }
  }
  return results;
}
