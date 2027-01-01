import type { MakerInput, MakerMarket } from './contracts.mts';
import { quantized } from './wallet.mts';

export function requireValue(ok: unknown, path: string): asserts ok { if (!ok) throw Error('Invalid ' + path); }
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const name = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const side = (v: unknown) => v === 'BUY' || v === 'SELL';
const leg = (v: unknown) => v === 0 || v === 1;
const decimal = (v: unknown) => number(v) || (typeof v === 'string' && /^(?:\d+\.?\d*|\.\d+)$/.test(v));
const price = (v: unknown) => decimal(v) && Number(v) >= 0 && Number(v) <= 1 && quantized(Number(v), 1e4);
const step = (v: unknown) => number(v) && price(v) && v > 0 && v < 1 && 10_000 % Math.round(v * 1e4) === 0;
export const quantity = (v: unknown) => decimal(v) && Number(v) >= 0 && quantized(Number(v), 1e6);
const bookLevel = (v: unknown) => object(v) && price(v.price) && Number(v.price) > 0 && Number(v.price) < 1 && quantity(v.size) &&
  (v.ownSize === undefined || (number(v.ownSize) && quantity(v.ownSize) && v.ownSize <= Number(v.size)));
const actionFields = new Map<string,string[]>([
  ['place',['leg','side','price','size','expirationMs','postOnly']],
  ['take',['leg','side','price','size','amountUsd','timeInForce']],
  ['split',['size','upBasis']], ['merge',['size']], ['cancel',[]],
]);

export function checkMarket(value: unknown): asserts value is MakerMarket {
  requireValue(object(value) && name(value.id) && Array.isArray(value.tokens) && value.tokens.length === 2 &&
    value.tokens.every(name) && value.tokens[0] !== value.tokens[1], 'market identity or tokens');
  requireValue(number(value.openMs) && number(value.endMs) && value.endMs > value.openMs &&
    number(value.minSize) && value.minSize > 0 && step(value.tickSize), 'market times or rules');
  requireValue((value.takerFeeRate === undefined || (number(value.takerFeeRate) && quantity(value.takerFeeRate) && value.takerFeeRate <= 1)) &&
    (value.takerFeeExponent === undefined || value.takerFeeExponent === 1 || value.takerFeeExponent === 2) &&
    (value.minBuyUsd === undefined || (number(value.minBuyUsd) && quantity(value.minBuyUsd))), 'market fee or minimum');
  requireValue((value.quoteFromMs === undefined || (number(value.quoteFromMs) && value.quoteFromMs < value.endMs)) &&
    (value.depthLeg === undefined || leg(value.depthLeg)) && (value.slug === undefined || name(value.slug)), 'market metadata');
}
export function checkInput(value: unknown, spec: MakerMarket): asserts value is MakerInput {
  requireValue(object(value) && value.market === spec.id && number(value.at), 'input market or receive time');
  switch (value.kind) {
    case 'feed': {
      const e = value.event;
      requireValue(object(e) && name(e.assetId) && spec.tokens.includes(e.assetId) && number(e.timestamp), 'feed token or exchange time');
      requireValue(spec.depthLeg === undefined || e.type === 'last_trade_price' || e.assetId === spec.tokens[spec.depthLeg],
        'depth source for single-token recording');
      requireValue(e.sequence === undefined || (number(e.sequence) ? Number.isSafeInteger(e.sequence) && e.sequence >= 0
        : typeof e.sequence === 'string' && /^\d+$/.test(e.sequence)), 'feed sequence');
      if (e.type === 'book') requireValue([e.bids,e.asks].every(xs=>Array.isArray(xs) && xs.every(bookLevel) &&
        new Set(xs.map(l => Number(l.price))).size === xs.length), 'book levels');
      else if (e.type === 'price_change') requireValue(Array.isArray(e.changes) && e.changes.every(c => object(c) && bookLevel(c) && side(c.side) &&
        (c.bestBid === undefined || price(c.bestBid)) && (c.bestAsk === undefined || price(c.bestAsk))), 'price changes');
      else if (e.type === 'last_trade_price') requireValue(number(e.price) && price(e.price) && e.price > 0 && e.price < 1 &&
        number(e.size) && quantity(e.size) && e.size > 0 && side(e.side) &&
        (e.makerSide === undefined || side(e.makerSide)) && (e.executionId === undefined || name(e.executionId)) &&
        (e.transactionHash === undefined || name(e.transactionHash)), 'trade');
      else if (e.type === 'best_bid_ask') requireValue(number(e.bestBid) && price(e.bestBid) && number(e.bestAsk) && price(e.bestAsk), 'best prices');
      else throw Error('Unknown feed event');
      return;
    }
    case 'command': {
      const a = value.action;
      requireValue(object(a) && name(a.id), 'command identity');
      const allowed = actionFields.get(String(a.kind));
      requireValue(allowed && Object.keys(a).every(k=>k==='kind'||k==='id'||allowed.includes(k)), 'command fields');
      if (a.kind === 'place') requireValue(leg(a.leg) && side(a.side) && number(a.price) && number(a.size) &&
        (a.expirationMs === undefined || number(a.expirationMs)) && (a.postOnly === undefined || typeof a.postOnly === 'boolean') &&
        a.amountUsd === undefined, 'place command');
      else if (a.kind === 'take') requireValue(leg(a.leg) && side(a.side) && number(a.price) && a.expirationMs === undefined &&
        (a.timeInForce === 'FAK' || a.timeInForce === 'FOK') && ((number(a.size) && a.amountUsd === undefined) ||
        (a.side === 'BUY' && number(a.amountUsd) && a.size === undefined)), 'take command');
      else if (a.kind === 'split') requireValue(number(a.size) && (a.upBasis === undefined || number(a.upBasis)), 'split command');
      else if (a.kind === 'merge') requireValue(number(a.size), 'merge command');
      else requireValue(a.kind === 'cancel', 'command kind');
      const t = value.timing;
      if (t !== undefined) requireValue((a.kind === 'take' || a.kind === 'place' || a.kind === 'cancel') && object(t) &&
        ((t.ackAt === null && t.effectiveAt === undefined && t.rejected === undefined) ||
        (number(t.ackAt) && t.ackAt >= value.at && (t.effectiveAt === undefined ||
          (number(t.effectiveAt) && t.effectiveAt >= value.at && t.effectiveAt <= t.ackAt)) &&
          (t.rejected === undefined || typeof t.rejected === 'boolean'))), 'command timing');
      return;
    }
    case 'rules': requireValue(number(value.minSize) && value.minSize > 0 && step(value.tickSize) &&
      (value.exchangeAt === undefined || number(value.exchangeAt)), 'rule change'); return;
    case 'outcome': requireValue(leg(value.winner), 'winning leg'); return;
    case 'gap': requireValue(name(value.reason), 'data gap'); return;
    case 'signal': return;
    case 'chainReceipt': requireValue(name(value.receipt) && name(value.operation) && typeof value.success === 'boolean' &&
      number(value.feeUsd) && quantity(value.feeUsd) && (value.cashDeltaUsd === undefined ||
      (number(value.cashDeltaUsd) && quantized(value.cashDeltaUsd,1e6))) &&
      (value.shareDeltas === undefined || (Array.isArray(value.shareDeltas) && value.shareDeltas.length === 2 &&
        value.shareDeltas.every(n=>number(n) && quantized(n,1e6)))), 'operation receipt'); return;
    case 'payout': requireValue(name(value.receipt) && [value.shares,value.cashUsd,value.feeUsd].every(n=>number(n) && quantity(n)), 'payout'); return;
    case 'rebate': requireValue(name(value.receipt) && number(value.cashUsd) && quantity(value.cashUsd), 'rebate'); return;
    default: throw Error('Unknown input kind');
  }
}
