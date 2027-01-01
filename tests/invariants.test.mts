import test from 'node:test';
import assert from 'node:assert/strict';
import { orders, parseTape, runBacktest } from '../src/index.mts';
import type { MakerInput, MakerAction } from '../src/index.mts';
import { market, book, cmd, feed, outcome, signal, print } from './fixtures.mts';

const data=(inputs:MakerInput[])=>({version:1,cashUsd:15,markets:[market],inputs});
const one={scenarios:[{name:'check'}]};
test('raw public frames enter through the same API as normalized inputs',()=>{
  const raw = {kind:'public', market:market.id,at:5,frame:[
    {event_type:'book',asset_id:'a',timestamp:'0',bids:[],asks:[{price:'.45',size:'2'}]},
    {event_type:'book',asset_id:'b',timestamp:'0',bids:[{price:'.55',size:'2'}],asks:[]},
    {event_type:'tick_size_change',asset_id:'b',timestamp:'4',new_tick_size:'.001'},
  ]};
  const source={...data([]),inputs:[raw,cmd(6,orders.buyUsd('spend',0,.451,.90,'FOK')),outcome()]};
  assert.equal(parseTape(source).inputs.length,5);
  assert.equal(runBacktest(source,one).paths[0].netUsd,1.0901);
  const corrupt={...source,inputs:[{...raw,frame:'{'},outcome()]};
  assert.equal(runBacktest(corrupt,one).paths[0].status,'incomplete');
});
test('contradictory receipt identities and crossed complementary books block scoring',()=>{
  const receipt={kind:'rebate',market:market.id,receipt:'same',at:10,cashUsd:.05} as const;
  const conflict=runBacktest(data([...book(),receipt,{...receipt,cashUsd:.5},outcome()]),one).paths[0];
  assert.equal(conflict.rebatesUsd,.05);
  assert.deepEqual(conflict.markets[0].issues,['conflictingReceipt']);
  const crossed=runBacktest(data([...book(),feed({type:'price_change',assetId:'a',timestamp:3,
    changes:[{side:'BUY',price:.6,size:2}]}),cmd(4,orders.taker('test',0,'BUY',.5,2)),outcome()]),one).paths[0];
  assert.equal(crossed.execution.takerFills,0);
  assert.deepEqual(crossed.markets[0].issues,['crossedBook']);
});
test('unknown policy fields never silently turn into different orders or expose future market labels',()=>{
  const t=data([...book(),signal(5),outcome()]);
  const rows=runBacktest({...t,markets:[{...market,winner:1,finalPrice:.99}]},{...one,strategyFactory:()=> (e,_w,s)=>{
    assert.equal('winner' in s,false); assert.equal('finalPrice' in s,false);
    if(e.kind==='signal') return [{afterMs:0,action:orders.maker('x',0,'BUY',.38,2)}];
  }});
  assert.equal(rows.paths[0].execution.resting,1);
  const a={...orders.maker('x',0,'BUY',.38,2),unrecognizedInstruction:true};
  assert.throws(()=>parseTape(data([cmd(1,a)])),/command fields/);
});
test('a tiny uncertain queue cannot cause fractional microshares or overfill',()=>{
  const books=book();
  const x=feed({type:'price_change',assetId:'a',timestamp:2,changes:[{price:.4,size:.000001,side:'BUY'}]});
  const r=runBacktest(data([...books,x,cmd(5,orders.maker('a',0,'BUY',.4,1)),print(6,.4,.000001),
    print(7,.4,1.2),outcome()]),{scenarios:[{name:'half',queueAheadFraction:.5}]}).paths[0];
  assert.equal(r.execution.makerShares,1);
  assert.equal(r.netUsd,.6);
});

test('seeded mixed orders conserve cash and both conditional payouts with delayed availability',()=>{
  let seed=17;
  const random=(n:number)=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed%n;};
  for(let draw=0;draw<80;draw++){
    const inputs=[...book(),cmd(1,orders.split('start',3))];
    const winner=random(2) as 0|1;
    for(let j=0;j<25;j++){
      const leg=random(2) as 0|1, side=random(3)?'BUY':'SELL', id=String(j), at=10+j*26;
      const size=1+random(5);
      let action:MakerAction;
      switch(random(7)){
        case 0: action=orders.merge(id,size); break;
        case 1: action=orders.split(id,size); break;
        case 2: action=orders.maker(id,0,'BUY',.4,size); inputs.push(print(at+17,.4,random(8)+.12,at+random(8)+18)); break;
        case 3: action=orders.buyUsd(id,leg,.75,(1+random(300))/100); break;
        default: action=orders.taker(id,leg,side,side==='BUY'?.8:.2,size,random(2)?'FOK':'FAK');
      }
      inputs.push(cmd(at,action));
    }
    inputs.push(outcome(winner));
    const r=runBacktest(data(inputs),{scenarios:[{name:'mixed',latency:{placeMs:random(9),placeAckMs:50,mergeMs:35,
      noticeMs:random(27),minedAfterNoticeMs:random(55)},splitMs:17,splitFeeUsd:.001,mergeFeeUsd:.003}]}).paths[0];
    assert.equal(r.affectedMarkets,0,'trial '+draw+' '+r.markets[0].issues);
    let cash=0;
    const quantities=[0,0];
    const toMicro=(n:unknown)=>Math.round(Number(n)*1e6);
    for(const row of r.audit){
      assert.ok(Number(row.availableUsd)>=0);
      if(row.kind==='match'){
        const signed=row.side==='BUY'?1:-1;
        cash-=signed*toMicro(row.valueUsd)+toMicro(row.feeUsd);
        quantities[Number(row.leg)]+=signed*toMicro(row.size);
      }else if(row.kind==='chainResult'){
        const op=inputs.find(i=>i.kind==='command' && i.action.id===row.id)!;
        assert.ok(op.kind==='command' && (op.action.kind==='split' || op.action.kind==='merge'));
        const q=(op.action.kind==='split'?1:-1)*toMicro(op.action.size);
        cash-=q+toMicro(row.feeUsd); quantities[0]+=q;quantities[1]+=q;
      }
      assert.ok(quantities.every(n=>n>=0));
    }
    assert.deepEqual(r.markets[0].netIfWinner,quantities.map(q=>(q+cash)/1e6));
    assert.equal(toMicro(r.wallet.cashUsd),15_000_000+cash+quantities[winner]);
    assert.equal(r.wallet.reservedUsd,0);
    assert.equal(r.wallet.pendingSaleUsd,0);
  }
});

test('an early cancel missing the order cannot release cash reserved by a still live quote',()=>{
  const inputs=[...book(),
    {...cmd(1,orders.maker('bid',0,'BUY',.4,5)),timing:{effectiveAt:10,ackAt:14}} as MakerInput,
    {...cmd(2,orders.cancel('bid')),timing:{effectiveAt:5,ackAt:20}} as MakerInput,
    cmd(25,orders.taker('second',0,'BUY',.5,2)),print(30,.4,5),outcome(1)];
  const p=runBacktest({...data(inputs),cashUsd:2},one).paths[0];
  assert.deepEqual(p.markets[0].issues,['cancelBeforeObservedAdmission']);
  assert.equal(p.wallet.cashUsd,0);
  assert.equal(p.wallet.reservedUsd,0);
  assert.equal(p.execution.reasons.cash,1);
  assert.equal(p.execution.makerShares,5);
});
test('a matching print and a same-time absolute depth update remove volume only once',()=>{
  const update=feed({type:'price_change',assetId:'a',timestamp:5,changes:[{side:'SELL',price:.6,size:3}]});
  const trade=feed({type:'last_trade_price',assetId:'a',timestamp:5,side:'BUY',price:.6,size:1,executionId:'event'});
  for(const pair of [[trade,update],[update,trade]]) {
    const path=runBacktest(data([...book(),...pair,cmd(20,orders.taker('buyer',0,'BUY',.6,6)),outcome()]),one).paths[0];
    assert.equal(path.execution.takerShares,5);
    assert.equal(path.execution.partial,1);
  }
});
test('a single execution ID with conflicting size is a data problem',()=>{
  const r=runBacktest(data([...book(),print(10,.35,2),print(10,.35,3),outcome()]),one);
  assert.deepEqual(r.paths[0].markets[0].issues,['conflictingPrintIdentity']);
});

test('large decimal levels keep valid microshare precision without relaxing the grid',()=>{
  const level=(size:number|string)=>data([feed({type:'price_change',timestamp:15,assetId:'a',
    changes:[{side:'BUY',price:'.99',size,bestBid:'.999',bestAsk:'1'}]})]);
  assert.doesNotThrow(()=>parseTape(level(16409.37)));
  assert.doesNotThrow(()=>parseTape(level('16526.810001')));
  assert.throws(()=>parseTape(level('16526.8100005')),/price changes/);
  assert.throws(()=>parseTape(level(1e15)),/price changes/);
});

test('a snapshot or delta on the other book cannot revive a consumed native level',()=>{
  for (const leg of [0,1] as const) {
    const assetId=market.tokens[leg], other=market.tokens[1-leg];
    const first=feed({type:'book',assetId,timestamp:0,bids:[],asks:[{price:.52,size:2}]});
    const empty=feed({type:'book',assetId:other,timestamp:0,bids:[],asks:[]});
    const trade=feed({type:'last_trade_price',assetId,timestamp:5,side:'BUY',price:.52,size:2,executionId:'print'});
    for (const updatedAt of [5,6]) for(const update of [
      feed({type:'book',assetId:other,timestamp:updatedAt,bids:[],asks:[]}),
      feed({type:'price_change',assetId:other,timestamp:updatedAt,changes:[{side:'BUY',price:.48,size:0}]}),
    ]) for(const order of [[update,trade],[trade,update]]) {
      const source=data([first,empty,...order,cmd(10,orders.taker('buyer',leg,'BUY',.52,2)),
        cmd(15,orders.maker('next',leg===1?0:1,'BUY',.48,1)),outcome()]);
      const p=runBacktest(source,one).paths[0];
      assert.equal(p.execution.takerShares,0);
      assert.equal(p.execution.reasons.noLiquidity,1);
      assert.equal(p.audit.find(e=>e.kind==='arrival'&&e.id==='next')?.ahead,0);
      assert.equal(p.netUsd,0);
    }
  }
});
test('the updated display and only the residual on the stale mirror can supply liquidity',()=>{
  const trade=feed({type:'last_trade_price',assetId:'a',timestamp:5,side:'BUY',price:.5,size:2,executionId:'event'});
  for(const refreshed of [0,1,3]) for (const update of [
    feed({type:'book',assetId:'b',timestamp:5,bids:[{price:.5,size:refreshed}],asks:[]}),
    feed({type:'price_change',assetId:'b',timestamp:5,changes:[{side:'BUY',price:.5,size:refreshed}]}),
  ]) for(const pair of [[trade,update],[update,trade]]) {
    const r=runBacktest(data([...book(),...pair,cmd(9,orders.taker('buyer',0,'BUY',.5,6)),outcome()]),one).paths[0];
    assert.equal(r.execution.takerShares,refreshed);
    assert.equal(r.affectedMarkets,0);
  }
});

test('summed priority consumes each print once, even when it exceeds either native display',()=>{
  for (const size of [1,2,3,4,5]) {
    const trade=feed({type:'last_trade_price',assetId:'a',timestamp:5,side:'BUY',price:.5,size,executionId:'print'});
    const p=runBacktest(data([...book(),trade,cmd(10,orders.maker('next',1,'BUY',.5,1)),outcome()]),
      {scenarios:[{name:'sum',makerDepth:'sum'}]}).paths[0];
    assert.equal(p.execution.queueAheadShares.max,Math.max(0,4-size));
  }
});
