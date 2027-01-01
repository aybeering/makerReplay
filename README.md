# makerReplay

[简体中文](README.zh-CN.md) · [Execution model](docs/backtesting.md) · [Tape format](docs/replay.md) · [MIT](LICENSE)

**Backtest a binary prediction market from public order books and trades.** Run one strategy under several execution assumptions and inspect the best and worst **whole-portfolio** outcomes, including the orders that never filled.

One clock schedules exchange events. A second clock controls what the strategy can see. Maker, taker, split, merge and settlement all use the same simulated cash balance. The library has no runtime dependencies, account keys or order-submission route.

## Run the offline demo

Use Node.js 24 or newer. From a clean checkout, the demo and tests work without installing dependencies.

```sh
git clone https://github.com/aybeering/makerReplay.git
cd makerReplay
npm run backtest
```

Open the printed `reports/<run-id>/report.html` locally. The viewer includes English and Simplified Chinese. All 24 demo markets, outcomes, orders and latency assumptions are synthetic.

![Offline report with three execution paths, settled P&L and drawdown](docs/report.png)

| Demo path | Net P&L, USD | Maximum settled drawdown, USD | Fills | Order ACK p99 |
| --- | ---: | ---: | ---: | ---: |
| Fast | −5.00136 | 20.00068 | 44 | 0 ms |
| Reference | −4.08136 | 19.04068 | 40 | 200 ms |
| Stress | −4.359732 | 17.1109 | 40 | 800 ms |

Here, faster execution loses more. The range covers the selected assumptions. It gives no probability or guarantee about live returns. A data gap, conflicting receipt or unresolved market withholds the headline range and leaves the diagnostics available.

When the market trades past a resting order without a print at its level, the default run flags the uncertainty. Add `--crossing-sensitivity` to compare two assumptions on each path and see the dollar difference separately. Neither assigns fills from quote movement alone. See [crossing sensitivity](docs/backtesting.md#crossing-sensitivity).

## Explore results in Studio

[Studio](studio/README.md) adds a strategy overview, a matched comparison and single-market order book replay. Install it separately from the repository root. The engine and its built-in report work independently.

```sh
npm ci --prefix studio
npm run studio
```

Open `studio/dist/index.html` locally. This separate demo compares three execution policies on 52 synthetic markets. To inspect a saved run, pass its report directory to `npm run studio --` and add `--tape` with the original input for depth. **Keep generated HTML local.** It embeds report data, including any supplied audit and projected depth.

## Write one strategy

The [sample factory](examples/oneOrder.mts) submits one order on the first complete book. Each path starts with fresh state. The [input](examples/publicFrames.json) uses public WebSocket frames with local receive times. The [two execution profiles](examples/scenarios.json) are editable JSON.

```sh
npm run backtest -- examples/publicFrames.json --strategy examples/oneOrder.mts --config examples/scenarios.json
```

The five-share limit first takes two shares at $0.52. The remaining three join the queue and fill on a later trade. With half the depth available, one share takes, three make and one expires. Only the taker portion incurs a trading fee.

```ts
import { orders } from './src/index.mts';
import type { MakerStrategy } from './src/index.mts';

export default function createStrategy(): MakerStrategy {
  const sent = new Set<string>();
  return (event, wallet, market, book) => {
    if (event.kind !== 'feed' || sent.has(market.id)) return;
    const ask = book()?.bestAsk;
    if (!ask || wallet().availableUsd < market.minSize) return;
    sent.add(market.id);
    return [{ afterMs: 0, action: orders.limit(market.id + '/one', 0, 'BUY', ask, market.minSize) }];
  };
}
```

Choose actions from the same [typed interface](src/contracts.mts). The leg is the index in `market.tokens`. Prices always refer to that leg.

| Action | Behavior |
| --- | --- |
| `orders.maker(id, leg, side, price, size)` | Post-only limit. A marketable quote is rejected on arrival. |
| `orders.limit(id, leg, side, price, size)` | Cross available depth up to the limit, then rest the remainder. |
| `orders.taker(id, leg, side, price, size, 'FAK')` | Execute by share count with a price guard. Use `'FOK'` for all-or-none. |
| `orders.buyUsd(id, leg, maxPrice, dollars)` | Buy against a dollar principal budget, with fees reserved separately. |
| `orders.cancel(id)` | Request cancellation. Fills can still arrive in flight. |
| `orders.split(id, size)` / `orders.merge(id, size)` | Reserve collateral or matched pairs until completion. |

For a dated limit, supply the signed expiration in milliseconds as the last argument to `maker` or `limit`. Set `takerFeeRate` on each market that permits taking, including an explicit zero for a fee-free market. Tick changes are checked at venue arrival. [Read the execution and fee assumptions](docs/backtesting.md) before using historical data.

## Use the library

```ts
import { demoTape, runBacktest, writeBacktestReport } from './src/index.mts';

const report = runBacktest(demoTape(), { strategyId: 'synthetic-demo' });
console.log(report.range);
console.log(writeBacktestReport(report));
```

Supply a tape with recorded commands or a command-free tape plus `{ strategyFactory: createStrategy }`. Use `--reader local/read.mjs` to load existing archives through a custom reader. Declare `depthLeg` as 0 or 1 only when a recording deliberately contains one native depth stream. Local strategy and reader modules run with your process privileges. Use only modules you trust.

Every CLI run writes a new folder with an offline HTML viewer, JSON summary, full event log, CSVs for orders, fills, market outcomes, equity, percentiles and tail events, and file checksums. [Output definitions and exit codes](docs/backtesting.md#outputs) explain what is counted. Keep reports private when using your own data.

## Existing maker replays

```sh
node examples/elevenShares.mts
node examples/elevenShares.mts --mirrored-depth
node bin/replay.mts examples/elevenShares.json --audit audit.json
```

The original 11-share example still allocates one trade across both books. Summed depth gives **4 + 5 + 2** and overlapping depth gives **2 + 5 + 4**. The low-level `replayMaker` API and `maker-replay` CLI retain their recording-oriented defaults. The [optional recorder](docs/recording.md) only reads public data.

## Verify a checkout

```sh
npm test
npm ci
npm run check
npm run check:package
npm pack
```

The package check installs the actual archive into an empty directory and exercises its types, API and executables. In another project install the local archive with `npm install /path/to/binary-maker-replay-0.2.0.tgz` and import from `binary-maker-replay`. See [contributing](CONTRIBUTING.md) for the test and data boundaries.
