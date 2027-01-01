<script setup lang="ts">
import { computed, watch, onMounted, onBeforeUnmount, ref, nextTick } from 'vue';
import { RotateCcw, ArrowUpRight, ScanLine, Check } from '@lucide/vue';
import { init, use, graphic, type ECharts } from 'echarts/core';
import { GridComponent } from 'echarts/components';
import { LineChart } from 'echarts/charts';
import { CanvasRenderer } from 'echarts/renderers';
import { useStudio } from './store';
import { asOf, date, usd, num, elapsed, visible } from './metrics.mts';
import type { Point } from './schema.mts';
use([GridComponent, LineChart, CanvasRenderer]);
const v = useStudio(),
  { t } = v;
const host = ref<HTMLDivElement>(),
  compare = computed(() => v.page === 1);
const drawdown = ref(false),
  cursor = ref<number | null>(null),
  band = ref<[number, number] | null>(null);
const cross = ref(0),
  pin = ref<[number, number] | null>(null);
let chart: ECharts, ro: ResizeObserver;
const series = computed(() => {
  const key = v.displayFloor ? 'floor' : 'settled';
  return v.series
    .filter((item) => compare.value || item.i === v.index)
    .map((item) => ({
      i: item.i,
      label: item.run.label,
      color: compare.value ? item.color : '#009e84',
      pts: item.path.risk[key]?.points ?? [],
    }));
});
const windowMs = computed<[number, number]>(() => {
  const rows = v.rows;
  const lo = rows.reduce((a, r) => Math.min(a, r.openMs), Infinity);
  const hi = v.report.metadata.until ?? rows.reduce((a, r) => Math.max(a, r.endMs), -Infinity);
  const start = series.value.reduce((min, s) => Math.min(min, s.pts[0]?.at ?? min), lo);
  const end = series.value.reduce((max, s) => Math.max(max, s.pts.at(-1)?.at ?? max), hi);
  return v.range ?? [start, Math.max(start + 1, end)];
});
const current = computed(() => {
  const at = cursor.value;
  return at == null ? [] : series.value.map((s) => ({ ...s, point: s.pts[asOf(s.pts, at, (p) => p.at)] }));
});
const mark = computed(() =>
  v.worst?.scoredNetExRebate != null && v.worst.scoredNetExRebate < 0 ? v.worst : null,
);
const showDD = computed(() => compare.value && drawdown.value);
const hasData = computed(() => series.value.some((s) => s.pts.length));
function render() {
  if (!chart || chart.isDisposed() || !host.value) return;
  const [lo, hi] = windowMs.value,
    duration = hi - lo;
  const w = host.value.clientWidth,
    h = host.value.clientHeight;
  if (!w || !h) return;
  const small = w < 510,
    full = compare.value,
    fg = v.dark ? '#a2b1bd' : '#69798f',
    line = v.dark ? '#334454' : '#e6ebef';
  const grid = { left: small ? 44 : 55, right: 23, top: 14, bottom: full ? 30 : Math.round(h * 0.335) };
  const grids = full
    ? [grid]
    : [grid, { left: grid.left, right: grid.right, top: h - grid.bottom + 21, bottom: 30 }];
  const xs = grids.map((_, j) => ({
    type: 'value',
    gridIndex: j,
    min: 0,
    max: duration,
    splitNumber: small ? 3 : 6,
    splitLine: { show: false },
    axisTick: { show: false },
    axisLine: { show: false },
    axisLabel: {
      show: full || j === 1,
      color: fg,
      fontSize: 11,
      margin: 12,
      hideOverlap: true,
      formatter: (ms: number) => {
        if (lo >= 1e11 && hi < 8.64e15) {
          const stamp = new Date(lo + ms).toISOString();
          return duration > 86400000
            ? stamp.slice(5, 16).replace('T', ' ')
            : stamp.slice(11, duration > 60000 ? 19 : 23);
        }
        return elapsed(lo + ms, duration < 10000);
      },
    },
  }));
  const ys = grids.map((_, j) => ({
    type: 'value',
    gridIndex: j,
    splitNumber: j === 1 ? 2 : 4,
    axisLabel: {
      hideOverlap: true,
      fontSize: 11,
      color: fg,
      margin: 8,
      formatter: (x: number) =>
        usd(x, Math.abs(x) >= 1 || x === 0 ? (Number.isInteger(x) ? 0 : 2) : 3, false),
    },
    splitLine: { lineStyle: { color: line, type: 'dashed' } },
    ...(j || showDD.value ? { max: 0 } : {}),
  }));
  const data = series.value.flatMap((s) => {
    if (!s.pts.length) return [];
    const pts = visible(s.pts, lo, hi, w);
    const zero: Point = { at: lo, market: '', pnlUsd: 0, drawdownUsd: 0 };
    if (!pts.length || pts[0].at >= lo) pts.unshift(zero);
    if (pts.at(-1)!.at < hi) pts.push({ ...pts.at(-1)!, at: hi });
    return grids.map((_, j) => {
      const color = j ? '#e26068' : s.color;
      return {
        type: 'line',
        step: 'end',
        data: pts.map((p) => [Math.max(0, p.at - lo), j || showDD.value ? -p.drawdownUsd : p.pnlUsd]),
        xAxisIndex: j,
        yAxisIndex: j,
        silent: true,
        showSymbol: false,
        lineStyle: { width: j ? 1.5 : 2.15, color, join: 'round' },
        itemStyle: { color },
        areaStyle: !full
          ? {
              origin: j ? 'end' : 'start',
              color: new graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: color + (j ? '55' : '43') },
                { offset: 1, color: color + (j ? '24' : '04') },
              ]),
            }
          : undefined,
      };
    });
  });
  chart.setOption({ animation: false, grid: grids, xAxis: xs, yAxis: ys, series: data }, true);
  pin.value = null;
  if (!full && !v.displayFloor && mark.value?.finalizedAt != null) {
    const at = mark.value.finalizedAt,
      points = series.value[0].pts;
    const point = points[asOf(points, at, (p) => p.at)];
    if (point)
      pin.value = [
        chart.convertToPixel({ xAxisIndex: 0 }, at - lo),
        chart.convertToPixel({ yAxisIndex: 0 }, point.pnlUsd),
      ];
  }
  cursor.value = null;
}
let startX = 0,
  startTime = 0,
  pointer = -1;
function locate(x: number) {
  const [lo, hi] = windowMs.value;
  const ms = Number(chart.convertFromPixel({ xAxisIndex: 0 }, x - host.value!.getBoundingClientRect().left));
  cursor.value = Math.max(lo, Math.min(hi, lo + ms));
  cross.value = chart.convertToPixel({ xAxisIndex: 0 }, cursor.value - lo);
}
function down(e: PointerEvent) {
  if (e.button !== 0) return;
  pointer = e.pointerId;
  host.value!.setPointerCapture(pointer);
  locate(e.clientX);
  startX = cross.value;
  startTime = cursor.value!;
}
function move(e: PointerEvent) {
  if (pointer !== -1 && pointer !== e.pointerId) return;
  locate(e.clientX);
  if (pointer !== -1 && Math.abs(startX - cross.value) > 6)
    band.value = [Math.min(startX, cross.value), Math.abs(cross.value - startX)];
}
function detail() {
  const selected = current.value.find((o) => o.i === v.index) ?? current.value[0];
  if (!selected) return;
  const row = selected.point ?? selected.pts[0];
  if (!row) return;
  const i = v.rows.findIndex((m) => m.market === row.market);
  if (i >= 0) v.detail(i);
}
function end(e: PointerEvent) {
  if (pointer !== e.pointerId) return;
  locate(e.clientX);
  if (band.value && Math.abs(startX - cross.value) > 6) {
    v.range = [Math.min(startTime, cursor.value!), Math.max(startTime, cursor.value!)];
    v.search = '';
    v.filter = 'all';
  } else detail();
  stop();
}
function stop() {
  pointer = -1;
  band.value = null;
  cursor.value = null;
}
function key(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    v.reset();
    stop();
  } else if (e.key === 'Enter') detail();
  else if (['ArrowRight', 'ArrowLeft'].includes(e.key)) {
    e.preventDefault();
    const [lo, hi] = windowMs.value,
      pts = series.value.find((s) => s.i === v.index)?.pts ?? [];
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const at = cursor.value ?? (dir === 1 ? lo : hi);
    let i = asOf(pts, at, (p) => p.at);
    if (dir > 0) i++;
    else while (i >= 0 && pts[i].at >= at) i--;
    cursor.value = Math.max(lo, Math.min(hi, pts[i]?.at ?? (dir === 1 ? hi : lo)));
    cross.value = chart.convertToPixel({ xAxisIndex: 0 }, cursor.value - lo);
  }
}
function toggle(i: number) {
  v.hidden = v.hidden.includes(i) ? v.hidden.filter((x) => x !== i) : [...v.hidden, i];
}
onMounted(() => {
  chart = init(host.value!);
  ro = new ResizeObserver(() => {
    chart.resize();
    render();
  });
  ro.observe(host.value!);
  render();
});
watch([series, windowMs, drawdown, () => v.dark], () => nextTick(render));
onBeforeUnmount(() => {
  ro.disconnect();
  chart.dispose();
});
</script>
<template>
  <section class="panel equity">
    <div class="between eqhead">
      <h2>
        {{ compare ? t('Performance', '累计收益对比') : t('P&L & drawdown', '收益与回撤') }}
        <span class="unit">USD</span>
      </h2>
      <div class="row">
        <button class="link" v-if="v.range" @click="v.reset">
          <RotateCcw :size="13" />{{ t('Reset', '全部') }}
        </button>
        <div v-if="compare" class="seg">
          <button :class="{ on: !drawdown }" @click="drawdown = false">{{ t('P&L', '收益') }}</button><button
            :class="{ on: drawdown }"
            @click="drawdown = true"
          >
            {{ t('Drawdown', '回撤') }}
          </button>
        </div>
        <div v-else class="seg">
          <button
            :class="{ on: !v.displayFloor }"
            :disabled="!v.path.risk.settled"
            @click="
              v.floor = false;
              v.reset();
            "
          >
            {{ t('Settled', '结算') }}</button><button
            :class="{ on: v.displayFloor }"
            @click="
              v.floor = true;
              v.reset();
            "
          >
            {{ t('Floor', '持仓底线') }}
          </button>
        </div>
      </div>
    </div>
    <div class="legend" v-if="compare">
      <button
        v-for="o in v.options.filter((x) => !x.issue)"
        :key="o.i"
        class="row"
        :aria-pressed="!v.hidden.includes(o.i)"
        :disabled="o.i === v.index || (!v.hidden.includes(o.i) && v.series.length <= 2)"
        :class="{ dim: v.hidden.includes(o.i) }"
        @click="toggle(o.i)"
      >
        <i
          class="tick"
          :style="{ background: v.hidden.includes(o.i) ? 'transparent' : o.color, borderColor: o.color }"
          ><Check v-if="!v.hidden.includes(o.i)" :size="12" /></i
        >{{ o.run.label }}<small v-if="v.index === o.i">{{ t('Base', '基准') }}</small></button
      ><span v-if="v.displayFloor">{{ t('Inventory floor', '持仓底线') }}</span>
    </div>
    <div class="legend" v-else>
      <span
        ><i />{{
          v.displayFloor ? t('Inventory floor', '持仓底线') : t('Cumulative net P&L', '累计净收益')
        }}</span
      ><span><i class="redLine" />{{ t('Drawdown', '回撤') }}</span>
    </div>
    <div class="plot">
      <div
        ref="host"
        class="canvas"
        tabindex="0"
        :aria-label="
          t('Drag to select, use arrows to move and Enter to inspect', '拖动框选，左右键移动，回车查看场次')
        "
        @keydown="key"
        @pointerdown="down"
        @pointermove="move"
        @pointerleave="pointer === -1 && stop()"
        @pointerup="end"
        @pointercancel="stop"
      ></div>
      <div v-if="!hasData" class="noCurve">{{ t('No economic events', '暂无可估值的事件') }}</div>
      <div v-if="pin && mark" class="lossdot" :style="{ left: pin[0] + 'px', top: pin[1] + 'px' }">
        <button
          :style="{
            transform: pin[0] > (host?.clientWidth || 400) - 84 ? 'translateX(-90%)' : 'translateX(-50%)',
          }"
          @click="v.replay(v.rows.indexOf(mark))"
          :title="mark.market"
        >
          {{ usd(mark.scoredNetExRebate) }}<ArrowUpRight :size="12" />
        </button>
      </div>
      <div v-if="band" class="brush" :style="{ left: band[0] + 'px', width: band[1] + 'px' }" />
      <div v-if="cursor != null" class="cross" :style="{ left: cross + 'px' }">
        <div class="tip" :class="{ leftTip: cross > (host?.clientWidth || 400) / 2 }">
          <strong>{{ date(cursor) }}</strong>
          <div v-for="a in current" class="between">
            <span><i :style="{ background: a.color }" />{{ a.label }}</span
            ><b>{{ usd(a.point ? (showDD ? -a.point.drawdownUsd : a.point.pnlUsd) : 0, 3) }}</b>
          </div>
          <div v-if="!compare && current[0]?.point" class="between">
            <span>{{ t('Drawdown', '回撤') }}</span><b>{{ usd(-current[0].point.drawdownUsd, 3) }}</b>
          </div>
        </div>
      </div>
    </div>
    <div class="plotfoot between">
      <template v-if="v.range"
        ><span>{{ date(v.range[0], true) }} – {{ date(v.range[1], true) }}</span
        ><b>{{ v.scope.length }} {{ t('markets', '场') }}</b></template
      >
      <template v-else
        ><span class="row"
          ><ScanLine :size="14" />{{ t('Drag to zoom · click for details', '拖动框选，点击查看单场') }}</span
        ><span>{{
          v.displayFloor ? t('Economic event', '经济事件时间') : t('Finalized', '结算时间')
        }}</span></template
      >
    </div>
  </section>
</template>
