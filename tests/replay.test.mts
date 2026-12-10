import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayMaker } from '../src/replay.mts';
import type { MakerAction, MakerInput, MakerMarket, ReplayOptions } from '../src/replay.mts';
import type { MarketEvent } from '../src/makerQueue.mts';
import type { MakerLatency } from '../src/latency.mts';
import { MakerJournal, readMakerJournal } from '../src/journal.mts';

const market = 'one', spec: MakerMarket = { id: market, tokens: ['up','dn'], openMs: 0, endMs: 10_000, minSize: 5, tickSize: 0.01 };
const latency: MakerLatency = { source: 'test fixture',
  order: () => ({ place: { effectiveMs: 30, ackMs: 80 }, cancel: { effectiveMs: 240, ackMs: 320 } }),
  fill: () => ({ noticeMs: 100, minedAfterNoticeMs: 200 }), merge: () => 2200 };
const feed = (event: MarketEvent, at = event.timestamp): MakerInput => ({ kind: 'feed', market, at, event });
const book = (depth = 2, bid = .50): MakerInput[] => [
  feed({ type: 'book', assetId: 'up', bids: [{ price: bid, size: depth }], asks: [{ price: .99, size: 10 }], timestamp: 0 }),
  feed({ type: 'book', assetId: 'dn', bids: [{ price: .01, size: 10 }], asks: [{ price: .99, size: 10 }], timestamp: 0 }) ];
const print = (x: number, size: number, price = .5, side: 'SELL'|'BUY' = 'SELL', at = x, key = 'T' + x, assetId = 'up') =>
  feed({ type: 'last_trade_price', assetId, timestamp: x, side, price, size, transactionHash: key }, at);
const post = (id: string, price = .50, size = 5, side: 'BUY'|'SELL' = 'BUY', leg: 0|1 = 0): MakerAction => ({ kind: 'place', id, leg, side, price, size });
const cmd = (at: number, action: MakerAction): MakerInput => ({ kind: 'command', at, market, action });
const wake = (at: number): MakerInput => ({ kind: 'signal', at, market, payload: null });
const outcome = (at = 10_001): MakerInput => ({ kind: 'outcome', market, at, winner: 0 });
const run = (inputs: MakerInput[], extra: Partial<ReplayOptions> = {}) => replayMaker({ cashUsd: 50, markets: [spec], latency, inputs, ...extra });
const fills = (r: ReturnType<typeof run>) => r.audit.filter(e => e.kind === 'match').map(e => [e.id, e.size]);
const receipt = (at: number, operation: string, success: boolean, feeUsd = 0, cashDeltaUsd?: number): MakerInput =>
  ({ kind: 'chainReceipt', market, at, operation, receipt: operation + '/tx', success, feeUsd, cashDeltaUsd,
    shareDeltas: cashDeltaUsd === undefined ? undefined : [-cashDeltaUsd, -cashDeltaUsd] });

test('local decision latency, venue post-only at arrival and exchange ordering of equal-time prints', () => {
  const tape = [...book(0), wake(50), print(80, 5, .5, 'SELL', 120), print(90, 5), print(100, 5)];
  const r = run(tape, { until: 600, strategy(e) { if (e.kind === 'signal') return [{ afterMs: 10, action: post('decision') }]; } });
  assert.deepEqual(fills(r), [['decision',5]]);
  assert.equal(r.audit.find(e => e.kind === 'match')!.at, 100);
  const privateFill = r.audit.find(e => e.kind === 'fillNotice')!;
  assert.equal(privateFill.matchTimeMs, 0); assert.equal(privateFill.evidence, undefined);
  assert.equal(r.audit.find(e => e.kind === 'placeIntent')!.at, 60);
  const fall = feed({ type: 'best_bid_ask', assetId: 'up', timestamp: 25, bestBid: .46, bestAsk: .49 }, 200);
  const crossed = run([...book(), cmd(10, post('x')), fall], { until: 400 });
  assert.equal(crossed.audit.find(e => e.kind === 'placeResult')!.status, 'postOnlyCrossed');
  assert.equal(crossed.cashUsd, 50); assert.equal(crossed.reservedUsd, 0);
  const rejected = run([...book(), cmd(10,post('small', .50, 4.5)), cmd(11,post('tick',.505))], {until:150});
  assert.deepEqual(rejected.audit.filter(e => e.kind === 'placeResult').map(e => e.status), ['venueRules','venueRules']);
});

test('external ahead needs prints, partial fills share one FIFO across own orders and mirrored reports', () => {
  const shrink = feed({ type:'price_change', assetId:'up', timestamp:50, changes:[{side:'BUY',price:.5,size:0}] });
  const tape = [...book(10),cmd(1,post('a')),cmd(2,post('b')),shrink,print(60,8),print(70,9),
    print(71,9,.5,'BUY',72,'T70','dn'),print(80,3),wake(500)];
  const r = run(tape);
  assert.deepEqual(fills(r),[['a',5],['b',2],['b',3]]);
  assert.equal(r.cashUsd,45);
  assert.deepEqual(r.markets[0].sellableShares,[10,0]);
});

test('equivalent BUY on Down and SELL on Up compete in the same FIFO; mirrored depth is an explicit assumption', () => {
  const up = feed({ type:'book', assetId:'up', timestamp:0, bids:[{price:.1,size:20}], asks:[{price:.6,size:2}] });
  const dn = feed({ type:'book', assetId:'dn', timestamp:0, bids:[{price:.4,size:2}], asks:[{price:.9,size:20}] });
  const tape = [up,dn,cmd(2,{kind:'split',id:'inventory',size:5,upBasis:.5}),receipt(3,'inventory',true,0,-5),
    cmd(5,post('sell',.6,5,'SELL')),cmd(6,post('buyDn',.4,5,'BUY',1)),print(50,11,.6,'BUY'),print(51,11,.4,'SELL',51,'T50','dn'),wake(400)];
  assert.deepEqual(fills(run(tape)),[['sell',5],['buyDn',2]]);
  assert.deepEqual(fills(run(tape,{mirroredDepth:true})),[['sell',5],['buyDn',4]]);
});

test('a partial fill survives in-flight cancel; delayed notice and mined inventory have distinct cash and share availability', () => {
  const tape = [...book(2),cmd(10,post('race')),cmd(20,{kind:'cancel',id:'race'}),print(330,4,.5,'SELL',430),print(331,10)];
  // Cancel waits for the place ID at 90, becomes effective at 330; the print tied with it wins.
  const ack = run(tape, { cashUsd:5, until:425 });
  assert.equal(ack.audit.find(e => e.kind==='cancelIntent')!.effectiveAt,330);
  assert.equal(ack.audit.find(e=> e.kind==='cancelResult')!.matched,undefined);
  assert.equal(ack.availableUsd,2.5);
  const beforeMined = run(tape,{ cashUsd:5,until:550 });
  assert.deepEqual(fills(beforeMined),[['race',2]]);
  assert.equal(beforeMined.availableUsd,4); assert.deepEqual(beforeMined.markets[0].sellableShares,[0,0]);
  const after = run(tape,{cashUsd:5,until:700});
  assert.deepEqual(after.markets[0].sellableShares,[2,0]); assert.equal(after.reservedUsd,0);
});

test('oversubscription across markets, chain failure, explicit fee, held pairs and rebate remain distinct', () => {
  const second={...spec,id:'two',tokens:['u2','d2'] as [string,string]};
  const x: MakerInput[] = [...book(),cmd(5,{kind:'split',id:'split',size:10,upBasis:.4}),
    {...cmd(6,post('shared',.6)),market:'two'},receipt(7,'split',true,0,-10),
    cmd(8,{kind:'merge',id:'failed',size:3}),receipt(10,'failed',false,.01),
    cmd(11,{kind:'merge',id:'pending',size:4}),outcome()];
  const interim = run(x,{cashUsd:10,markets:[spec,second]});
  assert.equal(interim.audit.find(e=>e.id==='shared' && e.kind==='localReject')!.reason,'cash');
  assert.equal(interim.cashUsd,-.01); assert.deepEqual(interim.pendingChain,['pending']);
  assert.equal(interim.markets[0].scoredNetExRebate,null);
  const resolved = run([...x,receipt(10002,'pending',true,.02,4),
    {kind:'rebate',at:10003,market,receipt:'reward',cashUsd:.05},{kind:'rebate',at:10004,market,receipt:'reward',cashUsd:.05}],{cashUsd:10,markets:[spec,second]});
  assert.equal(resolved.markets[0].fees,.03); assert.equal(resolved.markets[0].postedRebates,.05);
  assert.equal(resolved.markets[0].scoredNetExRebate,-.03);
  assert.equal(resolved.markets[0].payoutDue,6); assert.equal(resolved.cashUsd,4.02);
});

test('unseen lower prints, sequence gaps, absent books and unresolved outcomes do not produce a scored portfolio', () => {
  const r = run([...book(),cmd(10,post('better')),print(60,9,.44),outcome()]);
  assert.deepEqual(fills(r),[]); assert.deepEqual(r.markets[0].issues,['tradeThroughUnresolved']);
  assert.equal(r.scoredNetExRebate,null);
  const seq = feed({type:'book',assetId:'up',timestamp:1,sequence:2,bids:[],asks:[]});
  const gap = feed({type:'price_change',assetId:'up',timestamp:5,sequence:4,changes:[]});
  const refreshed = run([...book(),seq,gap,...book().map(e=>e.kind==='feed'?feed({...e.event,timestamp:9}):e),outcome()]);
  assert.ok(refreshed.markets[0].issues.includes('sequenceGap')); assert.equal(refreshed.scoredNetExRebate,null);
  assert.equal(run([book()[0],outcome()]).scoredNetExRebate,null);
  assert.equal(run([...book(),wake(10_001)]).scoredNetExRebate,null);
});

test('a payout arriving before resolution and mining is reconciled once; simulated receipts require opt-in', () => {
  const x = [...book(0),cmd(9700,post('won')),print(9900,5),
    {kind:'payout',market,at:10000,receipt:'redeem',shares:5,cashUsd:5,feeUsd:.02} as MakerInput,
    outcome(),wake(10400),{kind:'payout',market,at:10401,receipt:'redeem',shares:5,cashUsd:5,feeUsd:.02} as MakerInput];
  const p=run(x);
  assert.equal(p.cashUsd,52.48); assert.equal(p.markets[0].payoutDue,0);
  assert.equal(p.markets[0].scoredNetExRebate,2.48);
  assert.equal(p.audit.filter(e=>e.kind==='credit').length,1);
  const ops=[...book(),cmd(1,{kind:'split',id:'s',size:5,upBasis:.5}),receipt(2,'s',true,0,-5),cmd(3,{kind:'merge',id:'m',size:5}),wake(2203)];
  assert.deepEqual(run(ops).pendingChain,['m']); assert.deepEqual(run(ops,{modelMergeReceipts:true}).pendingChain,[]);
  const mismatched=run([...ops,receipt(2204,'m',true,0,3)]);
  assert.equal(mismatched.cashUsd,45); assert.deepEqual(mismatched.pendingChain,['m']);
  assert.ok(mismatched.audit.some(e=>e.kind==='unverifiedChainTransfer'));
});

function writeInput(j: MakerJournal, e: MakerInput, run: string, delta=0) {
  const {at,...value}=e; j.append({kind:'input',run,monoMs:at+delta,value});
}

test('a trusted monotonic anchor recovers a cancel race after a synthetic clock jump', () => {
  const dir=mkdtempSync(join(tmpdir(),'mmClock')); const path=join(dir,'clock.ndjson');
  try {
    const j=new MakerJournal(path); j.append({kind:'account',cashUsd:50,seed:0,profile:'fixture'}); j.append({kind:'market',spec});
    j.append({kind:'clock',run:'r',monoMs:0,utcMs:-2000,uncertaintyMs:null});
    for (const e of [...book(),cmd(1,post('atRisk')),cmd(600,{kind:'cancel',id:'atRisk'}),print(700,7),outcome()]) writeInput(j,e,'r');
    j.close();
    let t=readMakerJournal(path), bad=run(t.inputs); assert.equal(bad.scoredNetExRebate,null);
    assert.ok(bad.markets[0].issues.includes('uncalibratedClock'));
    const j2=new MakerJournal(path); j2.append({kind:'clock',run:'r',monoMs:10_100,utcMs:10_100,uncertaintyMs:1}); j2.close();
    t=readMakerJournal(path); const fixed=run(t.inputs);
    assert.deepEqual(fills(fixed),[['atRisk',5]]); assert.equal(fixed.scoredNetExRebate,2.5);
    const j3=new MakerJournal(path); j3.append({kind:'clock',run:'r',monoMs:11_100,utcMs:13_100,uncertaintyMs:1}); j3.close();
    t=readMakerJournal(path); assert.equal(t.clockRuns[0].issue,'inconsistentClockAnchors'); assert.equal(run(t.inputs).scoredNetExRebate,null);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('restart recovers a torn journal and accounts for three synthetic fills and a late outcome', () => {
  const dir=mkdtempSync(join(tmpdir(),'mmRestart')); const path=join(dir,'orders.ndjson');
  try {
    const a=new MakerJournal(path); a.append({kind:'account',cashUsd:50,seed:0,profile:'fixture'}); a.append({kind:'market',spec});
    a.append({kind:'clock',run:'old',monoMs:0,utcMs:0,uncertaintyMs:1});
    const trades=[...book(5,.1),cmd(10,post('buy1',.50)),print(100,5,.50),cmd(500,post('sell',.30,5,'SELL')),
      print(600,5,.30,'BUY'),cmd(1000,post('buy2',.70)),print(1100,5,.70),wake(2100)];
    for (const e of trades) writeInput(a,e,'old'); a.close();
    appendFileSync(path,'{"kind":"torn"');
    assert.equal(run(readMakerJournal(path).inputs).scoredNetExRebate,null);
    const b=new MakerJournal(path); b.append({kind:'clock',run:'new',monoMs:0,utcMs:9000,uncertaintyMs:1});
    for(const e of [outcome(),outcome(10002),{kind:'payout',market,at:10003,receipt:'redeem',shares:5,cashUsd:5,feeUsd:0} as MakerInput])
      writeInput(b,e,'new',-9000);
    b.close();
    const tape=readMakerJournal(path), r=run(tape.inputs);
    assert.equal(tape.clockRuns.length,2); assert.deepEqual(fills(r),[['buy1',5],['sell',5],['buy2',5]]);
    assert.equal(r.markets[0].sellPnl,-1); assert.equal(r.markets[0].settlementDirectionalPnl,1.5);
    assert.equal(r.scoredNetExRebate,.5); assert.equal(r.cashUsd,50.5);
    assert.deepEqual(run(readMakerJournal(path).inputs),r);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('dated request evidence overrides sampled delays and rejections; an unanswered placement keeps its reservation', () => {
  const placed: MakerInput = {kind:'command',market,at:10,action:post('fast'),timing:{effectiveAt:15,ackAt:95,rejected:false}};
  const cancelled: MakerInput = {kind:'command',market,at:20,action:{kind:'cancel',id:'fast'},timing:{effectiveAt:30,ackAt:320,rejected:false}};
  const no: MakerInput = {kind:'command',market,at:500,action:post('rejected'),timing:{ackAt:650,rejected:true}};
  const missing: MakerInput = {kind:'command',market,at:700,action:post('unknown'),timing:{ackAt:null}};
  const r=run([...book(0),placed,cancelled,print(25,2),print(31,5),no,print(680,5),missing,outcome(),wake(11000)]);
  assert.deepEqual(fills(r),[['fast',2]]);
  assert.equal(r.audit.find(e=>e.kind==='cancelIntent')!.sentAt,20);
  assert.equal(r.audit.find(e=>e.kind==='placeResult' && e.id==='rejected')!.status,'recordedRejection');
  assert.equal(r.reservedUsd,2.5); assert.equal(r.scoredNetExRebate,null);
  assert.ok(r.markets[0].issues.includes('unconfirmedPlacement'));
});

test('crossing the resting limit with no allocatable print excludes the market, including losing fills that could otherwise disappear', () => {
  const crossed=feed({type:'best_bid_ask',assetId:'up',timestamp:100,bestBid:.45,bestAsk:.48});
  const tape=[...book(0),cmd(10,post('bid')),crossed];
  const unknown=run([...tape,outcome()]);
  assert.ok(unknown.markets[0].issues.includes('restingQuoteCrossedWithoutPrint')); assert.equal(unknown.scoredNetExRebate,null);
  const paid=run([...tape,print(100,5),outcome()]);
  assert.deepEqual(fills(paid),[['bid',5]]); assert.equal(paid.scoredNetExRebate,2.5);
  const anonymous=feed({type:'last_trade_price',assetId:'up',timestamp:100,side:'SELL',price:.5,size:5});
  const noId=run([...book(0),cmd(10,post('bid')),anonymous,outcome()]);
  assert.ok(noId.markets[0].issues.includes('ambiguousPrintIdentity')); assert.equal(noId.scoredNetExRebate,null);
});

test('a rule change at the venue reaches the policy only when its message arrives', () => {
  const observed: number[]=[];
  const tape=[...book(),{kind:'rules',market,exchangeAt:50,at:150,tickSize:.001,minSize:5} as MakerInput,wake(80),wake(151)];
  run(tape,{strategy(e,_wallet,m) {
    if (e.kind==='signal' || e.kind==='rules') observed.push(m.tickSize);
    assert.deepEqual(m.tokens,['up','dn']);
  }});
  assert.deepEqual(observed,[.01,.001,.001]);
});
