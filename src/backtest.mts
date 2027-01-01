import { createHash } from 'node:crypto';
import type { MakerStrategy } from './contracts.mts';
import { type CrossingPolicy, replayWithFeeds } from './replay.mts';
import { parseTape } from './tape.mts';
import { recording } from './recording.mts';
import { riskReport } from './risk.mts';
import { executionSummary } from './statistics.mts';
import { checkKeys, configure, defaultScenarios } from './scenarios.mts';
import type { Scenario } from './scenarios.mts';
import { micro, units } from './wallet.mts';

export const engineVersion = '0.2.0';
type Mode = 'recorded' | 'model';
export interface BacktestOptions {
  scenarios?: Scenario[];
  /** A fresh strategy, including its private state, for each complete portfolio path. */
  strategyFactory?: () => MakerStrategy;
  strategyId?: string;
  readerId?: string;
  useRecordedReceipts?: boolean;
  operations?: Mode;
  redemption?: Mode;
  tickPolicy?: 'events' | 'infer-extremes';
  /** Evaluate two explicit crossing assumptions per scenario. Leaves the primary range empty. */
  crossingSensitivity?: boolean;
  until?: number;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Evaluate independent executions of one tape. Never splice the best market from each path. */
export function runBacktest(value: unknown, options: BacktestOptions = {}) {
  checkKeys(options,['scenarios','strategyFactory','strategyId','readerId','useRecordedReceipts','operations','redemption','tickPolicy','crossingSensitivity','until'],'backtest option');
  const tape = parseTape(value);
  const { markets, cashUsd } = tape;
  const scenarios = options.scenarios === undefined ? defaultScenarios() : options.scenarios;
  if (!Array.isArray(scenarios) || !scenarios.length) throw Error('Supply at least one scenario');
  if (options.crossingSensitivity !== undefined && typeof options.crossingSensitivity !== 'boolean')
    throw Error('Expected a boolean crossingSensitivity');
  const policies: CrossingPolicy[] = options.crossingSensitivity ? ['samePrice','throughVolume'] : ['strict'];
  const configs = scenarios.flatMap(scenario => policies.map(crossingPolicy => {
    const { latency, settings } = configure(scenario);
    const name = crossingPolicy === 'strict' ? settings.name : settings.name+' · '+crossingPolicy;
    return { latency, settings:{ ...settings, name, crossingPolicy } };
  }));
  if (new Set(scenarios.map(s => s.name)).size !== scenarios.length) throw Error('Scenario names must be unique');
  const tickPolicy = options.tickPolicy ?? 'events';
  if (!['events','infer-extremes'].includes(tickPolicy)) throw Error('Unknown tick policy');
  const hasChain = tape.inputs.some(i => i.kind === 'chainReceipt');
  const hasPayout = tape.inputs.some(i => i.kind === 'payout');
  if (options.strategyFactory && !options.useRecordedReceipts &&
      (hasChain || hasPayout || tape.inputs.some(i => i.kind === 'rebate')))
    throw Error('A strategy needs explicit useRecordedReceipts for captured cash or chain receipts');
  const operations = options.operations ?? (hasChain ? 'recorded' : 'model');
  const redemption = options.redemption ?? (hasPayout ? 'recorded' : 'model');
  if (![operations,redemption].every(mode => mode === 'recorded' || mode === 'model')) throw Error('Invalid receipt mode');
  const cutoff = options.until ?? Infinity;
  const source=recording(tape,cutoff,tickPolicy==='infer-extremes');
  const strategyId = options.strategyId ?? (options.strategyFactory ? digest(String(options.strategyFactory)) : 'tape');
  const inputs = source.inputs;
  const strategies = new Set<MakerStrategy>();
  const paths = configs.map(({latency,settings:s}) => {
    const strategy = options.strategyFactory?.();
    if (options.strategyFactory && (typeof strategy !== 'function' || strategies.has(strategy)))
      throw Error('strategyFactory must return a fresh callback for every scenario');
    if (strategy) strategies.add(strategy);
    const {feeds,finish} = source.open();
    const replay = replayWithFeeds({ cashUsd, markets, inputs, latency, strategy, drain:true, until:options.until,
      mirroredDepth:s.makerDepth === 'overlap', queueAheadFraction:s.queueAheadFraction, cancelCreditFraction:s.cancelCreditFraction,
      takerDepthFraction:s.takerDepthFraction, maxBookAgeMs:s.maxBookAgeMs, maxRestingGapMs:s.maxRestingGapMs,
      operations:operations === 'model' ? {splitMs:s.splitMs,splitFeeUsd:s.splitFeeUsd,mergeFeeUsd:s.mergeFeeUsd} : undefined,
      redemptionMs:redemption === 'model' ? s.redemptionMs : undefined,
    },feeds,s.crossingPolicy);
    const { perMarket, execution, latencyMs } = executionSummary(replay.audit, cutoff, finish(), replay.pendingOrders);
    const risk = riskReport(replay,cashUsd,markets,options.until);
    const rows = risk.markets.map((m,i) => ({...m, openMs:markets[i].openMs, endMs:markets[i].endMs,
      ...perMarket.get(m.market) ?? {fills:0,makerShares:0,takerShares:0,volumeUsd:0} }));
    const sum = (key: 'fees'|'postedRebates'|'payoutDue'|'sellPnl'|'mergePnl'|'heldPairPnl'|'settlementDirectionalPnl') =>
      units(rows.reduce((n,m) => n + micro(m[key] ?? 0),0));
    const net = replay.scoredNetExRebate, rebatesUsd = sum('postedRebates');
    return {
      name:s.name, settings:s, latencyPools:replay.latencyPools,
      status: net === null ? 'incomplete' : !(execution.filled + execution.partial + execution.splits + execution.merges) ?
        'inactive' : options.crossingSensitivity ? 'sensitivity' : 'scored',
      netUsd:net, feesUsd:sum('fees'), rebatesUsd,
      netWithRebatesUsd:net === null ? null : units(micro(net)+micro(rebatesUsd)),
      attribution:net === null ? null : { sellsUsd:sum('sellPnl'), mergesUsd:sum('mergePnl'),
        heldPairsUsd:sum('heldPairPnl'), directionalUsd:sum('settlementDirectionalPnl'), costsUsd:sum('fees') },
      wallet:{cashUsd:replay.cashUsd,availableUsd:replay.availableUsd,reservedUsd:replay.reservedUsd,
        pendingSaleUsd:replay.pendingSaleUsd,pendingChain:replay.pendingChain,pendingOrders:replay.pendingOrders,payoutDueUsd:sum('payoutDue')},
      markets:rows, modeledMarkets:rows.filter(m=>m.modeledCrossings.length).length, affectedMarkets:rows.filter(m=>m.issues.length).length, tradedMarkets:perMarket.size,
      execution, latencyMs, risk:risk.risk, audit:replay.audit, commands:replay.commands,
    };
  });
  const identity=source.identity();
  const metadata = {
    engineVersion, ...identity, strategyId, openingCashUsd:cashUsd,
    ...(options.readerId && { readerId:options.readerId }),
    operations, redemption, tickPolicy, until:options.until ?? null,
    scenariosSource:options.scenarios ? 'custom' : 'illustrative',
    runSha256:digest([engineVersion,identity.tapeSha256,strategyId,operations,redemption,tickPolicy,cutoff,scenarios,options.readerId,policies]),
  };
  const ranked = paths.filter(p => p.netUsd !== null).map(p => ({name:p.name,netUsd:p.netUsd!})).sort((a,b)=>a.netUsd-b.netUsd);
  const envelope = ranked.length === paths.length && paths.length >= 2
    ? { worst:ranked[0], best:ranked.at(-1)!, widthUsd:units(micro(ranked.at(-1)!.netUsd)-micro(ranked[0].netUsd)) } : null;
  const sensitivity = options.crossingSensitivity ? {
    range:envelope,
    pairs:scenarios.map(({name},i) => {
      const samePriceUsd = paths[2*i].netUsd, throughVolumeUsd = paths[2*i+1].netUsd;
      const differenceUsd = samePriceUsd === null || throughVolumeUsd === null ? null :
        units(micro(throughVolumeUsd)-micro(samePriceUsd));
      return { name, samePriceUsd, throughVolumeUsd, differenceUsd };
    }),
  } : null;
  return { schemaVersion:1, metadata, markets, range:sensitivity ? null : envelope, sensitivity, paths };
}
export type BacktestReport = ReturnType<typeof runBacktest>;
export type ScenarioReport = BacktestReport['paths'][number];
