# Contributing

Use a clean checkout and Node.js 24 or newer. Runtime code uses the Node standard library. TypeScript and Node declarations are pinned development tools.

```sh
npm ci
npm test
npm run check
npm run check:package
```

The archive check compares package contents with tracked source paths. Stage new files intended for distribution before running that check. It installs the tarball locally with networking disabled, type-checks a consumer and exercises the command-line tools.

## Where changes belong

| Area | Code | Primary check |
| --- | --- | --- |
| Observations, requests and wire formats | [contracts](src/contracts.mts), [validation](src/validation.mts), [public feed](src/publicFeed.mts) | Native token and clock fields survive normalization. |
| Event order | [timeline](src/clock.mts), [replay](src/replay.mts) | Dispatch, effect and local visibility have explicit ordering. |
| Matching | [admission](src/admission.mts), [maker FIFO](src/makerQueue.mts), [binary book](src/orderBook.mts), [sweep](src/taker.mts) | One unit of trade or displayed depth cannot fill two orders. |
| Balances | [wallet](src/wallet.mts), [risk ledger](src/risk.mts) | Both possible payouts reconcile with cash and claims. |
| Experiments | [scenarios](src/scenarios.mts), [runner](src/backtest.mts), [statistics](src/statistics.mts) | Each scenario starts fresh and incomplete evidence is visible. |
| Outputs | [export](src/export.mts), [offline viewer](src/ui/report.mts) | The report agrees with the raw audit and works without network access. |

For a matching or accounting change, include a small synthetic case with hand-computable fills, balances and a failure case. For example, show why a cancel was too late or a missing snapshot prevents scoring. Prefer a deterministic test over adding a fitted constant. For a schema change, describe migration and account for the existing maker CLI and journal reader.

## Data boundary

Use synthetic, redistributable fixtures only. Keep credentials, production logs, personal recordings, strategy modules and generated reports outside the commit. The checkout ignores `local/` and `reports/`. Inspect both the staged files and the package listing. Never run an untrusted strategy module. No live account or API key is needed to contribute.
