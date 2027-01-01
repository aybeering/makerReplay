# makerReplay Studio

Studio turns [makerReplay reports](../docs/backtesting.md#outputs) into a single offline HTML file. The UI has its own dependencies and lockfile. The engine, CLI and built-in `report.html` work without Studio.

## Open the synthetic demo

Use Node.js 24 or newer in a source checkout. Run all commands from the repository root.

```sh
npm ci --prefix studio
npm run studio
```

Open `studio/dist/index.html` in a modern browser. No server is required. Depth replay uses the browser’s gzip decompression API. Repeating the command replaces the demo page.

The [demo generator](scripts/demo.mts) uses `runBacktest` to compare three execution policies on the same 52 synthetic binary markets. **Join bid** posts at the best bid and requests cancellation after 700 ms. **Take ask** buys up to four shares at the displayed ask. **Pair hedge** follows the same entry and later buys up to two matching shares of the other outcome. All books, trades, outcomes and timing assumptions are synthetic.

## Inspect saved reports

Try the small [synthetic WebSocket example](../examples/publicFrames.json) with two depth assumptions. Choose new output names each time.

```sh
npm run backtest -- examples/publicFrames.json --strategy examples/oneOrder.mts --config examples/scenarios.json --out reports/limit
npm run studio -- reports/limit --tape examples/publicFrames.json --out reports/review.html
```

Open `reports/review.html`. Select **Visible depth**, then **Replay** on the market row. Look for two shares taken at the ask and three filled later as maker. Switch to **Reduced depth** to see one share expire.

```text
npm run studio -- [DIR ...] [--tape TAPE.json | --journal FILE.ndjson] [--out NEW.html]
```

Pass one to eight report directories. Studio labels each by its directory name. Without `--out`, saved runs get a new `reports/studio-*/index.html`. An explicit output must be a new `.html` file.

| Input | What it enables |
| --- | --- |
| `summary.json` | Required in each directory. Supplies scenarios, risk curves and market totals. |
| `audit.ndjson` | Optional event timeline, including order and fill records. |
| `SHA256SUMS` | Checks the summary and any supplied audit against their manifest entries. |
| `--tape` or `--journal` | Adds the public book and trades from the original JSON tape or recorder journal. All attached runs must match the recording fingerprint and cutoff. |

Reuse the exact JSON tape or journal passed to the backtest. The engine hashes serialized market definitions and normalized events. Reordering object keys can change the fingerprint even when the values look identical.

**Open report** adds a run to the current tab until reload. Select one summary and its optional companions together, or a single serialized `BacktestReport` with embedded audits. Attach depth at build time. Studio never infers a book from fills.

## Read the results

- **Overview** opens on Reference when available. Click the metrics to inspect attribution, drawdowns, fills or latency tails. Net P&L excludes rebates. The range uses whole portfolio paths. It requires at least two scenarios, all complete. Crossing sensitivity is labeled separately.
- **Compare** matches markets by ID. The paired difference is **base minus peer**. Splitting each market’s P&L at zero separates extra profit, new losses, losses avoided and profit forgone. Incompatible runs show an exclusion reason.
- **Replay** shows up to five public price levels per side, normalized to the first outcome. Choose **Venue** or **Receipt** to view books and public trades by exchange time or local receipt time. Step through the order timeline to inspect each simulated fill. The book reflects all updates up to the cursor. Audit records retain their sequence. Displayed depth excludes simulated orders.

Drag across the curve to select markets by finalization time. On the floor curve, the window selects markets with economic events in that interval. The floor values each unresolved position at its less favorable payout. The window uses the base run in Compare. Headline totals cover the whole run. Search, sort or filter the market table before exporting its rows as CSV.

## Validation and privacy

Comparison requires distinct run and strategy IDs, the same engine version, starting cash, cutoff, recording, input count, ordered market definitions, receipt policies and tick policy. Both runs need a complete result with the same scenario name and settings. Studio excludes sampled latency because schema v1 omits the underlying samples.

Studio checks schema v1, totals, drawdowns and ranges. Supplied audit records are checked against the corresponding scenario, orders, market outcomes and fill totals. A matching checksum confirms that the selected file agrees with the supplied manifest. It cannot authenticate its source. Importing a report does not execute a strategy or reproduce its fills.

**Keep generated HTML and CSV files local.** The HTML embeds report data, labels, any loaded audit and the selected book projection. Even without the original tape or strategy code, these can reveal order behavior. Keep personal outputs in an ignored directory such as `reports/`.

## Check Studio

```sh
npm run check --prefix studio
npm test --prefix studio
```

To run browser checks, build the synthetic demo first, then run the following commands from the repository root.

```sh
cd studio
npx playwright install --only-shell chromium
npm run e2e
```

The tests use a browser context with network access disabled. Set `CHROMIUM_BIN` to use an existing Chromium executable.
