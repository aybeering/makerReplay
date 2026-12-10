import assert from 'node:assert/strict';
import test from 'node:test';
import { MakerActivity, alignDispatches, fitCongestion, fixedLatency, replayMaker, sampledLatency } from '../src/index.mts';
import type { DispatchMeasurement, LatencySamples, MakerInput, MakerMarket, MarketEvent } from '../src/index.mts';

const market: MakerMarket = {id:'demo',slug:'example-round',tokens:['yes','no'],openMs:0,endMs:200,minSize:1,tickSize:.01};
const options = {blockMs:10,referenceBlocks:2,quantile:1}; // Small synthetic clock for the tests.
const book = (assetId: string): MarketEvent => ({type:'book',assetId,timestamp:0,bids:[{price:.3,size:3}],asks:[{price:.7,size:3}]});
const feed = (at:number,event:MarketEvent): MakerInput => ({kind:'feed',market:market.id,at,event});
const opening = market.tokens.map(t=>feed(0,book(t)));
const trade = (timestamp:number,other=false): MarketEvent => ({type:'last_trade_price',timestamp,assetId:other?'no':'yes',
  price:other?.6:.4,side:other?'BUY':'SELL',size:2,transactionHash:'shared'});
const samples: LatencySamples = {requests:[{placeMs:3,cancelMs:4},{placeMs:20,cancelMs:25}],fills:[{noticeMs:1,minedAfterNoticeMs:2},{noticeMs:3,minedAfterNoticeMs:4}],
  merges:[8,9],activity:{options,profile:{version:'test',series:'example',place:{quiet:[7],pulse:[5,12]},cancel:{quiet:[3],pulse:[2,6]}}}};

test('fixed latency starts at zero and accepts explicit delays without any data files',()=>{
  assert.deepEqual(fixedLatency().order(0).place,{effectiveMs:0,ackMs:0});
  assert.equal(fixedLatency({cancelMs:5}).order(10).cancel.ackMs,5);
  assert.throws(()=>fixedLatency({noticeMs:-1})); assert.throws(()=>sampledLatency({...samples,merges:[]}));
});
test('unconditional samples retain request and fill pairing, wraparound and the supplied tail',()=>{
  const model=sampledLatency({...samples,activity:undefined}), shifted=sampledLatency({...samples,activity:undefined},1);
  assert.equal(model.order(1).place.ackMs,20); assert.equal(model.order(1).cancel.ackMs,25);
  assert.deepEqual(model.order(1),shifted.order(0)); assert.deepEqual(model.order(0),model.order(2));
  assert.deepEqual(shifted.fill(0),samples.fills[1]); assert.equal(shifted.merge(0),9);
});
test('activity sees strict receive-time history, counts a mirror once and resets after loss of coverage',()=>{
  const a=new MakerActivity(market.tokens,options);
  a.feed(0,book('yes')); a.feed(0,book('no')); assert.equal(a.before(29),undefined);
  const calm=a.before(40)!; assert.equal(calm.regime,'quiet');
  a.feed(40,trade(35)); a.feed(40,trade(35,true));
  assert.deepEqual(a.before(40),calm); assert.deepEqual([a.before(41)?.regime,a.before(41)?.trades,a.before(41)?.tradeShares],['pulse',1,2]);
  assert.equal(a.before(50)?.trades,1); assert.equal(a.before(51)?.trades,0);
  a.gap(); a.feed(60,book('yes')); assert.equal(a.before(100),undefined); a.feed(100,book('no')); assert.ok(a.before(130));
  assert.throws(()=>new MakerActivity(market.tokens,{...options,referenceBlocks:0}));
});
test('fit on completed replies before a holdout boundary, exclude unobserved rows and uncertain clocks',()=>{
  const history={markets:[market],inputs:[...opening,feed(40,trade(39)),feed(70,book('yes'))],clockRuns:[{issue:null}]};
  const p:DispatchMeasurement={id:'a',market:'demo',at:40,rttMs:3,method:'place'};
  const rows=[{...p,at:25},p,{...p,id:'b',at:41,rttMs:25},{...p,id:'c',at:42,rttMs:null},{...p,id:'d',at:80},{...p,id:'e',market:'other'}];
  const aligned=alignDispatches(history,rows,options);
  assert.deepEqual(aligned.map(a=>[a.id,a.activity.regime]),[['a','quiet'],['b','pulse'],['c','pulse']]);
  assert.deepEqual(fitCongestion(aligned,'example','fit',66).place,{quiet:[3],pulse:[]});
  assert.deepEqual(fitCongestion(aligned,'example','fit',67).place,{quiet:[3],pulse:[25]});
  assert.deepEqual(alignDispatches({...history,clockRuns:[{issue:'uncalibratedClock'}]},rows,options),[]);
});
test('cancel waits for the place reply and takes its delay from activity at actual dispatch',()=>{
  const actions:MakerInput[]=[{kind:'command',market:'demo',at:40,action:{kind:'place',id:'p',leg:0,side:'BUY',price:.2,size:1}},
    {kind:'command',market:'demo',at:41,action:{kind:'cancel',id:'p'}}];
  const run=(extras:MakerInput[],until=60)=>replayMaker({cashUsd:5,markets:[market],inputs:[...opening,...actions,...extras],until,latency:sampledLatency(samples)});
  assert.deepEqual(run([feed(47,trade(46))]).latencyPools,{'place/quiet':1,'cancel/quiet':1});
  assert.deepEqual(run([feed(46,trade(45))]).latencyPools,{'place/quiet':1,'cancel/pulse':1});
  assert.equal(run([],44).audit.find(e=>e.kind==='cancelIntent')!.sentAt,null);
});
test('seeded draws are repeatable and the audit identifies the fallback group',()=>{
  const a=new MakerActivity(market.tokens,options); a.feed(0,book('yes')); a.feed(0,book('no')); a.feed(39,trade(38));
  const d={id:'p',market:'demo',at:40,slug:market.slug,activity:a.before(40)};
  const draws=(seed:number)=>Array.from({length:32},(_,i)=>sampledLatency(samples,seed).cancel!(i,{...d,id:'p'+i}).ackMs);
  assert.deepEqual(draws(4),draws(4)); assert.notDeepEqual(draws(4),draws(5)); assert.deepEqual(new Set(draws(4)),new Set([2,6]));
  const model=sampledLatency(samples);
  assert.equal(model.cancel!(0,{...d,slug:'elsewhere'}).draw?.pool,'cancel/unconditional/otherSeries');
  assert.equal(model.order(0,{...d,activity:undefined}).place.draw?.pool,'place/unconditional/noHistory');
  const sparse=structuredClone(samples); sparse.activity!.profile.cancel.pulse=[];
  assert.equal(sampledLatency(sparse).cancel!(0,d).draw?.pool,'cancel/unconditional/emptyGroup');
});

test('a caller-supplied percentile band preserves its anchors without a shipped profile',async()=>{
  const {buildQuantileSamples}=await import('../src/index.mts');
  const band={min:0,p50:2,p95:3,p99:5,max:7}, data=buildQuantileSamples(band);
  assert.deepEqual([data[0],data[49],data[94],data[98],data[99]],[0,2,3,5,7]);
  assert.ok(data.every((v,i)=>i===0||data[i-1]<=v));
  assert.throws(()=>buildQuantileSamples({...band,p50:5}));
});
