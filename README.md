# makerReplay

[简体中文](README.zh-CN.md) · [Replay format and assumptions](docs/replay.md) · [MIT license](LICENSE)

A trade went through at your limit price. How many shares reached your order?

**makerReplay** replays passive limit orders against the two books of a binary prediction market. It shows the estimated queue ahead at arrival, the public trade behind each simulated fill, and when the resulting cash or shares become available. Supply recorded order instructions or a callback of your own. All bundled market data and orders are synthetic.

## Run the 11-share example

From the repository root, run this with **Node.js 24 or newer**. The example and tests work offline without installing packages or creating an account.

```sh
node examples/elevenShares.mts
```

```text
2 trade reports | 1 unique trade | 11 shares
Depth uses the sum of the two displays.
4 shares ahead of the first order
sellUp  SELL up at 0.60  filled 5 of 5
buyDown  BUY down at 0.40  filled 2 of 5
4 + 5 + 2 = 11 shares accounted for
```

The two books each display 2 shares ahead. Selling Up at 0.60 and buying Down at 0.40 compete in the same queue in this model. We place a 5-share sell first and a 5-share buy second. The same 11-share trade is reported on both books. With 4 shares ahead, 7 reach our orders, in arrival order. The second order still has 3 shares unfilled.

If the same 2 resting shares appear on both books, try the overlapping-depth assumption. The same trade now splits **2 + 5 + 4 = 11**. Both runs use the same [small, editable tape](examples/elevenShares.json). The example computes its output from the replay audit.

```sh
node examples/elevenShares.mts --mirrored-depth
```

## Replay your orders

Copy the example JSON and replace its market metadata, public events and commands with yours. Timestamps are milliseconds. Each feed input has both a local receive time and an exchange time. Run the CLI to see the fills and save the complete order history to a new file.

```sh
node bin/replay.mts examples/elevenShares.json --audit audit.json
```

You can also use the engine directly from a checkout.

```ts
import { readFileSync } from 'node:fs';
import { parseTape, replayMaker } from './src/index.mts';

const tape = parseTape(JSON.parse(readFileSync('examples/elevenShares.json', 'utf8')));
const result = replayMaker(tape);
console.table(result.audit.filter(event => event.kind === 'match'));
```

For a tape without recorded commands, pass a synchronous `strategy` callback to `replayMaker`, or use `--policy` with a trusted local module that default-exports one. It receives only observations available to it at that time. The [input and timing guide](docs/replay.md) covers cancellations, receipts, missing data, and how to supply your own latency measurements.

## What the engine accounts for

- **Queue and trade volume.** Both outcomes share an economic price queue. Matching public prints consume visible shares ahead and then fill your orders first-in, first-out. A depth reduction alone creates no fill.
- **Time.** Orders enter the queue when they take effect. A trade may arrive while a cancellation is in flight. The strategy sees public data at local receipt and fills at their modeled notification time.
- **Capital.** Markets share one simulated cash balance. Buy orders reserve cash, sell orders reserve shares, and a fill can precede asset availability. Split, merge and payout entries support receipt-based accounting.
- **Evidence.** The audit retains the input trade identity for each match. Gaps or trades with ambiguous identities can make the market's net result unavailable. Public depth gives an estimate of queue position. Private exchange priority is unobserved.

The default replay assumes zero added latency. Recorded per-order timing and caller-supplied latency samples are supported. There are no trading signals, tuned profiles, exchange credentials or order-submission routes in this repository.

## Tests and optional package build

```sh
node --test "tests/*.test.mts"
```

The tests exercise duplicate prints, complementary orders, partial fills, cancel races, shared cash, delayed settlement, interrupted journals and seeded latency sampling. To build distributable JavaScript and TypeScript declarations, install the locked development tools.

```sh
npm ci
npm run build
npm pack
```

## Optional public market recording

The [recorder](docs/recording.md) reads Polymarket's public market WebSocket into an append-only journal. It requires internet access. The offline example, replay engine and tests do not connect to the exchange.
