import type { LatencySamples } from './latency.mts';
import { fixedLatency, sampledLatency } from './latency.mts';
import { quantized } from './wallet.mts';

export interface Scenario {
  name: string;
  /** If omitted and no samples supplied, all execution delays are zero. */
  latency?: NonNullable<Parameters<typeof fixedLatency>[0]>;
  samples?: LatencySamples;
  seed?: number;
  makerDepth?: 'overlap' | 'sum';
  queueAheadFraction?: number;
  cancelCreditFraction?: number;
  takerDepthFraction?: number;
  maxBookAgeMs?: number;
  maxRestingGapMs?: number;
  splitMs?: number;
  splitFeeUsd?: number;
  mergeFeeUsd?: number;
  redemptionMs?: number;
}

/** Illustrative sensitivity checks. Replace with independently calibrated assumptions. */
export function defaultScenarios(): Scenario[] {
  return [
    { name:'Fast', makerDepth:'overlap', latency:{}, maxBookAgeMs:5000, maxRestingGapMs:5000 },
    { name:'Reference', makerDepth:'overlap', maxBookAgeMs:5000, maxRestingGapMs:5000, splitMs:1000, redemptionMs:1000,
      latency:{placeMs:100,placeAckMs:200,cancelMs:100,cancelAckMs:200,noticeMs:150,minedAfterNoticeMs:1000,mergeMs:1000} },
    { name:'Stress', makerDepth:'sum', takerDepthFraction:0.5, maxBookAgeMs:5000, maxRestingGapMs:5000, splitMs:3000, redemptionMs:3000,
      latency:{placeMs:400,placeAckMs:800,cancelMs:400,cancelAckMs:800,noticeMs:600,minedAfterNoticeMs:3000,mergeMs:3000} },
  ];
}

export function checkKeys(object: object, allowed: string[], label: string) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw Error('Expected ' + label + ' object');
  for (const key of Object.keys(object)) if (!allowed.includes(key)) throw Error('Unknown ' + label + ' field ' + key);
}
export function configure(s: Scenario) {
  checkKeys(s,['name','latency','samples','seed','makerDepth','queueAheadFraction','cancelCreditFraction',
    'takerDepthFraction','maxBookAgeMs','maxRestingGapMs','splitMs','splitFeeUsd','mergeFeeUsd','redemptionMs'],'scenario');
  if (typeof s.name !== 'string' || !s.name.trim()) throw Error('Give each scenario a nonempty name');
  if (s.makerDepth !== undefined && !['overlap','sum'].includes(s.makerDepth)) throw Error('Invalid makerDepth');
  if ((s.latency !== undefined && s.samples !== undefined) || (s.seed !== undefined && !s.samples))
    throw Error('Use either fixed latency or samples with a seed');
  if (s.latency !== undefined) {
    checkKeys(s.latency,['placeMs','placeAckMs','cancelMs','cancelAckMs','noticeMs','minedAfterNoticeMs','mergeMs'],'latency');
    if (Object.values(s.latency).some(n => !Number.isFinite(n) || n < 0)) throw Error('Invalid fixed delay');
  }
  for (const fraction of [s.queueAheadFraction,s.cancelCreditFraction,s.takerDepthFraction])
    if (fraction !== undefined && (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)) throw Error('Expected a fraction in [0,1]');
  for (const n of [s.maxBookAgeMs,s.maxRestingGapMs,s.splitMs,s.redemptionMs,s.splitFeeUsd,s.mergeFeeUsd])
    if (n !== undefined && (!Number.isFinite(n) || n < 0)) throw Error('Invalid delay or fee');
  for (const n of [s.splitFeeUsd,s.mergeFeeUsd])
    if (n !== undefined && !quantized(n,1e6)) throw Error('Operation fees require six or fewer decimals');
  if (s.samples === null) throw Error('Expected latency samples');
  const latency = s.samples ? sampledLatency(s.samples,s.seed ?? 0) : fixedLatency(s.latency);
  const { samples, ...profile } = s;
  const settings = {
    makerDepth:'overlap', queueAheadFraction:1, cancelCreditFraction:0, takerDepthFraction:1,
    splitMs:0, splitFeeUsd:0, mergeFeeUsd:0, redemptionMs:0, ...profile,
    ...(samples ? { seed:latency.seed, sampleCounts:{ requests:samples.requests.length, fills:samples.fills.length, merges:samples.merges.length } } : {}),
    latencySource:latency.source,
  };
  return { latency, settings };
}
