/** Exercise the actual archive as a clean consumer, including the public types and all three executables. */
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dir = mkdtempSync(join(tmpdir(),'binary-replay-consumer-'));
const run = (cwd, cmd, ...args) => execFileSync(cmd,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','inherit']});
const npm = (cwd, ...args) => run(cwd,process.execPath,process.env.npm_execpath,...args);
try {
  const [pkg]=JSON.parse(npm(process.cwd(),'pack','--json','--ignore-scripts','--pack-destination',dir));
  const manifest=JSON.parse(readFileSync('package.json','utf8'));
  assert.deepEqual(Object.keys(manifest.dependencies ?? {}),[],'Engine must install without runtime dependencies');
  const tracked=new Set(run(process.cwd(),'git','ls-files','-z').split('\0'));
  for (const {path} of pkg.files) {
    const source=path.startsWith('dist/') ? path.slice(5).replace(/\.(?:d\.mts|mjs)$/,'.mts') : path;
    assert.ok(tracked.has(source),'Unexpected package file '+path);
    assert.doesNotMatch(path,/(^|\/)(?:\.env|\.git|local|reports|studio|node_modules)(\/|$)|\.(?:log|ndjson|tgz)$/i);
  }
  writeFileSync(join(dir,'package.json'),'{"type":"module","private":true}\n');
  npm(dir,'install','--offline','--ignore-scripts','--no-audit','--no-fund',join(dir,pkg.filename));
  const bin=name=>join(dir,'node_modules','.bin',name);
  for(const name of ['maker-record','maker-replay','maker-backtest']) assert.match(run(dir,bin(name),'--help'),/Usage/);
  run(dir,bin('maker-backtest'),'demo','--out','results');
  const summary=JSON.parse(readFileSync(join(dir,'results','summary.json'),'utf8'));
  assert.equal(summary.range.worst.netUsd,-5.00136);
  assert.equal(summary.metadata.engineVersion,pkg.version);
  writeFileSync(join(dir,'consumer.mts'),`
    import {runBacktest, demoTape, orders, type MakerStrategy} from 'binary-maker-replay';
    const callback: MakerStrategy = (e, wallet, market, view) => {
      if (e.kind==='signal' && view() && wallet().availableUsd>5)
        return [{afterMs:0,action:orders.limit(market.id,0,'BUY',0.5,5)}];
    };
    const result=runBacktest(demoTape());
    if (result.paths[0].risk.checked!==true || !callback) throw Error('Consumer failed');
  `);
  run(dir,process.execPath,resolve('node_modules/typescript/bin/tsc'),'--module','NodeNext','--target','ES2023','--strict',
    '--noEmit','--typeRoots',resolve('node_modules/@types'),'consumer.mts');
  run(dir,process.execPath,'consumer.mts');
  console.log('Installed '+pkg.name+'@'+pkg.version+' offline, checked '+pkg.files.length+' files, types, API and CLI.');
} finally { rmSync(dir,{recursive:true,force:true}); }
