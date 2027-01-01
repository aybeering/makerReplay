import { checkActivityOptions } from './activity.mts';
import type { Activity, ActivityOptions, Regime } from './activity.mts';

export type Method = 'place' | 'cancel';
export type CongestionProfile = { version: string; series: string } & Record<Method, Record<Regime, number[]>>;
export type Dispatch = { at: number; market: string; id: string; slug?: string; activity?: Activity };
export type RequestDelay = { effectiveMs: number; ackMs: number; draw?: {
  pool: string; count: number; index: number; activity?: Activity } };
export type FillDelay = { noticeMs: number; minedAfterNoticeMs: number };
export interface MakerLatency {
  source: string;
  seed?: number;
  activityOptions?: ActivityOptions;
  order(index: number, dispatch?: Dispatch): { place: RequestDelay; cancel: RequestDelay };
  cancel?(index: number, dispatch: Dispatch): RequestDelay;
  fill(index: number): FillDelay;
  merge(index: number): number;
}
const check = (n: number) => {
  if (!Number.isFinite(n) || n < 0) throw Error('Latency must be finite and nonnegative');
  return n;
};
const bound = (ms: number): RequestDelay => ({ effectiveMs: ms, ackMs: ms });

/** Zero is an explicit no-delay baseline. Recorded per-command evidence takes precedence. */
export function fixedLatency(options: Partial<{ placeMs: number; placeAckMs: number; cancelMs: number; cancelAckMs: number; noticeMs: number; minedAfterNoticeMs: number; mergeMs: number }> = {}): MakerLatency {
  const place = check(options.placeMs ?? 0), cancel = check(options.cancelMs ?? 0), merge = check(options.mergeMs ?? 0);
  const noticeMs = check(options.noticeMs ?? 0), minedAfterNoticeMs = check(options.minedAfterNoticeMs ?? 0);
  const placeAck = check(options.placeAckMs ?? place), cancelAck = check(options.cancelAckMs ?? cancel);
  if (placeAck < place || cancelAck < cancel) throw Error('Acknowledgement cannot precede venue effect');
  return { source: 'fixed', order: () => ({
    place: { effectiveMs: place, ackMs: placeAck }, cancel: { effectiveMs: cancel, ackMs: cancelAck } }),
    fill: () => ({ noticeMs, minedAfterNoticeMs }), merge: () => merge };
}

export interface LatencySamples {
  requests: { placeMs: number; cancelMs: number }[];
  fills: FillDelay[];
  merges: number[];
  activity?: { options: ActivityOptions; profile: CongestionProfile };
}
function fraction(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h = Math.imul(h ^ h >>> 16, 0x21f0aaad);
  h = Math.imul(h ^ h >>> 15, 0x735a2d97);
  return ((h ^ h >>> 15) >>> 0) / 4294967296;
}

/** A paired sample preserves dependencies within one observation. Optional activity groups use
 * reproducible draws at dispatch. All samples and window settings belong to the caller. */
export function sampledLatency(input: LatencySamples, seed = 0): MakerLatency {
  if (!Number.isSafeInteger(seed) || seed < 0) throw Error('Expected a nonnegative integer seed');
  const { requests, fills, merges, activity } = structuredClone(input);
  if (!requests.length || !fills.length || !merges.length) throw Error('Supply at least one request pair, fill pair and merge delay');
  for (const p of requests) { check(p.placeMs); check(p.cancelMs); }
  for (const f of fills) { check(f.noticeMs); check(f.minedAfterNoticeMs); }
  merges.forEach(check);
  if (activity) {
    checkActivityOptions(activity.options);
    for (const method of ['place','cancel'] as const)
      for (const group of ['quiet','pulse'] as const) activity.profile[method][group].forEach(check);
  }
  const pick = <T,>(xs: T[], i: number) => xs[((i % xs.length) + (seed % xs.length)) % xs.length]!;
  function draw(method: Method, i: number, dispatch?: Dispatch): RequestDelay {
    const base = (row: LatencySamples['requests'][number]) => method === 'place' ? row.placeMs : row.cancelMs;
    if (!activity) return bound(base(pick(requests, i)));
    const { profile } = activity, state = dispatch?.activity;
    const same = !profile.series || dispatch?.slug === profile.series || dispatch?.slug?.startsWith(profile.series + '-');
    const group = same && state ? profile[method][state.regime] : undefined;
    const reason = !same ? 'otherSeries' : !state ? 'noHistory' : 'emptyGroup';
    const selected = group?.length ? group : undefined;
    const count = selected?.length ?? requests.length;
    const key = JSON.stringify([seed, method, dispatch?.market, dispatch?.id ?? i, dispatch?.at]);
    const index = Math.floor(fraction(key) * count);
    const pool = method + '/' + (selected ? state!.regime : 'unconditional/' + reason);
    const ms = selected ? selected[index] : base(requests[index]);
    return { ...bound(ms), draw: { pool, count, index, activity: state } };
  }
  return {
    source: activity?.profile.version ?? 'suppliedSamples', seed, activityOptions: activity?.options,
    order: (i, d) => ({ place: draw('place', i, d), cancel: draw('cancel', i, d) }),
    cancel: activity ? (i, d) => draw('cancel', i, d) : undefined,
    fill: i => ({ ...pick(fills, i) }), merge: i => pick(merges, i),
  };
}

export interface QuantileBand { min: number; p50: number; p95: number; p99: number; max: number }
/** Build a synthetic distribution from caller-supplied quantiles, preserving nearest-rank anchors. */
export function buildQuantileSamples(band: QuantileBand, size = 100): number[] {
  const points = [band.min, band.p50, band.p95, band.p99, band.max];
  if (!Number.isSafeInteger(size) || size < 100 || points.some((n,i)=>!Number.isFinite(n) || n < 0 || (i > 0 && n < points[i-1])))
    throw Error('Supply nondecreasing finite quantiles and at least 100 slots');
  const slots = [0, Math.ceil(size*.5)-1, Math.ceil(size*.95)-1, Math.ceil(size*.99)-1, size-1];
  const out = new Array<number>(size);
  for (let k=1;k<slots.length;k++) {
    for (let i=slots[k-1];i<slots[k];i++) out[i]=points[k-1]+(points[k]-points[k-1])*(i-slots[k-1])/(slots[k]-slots[k-1]);
    out[slots[k]]=points[k];
  }
  return out;
}
