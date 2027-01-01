import type { Side } from './makerQueue.mts';

export type Leg = 0 | 1;
export function micro(v: number) {
  const n = Math.round(v * 1e6);
  if (!Number.isSafeInteger(n)) throw Error('Quantity outside the fixed-point range');
  return n;
}
export const units = (n: number) => n / 1e6;
export function quantized(value: number, scale: number) {
  const scaled = value * scale, rounded = Math.round(scaled);
  // At large depths, multiplying a valid decimal by 1e6 can itself round by several ULPs.
  return Number.isSafeInteger(rounded) && (rounded / scale === value || Math.abs(scaled - rounded) < 1e-6);
}
export const ticks = (price: number) => Math.round(price * 10_000);
/** Only split cost allocation may use a basis with more than four decimals. */
export const notional = (price: number, sharesMicro: number) => quantized(price, 10_000)
  ? Number((BigInt(ticks(price)) * BigInt(sharesMicro) + 5000n) / 10_000n)
  : Math.round(price * sharesMicro);
type Lot = { qty: number; cost: number };
const total = (lots: Lot[], k: keyof Lot) => lots.reduce((s, l) => s + l[k], 0);

function takeCost(lots: Lot[], qty: number) {
  let cost = 0;
  while (qty > 0) {
    const lot = lots[0];
    if (!lot) throw Error('Execution exceeds owned shares');
    const take = Math.min(qty, lot.qty);
    const part = take === lot.qty ? lot.cost : Math.round(lot.cost * (take / lot.qty));
    cost += part; qty -= take; lot.qty -= take; lot.cost -= part;
    if (lot.qty === 0) lots.shift();
  }
  return cost;
}

export class Position {
  lots: [Lot[], Lot[]] = [[], []];
  mined = [0, 0];
  locked = [0, 0];
  soldPnl = 0;
  mergedPnl = 0;
  fees = 0;
  rebates = 0;
  redeemed = 0;
  winner?: Leg;

  free(leg: Leg) { return this.mined[leg] - this.locked[leg]; }

  summary() {
    const held = this.lots.map(l => total(l, 'qty'));
    const lots = this.lots.map(ls => ls.map(l => ({ ...l })));
    const pairs = Math.min(...held);
    const pairPnl = pairs - takeCost(lots[0], pairs) - takeCost(lots[1], pairs);
    const cost = total(lots[0], 'cost') + total(lots[1], 'cost');
    const directional = this.winner === undefined ? null : total(lots[this.winner], 'qty') - cost;
    const fixed = this.soldPnl + this.mergedPnl + pairPnl - this.fees;
    return {
      sellPnl: units(this.soldPnl), mergePnl: units(this.mergedPnl), heldPairPnl: units(pairPnl),
      settlementDirectionalPnl: directional === null ? null : units(directional),
      fees: units(this.fees), postedRebates: units(this.rebates),
      netIfWinner: ([0, 1] as const).map(leg => units(fixed + total(lots[leg], 'qty') - cost)),
      netExRebate: directional === null ? null : units(this.soldPnl + this.mergedPnl + pairPnl + directional - this.fees),
      payoutDue: this.winner === undefined ? null : units(held[this.winner] - this.redeemed),
      winningLeg: this.winner ?? null,
    };
  }
}

/** Local, observable wallet. Venue fills only enter it when their notices arrive. */
export class ReplayWallet {
  cash: number;
  reservedCash = 0;
  pendingSale = 0;
  constructor(cashUsd: number) { this.cash = micro(cashUsd); }
  view(p: Position) {
    return {
      cashUsd: units(this.cash), availableUsd: units(this.cash - this.reservedCash),
      reservedUsd: units(this.reservedCash), pendingSaleUsd: units(this.pendingSale),
      ownedShares: p.lots.map((ls, leg) => units(total(ls, 'qty') - (leg === p.winner ? p.redeemed : 0))),
      sellableShares: ([0,1] as const).map(leg => units(p.free(leg))),
    };
  }
  lock(p: Position, side: Side, leg: Leg, qty: number, value: number) {
    if (side === 'BUY') {
      if (value > this.cash - this.reservedCash) return false;
      this.reservedCash += value;
    } else {
      if (qty > p.free(leg)) return false;
      p.locked[leg] += qty;
    }
    return true;
  }
  release(p: Position, side: Side, leg: Leg, qty: number, value: number) {
    if (side === 'BUY') this.reservedCash -= value;
    else p.locked[leg] -= qty;
  }
  fill(p: Position, side: Side, leg: Leg, qty: number, value: number, fee = 0) {
    this.release(p, side, leg, qty, value + fee);
    p.fees += fee;
    if (side === 'BUY') {
      this.cash -= value + fee;
      p.lots[leg].push({ qty, cost: value });
    } else {
      p.mined[leg] -= qty;
      p.soldPnl += value - takeCost(p.lots[leg], qty);
      this.pendingSale += value - fee;
    }
  }
  mined(p: Position, side: Side, leg: Leg, qty: number, value: number, fee = 0) {
    if (side === 'BUY') p.mined[leg] += qty;
    else { this.pendingSale -= value - fee; this.cash += value - fee; }
  }
  merge(p: Position, qty: number) {
    for (const leg of [0, 1] as const) {
      p.locked[leg] -= qty;
      p.mined[leg] -= qty;
    }
    p.mergedPnl += qty - takeCost(p.lots[0], qty) - takeCost(p.lots[1], qty);
    this.cash += qty;
  }
}
