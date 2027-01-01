import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, orders } from '../src/index.mts';
import type { MakerInput, ScenarioReport } from '../src/index.mts';
import { book, cmd, market, print, feed, outcome } from './fixtures.mts';

const tape = (...inputs:MakerInput[]) => ({version:1,cashUsd:10,markets:[market],inputs:[...book(),...inputs,outcome()]});
const paired = {scenarios:[{name:'test'}],crossingSensitivity:true};
const matches = (p:ScenarioReport) => p.audit.filter(r=>r.kind==='match').map(r=>[r.id,r.size,r.price,r.allocation]);
const buy = cmd(1,orders.maker('bid',0,'BUY',.4,3));

test('a missing print at our price blocks normal evaluation and stays separate in sensitivity mode',()=>{
  const data=tape(buy,print(5,.39,2));
  const strict=runBacktest(data,{scenarios:[{name:'A'},{name:'B'}]});
  assert.equal(strict.range,null);
  assert.equal(strict.sensitivity,null);
  assert.deepEqual(strict.paths[0].markets[0].issues,['tradeThroughUnresolved']);
  const r=runBacktest(data,paired);
  assert.equal(r.range,null);
  assert.equal(r.sensitivity?.range?.widthUsd,1.2);
  assert.deepEqual(r.paths.map(p=>p.modeledMarkets),[1,1]);
  assert.deepEqual(r.paths[1].markets[0].modeledCrossings,['tradeThroughUnresolved']);
  assert.equal(r.paths[1].wallet.cashUsd,11.2);
  assert.notEqual(r.metadata.runSha256,runBacktest(data,{scenarios:paired.scenarios}).metadata.runSha256);
});

test('confirmed volume is spent once across better prices, the printed level and its mirror',()=>{
  const r=runBacktest(tape(buy,cmd(2,orders.maker('second',0,'BUY',.42,3)),cmd(3,orders.maker('first',0,'BUY',.45,2)),
    print(5,.4,4),feed({type:'last_trade_price',timestamp:5,assetId:'b',side:'BUY',price:.6,size:4,executionId:'print/5'})),paired);
  assert.deepEqual(matches(r.paths[0]),[['bid',3,.4,undefined]]);
  assert.deepEqual(matches(r.paths[1]),[['first',2,.45,'throughVolume'],['second',2,.42,'throughVolume']]);
  assert.deepEqual(r.sensitivity?.pairs,[{name:'test',samePriceUsd:1.8,throughVolumeUsd:2.26,differenceUsd:.46}]);
});

test('the opposite outcome shares FIFO, native prices and any residual budget',()=>{
  const r=runBacktest(tape(cmd(1,orders.maker('earlier',1,'BUY',.54,2)),cmd(2,orders.maker('later',1,'BUY',.54,2)),
    cmd(3,orders.maker('at',1,'BUY',.52,2)),feed({type:'last_trade_price',assetId:'a',timestamp:5,
      price:.48,size:5,side:'BUY',executionId:'p'})),paired);
  assert.deepEqual(matches(r.paths[1]),[['earlier',2,.54,'throughVolume'],['later',2,.54,'throughVolume'],['at',1,.52,undefined]]);
  assert.equal(r.sensitivity?.pairs[0].differenceUsd,-1.64);
});

test('a visible cross alone cannot allocate shares under either assumption',()=>{
  const r=runBacktest(tape(buy,feed({type:'best_bid_ask',assetId:'a',timestamp:3,bestBid:.35,bestAsk:.39})),paired);
  for(const p of r.paths) {
    assert.deepEqual(p.markets[0].modeledCrossings,['restingQuoteCrossedWithoutPrint']);
    assert.deepEqual(matches(p),[]);
    assert.equal(p.netUsd,0);
  }
});

test('neither assumption overrides an unrelated gap or an unidentified execution',()=>{
  for(const input of [{kind:'gap',market:market.id,at:8,reason:'gap'} as MakerInput,
    feed({type:'last_trade_price',assetId:'a',timestamp:3,price:.39,size:1,side:'SELL'})]) {
    const r=runBacktest(tape(buy,input,print(5,.39)),paired);
    assert.deepEqual(r.paths.map(p=>p.status),['incomplete','incomplete']);
    assert.equal(r.sensitivity?.range,null);
    assert.equal(r.sensitivity?.pairs[0].differenceUsd,null);
  }
  assert.throws(()=>runBacktest(tape(buy),{crossingSensitivity:'false' as unknown as boolean}),/crossingSensitivity/);
});
