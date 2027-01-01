<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Frame, Print } from './schema.mts';

type Marker = { t: number; title: string; highlight: boolean };
type Area = { left: number; right: number; top: number; floor: number; volume: number; bottom: number };
type Point = { x: number; y: number };
type Context = CanvasRenderingContext2D;

const props = defineProps<{
  frames: readonly Frame[];
  prints: readonly Print[];
  events: readonly Marker[];
  time: number;
  span: number;
  duration: number;
  local: boolean;
  zh: boolean;
  dark: boolean;
}>();
const emit = defineEmits<{ seek: [ms: number] }>();
const canvas = ref<HTMLCanvasElement>();
const mono = 'ui-monospace, "SF Mono", Menlo, monospace';
const sans = 'system-ui, "PingFang SC", sans-serif';
const bidColor = '#009b83',
  askColor = '#e15a62';
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const pad = (n: number) => String(n).padStart(2, '0');
const cents = (p?: number) => (p === undefined ? '—' : Number((p * 100).toFixed(2)) + '¢');
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

// All time values are elapsed milliseconds, including sub-millisecond observations.
function clock(t: number, precision = 3) {
  const seconds = Math.floor(t / 1000);
  const hours = Math.floor(seconds / 3600);
  const prefix = hours ? hours + ':' : '';
  const fraction = String(Math.floor(t * 1000) % 1_000_000).padStart(6, '0');
  return (
    prefix +
    pad(Math.floor(seconds / 60) % 60) +
    ':' +
    pad(seconds % 60) +
    (precision ? '.' + fraction.slice(0, precision) : '')
  );
}

function timeStep(ms: number) {
  const steps = [
    0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 15000,
    30000, 60000, 120000, 300000, 600000, 900000, 1800000, 3600000, 7200000, 14400000, 21600000, 43200000,
  ];
  return steps.find((d) => d >= ms) ?? Math.ceil(ms / 86400000) * 86400000;
}

// Return the last frame at or before t. A gap remains empty until a snapshot arrives.
function asOf(t: number) {
  let a = 0,
    b = props.frames.length;
  while (a < b) {
    const m = Math.floor((a + b) / 2);
    if (props.frames[m][0] <= t) a = m + 1;
    else b = m;
  }
  return a - 1;
}

let start = 0,
  stop = props.duration;
let area: Area;
let mouse: Point | null = null,
  drag: number | null = null;
let hits: { left: number; right: number; t: number }[] = [];
let observer: ResizeObserver,
  scheduled = 0;
let backing: HTMLCanvasElement;
let layer: ReturnType<typeof paintLayer> | undefined;
const xAt = (t: number) => area.left + ((t - start) / (stop - start)) * (area.right - area.left);
const atX = (x: number) => start + clamp((x - area.left) / (area.right - area.left), 0, 1) * (stop - start);

function request() {
  if (!scheduled) scheduled = requestAnimationFrame(draw);
}
function invalidate() {
  layer = undefined;
  request();
}
function position(reset = false) {
  const { time, duration } = props;
  const span = Math.min(props.span > 0 ? props.span : duration, duration);
  const nearEdge =
    (time < start + span * 0.09 && start > 0) || (time > stop - span * 0.09 && stop < duration);
  if (reset || (drag === null && nearEdge)) {
    start = clamp(time - span * 0.38, 0, duration - span);
    stop = start + span;
    invalidate();
  } else request();
}

watch(
  () => [props.frames, props.span, props.duration],
  () => {
    mouse = null;
    position(true);
  },
);
watch(
  () => props.time,
  () => position(),
);
watch(() => [props.dark, props.local, props.events, props.prints, props.zh], invalidate);
onMounted(() => {
  backing = document.createElement('canvas');
  observer = new ResizeObserver(invalidate);
  observer.observe(canvas.value!);
  position(true);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  cancelAnimationFrame(scheduled);
});

function painter(ctx: Context) {
  function line(x: number, y: number, toX: number, toY: number, color: string, width = 1) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(toX, toY);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  function box(x: number, y: number, width: number, height: number, color: string) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 4);
    ctx.fillStyle = color;
    ctx.fill();
  }
  function text(s: string, x: number, y: number, color: string, align: CanvasTextAlign = 'center') {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(s, x, y);
  }
  return { line, box, text };
}

function priceScale(first: number, last: number) {
  let low = 100,
    high = 0;
  for (let i = first; i <= last; i++) {
    for (const side of [1, 2] as const) {
      const price = props.frames[i][side][0]?.[0];
      if (price === undefined) continue;
      low = Math.min(low, price * 100);
      high = Math.max(high, price * 100);
    }
  }
  if (high < low) {
    low = 0;
    high = 100;
  }
  const step =
    [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25].find((s) => s * 5 >= high - low - 1e-8) ?? 25;
  const lo = Math.max(0, Math.floor(low / step - 0.22) * step);
  const hi = Math.min(100, Math.ceil(high / step + 0.22) * step);
  const yAt = (price: number) => area.floor - ((price * 100 - lo) / (hi - lo)) * (area.floor - area.top);
  return { lo, hi, step, yAt };
}

function drawVolume(ctx: Context) {
  const { left, right, volume, bottom } = area;
  const count = Math.max(1, Math.floor((right - left) / 4));
  const width = (right - left) / count;
  const bins = Array.from({ length: count }, () => [0, 0]);
  const bucket = (t: number) => clamp(Math.floor(((t - start) / (stop - start)) * count), 0, count - 1);
  // Public prints can arrive out of order. Bin by the selected clock independently.
  for (const p of props.prints) {
    const t = p[props.local ? 1 : 0];
    if (t >= start && t <= stop) bins[bucket(t)][p[2] === 'BUY' ? 0 : 1] += p[4];
  }
  const max = bins.reduce((n, [a, b]) => Math.max(n, a + b), 0);
  ctx.globalAlpha = 0.74;
  bins.forEach((levels, i) => {
    let y = bottom;
    levels.forEach((n, j) => {
      if (!n) return;
      const bar = (n / max) * (bottom - volume);
      ctx.fillStyle = j === 0 ? bidColor : askColor;
      ctx.fillRect(left + i * width + 0.5, y - bar, width - 1, bar);
      y -= bar;
    });
  });
  ctx.globalAlpha = 1;
  return { max, volumeAt: (t: number) => bins[bucket(t)][0] + bins[bucket(t)][1] };
}

// Rebuild only when the viewport or data change. Playback and hover use the cached bitmap.
function paintLayer(ctx: Context, w: number, h: number) {
  const { frames, dark, events } = props;
  const { line, text } = painter(ctx);
  const muted = dark ? '#a7b8ce' : '#62758b',
    grid = dark ? '#314055' : '#dce4ed';
  const top = 35,
    bottom = h - 29,
    volume = bottom - Math.round(h * 0.16);
  const floor = volume - 17,
    left = 51,
    right = Math.max(left + 8, w - 15);
  area = { top, bottom, volume, floor, left, right };
  const first = Math.max(0, asOf(start)),
    last = asOf(stop);
  const { lo, hi, step, yAt } = priceScale(first, last);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '11px ' + mono;
  ctx.setLineDash([3, 4]);
  for (let p = lo; p <= hi + 1e-8; p += step) {
    const y = yAt(p / 100);
    line(left, y, right, y, grid);
    text(cents(p / 100), left - 7, y, muted, 'right');
  }
  const span = stop - start;
  const dx = timeStep((span / (right - left)) * (span < 10000 ? 104 : 79));
  const ticks: { x: number; label: string }[] = [];
  for (let i = Math.ceil(start / dx); i <= Math.floor(stop / dx); i++) {
    const x = xAt(i * dx);
    line(x, top, x, bottom, grid);
    ticks.push({ x, label: clock(i * dx, dx < 1 ? 6 : dx < 1000 ? 3 : 0) });
  }
  ctx.setLineDash([]);
  line(left, volume - 5, right, volume - 5, grid);
  line(left, bottom, right, bottom, grid);
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 3, right - left, bottom - top + 3);
  ctx.clip();
  for (let i = first; i <= last; i++) {
    if (frames[i][1].length || frames[i][2].length) continue;
    const x = Math.max(left, xAt(frames[i][0]));
    const to = Math.min(right, xAt(frames[i + 1]?.[0] ?? stop));
    ctx.fillStyle = dark ? '#e6af4e26' : '#d391171c';
    ctx.fillRect(x, top, to - x, bottom - top);
  }
  for (const side of [2, 1] as const) {
    let drawn = false;
    ctx.beginPath();
    for (let i = first; i <= last; i++) {
      const p = frames[i][side][0]?.[0];
      if (p === undefined) {
        drawn = false;
        continue;
      }
      const x = Math.max(left, xAt(frames[i][0])),
        y = yAt(p);
      if (drawn) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      ctx.lineTo(Math.min(right, xAt(frames[i + 1]?.[0] ?? stop)), y);
      drawn = true;
    }
    ctx.lineWidth = w < 485 ? 1.35 : 1.6;
    ctx.strokeStyle = side === 1 ? bidColor : askColor;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  const { max, volumeAt } = drawVolume(ctx);
  ctx.restore();
  ctx.font = '10px ' + mono;
  const peak = max >= 1000 ? Number((max / 1000).toFixed(1)) + 'k' : String(Math.ceil(max));
  text(peak, left - 7, volume + 3, muted, 'right');
  ctx.font = '11px ' + sans;
  text(props.zh ? '份' : 'Shares', left - 7, bottom - 5, muted, 'right');

  const clusters: Marker[][] = [];
  const ordered = events.filter((e) => e.t >= start && e.t <= stop).sort((a, b) => a.t - b.t);
  for (const e of ordered) {
    const group = clusters.at(-1);
    if (group && xAt(e.t) - xAt(group[0].t) < (w < 485 ? 75 : 100)) group.push(e);
    else clusters.push([e]);
  }
  const markers = clusters.map((group) => {
    const highlighted = group.filter((e) => e.highlight);
    return { count: group.length, choices: highlighted.length ? highlighted : group };
  });
  return { muted, ticks, yAt, volumeAt, markers };
}

function nearestMarker(group: Marker[], time: number) {
  let a = 0,
    b = group.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (group[mid].t < time) a = mid + 1;
    else b = mid;
  }
  if (a === 0) return group[0];
  if (a === group.length || time - group[a - 1].t <= group[a].t - time) return group[a - 1];
  return group[a];
}

function draw() {
  scheduled = 0;
  const el = canvas.value,
    ctx = el?.getContext('2d');
  if (!el || !ctx || !(props.duration > 0) || !(stop > start)) return;
  const { time, dark, frames, zh } = props;
  const w = el.clientWidth,
    h = el.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(2.5, window.devicePixelRatio || 1);
  if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) {
    el.width = backing.width = Math.round(w * ratio);
    el.height = backing.height = Math.round(h * ratio);
    layer = undefined;
  }
  if (!layer) {
    const bg = backing.getContext('2d');
    if (!bg) return;
    bg.setTransform(ratio, 0, 0, ratio, 0, 0);
    layer = paintLayer(bg, w, h);
  }
  const { yAt, ticks, muted, markers, volumeAt } = layer;
  const { left, right, top, bottom, floor } = area;
  const { line, text, box } = painter(ctx);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(backing, 0, 0, w, h);
  const mark = clamp(xAt(time), left, right);
  const cursor = dark ? '#93b8ff' : '#254679';
  const bg = dark ? '#141f30' : '#ffffff';
  const eventColor = dark ? '#9cafff' : '#5367d6';
  ctx.fillStyle = dark ? 'rgba(77,106,152,.14)' : 'rgba(96,124,167,.08)';
  ctx.fillRect(mark, top - 3, right - mark, bottom - top + 3);
  hits = [];
  ctx.font = '500 11px ' + sans;
  let previous = -8;
  for (const { count, choices } of markers) {
    const e = nearestMarker(choices, time);
    const x = xAt(e.t),
      color = e.highlight ? eventColor : muted;
    const title = ctx.measureText(e.title).width > 75 ? e.title.slice(0, zh ? 5 : 10) + '…' : e.title;
    const label = title + (count > 1 ? ' +' + (count - 1) : '');
    const width = Math.ceil(ctx.measureText(label).width) + 14;
    const lx = clamp(x - width / 2, 2, w - width - 1);
    ctx.setLineDash([3, 4]);
    line(x, 25, x, floor, e.highlight ? eventColor + '9f' : muted + '60');
    ctx.setLineDash([]);
    ctx.fillStyle = e.t > time ? bg : color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(x, 28, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (lx < previous + 4) continue;
    const active = e.highlight && e.t <= time;
    box(lx, 2, width, 20, active ? (dark ? '#425596' : '#5267da') : color + '16');
    text(label, lx + width / 2, 12.5, active ? '#fff' : color);
    previous = lx + width;
    hits.push({ left: lx, right: previous, t: e.t });
  }
  const dots = (t: number, x: number, r: number) => {
    const snap = frames[asOf(t)];
    for (const side of [1, 2] as const) {
      const p = snap?.[side][0]?.[0];
      if (p === undefined) continue;
      ctx.beginPath();
      ctx.arc(x, yAt(p), r, 0, Math.PI * 2);
      ctx.fillStyle = side === 1 ? bidColor : askColor;
      ctx.fill();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = bg;
      ctx.stroke();
    }
  };
  line(mark, 31, mark, bottom, cursor, 1.5);
  dots(time, mark, 3.5);
  const stamp = clock(time, stop - start < 100 ? 6 : 3);
  ctx.font = '600 11px ' + mono;
  const stampWidth = ctx.measureText(stamp).width + 14;
  const stampLeft = clamp(mark - stampWidth / 2, 0, w - stampWidth);
  box(stampLeft, bottom + 5, stampWidth, 21, dark ? '#355887' : '#193763');
  text(stamp, stampLeft + stampWidth / 2, bottom + 16, '#fff');
  ctx.font = '11px ' + mono;
  previous = -8;
  for (const tick of ticks) {
    const half = ctx.measureText(tick.label).width / 2;
    const center = clamp(tick.x, half + 1, w - half - 1);
    if (center - half <= previous + 4) continue;
    if (center + half + 6 < stampLeft || center - half - 6 > stampLeft + stampWidth) {
      text(tick.label, center, bottom + 16, muted);
      previous = center + half;
    }
  }
  if (mouse && mouse.x >= left && mouse.x <= right && mouse.y > 28 && mouse.y < bottom && drag === null) {
    const t = atX(mouse.x),
      x = xAt(t),
      snap = frames[asOf(t)];
    ctx.setLineDash([3, 3]);
    line(x, top, x, bottom, muted);
    ctx.setLineDash([]);
    dots(t, x, 3);
    const width = Math.min(172, w - 8);
    const tx = clamp(x + width + 12 > w ? x - width - 10 : x + 10, 2, w - width - 2);
    const ty = mouse.y > h * 0.5 ? top + 6 : floor - 63;
    box(tx, ty, width, 58, dark ? '#334561f7' : '#172c48f2');
    ctx.font = '600 11px ' + mono;
    text(clock(t, stop - start < 100 ? 6 : 3), tx + 10, ty + 13, '#fff', 'left');
    ctx.font = '11px ' + sans;
    const bid = snap?.[1][0]?.[0],
      ask = snap?.[2][0]?.[0];
    if (bid === undefined && ask === undefined) {
      text(zh ? '暂无深度' : 'No depth', tx + 10, ty + 30, '#f9d494', 'left');
    } else {
      text((zh ? '买 ' : 'Bid ') + cents(bid), tx + 10, ty + 30, '#78ead6', 'left');
      text((zh ? '卖 ' : 'Ask ') + cents(ask), tx + 87, ty + 30, '#ffadb1', 'left');
    }
    const q = quantity.format(volumeAt(t));
    text(zh ? '本柱成交 ' + q + ' 份' : 'Bar volume ' + q, tx + 10, ty + 46, '#dde8f6', 'left');
  }
}

function pointer(e: PointerEvent) {
  if (!layer) return;
  const rect = canvas.value!.getBoundingClientRect();
  mouse = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  if (drag === e.pointerId) {
    const { x, y } = mouse;
    const marker = y <= 26 && y >= 0 ? hits.find((m) => x >= m.left && x <= m.right) : undefined;
    emit('seek', marker?.t ?? atX(x));
  }
  request();
}
function down(e: PointerEvent) {
  if (e.button !== 0 || !e.isPrimary) return;
  drag = e.pointerId;
  canvas.value!.setPointerCapture(e.pointerId);
  pointer(e);
}
function clear() {
  mouse = null;
  request();
}
function up(e: PointerEvent) {
  if (drag !== e.pointerId) return;
  drag = null;
  clear();
}
function key(e: KeyboardEvent) {
  const span = stop - start;
  const jump = Math.min(span / 100, 250) * (e.shiftKey ? 10 : 1);
  const times: Record<string, number> = {
    ArrowLeft: props.time - jump,
    ArrowRight: props.time + jump,
    Home: 0,
    End: props.duration,
  };
  if (Object.hasOwn(times, e.key)) {
    e.preventDefault();
    emit('seek', clamp(times[e.key], 0, props.duration));
  }
}
</script>

<template>
  <canvas
    ref="canvas"
    class="tape-canvas"
    role="slider"
    tabindex="0"
    :aria-label="zh ? '盘口回放时间，左右方向键调整时间' : 'Replay time, adjust with left and right arrows'"
    :aria-valuemin="0"
    :aria-valuemax="duration"
    :aria-valuenow="time"
    :aria-valuetext="clock(time)"
    @pointerdown="down"
    @pointermove="pointer"
    @pointerup="up"
    @pointercancel="up"
    @lostpointercapture="up"
    @pointerleave="clear"
    @keydown="key"
  />
</template>

<style scoped>
.tape-canvas {
  display: block;
  width: 100%;
  height: 100%;
  cursor: crosshair;
  touch-action: pan-y;
  user-select: none;
}
.tape-canvas:focus-visible {
  outline: 2px solid #526bef;
  outline-offset: 2px;
  border-radius: 4px;
}
</style>
