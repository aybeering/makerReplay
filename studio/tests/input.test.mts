import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoTape, runBacktest, writeBacktestReport } from '../../src/index.mts';
import type { BacktestReport } from '../../src/index.mts';
import { comparisonIssue, loadReport } from '../src/input.mts';

const source = runBacktest(demoTape(), { strategyId: 'example-a' });
const other = runBacktest(demoTape(), { strategyId: 'example-b' });

test('round-trip engine files and verify only the files supplied', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'studio-input-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dir = writeBacktestReport(source, join(tmp, 'report'));
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');
  const summary = read('summary.json'),
    audit = read('audit.ndjson'),
    manifest = read('SHA256SUMS');
  const full = JSON.parse(JSON.stringify(source));
  assert.deepEqual(await loadReport(summary, audit, manifest), full);
  assert.deepEqual(await loadReport(JSON.stringify(full)), full);
  const without = await loadReport(summary, undefined, manifest);
  assert.ok(without.paths.every((p) => !p.audit.length));
  assert.deepEqual(without.range, source.range);
  await assert.rejects(loadReport(summary + ' ', audit, manifest), /summary.json checksum/);
  await assert.rejects(loadReport(summary, audit + ' ', manifest), /audit.ndjson checksum/);
  await assert.rejects(loadReport(summary, audit, manifest + manifest), /entry/);
  await assert.rejects(loadReport(summary, audit, ''), /entry/);
  await assert.rejects(loadReport(summary, ''), /audit/);
  await assert.rejects(loadReport(summary, '{"scenario":"unrelated"}'), /unknown audit scenario/);
  await assert.rejects(loadReport(summary, 'oops'), /audit.ndjson line 1/);
  await assert.rejects(loadReport(JSON.stringify(full), audit), /two sources/);
});

test('preserve cutoffs, unscored paths and inactive paths without turning missing results into zero', async () => {
  for (const until of [0, 3450, 18000, 53000]) {
    const r = await loadReport(JSON.stringify(runBacktest(demoTape(), { until })));
    assert.equal(r.range, null);
    assert.ok(
      r.paths.every((p) => p.netUsd === null && p.risk.settled === null && p.status === 'incomplete'),
    );
  }
  const tape = demoTape();
  tape.inputs = tape.inputs.filter((e) => e.kind !== 'command');
  const inactive = await loadReport(JSON.stringify(runBacktest(tape)));
  assert.ok(inactive.paths.every((p) => p.status === 'inactive' && p.netUsd === 0));
});

test('sensitivity comparisons keep the crossing assumptions and range distinct', async () => {
  const report = runBacktest(demoTape(), { crossingSensitivity: true });
  const r = await loadReport(JSON.stringify(report));
  assert.equal(r.range, null);
  assert.ok(r.sensitivity?.range);
  assert.equal(r.sensitivity.pairs.length, 3);
  r.sensitivity.pairs[0].differenceUsd = 100;
  await assert.rejects(loadReport(JSON.stringify(r)), /sensitivity pair/);
  const partial = runBacktest(demoTape(), { crossingSensitivity: true, until: 2000 });
  assert.equal((await loadReport(JSON.stringify(partial))).sensitivity?.range, null);
});

test('reject inconsistent totals, malformed numeric fields and misattributed audit events', async () => {
  await assert.rejects(loadReport('{'), /JSON/);
  await assert.rejects(loadReport('{}'), /schemaVersion/);
  const invalid: Array<(r: BacktestReport) => void> = [
    (r) => r.paths.push(r.paths[0]),
    (r) => (r.paths[0].settings.splitFeeUsd = -1),
    (r) => r.paths[0].markets[0].volumeUsd++,
    (r) => (r.paths[0].markets[0].winningLeg = null),
    (r) => r.paths[0].markets[0].fills++,
    (r) => (r.paths[0].netUsd = null),
    (r) => r.paths[0].attribution!.sellsUsd++,
    (r) => (r.paths[0].latencyMs.feed.p99 = null),
    (r) => r.paths[0].risk.floor.maxDrawdownUsd++,
    (r) => r.paths[0].risk.settled!.points[0].drawdownUsd++,
    (r) => (r.paths[0].audit[0].market = 'unrelated'),
    (r) => (r.paths[0].audit[0].scenario = 'unrelated'),
    (r) => (r.paths[0].audit.find((e) => e.kind === 'match')!.id = 'unrelated'),
    (r) => (r.paths[0].audit = r.paths[0].audit.filter((e) => e.kind !== 'match')),
    (r) => r.range!.widthUsd++,
  ];
  for (const change of invalid) {
    const r = structuredClone(source);
    change(r);
    await assert.rejects(loadReport(JSON.stringify(r)), /Invalid report/, String(change));
  }
});

test('comparison requires two distinct strategies with matching observations and execution assumptions', () => {
  const issue = (r: BacktestReport) => comparisonIssue(source, r, 'Reference');
  assert.equal(issue(other), null);
  assert.match(issue(source)!, /distinct/);
  assert.match(comparisonIssue(source, other, 'unrelated')!, /missing/);
  const incompatible: Array<(r: BacktestReport) => void> = [
    (r) => (r.metadata.strategyId = source.metadata.strategyId),
    (r) => (r.metadata.runSha256 = source.metadata.runSha256),
    (r) => (r.metadata.engineVersion = 'unknown'),
    (r) => r.metadata.openingCashUsd++,
    (r) => (r.metadata.until = 0),
    (r) => (r.metadata.tapeSha256 = '0'.repeat(64)),
    (r) => (r.metadata.operations = 'recorded'),
    (r) => (r.metadata.tickPolicy = 'infer-extremes'),
    (r) => (r.metadata.redemption = 'recorded'),
    (r) => r.markets.reverse(),
    (r) => (r.markets[0].tickSize = 0.001),
    (r) => (r.paths[1].netUsd = null),
    (r) => (r.paths[1].settings.queueAheadFraction = 0.4),
    (r) => (r.paths[1].settings.crossingPolicy = 'throughVolume'),
    (r) => (r.paths[1].settings.latency!.placeMs = 10),
  ];
  for (const change of incompatible) {
    const r = structuredClone(other);
    change(r);
    assert.ok(issue(r), String(change));
  }
});

test('sample counts cannot establish identical latency distributions', async () => {
  const scenarios = [
    {
      name: 'Sampled',
      samples: {
        requests: [{ placeMs: 1, cancelMs: 1 }],
        fills: [{ noticeMs: 1, minedAfterNoticeMs: 1 }],
        merges: [1],
      },
    },
  ];
  const run = (strategyId: string) =>
    loadReport(JSON.stringify(runBacktest(demoTape(), { scenarios, strategyId })));
  assert.match(comparisonIssue(await run('a'), await run('b'), 'Sampled')!, /Sampled latency/);
});
