import { createHash } from 'node:crypto';
import type { MakerStrategy } from './contracts.mts';
import { replayMaker } from './replay.mts';
import { parseTape } from './tape.mts';
import { inferTickChanges } from './rules.mts';
import { riskReport } from './risk.mts';
import { executionSummary, feedDelays } from './statistics.mts';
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
  until?: number;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Evaluate independent executions of one tape. Never splice the best market from each path. */
export function runBacktest(value: unknown, options: BacktestOptions = {}) {
  checkKeys(options,['scenarios','strategyFactory','strategyId','readerId','useRecordedReceipts','operations','redemption','tickPolicy','until'],'backtest option');
  const tape = parseTape(value);
  const { markets, cashUsd } = tape;
  const scenarios = options.scenarios === undefined ? defaultScenarios() : options.scenarios;
  if (!Array.isArray(scenarios) || !scenarios.length) throw Error('Supply at least one scenario');
  const configs = scenarios.map(configure);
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
  const extra = tickPolicy === 'infer-extremes' ? inferTickChanges(markets,tape.inputs.filter(i => i.at <= cutoff)) : [];
  const inputs = extra.length ? [...tape.inputs,...extra] : tape.inputs;
  const inputHash = createHash('sha256').update(JSON.stringify([tape.version,cashUsd,markets]));
  for (const row of tape.inputs) inputHash.update('\n').update(JSON.stringify(row));
  const tapeSha256 = inputHash.digest('hex');
  const strategyId = options.strategyId ?? (options.strategyFactory ? digest(String(options.strategyFactory)) : 'tape');
  const metadata = {
    engineVersion, tapeSha256, strategyId, inputCount:tape.inputs.length, openingCashUsd:cashUsd,
    ...(options.readerId && { readerId:options.readerId }),
    operations, redemption, tickPolicy, inferredTickChanges:extra.length, until:options.until ?? null,
    scenariosSource:options.scenarios ? 'custom' : 'illustrative',
    runSha256:digest([engineVersion,tapeSha256,strategyId,operations,redemption,tickPolicy,cutoff,scenarios,options.readerId]),
  };
  const sharedFeed = feedDelays(inputs,cutoff);
  const strategies = new Set<MakerStrategy>();
  const paths = configs.map(({latency,settings:s}) => {
    const strategy = options.strategyFactory?.();
    if (options.strategyFactory && (typeof strategy !== 'function' || strategies.has(strategy)))
      throw Error('strategyFactory must return a fresh callback for every scenario');
    if (strategy) strategies.add(strategy);
    const replay = replayMaker({ cashUsd, markets, inputs, latency, strategy, drain:true, until:options.until,
      mirroredDepth:s.makerDepth === 'overlap', queueAheadFraction:s.queueAheadFraction, cancelCreditFraction:s.cancelCreditFraction,
      takerDepthFraction:s.takerDepthFraction, maxBookAgeMs:s.maxBookAgeMs,
      operations:operations === 'model' ? {splitMs:s.splitMs,splitFeeUsd:s.splitFeeUsd,mergeFeeUsd:s.mergeFeeUsd} : undefined,
      redemptionMs:redemption === 'model' ? s.redemptionMs : undefined,
    });
    const { perMarket, execution, latencyMs } = executionSummary(replay.audit, cutoff, sharedFeed, replay.pendingOrders);
    const risk = riskReport(replay,cashUsd,markets,options.until);
    const rows = risk.markets.map((m,i) => ({...m, openMs:markets[i].openMs, endMs:markets[i].endMs,
      ...perMarket.get(m.market) ?? {fills:0,makerShares:0,takerShares:0,volumeUsd:0} }));
    const sum = (key: 'fees'|'postedRebates'|'payoutDue'|'sellPnl'|'mergePnl'|'heldPairPnl'|'settlementDirectionalPnl') =>
      units(rows.reduce((n,m) => n + micro(m[key] ?? 0),0));
    const net = replay.scoredNetExRebate, rebatesUsd = sum('postedRebates');
    return {
      name:s.name, settings:s, latencyPools:replay.latencyPools,
      status: net === null ? 'incomplete' : execution.filled + execution.partial + execution.splits + execution.merges ? 'scored' : 'inactive',
      netUsd:net, feesUsd:sum('fees'), rebatesUsd,
      netWithRebatesUsd:net === null ? null : units(micro(net)+micro(rebatesUsd)),
      attribution:net === null ? null : { sellsUsd:sum('sellPnl'), mergesUsd:sum('mergePnl'),
        heldPairsUsd:sum('heldPairPnl'), directionalUsd:sum('settlementDirectionalPnl'), costsUsd:sum('fees') },
      wallet:{cashUsd:replay.cashUsd,availableUsd:replay.availableUsd,reservedUsd:replay.reservedUsd,
        pendingSaleUsd:replay.pendingSaleUsd,pendingChain:replay.pendingChain,pendingOrders:replay.pendingOrders,payoutDueUsd:sum('payoutDue')},
      markets:rows, affectedMarkets:rows.filter(m=>m.issues.length).length, tradedMarkets:perMarket.size,
      execution, latencyMs, risk:risk.risk, audit:replay.audit, commands:replay.commands,
    };
  });
  const ranked = paths.filter(p => p.netUsd !== null).map(p => ({name:p.name,netUsd:p.netUsd!})).sort((a,b)=>a.netUsd-b.netUsd);
  const range = ranked.length === paths.length && paths.length >= 2
    ? { worst:ranked[0], best:ranked.at(-1)!, widthUsd:units(micro(ranked.at(-1)!.netUsd)-micro(ranked[0].netUsd)) } : null;
  return { schemaVersion:1, metadata, markets, range, paths };
}
export type BacktestReport = ReturnType<typeof runBacktest>;
export type ScenarioReport = BacktestReport['paths'][number];
