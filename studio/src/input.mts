import type { Audit, BacktestReport, ScenarioReport } from '../../src/index.mts';

function requireValue(value: unknown, what: string): asserts value {
  if (!value) throw new Error('Invalid report: ' + what);
}
const named = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const nonnegative = (x: unknown) => finite(x) && x >= 0;
const nullable = (x: unknown) => x === null || finite(x);
const count = (x: number) => Number.isSafeInteger(x) && x >= 0;
const pair = (x: number[]) => Array.isArray(x) && x.length === 2 && x.every(finite);
const fingerprint = (x: unknown) => named(x) && /^[0-9a-f]{64}$/.test(x);
function micro(x: number) {
  const n = Math.round(x * 1e6);
  requireValue(finite(x) && Number.isSafeInteger(n) && n / 1e6 === x, 'fixed-point amount');
  return n;
}

async function verify(text: string, name: string, manifest: string) {
  const entries = manifest.split(/\r?\n/).filter((line) => line.endsWith('  ' + name));
  const expected = entries[0]?.split('  ')[0];
  requireValue(
    entries.length === 1 && fingerprint(expected) && entries[0] === expected + '  ' + name,
    'SHA256SUMS entry for ' + name,
  );
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto is required to verify SHA256SUMS.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const actual = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
  requireValue(expected === actual, name + ' checksum mismatch');
}

function parse(text: string, source: string) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON in ' + source);
  }
}

/** Import a v1 summary, optionally with its companion audit, or an entire serialized report.
 * Omitted audits are empty. A supplied audit must reconcile with its own scenario. */
export async function loadReport(
  summary: string,
  audit?: string,
  checksums?: string,
): Promise<BacktestReport> {
  if (checksums !== undefined) {
    await verify(summary, 'summary.json', checksums);
    if (audit !== undefined) await verify(audit, 'audit.ndjson', checksums);
  }
  const r: BacktestReport = parse(summary, 'summary.json');
  requireValue(r?.schemaVersion === 1, 'expected schemaVersion 1');
  const meta = r.metadata;
  requireValue(
    meta &&
      named(meta.engineVersion) &&
      named(meta.strategyId) &&
      fingerprint(meta.tapeSha256) &&
      fingerprint(meta.runSha256) &&
      finite(meta.openingCashUsd) &&
      meta.openingCashUsd >= 0 &&
      nullable(meta.until) &&
      count(meta.inputCount) &&
      ['model', 'recorded'].includes(meta.operations) &&
      ['model', 'recorded'].includes(meta.redemption) &&
      ['events', 'infer-extremes'].includes(meta.tickPolicy),
    'metadata',
  );
  requireValue(Array.isArray(r.markets) && r.markets.length, 'market list');
  const ids = new Set<string>();
  for (const m of r.markets) {
    requireValue(
      named(m?.id) &&
        !ids.has(m.id) &&
        finite(m.openMs) &&
        finite(m.endMs) &&
        m.endMs > m.openMs &&
        Array.isArray(m.tokens) &&
        m.tokens.length === 2 &&
        m.tokens.every(named) &&
        m.tokens[0] !== m.tokens[1] &&
        finite(m.minSize) &&
        m.minSize > 0 &&
        finite(m.tickSize) &&
        m.tickSize > 0,
      'market identity or definition',
    );
    ids.add(m.id);
  }

  requireValue(Array.isArray(r.paths) && r.paths.length, 'scenario list');
  const embedded = r.paths[0]?.audit !== undefined;
  requireValue(!embedded || audit === undefined, 'two sources for the same audit');
  const paths = new Map<string, ScenarioReport>();
  for (const p of r.paths) {
    requireValue(named(p?.name) && !paths.has(p.name) && p.settings?.name === p.name, 'scenario name');
    requireValue(embedded ? Array.isArray(p.audit) : p.audit === undefined, 'mixed or malformed audits');
    if (!embedded) p.audit = [];
    paths.set(p.name, p);
    checkPath(p, r, ids);
  }
  if (audit !== undefined) {
    let line = 0;
    for (const row of audit.split('\n')) {
      line++;
      if (!row.trim()) continue;
      const event = parse(row, 'audit.ndjson line ' + line);
      const path = paths.get(event?.scenario);
      requireValue(path, 'unknown audit scenario at line ' + line);
      delete event.scenario;
      path.audit.push(event);
    }
  }
  if (embedded || audit !== undefined) for (const p of r.paths) checkAudit(p, ids, meta.until);
  checkRange(r);
  return r;
}

function checkPath(p: ScenarioReport, r: BacktestReport, ids: Set<string>) {
  const { execution: e, risk, settings } = p;
  const complete = p.netUsd !== null;
  requireValue(
    nullable(p.netUsd) &&
      risk?.checked === complete &&
      (risk.settled !== null) === complete &&
      (p.attribution !== null) === complete &&
      ['inactive', 'scored', 'sensitivity', 'incomplete'].includes(p.status) &&
      (p.status === 'incomplete') === !complete,
    'score or completion status',
  );
  requireValue(
    [settings.splitMs, settings.redemptionMs, settings.splitFeeUsd, settings.mergeFeeUsd].every(
      nonnegative,
    ) &&
      [settings.maxBookAgeMs, settings.maxRestingGapMs].every((x) => x === undefined || nonnegative(x)) &&
      (settings.latency === undefined ||
        (settings.latency &&
          typeof settings.latency === 'object' &&
          !Array.isArray(settings.latency) &&
          Object.values(settings.latency).every(nonnegative))),
    'fees or delays',
  );
  requireValue(
    named(settings.latencySource) &&
      ['sum', 'overlap'].includes(settings.makerDepth) &&
      [settings.queueAheadFraction, settings.takerDepthFraction, settings.cancelCreditFraction].every(
        (x) => finite(x) && x >= 0 && x <= 1,
      ),
    'execution settings',
  );
  requireValue(
    e &&
      [
        e.makerFills,
        e.takerFills,
        e.submitted,
        e.filled,
        e.partial,
        e.unfilled,
        e.pendingOrders,
        e.splits,
        e.merges,
      ].every(count) &&
      e.filled + e.partial + e.unfilled + e.pendingOrders === e.submitted &&
      Array.isArray(p.commands) &&
      e.anyFillRate === (e.submitted && !e.pendingOrders ? (e.filled + e.partial) / e.submitted : null),
    'execution totals',
  );
  const active = e.filled + e.partial + e.splits + e.merges;
  if (complete)
    requireValue(
      p.status === (!active ? 'inactive' : r.sensitivity ? 'sensitivity' : 'scored'),
      'activity status',
    );
  requireValue(p.latencyMs?.feed && p.latencyMs?.orderAck, 'latency measurements');
  for (const d of Object.values(p.latencyMs)) {
    requireValue(
      d &&
        count(d.n) &&
        count(d.countAtOrAboveP99) &&
        d.countAtOrAboveP99 <= d.n &&
        [d.min, d.mean, d.p50, d.p90, d.p95, d.p99, d.max].every((x) =>
          d.n ? nonnegative(x) : x === null,
        ) &&
        Array.isArray(d.tail) &&
        d.tail.every((t) => t && ids.has(t.market) && finite(t.at) && finite(t.value)),
      'latency distribution',
    );
  }
  requireValue(Array.isArray(p.markets) && p.markets.length === ids.size, 'market count');
  let net = 0,
    fees = 0,
    rebates = 0,
    fills = 0,
    traded = 0,
    flagged = 0;
  let maker = 0,
    taker = 0,
    volume = 0,
    modeled = 0;
  let sells = 0,
    merges = 0,
    pairs = 0,
    directional = 0;
  let low = 0,
    high = 0;
  for (const [i, m] of p.markets.entries()) {
    const spec = r.markets[i];
    requireValue(
      m?.market === spec.id &&
        m.openMs === spec.openMs &&
        m.endMs === spec.endMs &&
        [0, 1, null].includes(m.winningLeg) &&
        nullable(m.finalizedAt) &&
        pair(m.netIfWinner) &&
        count(m.fills) &&
        finite(m.worstOpenPnlUsd) &&
        [m.volumeUsd, m.makerShares, m.takerShares, m.peakDirectionalShares].every(nonnegative) &&
        Array.isArray(m.issues) &&
        m.issues.every(named) &&
        Array.isArray(m.modeledCrossings) &&
        nullable(m.scoredNetExRebate) &&
        (m.scoredNetExRebate === null) === !!m.issues.length,
      'market result ' + spec.id,
    );
    if (m.scoredNetExRebate === null) flagged++;
    else {
      requireValue(
        m.winningLeg !== null &&
          m.finalizedAt !== null &&
          m.netIfWinner[m.winningLeg] === m.scoredNetExRebate,
        'settlement for ' + spec.id,
      );
      net += micro(m.scoredNetExRebate);
    }
    if (m.modeledCrossings.length) modeled++;
    maker += micro(m.makerShares);
    taker += micro(m.takerShares);
    volume += micro(m.volumeUsd);
    sells += micro(m.sellPnl);
    merges += micro(m.mergePnl);
    pairs += micro(m.heldPairPnl);
    directional += m.settlementDirectionalPnl === null ? 0 : micro(m.settlementDirectionalPnl);
    const [a, b] = m.netIfWinner;
    low += micro(m.winningLeg === null ? Math.min(a, b) : m.netIfWinner[m.winningLeg]);
    high += micro(m.winningLeg === null ? Math.max(a, b) : m.netIfWinner[m.winningLeg]);
    fills += m.fills;
    if (m.fills) traded++;
    fees += micro(m.fees);
    rebates += micro(m.postedRebates);
  }
  requireValue(
    traded === p.tradedMarkets &&
      modeled === p.modeledMarkets &&
      maker === micro(e.makerShares) &&
      taker === micro(e.takerShares) &&
      volume === micro(e.makerVolumeUsd) + micro(e.takerVolumeUsd) &&
      flagged === p.affectedMarkets &&
      (flagged === 0) === complete &&
      fills === e.makerFills + e.takerFills &&
      fees === micro(p.feesUsd) &&
      rebates === micro(p.rebatesUsd),
    'market totals',
  );
  if (complete) {
    const a = p.attribution;
    requireValue(
      a &&
        micro(p.netUsd!) === net &&
        micro(p.netWithRebatesUsd!) === net + rebates &&
        micro(a.sellsUsd) === sells &&
        micro(a.mergesUsd) === merges &&
        micro(a.heldPairsUsd) === pairs &&
        micro(a.directionalUsd) === directional &&
        sells + merges + pairs + directional - fees === net &&
        micro(a.costsUsd) === fees &&
        risk.settled?.points?.at(-1)?.pnlUsd === p.netUsd,
      'net P&L or attribution',
    );
  } else requireValue(p.netWithRebatesUsd === null, 'incomplete net P&L');

  const opening = micro(r.metadata.openingCashUsd);
  requireValue(
    risk.floor &&
      pair(risk.endingPnlBoundsUsd) &&
      micro(risk.endingPnlBoundsUsd[0]) === low &&
      micro(risk.endingPnlBoundsUsd[1]) === high &&
      risk.returnPct === (complete && opening ? (100 * net) / opening : null),
    'risk',
  );
  for (const curve of [risk.floor, risk.settled]) {
    if (curve === null) continue;
    requireValue(Array.isArray(curve?.points) && nullable(curve.maxDrawdownPct), 'risk curve');
    let last = -Infinity,
      high = 0,
      worst = 0;
    for (const point of curve.points) {
      requireValue(
        point && ids.has(point.market) && finite(point.at) && point.at >= last,
        'curve order or market',
      );
      last = point.at;
      const value = micro(point.pnlUsd);
      high = Math.max(high, value);
      requireValue(high - value === micro(point.drawdownUsd), 'drawdown point');
      worst = Math.max(worst, high - value);
    }
    requireValue(worst === micro(curve.maxDrawdownUsd), 'maximum drawdown');
  }
}

// References to a different market or a different scenario can otherwise look like plausible fills.
function checkAudit(p: ScenarioReport, ids: Set<string>, until: number | null) {
  const orders = new Map<string, Audit>();
  const closed = new Map<string, number>();
  const totals = new Map<string, { fills: number; maker: number; taker: number; volume: number }>();
  const winners = new Map<string, unknown>();
  let last = -Infinity,
    makers = 0,
    takers = 0;
  for (const row of p.audit) {
    requireValue(
      named(row?.kind) &&
        ids.has(row.market) &&
        finite(row.at) &&
        row.at >= last &&
        (until === null || row.at <= until) &&
        (row.scenario === undefined || row.scenario === p.name),
      'audit event or order',
    );
    last = row.at;
    if (row.kind === 'marketClosed') {
      requireValue(!closed.has(row.market), 'duplicate market close');
      closed.set(row.market, row.at);
    }
    if (row.kind === 'resolution') {
      requireValue(!winners.has(row.market) && (row.winner === 0 || row.winner === 1), 'audit resolution');
      winners.set(row.market, row.winner);
    }
    if (row.kind === 'placeIntent') {
      requireValue(
        named(row.id) &&
          !orders.has(row.id) &&
          (row.leg === 0 || row.leg === 1) &&
          (row.side === 'BUY' || row.side === 'SELL') &&
          finite(row.price) &&
          row.price > 0 &&
          row.price < 1 &&
          finite(row.amountUsd ?? row.size),
        'audit order',
      );
      orders.set(row.id, row);
    }
    if (row.kind !== 'match') continue;
    const order = named(row.id) && orders.get(row.id);
    requireValue(
      order &&
        order.market === row.market &&
        order.leg === row.leg &&
        order.side === row.side &&
        (row.liquidity === 'maker' || row.liquidity === 'taker') &&
        finite(row.price) &&
        row.price > 0 &&
        row.price < 1 &&
        finite(row.size) &&
        row.size > 0 &&
        finite(row.valueUsd) &&
        row.valueUsd >= 0 &&
        nonnegative(row.feeUsd) &&
        finite(row.reportAt) &&
        row.reportAt >= row.at &&
        finite(row.minedAt) &&
        row.minedAt >= row.reportAt,
      'audit fill',
    );
    if (row.liquidity === 'maker') makers++;
    else takers++;
    const total = totals.get(row.market) ?? { fills: 0, maker: 0, taker: 0, volume: 0 };
    total.fills++;
    total[row.liquidity] += micro(row.size);
    total.volume += micro(row.valueUsd);
    totals.set(row.market, total);
  }
  requireValue(
    orders.size === p.execution.submitted &&
      makers === p.execution.makerFills &&
      takers === p.execution.takerFills,
    'audit orders or fills',
  );
  for (const m of p.markets) {
    const t = totals.get(m.market);
    requireValue(
      closed.get(m.market) === (until === null || m.endMs <= until ? m.endMs : undefined),
      'audit market close',
    );
    requireValue(
      (winners.get(m.market) ?? null) === m.winningLeg &&
        (t?.fills ?? 0) === m.fills &&
        (t?.maker ?? 0) === micro(m.makerShares) &&
        (t?.taker ?? 0) === micro(m.takerShares) &&
        (t?.volume ?? 0) === micro(m.volumeUsd),
      'audit totals for ' + m.market,
    );
  }
}

function checkRange(r: BacktestReport) {
  const s = r.sensitivity;
  if (s !== null) {
    requireValue(
      r.range === null && Array.isArray(s?.pairs) && s.pairs.length * 2 === r.paths.length,
      'sensitivity paths',
    );
    for (const [i, pair] of s.pairs.entries()) {
      const a = r.paths[2 * i],
        b = r.paths[2 * i + 1];
      const delta = a.netUsd === null || b.netUsd === null ? null : (micro(b.netUsd) - micro(a.netUsd)) / 1e6;
      requireValue(
        named(pair?.name) &&
          a.name === pair.name + ' · samePrice' &&
          b.name === pair.name + ' · throughVolume' &&
          a.settings.crossingPolicy === 'samePrice' &&
          b.settings.crossingPolicy === 'throughVolume' &&
          pair.samePriceUsd === a.netUsd &&
          pair.throughVolumeUsd === b.netUsd &&
          pair.differenceUsd === delta,
        'sensitivity pair',
      );
    }
  } else
    requireValue(
      r.paths.every((p) => p.settings.crossingPolicy === 'strict'),
      'primary crossing policy',
    );
  const range = s ? s.range : r.range;
  if (r.paths.length < 2 || r.paths.some((p) => p.netUsd === null)) {
    requireValue(range === null, 'range must be withheld');
    return;
  }
  const ranked = r.paths.slice().sort((a, b) => a.netUsd! - b.netUsd!);
  const low = ranked[0],
    high = ranked.at(-1)!;
  requireValue(
    range?.worst?.name === low.name &&
      range.best?.name === high.name &&
      range.worst.netUsd === low.netUsd &&
      range.best.netUsd === high.netUsd &&
      micro(range.widthUsd) === micro(high.netUsd!) - micro(low.netUsd!),
    'scenario range',
  );
}

// Object key order in an exported JSON file is immaterial. Array order (tokens, market schedule) matters.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
}

export function comparisonIssue(a: BacktestReport, b: BacktestReport, scenario: string): string | null {
  const x = a.metadata,
    y = b.metadata;
  if (x.runSha256 === y.runSha256 || x.strategyId === y.strategyId)
    return 'Select two distinct strategy runs.';
  if (x.engineVersion !== y.engineVersion) return 'Engine versions differ.';
  if (x.openingCashUsd !== y.openingCashUsd) return 'Opening cash differs.';
  if (x.until !== y.until) return 'Replay cutoffs differ.';
  if (
    x.tapeSha256 !== y.tapeSha256 ||
    x.inputCount !== y.inputCount ||
    canonical(a.markets) !== canonical(b.markets)
  )
    return 'Input recordings or market definitions differ.';
  if (x.operations !== y.operations || x.redemption !== y.redemption || x.tickPolicy !== y.tickPolicy)
    return 'Receipt or tick policies differ.';
  const p = a.paths.find((path) => path.name === scenario),
    q = b.paths.find((path) => path.name === scenario);
  if (!p || !q) return 'The selected scenario is missing from one run.';
  if (p.netUsd === null || q.netUsd === null) return 'The selected scenario has incomplete evidence.';
  if (canonical(p.settings) !== canonical(q.settings)) return 'Execution settings differ for this scenario.';
  // Schema v1 exposes sample counts, but omits the sample values from the public settings.
  if ('sampleCounts' in p.settings || p.settings.latencySource !== 'fixed')
    return 'Sampled latency inputs cannot be verified from these reports.';
  return null;
}
