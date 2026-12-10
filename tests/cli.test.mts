import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MakerJournal, parseTape, replayMaker } from '../src/index.mts';

const file=(relative:string)=>fileURLToPath(new URL(relative,import.meta.url));
const fixture=file('../examples/elevenShares.json'), cli=file('../bin/replay.mts'), example=file('../examples/elevenShares.mts');
const run=(...args:string[])=>spawnSync(process.execPath,args,{encoding:'utf8',cwd:tmpdir()});
const data=()=>JSON.parse(readFileSync(fixture,'utf8'));

test('documented example runs outside the project directory with both depth assumptions',()=>{
  for(const [args,total] of [[[], '4 + 5 + 2 = 11'],[['--mirrored-depth'],'2 + 5 + 4 = 11']] as const){
    const p=run(example,...args); assert.equal(p.status,0,p.stderr);
    assert.ok(p.stdout.includes('2 trade reports | 1 unique trade | 11 shares')); assert.ok(p.stdout.includes(total));
    assert.equal(run(example,...args).stdout,p.stdout);
  }
});
test('the command and library return the same matches and write a deterministic audit',t=>{
  const dir=mkdtempSync(join(tmpdir(),'replay-cli-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const first=join(dir,'first.json'),second=join(dir,'second.json');
  const r=run(cli,fixture,'--audit',first); assert.equal(r.status,0,r.stderr);
  const fromCli=JSON.parse(r.stdout), fromLib=replayMaker(parseTape(data()));
  assert.deepEqual(fromCli.matches,fromLib.audit.filter(e=>e.kind==='match'));
  assert.deepEqual(fromCli.matches.map((e:{id:string;size:number})=>[e.id,e.size]),[['sellUp',5],['buyDown',2]]);
  assert.equal(run(cli,fixture,'--audit',second).status,0); assert.deepEqual(readFileSync(first),readFileSync(second));
  assert.notEqual(run(cli,fixture,'--audit',first).status,0);
});
test('CLI replays a journal with two process clocks without needing a capture service',t=>{
  const dir=mkdtempSync(join(tmpdir(),'replay-journal-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'fixture.ndjson'), tape=parseTape(data()), j=new MakerJournal(path);
  j.append({kind:'account',cashUsd:tape.cashUsd});j.append({kind:'market',spec:tape.markets[0]});
  const append=(run:string,i:number)=>{ const {at,...value}=tape.inputs[i]; j.append({kind:'input',run,monoMs:at,value}); };
  for(const [n,indices] of [['a',[0,1,2,3,4,5]],['b',[6,7,8]]] as const) {
    j.append({kind:'clock',run:n,monoMs:0,utcMs:0,uncertaintyMs:0});
    for(const i of indices) append(n,i);
  }
  j.close();
  assert.equal(run(cli,'--journal',path).stdout,run(cli,fixture).stdout);
});
test('a caller can plug in a local callback, and recorded commands cannot be mixed with one',t=>{
  const dir=mkdtempSync(join(tmpdir(),'replay-policy-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const policy=join(dir,'callback.mjs'), path=join(dir,'tape.json'), tape=data();
  writeFileSync(policy,'export default function observe() { return []; }\n');
  assert.match(run(cli,fixture,'--policy',policy).stderr,/commands/);
  tape.inputs=tape.inputs.filter((i:{kind:string})=>i.kind!=='command'); writeFileSync(path,JSON.stringify(tape));
  assert.match(run(cli,path,'--policy',policy).stderr,/receipts/);
  tape.inputs=tape.inputs.filter((i:{kind:string})=>i.kind!=='chainReceipt'); writeFileSync(path,JSON.stringify(tape));
  const p=run(cli,path,'--policy',policy); assert.equal(p.status,0,p.stderr); assert.equal(JSON.parse(p.stdout).commandCount,0);
});
test('malformed input gives an actionable error without producing an audit',t=>{
  const dir=mkdtempSync(join(tmpdir(),'replay-bad-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const tape=data(), path=join(dir,'bad.json'); tape.inputs[0].event.bids=[{price:'invalid',size:'7'}];
  writeFileSync(path,JSON.stringify(tape)); const p=run(cli,path);
  assert.notEqual(p.status,0); assert.match(p.stderr,/inputs\[0\]/);
  for(const f of [cli,file('../bin/record.mts')]) assert.equal(run(f,'--help').status,0);
});

test('a callback forwarding the same synthetic orders preserves fills and the final wallet',()=>{
  const tape=parseTape(data()), reference=replayMaker(tape);
  const supplied=replayMaker({...tape,
    inputs:tape.inputs.map(i=>i.kind==='command'?{kind:'signal',market:i.market,at:i.at,payload:i.action}:i),
    strategy(event){if(event.kind==='signal')return [{afterMs:0,action:event.payload as import('../src/index.mts').MakerAction}];}
  });
  assert.deepEqual(supplied.audit.filter(r=>r.kind==='match'),reference.audit.filter(r=>r.kind==='match'));
  assert.deepEqual(supplied.markets,reference.markets); assert.equal(supplied.cashUsd,reference.cashUsd);
});
