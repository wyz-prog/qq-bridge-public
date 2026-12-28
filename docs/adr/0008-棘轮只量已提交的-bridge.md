# 0008 棘轮只量「已提交」的 bridge.js：`--committed`

- 状态：已采纳（2026-12-11）
- 决策人：魏衍喆
- 关联：`scripts/arch-gate.mjs`、`scripts/verify.mjs`、ADR-0002（上涨必须写理由）、`docs/租约系统为什么没拦住-20261211.md`

## 背景

2026-12-11 下午，`/srv/qq-bridge` 上有两个 agent 同时在改 `src/bridge.js`。这边在抽模块、修测试，那边在加「视觉会话角色重置」和「群聊 preset 告警节流」。

结果是我的 `verify` 在 90 分钟里红了三次：

| 时刻 | 事件 | 棘轮报的 |
| --- | --- | --- |
| 16:1x | 抽完 `text-split.js`，上限下调到 42,055 | 绿 |
| 16:4x | 对方加视觉角色重置 +29/−6（未提交） | 红：涨了 23 行 |
| 17:0x | 抬到 42,078 后对方又 +2 | 红：涨了 2 行 |
| 18:3x | 抬到 42,080 后对方又 +4 | 红：涨了 4 行 |

棘轮本身没做错，它看见行数涨了就报。问题在于**它把别人的在途改动记到我头上**：我每次都得替对方抬一次上限，而上限是不能随便抬的——它是这个仓库唯一的"别再把 bridge.js 撑大"的机械约束。

更麻烦的是抬限的时机：如果对方随后又回撤几行，上限就永久虚高了；如果不抬，我自己的校验永远是红的，久了就会有人用 `--no-verify` 绕过，那才是真损失。

## 决策

1. **`arch-gate` 加 `--committed`**：`bridge.js` 的行数、SHA 取自 `git show HEAD:src/bridge.js`，不看工作树。
2. **默认仍然是工作树**。理由：工作树模式能当场抓住"我正在把 bridge.js 撑大"这件事，这比"提交后才拦"早一个身位，是棘轮最值钱的部分。`--committed` 是并发场景下的显式开关，不是默认放宽。
3. **`--committed` 必须把差值说出来**：输出里报 `工作树另有 ±N 行未提交改动不计入`，并在 `--json/--jsonl` 里给 `bridgeFrom`、`worktreeExtra` 两个字段，让机器可验、让人能一眼看出这 4 行是谁的。
4. **工作树还有未提交增量时，不建议收紧上限**。否则等对方提交，同一批行会被判成"又涨了"。
5. **取不到 HEAD 时退回工作树并标记 `bridgeFallback`**，不因此判红。门禁自身出问题不能变成阻塞源（与 `coord-hook` 的 fail-open 同一条原则）。

## 后果

- 并发编辑期间：`node scripts/verify.mjs --committed` 只对我提交的部分负责；提交后默认模式自然变绿。
- 单人工作时不需要这个开关，行为与以前完全一致。
- 它解决的是"记账错误"，**没有解决"两个 agent 同时改一个文件"**——租约系统那层的失效原因是另一件事，见 `docs/租约系统为什么没拦住-20261211.md`。
- 回归保护：`scripts/test-arch-gate-committed.mjs`（2 条断言，已接入 `check:core`）。它专门防"开关静默退化成工作树模式"——那种退化看起来就像棘轮莫名其妙乱红。

## 验证

```
node scripts/arch-gate.mjs                  # 工作树：bridge.js 42084 行 → 红（对方未提交的 +4）
node scripts/arch-gate.mjs --committed      # HEAD：bridge.js 42055 行 → 绿，附"工作树另有 +29 行不计入"
node --test scripts/test-arch-gate-committed.mjs   # 2 passed
node scripts/verify.mjs --committed         # 6 步全绿
```