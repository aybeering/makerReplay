import type { MarketRow, Point } from './schema.mts';

export const num = (n: number | null | undefined, d = 3) => (n == null ? '—' : String(Number(n.toFixed(d))));
export const usd = (n: number | null | undefined, d = 2, sign = true) =>
  n == null
    ? '—'
    : (n < 0 ? '−' : sign && n > 0 ? '+' : '') +
      '$' +
      Math.abs(n).toFixed(n !== 0 && Math.abs(n) < 10 ** -d ? 6 : d);
export const tone = (n: number | null | undefined) => (n == null || n === 0 ? '' : n > 0 ? 'up' : 'down');
export const pct = (n: number | null | undefined) => (n == null ? '—' : num(n, 2) + '%');
export const delay = (n: number | null | undefined) => (n == null ? '—' : num(n) + ' ms');
export function elapsed(ms: number, digits = true) {
  const sign = ms < 0 ? '−' : '';
  const t = Math.round(Math.abs(ms) * 1000) / 1000;
  const pad = (x: number) => String(Math.floor(x)).padStart(2, '0');
  const f = Math.round((t % 1000) * 1000);
  return (
    sign +
    (t >= 3600000 ? pad(t / 3600000) + ':' : '') +
    pad((t / 60000) % 60) +
    ':' +
    pad((t / 1000) % 60) +
    (digits
      ? '.' +
        String(f)
          .padStart(6, '0')
          .slice(0, f % 1000 === 0 ? 3 : 6)
      : '')
  );
}
export function date(t: number, short = false) {
  if (Math.abs(t) < 1e11 || Math.abs(t) > 8.64e15) return elapsed(t, !short);
  const iso = new Date(t).toISOString();
  return short ? iso.slice(5, 16).replace('T', ' ') : iso.slice(0, 23).replace('T', ' ') + ' UTC';
}
export function asOf<T>(rows: T[], at: number, time: (row: T) => number) {
  let a = 0,
    b = rows.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (time(rows[mid]) <= at) a = mid + 1;
    else b = mid;
  }
  return a - 1;
}

// Retain actual timestamps, ties in ledger order and intrapixel drawdowns.
export function visible(points: Point[], lo: number, hi: number, pixels: number) {
  if (!points.length) return [];
  const start = asOf(points, lo, (p) => p.at);
  let i = Math.max(0, start);
  while (i > 0 && points[i].at >= lo) i--;
  const rows: Point[] = [];
  const col = (p: Point) => Math.floor(((p.at - lo) * pixels) / (hi - lo || 1));
  while (i < points.length && points[i].at <= hi) {
    let j = i + 1,
      high = i,
      low = i,
      dd = i;
    while (j < points.length && points[j].at <= hi && col(points[j]) === col(points[i])) {
      if (points[j].pnlUsd > points[high].pnlUsd) high = j;
      if (points[j].pnlUsd < points[low].pnlUsd) low = j;
      if (points[j].drawdownUsd > points[dd].drawdownUsd) dd = j;
      j++;
    }
    for (const n of [...new Set([i, low, high, dd, j - 1])].sort((a, b) => a - b)) rows.push(points[n]);
    i = j;
  }
  return rows;
}
export function difference(rows: MarketRow[], other: Map<string, MarketRow>) {
  const amounts = [0, 0, 0, 0];
  for (const row of rows) {
    const a = row.scoredNetExRebate,
      b = other.get(row.market)?.scoredNetExRebate;
    if (a == null || b == null) return null;
    const x = Math.round(a * 1e6),
      y = Math.round(b * 1e6);
    const gain = Math.max(0, x) - Math.max(0, y),
      loss = Math.min(0, x) - Math.min(0, y);
    amounts[0] += Math.max(0, gain);
    amounts[1] += Math.min(0, loss);
    amounts[2] += Math.max(0, loss);
    amounts[3] += Math.min(0, gain);
  }
  const net = amounts.reduce((a, b) => a + b, 0);
  return [...amounts, net].map((n) => n / 1e6);
}
export const colors = [
  '#009b83',
  '#566cf0',
  '#df8b20',
  '#bb65a2',
  '#319ccb',
  '#975f39',
  '#919c37',
  '#9659db',
];
export function csv(rows: (number | string | null)[][]) {
  const cell = (n: number | string | null) => {
    if (n == null) return '';
    if (typeof n === 'number') return String(n);
    const text = /^\s*[=+@-]|^[\t\r\n]/.test(n) ? "'" + n : n;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + rows.map((row) => row.map(cell).join(',')).join('\r\n');
}
