# makerReplay

[English](README.md) · [撮合与核算规则](docs/backtesting.md) · [录盘格式](docs/replay.md) · [MIT 许可](LICENSE)

**用同一份行情、同一套策略和相同的初始资金，比较不同执行条件下的组合盈亏。** 回测按整条资金路径选出最高和最低结果，保留没有成交、缺少证据和可能亏损的场次。

策略在本地收到消息后才作决策，订单到达交易所时才参与撮合。挂单、吃单、拆仓、合仓和结算共用一个账户。引擎无需运行时依赖、交易账号或密钥，不会发送真实订单。

## 一条命令体验回测

准备 Node.js 24 或更高版本。克隆后可以直接运行示例，无需安装依赖。

```sh
git clone https://github.com/aybeering/makerReplay.git
cd makerReplay
npm run backtest
```

用浏览器打开终端打印的 `reports/<编号>/report.html`。右上角可以切换语言。示例的 24 场盘口、订单、延迟和结果全部为合成数据。

![离线报告展示情景比较、累计结算损益和回撤](docs/report-zh.png)

| 演示情景 | 扣费后净损益，美元 | 最大结算回撤，美元 | 成交笔数 | 下单回执 p99 |
| --- | ---: | ---: | ---: | ---: |
| Fast | −5.00136 | 20.00068 | 44 | 0 毫秒 |
| Reference | −4.08136 | 19.04068 | 40 | 200 毫秒 |
| Stress | −4.359732 | 17.1109 | 40 | 800 毫秒 |

这组订单在最快情景下亏得最多。**区间只覆盖本次测试的执行假设**，没有实盘覆盖概率。盘口断档、回执冲突、结算结果缺失等问题会阻止总区间出具，同时保留逐笔记录。

挂单排队期间，公开成交价有时会穿过你的报价。默认模式保留疑点，暂停给出总区间。在原命令后加 `--crossing-sensitivity`，可单独比较“仅按同价成交量排队”和“把穿价成交量优先分给更优报价”两种假设。报告按情景列出净损益差额。只有盘口变动、没有成交记录时，两条路径都不会凭空成交。详见[穿价处理](docs/backtesting.md#crossing-sensitivity)。

## 用 Studio 查看回测

[Studio](studio/README.md) 提供策略总览、多策略对比和单场盘口回放。在仓库根目录单独安装前端依赖即可。回测引擎和内置报告可以独立使用。

```sh
npm ci --prefix studio
npm run studio
```

用浏览器打开 `studio/dist/index.html`。这组独立演示在同一份 52 场合成行情上对比三种下单方式。查看已有回测时，在 `npm run studio --` 后传入报告目录。加上 `--tape` 和原始录盘文件路径即可查看盘口。**生成的 HTML 请保留在本地。** 文件内含回测数据，以及随报告载入的逐笔记录和盘口数据。

## 接入自己的策略

先运行一个能手算核对的例子。输入文件直接包含带本地接收时间的公开 WebSocket 消息。

```sh
npm run backtest -- examples/publicFrames.json --strategy examples/oneOrder.mts --config examples/scenarios.json
```

[示例策略](examples/oneOrder.mts)看到完整盘口后，提交一笔限价 0.52 美元、数量 5 份的买单。[完整深度情景](examples/scenarios.json)先吃到 2 份，剩余 3 份排队后成交。可用深度减半时，吃到 1 份、挂成 3 份，最后 1 份到期。手续费只计入主动成交的部分。可在[输入文件](examples/publicFrames.json)中逐条核对行情。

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

每个情景重新创建一次策略。`book()` 返回策略当时已经收到的、以第 0 个结果计价的合并盘口。`wallet()` 区分持有份数、可卖份数、冻结资金和可用现金。下单时，`leg` 是 `market.tokens` 中的 0 或 1，价格按指定结果填写。

| 调用 | 含义 |
| --- | --- |
| `orders.maker(id, leg, side, price, size)` | 只挂单。到场时会立即成交的报价被拒绝。 |
| `orders.limit(id, leg, side, price, size)` | 先按限价逐档吃单，余量排队。 |
| `orders.taker(id, leg, side, price, size, 'FAK')` | 按份数执行。FAK 接受部分成交，FOK 要求全部成交。 |
| `orders.buyUsd(id, leg, maxPrice, dollars)` | 按美元本金买入，手续费另行预留。 |
| `orders.cancel(id)` | 发送撤单请求，撤单生效之前仍可能成交。 |
| `orders.split(id, size)` 和 `orders.merge(id, size)` | 冻结现金或成对份额，操作完成后才可复用。 |

`maker` 和 `limit` 的最后一个可选参数是 GTD 签名过期时间，单位为毫秒。可能吃单的市场必须填写 `takerFeeRate`，免手续费也要明确填 0。每笔订单按到达时有效的价格步长审核。历史数据没有变更事件时，可显式选择 `tickPolicy: 'infer-extremes'`，在 0.01 和 0.001 两种步长之间推断。公开成交价严格高于 0.96 或低于 0.04 时采用 0.001，其余采用 0.01。明确的变更事件优先。报告会列出推断的次数。

## 结果怎么看

- **先看区间和成交覆盖。** 同一情景按自己的资金和到账时间跑完整个日历。没有成交的情景会单独标明。
- **切换两条曲线。** 结算曲线按各场结果最终计入的时间累计。最坏结算曲线在每次持仓变化时，假设所有未决市场分别按对当前持仓最不利的结果兑付。
- **查看收益归因。** 卖出、合仓、持有配对和单边余仓分别核算。主结果扣除费用，不含返佣。选择不同的拆仓成本分配会改变分项，组合净额不变。
- **查异常事件。** 延迟表显示样本量以及 p50、p90、p95、p99 和最大值。点击尾部事件或市场编号即可核对订单和资金变化。没有样本时显示横线。
- **保留复核材料。** 每次运行都新建目录，包含离线网页、`summary.json`、逐笔 `audit.ndjson`、订单、成交、逐场损益、净值、延迟和尾部事件六张 CSV 表，以及文件校验清单。

## 在研究代码中调用

```ts
import { demoTape, runBacktest, writeBacktestReport } from './src/index.mts';

const report = runBacktest(demoTape(), { strategyId: 'synthetic-demo' });
console.log(report.range);
console.log(writeBacktestReport(report));
```

可以传入包含指令的录盘，或者在不含指令的行情上使用 `{ strategyFactory: createStrategy }`。已有独立录盘格式时，用 `--reader local/read.mjs` 指定自己的读取函数，直接把原始文件作为输入。只保存一个结果的完整盘口时，在市场信息里明确指定 `depthLeg` 为 0 或 1。只加载自己信任的本地策略和读取代码。个人录盘、策略和回测结果应保存在公开仓库外，或放在已忽略的 `local/` 与 `reports/` 中。

## 旧版入口与验证

```sh
node examples/elevenShares.mts
node examples/elevenShares.mts --mirrored-depth
node bin/replay.mts examples/elevenShares.json --audit audit.json
npm test
npm ci
npm run check
npm run check:package
npm pack
```

11 份成交的例子仍可复算。两边队列相加时为 **4 + 5 + 2**，镜像深度重叠时为 **2 + 5 + 4**。`replayMaker` 和 `maker-replay` 保留录盘回放入口。[公开行情录制器](docs/recording.md)需要网络，离线回测无需连接交易所。

在另一个项目中执行 `npm install /path/to/binary-maker-replay-0.2.0.tgz` 后即可从 `binary-maker-replay` 导入接口。更多细节见[执行模型](docs/backtesting.md)、[类型定义](src/contracts.mts)和[贡献指南](CONTRIBUTING.md)。
