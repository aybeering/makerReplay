import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, orders } from '../src/index.mts';
import type { MakerInput, MakerStrategy, MarketFeed } from '../src/index.mts';
import { market, book, feed, print, outcome, cmd, signal } from './fixtures.mts';

const b={...market,id:'other',openMs:500,endMs:2000};
const other=(e:MakerInput):MakerInput=>({...e,market:b.id});
const inputs=[cmd(10,orders.taker('A',0,'BUY',.5,2)),other(cmd(1040,orders.taker('B',0,'BUY',.5,2))),
  other(cmd(1400,orders.taker('C',0,'BUY',.5,2))),outcome(0,1030),other(outcome(1,2010))];
const first=[...book(),print(50,.98,1),print(53,.5,1)];
const second=book(500).map(other);
const header={version:1,cashUsd:1.01,markets:[market,b],inputs};
const options={scenarios:[{name:'fast'},{name:'delayed',redemptionMs:200}],tickPolicy:'infer-extremes'} as const;
const scenarios=options.scenarios.map(s=>({...s}));
const feeds:MarketFeed[]=[
  {market:market.id,fromMs:0,load:()=>first},
  {market:b.id,fromMs:500,load:()=>second},
];

test('lazy and in-memory books share one account and produce identical reports across overlapping markets',()=>{
  const expected=runBacktest({...header,inputs:[...inputs,...first,...second]},{...options,scenarios});
  const calls:string[]=[];
  const marketFeeds=feeds.map(f=>({...f,load(){calls.push(f.market);return f.load();}}));
  const lazy=runBacktest({...header,marketFeeds},{...options,scenarios});
  assert.deepEqual(lazy,expected);
  assert.equal(lazy.metadata.inferredTickChanges,2);
  assert.deepEqual(calls,['example','other','example','other']);
  assert.equal(lazy.paths[1].audit.find(e=>e.id==='B'&&e.kind==='localReject')?.reason,'cash');
  assert.equal(lazy.paths[1].audit.find(e=>e.id==='C'&&e.kind==='match')?.size,2);
});
test('a declared bound covers both exchange and receipt time and cannot hide future commands',()=>{
  const delayed=feed({assetId:'a',timestamp:12,type:'book',bids:[],asks:[]},600);
  const source={...header,inputs:[]};
  for (const row of [delayed,cmd(508,orders.split('x',1)),outcome(),other(signal(505))])
    assert.throws(()=>runBacktest({...source,marketFeeds:[{...feeds[0],fromMs:500,load:()=>[row]}]}),/feed|market/i);
  assert.throws(()=>runBacktest({...source,marketFeeds:[feeds[0],feeds[0]]}),/duplicate/i);
  assert.throws(()=>runBacktest({...source,inputs:first,marketFeeds:feeds}),/mix/i);
  assert.throws(()=>runBacktest({...source,marketFeeds:[{...feeds[0],load:undefined}]}),/feed/i);
});
test('a mutable external source cannot produce a cross-scenario range',()=>{
  let index=0;
  const change={...feeds[0],load:()=>book(index++)};
  assert.throws(()=>runBacktest({...header,marketFeeds:[change,feeds[1]]}),/changed between scenarios/);
});
test('a chunk boundary preserves events tied to a previously scheduled decision',()=>{
  const factory=():MakerStrategy=>(e,_w,m)=>{
    if(e.kind==='signal') return [{afterMs:499,action:orders.split('first',1)}];
    if(e.kind==='feed' && m.id===b.id && e.event.assetId==='a') return [{afterMs:0,action:orders.split('second',1)}];
  };
  const t={...header,inputs:[signal(1),outcome(),other(outcome(0,2001))]};
  const opts={scenarios:[{name:'one'}],strategyFactory:factory};
  const lazy=runBacktest({...t,marketFeeds:feeds},opts);
  const eager=runBacktest({...t,inputs:[...t.inputs,...first,...second]},opts);
  assert.deepEqual(lazy,eager);
  assert.equal(lazy.paths[0].audit.find(e=>e.kind==='localReject')?.id,'first');
  assert.equal(lazy.paths[0].audit.find(e=>e.kind==='chainRequested')?.id,'second');
});
test('a later source is never opened beyond a finite cutoff',()=>{
  const never={...feeds[1],load:()=>{throw Error('late read');}};
  const r=runBacktest({...header,marketFeeds:[feeds[0],never]},{until:100});
  assert.equal(r.range,null);
  assert.equal(r.paths[0].execution.takerShares,2);
});
