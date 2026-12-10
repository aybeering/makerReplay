#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { MakerJournal, readMakerJournal } from '../src/journal.mts';
import { checkMarket } from '../src/tape.mts';
import { decodePublicFrame } from '../src/publicFeed.mts';

const help = `Usage: maker-record MARKET.json JOURNAL.ndjson --seconds N --cash USD [--clock-error-ms N]
Reads the public Polymarket market channel. Supply your market's rules, token order and trading window.
Set --clock-error-ms only when you have a measured upper bound for the local UTC clock error.`;
async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    seconds:{type:'string'}, cash:{type:'string'}, 'clock-error-ms':{type:'string'}, help:{type:'boolean'},
  }});
  if (values.help) return console.log(help);
  if (positionals.length !== 2) throw Error(help);
  const [metadata, file] = positionals;
  const ms = Number(values.seconds) * 1000, cash = Number(values.cash);
  const bound = values['clock-error-ms'] === undefined ? null : Number(values['clock-error-ms']);
  if (!(Number.isFinite(ms) && ms > 0 && ms <= 2_147_483_647 && Number.isFinite(cash) && cash >= 0 &&
    (bound === null || (Number.isFinite(bound) && bound >= 0))) || resolve(metadata) === resolve(file)) throw Error(help);
  const spec: unknown = JSON.parse(readFileSync(metadata, 'utf8')); checkMarket(spec);
  const prior = existsSync(file) && statSync(file).size > 0 ? readMakerJournal(file) : undefined;
  if (prior && (prior.account.cashUsd !== cash || prior.markets.length !== 1 || prior.markets[0].id !== spec.id ||
    prior.markets[0].tokens.some((t,i)=>t !== spec.tokens[i]) || prior.markets[0].openMs !== spec.openMs || prior.markets[0].endMs !== spec.endMs))
    throw Error('Journal market or opening balance differs');
  if (prior?.inputs.some(e => e.kind === 'outcome')) throw Error('This journal already contains an outcome');
  const journal = new MakerJournal(file), run = randomUUID();
  let received = 0, resolved = false, latest = -Infinity, opened = false, stopped = false;
  const anchor = () => journal.append({kind:'clock',run,monoMs:performance.now(),utcMs:Date.now(),uncertaintyMs:bound});
  const gap = (reason: string) => journal.append({kind:'input',run,monoMs:performance.now(),value:{kind:'gap',market:spec.id,reason}});
  journal.append({kind:'account',cashUsd:cash}); journal.append({kind:'market',spec}); anchor();
  if (prior) gap('recorderRestart');
  try {
    const socket = new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');
    const stop = () => { stopped = true; socket.close(); };
    const deadline = setTimeout(stop, ms);
    const clock = setInterval(anchor, 60_000);
    const ping = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send('PING'); }, 10_000);
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    try {
      await new Promise<void>((done, fail) => {
        socket.addEventListener('open', () => {
          opened = true;
          if (!prior && Date.now() > spec.openMs) gap('captureBeganAfterOpen');
          if (prior) journal.append({kind:'input',run,monoMs:performance.now(),value:{kind:'rules',market:spec.id,tickSize:spec.tickSize,minSize:spec.minSize}});
          socket.send(JSON.stringify({type:'market',assets_ids:spec.tokens,custom_feature_enabled:true}));
        });
        socket.addEventListener('message', ev => {
          const monoMs = performance.now();
          if (typeof ev.data !== 'string') { gap('unexpectedFrameType'); return; }
          for (const entry of decodePublicFrame(ev.data, spec, Date.now())) {
            const {at: _at, ...value} = entry;
            journal.append({kind:'input',run,monoMs,value});
            if (entry.kind === 'feed') { received++; latest = Math.max(latest, entry.event.timestamp); }
            if (entry.kind === 'outcome') resolved = true;
          }
        });
        socket.addEventListener('error', () => fail(Error('Public market WebSocket error')), {once:true});
        socket.addEventListener('close', () => stopped || resolved ? done() : fail(Error('Public market WebSocket closed early')), {once:true});
      });
    } finally {
      clearTimeout(deadline); clearInterval(ping); clearInterval(clock);
      process.off('SIGINT',stop); process.off('SIGTERM',stop);
      if (socket.readyState === WebSocket.OPEN) socket.close();
    }
  } finally {
    if (!opened || (!resolved && latest < spec.endMs)) gap(opened ? 'incompleteCloseCoverage' : 'noConnection');
    anchor(); journal.close();
  }
  console.log(JSON.stringify({market:spec.id,received,resolved}));
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
