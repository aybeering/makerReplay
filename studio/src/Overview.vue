<script setup lang="ts">
import { computed } from 'vue';
import { Info, ArrowUpRight } from '@lucide/vue';
import { useStudio } from './store';
import { usd, num, tone, pct, visible } from './metrics.mts';
import Equity from './Equity.vue';
import Spark from './Spark.vue';
const v = useStudio(),
  { t } = v;
const p = computed(() => v.path);
const range = computed(() => v.report.range ?? v.report.sensitivity?.range);
const axis = computed(() => {
  const values = v.report.paths.map((x) => x.netUsd ?? 0);
  const low = values.reduce((a, b) => Math.min(a, b), 0);
  return { low, span: values.reduce((a, b) => Math.max(a, b), 0) - low || 1 };
});
const points = computed(() => {
  const data = p.value.risk.settled?.points ?? [];
  return data.length ? visible(data, data[0].at, data.at(-1)!.at, 100) : [];
});
const activity = computed(() => {
  let count = 0;
  const step = Math.ceil(v.rows.length / 150);
  return v.rows
    .slice()
    .sort((a, b) => a.openMs - b.openMs)
    .map((m) => (count += Number(m.fills > 0)))
    .filter((_, i) => i % step === 0 || i === v.rows.length - 1);
});
</script>
<template>
  <div class="stats panel">
    <button class="stat" @click="v.modal = 'attribution'">
      <div class="row">{{ t('Net P&L', '净收益') }} <ArrowUpRight /></div>
      <strong :class="tone(p.netUsd)">{{ usd(p.netUsd) }}</strong><span
        >{{ t('Return', '收益率') }} <b :class="tone(p.netUsd)">{{ pct(p.risk.returnPct) }}</b></span
      ><Spark
        :values="points.map((x) => x.pnlUsd)"
        :color="(p.netUsd ?? 0) < 0 ? '#df5b65' : '#00a68a'"
        id="net"
      />
    </button>
    <button class="stat" @click="v.modal = 'risk'">
      <div class="row">{{ t('Max drawdown', '最大结算回撤') }} <ArrowUpRight /></div>
      <strong>{{ usd(p.risk.settled?.maxDrawdownUsd, 2, false) }}</strong><span
        >{{ t('Floor DD', '持仓底线回撤') }}
        <b class="down">{{ usd(p.risk.floor.maxDrawdownUsd, 2, false) }}</b></span
      ><Spark :values="points.map((x) => -x.drawdownUsd)" color="#e6666f" id="dd" />
    </button>
    <button class="stat" @click="v.modal = 'fills'">
      <div class="row">{{ t('Markets traded', '成交场次') }} <ArrowUpRight /></div>
      <strong
        >{{ p.tradedMarkets }}<small> / {{ v.rows.length }}</small></strong
      ><span
        >{{ t('Order fill rate', '订单有成交比例') }}
        <b>{{ pct(p.execution.anyFillRate == null ? null : p.execution.anyFillRate * 100) }}</b></span
      ><Spark :values="activity" color="#587beb" id="orders" />
    </button>
    <button class="stat" @click="v.modal = 'timing'">
      <div class="row">{{ t('Order ACK · p99', '订单回执 · p99') }} <ArrowUpRight /></div>
      <strong>{{ num(p.latencyMs.orderAck.p99) }} <small>ms</small></strong
      ><span
        >{{ t('Feed p99', '行情 p99') }} <b>{{ num(p.latencyMs.feed.p99) }} ms</b></span
      ><span class="tag">{{ p.latencyMs.orderAck.n }} {{ t('samples', '个样本') }}</span>
    </button>
  </div>
  <div class="chartgrid">
    <Equity />
    <section class="panel scenarios">
      <div class="between">
        <h2>{{ t('Execution scenarios', '执行情景') }}</h2>
        <button class="link" @click="v.modal = 'settings'">
          {{ t('Details', '假设说明') }} <Info :size="14" />
        </button>
      </div>
      <div class="scenarioHeader between">
        <span>{{ t('Assumptions', '成交假设') }}</span><span>{{ t('Net P&L', '净收益') }} · USD</span>
      </div>
      <div class="choices">
        <button
          v-for="(s, i) in v.report.paths"
          :key="s.name"
          class="scenario"
          :class="{ chosen: v.pathId === i }"
          @click="v.selectPath(i)"
          :aria-pressed="v.pathId === i"
        >
          <span :title="s.name">{{ s.name }}</span>
          <div class="track">
            <i :style="{ left: (-axis.low / axis.span) * 100 + '%' }" /><b
              v-if="s.netUsd !== null"
              :style="{
                left: ((Math.min(0, s.netUsd) - axis.low) / axis.span) * 100 + '%',
                width: (Math.abs(s.netUsd) / axis.span) * 100 + '%',
                background: s.netUsd < 0 ? 'var(--red)' : v.pathId === i ? 'var(--teal)' : 'var(--bar)',
              }"
            />
          </div>
          <b :class="tone(s.netUsd)">{{ usd(s.netUsd) }}</b>
        </button>
      </div>
      <button class="scenarioFoot between" @click="v.modal = 'quality'">
        <span>{{
          v.report.sensitivity ? t('Sensitivity', '敏感性区间') : t('Net range', '净收益区间')
        }}</span><strong>{{
          range ? usd(range.worst.netUsd) + ' ~ ' + usd(range.best.netUsd) : t('Unavailable', '暂缺')
        }}</strong>
      </button>
      <div class="summaryRows">
        <button class="between" @click="v.modal = 'attribution'">
          <span>{{ t('Directional P&L', '方向持仓损益') }}</span><b
            :class="tone(p.attribution?.directionalUsd)"
            >{{ usd(p.attribution?.directionalUsd) }}</b
          >
        </button>
        <button class="between" @click="v.modal = 'attribution'">
          <span>{{ t('Held pairs', '持有配对损益') }}</span><b :class="tone(p.attribution?.heldPairsUsd)">{{
            usd(p.attribution?.heldPairsUsd)
          }}</b>
        </button>
        <button class="between" @click="v.modal = 'attribution'">
          <span>{{ t('Fees paid', '交易及操作费用') }}</span><b>{{ usd(p.feesUsd, 4, false) }}</b>
        </button>
        <button class="between" @click="v.modal = 'quality'">
          <span>{{ t('Flagged markets', '证据不足的场次') }}</span><b :class="{ warn: p.affectedMarkets }"
            >{{ p.affectedMarkets }} / {{ v.rows.length }}</b
          >
        </button>
      </div>
    </section>
  </div>
</template>
