import type { ImmediateOrder } from './contracts.mts';
import { micro, notional, ticks, units } from './wallet.mts';

/** All quantities, cash and fees in this module use millionths. */
export interface Liquidity {
  price: number;
  available: number;
  self: boolean;
  debit: (quantity: number) => void;
}
export type Execution = { price: number; quantity: number; value: number; fee: number; available: number };
type Plan = { status: 'filled' | 'partial' | 'noLiquidity' | 'fokUnfilled' | 'selfCross' | 'feeReserve'; fills: Execution[] };

/** C * rate * p * (1-p), rounded half-up to five decimal dollars at each price. */
export function tradingFee(quantity: number, price: number, rate: number, exponent: 1 | 2 = 1) {
  const p = BigInt(ticks(price));
  const n = BigInt(quantity) * BigInt(micro(rate)) * (p * (10_000n - p)) ** BigInt(exponent);
  const denominator = 10_000_000n * 100_000_000n ** BigInt(exponent);
  return Number((n + denominator / 2n) / denominator) * 10;
}

/** With rate <= 1 the gross cost including fees increases with price. */
export function buyReserve(order: ImmediateOrder, rate: number, exponent: 1 | 2 = 1) {
  if (order.amountUsd !== undefined) {
    const value = micro(order.amountUsd);
    return value + Number((BigInt(value) * BigInt(micro(rate)) + 999_999n) / 1_000_000n);
  }
  const qty = micro(order.size);
  return notional(order.price, qty) + tradingFee(qty, order.price, rate, exponent);
}

export function sweep(order: ImmediateOrder, levels: Liquidity[], rate: number, reserved: number, exponent: 1 | 2 = 1, rest = false): Plan {
  let remaining = micro(order.amountUsd ?? order.size!);
  const fills: Execution[] = [], commit: (() => void)[] = [];
  let spent = 0;
  for (const level of levels) {
    if (remaining === 0) break;
    const { price, available } = level;
    if (order.side === 'BUY' ? price > order.price : price < order.price) break;
    // No exchange-specific self-trade prevention is assumed. Block even a partial sweep through our order.
    if (level.self) return { status: 'selfCross', fills: [] };
    if (!available) continue;
    const p = BigInt(ticks(price));
    const target = order.amountUsd === undefined ? remaining
      : Number((BigInt(remaining) * 10_000n + p / 2n) / p);
    const quantity = Math.min(available, target);
    const value = notional(price, quantity), fee = tradingFee(quantity, price, rate, exponent);
    if (value <= 0 || (order.side === 'SELL' && fee > value)) continue;
    spent += value + fee;
    // Independent fee rounding on a long sweep can cost more than one aggregate fee.
    if (order.side === 'BUY' && spent > reserved) return { status: 'feeReserve', fills: [] };
    fills.push({ price, quantity, value, fee, available: units(available) });
    commit.push(() => level.debit(quantity));
    remaining -= order.amountUsd === undefined ? quantity : value;
  }
  if (remaining && order.timeInForce === 'FOK') return { status: 'fokUnfilled', fills: [] };
  if (!fills.length) return { status: 'noLiquidity', fills };
  if (rest && order.side === 'BUY' && spent + notional(order.price,remaining) > reserved)
    return { status: 'feeReserve', fills: [] };
  for (const apply of commit) apply();
  return { status: remaining ? 'partial' : 'filled', fills };
}
