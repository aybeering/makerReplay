import type { MarketEvent, Side, BookSnapshot } from './makerQueue.mts';
import type { Leg, ReplayWallet } from './wallet.mts';

export interface MakerMarket {
  id: string; tokens: [string, string]; openMs: number; endMs: number; minSize: number; tickSize: number;
  slug?: string;
  /** Set only for a recording that intentionally stores depth for one native token. */
  depthLeg?: Leg;
  quoteFromMs?: number;
  /** Decimal fraction, e.g. 0.02 for 2%. Required for taker orders, including zero. */
  takerFeeRate?: number;
  /** Optional historical curve. The default exponent is 1. */
  takerFeeExponent?: 1 | 2;
  minBuyUsd?: number;
}
export type PassiveOrder = {
  kind: 'place'; id: string; leg: Leg; side: Side; price: number; size: number;
  /** Omitted means maker-only for compatibility. False crosses first and posts the remainder. */
  postOnly?: boolean;
  /** Signed GTD expiration in milliseconds. The venue stops matching 60 s earlier. */
  expirationMs?: number;
};
export type ImmediateOrder = {
  kind: 'take'; id: string; leg: Leg; price: number; timeInForce: 'FAK' | 'FOK';
} & ({ side: Side; size: number; amountUsd?: never } | { side: 'BUY'; amountUsd: number; size?: never });
export type MakerAction =
  | PassiveOrder
  | ImmediateOrder
  | { kind: 'cancel'; id: string }
  | { kind: 'merge'; id: string; size: number }
  | { kind: 'split'; id: string; size: number; upBasis?: number };
/** A missing reply has unknown venue effect. Use effectiveAt only with independent venue evidence. */
export type MakerRequestEvidence = { ackAt: number; effectiveAt?: number; rejected?: boolean } | { ackAt: null };
export type MakerInput = { market: string; at: number } & (
  | { kind: 'feed'; event: MarketEvent }
  | { kind: 'command'; action: MakerAction; timing?: MakerRequestEvidence }
  | { kind: 'signal'; payload: unknown }
  | { kind: 'gap'; reason: string }
  | { kind: 'rules'; tickSize: number; minSize: number; exchangeAt?: number }
  | { kind: 'outcome'; winner: Leg }
  | { kind: 'chainReceipt'; receipt: string; operation: string; success: boolean; feeUsd: number;
      cashDeltaUsd?: number; shareDeltas?: [number, number] }
  | { kind: 'payout'; receipt: string; shares: number; cashUsd: number; feeUsd: number }
  | { kind: 'rebate'; receipt: string; cashUsd: number }
);
export type Audit = { kind: string; market: string; at: number; [key: string]: unknown };
export type Report = { kind: 'marketClosed' } | { kind: 'localReject'; id: string; reason: string } |
  { kind: 'placeResult' | 'cancelResult'; id: string; status: string } | { kind: 'orderClosed'; id: string; matched: number } |
  { kind: 'fillNotice'; id: string; leg: Leg; side: Side; price: number; size: number; matchTimeMs: number; liquidity: 'maker' | 'taker'; feeUsd: number } |
  { kind: 'mined'; id: string; leg: Leg; size: number } | { kind: 'chainResult'; id: string; receipt: string; success: boolean; feeUsd: number } |
  { kind: 'credit'; receipt: string; cashUsd: number; feeUsd?: number; source: 'rebate' | 'payout' };
export type MakerObservation = Extract<MakerInput, {kind: 'feed' | 'signal' | 'gap' | 'rules' | 'outcome'}> |
  ({ market: string; at: number } & Report);
export type MakerDecision = { afterMs: number; action: MakerAction };
export type KnownMarket = Readonly<Omit<MakerMarket, 'tokens'>> & { readonly tokens: readonly [string, string] };
export type MakerStrategy = (event: MakerObservation, wallet: () => ReturnType<ReplayWallet['view']>, market: KnownMarket, book: () => BookSnapshot | null) => readonly MakerDecision[] | void;

/** Common constructors for callbacks. Prices always refer to the requested native token. */
export const orders = {
  limit: (id: string, leg: Leg, side: Side, price: number, size: number, expirationMs?: number): PassiveOrder =>
    ({ kind: 'place', id, leg, side, price, size, postOnly:false, ...(expirationMs === undefined ? {} : { expirationMs }) }),
  maker: (id: string, leg: Leg, side: Side, price: number, size: number, expirationMs?: number): PassiveOrder =>
    ({ kind: 'place', id, leg, side, price, size, ...(expirationMs === undefined ? {} : { expirationMs }) }),
  taker: (id: string, leg: Leg, side: Side, price: number, size: number, timeInForce: 'FAK' | 'FOK' = 'FAK'): ImmediateOrder =>
    ({ kind: 'take', id, leg, side, price, size, timeInForce }),
  buyUsd: (id: string, leg: Leg, price: number, amountUsd: number, timeInForce: 'FAK' | 'FOK' = 'FAK'): ImmediateOrder =>
    ({ kind: 'take', id, leg, side: 'BUY', price, amountUsd, timeInForce }),
  cancel: (id: string): MakerAction => ({ kind: 'cancel', id }),
  split: (id: string, size: number, upBasis = 0.5): MakerAction => ({ kind: 'split', id, size, upBasis }),
  merge: (id: string, size: number): MakerAction => ({ kind: 'merge', id, size }),
};
