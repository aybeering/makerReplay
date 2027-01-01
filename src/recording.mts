import { createHash } from 'node:crypto';
import type { MakerInput, MakerMarket } from './contracts.mts';
import { inferTickChanges } from './rules.mts';
import { Samples } from './statistics.mts';
import { parseTape } from './tape.mts';
import type { ReplayTape } from './tape.mts';

/** A scenario must use the same normalized events even if an external reader changes. */
export function recording(tape: ReplayTape, cutoff: number, infer: boolean) {
  const { markets,cashUsd } = tape;
  const byId = new Map(markets.map(m=>[m.id,m]));
  const base = createHash('sha256').update(JSON.stringify([tape.version,cashUsd,markets]));
  const samples = new Samples();
  function inspect(hash:typeof base, rows:MakerInput[], collect:boolean) {
    for (const row of rows) {
      hash.update('\n').update(JSON.stringify(row));
      if (collect && row.kind==='feed' && row.at<=cutoff && row.at>=row.event.timestamp)
        samples.add(row.at-row.event.timestamp,row.at,row.market,row.event.assetId);
    }
  }
  function events(specs:MakerMarket[], rows:MakerInput[]) {
    if (!infer) return rows;
    const extra=inferTickChanges(specs,rows.filter(i=>i.at<=cutoff));
    return extra.length ? rows.concat(extra) : rows;
  }
  inspect(base,tape.inputs,true);
  const inputs=events(markets,tape.inputs);
  let reference: { tapeSha256:string; inputCount:number; inferredTickChanges:number } | undefined;
  let delays: ReturnType<Samples['result']> | undefined;
  function open() {
    const hash=base.copy();
    let inputCount=tape.inputs.length, inferredTickChanges=inputs.length-inputCount;
    const feeds=(tape.marketFeeds ?? []).map(source=>({
      fromMs:source.fromMs,
      load() {
        const spec=byId.get(source.market)!;
        const {inputs:rows}=parseTape({version:1,cashUsd,markets:[spec],inputs:source.load()});
        for (const row of rows) {
          if (!['feed','rules','gap'].includes(row.kind)) throw Error('Only public data belongs in a market feed');
          const at=row.kind==='feed' ? row.event.timestamp : row.kind==='rules' ? row.exchangeAt ?? row.at : row.at;
          if (Math.min(at,row.at) < source.fromMs) throw Error('A market feed precedes its declared fromMs');
        }
        inspect(hash,rows,!reference);
        const result=events([spec],rows);
        inputCount+=rows.length; inferredTickChanges+=result.length-rows.length;
        return result;
      },
    }));
    function finish() {
      const tapeSha256=hash.digest('hex');
      if (reference && reference.tapeSha256!==tapeSha256) throw Error('A market feed changed between scenarios');
      reference ??= {tapeSha256,inputCount,inferredTickChanges};
      return delays ??= samples.result();
    }
    return {feeds,finish};
  }
  return {inputs,open,identity:()=>reference!};
}
