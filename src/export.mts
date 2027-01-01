import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BacktestReport, ScenarioReport } from './backtest.mts';
import { renderReport } from './ui/report.mts';
import { micro, units } from './wallet.mts';

/** Protect spreadsheet readers while retaining original identifiers in the JSON audit. */
function cell(value: unknown) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') return String(value);
  const s = String(value);
  const safe = /^\s*[=+@-]|^[\t\r\n]/.test(s) ? "'" + s : s;
  return '"' + safe.replaceAll('"','""') + '"';
}
const csv = (...fields: unknown[]) => fields.map(cell).join(',') + '\n';
function* fills({ name, audit }: ScenarioReport) {
  for (const r of audit) if (r.kind === 'match') yield csv(name,r.market,r.id,r.liquidity,r.leg,r.side,r.at,r.reportAt,r.minedAt,
    r.price,r.size,r.valueUsd,r.feeUsd,r.evidence,r.available);
}
function* orders({ name, commands, audit }: ScenarioReport) {
  const arrivals = new Map<string,string>(), totals = new Map<string,{qty:number;usd:number;fees:number}>();
  for (const r of audit) {
    const id = String(r.id);
    if (r.kind === 'arrival') arrivals.set(id,String(r.status));
    if (r.kind === 'localReject') arrivals.set(id,String(r.reason));
    if (r.kind === 'chainResult') arrivals.set(id,r.success ? 'success' : 'failed');
    if (r.kind === 'cancelResult') arrivals.set('cancel/'+id,String(r.status));
    if (r.kind === 'match') {
      const t = totals.get(id) ?? {qty:0,usd:0,fees:0};
      t.qty += micro(Number(r.size)); t.usd += micro(Number(r.valueUsd)); t.fees += micro(Number(r.feeUsd));
      totals.set(id,t);
    }
  }
  for (const input of commands) {
    if (input.kind !== 'command') continue;
    const a = input.action, order = a.kind === 'place' || a.kind === 'take' ? a : null;
    const t = order ? totals.get(a.id) : undefined;
    yield csv(name,input.market,input.at,a.id,a.kind,order?.leg,order?.side,order?.price,
      a.kind === 'cancel' ? null : a.size,a.kind === 'take' ? a.amountUsd : null,
      arrivals.get((a.kind==='cancel'?'cancel/':'')+a.id) ?? 'pending',
      units(t?.qty ?? 0),units(t?.usd ?? 0),t ? t.usd/t.qty : null,units(t?.fees ?? 0));
  }
}
function* markets(p: ScenarioReport) {
  for (const r of p.markets) yield csv(p.name,r.market,r.openMs,r.endMs,r.finalizedAt,r.winningLeg,r.scoredNetExRebate,
    r.netIfWinner[0],r.netIfWinner[1],r.sellPnl,r.mergePnl,r.heldPairPnl,r.settlementDirectionalPnl,r.fees,r.postedRebates,
    r.fills,r.makerShares,r.takerShares,r.volumeUsd,r.worstOpenPnlUsd,r.peakDirectionalShares,r.issues.join('|'));
}
function* equity(p: ScenarioReport) {
  for (const kind of ['floor','settled'] as const) for (const pt of p.risk[kind]?.points ?? [])
    yield csv(p.name,kind,pt.at,pt.market,pt.pnlUsd,pt.drawdownUsd);
}
function* percentiles(p: ScenarioReport) {
  for(const [key,s] of Object.entries(p.latencyMs))
    yield csv(p.name,key,s.n,s.min,s.mean,s.p50,s.p90,s.p95,s.p99,s.max,s.countAtOrAboveP99);
}
function* tails(p: ScenarioReport) {
  for (const [name,s] of Object.entries(p.latencyMs)) for (const e of s.tail)
    yield csv(p.name,name,e.market,e.id,e.at,e.value,s.p99);
}
function* audit(p: ScenarioReport) {
  for (const row of p.audit) yield JSON.stringify({scenario:p.name,...row})+'\n';
}
function* combine(report: BacktestReport, header: string, rows: (p: ScenarioReport)=>Iterable<string>) {
  if (header) yield header+'\n';
  for (const p of report.paths) yield* rows(p);
}
function createDirectory(requested: string | undefined, hash: string) {
  if (requested) {
    const target=resolve(requested);
    mkdirSync(resolve(target,'..'),{recursive:true});
    mkdirSync(target,{mode:0o700});
    return target;
  }
  const dir=resolve('reports');
  mkdirSync(dir,{recursive:true});
  for(let i=0; ;i++) {
    const target=join(dir,hash.slice(0,12)+(i?'-'+i:''));
    try { mkdirSync(target,{mode:0o700}); return target; }
    catch (e) { if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e; }
  }
}
/** Never overwrite previous results. A checksum manifest is emitted last after all writes succeed. */
export function writeBacktestReport(report: BacktestReport, directory?: string) {
  const dir = createDirectory(directory,report.metadata.runSha256);
  const saved: string[] = [];
  function save(name: string, chunks: Iterable<string>) {
    const fd=openSync(join(dir,name),'wx',0o600), hash=createHash('sha256');
    let buffer='';
    function flush() { writeFileSync(fd,buffer); hash.update(buffer); buffer=''; }
    try { for (const chunk of chunks) { buffer+=chunk; if(buffer.length>=65536) flush(); } if(buffer) flush(); }
    finally { closeSync(fd); }
    saved.push(hash.digest('hex')+'  '+name+'\n');
  }
  const summary = { ...report, paths: report.paths.map(({audit:_,...p})=>p) };
  save('summary.json',[JSON.stringify(summary)+'\n']);
  save('audit.ndjson',combine(report,'',audit));
  save('orders.csv',combine(report,'scenario,market,sentMs,id,kind,leg,side,limit,size,amountUsd,initialStatus,filledShares,volumeUsd,vwap,tradeFeesUsd',orders));
  save('fills.csv',combine(report,'scenario,market,id,liquidity,leg,side,matchMs,noticeMs,minedMs,price,shares,volumeUsd,feeUsd,evidence,availableAtLevel',fills));
  save('markets.csv',combine(report,'scenario,market,openMs,endMs,finalizedMs,winner,netUsd,netIf0,netIf1,sales,merges,pairs,directional,fees,rebates,fills,makerShares,takerShares,volumeUsd,worstOpenPnlUsd,peakDirectionalShares,issues',markets));
  save('equity.csv',combine(report,'scenario,curve,atMs,market,pnlUsd,drawdownUsd',equity));
  save('latency.csv',combine(report,'scenario,metric,n,minMs,meanMs,p50Ms,p90Ms,p95Ms,p99Ms,maxMs,countAtOrAboveP99',percentiles));
  save('tails.csv',combine(report,'scenario,metric,market,id,atMs,valueMs,p99Ms',tails));
  save('report.html',[renderReport(report)]);
  save('SHA256SUMS',saved.slice());
  return dir;
}
