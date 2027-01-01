import { MakerActivity } from './activity.mts';
import type { Activity, ActivityOptions } from './activity.mts';
import type { MakerInput, MakerMarket } from './contracts.mts';
import type { CongestionProfile } from './latency.mts';

export type DispatchMeasurement = { id: string; market: string; method: 'place' | 'cancel'; at: number;
  rttMs: number | null };
export type AlignedDispatch = DispatchMeasurement & { activity: Activity };
type History = { markets: MakerMarket[]; inputs: MakerInput[]; clockRuns: {issue: string | null}[] };

/** Fit only within a single covered, synchronized receive tape. Dispatch/market clocks are UTC milliseconds. */
export function alignDispatches(history: History, rows: readonly DispatchMeasurement[], options: ActivityOptions) {
  const joined: AlignedDispatch[] = [];
  if (history.clockRuns.some(r => r.issue)) return joined;
  for (const spec of history.markets) {
    const events = history.inputs.filter(e => e.market === spec.id && (e.kind === 'feed' || e.kind === 'gap')).sort((a,b) => a.at - b.at);
    if (!events.length) continue;
    const received = new MakerActivity(spec.tokens, options);
    let i = 0;
    for (const row of rows.filter(r => r.market === spec.id && r.at >= events[0].at && r.at <= events.at(-1)!.at).sort((a,b) => a.at - b.at)) {
      while (i < events.length && events[i].at < row.at) {
        const item = events[i++];
        if (item.kind === 'gap') received.gap();
        else if (item.kind === 'feed') received.feed(item.at, item.event);
      }
      const activity = received.before(row.at);
      if (activity) joined.push({ ...row, activity });
    }
  }
  return joined;
}
export function fitCongestion(rows: readonly AlignedDispatch[], series: string, version: string, observedBefore = Infinity): CongestionProfile {
  const profile: CongestionProfile = { version, series, place: { quiet: [], pulse: [] }, cancel: { quiet: [], pulse: [] } };
  for (const r of rows) if (r.rttMs !== null && Number.isFinite(r.rttMs) && r.rttMs >= 0 && r.at + r.rttMs < observedBefore) profile[r.method][r.activity.regime].push(r.rttMs);
  return profile;
}
