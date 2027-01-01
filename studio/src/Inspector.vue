<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from 'reka-ui';
import { X, CirclePlay, FolderOpen } from '@lucide/vue';
import { useStudio } from './store';
import { loadReport } from './input.mts';
import { usd, num, tone, date, delay, pct } from './metrics.mts';
const v = useStudio(),
  { t } = v;
const titles = computed(() => ({
  event: t('Audit event', '审计事件'),
  market: t('Market details', '单场明细'),
  input: t('Open a local run', '打开本地回测'),
  about: t('About this run', '数据与计算口径'),
  settings: t('Execution settings', '执行假设'),
  timing: t('Latency & tail events', '延迟与尾部事件'),
  attribution: t('Profit attribution', '收益归因'),
  quality: t('Evidence & assumptions', '证据与假设'),
  risk: t('Drawdown & exposure', '回撤与敞口'),
  fills: t('Execution details', '成交明细'),
  '': '',
}));
const m = computed(() => v.rows[v.focus]),
  p = computed(() => v.path),
  e = computed(() => v.path.execution);
const metadata = computed(() => v.report.metadata);
const files = ref<File[]>([]),
  label = ref(''),
  error = ref(''),
  busy = ref(false);
async function load() {
  error.value = '';
  busy.value = true;
  try {
    if (
      new Set(files.value.map((f) => f.name)).size !== files.value.length ||
      (files.value.length > 1 &&
        files.value.some((f) => !['summary.json', 'SHA256SUMS', 'audit.ndjson'].includes(f.name)))
    )
      throw Error(t('Select one summary and its own companion files.', '请一次选择一份报告及其配套文件。'));
    const get = (name: string) => files.value.find((f) => f.name === name)?.text();
    const s = (await get('summary.json')) ?? (files.value.length === 1 ? await files.value[0].text() : '');
    if (!s) throw Error(t('Select summary.json.', '请选择 summary.json。'));
    const sums = await get('SHA256SUMS');
    const report = await loadReport(s, await get('audit.ndjson'), sums);
    v.add({
      label: label.value.trim() || report.metadata.runSha256.slice(0, 10),
      report,
      synthetic: report.metadata.strategyId === 'synthetic-demo',
      verified: sums !== undefined,
    });
    label.value = '';
    files.value = [];
  } catch (err) {
    error.value = String(err);
  } finally {
    busy.value = false;
  }
}
const measures = computed(() => {
  const r = p.value.risk,
    x = e.value,
    a = p.value.attribution,
    meta = metadata.value;
  switch (v.modal) {
    case 'about':
      return [
        [t('Engine', '引擎'), meta.engineVersion],
        [t('Strategy', '策略'), meta.strategyId],
        [t('Run ID', '回测编号'), meta.runSha256],
        [t('Tape', '行情指纹'), meta.tapeSha256],
        [t('Inputs', '输入事件'), meta.inputCount],
        [
          t('Checksums', '文件校验'),
          v.run.verified ? t('Verified', '已核对') : t('No manifest', '无校验清单'),
        ],
      ];
    case 'risk':
      return [
        [t('Max settled drawdown', '最大结算回撤'), usd(r.settled?.maxDrawdownUsd, 5, false)],
        [t('Peak drawdown %', '最大回撤率'), pct(r.settled?.maxDrawdownPct)],
        [t('Time under water', '最长回撤时间'), delay(r.settled?.longestUnderwaterMs)],
        [t('Floor drawdown', '持仓底线回撤'), usd(r.floor.maxDrawdownUsd, 5, false)],
        [t('Worst open P&L', '最差持仓损益'), usd(r.worstOpenPnlUsd, 6)],
        [t('Peak directional shares', '峰值方向敞口'), num(r.peakDirectionalShares, 6)],
        [t('Worst 5% mean', '最差 5% 场次均值'), usd(r.settled?.worstFivePercentMeanUsd, 6)],
      ];
    case 'fills':
      return [
        [t('Orders submitted', '提交订单'), x.submitted],
        [t('Filled / partial', '全部 / 部分成交'), x.filled + ' / ' + x.partial],
        [t('Maker / taker fills', '挂单 / 吃单成交笔数'), x.makerFills + ' / ' + x.takerFills],
        [t('Filled during cancellation', '撤单途中成交'), x.cancelRaceFills],
        [t('Missing replies', '未收到回执'), x.missingAcks],
        [t('Rejected locally / at venue', '本地 / 场内拒单'), x.localRejects + ' / ' + x.venueRejects],
        [t('Splits / merges', '拆仓 / 合仓次数'), x.splits + ' / ' + x.merges],
        [t('Pending orders', '仍在等待的订单'), x.pendingOrders],
      ];
    case 'attribution':
      return [
        [t('Sales', '卖出损益'), usd(a?.sellsUsd, 6)],
        [t('Merges', '合仓损益'), usd(a?.mergesUsd, 6)],
        [t('Pairs held', '持有配对'), usd(a?.heldPairsUsd, 6)],
        [t('Directional', '方向持仓'), usd(a?.directionalUsd, 6)],
        [t('Costs', '费用'), usd(a ? -a.costsUsd : null, 6)],
        [t('Net excluding rebates', '净收益（不含返佣）'), usd(p.value.netUsd, 6)],
        [t('Posted rebates', '已到账返佣'), usd(p.value.rebatesUsd, 6)],
      ];
    case 'market':
      return [
        [t('Open', '开盘'), date(m.value.openMs)],
        [t('Finalized', '结算'), m.value.finalizedAt == null ? '—' : date(m.value.finalizedAt)],
        [t('Net P&L', '净收益'), usd(m.value.scoredNetExRebate, 6)],
        [
          t('Maker / taker shares', '挂单 / 吃单份数'),
          num(m.value.makerShares, 6) + ' / ' + num(m.value.takerShares, 6),
        ],
        [t('Peak directional shares', '峰值方向敞口'), num(m.value.peakDirectionalShares, 6)],
        [t('If leg 0 wins', '若结果 0 胜出'), usd(m.value.netIfWinner[0], 6)],
        [t('If leg 1 wins', '若结果 1 胜出'), usd(m.value.netIfWinner[1], 6)],
        [t('Issues', '证据缺口'), m.value.issues.join(' · ') || '—'],
        [t('Modeled crossings', '假设穿价'), m.value.modeledCrossings.join(' · ') || '—'],
      ];
    default:
      return [];
  }
});
</script>
<template>
  <DialogRoot
    :open="!!v.modal"
    @update:open="
      (x) => {
        if (!x) v.modal = '';
      }
    "
    ><DialogPortal>
      <DialogOverlay class="overlay" /><DialogContent class="dialog">
        <div class="between">
          <DialogTitle>{{ titles[v.modal] }}</DialogTitle><DialogClose
            class="icon"
            :aria-label="t('Close', '关闭')"
            ><X
          /></DialogClose>
        </div>
        <DialogDescription class="muted"
          >{{ v.modal === 'market' ? m.market + ' · ' : '' }}{{ v.run.label }} ·
          {{ p.name }}</DialogDescription
        >
        <section class="explain">
          <div v-for="[name, value] in measures" class="between noteRow">
            <span>{{ name }}</span><b>{{ value }}</b>
          </div>
          <template v-if="v.modal === 'event'">
            <p>{{ t('Recorded fields for this simulated event', '此模拟事件记录的原始字段') }}</p>
            <pre>{{ JSON.stringify(v.audits.get(v.market.market)?.[v.eventIndex], null, 2) }}</pre>
          </template>
          <template v-if="v.modal === 'input'">
            <p>
              {{
                t(
                  'Select summary.json. Include audit.ndjson for the event timeline and SHA256SUMS to check the selected files. A full report JSON also works.',
                  '选择 summary.json。可同时选中 audit.ndjson 载入订单时间线，选中 SHA256SUMS 核对所选文件。也支持完整报告 JSON。',
                )
              }}
            </p>
            <input
              type="file"
              multiple
              aria-label="Report files"
              @change="
                files = Array.from(($event.target as HTMLInputElement).files ?? []);
                error = '';
              "
            />
            <input
              type="text"
              v-model="label"
              maxlength="54"
              :placeholder="t('Run label (optional)', '回测名称（可选）')"
            />
            <p>
              {{
                t(
                  'Added runs stay in this tab until reload. For L2 replay, attach the original tape when building Studio.',
                  '新增报告只在当前标签页保留，刷新后清除。要查看盘口，请在生成 Studio 时附上原始行情。',
                )
              }}
            </p>
            <p v-if="error" role="alert" class="down">{{ error }}</p>
            <button class="btn primary" :disabled="busy || !files.length" @click="load">
              <FolderOpen />{{ t('Open report', '打开报告') }}
            </button>
          </template>
          <template v-if="v.modal === 'about'">
            <p>
              {{
                t(
                  'Net P&L excludes rebates. The range uses whole scenarios, never a mix of individual market outcomes. Incomplete paths suppress the range.',
                  '净收益不含返佣。区间来自完整执行路径，不能拼接不同场次的最好结果。证据不完整时不显示区间。',
                )
              }}
            </p>
            <p>
              {{
                t(
                  'Chart time uses the ledger. Filtering selects finalized markets, or markets with floor events in floor mode. Headline totals always cover the entire run.',
                  '曲线按账本时间排列。框选按结算时间筛选，持仓底线模式按经济事件筛选。顶部指标始终覆盖整个回测。',
                )
              }}
            </p>
            <p>
              {{
                t(
                  'Book depth is the public display normalized to leg 0 after all updates at the cursor time. Order events retain their recorded sequence.',
                  '盘口按结果 0 归一化，取光标时刻全部更新处理完毕后的公开深度。订单事件按记录顺序展示。',
                )
              }}
            </p>
          </template>
          <template v-if="v.modal === 'market'">
            <button class="noteRow between w-full" v-for="(s, i) in v.report.paths" @click="v.selectPath(i)">
              {{ s.name
              }}<b :class="tone(s.markets[v.focus].scoredNetExRebate)">{{
                usd(s.markets[v.focus].scoredNetExRebate, 6)
              }}</b>
            </button>
            <button class="btn primary mt-4" @click="v.replay(v.focus)">
              <CirclePlay />{{ t('Inspect timeline', '查看时间线') }}
            </button>
          </template>
          <template v-if="v.modal === 'risk'"
            ><p>
              {{
                t(
                  'The floor uses the less favorable payout for each open position at every economic event. It can fall before any settlement.',
                  '持仓底线按每个经济事件计算，未结算仓位逐场取更差的结局，可能早于实际结算出现回撤。',
                )
              }}
            </p></template
          >
          <template v-if="v.modal === 'timing'">
            <p>
              {{
                t(
                  'Milliseconds. Expand to inspect retained p99 tail examples (up to ten).',
                  '单位为毫秒。展开可定位保留的 p99 尾部事件，每类最多十条。',
                )
              }}
            </p>
            <details v-for="(s, key) in p.latencyMs" v-show="s.n > 0">
              <summary>{{ key }} · n={{ s.n }} · p99 {{ num(s.p99) }}</summary>
              <p>
                p50 {{ num(s.p50) }} · p95 {{ num(s.p95) }} · max {{ num(s.max) }} · ≥ p99
                {{ s.countAtOrAboveP99 }}
              </p>
              <button
                v-for="event in s.tail"
                class="between noteRow w-full"
                @click="
                  v.replay(
                    v.rows.findIndex((x) => x.market === event.market),
                    event.at,
                  )
                "
              >
                <span>{{ event.market }} · {{ event.id }}</span
                ><b>{{ delay(event.value) }}</b>
              </button>
            </details>
          </template>
          <template v-if="v.modal === 'settings'"
            ><p>
              {{
                metadata.scenariosSource === 'illustrative'
                  ? t(
                      'Illustrative scenario, not calibrated to live fills.',
                      '示例执行参数，未按实盘成交校准。',
                    )
                  : t('Custom scenario', '自定义执行情景')
              }}
            </p>
            <pre>{{ JSON.stringify(p.settings, null, 2) }}</pre>
          </template>
          <template v-if="v.modal === 'quality'">
            <p>
              {{
                v.report.sensitivity
                  ? t(
                      'Sensitivity only. Values compare through-volume minus same-price.',
                      '仅作敏感性分析。差额按穿价量减去仅同价计算。',
                    )
                  : t(
                      'At least two complete paths are required for a range.',
                      '至少需要两个完整情景才能给出区间。',
                    )
              }}
            </p>
            <div class="between noteRow" v-for="pair in v.report.sensitivity?.pairs">
              {{ pair.name }}<b>{{ usd(pair.differenceUsd, 6) }}</b>
            </div>
            <button class="between noteRow w-full" v-for="(r, i) in v.report.paths" @click="v.selectPath(i)">
              {{ r.name }}<b>{{ r.status }} · {{ usd(r.netUsd, 6) }}</b>
            </button>
            <button
              class="between noteRow w-full"
              v-for="row in v.rows.filter((r) => r.issues.length || r.modeledCrossings.length)"
              @click="v.detail(v.rows.indexOf(row))"
            >
              {{ row.market }}<span>{{ [...row.issues, ...row.modeledCrossings].join(', ') }}</span>
            </button>
          </template>
        </section>
      </DialogContent></DialogPortal
    ></DialogRoot
  >
</template>
