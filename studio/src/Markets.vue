<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { Search, Download, ArrowUpDown, ArrowUp, ArrowDown, CirclePlay, ChevronRight, X } from '@lucide/vue';
import { getCoreRowModel, getSortedRowModel, useVueTable, type SortingState } from '@tanstack/vue-table';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { useStudio } from './store';
import { usd, date, tone, num, csv } from './metrics.mts';
const v = useStudio(),
  { t } = v;
const cmp = computed(() => v.page === 1);
const sorting = ref<SortingState>([{ id: 'net', desc: false }]);
const labels = computed(() => ({
  all: t('All', '全部'),
  traded: t('Traded', '已成交'),
  loss: t('Loss', '亏损'),
  depth: t('With L2', '有盘口'),
  issues: t('Flagged', '异常'),
}));
type Field = string | number | null;
type Row = { i: number; market: string; [key: string]: Field };
const cols = computed(() => {
  const pairs = [
    ['market', t('Market', '市场')],
    ['start', t('Open', '开盘时间')],
  ];
  if (!cmp.value)
    pairs.push(
      ['fills', t('Fills', '成交笔数')],
      ['maker', t('Maker shares', '挂单份额')],
      ['taker', t('Taker shares', '吃单份额')],
    );
  pairs.push(['net', cmp.value ? v.run.label : t('Net P&L', '净收益')]);
  if (cmp.value) {
    for (const o of v.peers) pairs.push(['peer' + o.i, o.run.label]);
  } else pairs.push(['floor', t('Worst open', '最差持仓损益')], ['fees', t('Fees', '费用')]);
  return pairs.map(([id, header]) => ({
    id,
    header,
    accessorFn: (row: Row) => row[id] ?? undefined,
    sortUndefined: 'last' as const,
  }));
});
const data = computed(() => {
  const query = v.search.trim().toLowerCase(),
    allowed = new Set(v.scope);
  const rows: Row[] = [];
  v.rows.forEach((m, i) => {
    if (!allowed.has(m) || (query && !(m.market + ' ' + date(m.openMs)).toLowerCase().includes(query)))
      return;
    const net = m.scoredNetExRebate;
    if (
      (v.filter === 'traded' && !m.fills) ||
      (v.filter === 'loss' && (net == null || net >= 0)) ||
      (v.filter === 'issues' && !m.issues.length) ||
      (v.filter === 'depth' && !v.sources.has(m.market))
    )
      return;
    const row: Row = {
      i,
      market: m.market,
      start: m.openMs,
      fills: m.fills,
      maker: m.makerShares,
      taker: m.takerShares,
      net,
      floor: m.worstOpenPnlUsd,
      fees: m.fees,
    };
    if (cmp.value)
      for (const o of v.peers) row['peer' + o.i] = o.byId.get(m.market)?.scoredNetExRebate ?? null;
    rows.push(row);
  });
  return rows;
});
const table = useVueTable({
  get data() {
    return data.value;
  },
  get columns() {
    return cols.value;
  },
  getCoreRowModel: getCoreRowModel(),
  getSortedRowModel: getSortedRowModel(),
  state: {
    get sorting() {
      return sorting.value;
    },
  },
  enableSortingRemoval: false,
  onSortingChange: (fn) => (sorting.value = typeof fn === 'function' ? fn(sorting.value) : fn),
});
const rows = computed(() => table.getRowModel().rows);
const host = ref<HTMLDivElement>();
const virtual = useVirtualizer(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => host.value ?? null,
    estimateSize: () => 46,
    overscan: 6,
  })),
);
const list = computed(() => virtual.value.getVirtualItems().filter((o) => o.index < rows.value.length));
watch([data, sorting], () => host.value?.scrollTo(0, 0));
watch(cols, () => {
  if (!cols.value.some((c) => c.id === sorting.value[0]?.id)) sorting.value = [{ id: 'net', desc: false }];
});
function save() {
  const result = csv([
    ['scenario', ...cols.value.map((c) => (c.id === 'start' ? 'openMs' : c.header))],
    ...rows.value.map(({ original: r }) => [v.path.name, ...cols.value.map((c) => r[c.id])]),
  ]);
  const a = document.createElement('a');
  a.download = 'markets-' + v.report.metadata.runSha256.slice(0, 10) + '.csv';
  a.href = URL.createObjectURL(new Blob([result], { type: 'text/csv;charset=utf-8' }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const cash = (id: string) => id === 'net' || id === 'floor' || id.startsWith('peer');
</script>
<template>
  <section class="panel market" id="markets">
    <div class="between titlebar">
      <div class="row">
        <h2>{{ t('Markets', '逐场明细') }}</h2>
        <span class="count">{{ rows.length }}</span>
        <div class="seg tabs">
          <button v-for="(label, key) in labels" :class="{ on: v.filter === key }" @click="v.filter = key">
            {{ label }}
          </button>
        </div>
      </div>
      <div class="row query">
        <label
          ><Search :size="15" /><input
            v-model="v.search"
            :aria-label="t('Search markets', '搜索市场')"
            :placeholder="t('Market or time', '市场或时间')" /><button
            v-if="v.search"
            class="tinyX"
            @click="v.search = ''"
            :aria-label="t('Clear', '清空')"
          >
            <X :size="13" /></button></label
        ><button class="btn" @click="save" :disabled="!rows.length">
          <Download />{{ t('Export CSV', '导出 CSV') }}
        </button>
      </div>
    </div>
    <div class="scroll rows" ref="host">
      <table>
        <thead>
          <tr>
            <th v-for="h in table.getHeaderGroups()[0].headers" :key="h.id">
              <button @click="h.column.toggleSorting()">
                {{ h.column.columnDef.header }}
                <component
                  :is="
                    h.column.getIsSorted() === 'desc'
                      ? ArrowDown
                      : h.column.getIsSorted() === 'asc'
                        ? ArrowUp
                        : ArrowUpDown
                  "
                  :size="12"
                  :class="{ accent: h.column.getIsSorted() }"
                />
              </button>
            </th>
            <th>{{ t('Inspect', '操作') }}</th>
          </tr>
        </thead>
        <tbody v-if="list.length">
          <tr aria-hidden="true" v-if="list[0].start > 0" :style="{ height: list[0].start + 'px' }"></tr>
          <template v-for="vi in list" :key="vi.index"
            ><tr v-for="r in [rows[vi.index].original]" @click="v.detail(r.i)" class="marketrow">
              <td v-for="c in cols" :class="cash(c.id) ? tone(r[c.id] as number | null) : ''">
                <button v-if="c.id === 'market'" class="row marketstart" :title="r.market">
                  <span>{{ r.market }}</span><ChevronRight :size="13" />
                </button>
                <span v-else-if="c.id === 'start'">{{ date(+r.start!, true) }}</span>
                <b v-else-if="c.id === 'net'">{{ usd(r.net as number | null, 4) }}</b><span v-else>{{
                  cash(c.id) || c.id === 'fees'
                    ? usd(r[c.id] as number | null, 4, c.id !== 'fees')
                    : num(r[c.id] as number, 4)
                }}</span>
              </td>
              <td>
                <button
                  v-if="v.sources.has(r.market) || v.audits.has(r.market)"
                  class="action"
                  @click.stop="v.replay(r.i)"
                >
                  <CirclePlay :size="15" />{{
                    v.sources.has(r.market) ? t('Replay', '回放') : t('Events', '事件')
                  }}</button
                ><button v-else class="mini muted">
                  {{ t('Details', '明细') }} <ChevronRight :size="13" />
                </button>
              </td></tr
          ></template>
          <tr
            aria-hidden="true"
            :style="{ height: Math.max(0, virtual.getTotalSize() - list[list.length - 1].end) + 'px' }"
          ></tr>
        </tbody>
      </table>
      <div v-if="!rows.length" class="empty">
        {{ t('No matching markets', '没有匹配的场次') }}
        <button class="link" @click="v.reset()">{{ t('Reset', '重置筛选') }}</button>
      </div>
    </div>
    <div class="tablefoot">
      {{
        v.range
          ? t('Filtered by the chart window of the selected base run.', '按所选基准的图表时间窗口筛选。')
          : t('Net P&L excludes rebates.', '净收益不含返佣。')
      }}
      {{ t('Market depth available for', '附带盘口的市场数') }} {{ v.sources.size }} / {{ v.rows.length }}
    </div>
  </section>
</template>
