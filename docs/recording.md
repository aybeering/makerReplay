# Record public market messages

The recorder connects to the [public Polymarket market WebSocket](https://docs.polymarket.com/market-data/realtime-data). It subscribes to two outcome asset IDs and captures snapshots, depth changes, best prices, trade reports, rule changes and resolution messages. It needs no credentials.

1. Create a market specification with the fields shown below. Replace the placeholder asset IDs, condition ID, times and market rules with those supplied for the market you want. Keep the two tokens in your intended outcome order.
2. Run the recorder. Set the opening cash to the simulated balance you plan to use when replaying the file.
3. Read the resulting journal with the offline replay CLI. For simulated orders, pass a local callback with `--policy`.

```json
{
  "id": "YOUR_CONDITION_ID",
  "tokens": ["YOUR_FIRST_ASSET_ID", "YOUR_SECOND_ASSET_ID"],
  "openMs": 0,
  "endMs": 100,
  "tickSize": 0.01,
  "minSize": 1
}
```

```sh
node bin/record.mts market.json capture.ndjson --seconds 60 --cash 10
node bin/replay.mts capture.ndjson --journal
```

Real market times are Unix milliseconds. A short recording started mid-market demonstrates the feed and will be marked as partial. For full coverage, start before the trading window and continue through the close or an observed outcome. An interrupted connection leaves a gap in the journal. Running the same command again can append to the same unresolved market. The opening cash and market identity must agree.

The recorder timestamps receipt with a monotonic clock and writes UTC anchors. By default their UTC uncertainty is unknown. When an independently measured upper bound for the workstation's UTC error is available, pass it in milliseconds with `--clock-error-ms`. A journal with unverified or inconsistent anchors is flagged in the replay. A simulation without orders naturally has no fills.
