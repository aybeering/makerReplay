import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { demoTape, engineVersion, runBacktest, writeBacktestReport } from '../src/index.mts';
import { book, cmd, market, outcome, print } from './fixtures.mts';

const file=(name:string)=>fileURLToPath(new URL(name,import.meta.url));
const dir=(t:test.TestContext)=>{
  const d=mkdtempSync(join(tmpdir(),'report-test-'));
  t.after(()=>rmSync(d,{recursive:true,force:true}));return d;
};
const run=(root:string,...args:string[])=>spawnSync(process.execPath,[file('../bin/backtest.mts'),...args],{cwd:root,encoding:'utf8'});
const read=(d:string,f:string)=>readFileSync(join(d,f),'utf8');

test('one command writes a complete, repeatable artifact set, never overwriting an existing directory',t=>{
  const d=dir(t);
  const p=run(d,'demo','--out','first','--save-demo','fixture.json');
  assert.equal(p.status,0,p.stderr);
  assert.equal(run(d,'demo','--out','first').status,1);
  assert.equal(run(d,'demo','--out','second').status,0);
  const first=join(d,'first'), manifest=read(first,'SHA256SUMS');
  assert.equal(manifest,read(join(d,'second'),'SHA256SUMS'));
  assert.equal(manifest.trim().split('\n').length,9);
  for(const line of manifest.trim().split('\n')) {
    const [expected,name]=line.split('  ');
    assert.equal(createHash('sha256').update(read(first,name)).digest('hex'),expected,name);
  }
  assert.deepEqual(JSON.parse(read(d,'fixture.json')),demoTape());
  const summary=JSON.parse(read(first,'summary.json'));
  assert.equal(summary.metadata.engineVersion,JSON.parse(readFileSync(file('../package.json'),'utf8')).version);
  assert.equal(summary.metadata.engineVersion,engineVersion);
  assert.equal(summary.range.worst.netUsd,-5.00136);
  assert.equal(summary.range.best.netUsd,-4.08136);
  const matches=read(first,'audit.ndjson').trim().split('\n').map(s=>JSON.parse(s)).filter(e=>e.kind==='match');
  assert.equal(matches.length,124);
  assert.equal(read(first,'fills.csv').trim().split('\n').length,matches.length+1);
  assert.equal(read(first,'markets.csv').trim().split('\n').length,73);
  assert.equal(read(first,'latency.csv').trim().split('\n').length,43);
  const tails=read(first,'tails.csv');
  for(const value of ['"feed","ms"','"queueAhead","shares"','"priceImprovement","USD/share"','"settledDrawdown","USD"',
    '"floorDrawdown","USD"','"marketLoss","USD"']) assert.ok(tails.includes(value),value);
  assert.ok(read(first,'report.html').includes('id="report"'));
});
test('the CLI labels hypothetical crossings separately from the headline range',t=>{
  const d=dir(t);
  const data={version:1,markets:[market],cashUsd:10,inputs:[...book(),
    cmd(1,{kind:'place',leg:0,side:'BUY',size:3,price:.4,id:'order'}),print(600,.39,2),outcome()]};
  writeFileSync(join(d,'input.json'),JSON.stringify(data));
  assert.equal(run(d,'input.json','--out','default').status,2);
  const p=run(d,'input.json','--crossing-sensitivity','--out','paired');
  assert.equal(p.status,0,p.stderr);
  assert.match(p.stdout,/Crossing sensitivity only/);
  const report=join(d,'paired'), summary=JSON.parse(read(report,'summary.json'));
  assert.equal(summary.range,null);
  assert.equal(summary.sensitivity.pairs.length,3);
  assert.equal(summary.sensitivity.pairs[0].differenceUsd,1.2);
  assert.match(read(report,'fills.csv'),/,"throughVolume"\n/);
  assert.match(read(report,'markets.csv'),/,"samePrice","tradeThroughUnresolved"/);
  assert.match(read(report,'report.html'),/Crossing sensitivity only/);
});

test('failed evidence still produces diagnostics and signals the caller with exit code 2', t=>{
  const d=dir(t);
  writeFileSync(join(d,'partial.json'),JSON.stringify({version:1,markets:[market],cashUsd:100,inputs:book()}));
  const p=run(d,'partial.json','--out','partial');
  assert.equal(p.status,2,p.stderr);
  assert.match(p.stderr,/Incomplete evidence/);
  assert.equal(JSON.parse(read(join(d,'partial'),'summary.json')).range,null);
});
test('an unusual market ID remains inert in HTML, CSV and the audit', t=>{
  const d=dir(t), id='=demo,"x"</script><b>id</b>';
  const report=runBacktest({version:1,markets:[{...market,id}],cashUsd:1,inputs:[...book(),outcome()].map(e=>({...e,market:id}))});
  const out=writeBacktestReport(report,join(d,'report'));
  assert.ok(!read(out,'report.html').includes('</script><b>id'));
  assert.ok(read(out,'markets.csv').includes("'=demo,"+'""x""'));
  assert.equal(JSON.parse(read(out,'audit.ndjson').split('\n')[0]).market,id);
});
test('the CLI factory is local, initialized per path and pinned by a content hash',t=>{
  const d=dir(t);
  const strategy='export default () => (e) => e.kind==="signal" ? [{afterMs:0,action:{kind:"take",timeInForce:"FAK",leg:0,side:"BUY",id:"single",price:.5,size:1}}] : [];';
  writeFileSync(join(d,'strategy.mjs'),strategy);
  writeFileSync(join(d,'test.json'),JSON.stringify({version:1,markets:[market],cashUsd:10,inputs:[...book(),
    {kind:'signal',market:market.id,at:5,payload:null},outcome()]}));
  const p=run(d,'test.json','--out','test','--strategy','strategy.mjs');
  assert.equal(p.status,0,p.stderr);
  const summary=JSON.parse(read(join(d,'test'),'summary.json'));
  assert.equal(summary.metadata.strategyId,createHash('sha256').update(strategy).digest('hex'));
  assert.equal(summary.paths[0].netUsd,.495);
});

test('the documented example accepts raw market frames and reports both roles on the same order',t=>{
  const d=dir(t);
  const p=run(d,file('../examples/publicFrames.json'),'--strategy',file('../examples/oneOrder.mts'),
    '--config',file('../examples/scenarios.json'),'--out','example');
  assert.equal(p.status,0,p.stderr);
  const r=JSON.parse(read(join(d,'example'),'summary.json'));
  assert.deepEqual(r.paths.map((s:typeof r.paths[0])=>[s.execution.takerShares,s.execution.makerShares,s.netUsd]),
    [[2,3,-2.60998],[1,3,-2.08499]]);
});

test('the strict age policy on the sparse demonstration withholds both paths',()=>{
  const config=JSON.parse(readFileSync(file('../examples/scenarios.json'),'utf8'));
  const report=runBacktest(demoTape(),config);
  assert.equal(report.range,null);
  for(const path of report.paths) {
    assert.equal(path.affectedMarkets,12);
    assert.equal(path.markets.filter(m=>m.issues.includes('staleBook')).length,12);
  }
});

test('a trusted external reader loads a recording directly, validates it and pins the module',t=>{
  const d=dir(t);
  const code='import {readFileSync} from "node:fs"; export default async file => JSON.parse(readFileSync(file,"utf8").slice(4));';
  writeFileSync(join(d,'reader.mjs'),code);
  writeFileSync(join(d,'raw.txt'),'DATA'+JSON.stringify(demoTape()));
  const p=run(d,'raw.txt','--reader','reader.mjs','--out','custom');
  assert.equal(p.status,0,p.stderr);
  const summary=JSON.parse(read(join(d,'custom'),'summary.json'));
  assert.equal(summary.metadata.readerId,createHash('sha256').update(code).digest('hex'));
  assert.equal(summary.range.worst.netUsd,-5.00136);
  assert.equal(run(d,'raw.txt','--reader','reader.mjs','--journal').status,1);
  writeFileSync(join(d,'raw.txt'),'DATA{}');
  assert.equal(run(d,'raw.txt','--reader','reader.mjs').status,1);
});
