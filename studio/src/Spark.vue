<script setup lang="ts">
import { computed } from 'vue';
const props = defineProps<{ values: number[]; color: string; id: string }>();
const path = computed(() => {
  const v = props.values.length === 1 ? [0, ...props.values] : props.values;
  const lo = v.reduce((a, b) => Math.min(a, b), 0),
    hi = v.reduce((a, b) => Math.max(a, b), 0),
    s = hi - lo || 1;
  return v
    .map(
      (n, i) =>
        (i ? 'L' : 'M') +
        ((i / (v.length - 1)) * 100).toFixed(2) +
        ' ' +
        (32 - (30 * (n - lo)) / s).toFixed(2),
    )
    .join(' ');
});
</script>
<template>
  <svg v-if="path" class="spark" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient :id="id" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" :stop-color="color" stop-opacity=".20" />
        <stop offset="100%" :stop-color="color" stop-opacity=".01" />
      </linearGradient>
    </defs>
    <path :d="path + ' L100 36 L0 36Z'" :fill="'url(#' + id + ')'" />
    <path
      :d="path"
      :stroke="color"
      stroke-linejoin="round"
      vector-effect="non-scaling-stroke"
      stroke-width="1.5"
      fill="none"
    />
  </svg>
</template>
