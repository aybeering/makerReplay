import type { MakerMarket } from './contracts.mts';
import type { replayMaker } from './replay.mts';
import { micro, units } from './wallet.mts';
import { distribution, Samples } from './statistics.mts';

type Replay = ReturnType<typeof replayMaker>;
export type Point = { at: number; market: string; pnlUsd: number; drawdownUsd: number };
/** High water includes opening capital. Each curve keeps its own peak and recovery. */
export function curve(opening: number, start: number) {
  let high = 0, highAt = start, max = 0, percent = 0, peakAt = start, troughAt = start;
  let recoveredAt: number | null = null, recoveryTarget = 0, since: number | null = null, underwaterMs = 0;
  const points: Point[] = [], drawdowns = new Samples();
  function add(at: number, market: string, pnl: number) {
    if (pnl >= high) {
      if (since !== null) underwaterMs = Math.max(underwaterMs,at-since);
      since = null; high = pnl; highAt = at;
    } else { since ??= highAt; underwaterMs = Math.max(underwaterMs,at-since); }
    const diff = high-pnl;
    if (opening + high > 0) percent = Math.max(percent,100*diff/(opening+high));
    if (diff > max) {
      max = diff; peakAt = highAt; troughAt = at; recoveredAt = null; recoveryTarget = high;
    } else if (max && recoveredAt === null && pnl >= recoveryTarget) recoveredAt = at;
    points.push({at,market,pnlUsd:units(pnl),drawdownUsd:units(diff)});
    drawdowns.add(units(diff),at,market);
  }
  function report(end: number) {
    return { points, drawdownUsd:drawdowns.result(), maxDrawdownUsd:units(max), maxDrawdownPct:opening > 0 ? percent : null,
      peakAt:max ? peakAt : null, troughAt:max ? troughAt : null, recoveredAt,
      recoveryMs:recoveredAt === null ? null : recoveredAt - troughAt,
      longestUnderwaterMs:Math.max(underwaterMs,since === null ? 0 : end-since) };
  }
  return {add,report};
}

function balances() {
  return { cash:0, shares:[0,0], winner:null as number | null, last: -Infinity, worst:0, peakDirectional:0 };
}
function value(b: ReturnType<typeof balances>, high: boolean) {
  return b.cash + (b.winner === null ? (high ? Math.max : Math.min)(b.shares[0], b.shares[1]) : b.shares[b.winner]);
}

/** Rebuild the economic ledger from execution events, independently of the wallet's FIFO attribution.
 * A winning claim contributes its value once, even if a cash receipt comes later. */
export function riskReport(replay: Replay, openingUsd: number, specs: MakerMarket[], until?: number) {
  const positions = new Map(specs.map(s => [s.id,balances()]));
  const ops = new Map<string,number>();
  const opening = micro(openingUsd);
  const start = specs.reduce((n,m) => Math.min(n,m.quoteFromMs ?? m.openMs),replay.audit[0]?.at ?? Infinity);
  const end = until ?? specs.reduce((n,m) => Math.max(n,m.endMs),replay.audit.at(-1)?.at ?? -Infinity);
  const floor = curve(opening,start), resolved = curve(opening,start), downside = new Samples();
  let low = 0, high = 0, worst = 0, peakExposure = 0, minAvailable = opening;
  for (const row of replay.audit) {
    const { market, kind, at } = row, id = String(row.id), b = positions.get(market)!;
    if (typeof row.availableUsd === 'number') minAvailable = Math.min(minAvailable, micro(row.availableUsd));
    const oldLow = value(b,false), oldHigh = value(b,true);
    if (kind === 'chainRequested') ops.set(id,(row.action === 'split' ? 1 : -1)*micro(Number(row.size)));
    if (kind === 'match') {
      const sign = row.side === 'BUY' ? 1 : -1;
      b.shares[Number(row.leg)] += sign * micro(Number(row.size));
      b.cash -= sign * micro(Number(row.valueUsd)) + micro(Number(row.feeUsd));
    } else if (kind === 'chainResult') {
      const qty = row.success ? ops.get(id)! : 0;
      b.shares[0] += qty; b.shares[1] += qty;
      b.cash -= qty + micro(Number(row.feeUsd));
    } else if (kind === 'credit' && row.source === 'payout') {
      if (!row.feeUsd) continue;
      b.cash -= micro(Number(row.feeUsd));
    } else if (kind === 'resolution') b.winner = Number(row.winner);
    else continue;
    if (Math.min(...b.shares) < 0) throw Error('Negative economic inventory in ' + market);
    b.last = at;
    const nextLow = value(b,false), nextHigh = value(b,true);
    b.worst = Math.min(b.worst,nextLow);
    b.peakDirectional = Math.max(b.peakDirectional,nextHigh-nextLow);
    low += nextLow - oldLow; high += nextHigh - oldHigh;
    worst = Math.min(low,worst); peakExposure = Math.max(peakExposure,high-low);
    if (nextLow !== oldLow || nextHigh !== oldHigh || kind === 'resolution') floor.add(at,market,low);
  }
  const complete = replay.scoredNetExRebate !== null;
  const markets = replay.markets.map(m => {
    const b = positions.get(m.market)!;
    const reconciled = m.netIfWinner.every((net,j) => b.cash + b.shares[j] === micro(net));
    if (!reconciled && !m.issues.includes('pendingFill')) throw Error('FIFO and fill ledger disagree in ' + m.market);
    if (m.scoredNetExRebate !== null) downside.add(Math.max(0,-m.scoredNetExRebate),b.last,m.market);
    // A cutoff can fall between economic matching and the private notification.
    const netIfWinner=b.shares.map(q=>units(b.cash+q));
    return { ...m, netIfWinner, ...(!reconciled && {noticedNetIfWinner:m.netIfWinner}),
      worstOpenPnlUsd:units(b.worst), peakDirectionalShares:units(b.peakDirectional),
      finalizedAt:b.winner === null ? null : b.last, reconciled };
  });
  const ordered = markets.filter(m => m.finalizedAt !== null).sort((a,b) => a.finalizedAt! - b.finalizedAt!);
  let cumulative = 0, streak = 0, longestLossStreak = 0, wins = 0, losses = 0, flat = 0;
  const pnls: number[] = [];
  if (complete) {
    for (let i=0; i<ordered.length; i++) {
      const m = ordered[i], net = m.netExRebate!;
      cumulative += micro(net);
      pnls.push(net);
      if (net > 0) wins++; else if (net < 0) losses++; else flat++;
      streak = net < 0 ? streak + 1 : 0;
      longestLossStreak = Math.max(longestLossStreak,streak);
      // Simultaneous resolutions have no observable intra-millisecond drawdown order.
      if (ordered[i+1]?.finalizedAt !== m.finalizedAt) resolved.add(m.finalizedAt!,m.market,cumulative);
    }
    const creditsDue = markets.reduce((s,m) => s + micro(m.payoutDue!),0);
    const rebates = markets.reduce((s,m) => s + micro(m.postedRebates),0);
    const ledger = micro(replay.cashUsd) + creditsDue - opening - rebates;
    if (low !== high || cumulative !== low || ledger !== low || micro(replay.scoredNetExRebate!) !== low ||
        replay.pendingSaleUsd !== 0 || replay.reservedUsd !== 0)
      throw Error('Cash, outstanding claims and economic P&L disagree');
  }
  const pnlDistribution = distribution(pnls);
  const tailN = Math.ceil(.05*pnls.length);
  const tailMean = tailN ? pnls.slice(0,tailN).reduce((s,n) => s+micro(n),0) / tailN / 1e6 : null;
  return {
    markets, risk:{
      checked:complete, returnPct:complete && opening ? 100*cumulative/opening : null,
      endingPnlBoundsUsd:[units(low),units(high)], worstOpenPnlUsd:units(worst), peakDirectionalShares:units(peakExposure),
      minAvailableUsd:units(Math.min(minAvailable,micro(replay.availableUsd))), floor:floor.report(end),
      settled:complete ? { ...resolved.report(end), wins, losses, flat, longestLossStreak,
        marketPnlUsd:pnlDistribution, worstFivePercentMeanUsd:tailMean, tailN, lossUsd:downside.result() } : null,
    },
  };
}
