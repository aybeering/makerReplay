# makerReplay

[English](README.md) · [回放格式与模型假设](docs/replay.md) · [MIT 许可证](LICENSE)

盘口在你的挂单价成交了，到底有几份轮到你？

**makerReplay** 用二元预测市场的两边盘口回放限价挂单。每张单都能查到到达时估计有多少份排在前面、哪笔公开成交分给了它，以及成交后的现金或份额何时可用。你可以提供自己的挂撤单记录，也可以接入自己的决策函数。仓库内的委托和行情全部是合成示例。

## 直接跑 11 份成交

在仓库根目录运行以下命令。需要 **Node.js 24 或更高版本**。示例和测试都能离线运行，无须安装依赖、注册账户或配置密钥。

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

两边盘口各显示前方有 2 份。先挂 5 份 0.60 美元的 Up 卖单，再挂 5 份 0.40 美元的 Down 买单。这两个报价在模型中排同一条队。同一笔 11 份成交在两个盘口各播报一次，引擎只分配一次。默认把两边显示的挂量相加，扣掉前方 4 份，两张单依次成交 **5 份和 2 份**，第二单还有 3 份未成交。

如果两边显示的是同一批挂单，可以改用重叠深度假设。这次只有 2 份排在前面，两张单成交 5 份和 4 份，合计仍是 **2 + 5 + 4 = 11**。两个命令读取同一份[可编辑的行情和委托](examples/elevenShares.json)，屏幕上的数字来自实际回放结果。

```sh
node examples/elevenShares.mts --mirrored-depth
```

## 回放自己的挂单

从示例 JSON 开始，替换市场规则、行情和挂撤单指令。时间单位为毫秒，每条行情分别记录交易所发生时间和本地收到时间。下面的命令打印成交明细，并把逐笔记录写入一个新文件。

```sh
node bin/replay.mts examples/elevenShares.json --audit audit.json
```

也可以在代码里导入引擎。

```ts
import { readFileSync } from 'node:fs';
import { parseTape, replayMaker } from './src/index.mts';

const tape = parseTape(JSON.parse(readFileSync('examples/elevenShares.json', 'utf8')));
const result = replayMaker(tape);
console.table(result.audit.filter(event => event.kind === 'match'));
```

如果行情文件里没有预先记录的委托，可以向 `replayMaker` 传入同步的 `strategy` 回调，或者使用 `--policy` 加载自己信任的本地模块。回调只会收到该时刻已经可见的行情和回报。

## 回放如何处理成交和资金

- 两边等价的报价共用一个队列。同价、同方向的逐笔成交先消耗前方挂量，再按先后分给自己的单。盘口挂量减少本身不会产生成交。
- 挂单生效时入队，撤单在途期间依然可能成交。成交、收到成交回报、份额到账分别计时。
- 多个市场共享一个模拟钱包。买单预占现金，卖单预占份额。拆分、合并和兑付都可以按回执入账。
- 公开深度只能估计排队位置。行情断档或成交归属不清时，逐笔记录仍然保留，相应场次不计算净收益。

默认回放的额外延迟为零。你可以提供每笔委托的实测时标或自己的延迟样本。仓库不包含交易信号、调优参数、交易凭据或实盘下单接口。详细字段和计时规则见[格式说明](docs/replay.md)。

## 测试与构建

```sh
node --test "tests/*.test.mts"
```

测试覆盖成交去重、互补盘口、部分成交、撤单竞态、跨市场资金占用、延迟到账、日志恢复和可重复的延迟抽样。需要分发 JavaScript 和 TypeScript 类型声明时，再执行以下命令。

```sh
npm ci
npm run build
npm pack
```

需要自己录行情时，可使用[公开行情录制器](docs/recording.md)订阅 Polymarket 的公开市场频道。只有录制需要联网。
