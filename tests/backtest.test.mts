import assert from 'node:assert/strict';
import test from 'node:test';
import { runBacktest, orders as o, parseTape } from '../src/index.mts';
import type { MakerInput, Scenario } from '../src/index.mts';
import { market, book, cmd, feed, outcome, print, signal } from './fixtures.mts';

const tape = (inputs: MakerInput[], cashUsd=10) => ({ version:1, cashUsd, markets:[market], inputs });
const exact = { scenarios:[{ name:'Immediate' }] };
test('more fills can mean more losses. Rank full portfolio paths and flag inactivity', () => {
  const r = runBacktest(tape([...book(),cmd(1,o.maker('quote',0,'BUY',.4,3)),print(50,.4,3),outcome(1)]));
  assert.deepEqual(r.range?.worst,{name:'Fast',netUsd:-1.2});
  assert.equal(r.range?.best.netUsd,0);
  assert.equal(r.paths[1].status,'inactive');
  assert.equal(r.paths[0].risk.settled?.maxDrawdownUsd,1.2);
  assert.equal(r.paths[0].risk.settled?.maxDrawdownPct,12);
  assert.equal(r.paths[0].risk.peakDirectionalShares,3);
  assert.equal(r.paths[1].latencyMs.firstFill.p99,null);
  assert.equal(r.paths[0].latencyMs.firstFill.p99,49);
  assert.equal(r.paths[0].latencyMs.firstFill.tail[0].id,'quote');
});
test('missing outcomes, gaps, unknown orders, contradictory feeds and a cutoff suppress headline scores', () => {
  const inputs = [...book(),cmd(1,o.taker('order',0,'BUY',.5,2))];
  const r = runBacktest(tape(inputs));
  assert.equal(r.range,null);
  assert.deepEqual(r.paths[0].risk.endingPnlBoundsUsd,[-1.01,.99]);
  assert.equal(r.paths[0].risk.settled,null);
  for (const row of [
    {kind:'gap',market:market.id,at:25,reason:'droppedPacket'} as MakerInput,
    {...cmd(3,o.taker('unknown',0,'BUY',.5,2)),timing:{ackAt:null}} as MakerInput,
    outcome(1,1002),
    feed({type:'book',assetId:'b',timestamp:10,bids:[],asks:[]},2),
  ]) {
    const failed = runBacktest(tape([...inputs,row,outcome()]));
    assert.equal(failed.range,null);
    assert.equal(failed.paths[0].netUsd,null);
  }
  const pending = runBacktest(tape([...inputs,outcome()]),{scenarios:[{name:'pending',latency:{noticeMs:2000}}],until:1050});
  assert.equal(pending.paths[0].netUsd,null);
  assert.ok(pending.paths[0].markets[0].issues.includes('pendingFill'));
  assert.equal(pending.paths[0].latencyMs.matchToNotice.n,0);
});
test('explicit tick changes take effect on the exchange before local receipt, including a switch back', () => {
  const orders = [cmd(1,o.maker('tooEarly',0,'BUY',.411,1)),cmd(10,o.maker('live',0,'BUY',.411,1)),
    cmd(30,o.maker('again',0,'BUY',.411,1))];
  const change = (at:number,exchangeAt:number,tickSize:number):MakerInput =>
    ({kind:'rules',at,exchangeAt,market:market.id,tickSize,minSize:1});
  const r = runBacktest(tape([...book(),...orders,change(50,5,.001),change(25,25,.01),outcome()]),exact);
  assert.deepEqual(r.paths[0].audit.filter(x=>x.kind==='arrival').map(x=>x.status),['venueRules','resting','venueRules']);
  const observed: number[] = [];
  runBacktest(tape([...book(),signal(7),change(50,5,.001),change(25,25,.01),signal(70),outcome()]),
    {...exact,strategyFactory:()=> (event,_wallet,spec) => {if(event.kind==='signal') observed.push(spec.tickSize);} });
  assert.deepEqual(observed,[.01,.01]);
});
test('optional inference changes on strict extreme prices only, and yields to explicit events', () => {
  const events = [...book(),print(1,.96),print(2,.961),print(3,.04),print(4,.039),
    {kind:'rules',at:5,market:market.id,tickSize:.005,minSize:1} as MakerInput,print(6,.5),outcome()];
  const r = runBacktest(tape(events),{...exact,tickPolicy:'infer-extremes'});
  assert.equal(r.metadata.inferredTickChanges,3);
  assert.deepEqual(r.paths[0].audit.filter(e=>e.kind==='ruleChange').map(e=>[e.at,e.tickSize]),
    [[2,.001],[3,.01],[4,.001],[5,.005]]);
  assert.equal(runBacktest(tape(events),exact).metadata.inferredTickChanges,0);
});
test('the book returned to a strategy is isolated, and a new callback is used for each scenario', () => {
  let instances = 0;
  const data = tape([...book(),signal(2),outcome()]);
  const result = runBacktest(data,{strategyFactory:()=>{
    instances++;
    return (e,_wallet,_market,view) => {
      if (e.kind !== 'signal') return;
      const b = view()!;
      b.asks.length = 0;
      assert.equal(view()?.asks.length,2);
      return [{afterMs:3,action:o.taker('order',0,'BUY',.5,2)}];
    };
  }});
  assert.equal(instances,3);
  assert.equal(result.paths[0].latencyMs.decisionToSend.p99,3);
  assert.equal(result.paths[0].execution.takerShares,2);
  const same = () => [];
  assert.throws(()=>runBacktest(data,{strategyFactory:()=>same}),/fresh callback/);
});
test('a delayed credit cannot fund a second market, and winning inventory is never counted twice', () => {
  const second = {...market,id:'second',openMs:1500,endMs:3000};
  const inputs2 = [...book(1500),cmd(1501,o.taker('secondBuy',0,'BUY',.5,2)),outcome(1,3001)].map(e=>({...e,market:second.id}));
  const data = {...tape([...book(),cmd(1,o.taker('firstBuy',0,'BUY',.5,2)),outcome(),...inputs2],1.01),markets:[market,second]};
  const result = runBacktest(data,{scenarios:[{name:'early'},{name:'late',redemptionMs:2000}]});
  const [early,late] = result.paths;
  assert.deepEqual([early.netUsd,late.netUsd],[-.02,.99]);
  assert.equal(late.execution.reasons.cash,1);
  assert.equal(early.risk.settled?.maxDrawdownUsd,1.01);
  assert.equal(early.risk.settled?.maxDrawdownPct,50.5);
  assert.equal(early.risk.worstOpenPnlUsd,-1.01);
  assert.equal(early.risk.settled?.worstFivePercentMeanUsd,-1.01);
  assert.equal(late.wallet.cashUsd,2);
});
test('rebates stay separate, chain receipts are required when selected, and a payout fee is charged once', () => {
  const data = tape([...book(),cmd(1,o.split('inventory',2)),outcome(),
    {kind:'payout',market:market.id,at:1002,receipt:'redeem',shares:2,cashUsd:2,feeUsd:.04},
    {kind:'rebate',market:market.id,at:1002,receipt:'cashback',cashUsd:.03}]);
  const r = runBacktest(data,exact).paths[0];
  assert.deepEqual([r.netUsd,r.netWithRebatesUsd,r.wallet.cashUsd],[-.04,-.01,9.99]);
  assert.equal(runBacktest(data,{...exact,operations:'recorded'}).paths[0].status,'incomplete');
  assert.throws(()=>runBacktest(data,{redemption:'model'}),/modeled or recorded/);
});
test('nearest rank latency distributions have a denominator and attributable tail events', () => {
  const inputs = [...book()];
  for(let i=1;i<=100;i++) inputs.push(feed({type:'best_bid_ask',assetId:'b',bestBid:.5,bestAsk:.65,timestamp:1},i+1));
  const { feed:lag } = runBacktest(tape([...inputs,outcome()]),exact).paths[0].latencyMs;
  assert.equal(lag.n,102);
  assert.equal(lag.p99,99);
  assert.equal(lag.p50,49);
  assert.deepEqual(lag.tail.map(e=>e.value),[100,99]);
});
test('invalid precision, malformed actions, duplicate IDs and unrecognized settings fail loudly', () => {
  const data = tape([...book(),outcome()]);
  assert.throws(()=>runBacktest(data,{scenarios:[{name:'bad',latancy:10} as Scenario]}),/latancy/);
  assert.throws(()=>runBacktest(data,{scenarios:[{name:'bad',takerDepthFraction:1.2}]}),/fraction/);
  assert.throws(()=>runBacktest(data,{scenarios:[{name:'same'},{name:'same'}]}),/unique/);
  assert.throws(()=>parseTape({...data,markets:[{...market,tickSize:.00001}]}),/rules/);
  assert.throws(()=>parseTape(tape([feed({type:'book',assetId:'a',timestamp:1,bids:[],asks:[{price:.11111,size:5}]})])),/book levels/);
  const buy = cmd(3,o.buyUsd('x',0,.5,1));
  assert.throws(()=>runBacktest(tape([...book(),buy,buy])),/Duplicate/);
  assert.throws(()=>parseTape(tape([{...buy,action:{...o.buyUsd('bad',0,.5,1),side:'SELL'}} as MakerInput])),/take command/);
});
test('recorded timing overrides modeled delays. Seeded samples and the report reproduce exactly', () => {
  const delayed = {...cmd(1,o.maker('order',0,'BUY',.4,2)),timing:{effectiveAt:3,ackAt:501}} as MakerInput;
  const data = tape([...book(),delayed,print(4,.4,2),outcome()]);
  const options = {scenarios:[{name:'sampled',seed:41,samples:{requests:[{placeMs:400,cancelMs:400}],
    fills:[{noticeMs:500,minedAfterNoticeMs:200}],merges:[2000]}}]};
  const report = runBacktest(data,options);
  assert.deepEqual(runBacktest(data,options),report);
  const path = report.paths[0];
  assert.equal(path.latencyMs.orderEffect.max,2);
  assert.equal(path.latencyMs.orderAck.max,500);
  assert.equal(path.netUsd,1.2);
});

test('an unknown acknowledgement is neither an empty fill nor a zero latency observation',()=>{
  const unanswered = {...cmd(2,o.maker('unknown',0,'BUY',.4,2)),timing:{ackAt:null}} as MakerInput;
  const r = runBacktest(tape([...book(),unanswered,outcome()]),exact).paths[0];
  assert.equal(r.execution.pendingOrders,1);
  assert.equal(r.execution.unfilled,0);
  assert.equal(r.execution.anyFillRate,null);
  assert.equal(r.latencyMs.orderAck.n,0);
  assert.equal(r.latencyMs.orderAck.p99,null);
  assert.deepEqual(r.wallet.pendingOrders,['unknown']);
  assert.equal(r.wallet.reservedUsd,.8);
  assert.equal(r.netUsd,null);
});

test('one subscribed book can price both tokens only with an explicit depth source',()=>{
  const only=[book()[0],cmd(1,o.taker('buyOther',1,'BUY',.65,6)),outcome(1)];
  const missing=runBacktest(tape(only),exact).paths[0];
  assert.equal(missing.netUsd,null);
  assert.ok(missing.markets[0].issues.includes('missingBook'));
  const single=runBacktest({...tape(only),markets:[{...market,depthLeg:0}]},exact).paths[0];
  assert.equal(single.execution.takerShares,5);
  assert.equal(single.netUsd,1.72725);
  assert.equal(single.latencyMs.bookAge.max,1);
  const other=runBacktest({...tape([book()[1],signal(5),outcome()]),markets:[{...market,depthLeg:1}]},
    {...exact,strategyFactory:()=> (e,_w,m,snapshot)=>{
      if(e.kind==='signal'){
        assert.equal(m.depthLeg,1);
        assert.equal(snapshot()?.bestAsk,.5);
        return [{afterMs:0,action:o.taker('buy',0,'BUY',.5,2)}];
      }
    }}).paths[0];
  assert.equal(other.netUsd,.99);
  assert.throws(()=>parseTape({...tape(book()),markets:[{...market,depthLeg:1}]}),/depth source/);
  assert.throws(()=>parseTape({...tape([]),markets:[{...market,depthLeg:9}]}),/market metadata/);
});
test('a single depth stream admits prints from the other token without manufacturing a second queue',()=>{
  const trade=feed({type:'last_trade_price',timestamp:5,assetId:'b',side:'BUY',price:.65,size:7,executionId:'one'});
  const source={...tape([book()[0],cmd(3,o.maker('q',0,'BUY',.35,4)),trade,outcome()]),markets:[{...market,depthLeg:0}]};
  const r=runBacktest(source,{scenarios:[{name:'overlap'},{name:'sum',makerDepth:'sum'}]});
  assert.deepEqual(r.paths.map(p=>p.execution.makerShares),[2,2]);
  assert.equal(r.range?.widthUsd,0);
});

test('a cutoff reports conditional exposure at matching even while the local wallet awaits a notice',()=>{
  const r=runBacktest(tape([...book(),cmd(2,o.taker('buy',0,'BUY',.5,2)),outcome()]),
    {until:10,scenarios:[{name:'slow',latency:{noticeMs:15}}]}).paths[0];
  assert.equal(r.netUsd,null);
  assert.equal(r.markets[0].reconciled,false);
  assert.deepEqual(r.markets[0].netIfWinner,[.99,-1.01]);
  assert.deepEqual(r.markets[0].noticedNetIfWinner,[0,0]);
  assert.deepEqual(r.risk.endingPnlBoundsUsd,[-1.01,.99]);
});
test('settled drawdown tails identify the responsible finalizations and exact recovery time',()=>{
  const a=market,b={...market,id:'two'},c={...market,id:'three'};
  const markets=[a,b,c];
  const inputs=markets.flatMap((m,i)=>[...book(),cmd(1,o.taker('buy'+i,0,'BUY',.5,1)),outcome(i===0?1:0,1000+10*i)]
    .map(r=>({...r,market:m.id})));
  const p=runBacktest({version:1,cashUsd:10,markets,inputs},exact).paths[0];
  const s=p.risk.settled!;
  assert.equal(s.drawdownUsd.n,3);
  assert.equal(s.drawdownUsd.p99,.505);
  assert.deepEqual(s.drawdownUsd.tail.map(t=>[t.market,t.value]),[[a.id,.505]]);
  assert.equal(s.recoveredAt,1020);
  assert.equal(s.recoveryMs,20);
  assert.equal(p.risk.floor.drawdownUsd.p99,1.515);
});

test('silent intervals while a quote is at risk withhold a result on a print, a cancel or a silent close',()=>{
  const entry=cmd(1,o.maker('quote',0,'BUY',.4,1));
  const profile={scenarios:[{name:'guarded',maxRestingGapMs:25},{name:'off'}]};
  for (const last of [[],[print(100,.4,1)],[cmd(80,o.cancel('quote'))]]) {
    const r=runBacktest(tape([...book(),entry,...last,outcome()]),profile);
    assert.equal(r.range,null);
    assert.deepEqual(r.paths[0].markets[0].issues,['restingFeedGap']);
    assert.equal(r.paths[0].audit.find(a=>a.kind==='restingFeedGap')?.id,'quote');
    assert.equal(r.paths[1].affectedMarkets,0);
  }
  const fresh=runBacktest(tape([...book(),entry,...book(26),print(51,.4,1),outcome()]),profile);
  assert.equal(fresh.range?.best.netUsd,.6);
  const late=runBacktest(tape([...book(),cmd(500,o.maker('late',0,'BUY',.4,1)),print(520,.4,1),outcome()]),profile);
  assert.equal(late.range?.best.netUsd,.6);
});
