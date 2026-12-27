# 0037 bridge.js 触顶的处置：抽模块，不抬上限

- 状态：已采纳（2026-12-12）
- 决策人：主 agent
- 关联：`src/bridge.js`、`src/dsh/dsh-snapshot.js`、`scripts/arch-gate.mjs`、`scripts/test-dsh-snapshot.mjs`

## 背景

`src/bridge.js` 有 41907 行硬上限，arch-gate 只许降不许升——这是这套代码唯一挡住"上帝文件继续长大"的闸。今天这个闸被顶穿了 12 行，成因是我自己：提交 `b02a7ce` 时用 `git commit -- src/bridge.js`，把另一位 agent 在我看 diff 之后、提交之前刚写进工作树的 13 行"B2 现场快照"一并带进了 HEAD。工作树和 HEAD 一起到 41919，门禁红在「架构棘轮」。

处置有几条路，判断如下：

| 做法 | 代价 |
| --- | --- |
| 抬上限到 41919 | 一次抬就会抬第二次，棘轮从此失效 |
| 删掉那 13 行 | 删的是别人在途的功能，B2 快照是给抖动对账用的现场证据 |
| 把 13 行压成 5 行塞回去 | 省的是 8 行，仍超 4 行，且把可读性换行数 |
| 抽成模块，bridge 只留一行接线 | 净 −12 行回到上限，功能等价 |

选最后一条。抽成 `src/dsh-snapshot.js`（`recordDshUnavailable`），把依赖（`STATE_DIR`、`probeDshPort`、`api.baseUrl`、`socialV2` 的会话数）当参数传进去，bridge 里只留一行 `try { await recordDshUnavailable({...}); } catch {}`。

## 决策

1. **bridge.js 触顶时不许抬上限**。要么抽模块、要么删等价行数，二选一；抬上限需要单独 ADR 并写明为什么这批代码不能进模块。
2. 抽模块时 **import 必须零行增量**：新模块的 import 合并到已有 import 那一行（`import { a } from './x.js'; import { b } from './y.js';`），否则"抽走 13 行、加回 1 行 import"只省 11 行，仍差 1 行。
3. 抽完必须补行为测试，**"行数没涨"不算证据**。`scripts/test-dsh-snapshot.mjs` 覆盖正常采集、probe reject、apiBase 非法三种情况，8 条断言。
4. 提交前重新 `git diff --stat <file>`——上一份 diff 是 +3/−3，提交时实际 +18/−3，中间那 13 行是别人写的。`git commit -- <path>` 带的是该文件工作树的**全部**改动，不是"我改的那几处"。

## 后果

- 好：bridge 回到 41907，棘轮仍然是棘轮；B2 快照采集逻辑有了独立单测（原来它混在 4 万行里，一行 catch 吞掉所有异常，没人知道它有没有真跑过）。
- 坏：多了一个文件和一个跨文件调用，读 bridge 的人看到 `recordDshUnavailable` 要跳一次。另外这次是**别人在途的代码被我抽走结构**——如果他们正准备继续改那 13 行，需要先看 `src/dsh-snapshot.js`。

## 验证

```bash
node scripts/arch-gate.mjs
# 期望：【arch-gate】✅ 没变坏　评分 73/100｜ bridge.js 41907 行（上限 41907）

node scripts/test-dsh-snapshot.mjs
# 期望：8 passed / 0 failed

node scripts/verify.mjs --committed
# 期望：全绿（架构棘轮 PASS）
```