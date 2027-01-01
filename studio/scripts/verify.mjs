// Browser acceptance for the actual offline bundle. Uses only synthetic fixtures.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { demoTape, runBacktest, writeBacktestReport } from '../../src/index.mts';

const url = new URL('../dist/index.html', import.meta.url).href;
const tmp = mkdtempSync(join(tmpdir(), 'studio-check-'));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN });
try {
  const page = await browser.newPage({
    offline: true,
    locale: 'en-US',
    viewport: { width: 1360, height: 950 },
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('request', (r) => {
    if (!r.url().startsWith(url)) errors.push(r.url());
  });
  const by = (s) => page.locator(s);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = async (name) => button(name).click();
  const text = async (s) => (await by(s).innerText()).trim();
  const ready = async (s) => by(s).first().waitFor();
  await page.goto(url);
  await ready('.marketrow');
  assert.equal(await text('.count'), '52');
  assert.equal(await text('.stat:first-child strong'), '+$11.63');
  await by('.scenario').filter({ hasText: 'Stress' }).click();
  assert.equal(await text('.stat:first-child strong'), '+$11.56');
  await by('.scenario').filter({ hasText: 'Reference' }).click();
  await click('Floor');
  assert.equal(await by('.lossdot').count(), 0);
  await click('Settled');
  const box = await by('.canvas').boundingBox();
  const y = box.y + box.height * 0.51;
  await page.mouse.move(box.x + 120, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, y, { steps: 4 });
  await page.mouse.up();
  await ready('.eqhead .link');
  assert.ok(0 < Number(await text('.count')) && Number(await text('.count')) < 52);
  await click('Reset');
  await click('Loss');
  await page.getByLabel('Search markets').fill('trial-46');
  assert.equal(await text('.count'), '1');
  const saved = page.waitForEvent('download');
  await click('Export CSV');
  const download = await saved;
  const csv = readFileSync(await download.path(), 'utf8');
  assert.match(csv, /trial-46/);
  assert.equal(csv.split('\r\n').length, 2);
  await click('Clear');
  await click('All');
  await by('.stats button').last().click();
  await by('details:visible summary').first().click();
  await by('details:visible button').first().click();
  await ready('.ladder .book');
  await click('Overview');
  await click('Compare runs');
  assert.equal(await by('.ranking tbody tr').count(), 3);
  assert.equal(await text('.pairval'), '+$13.64');
  await page.getByLabel('Run', { exact: true }).selectOption('1');
  assert.equal(await text('.pairval'), '−$13.64');
  await page.getByLabel('Run', { exact: true }).selectOption('0');
  await click('Drawdown');
  await click('Overview');
  await by('.lossdot button').click();
  await ready('.book');
  assert.equal(await by('.level.book').count(), 10);
  assert.match(await text('.events .sel'), /Simulated fill/);
  assert.match(await text('.tapehead'), /57¢/);
  await by('.events .sel td:last-child button').click();
  assert.match(await text('.dialog pre'), /maker/);
  await click('Close');
  await click('Previous event');
  assert.match(await text('.events .sel'), /placeResult/);
  await click('Next event');
  await click('Restart');
  await click('Receipt');
  assert.match(await text('.tapehead'), /Bid —/);
  await click('Venue');
  assert.doesNotMatch(await text('.tapehead'), /Bid —/);
  await click('Play');
  await page.waitForFunction(() => Number(document.querySelector('input[type=range]').value) > 30);
  await click('Pause');
  await by('.tape-canvas').press('End');
  assert.match(await text('.mid'), /Closed/);
  await by('.events .seg button').last().click();
  await by('.events tbody tr:not([aria-hidden])').first().click();
  await click('Receipt');
  await page.waitForFunction(() => location.hash.includes('clock=local'));
  const cursor = await by('.rail input').inputValue();
  await page.reload();
  await ready('.level.book');
  assert.equal(await by('.rail input').inputValue(), cursor);
  await click('Toggle theme');
  await click('中文');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of ['策略总览', '多策略对比', '盘口回放']) {
      await click(name);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name + ' overflows at ' + width,
      );
    }
  }
  await click('EN');
  await page.setViewportSize({ width: 1360, height: 950 });
  const dir = writeBacktestReport(runBacktest(demoTape()), join(tmp, 'run'));
  const files = ['summary.json', 'audit.ndjson', 'SHA256SUMS'].map((f) => join(dir, f));
  async function add(items) {
    await click('Open report');
    await by('input[type=file]').setInputFiles(items);
    await by('.dialog .primary').click();
    await by('.dialog').waitFor({ state: 'detached' });
    await ready('.stats');
  }
  await add(files);
  await click('Compare');
  assert.equal(await by('.ranking tbody tr').count(), 1);
  await click('Replay');
  await ready('.events table');
  assert.match(await text('.ladder'), /--tape/);
  await page.goto(url + '#view=overview&run=0');
  await page.reload();
  await add([files[0]]);
  await click('Replay');
  await ready('.events .empty');
  assert.equal(await by('.level.book').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'Offline Studio: charts, selection, CSV, paired P&L, replay clocks, mobile views and local reports passed.',
  );
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
