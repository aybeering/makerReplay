# Replay format and assumptions

[Back to the example](../README.md) · [Complete example input](../examples/elevenShares.json) · [TypeScript contracts](../src/contracts.mts) · [Full backtest](backtesting.md)

This guide covers the shared tape and the low-level replay defaults. For measured portfolio ranges, automatic operation models and reports, use [the backtest runner](backtesting.md).

## Tape version 1

The JSON tape contains `version` set to `1`, nonnegative opening `cashUsd`, a `markets` array and an `inputs` array. A market provides a unique `id`, the ordered pair of outcome asset IDs in `tokens`, `openMs`, `endMs`, `tickSize` and `minSize`. An optional `quoteFromMs` allows orders ahead of the open. Prices are dollars per share. The book uses 0.0001-dollar price keys. Wallet quantities and cash are rounded to millionths. Token indices 0 and 1 refer to the first and second outcomes supplied by the caller.

By default both native snapshots must arrive before trading. For a capture deliberately subscribed to one token, set `depthLeg` on that market to 0 or 1. The selected token supplies all depth and top quotes. A trade on either token still enters the common queue. An unexpected second depth source is invalid. The report labels single-stream markets. Do not enable this setting to recover a broken dual subscription.

Each input has a `market` ID and local receive time `at` in milliseconds. Relative time is convenient for fixtures. Real recordings use Unix milliseconds on both clocks.

| Input kind | What it supplies |
| --- | --- |
| `public` | A raw public WebSocket `frame` as a string, object or array. The parser expands it using `market` and local `at`. See [the frame example](../examples/publicFrames.json). |
| `feed` | A native outcome's `book` snapshot, absolute `price_change`, `best_bid_ask` update, or `last_trade_price` print. The event also carries `assetId` and exchange `timestamp`. |
| `command` | A `place`, `take`, `cancel`, `split` or `merge` action. Places carry a globally unique ID, leg, side, price and size. A cancel references the original order ID. |
| `signal` | A caller-defined payload delivered to a callback at the received time. |
| `rules`, `gap`, `outcome` | A rule update, an observed break in coverage, or an observed resolution. The winning leg is 0 or 1. |
| `chainReceipt` | Operation ID, receipt ID, success flag and a fee. Successful split/merge receipts include the signed cash delta and both token deltas. |
| `payout`, `rebate` | A separately identified cash receipt. Replaying the same receipt does not credit it twice. |

Two initial native book snapshots establish visible depth. The engine consumes quantity from matching prints, including partial fills. Provide an exchange execution ID when available. Otherwise, the model normalizes the transaction hash, side, price and size across both outcomes to identify duplicates. Ambiguity that affects a working order is flagged. Market-specific limits, fees on receipts, cash balances and orders come from the caller. Maker fill accounting in this model assumes zero trading fees. An order that can take requires an explicit market `takerFeeRate`. See [order behavior](backtesting.md#order-behavior).

## Queue depth and clocks

Selling the first outcome at price `p` and buying the second at `1 − p` share a queue. The default sums the two displayed depths. Pass `mirroredDepth: true` or `--mirrored-depth` when modeling both feeds as displays of the same depth. It takes the larger displayed value. Public data alone does not reveal exact queue priority.

Exchange timestamps determine matching order. Local receive times determine what the callback can see. Within one exchange millisecond, public trades precede new arrivals and effective cancellations. Cancel-and-replace gives the new order a fresh place in the queue. A recorded request may set `timing.ackAt` and, when independently known, `timing.effectiveAt`. An acknowledgement alone supplies a late bound for venue effect. A missing acknowledgement is represented by `ackAt: null` and leaves the result unresolved.

The default horizon is the last input's receive time. Pass `until` or `--until` to include later scheduled notices. Having reached expiry alone supplies no winning outcome. If evidence is incomplete, inspect the per-market `issues` list. Affected markets return `scoredNetExRebate: null`. The portfolio total is also withheld. The audit keeps order arrivals, matches, receipt times and collateral movements available for inspection.

## Your own timing model

Use `fixedLatency({ placeMs, cancelMs, noticeMs, minedAfterNoticeMs, mergeMs })` for a controlled experiment. Omitted delays are zero. Use `sampledLatency(samples, seed)` to supply empirical delays. The same inputs and seed reproduce the same audit. The CLI accepts `--samples FILE --seed N`.

The sample file has three nonempty arrays. All times are nonnegative milliseconds.

- `requests` holds pairs of `placeMs` and `cancelMs`.
- `fills` holds pairs of `noticeMs` and `minedAfterNoticeMs`.
- `merges` holds delays that apply only if the library caller enables `modelMergeReceipts` for hypothetical successful, zero-fee merges. The default waits for supplied receipts.

If you have only summary quantiles, the optional `buildQuantileSamples` helper interpolates a synthetic distribution between the supplied minimum, median, 95th percentile, 99th percentile and maximum.

For optional activity-based sampling, supply `activity.options` with your own `blockMs`, `referenceBlocks` and `quantile`, plus an `activity.profile` with quiet and active samples for placing and cancelling (`quiet` and `pulse`). The series string matches a market's slug or its prefix followed by a hyphen. An empty string accepts all series. Dispatch uses strictly earlier local events. The audit reports the selected sample or the reason it fell back to the unconditional pairs. [Calibration helpers](../src/calibration.mts) align an input tape to dispatch measurements and can exclude replies received at or after a training cutoff.

## Local callbacks

The `MakerStrategy` callback receives an observation, a function returning the current observable wallet, known market rules and a local book accessor. Return zero or more `{ afterMs, action }` decisions. Public prints, private fill notices and available shares are distinct events. Use either a callback or recorded commands in one run. The legacy `maker-replay` command's optional `--policy` flag executes the local module you specify. When passing existing cash or chain receipts alongside that callback, use `--use-receipts` only for receipts belonging to those decisions.
