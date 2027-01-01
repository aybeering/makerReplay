<script setup lang="ts">
import { computed } from 'vue';
import {
  ChartNoAxesCombined,
  ChartCandlestick,
  GitCompareArrows,
  Moon,
  Sun,
  Database,
  CircleHelp,
  ChevronDown,
  Layers,
  SlidersHorizontal,
  FolderOpen,
  Clock3,
} from '@lucide/vue';
import { useStudio } from './store';
import { date, usd } from './metrics.mts';
import Overview from './Overview.vue';
import Compare from './Compare.vue';
import Replay from './Replay.vue';
import Markets from './Markets.vue';
import Inspector from './Inspector.vue';
const v = useStudio(),
  { t } = v;
const names = computed(() => [
  t('Overview', '策略总览'),
  t('Compare', '多策略对比'),
  t('Replay', '盘口回放'),
]);
const icons = [ChartNoAxesCombined, GitCompareArrows, ChartCandlestick];
const period = computed(() => {
  let lo = Infinity,
    hi = -Infinity;
  for (const m of v.rows) {
    lo = Math.min(lo, m.openMs);
    hi = Math.max(hi, m.endMs);
  }
  return date(lo, true) + ' – ' + date(hi, true) + (lo >= 1e11 ? ' UTC' : '');
});
</script>
<template>
  <header class="top">
    <div class="shell topinner">
      <button class="brand" @click="v.navigate(0)">
        <svg width="31" height="28" viewBox="0 0 34 28" aria-hidden="true">
          <path fill="#0eb697" d="M7 4H14L7 24H0Z" />
          <path fill="#079c84" d="M17 4H24L17 24H10Z" />
          <path fill="#067866" d="M27 4H34L27 24H20Z" /></svg
        >makerReplay
      </button>
      <nav>
        <button
          v-for="(label, i) in names"
          :key="i"
          :aria-current="v.page === i ? 'page' : undefined"
          :class="{ active: v.page === i }"
          @click="v.navigate(i)"
        >
          <component :is="icons[i]" :size="17" />{{ label }}
        </button>
      </nav>
      <div class="tools">
        <button class="source" @click="v.modal = 'input'">
          <FolderOpen :size="16" />{{ t('Open report', '打开报告') }}
        </button>
        <button class="icon phone" :aria-label="t('Open report', '打开报告')" @click="v.modal = 'input'">
          <FolderOpen />
        </button>
        <span class="vline" /><button class="icon language" @click="v.zh = !v.zh">
          {{ v.zh ? 'EN' : '中文' }}
        </button>
        <button class="icon" :aria-label="t('About this run', '报告说明')" @click="v.modal = 'about'">
          <CircleHelp />
        </button>
        <button class="icon" :aria-label="t('Toggle theme', '切换主题')" @click="v.dark = !v.dark">
          <Sun v-if="v.dark" /><Moon v-else />
        </button>
      </div>
    </div>
  </header>
  <main class="shell">
    <div class="heading">
      <div>
        <div class="row headingTitle">
          <h1>{{ v.page === 2 ? t('Market replay', '单场盘口回放') : names[v.page] }}</h1>
          <button class="badge" @click="v.modal = 'about'">
            <i />{{ v.run.synthetic ? t('Synthetic demo', '合成演示') : t('Local report', '本地报告') }}
          </button>
        </div>
        <div class="meta">
          <Clock3 :size="14" />{{ v.page === 2 ? date(v.market.openMs) : period }}<em />{{
            v.page === 2 ? v.market.market : v.rows.length + t(' markets', ' 场')
          }}<em />{{ t('Capital', '本金') }} {{ usd(v.report.metadata.openingCashUsd, 2, false) }}
        </div>
      </div>
      <div class="controls">
        <label v-if="v.page === 2" class="select"
          ><select
            :aria-label="t('Market', '场次')"
            :value="v.marketId"
            @change="v.replay(+($event.target as HTMLSelectElement).value)"
          >
            <option v-for="(m, i) in v.rows" :value="i">{{ m.market }}</option></select
          ><ChevronDown
        /></label>
        <label class="select"
          ><Layers /><select
            :aria-label="t('Run', '策略')"
            :value="v.index"
            @change="v.choose(+($event.target as HTMLSelectElement).value)"
          >
            <option v-for="(r, i) in v.runs" :value="i">
              {{ v.page === 1 ? t('Base · ', '基准 · ') : '' }}{{ r.label }}
            </option></select
          ><ChevronDown
        /></label>
        <label class="select"
          ><SlidersHorizontal /><select
            :aria-label="t('Scenario', '执行情景')"
            :value="v.pathId"
            @change="v.selectPath(+($event.target as HTMLSelectElement).value)"
          >
            <option v-for="(p, i) in v.report.paths" :value="i">{{ p.name }}</option></select
          ><ChevronDown
        /></label>
        <button v-if="v.page === 0" class="btn primary" @click="v.navigate(1)">
          <GitCompareArrows />{{ t('Compare runs', '对比策略') }}
        </button>
      </div>
    </div>
    <button
      v-if="v.report.sensitivity || v.path.netUsd == null || v.path.status === 'inactive'"
      class="notice"
      @click="v.modal = 'quality'"
    >
      {{
        v.path.netUsd == null
          ? t(
              'Incomplete evidence. Net P&L is unavailable. Inspect issues.',
              '证据不完整，暂不计算净收益。查看原因。',
            )
          : v.report.sensitivity
            ? t('Crossing sensitivity only · no primary range', '穿价敏感性分析 · 不计入常规区间')
            : t('Inactive · no fills or completed operations', '无成交或已完成的链上操作')
      }}
    </button>
    <Replay v-if="v.page === 2" />
    <template v-else>
      <Overview v-if="!v.page" /><Compare v-else />
      <Markets :key="v.page" />
    </template>
    <footer>
      <div class="row">
        <Database :size="13" />makerReplay {{ v.report.metadata.engineVersion }} <em /> USD <em />{{
          t('Offline', '离线')
        }}
      </div>
      <button @click="v.modal = 'about'">{{ t('Data & assumptions', '数据与计算口径') }}</button>
    </footer>
  </main>
  <Inspector />
</template>
