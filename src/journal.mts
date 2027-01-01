import { closeSync, fstatSync, fsyncSync, ftruncateSync, openSync, readSync, writeFileSync } from 'node:fs';
import { journalBlocks } from './journalBlocks.mts';
import type { MakerInput, MakerMarket } from './contracts.mts';

type NoTime<T> = T extends unknown ? Omit<T, 'at'> : never;
export type MakerPayload = NoTime<MakerInput>;
type Account = { kind: 'account'; cashUsd: number; profile?: string; seed?: number };
type Clock = { kind: 'clock'; run: string; monoMs: number; utcMs: number; uncertaintyMs: number | null };
export type MakerRow = Account | Clock | { kind: 'market'; spec: MakerMarket } |
  { kind: 'input'; run: string; monoMs: number; value: MakerPayload };

/** Each file has one writer. On reopening, remove only a final record torn by process death. */
export class MakerJournal {
  private fd: number;
  constructor(path: string) {
    this.fd = openSync(path, 'a+', 0o600);
    const end = fstatSync(this.fd).size, chunk = Buffer.allocUnsafe(16_384);
    let cursor = end, complete = 0;
    while (cursor > 0) {
      const n = Math.min(chunk.length, cursor); cursor -= n;
      readSync(this.fd, chunk, 0, n, cursor);
      const newline = chunk.subarray(0, n).lastIndexOf(10);
      if (newline >= 0) { complete = cursor + newline + 1; break; }
    }
    if (complete !== end) ftruncateSync(this.fd, complete);
  }
  append(row: MakerRow) {
    writeFileSync(this.fd, JSON.stringify(row) + '\n');
    if (row.kind !== 'input' || !['feed','signal'].includes(row.value.kind)) fsyncSync(this.fd);
  }
  close() { fsyncSync(this.fd); closeSync(this.fd); }
}

export function readMakerJournal(path: string) {
  let account: Account | undefined;
  const markets = new Map<string, MakerMarket>(), clocks = new Map<string, Clock[]>();
  const rows: Extract<MakerRow, {kind: 'input'}>[] = [];
  for (const block of journalBlocks(path)) for (const line of block.text.split('\n')) {
    const r: MakerRow = JSON.parse(line);
    if (r.kind === 'input') rows.push(r);
    else if (r.kind === 'account') {
      if (account && (r.cashUsd !== account.cashUsd || r.seed !== account.seed || r.profile !== account.profile))
        throw Error('The same journal has two opening balances or latency settings');
      account = r;
    } else if (r.kind === 'market') {
      const prev = markets.get(r.spec.id);
      if (prev && (prev.endMs !== r.spec.endMs || prev.tokens.join('/') !== r.spec.tokens.join('/'))) throw Error('Market identity changed: ' + r.spec.id);
      if (!prev) markets.set(r.spec.id, r.spec);
    } else if (r.kind === 'clock') {
      let refs = clocks.get(r.run); if (!refs) clocks.set(r.run, refs = []);
      refs.push(r);
    } else throw Error('Unknown journal record');
  }
  if (!account) throw Error('Missing opening account in journal');
  const origins = new Map<string, { origin: number; issue?: string }>();
  for (const [run, refs] of clocks) {
    const good = refs.filter(c => c.uncertaintyMs !== null && Number.isFinite(c.uncertaintyMs) && c.uncertaintyMs >= 0);
    const ref = good.at(-1) ?? refs.at(-1)!;
    const origin = ref.utcMs - ref.monoMs;
    // Incompatible trusted anchors cannot order a close cancel/print race reliably.
    const split = good.some(c => Math.abs(c.utcMs - c.monoMs - origin) > c.uncertaintyMs! + ref.uncertaintyMs! + 1);
    origins.set(run, { origin, issue: !good.length ? 'uncalibratedClock' : split ? 'inconsistentClockAnchors' : undefined });
  }
  const inputs: MakerInput[] = [], marked = new Set<string>();
  for (const r of rows) {
    const c = origins.get(r.run);
    if (!c) throw Error('No UTC reference for capture process ' + r.run);
    const at = c.origin + r.monoMs, market = r.value.market, key = r.run + '/' + market;
    if (c.issue && !marked.has(key)) {
      marked.add(key); inputs.push({ kind: 'gap', market, at, reason: c.issue });
    }
    inputs.push({ ...r.value, at });
  }
  return { account, markets: [...markets.values()], inputs, clockRuns: [...origins].map(([run, c]) => ({ run, issue: c.issue ?? null })) };
}

/** A new public subscription opened after an already observed official resolution
 * cannot create a gap in the finished market. Preserve later outcomes and receipts. */
export function tradingSessionInputs(parts: Pick<ReturnType<typeof readMakerJournal>, 'inputs'|'clockRuns'>[], market: MakerMarket) {
  let resolvedAt = Infinity;
  for (const p of parts) {
    if (p.clockRuns.some(c => c.issue)) continue;
    for (const e of p.inputs) if (e.market === market.id && e.kind === 'outcome' && e.at >= market.endMs)
      resolvedAt = Math.min(resolvedAt, e.at);
  }
  const inputs: MakerInput[] = [], afterResolution: {from: number; runs: string[]; publicEvents: number}[] = [];
  for (const p of parts) {
    const first = p.inputs.reduce((t,e)=>Math.min(t,e.at),Infinity);
    const laterSubscription = Number.isFinite(first) && first > resolvedAt && p.clockRuns.every(c=>!c.issue);
    let omitted = 0;
    for (const e of p.inputs) {
      if (laterSubscription && e.market === market.id && (e.kind === 'gap' || e.kind === 'feed' || e.kind === 'rules')) omitted++;
      else inputs.push(e);
    }
    if (omitted) afterResolution.push({from:first,runs:p.clockRuns.map(c=>c.run),publicEvents:omitted});
  }
  return {inputs, afterResolution};
}
