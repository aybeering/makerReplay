import { gzipSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTape, readMakerJournal } from '../../src/index.mts';
import type { ReplayTape } from '../../src/index.mts';
import { loadReport } from '../src/input.mts';
import type { Bundle, Run } from '../src/schema.mts';
import { projectTape } from './depth.mts';
import { demo } from './demo.mts';

export async function readRun(dir: string, label: string): Promise<Run> {
  const optional = (name: string) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined;
  const summary = readFileSync(join(dir, 'summary.json'), 'utf8');
  const checksums = optional('SHA256SUMS');
  const report = await loadReport(summary, optional('audit.ndjson'), checksums);
  return {
    label,
    report,
    verified: checksums !== undefined,
    synthetic: report.metadata.strategyId === 'synthetic-demo',
  };
}
export function readTape(path: string, journal: boolean): ReplayTape {
  if (!journal) return parseTape(JSON.parse(readFileSync(path, 'utf8')));
  const j = readMakerJournal(path);
  return parseTape({ version: 1, cashUsd: j.account.cashUsd, markets: j.markets, inputs: j.inputs });
}

export function bundle(runs: Run[], tape?: ReplayTape): Bundle {
  if (!runs.length) {
    if (tape) throw Error('Supply report directories with a tape');
    const sample = demo();
    runs = sample.runs.map((r) => ({ ...r, synthetic: true, verified: false }));
    tape = sample.tape;
  }
  const books: Bundle['books'] = [];
  if (tape) {
    const { report } = runs[0];
    const hash = report.metadata.tapeSha256;
    if (
      runs.some(
        (r) => r.report.metadata.tapeSha256 !== hash || r.report.metadata.until !== report.metadata.until,
      )
    )
      throw Error('Attach a tape only to runs with matching input and cutoff');
    for (const depth of projectTape(tape, report)) {
      books.push({ hash, market: depth.market, gzip: gzipSync(JSON.stringify(depth)).toString('base64') });
    }
  }
  // Do not include strategy commands, the original input tape, or arbitrary files next to the summary.
  return {
    runs: runs.map((r) => ({
      ...r,
      report: { ...r.report, paths: r.report.paths.map((p) => ({ ...p, commands: [] })) },
    })),
    books,
  };
}

export function render(shell: string, data: Bundle) {
  const slot = '<script type="application/json" id="payload"></script>';
  if (!shell.includes(slot)) throw Error('Studio payload slot missing');
  const inert = JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('&', '\\u0026');
  return shell.replace(slot, () => slot.replace('</script>', () => inert + '</script>'));
}
