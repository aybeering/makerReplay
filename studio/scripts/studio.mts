import { parseArgs } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRun, readTape, bundle, render } from './bundle.mts';

const root = fileURLToPath(new URL('../', import.meta.url));

async function client() {
  const { build } = await import('vite').catch(() => {
    throw Error('Install Studio separately: npm ci --prefix studio');
  });
  const result = await build({ root, logLevel: 'warn', configFile: join(root, 'vite.config.ts') });
  if (Array.isArray(result) || !('output' in result)) throw Error('Expected one browser entry');
  const js = result.output.filter((a) => a.type === 'chunk');
  const css = result.output.find((a) => a.fileName.endsWith('.css'));
  const html = result.output.find((a) => a.fileName === 'index.html');
  if (js.length !== 1 || css?.type !== 'asset' || html?.type !== 'asset')
    throw Error('Unexpected resource layout');
  // Replace resources by value, never interpolate identifiers into executable JavaScript.
  return String(html.source)
    .replace(/<link [^>]+href="\.\/assets\/[^"]+\.css"[^>]*>/, () => '<style>' + css.source + '</style>')
    .replace(/<script [^>]*src="\.\/assets\/[^"]+\.js"[^>]*><\/script>/, '')
    .replace(
      '</body>',
      () => '<script type="module">' + js[0].code.replace(/<\/script/gi, '<\\/script') + '</script></body>',
    );
}
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      tape: { type: 'string' },
      journal: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help)
    return console.log(
      'npm run studio -- [DIR ...] [--tape TAPE.json | --journal FILE.ndjson] [--out NEW.html]',
    );
  if (values.tape && values.journal) throw Error('Specify one tape or journal');
  if (positionals.length > 8) throw Error('Choose up to eight report directories');
  const runs = await Promise.all(
    positionals.map((dir, i) => readRun(dir, i + 1 + ' · ' + basename(resolve(dir)))),
  );
  const file = values.tape ?? values.journal;
  const data = bundle(runs, file ? readTape(file, !!values.journal) : undefined);
  const page = render(await client(), data);
  const sample = !positionals.length && !values.out;
  function destination() {
    if (values.out) return resolve(values.out);
    if (sample) return join(root, 'dist/index.html');
    const parent = resolve('reports');
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    return join(mkdtempSync(join(parent, 'studio-')), 'index.html');
  }
  const path = destination();
  if (!/\.html$/i.test(path)) throw Error('Choose an HTML file');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, page, { flag: sample ? 'w' : 'wx', mode: 0o600 });
  console.log('Offline Studio:', path);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
