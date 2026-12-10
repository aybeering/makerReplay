import test from 'node:test';
import assert from 'node:assert/strict';
import { MakerQueue } from '../src/makerQueue.mts';

test('many order sizes and sequences conserve external and own volume under duplicate prints',()=>{
  let state=42;
  const next=(max:number)=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state%max;};
  for(let trial=0;trial<200;trial++){
    const q=new MakerQueue(['yes','no']); const ahead=next(16);
    q.event({type:'book',assetId:'yes',timestamp:0,bids:[{price:.4,size:ahead}],asks:[]});
    const orders=Array.from({length:1+next(5)},(_,i)=>q.place({id:String(i),assetId:'yes',side:'BUY',price:.4,size:1+next(10)},i+1));
    let volume=0;
    for(let i=0;i<7;i++){
      const size=1+next(9),e={type:'last_trade_price',assetId:'yes',side:'SELL',price:.4,size,executionId:'print'+i,timestamp:10+i} as const;
      volume+=size; q.event(e); q.event(e);
      let left=Math.max(0,volume-ahead);
      for(const o of orders){const fill=Math.min(left,o.size);assert.equal(o.filled,fill);left-=fill;}
    }
  }
});
