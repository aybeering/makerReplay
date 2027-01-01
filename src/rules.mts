import type { MakerMarket, MakerInput, PassiveOrder, ImmediateOrder } from './contracts.mts';
import { quantized, ticks } from './wallet.mts';

export function ruleViolation(order: PassiveOrder | ImmediateOrder, spec: MakerMarket, at: number) {
  if (!quantized(order.price, 1e4) || ticks(order.price) % ticks(spec.tickSize) !== 0) return 'venueRules';
  if (order.size !== undefined && (!quantized(order.size, 100) || order.size < spec.minSize)) return 'venueRules';
  if (order.kind === 'take' && order.amountUsd !== undefined &&
      (!quantized(order.amountUsd, 100) || order.amountUsd < (spec.minBuyUsd ?? 0))) return 'venueRules';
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
