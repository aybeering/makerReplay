#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runBacktest, readMakerJournal, writeBacktestReport } from '../src/index.mts';
import type { BacktestOptions } from '../src/index.mts';
import { demoTape } from '../src/demo.mts';
import { checkKeys } from '../src/scenarios.mts';

const help = `Usage: maker-backtest [demo | TAPE.json | JOURNAL.ndjson] [options]
  --out DIR        Create a new directory. Default reports/<run-id> with a unique suffix.
  --config FILE    JSON with scenarios, operations, redemption, tickPolicy or until
  --strategy FILE  Trusted local module exporting a default strategy factory
  --reader FILE    Trusted local module exporting a tape reader for a custom input
  --use-receipts   Attribute captured cash and operation receipts to this strategy
  --crossing-sensitivity  Compare same-price and through-volume assumptions separately
  --journal        Read a recorded public-market journal
  --save-demo FILE Write the synthetic input tape to a new JSON file
  --help           Print this help
No arguments run the offline demo. Exit codes: 0 complete, 1 error, 2 incomplete evidence.`;

async function main() {
  const { values:v,positionals }=parseArgs({allowPositionals:true,options:{
    out:{type:'string'},config:{type:'string'},strategy:{type:'string'},reader:{type:'string'},journal:{type:'boolean'},
    'use-receipts':{type:'boolean'},'crossing-sensitivity':{type:'boolean'},'save-demo':{type:'string'},help:{type:'boolean'},
  }});
  if (v.help) return console.log(help);
  if (positionals.length>1) throw Error(help);
  const input=positionals[0] ?? 'demo', demo=input==='demo';
  if (v.reader && (demo || v.journal)) throw Error('--reader needs a custom input without --journal');
  if (demo && (v.journal || v.strategy)) throw Error('Use a command-free recording with --strategy, or run demo alone');
  if (!demo && v['save-demo']) throw Error('--save-demo requires demo');
  const read=(file:string) => JSON.parse(readFileSync(file,'utf8'));
  const options:BacktestOptions=v.config ? read(v.config) : {};
  checkKeys(options,['scenarios','operations','redemption','tickPolicy','crossingSensitivity','until'],'configuration');
  if (v['crossing-sensitivity']) options.crossingSensitivity=true;
  const journal=v.journal ? readMakerJournal(input) : undefined;
  const fingerprint=(file:string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  async function load(file:string) {
    options.readerId=fingerprint(file);
    const reader=(await import(pathToFileURL(resolve(file)).href)).default;
    if(typeof reader!=='function') throw Error('Expected a default tape reader');
    return reader(resolve(input));
  }
  const tape=demo ? demoTape() : journal ?
    {version:1,cashUsd:journal.account.cashUsd,markets:journal.markets,inputs:journal.inputs} : v.reader ? await load(v.reader) : read(input);
  if (v['save-demo']) writeFileSync(v['save-demo'],JSON.stringify(tape,null,2)+'\n',{flag:'wx'});
  if (demo) options.strategyId='synthetic-demo';
  if (v.strategy) {
    options.strategyId=fingerprint(v.strategy);
    options.strategyFactory=(await import(pathToFileURL(resolve(v.strategy)).href)).default;
    if (typeof options.strategyFactory!=='function') throw Error('Expected a default strategy factory');
    options.useRecordedReceipts=!!v['use-receipts'];
  }
  const report=runBacktest(tape,options);
  const profile=journal?.account.profile;
  if(profile && report.paths.some(p=>p.settings.latencySource!==profile)) throw Error('Supply the matching journal latency profile');
  const dir=writeBacktestReport(report,v.out);
  console.table(report.paths.map(p=>({scenario:p.name,status:p.status,netUsd:p.netUsd,maxDrawdownUsd:p.risk.settled?.maxDrawdownUsd ?? null,
    fills:p.execution.makerFills+p.execution.takerFills,markets:p.tradedMarkets,feesUsd:p.feesUsd,p99AckMs:p.latencyMs.orderAck.p99,flagged:p.affectedMarkets})));
  if (report.range) console.log('Net P&L across paths (USD, excluding rebates)',report.range.worst.netUsd,'to',report.range.best.netUsd);
  if (report.sensitivity) {
    console.log('Crossing sensitivity only. No primary range. Differences are through-volume minus same-price (USD).');
    console.table(report.sensitivity.pairs);
    const range=report.sensitivity.range;
    if (range) console.log('Sensitivity across assumed paths (USD, excluding rebates)',range.worst.netUsd,'to',range.best.netUsd);
  }
  if (report.paths.some(p=>p.status==='incomplete')) {
    console.warn('Incomplete evidence. Review the issues in markets.csv. No range issued.');
    process.exitCode=2;
  }
  console.log('Offline report',join(dir,'report.html'));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
