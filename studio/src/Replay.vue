<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Play, Pause, RotateCcw, StepBack, StepForward, ChevronDown, ArrowUpRight } from '@lucide/vue';
import { useStudio } from './store';
import { asOf, elapsed, num, tone, usd, date } from './metrics.mts';
import type { Depth, Frame, Print } from './schema.mts';
import TapeCanvas from './TapeCanvas.vue';

const v = useStudio(),
  { t } = v;
const market = computed(() => v.market);
const events = computed(() => v.audits.get(v.market.market) ?? []);
const source = computed(() => v.sources.get(v.market.market));
const book = shallowRef<Depth>(),
  problem = ref(false);
watch(
  source,
  async (payload, _, cleanup) => {
    let stale = false;
    cleanup(() => {
      stale = true;
    });
    problem.value = false;
    book.value = undefined;
    if (!payload) return;
    try {
      const data = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
      const result = JSON.parse(await new Response(stream).text());
      if (!stale) book.value = result;
    } catch {
      if (!stale) problem.value = true;
    }
  },
  { immediate: true },
);

const start = computed(() =>
  Math.min(
    v.report.metadata.until ?? Infinity,
    v.market.openMs,
    events.value[0]?.at ?? Infinity,
    book.value?.venue[0]?.[0] ?? Infinity,
    book.value?.local[0]?.[0] ?? Infinity,
  ),
);
const stop = computed(() =>
  Math.min(
    v.report.metadata.until ?? Infinity,
    Math.max(
      v.market.endMs,
      events.value.at(-1)?.at ?? 0,
      book.value?.local.at(-1)?.[0] ?? 0,
      book.value?.trades.reduce((a, p) => Math.max(a, p[1]), 0) ?? 0,
    ),
  ),
);
const duration = computed(() => Math.max(0.001, stop.value - start.value));
const now = computed(() => Math.max(start.value, Math.min(stop.value, v.time ?? start.value)));
const time = computed(() => now.value - start.value);
const zoom = ref(1),
  speed = ref(1),
  playing = ref(false),
  printsTab = ref(false);
const cents = (n?: number) => (n == null ? '—' : num(n * 100, 4) + '¢');
const frames = computed<Frame[]>(() => {
  const original = v.local ? book.value?.local : book.value?.venue;
  const rows: Frame[] = [];
  for (const [at, b, a] of original ?? []) {
    if (at >= v.market.endMs) break;
    rows.push([at - start.value, b, a]);
  }
  if (rows.length && stop.value >= v.market.endMs) rows.push([v.market.endMs - start.value, [], []]);
  return rows;
});
const prints = computed<Print[]>(
  () =>
    book.value?.trades.map(([a, b, s, p, q]) => [a - start.value, b - start.value, s, p, q] as Print) ?? [],
);
const frame = computed(() => frames.value[asOf(frames.value, time.value, (r) => r[0])]);
const mismatch = computed(
  () =>
    frame.value &&
    (v.local ? book.value?.localMismatch : book.value?.venueMismatch)?.includes(frame.value[0] + start.value),
);
const bid = computed(() => frame.value?.[1][0]?.[0]),
  ask = computed(() => frame.value?.[2][0]?.[0]);
const levels = computed(() => {
  const [bids, asks] = [frame.value?.[1] ?? [], frame.value?.[2] ?? []];
  const max = Math.max(1, ...bids.concat(asks).map((x) => x[1]));
  return [...Array.from({ length: 5 }, (_, i) => 4 - i), -1, 0, 1, 2, 3, 4].map((n, i) => {
    const side = i < 5 ? asks : bids;
    const [p, q] = side[n] ?? [];
    return { n, p, q, bar: q ? (q / max) * 100 : 0, sell: i < 5 };
  });
});
const names: Record<string, string> = {
  dispatch: '发出指令',
  placeIntent: '下单请求',
  arrival: '订单到达',
  placeResult: '下单回执',
  match: '模拟成交',
  fillNotice: '成交通知',
  mined: '链上确认',
  cancelIntent: '撤单请求',
  cancelResult: '撤单回执',
  marketClosed: '收盘',
  resolution: '结果公布',
  credit: '资金到账',
  chainRequested: '链上请求',
  chainResult: '链上回执',
};
const orders = computed(() =>
  events.value.map((e, i) => ({
    t: e.at - start.value,
    title: (v.zh ? names[e.kind] : null) ?? (e.kind === 'match' ? 'Simulated fill' : e.kind),
    highlight: e.kind === 'match',
    id: String(e.id ?? '—'),
    i,
    info:
      [
        e.action,
        e.status,
        e.liquidity,
        e.leg != null ? 'L' + e.leg : null,
        e.side,
        typeof e.price === 'number' ? cents(e.price) : null,
        typeof e.size === 'number' ? '× ' + num(e.size, 6) : null,
        typeof e.amountUsd === 'number' ? usd(e.amountUsd, 6, false) : null,
        e.winner != null ? 'L' + e.winner : null,
        e.reason,
      ]
        .filter(Boolean)
        .join(' · ') || '—',
  })),
);
const trades = computed(() =>
  prints.value
    .map(([a, b, side, p, q], i) => ({
      t: v.local ? b : a,
      title: side,
      highlight: false,
      id: elapsed(v.local ? a : b),
      info: cents(p) + ' × ' + num(q, 6),
      i,
    }))
    .sort((a, b) => a.t - b.t),
);
const rows = computed(() => (printsTab.value ? trades.value : orders.value));
const selected = ref(-1);
const active = computed(() =>
  rows.value[selected.value]?.t === time.value ? selected.value : asOf(rows.value, time.value, (r) => r.t),
);
// Keep long event streams small in the DOM, with the current event in view.
const scroll = ref<HTMLDivElement>(),
  scrollTop = ref(0);
const first = computed(() =>
  Math.max(0, Math.min(rows.value.length - 14, Math.floor(scrollTop.value / 43) - 5)),
);
const slice = computed(() => rows.value.slice(first.value, first.value + 22));
watch(
  [active, rows],
  () => {
    const el = scroll.value;
    if (!el) return;
    const y = 43 * active.value;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - 85) el.scrollTop = Math.max(0, y - 110);
  },
  { flush: 'post' },
);
let animation = 0,
  last = 0;
function pause() {
  playing.value = false;
  cancelAnimationFrame(animation);
}
function seek(at: number, i = -1) {
  pause();
  selected.value = i;
  v.time = start.value + Math.max(0, Math.min(duration.value, at));
}
function step(dir: number) {
  let i = active.value;
  if (dir === 1 || rows.value[i]?.t === time.value) i += dir;
  if (rows.value[i]) seek(rows.value[i].t, i);
  else seek(dir === 1 ? duration.value : 0);
}
function tick(stamp: number) {
  const next = now.value + (stamp - last) * speed.value;
  last = stamp;
  v.time = Math.min(stop.value, next);
  if (next >= stop.value) pause();
  else animation = requestAnimationFrame(tick);
}
function play() {
  if (playing.value) return pause();
  if (now.value >= stop.value) seek(0);
  selected.value = -1;
  playing.value = true;
  last = performance.now();
  animation = requestAnimationFrame(tick);
}
watch(
  [market, () => v.local, printsTab],
  () => {
    pause();
    selected.value = -1;
    if (v.time === null)
      v.time =
        (events.value.find((e) => e.kind === 'match') ?? events.value.find((e) => e.kind === 'dispatch'))
          ?.at ?? v.market.openMs;
  },
  { immediate: true },
);
watch(
  () => v.modal,
  () => pause(),
);
onBeforeUnmount(pause);
</script>
<template>
  <div class="chartgrid replaygrid">
    <section class="panel playback">
      <div class="between tapehead">
        <div class="row">
          <h2>{{ t('Leg 0', '结果 0') }}</h2>
          <span class="quote up">{{ t('Bid', '买一') }} {{ cents(bid) }}</span
          ><span class="quote down">{{ t('Ask', '卖一') }} {{ cents(ask) }}</span>
        </div>
        <div class="seg">
          <button v-for="k in [1, 5, 20]" :class="{ on: zoom === k }" @click="zoom = k">
            {{ k === 1 ? t('Full', '全场') : k + '×' }}
          </button>
        </div>
      </div>
      <div class="tapeWrap">
        <TapeCanvas
          v-if="frames.length || prints.length || orders.length"
          :frames="frames"
          :events="orders"
          :prints="prints"
          :time="time"
          :duration="duration"
          :span="duration / zoom"
          :local="v.local"
          :zh="v.zh"
          :dark="v.dark"
          @seek="seek"
        />
        <div v-else class="noCurve">{{ t('No recorded events', '没有可回放的事件') }}</div>
      </div>
      <div class="rail">
        <input
          type="range"
          :aria-label="t('Replay time', '回放时间')"
          min="0"
          :max="duration"
          step="any"
          :value="time"
          :style="{ '--played': (time / duration) * 100 + '%' }"
          @input="seek(+($event.target as HTMLInputElement).value)"
        />
      </div>
      <div class="between transport">
        <div class="row">
          <button class="icon" :aria-label="t('Restart', '回到起点')" @click="seek(0)"><RotateCcw /></button>
          <button class="icon" @click="step(-1)" :aria-label="t('Previous event', '上一事件')">
            <StepBack />
          </button>
          <button class="play" @click="play" :aria-label="playing ? t('Pause', '暂停') : t('Play', '播放')">
            <component :is="playing ? Pause : Play" :size="15" fill="currentColor" />
          </button>
          <button class="icon" @click="step(1)" :aria-label="t('Next event', '下一事件')">
            <StepForward />
          </button>
          <div class="stamp" :title="date(now)">
            {{ elapsed(time) }} <span class="muted">/ {{ elapsed(duration, false) }}</span>
          </div>
        </div>
        <div class="row">
          <button class="micro" @click="seek(time - 100)">−100 ms</button
          ><button class="micro" @click="seek(time + 100)">+100 ms</button>
          <label class="select speed"
            ><select v-model.number="speed" :aria-label="t('Speed', '播放速度')">
              <option v-for="x in [0.1, 0.5, 1, 2, 5, 10, 30]" :value="x">{{ x }}×</option></select
            ><ChevronDown
          /></label>
        </div>
      </div>
    </section>
    <section class="panel ladder">
      <div class="between">
        <h2>{{ t('Order book', '五档盘口') }}</h2>
        <div class="seg">
          <button :class="{ on: !v.local }" @click="v.local = false">{{ t('Venue', '场内') }}</button>
          <button :class="{ on: v.local }" @click="v.local = true">{{ t('Receipt', '接收') }}</button>
        </div>
      </div>
      <template v-if="book && frames.length">
        <div class="level cap">
          <span>{{ t('Level', '档位') }}</span
          ><span>{{ t('Price', '价格') }}</span
          ><span>{{ t('Shares', '份数') }}</span>
        </div>
        <template v-for="(r, i) in levels" :key="i">
          <div class="level book" :class="r.sell ? 'sell' : 'buy'" v-if="r.n !== -1">
            <i :style="{ width: r.bar + '%' }"></i>
            <span>{{ r.sell ? t('Ask', '卖') : t('Bid', '买') }} {{ r.n + 1 }}</span
            ><b>{{ cents(r.p) }}</b
            ><span>{{ num(r.q, 6) }}</span>
          </div>
          <div class="mid between" v-else>
            <span>{{
              now >= market.endMs
                ? t('Closed', '已收盘')
                : bid == null && ask == null
                  ? t('Depth unavailable', '暂无盘口')
                  : t('Spread', '价差')
            }}</span
            ><b>{{ bid != null && ask != null ? cents(ask - bid) : '—' }}</b>
          </div>
        </template>
        <div class="between bookfoot muted">
          <span :class="{ warn: mismatch }">{{
            mismatch ? t('Conflicting quotes', '报价不一致') : t('Last depth change', '上次深度变动')
          }}</span
          ><b>{{ frame && now < market.endMs ? elapsed(frame[0]) : '—' }}</b>
        </div>
      </template>
      <div class="empty" v-else>
        {{
          problem
            ? t('Depth could not be decoded.', '盘口解压失败。')
            : !source
              ? t(
                  'Attach the original tape with --tape or --journal to view depth.',
                  '生成报告时用 --tape 或 --journal 载入原始行情，即可显示盘口。',
                )
              : book
                ? t('No depth recorded.', '未记录盘口。')
                : t('Loading…', '正在载入…')
        }}
      </div>
    </section>
  </div>
  <div class="chartgrid replaygrid lower">
    <section class="panel events">
      <div class="titlebar between">
        <div class="seg">
          <button :class="{ on: !printsTab }" @click="printsTab = false">
            {{ t('Order timeline', '订单时间线') }} · {{ orders.length }}
          </button>
          <button :class="{ on: printsTab }" @click="printsTab = true">
            {{ t('Public trades', '市场成交') }} · {{ prints.length }}
          </button>
        </div>
        <span class="muted mini">{{ t('Elapsed from', '起点') }} {{ date(start) }}</span>
      </div>
      <div class="scroll" ref="scroll" @scroll="scrollTop = scroll?.scrollTop ?? 0">
        <table v-if="rows.length">
          <thead>
            <tr>
              <th>{{ t('Elapsed', '相对时间') }}</th>
              <th>{{ t('Event', '事件') }}</th>
              <th>{{ t('Details', '详情') }}</th>
              <th>
                {{
                  printsTab
                    ? v.local
                      ? t('Venue', '场内')
                      : t('Receipt', '接收')
                    : t('Order / audit', '订单与审计')
                }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr aria-hidden="true" :style="{ height: first * 43 + 'px' }"></tr>
            <tr
              v-for="(e, i) in slice"
              :key="first + i"
              :class="{ sel: first + i === active }"
              @click="seek(e.t, first + i)"
            >
              <td>
                <button>{{ elapsed(e.t) }}</button>
              </td>
              <td><i class="dot" :class="{ highlight: e.highlight }" />{{ e.title }}</td>
              <td>{{ e.info }}</td>
              <td>
                <span v-if="printsTab">{{ e.id }}</span
                ><button
                  v-else
                  :title="t('Inspect audit event', '查看事件原文')"
                  @click="
                    v.eventIndex = e.i;
                    v.modal = 'event';
                  "
                >
                  {{ e.id === '—' ? t('Inspect', '查看') : e.id }} ↗
                </button>
              </td>
            </tr>
            <tr aria-hidden="true" :style="{ height: (rows.length - first - slice.length) * 43 + 'px' }"></tr>
          </tbody>
        </table>
        <div class="empty" v-else>
          {{
            printsTab
              ? t('No public trades available.', '无市场成交记录。')
              : t(
                  'No timeline available. Include audit.ndjson to inspect orders.',
                  '暂无订单时间线，请附带 audit.ndjson 载入订单。',
                )
          }}
        </div>
      </div>
    </section>
    <section class="panel outcome">
      <div class="between">
        <h2>{{ t('Market result', '单场结果') }}</h2>
        <button class="link" @click="v.detail(v.marketId)">
          {{ t('Details', '查看明细') }}<ArrowUpRight :size="14" />
        </button>
      </div>
      <div class="between result">
        <strong :class="tone(market.scoredNetExRebate)">{{ usd(market.scoredNetExRebate, 4) }}</strong
        ><span>{{
          market.winningLeg == null
            ? t('Pending', '待结算')
            : t('Winner · Leg ', '胜出 · 结果 ') + market.winningLeg
        }}</span>
      </div>
      <div class="between">
        <span>{{ t('Maker / taker shares', '挂单 / 吃单份额') }}</span
        ><b>{{ num(market.makerShares, 6) }} / {{ num(market.takerShares, 6) }}</b>
      </div>
      <div class="between">
        <span>{{ t('Fees', '费用') }}</span
        ><b>{{ usd(market.fees, 6, false) }}</b>
      </div>
      <div class="between">
        <span>{{ t('Peak directional shares', '峰值方向敞口') }}</span
        ><b>{{ num(market.peakDirectionalShares, 6) }}</b>
      </div>
      <div class="between" v-for="(value, i) in market.netIfWinner">
        <span>{{ t('If leg ', '若结果 ') + i + t(' wins', ' 胜出') }}</span
        ><b :class="tone(value)">{{ usd(value, 4) }}</b>
      </div>
      <div class="between">
        <span>{{ t('Worst open P&L', '最差持仓损益') }}</span
        ><b>{{ usd(market.worstOpenPnlUsd, 4) }}</b>
      </div>
      <div v-if="market.issues.length" class="warn">{{ market.issues.join(' · ') }}</div>
    </section>
  </div>
</template>
