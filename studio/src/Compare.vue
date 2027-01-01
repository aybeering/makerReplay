<script setup lang="ts">
import { computed } from 'vue';
import { ArrowUpRight, ChevronDown, FolderPlus } from '@lucide/vue';
import { useStudio } from './store';
import { difference, tone, usd, num } from './metrics.mts';
import Equity from './Equity.vue';
const v = useStudio(),
  { t } = v;
const labels = computed(() =>
  v.zh
    ? ['增加的盈利', '新增亏损', '避免的亏损', '放弃的利润']
    : ['Extra profit', 'New losses', 'Loss saved', 'Profit forgone'],
);
const delta = computed(() => (v.peer ? difference(v.scope, v.peer.byId) : null));
const scores = computed(() =>
  v.series.slice().sort((x, y) => (y.path.netUsd ?? -Infinity) - (x.path.netUsd ?? -Infinity)),
);
const excluded = computed(() => v.options.filter((o) => o.issue));
function open(i: number) {
  v.choose(i);
  v.navigate(0);
}
</script>
<template>
  <div class="panel ranking">
    <div class="titlebar between">
      <h2>{{ t('Performance', '核心指标') }}</h2>
      <button class="link" @click="v.modal = 'input'">
        <FolderPlus :size="15" />{{ t('Add report', '添加报告') }}
      </button>
    </div>
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th>{{ t('Strategy', '策略') }}</th>
            <th>{{ t('Net P&L', '净收益') }}</th>
            <th>{{ t('Max drawdown', '最大结算回撤') }}</th>
            <th>{{ t('Floor DD', '持仓底线回撤') }}</th>
            <th>{{ t('Markets traded', '成交场次') }}</th>
            <th>{{ t('Held pairs', '持有配对') }}</th>
            <th>{{ t('Directional', '方向持仓') }}</th>
            <th>{{ t('Fees', '总费用') }}</th>
            <th>{{ t('ACK p99', '回执 p99') }}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ run, i, path: p, color } in scores" :key="i" @click="open(i)">
            <td>
              <button class="row">
                <i class="dot" :style="{ background: color }" /><b>{{ run.label }}</b
                ><span class="basePill" v-if="v.index === i">{{ t('Base', '基准') }}</span>
              </button>
            </td>
            <td :class="tone(p.netUsd)">
              <b>{{ usd(p.netUsd) }}</b>
            </td>
            <td>{{ usd(p.risk.settled?.maxDrawdownUsd, 2, false) }}</td>
            <td>{{ usd(p.risk.floor.maxDrawdownUsd, 2, false) }}</td>
            <td>{{ p.tradedMarkets }}</td>
            <td :class="tone(p.attribution?.heldPairsUsd)">{{ usd(p.attribution?.heldPairsUsd) }}</td>
            <td :class="tone(p.attribution?.directionalUsd)">{{ usd(p.attribution?.directionalUsd) }}</td>
            <td>{{ usd(p.feesUsd, 4, false) }}</td>
            <td>{{ num(p.latencyMs.orderAck.p99) }} ms</td>
            <td><ArrowUpRight :size="15" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-for="item in excluded" class="tablefoot warn">
      {{ item.run.label }} · {{ t('Excluded', '未纳入比较') }} · {{ item.issue }}
    </div>
  </div>
  <div class="chartgrid">
    <Equity />
    <section class="panel paircard" v-if="v.peer && delta">
      <div class="between">
        <h2>{{ t('Paired difference', '收益差额拆解') }}</h2>
        <span class="muted mini">{{ v.scope.length }} {{ t('markets', '场') }}</span>
      </div>
      <div class="row which">
        <b>{{ v.run.label }}</b><span class="muted">−</span
        ><label class="select"
          ><select
            :aria-label="t('Peer', '分析对象')"
            :value="v.peer.i"
            @change="v.peerId = +($event.target as HTMLSelectElement).value"
          >
            <option v-for="o in v.peers" :value="o.i">{{ o.run.label }}</option></select
          ><ChevronDown
        /></label>
      </div>
      <strong class="pairval" :class="tone(delta[4])">{{ usd(delta[4]) }}</strong>
      <div v-for="(l, i) in labels" class="pairline">
        <span>{{ l }}</span>
        <div class="pairtrack">
          <i
            :style="{
              width: (Math.abs(delta[i]) / Math.max(1e-6, ...delta.slice(0, 4).map(Math.abs))) * 100 + '%',
              background: delta[i] < 0 ? 'var(--red)' : 'var(--teal)',
            }"
          />
        </div>
        <b :class="tone(delta[i])">{{ usd(delta[i]) }}</b>
      </div>
      <p class="muted mini">
        {{
          t(
            'Matched by market ID on the same tape and execution settings. Gains and losses are split at zero before subtraction.',
            '按相同行情和执行假设匹配市场。逐场分别计算盈利与亏损部分的增减。',
          )
        }}
      </p>
    </section>
    <section class="panel paircard" v-else>
      <h2>{{ t('Choose a comparable report', '选择可比较的报告') }}</h2>
      <p>
        {{
          t(
            'Load a second run with the same tape, starting cash and execution scenario.',
            '请添加使用同一录盘、初始资金和执行情景的另一份报告。',
          )
        }}
      </p>
      <button class="btn primary" @click="v.modal = 'input'">{{ t('Open report', '打开报告') }}</button>
    </section>
  </div>
</template>
