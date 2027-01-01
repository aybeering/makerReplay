# Execution and accounting guide

[Quick start](../README.md) · [Wire format](replay.md) · [Scenario definitions](../src/scenarios.mts) · [Strategy interface](../src/contracts.mts)

## From a recording to a result

```sh
node bin/backtest.mts demo --out reports/demo --save-demo local-demo.json
node bin/backtest.mts local-demo.json
node bin/backtest.mts examples/publicFrames.json --strategy examples/oneOrder.mts --config examples/scenarios.json
node bin/backtest.mts local/capture.ndjson --journal --strategy examples/oneOrder.mts
```

The two-profile example sets a two-second depth age limit for the small public-frame fixture. Applying that stricter limit to the 24-market demo deliberately flags stale depth in 12 markets per path and returns code 2. This is a useful negative control.

The last command uses your own [journal](recording.md). Keep `takerFeeRate` in the market specification when using a strategy that can take. An input with recorded commands runs without a factory. When using a factory on a tape with cash or chain receipts, pass `--use-receipts` only if the receipts refer to those exact decisions. A receipt ID must be unique across markets. Repeated identical evidence is idempotent.

Pass `--reader local/read.mjs` to read another file format. The trusted module's default function receives the absolute input path and returns a version 1 tape or a promise of one. It can decompress files and normalize frames in memory. The resulting tape undergoes the same validation as JSON. Only the module digest is saved as `readerId`. Keep reader code, strategies and recordings local.

In code, call `runBacktest(tape, options)`. Its options accept the fields from the [configuration example](../examples/scenarios.json), plus `strategyFactory`, `strategyId` and `useRecordedReceipts`. `writeBacktestReport(result, directory?)` emits the same files as the CLI. `renderReport(result)` returns a standalone HTML string.

A scenario runs one portfolio, sharing capital across all markets in timestamp order. Use a globally unique ID per order or position operation. A cancel refers to the original ID. All times are **milliseconds**, prices are dollars per native share and balance quantities are recorded in millionths. Use one time origin across the recording, including pre-open events.

### Long recordings

A local reader or API call can return a tape with `marketFeeds`. Each entry describes one market and a synchronous function that loads its public data. Keep the small calendar, commands, signals, cash transfers and outcomes in `inputs`. Never supply both inline depth and a loader for the same market.

```ts
const tape = {
  version: 1, cashUsd: 100, markets, inputs,
  marketFeeds: files.map(f => ({
    market: f.marketId,
    fromMs: f.earliestTimestampMs,
    load: () => JSON.parse(readFileSync(f.path, 'utf8'))
  }))
};
const result = runBacktest(tape, { strategyFactory: createStrategy });
```

Here each file contains a JSON array of that market's `public`, `feed`, `rules` or `gap` rows. Supply a lower bound on **both** exchange and local time, including pre-open messages. A timestamp before the bound is an error. The runner processes prior events strictly before this bound, then loads the new stream and interleaves all outstanding work. Equal timestamps preserve the usual tape priority. Trades, pending notices, strategy state and the cash account continue across file boundaries. Scenarios reread each needed file and compare normalized event digests. A changed source aborts the comparison.

Use a tight lower bound to limit how many files are active. Overlapping inputs, the per-market book state, distinct delay values, command history, curves and report still consume RAM. This is not a constant-memory report writer.

## Decisions and time

A factory returns a synchronous callback. It receives a local event, a wallet accessor, known market rules and a book accessor. Keep state inside the factory and key per-market state by market ID. Return an array of `{ afterMs, action }` decisions or nothing. A `signal` input can represent a local timer or an observation you own. Supply only information that was actually available at that time. The engine cannot inspect what your module reads from globals, disk or signal payloads.

1. Exchange timestamps determine public depth, prints and tick changes. Local receipt time determines when the callback sees each update. `book()` returns a copy of locally known combined leg-0 depth, or `null` until the required snapshots are present (both by default). Equivalent displays use their maximum in this view, regardless of the maker queue scenario.
2. At dispatch a buy locks cash and a sell locks available shares. In the simulated venue, public trades at a timestamp precede new orders and effective cancellations tied at that timestamp. GTD eligibility ends before a print at its expiry. The market's end is exclusive.
3. Admission checks the rules and both native books at venue arrival. A public trade is visible to the strategy at its own receive time. The maker fill notice is delayed until both the public evidence and the modeled notice are available. A taker can receive its fill before the order ACK.
4. A cancel waits for the order ACK unless recorded dispatch evidence is supplied. A cancellation ACK does not itself release collateral. Matched volume, private terminal state and delayed settlement matter. Cancel-and-replace joins a new queue.
5. A fill updates economic exposure at matching. The local wallet reflects it at notice. Bought shares and sale proceeds become usable only at mining. Outcomes must be received at or after the market end. Redeeming a claim never credits the same principal twice.

By default `runBacktest` drains scheduled events after the last input. An explicit `until` stops both clocks at a finite recording horizon and excludes later received inputs. Pending fills and operations remain visible. The lower-level `replayMaker` defaults to the last receipt on the tape and waits for recorded chain transfers.

## Order behavior

The [Polymarket order guide](https://docs.polymarket.com/trading/place-orders) documents marketable limits, post-only restrictions, signed expiration, precision, and immediate order types. The simulator models these execution choices without signing orders.

- `place` is post-only unless `postOnly: false`. In that case the marketable part first takes available shares, then any remainder joins the queue at the limit. The parts share one ID. `orders.limit` builds this action. After a partial fill, a limit order with less than 0.01 shares left is cancelled automatically. Exactly 0.01 stays live. The audit records `remainderCancelled` at the venue and releases collateral after reconciliation.
- Leave `expirationMs` absent for GTC. For GTD supply the signed, whole-second timestamp expressed in milliseconds. This model requires it to be at least 180 seconds beyond arrival and ends matching 60 seconds before it.
- `take` requires a price limit and `timeInForce` of `FAK` or `FOK`. A BUY can use `amountUsd` as principal instead of `size`. SELL always uses shares. FAK drops the remainder. FOK first checks the entire requested size or cash amount and consumes nothing on failure. A self-cross blocks the sweep. The engine does not simulate private exchange self-trade rules.
- Submitted share quantities have at most two decimals and must meet `minSize`. Dollar principal orders have at most two decimals and optionally obey `minBuyUsd`. The encoded share minimum at the cap uses two more decimals than the tick. It must meet `minSize` without rounding the effective price up by a full $0.0001 step. Partial executions and balances use six decimals. The price key is $0.0001. Off-grid orders are rejected.
- `tickPolicy` defaults to `events`. A [tick_size_change frame](https://docs.polymarket.com/market-data/realtime-data) supplies the actual venue time and the new increment. With the optional `infer-extremes` policy, only 0.01 and 0.001 markets use a fallback. A print strictly above 0.96 or below 0.04 selects 0.001, otherwise 0.01. Explicit rules take over from their exchange timestamp. The report counts inferred changes. This fallback is an assumption for historical data.

### Depth and queue priority

Selling leg 0 at price p and buying leg 1 at 1 − p share one economic FIFO. A trade consumes one volume budget even if both complementary subscriptions carry it. A price-level decrease alone creates no fill. The default queue puts all currently visible shares ahead and gives no priority credit for withdrawals. A through-print without evidence at our level is flagged. Mirrored public depth does not establish actual queue priority.

For immediate orders, the two displays always contribute the larger equivalent depth at each price. The book walks best to worst, respecting the native price guard. A scenario applies `takerDepthFraction` to available public depth. An overlay tracks previous simulated consumption across orders. Repeating identical snapshots cannot refill it. A later maker joining the swept side deducts our consumption from its estimated queue ahead. An absolute observation of a specific token, side and price already includes a same-time trade there. Other native levels retain their own print debits, even if the complementary stream sends a full snapshot. A top-only change without matching depth cannot supply a fill. This is a local impact approximation. Other participants never react to simulated orders, and hidden liquidity is unavailable.

### Crossing sensitivity

A resting quote can be crossed by the displayed book, or trade prices can move through it with no execution at our level. Public data do not tell us what would have traded against our simulated quote. The default run records the order IDs, withholds the affected result and exits with code 2.

To isolate these two uncertainties, add `--crossing-sensitivity` to the backtest command or pass `{ crossingSensitivity: true }` to `runBacktest`. Each scenario runs twice with fresh strategy state, the same starting cash, delay profile and seed.

- `samePrice` applies normal queue priority and uses prints at the resting price only.
- `throughVolume` assumes the external queue at better prices cleared. It allocates the observed shares to our better prices in price and time order. Any leftover volume can reach the printed level. Complementary reports share one budget. Fills use the resting order's own price.

For example, a resting bid for five shares at $0.42 followed by a three-share sale at $0.40 has zero fills under the first assumption and at most three at $0.42 under the second. Neither path assigns volume to a quote change alone. Admission rules, data gaps, ambiguous identities and settlement checks continue to apply.

The ordinary `range` stays null. `sensitivity.pairs` lists the net change from the first to the second assumption. `sensitivity.range` spans complete assumed paths when all can be evaluated. Changes to inventory and later decisions are part of that comparison. This is a sensitivity analysis, with no guarantee of covering the true outcome. Review `modeledCrossings` in `markets.csv`, `allocation` in `fills.csv` and the underlying order IDs and print sizes in `audit.ndjson`.

### Fees and positions

Specify `takerFeeRate` as a decimal fraction for each market, including zero for fee-free trading. Fees are charged in dollar equivalents by price level. With the default exponent of 1 the calculation follows the [published fee schedule](https://docs.polymarket.com/trading/fees).

```text
fee = round_to_5_decimals(shares × rate × (price × (1 − price)) ^ exponent)
```

Use `takerFeeExponent: 2` only to model a historical schedule you have independently established. A share buy reserves the principal and fee at its cap. A dollar buy conservatively reserves its principal plus principal times the rate. Unused reservations are returned during reconciliation. An unfinanceable rounding difference is flagged. Maker trading fees are zero. Only explicit rebates enter reported rebate income.

A [binary position](https://docs.polymarket.com/trading/positions/how-positions-work) splits one dollar into one share of each outcome. Merging reverses this transfer. Operations reserve cash or both token quantities in flight. The optional split basis assigns part of a pair's cost to leg 0 and defaults to 0.5. It changes FIFO attribution, while total economics stay unchanged.

Set `operations` and `redemption` independently to `recorded` or `model`. Each defaults to recorded when its receipt type is present, otherwise model. For incomplete real recordings, explicitly choose recorded mode. Modeled operations succeed after the configured delays. Recorded operations require the signed cash and share deltas specified in [the tape guide](replay.md). A recorded payout can remain due after resolution. Claims count toward equity but cannot fund another trade until credited. A chain fee can be charged on a failed operation.

## Execution scenarios

The three [built-in profiles](../src/scenarios.mts) are illustrative. Use matched, earlier recordings to set your own assumptions. Frozen observations and seeds help isolate differences. Fixed delays are not measurements of production latency.

| Option | Meaning |
| --- | --- |
| `name` | Unique path name. Each path starts with the same cash and a fresh callback. |
| `makerDepth` | `overlap` takes the maximum equivalent depth ahead. `sum` treats displays as separate volume. |
| `queueAheadFraction` | Fraction of visible external depth ahead at entry, from 0 to 1. Default 1. |
| `cancelCreditFraction` | Fraction of estimated withdrawals credited as queue advancement. Default 0. Positive values can over-credit a decrease that precedes a print. |
| `takerDepthFraction` | Executable share of displayed depth, default 1. |
| `maxBookAgeMs` | Maximum depth age at order arrival, using the older required native stream. Built-ins use 5 seconds. Omission on a custom path disables this check. |
| `maxRestingGapMs` | Maximum gap in public market traffic while a quote rests. The built-ins use 5 seconds. Omit to disable on a custom path. A quiet market can also trigger this conservative check. |
| `latency` | Fixed `placeMs`, `placeAckMs`, `cancelMs`, `cancelAckMs`, `noticeMs`, `minedAfterNoticeMs` and `mergeMs`. Missing ACK delays equal the corresponding effect delay. Other omissions mean zero. |
| `samples`, `seed` | Supply [empirical delay arrays](replay.md#your-own-timing-model) instead of `latency`. Repeat the profile under distinct names and seeds to compare draws. |
| `splitMs`, `redemptionMs` | Delays before modeled split inventory or winning-claim credit is available. |
| `splitFeeUsd`, `mergeFeeUsd` | Modeled per-operation expenses. Default zero. |

A long gap leaves a `restingFeedGap` entry with the first affected interval and order IDs. The runner checks silence before applying the next public update, including a possible fill, and on cancellation or expiry. A quote leaving the book before the threshold does not flag subsequent silence.

Recorded command timing overrides the profile for that command. An ACK without an independent effective time supplies a late bound. An unanswered request stays unresolved. Do not treat a path with no fills as proof that risk disappeared through better trading.

## Outputs

Each run creates a new directory. `--out DIR` requires a new destination. The default appends a suffix on repeated runs. Exit code 0 indicates completed evaluation, 1 indicates a command or input error and 2 indicates incomplete evidence with diagnostic files written.

| File | Contents |
| --- | --- |
| `report.html` | Local English/Chinese viewer with scenario tabs, keyboard and touch curve inspection, market search and tail-event drill-down. |
| `summary.json` | Run and tape fingerprints, model settings, per-path metrics, market accounting, curves and commands. |
| `audit.ndjson` | Ordered evidence for dispatch, venue effect, rejection, matching, cancellation, notices, settlement and credits. |
| `orders.csv` and `fills.csv` | Requested amount, initial response, traded shares, VWAP, fees, and execution-level evidence. |
| `markets.csv` | Both conditional payouts, final P&L, cost components, peak exposure and data issues. |
| `equity.csv` | Settled and settlement-floor cumulative P&L and drawdown in USD. |
| `latency.csv` and `tails.csv` | Latency distributions and up to ten observations per metric at or above p99. The tail table includes units, queue size, fill size, price improvement, market loss and both drawdown series. |
| `SHA256SUMS` | File digests written after all outputs. Use `shasum -a 256 -c SHA256SUMS` inside the directory. |

The primary net excludes rebates. It sums FIFO sales, merged-pair profit, held-pair profit and directional settlement, then subtracts fees. The engine independently reconstructs both payout cases from cash transfers and fills. It reconciles final cash plus unredeemed claims against initial cash, posted rebates and economic P&L. Inconsistent accounting raises an error. Missing evidence withholds the affected market and aggregate score. Conditional results in the report use economic matches at the cutoff. If the local wallet still awaits a fill notice, `noticedNetIfWinner` retains the amounts known from notifications. One path produces a point result, while two or more complete paths produce a minimum and maximum. These are full-run scenarios, with no market-by-market cherry-picking.

Settled drawdown uses the last economic event per resolved market, combining simultaneous finalizations. The settlement floor values each still-open market at its less favorable payout after every economic event. Both curves start at initial cash and express P&L relative to it. Maximum dollar drawdown and maximum percentage drawdown are each maximized separately. The latter uses the corresponding equity high-water mark. The worst 5% mean averages the lowest `ceil(0.05 × market count)` net results, including flat markets in the population.

Latency percentiles use nearest rank and show the sample count. An empty series has null quantiles. Market losses count profitable and flat markets as zero loss. Drawdown ranks use curve events without time weighting. Missing ACKs and unfinished events are not assigned zero delay. Order fill rate uses submitted orders, with local rejections reported separately. Gross maker and taker volumes describe execution roles. FIFO profit components describe inventory disposition. Neither alone measures the causal value of a signal.

The tape and run digests cover normalized inputs, configuration, strategy identity and engine version. The CLI hashes the top-level strategy file. Pin its imports, external inputs and code revision separately. JSON and journal inputs are read in memory. For larger archives see [long recordings](#long-recordings).
