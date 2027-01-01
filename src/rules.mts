import type { MakerMarket, MakerInput, PassiveOrder, ImmediateOrder } from './contracts.mts';
import { micro, quantized, ticks } from './wallet.mts';

/** Applies only to a partial limit order, independently of the minimum for new orders. */
export const minimumRemainder = 0.01;

function validDollarOrder(principal: number, limit: number, spec: MakerMarket) {
  if (!quantized(principal,100) || principal < (spec.minBuyUsd ?? 0)) return false;
  // Encode the minimum shares at the guard price with two more decimals than the tick.
  const step = ticks(spec.tickSize);
  const scale = step % 1000 === 0 ? 1000n : step % 100 === 0 ? 100n : step % 10 === 0 ? 10n : 1n;
  const numerator = BigInt(micro(principal)) * 10_000n, price = BigInt(ticks(limit));
  if (price <= 0n) return false;
  const promised = numerator / (price * scale) * scale;
  // Rounding must not let the encoded order cross a price one 0.0001 step higher.
  return promised >= BigInt(micro(spec.minSize)) && numerator < promised * (price + 1n);
}

export function ruleViolation(order: PassiveOrder | ImmediateOrder, spec: MakerMarket, at: number) {
  if (!quantized(order.price, 1e4) || ticks(order.price) % ticks(spec.tickSize) !== 0) return 'venueRules';
  if (order.size !== undefined && (!quantized(order.size, 100) || order.size < spec.minSize)) return 'venueRules';
  if (order.kind === 'take' && order.amountUsd !== undefined &&
      !validDollarOrder(order.amountUsd,order.price,spec)) return 'venueRules';
  if (order.kind === 'place' && order.expirationMs !== undefined &&
      (order.expirationMs % 1000 !== 0 || order.expirationMs < at + 180_000)) return 'invalidExpiration';
  return null;
}

/** Historical fallback only. No future rule event or price is consulted. */
export function inferTickChanges(markets: MakerMarket[], inputs: readonly MakerInput[]) {
  const active = new Map(markets.map(m => [m.id, { tick: m.tickSize, minSize: m.minSize }]));
  const changes: MakerInput[] = [];
  const rows = inputs.flatMap<{input: MakerInput; at: number; price: number}>(input => {
    if (input.kind === 'rules') return [{ input, at: input.exchangeAt ?? input.at, price: 0 }];
    if (input.kind === 'feed' && input.event.type === 'last_trade_price') {
      return [{ input, at: input.event.timestamp, price: input.event.price }];
    }
    return [];
  });
  for (const { input, at, price } of rows.sort((a,b) => a.at - b.at)) {
    if (at > input.at) continue;
    if (input.kind === 'rules') { active.delete(input.market); continue; }
    const m = active.get(input.market);
    if (!m || ![0.01, 0.001].includes(m.tick)) continue;
    const target = price > 0.96 || price < 0.04 ? 0.001 : 0.01;
    if (target === m.tick) continue;
    m.tick = target;
    changes.push({ kind: 'rules', market: input.market, at: input.at, exchangeAt: at, minSize: m.minSize, tickSize: target });
  }
  return changes;
}
