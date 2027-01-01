import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { comparisonIssue } from './input.mts';
import type { Bundle, Run, MarketRow } from './schema.mts';
import type { ScenarioReport } from '../../src/index.mts';
import { colors } from './metrics.mts';

export const pages = ['overview', 'compare', 'replay'];
type Modal =
  | 'event'
  | 'market'
  | 'input'
  | 'about'
  | 'settings'
  | 'timing'
  | 'attribution'
  | 'risk'
  | 'quality'
  | 'fills'
  | '';
export const useStudio = defineStore('studio', () => {
  const payload = document.getElementById('payload')!;
  const initial: Bundle = JSON.parse(payload.textContent!);
  payload.remove();
  const runs = shallowRef(initial.runs);
  const page = ref(0),
    index = ref(0),
    pathId = ref(0),
    marketId = ref(0),
    peerId = ref(1);
  const dark = ref(false),
    zh = ref(false),
    local = ref(false),
    floor = ref(false),
    time = ref<number | null>(null);
  const range = ref<[number, number] | null>(null),
    search = ref(''),
    filter = ref('all');
  const hidden = ref<number[]>([]),
    modal = ref<Modal>(''),
    focus = ref(0);
  const t = (en: string, cn: string) => (zh.value ? cn : en);
  const run = computed(() => runs.value[index.value]);
  const report = computed(() => run.value.report);
  const path = computed(() => report.value.paths[pathId.value]);
  const displayFloor = computed(() => floor.value || !path.value.risk.settled);
  const rows = computed(() => path.value.markets);
  const market = computed(() => rows.value[marketId.value]);
  const sources = computed(() => {
    const m = report.value.metadata;
    if (!initial.runs.includes(run.value)) return new Map<string, string>();
    return new Map(initial.books.filter((b) => b.hash === m.tapeSha256).map((b) => [b.market, b.gzip]));
  });
  const audits = computed(() => {
    const byMarket = new Map<string, ScenarioReport['audit']>();
    for (const row of path.value.audit) {
      if (!byMarket.has(row.market)) byMarket.set(row.market, []);
      byMarket.get(row.market)!.push(row);
    }
    return byMarket;
  });
  const scope = computed(() => {
    if (!range.value) return rows.value;
    const [lo, hi] = range.value;
    const changes = displayFloor.value
      ? new Set(path.value.risk.floor.points.filter((p) => p.at >= lo && p.at <= hi).map((p) => p.market))
      : null;
    return rows.value.filter((m) =>
      changes ? changes.has(m.market) : m.finalizedAt !== null && m.finalizedAt >= lo && m.finalizedAt <= hi,
    );
  });
  const worst = computed(() =>
    scope.value.reduce<MarketRow | undefined>(
      (w, m) => (m.scoredNetExRebate != null && (!w || m.scoredNetExRebate < w.scoredNetExRebate!) ? m : w),
      undefined,
    ),
  );
  const options = computed(() =>
    runs.value.map((r, i) => {
      const issue = i === index.value ? null : comparisonIssue(report.value, r.report, path.value.name);
      const scenario = r.report.paths.find((p) => p.name === path.value.name);
      return { i, run: r, issue, path: scenario, color: colors[i % colors.length] };
    }),
  );
  const series = computed(() =>
    options.value.flatMap((o) =>
      o.path && !o.issue && (o.i === index.value || !hidden.value.includes(o.i))
        ? [{ ...o, path: o.path, byId: new Map(o.path.markets.map((m) => [m.market, m])) }]
        : [],
    ),
  );
  const peers = computed(() => series.value.filter((s) => s.i !== index.value));
  const peer = computed(() => peers.value.find((s) => s.i === peerId.value) ?? peers.value[0]);
  const detail = (i: number) => {
    focus.value = i;
    modal.value = 'market';
  };
  const eventIndex = ref(0);
  const reset = () => {
    range.value = null;
    filter.value = 'all';
    search.value = '';
  };
  function choose(i: number) {
    const name = path.value.name,
      id = market.value.market;
    const next = runs.value[i];
    const same = next.report.metadata.tapeSha256 === report.value.metadata.tapeSha256;
    index.value = i;
    hidden.value = [];
    pathId.value = Math.max(
      0,
      next.report.paths.findIndex((p) => p.name === name),
    );
    marketId.value = Math.max(
      0,
      next.report.paths[pathId.value].markets.findIndex((m) => m.market === id),
    );
    if (!same) {
      time.value = null;
      reset();
    }
  }
  function selectPath(i: number) {
    pathId.value = i;
    hidden.value = [];
  }
  function navigate(i: number) {
    page.value = i;
    modal.value = '';
    if (location.hash !== url()) history.pushState(null, '', url());
    window.scrollTo(0, 0);
  }
  function replay(i: number, at: number | null = null) {
    marketId.value = i;
    time.value = at;
    navigate(2);
  }
  function add(r: Run) {
    if (runs.value.some((item) => item.report.metadata.runSha256 === r.report.metadata.runSha256))
      throw Error(t('This run is already loaded.', '该报告已载入。'));
    if (runs.value.length >= 8) throw Error(t('Open up to eight runs.', '最多同时载入 8 份报告。'));
    runs.value = [...runs.value, r];
    choose(runs.value.length - 1);
    navigate(0);
  }
  function url() {
    const p = new URLSearchParams({
      view: pages[page.value],
      lang: zh.value ? 'zh' : 'en',
      run: String(index.value),
      path: String(pathId.value),
    });
    if (dark.value) p.set('dark', '1');
    if (floor.value) p.set('curve', 'floor');
    if (range.value) p.set('range', range.value.join(','));
    if (page.value === 1) {
      p.set('peer', String(peerId.value));
      if (hidden.value.length) p.set('hide', hidden.value.join(','));
    }
    if (page.value === 2) {
      p.set('market', String(marketId.value));
      if (time.value !== null) p.set('at', String(time.value));
      if (local.value) p.set('clock', 'local');
    }
    if (filter.value !== 'all') p.set('filter', filter.value);
    return '#' + p.toString();
  }
  function restore() {
    const p = new URLSearchParams(location.hash.slice(1));
    function get(key: string, n: number, d = 0) {
      const x = Number(p.get(key));
      return p.has(key) && Number.isInteger(x) && x >= 0 && x < n ? x : d;
    }
    zh.value = p.has('lang') ? p.get('lang') === 'zh' : navigator.language.startsWith('zh');
    dark.value = p.get('dark') === '1';
    floor.value = p.get('curve') === 'floor';
    local.value = p.get('clock') === 'local';
    page.value = Math.max(0, pages.indexOf(p.get('view')!));
    index.value = get('run', runs.value.length);
    const paths = report.value.paths;
    pathId.value = get(
      'path',
      paths.length,
      Math.max(
        0,
        paths.findIndex((p) => p.name === 'Reference'),
      ),
    );
    peerId.value = get('peer', runs.value.length, 1);
    hidden.value =
      p
        .get('hide')
        ?.split(',')
        .map(Number)
        .filter((n) => n !== index.value) ?? [];
    const f = p.get('filter');
    filter.value = f && ['traded', 'loss', 'depth', 'issues'].includes(f) ? f : 'all';
    range.value = null;
    const pair = p.get('range')?.split(',').map(Number);
    if (pair?.length === 2 && pair.every(Number.isFinite) && pair[1] > pair[0])
      range.value = [pair[0], pair[1]];
    marketId.value = get('market', rows.value.length, Math.max(0, rows.value.indexOf(worst.value!)));
    time.value = p.has('at') && Number.isFinite(+p.get('at')!) ? Number(p.get('at')) : null;
    modal.value = '';
  }
  restore();
  window.addEventListener('popstate', restore);
  watch(
    () => [dark.value, zh.value, page.value],
    () => {
      document.documentElement.classList.toggle('dark', dark.value);
      document.documentElement.lang = zh.value ? 'zh-CN' : 'en';
      document.title =
        'makerReplay · ' +
        [t('Overview', '策略总览'), t('Compare', '多策略对比'), t('Replay', '盘口回放')][page.value];
    },
    { immediate: true },
  );
  let timer = 0;
  watch(
    url,
    () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (url() !== location.hash) history.replaceState(null, '', url());
      }, 180);
    },
    { immediate: true },
  );
  return {
    runs,
    eventIndex,
    page,
    index,
    pathId,
    marketId,
    peerId,
    dark,
    zh,
    local,
    floor,
    time,
    range,
    search,
    filter,
    hidden,
    modal,
    focus,
    t,
    run,
    report,
    path,
    displayFloor,
    rows,
    market,
    sources,
    audits,
    scope,
    worst,
    options,
    series,
    peers,
    peer,
    detail,
    reset,
    choose,
    selectPath,
    navigate,
    replay,
    add,
  };
});
