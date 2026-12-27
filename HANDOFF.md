# HANDOFF.md — 交接索引（正文不在这里）

> 2026-12-12 索引化（N20）：正文已归档到 [docs/交接记录-20261028至1114.md](docs/交接记录-20261028至1114.md)；
> 新的交接写 `handoff/<taskId>.json`。本文件只回答"去哪找"，**超过 8 KB 会被 verify 判红**。
> 规则：长任务收尾**不写单 = 下一个会话找不到你**（见 [docs/交接单规范-20261212.md](docs/交接单规范-20261212.md) §四）。

## 一、最近交接单（机器可校验，真源）

| 日期 | 单号 | 状态 | 一句话 |
| --- | --- | --- | --- |
| 12-12 | `handoff/coop-maturity-20261212.json` | working | 多 agent 协同成熟度 84/100，逐条补判据（N1–N19） |

- 看全部：`node scripts/handoff-check.mjs --days 30`
- 查一件事的来龙去脉：`node scripts/trace.mjs show <traceId>`
- 状态流转由 `handoff-check.mjs` 强制（终态锁定 + 白名单），账本在 `state/handoff-status.json`

## 二、接手一个任务的最短路径

1. `node scripts/handoff-check.mjs` —— 有哪些单、哪张还 `working`；
2. 读那张单的 `goal / done / todo / verify / files`；
3. `node scripts/verify.mjs --changed` —— 当前门禁红在哪；
4. 动共享文件前：`node scripts/task-lease.mjs guard <文件> -d "<这次干什么>"`。

## 三、历史正文（2026-10-28 至 2026-11-14 的运营交接年鉴）

[docs/交接记录-20261028至1114.md](docs/交接记录-20261028至1114.md)

里面是当时的现场记录：桥接/QQ/SnowLuma 恢复顺序、1261 超长根因、SDK 段格式修复、群聊任务堆积三层修复、一次唤醒多条消息的三层改法。**环境已变，只作查证，不要照抄当操作手册。**

## 四、为什么退化（一句话）

17 KB 的年鉴没人读得完；下一个会话真正需要的是"哪张单还开着、怎么算做完"——那是 json 的活，不是 md 的活。
