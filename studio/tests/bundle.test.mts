import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { demoTape, runBacktest, writeBacktestReport } from '../../src/index.mts';
import { bundle, readRun, readTape, render } from '../scripts/bundle.mts';
import type { Run } from '../src/schema.mts';

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const tape = demoTape();
tape.markets = tape.markets.slice(0, 1);
const market = tape.markets[0].id;
tape.inputs = tape.inputs.filter((row) => row.market === market);
const marker = 'synthetic-omitted-field';
tape.inputs.push({ kind: 'signal', at: 20, market, payload: marker });
// Match the journal reader's key order: the engine fingerprints serialized input rows.
tape.inputs = tape.inputs.map(({ at, ...value }) => ({ ...value, at }));
const report = runBacktest(tape, { strategyId: 'fixture' });
const run: Run = { label: 'Trial', report, verified: false, synthetic: false };

test('read only the selected files and verify each supplied companion when a manifest exists', async (t) => {
  const dir = writeBacktestReport(report, join(scratch(t), 'run'));
  writeFileSync(join(dir, 'other.json'), JSON.stringify({ marker }));
  const loaded = await readRun(dir, run.label);
  assert.equal(loaded.label, run.label);
  assert.equal(loaded.verified, true);
  assert.equal(loaded.synthetic, false);
  assert.equal(JSON.stringify(loaded).includes(marker), false);
  const audit = join(dir, 'audit.ndjson');
  writeFileSync(audit, readFileSync(audit, 'utf8') + ' ');
  await assert.rejects(readRun(dir, run.label), /checksum mismatch/);
  rmSync(audit);
  rmSync(join(dir, 'SHA256SUMS'));
  const summary = await readRun(dir, run.label);
  assert.equal(summary.verified, false);
  assert.ok(summary.report.paths.every((p) => !p.audit.length));
  assert.deepEqual(bundle([summary]).books, []);
});

test('JSON and clock-calibrated journal imports bind to the same report', (t) => {
  const dir = scratch(t);
  const path = join(dir, 'tape.json'),
    journal = join(dir, 'capture.ndjson');
  writeFileSync(path, JSON.stringify(tape));
  const rows = [
    { kind: 'account', cashUsd: tape.cashUsd },
    { kind: 'market', spec: tape.markets[0] },
    { kind: 'clock', run: 'test', monoMs: 100, utcMs: 0, uncertaintyMs: 0 },
    ...tape.inputs.map(({ at, ...value }) => ({ kind: 'input', run: 'test', monoMs: at + 100, value })),
  ];
  writeFileSync(journal, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const json = bundle([run], readTape(path, false));
  assert.deepEqual(bundle([run], readTape(journal, true)), json);
  assert.equal(json.books.length, 1);
  const book = json.books[0];
  assert.equal(book.hash, report.metadata.tapeSha256);
  const depth = gunzipSync(Buffer.from(book.gzip, 'base64')).toString();
  assert.equal(JSON.parse(depth).market, market);
  assert.equal(depth.includes(marker), false);
  assert.equal(JSON.stringify(json).includes(marker), false);
  assert.ok(json.runs[0].report.paths.every((p) => p.commands.length === 0 && p.audit.length > 0));
  assert.ok(report.paths[0].commands.length > 0);
});

test('reject absent reports, a mismatched recording, or incompatible replay cutoffs', () => {
  assert.throws(() => bundle([], tape), /report directories/);
  assert.throws(() => bundle([run], { ...tape, cashUsd: tape.cashUsd + 1 }), /fingerprint/);
  const partial = { ...run, report: runBacktest(tape, { until: 1000 }) };
  assert.throws(() => bundle([run, partial], tape), /matching input and cutoff/);
});

test('inline payload preserves literal labels as inert JSON', () => {
  const slot = '<script type="application/json" id="payload"></script>';
  const data = bundle([{ ...run, label: '</script><b>$&</b>' }]);
  const html = render(slot, data);
  assert.equal(html.split('</script>').length, 2);
  const raw = html.slice(html.indexOf('>') + 1, html.lastIndexOf('</script>'));
  assert.doesNotMatch(raw, /[<&]/);
  assert.equal(JSON.parse(raw).runs[0].label, data.runs[0].label);
  assert.throws(() => render('', data), /slot missing/);
});

test('the default offline page uses synthetic examples and a single shared book per market', () => {
  const { runs, books } = bundle([]);
  assert.equal(runs.length, 3);
  assert.ok(
    runs.every((r) => r.synthetic && !r.verified && r.report.metadata.strategyId.startsWith('synthetic/')),
  );
  assert.deepEqual(
    books.map((b) => b.market),
    runs[0].report.markets.map((m) => m.id),
  );
});
