import type { BacktestReport, ScenarioReport } from '../../src/index.mts';

export type MarketRow = ScenarioReport['markets'][number];
export type Run = { label: string; report: BacktestReport; verified: boolean; synthetic: boolean };
export type Frame = [at: number, bids: number[][], asks: number[][]];
export type Print = [venueAt: number, localAt: number, side: string, price: number, size: number];
export interface Depth {
  market: string;
  venue: Frame[];
  local: Frame[];
  trades: Print[];
  localMismatch: number[];
  venueMismatch: number[];
}
export interface Bundle {
  runs: Run[];
  // Each market is independently compressed. A selected clock never uses a future frame.
  books: { hash: string; market: string; gzip: string }[];
}
export type Translate = (en: string, zh: string) => string;
export type Point = ScenarioReport['risk']['floor']['points'][number];
