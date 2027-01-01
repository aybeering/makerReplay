import type { ImmediateOrder, PassiveOrder, MakerMarket } from './contracts.mts';
import type { Ticket } from './makerQueue.mts';
import type { BinaryBook } from './orderBook.mts';
import type { Execution } from './taker.mts';
import { sweep } from './taker.mts';
import { micro, units } from './wallet.mts';
import { minimumRemainder } from './rules.mts';

type Order = ImmediateOrder | PassiveOrder;
type Admission = { status:string; ticket?:Ticket; fills:Execution[]; issue?:string };

/** A marketable GTC/GTD has one order identity, one sweep and at most one queue ticket. */
export function immediatePart(a: Order): ImmediateOrder | undefined {
  if (a.kind === 'take') return a;
  if (a.postOnly === false) return {kind:'take',id:a.id,leg:a.leg,side:a.side,price:a.price,size:a.size,timeInForce:'FAK'};
}
export function admit(a: Order, spec: MakerMarket, book: BinaryBook, at: number, reserved: number, fraction: number): Admission {
  const immediate = immediatePart(a);
  let fills:Execution[]=[];
  if (immediate) {
    const levels = book.liquidity(immediate,fraction);
    if (!levels) return {status:'inconsistentDepth',issue:'inconsistentDepth',fills};
    const plan = sweep(immediate,levels,spec.takerFeeRate!,reserved,spec.takerFeeExponent,a.kind==='place');
    if (plan.status === 'feeReserve') return {...plan,issue:plan.status};
    if (a.kind === 'take' || plan.status==='filled' || plan.status==='selfCross') return plan;
    fills=plan.fills;
  }
  if (a.kind !== 'place') throw Error('A taker cannot rest');
  const remaining=micro(a.size)-fills.reduce((sum,f)=>sum+f.quantity,0);
  if (fills.length && remaining < micro(minimumRemainder)) return {status:'partial',fills};
  const ticket = book.place({id:a.id,assetId:spec.tokens[a.leg],side:a.side,price:a.price,size:units(remaining)},at,!!immediate);
  return { status:ticket.status==='rejected'?'postOnlyCrossed':'resting',ticket,fills };
}
