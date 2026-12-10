import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePublicFrame, parseTape } from '../src/index.mts';
import type { MakerMarket } from '../src/index.mts';
const market:MakerMarket={id:'demo',tokens:['yes','no'],openMs:0,endMs:50,tickSize:.01,minSize:1};
const decode=(x:unknown)=>decodePublicFrame(JSON.stringify(x),market,10);
test('a public batch splits depth changes by token and preserves venue and receive clocks',()=>{
  const batch=[{event_type:'book',market:'demo',asset_id:'yes',timestamp:'5',bids:[{price:'0.2',size:'3'}],asks:[]},
    {event_type:'price_change',timestamp:'8',price_changes:[{asset_id:'yes',side:'BUY',price:'0.2',size:'1'},{asset_id:'no',side:'SELL',price:'0.8',size:'1'}]}];
  const events=decode(batch);
  assert.deepEqual(events.map(x=>x.kind==='feed'&&[x.event.assetId,x.event.timestamp,x.at]),[['yes',5,10],['yes',8,10],['no',8,10]]);
  assert.equal(parseTape({version:1,cashUsd:1,markets:[market],inputs:events}).inputs.length,3);
});
test('public trades, tick changes and resolved events are normalized without credentials',()=>{
  const p={asset_id:'yes',market:'demo',timestamp:'7'};
  const events=decode([{...p,event_type:'last_trade_price',price:'0.2',size:'2',side:'SELL',transaction_hash:'test',log_index:0},
    {...p,event_type:'tick_size_change',new_tick_size:'0.001'},{...p,event_type:'market_resolved',winning_asset_id:'no'}]);
  assert.equal(events[0].kind==='feed'&&events[0].event.type==='last_trade_price'&&events[0].event.executionId,'test/0');
  assert.deepEqual(events.slice(1),[{kind:'rules',market:'demo',at:10,tickSize:.001,minSize:1,exchangeAt:7},{kind:'outcome',market:'demo',at:10,winner:1}]);
});
test('bad market data creates an explicit gap and unrelated traffic creates no fills',()=>{
  assert.deepEqual(decodePublicFrame('PONG',market,10),[]);
  assert.deepEqual(decode({market:'unrelated',asset_id:'yes',event_type:'book'}),[]);
  for (const xs of [decodePublicFrame('garbage',market,10),decode({asset_id:'yes',event_type:'book',timestamp:2,bids:[],asks:[{price:9,size:-2}]})]) {
    assert.deepEqual(xs,[{kind:'gap',market:'demo',at:10,reason:'invalidPublicFrame'}]);
  }
});
