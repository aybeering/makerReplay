import assert from 'node:assert/strict';
import test from 'node:test';
import { demo } from '../scripts/demo.mts';

test('Studio compares three independent execution examples on one synthetic tape', () => {
  const { tape, runs } = demo();
  assert.equal(tape.markets.length, 52);
  assert.ok(tape.inputs.every((input) => input.kind === 'feed' || input.kind === 'outcome'));
  assert.equal(new Set(runs.map((run) => run.report.metadata.tapeSha256)).size, 1);
  assert.equal(new Set(runs.map((run) => run.report.metadata.runSha256)).size, 3);
  assert.deepEqual(
    runs.map((run) => run.label),
    ['Join bid', 'Take ask', 'Pair hedge'],
  );

  for (const { report } of runs) {
    assert.deepEqual(
      report.paths.map((p) => p.name),
      ['Fast', 'Reference', 'Stress'],
    );
    assert.ok(report.range && report.range.widthUsd > 0);
    for (const path of report.paths) {
      assert.equal(path.status, 'scored');
      assert.ok(path.risk.settled && path.risk.settled.maxDrawdownUsd > 0);
      assert.ok(path.risk.settled.wins > 0 && path.risk.settled.losses > 0);
      assert.equal(path.affectedMarkets, 0);
    }
  }
  const [maker, taker, paired] = runs.map((run) => run.report.paths[1]);
  assert.ok(maker.execution.makerFills > 0 && maker.execution.takerFills === 0);
  assert.ok(taker.execution.takerFills > 0 && taker.execution.makerFills === 0);
  assert.ok(paired.attribution && Math.abs(paired.attribution.heldPairsUsd) > 0);
  assert.equal(paired.tradedMarkets, taker.tradedMarkets);
});
