import assert from 'node:assert/strict';
import test from 'node:test';
import type { MakerInput } from '../src/replay.mts';
import { tradingSessionInputs } from '../src/journal.mts';

test('a new subscription after an official outcome creates no trading gap; earlier gaps, corrections and cash receipts survive',()=>{
  const spec={id:'m',tokens:['y','n'] as [string,string],openMs:0,endMs:100,minSize:5,tickSize:.01};
  const stamps=(run:string)=>[{run,issue:null}];
  const gap:MakerInput={kind:'gap',market:'m',at:25,reason:'disconnect'};
  const win:MakerInput={kind:'outcome',market:'m',at:115,winner:0};
  const restart:MakerInput={kind:'gap',market:'m',at:130,reason:'captureBeganAfterOpen'};
  const correction:MakerInput={...win,at:150,winner:1};
  const credit:MakerInput={kind:'rebate',market:'m',at:151,receipt:'r',cashUsd:1};
  const original={clockRuns:stamps('a'),inputs:[gap,win]}, later={clockRuns:stamps('b'),inputs:[restart,correction,credit]};
  assert.deepEqual(tradingSessionInputs([original,later],spec),{inputs:[gap,win,correction,credit],
    afterResolution:[{from:130,runs:['b'],publicEvents:1}]});
  assert.deepEqual(tradingSessionInputs([{...original,inputs:[gap]},later],spec).inputs,[gap,restart,correction,credit]);
});
