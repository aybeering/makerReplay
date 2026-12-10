#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseTape, readMakerJournal, replayMaker, sampledLatency } from '../src/index.mts';
import type { MakerStrategy } from '../src/index.mts';

const help = `Usage: maker-replay TAPE.json [options]
  --journal          Read an append-only NDJSON journal instead of a JSON tape
  --mirrored-depth   Treat equivalent depth as overlapping (maximum)
  --samples FILE     Read latency samples supplied by the caller
  --seed N           Seed for the supplied samples (default 0)
  --until MS         Stop replay at this timestamp
  --policy FILE      Import a trusted local default callback for a command-free tape
  --use-receipts     Allow recorded receipts belonging to that callback
  --audit FILE       Save the event-by-event audit to a new file
  --help             Show usage`;
async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean' }, journal: { type: 'boolean' }, 'mirrored-depth': { type: 'boolean' }, samples: { type: 'string' },
    seed: { type: 'string' }, until: { type: 'string' }, policy: { type: 'string' }, 'use-receipts': { type: 'boolean' }, audit: { type: 'string' },
  }});
  if (v.help) return console.log(help);
  if (positionals.length !== 1) throw Error(help);
  const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
  const [file] = positionals, journal = v.journal ? readMakerJournal(file) : undefined;
  const tape = parseTape(journal ? { version: 1, cashUsd: journal.account.cashUsd, markets: journal.markets, inputs: journal.inputs } : read(file));
  const until = v.until === undefined ? undefined : Number(v.until);
  if (until !== undefined && !Number.isFinite(until)) throw Error('Expected a finite --until timestamp');
  if (v.seed !== undefined && !v.samples) throw Error('--seed requires --samples');
  const latency = v.samples ? sampledLatency(read(v.samples), Number(v.seed ?? journal?.account.seed ?? 0)) : undefined;
  if (journal?.account.profile && journal.account.profile !== (latency?.source ?? 'fixed')) throw Error('The journal requires its matching latency profile');
  let strategy: MakerStrategy | undefined;
  if (v.policy) {
    if (tape.inputs.some(i => i.kind === 'command')) throw Error('A policy requires a tape without recorded commands');
    if (!v['use-receipts'] && tape.inputs.some(i => ['payout','rebate','chainReceipt'].includes(i.kind))) throw Error('Use --use-receipts if the recorded receipts belong to your policy');
    strategy = (await import(pathToFileURL(resolve(v.policy)).href)).default;
    if (typeof strategy !== 'function') throw Error('Expected a default callback');
  }
  const { audit, commands, ...result } = replayMaker({ ...tape, strategy, until, latency, mirroredDepth: v['mirrored-depth'] });
  if (v.audit) writeFileSync(v.audit, JSON.stringify({ mirroredDepth: !!v['mirrored-depth'], ...result, commands, audit }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...result, commandCount: commands.length, matches: audit.filter(e => e.kind === 'match') }, null, 2));
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
