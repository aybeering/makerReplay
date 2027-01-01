import test from 'node:test';
import assert from 'node:assert/strict';
import { orders as o } from '../src/contracts.mts';
import { fixedLatency } from '../src/latency.mts';
import { tradingFee } from '../src/taker.mts';
import { market, book, print, outcome, signal, cmd, feed, run, matches, statuses } from './fixtures.mts';

test('FAK sweeps mirrored books once, pays each level, releases unused cash and credits only the winner', () => {
  const r = run([...book(), cmd(1,o.taker('buy',0,'BUY',.6,8)), outcome()]);
  assert.deepEqual(statuses(r), ['partial']);
  assert.deepEqual(matches(r), [['buy',.5,2,.01],['buy',.6,4,.0192]]);
  assert.deepEqual(r.markets[0].netIfWinner, [2.5708,-3.4292]);
  assert.equal(r.scoredNetExRebate,2.5708);
  assert.equal(r.cashUsd,12.5708);
  assert.equal(r.reservedUsd,0);
  assert.equal(r.markets[0].payoutDue,0);
});
test('FOK does not debit on failure. Repeated identical snapshots do not replenish used size', () => {
  const r = run([...book(),cmd(1,o.taker('tooLarge',0,'BUY',.5,3,'FOK')),
    cmd(2,o.taker('fits',0,'BUY',.5,2,'FOK')), ...book(3),cmd(4,o.taker('empty',0,'BUY',.5,2)),
    feed({type:'price_change',timestamp:5,assetId:'a',changes:[{side:'SELL',price:.5,size:3}]}),
    cmd(6,o.taker('new',0,'BUY',.5,2)),outcome(1)]);
  assert.deepEqual(statuses(r), ['fokUnfilled','filled','noLiquidity','partial']);
  assert.deepEqual(matches(r), [['fits',.5,2,.01],['new',.5,1,.005]]);
  assert.equal(r.cashUsd,8.485);
});
test('the same USD buy can walk multiple prices. Budget excludes fees, and may never be overspent', () => {
  const r = run([...book(),cmd(1,o.buyUsd('usd',0,.6,2.2,'FOK')),outcome()]);
  assert.deepEqual(matches(r), [['usd',.5,2,.01],['usd',.6,2,.0096]]);
  assert.equal(r.cashUsd,11.7804);
  const q = run([...book(),cmd(1,o.buyUsd('short',0,.6,2.2)) ,outcome()], {cashUsd:2.20});
  assert.equal(q.audit.find(x=>x.kind==='localReject')?.reason,'cash');
  assert.equal(q.reservedUsd,0);
});
test('SELL follows the requested token, locks pending shares and delays net sale proceeds', () => {
  const r = run([...book(),cmd(1,o.split('inventory',4)),cmd(11,o.taker('sell',1,'SELL',.4,3)),
    cmd(12,o.merge('locked',2)),cmd(30,o.merge('exit',1)),outcome(1)], {
    operations:{splitMs:9,splitFeeUsd:.01,mergeFeeUsd:.02},latency:fixedLatency({noticeMs:5,minedAfterNoticeMs:40,mergeMs:7}) });
  assert.equal(r.audit.find(x=>x.kind==='localReject')?.reason,'shares');
  assert.deepEqual(matches(r), [['sell',.5,2,.01],['sell',.4,1,.0048]]);
  assert.equal(r.cashUsd,8.3552);
  assert.equal(r.scoredNetExRebate,-1.6448);
  assert.equal(r.pendingSaleUsd,0);
});
test('venue arrival uses the intervening price change, with local callbacks restricted to received data', () => {
  const seen: unknown[] = [];
  const r = run([...book(),signal(1),signal(9),feed({type:'price_change',timestamp:5,assetId:'a',
    changes:[{side:'SELL',price:.45,size:1}]},20),outcome()], {
    latency:fixedLatency({placeMs:10}), strategy(e,_wallet,_market,view) {
      if (e.kind === 'signal') seen.push(view()?.bestAsk);
      if (e.kind === 'signal' && e.at===1) return [{afterMs:0,action:o.taker('buy',0,'BUY',.45,1)}];
    } });
  assert.deepEqual(seen,[.5,.5]);
  assert.deepEqual(matches(r),[['buy',.45,1,.00495]]);
});
test('crossing a resting order, stale snapshots, insufficient market metadata and dislocated best prices', () => {
  const r = run([...book(),cmd(1,o.maker('bid',0,'BUY',.4,1)),cmd(2,o.taker('hedge',1,'BUY',.65,1)),outcome()]);
  assert.deepEqual(statuses(r),['accepted','selfCross']);
  const stale = run([...book(),cmd(9,o.buyUsd('late',0,.5,1)),outcome()],{maxBookAgeMs:5});
  assert.deepEqual(stale.markets[0].issues,['staleBook']);
  assert.equal(stale.scoredNetExRebate,null);
  const partial = run([...book(),feed({type:'best_bid_ask',timestamp:5,assetId:'a',bestAsk:.38,bestBid:.35}),
    cmd(9,o.buyUsd('late',0,.5,1)),outcome()]);
  assert.deepEqual(partial.markets[0].issues,['inconsistentDepth']);
  assert.throws(()=>run([...book(),cmd(1,o.buyUsd('buy',0,.5,1))],{markets:[{...market,takerFeeRate:undefined}]}),/takerFeeRate/);
});
test('GTD expires 60s before the signed timestamp, before a simultaneous trade', () => {
  const r = run([...book(),cmd(1,o.maker('short',0,'BUY',.4,1,180000)),cmd(2,o.maker('valid',0,'BUY',.4,1,181000)),
    print(121000,.4,5),outcome(0,200001)],{markets:[{...market,endMs:200000}]});
  assert.deepEqual(statuses(r),['invalidExpiration','accepted']);
  assert.deepEqual(matches(r),[]);
  assert.equal(r.availableUsd,10);
});
test('a delayed receipt cannot finance an earlier sale. Settlement catches a late mined purchase once', () => {
  const r = run([...book(),cmd(1,o.taker('open',0,'BUY',.5,1)),cmd(50,o.taker('close',0,'SELL',.35,1)),outcome()],
    {latency:fixedLatency({noticeMs:20,minedAfterNoticeMs:1200})});
  assert.equal(r.audit.find(e=>e.kind==='localReject')?.reason,'shares');
  assert.equal(r.audit.find(e=>e.kind==='credit')?.at,1221);
  assert.equal(r.cashUsd,10.495);
});
test('fees have an exact five-decimal half-up boundary', () => {
  assert.equal(tradingFee(999,.5,.02),0);
  assert.equal(tradingFee(1000,.5,.02),10);
  assert.equal(tradingFee(100_000_000,.5,.05),1_250_000);
});

test('one GTC can cross, rest at the original limit, and finish on a print with no maker fee',()=>{
  const r=run([...book(),cmd(1,o.limit('mixed',0,'BUY',.55,5)),...book(2),print(10,.55,3),outcome()]);
  assert.deepEqual(matches(r),[['mixed',.5,2,.01],['mixed',.55,3,0]]);
  assert.deepEqual(r.audit.filter(e=>e.kind==='match').map(e=>e.liquidity),['taker','maker']);
  assert.equal(r.scoredNetExRebate,2.34);
  assert.equal(r.cashUsd,12.34);
  assert.equal(r.reservedUsd,0);
});
test('a partially marketable limit returns price improvement and preserves cash only for its remainder',()=>{
  const inputs=[...book(),cmd(1,o.limit('mixed',0,'BUY',.55,5)),cmd(80,o.cancel('mixed')),outcome(1)];
  const before=run(inputs,{until:50});
  assert.equal(before.availableUsd,7.34);
  assert.equal(before.reservedUsd,1.65);
  const final=run(inputs);
  assert.equal(final.cashUsd,8.99);
  assert.equal(final.reservedUsd,0);
  assert.deepEqual(matches(final),[['mixed',.5,2,.01]]);
});
test('marketable limits settle after delayed acknowledgements, including both sides and a historical fee curve',()=>{
  const r=run([...book(),cmd(1,o.limit('buy',0,'BUY',.6,4)),cmd(100,o.limit('exit',0,'SELL',.3,4)),outcome()],{
    markets:[{...market,takerFeeExponent:2}],latency:fixedLatency({placeAckMs:60,noticeMs:10,minedAfterNoticeMs:10}),
  });
  assert.deepEqual(matches(r),[['buy',.5,2,.0025],['buy',.6,2,.0023],['exit',.35,4,.00414]]);
  assert.equal(r.scoredNetExRebate,-.80894);
  assert.equal(r.availableUsd,9.19106);
});

test('a remainder below 0.01 shares is cancelled on venue time and released only after the fill notice',()=>{
  const inputs=[...book(),cmd(1,o.maker('first',0,'BUY',.4,1)),cmd(2,o.maker('next',0,'BUY',.4,1)),
    print(5,.4,.995,35),print(6,.4,.5,36),outcome()];
  const before=run(inputs,{until:40,latency:fixedLatency({noticeMs:50})});
  assert.equal(before.reservedUsd,.8);
  const r=run(inputs,{latency:fixedLatency({noticeMs:50})});
  assert.deepEqual(matches(r),[['first',.4,.995,0],['next',.4,.5,0]]);
  assert.deepEqual(r.audit.filter(x=>x.kind==='remainderCancelled').map(x=>[x.id,x.at,x.size]),[['first',5,.005]]);
  assert.equal(r.audit.find(x=>x.kind==='orderClosed' && x.id==='first')?.at,55);
  assert.equal(r.scoredNetExRebate,.897);
  assert.equal(r.reservedUsd,0);
});
test('a remainder of exactly 0.01 shares stays in the queue even below the submission minimum',()=>{
  const r=run([...book(),cmd(1,o.maker('q',0,'BUY',.4,1)),print(5,.4,.99),print(6,.4,.5),outcome()]);
  assert.deepEqual(matches(r),[['q',.4,.99,0],['q',.4,.01,0]]);
  assert.equal(r.audit.filter(x=>x.kind==='remainderCancelled').length,0);
});
test('a marketable limit cannot queue a dust remainder across the maker and taker boundary',()=>{
  const r=run([...book(),cmd(1,o.limit('mixed',0,'BUY',.55,2)),print(5,.55,1),outcome()],{takerDepthFraction:.9975});
  assert.deepEqual(matches(r),[['mixed',.5,1.995,.00998]]);
  assert.deepEqual(statuses(r),['partial']);
  assert.equal(r.audit.find(x=>x.kind==='remainderCancelled')?.size,.005);
  assert.equal(r.reservedUsd,0);
});
test('the guarded USD amount must encode at least the minimum number of shares',()=>{
  const r=run([...book(),cmd(1,o.buyUsd('small',0,.55,.54)),cmd(2,o.buyUsd('exact',0,.55,.55)),outcome()]);
  assert.deepEqual(statuses(r),['venueRules','filled']);
  assert.deepEqual(matches(r),[['exact',.5,1.1,.0055]]);
  const coarse=run([...book(),cmd(1,o.buyUsd('rounding',0,.7,.02)),outcome()],{markets:[{...market,tickSize:.1,minSize:.01}]});
  assert.deepEqual(statuses(coarse),['venueRules']);
});

test('a maker joining after our sweep cannot queue behind the same shares twice',()=>{
  const trade=feed({type:'last_trade_price',side:'BUY',assetId:'a',price:.5,size:1,timestamp:5,executionId:'p'});
  for(const repeat of [[],book(2)]) {
    const r=run([...book(),cmd(1,o.taker('take',0,'BUY',.5,2)),...repeat,
      cmd(3,o.maker('post',0,'SELL',.5,1)),trade,outcome()],{mirroredDepth:true});
    assert.equal(r.audit.find(e=>e.kind==='arrival'&&e.id==='post')?.ahead,0);
    assert.deepEqual(matches(r),[['take',.5,2,.01],['post',.5,1,0]]);
  }
  const partial=run([...book(),cmd(1,o.taker('take',0,'BUY',.5,1)),
    cmd(3,o.maker('post',1,'BUY',.5,1)),trade,outcome()],{mirroredDepth:true});
  assert.equal(partial.audit.find(e=>e.kind==='arrival'&&e.id==='post')?.ahead,1);
  assert.deepEqual(matches(partial),[['take',.5,1,.005]]);
});
test('post-only sees a price cleared by a public execution until the next absolute update',()=>{
  const trade=feed({type:'last_trade_price',side:'BUY',assetId:'a',price:.5,size:2,timestamp:5,executionId:'p'});
  const r=run([...book(),trade,cmd(6,o.maker('first',0,'BUY',.5,1)),cmd(7,o.cancel('first')),
    ...book(8),cmd(9,o.maker('second',0,'BUY',.5,1)),outcome()],{mirroredDepth:true});
  assert.deepEqual(statuses(r),['accepted','postOnlyCrossed']);
});
