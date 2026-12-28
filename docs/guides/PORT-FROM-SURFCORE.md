# 从 SurfCore 移植的评估与清单

> 建立日期：2026-10-28
> 评估对象：`Mieksido/SurfCore` v0.6.17（GitHub，MIT）
> 参照副本：`/home/user\WorkBuddy\2026-10-28-14-40-20\_ref\surfcore`（只读克隆，非本仓库一部分）

## 0. 先说结论

| 判断 | 内容 |
| --- | --- |
| 两者关系 | **同源兄弟分支**，不是两个独立项目 |
| 是否安装 SurfCore | **不建议**。同源双份同跑会抢 3001/3100 端口、抢 `~/.dsh` 数据根、抢 profile 注册面，且拿不到本仓库已有的关系深度 |
| 移植方式 | **模块级择优**，单文件 + 独立单测，绝不整包覆盖（`bridge.js` 已分叉 8028 行） |
| 已落地 | `src/history-catchup.js` + `scripts/test-history-catchup.mjs`（25 条断言通过） |
| 主动机制 | **不换代**。`scheduleProactiveCheckV2` 已覆盖其 90% 闸门，只吸收「每日硬上限」 |

## 1. 同源证据

| 证据 | 内容 |
| --- | --- |
| LICENSE | `Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors`，正文写明「本项目（qq-bridge，将来的 QSH）采用 MIT 许可」 |
| 本仓库起点 | 2026-08-25 `Derpyu520` "Initial public-ready import of qq-bridge" |
| SurfCore 起点 | CHANGELOG 唯一首版 `[0.1.0] - 2026-10-26` |
| 代码铁证 | 11 个文件与本仓库**逐字节相同**：`dsh-client` / `web-search` / `md-to-plain` / `preset-prompt` / `role-card` / `model-prices` / `slang-learner` / `state-acl` / `send-voice-lib` / `self-test` / `token-ledger`(96%) |
| 分叉深度 | `bridge.js` 差异 8028 行，相似度 50% |

**许可结论**：同在 MIT 下，且版权人署名一致，双向取用合法。移植时在文件头标注来源（已按此执行）。

## 2. 已落地：上线补历史消息

### 2.1 交付物

| 文件 | 行数 | 说明 |
| --- | --- | --- |
| `src/history-catchup.js` | 153 | 从 SurfCore 原样移植，仅加溯源头注释，逻辑零改动 |
| `scripts/test-history-catchup.mjs` | 约 130 | 纯逻辑回归，4 组 25 条断言，不连 QQ / DSH |

### 2.2 为什么值得拿

本仓库**完全没有**这个能力（`get_group_msg_history` / `get_friend_msg_history` 在 `bridge.js` 零命中）。现状是：桥接掉线期间的消息不会补发，重启后模型看不到断线期间发生了什么。

该模块解决四件事：水位去重、时间窗截断、黑名单不可绕过、未来钟漂容忍（±2 分钟）。

### 2.3 待接线（受租约阻塞，尚未执行）

`bridge.js` 当前被工作区 `2026-10-27-22-02-32` 持有 Edit 租约（心跳活跃），**未改动**。

接线点已定位，租约释放后按下表执行：

| 步骤 | 位置 | 内容 |
| --- | --- | --- |
| 1 | `bridge.js:855` 区 `socialV2` 配置树 | 新增 `history: { enabled: true, limit: 30, maxAgeMinutes: 720, wake: true, includePrivate: true }` |
| 2 | `bridge.js` 顶部 import 区 | `import { historyWatermark, normalizeHistoryConfig, selectMissedHistory, summarizeHistoryCatchup, buildHistoryCatchupLine, HISTORY_MESSAGE_FLAG } from './history-catchup.js'` |
| 3 | 启动 / 重连成功回调 | 用 `onebotHttpAction('get_group_msg_history', { group_id, count })`（`bridge.js:3072`）取历史 |
| 4 | 取回后 | `selectMissedHistory(candidates, { watermark: historyWatermark(st), existingIds, blockedUsers: cfg.deny.users })` |
| 5 | 并入未读 | 追加进 `st.unread`，每条打 `[HISTORY_MESSAGE_FLAG]: true`，模型据此区分「补看的历史」与「刚发生的新消息」 |
| 6 | 唤醒 | `cfg.socialV2.history.wake === true` 时用 `buildHistoryCatchupLine(summary)` 作为 `wakeReason` 调 `deliverPromptNow()`（`bridge.js:12562`） |

**风险控制**：6 步全部是新增，不改现有分支；`enabled` 缺省为 `true`，但可用 config 一键关闭回滚。

## 3. B 站能力：只搬 6 个模块只能做「读 + 分享」

### 3.1 模块清单与注入签名

| 模块 | 行数 | 工厂函数 | 需注入 | 本仓库对应物 |
| --- | --- | --- | --- | --- |
| `bili-api.js` | 150 | 纯函数集 | 无 | — |
| `share-mode.js` | 40 | 纯函数集 | 无 | — |
| `bili-card.js` | 169 | `createBiliCardSender({getShare, fetchVideoInfo, sendGroupSegments, log})` | 发送通道 | `onebotSend()` @ 10620 |
| `bili-dynamics.js` | 187 | `createBiliDynamicsSync({stateDir, log, sendToQQ, groups, isReady, intervalMs})` | 状态目录 + 发送 | `STATE_DIR` @ 136 / `onebotSend` |
| `bili-memory.js` | 871 | `createBiliMemory({stateDir, home, log})` | 状态目录 | `STATE_DIR` |
| `bili-share-scheduler.js` | 301 | `createBiliShareScheduler({stateDir, log, deliverPrompt, groups, memory, isReady, times, getMode})` | 提示词投递 | `deliverPromptNow()` @ 12562（**签名直接匹配**） |

依赖注入点全部对得上，`deliverPrompt(key, prompt)` 与本仓库 `deliverPromptNow(key, promptText, opts)` 兼容，`opts` 可省。

### 3.2 必须说清的前置条件

这 6 个模块只是**消费端**（读公开数据、拼文案、定时投递）。真正的**生产端**在 `plugins/surfcore/`（136 个文件）：

- `plugins/surfcore/lib/bili-qr-login.mjs` —— 扫码登录
- `plugins/surfcore/lib/client.js` —— B 站客户端
- `plugins/surfcore/tools/commands/*.mjs` —— 34 个 CLI 命令（看视频、打分、评论、弹幕、动态、私信）

那是 **DSH 插件**，依赖插件宿主的 API 与设置页。只搬 `src/bili-*.js` 的结果是：**能把「B 站上看到的公开内容」分享到群，但无法让她自己去 B 站看视频、评论、发动态。**

### 3.3 移植前必须先决定的三件事

1. **B 站账号归属**：`bili-api.js` 凭证路径写死为 `~/.dsh/surfcore/bili/credentials.json`，移植需改为本仓库路径（建议 `state/bili/`）。
2. **凭据合规**：扫码登录产生的 cookie 属敏感数据，须落在 `state/` 并沿用本仓库的 ACL 收紧策略。
3. **是否愿意接受「只读分享」形态**：若只想要分享，移植成本低（6 文件 + 3 个定时器）；若要完整 B 站活动能力，等于引入半个插件系统，成本高一个量级。

## 4. 主动机制：不换代

### 4.1 两边闸门对照

| 闸门 | 本仓库 `scheduleProactiveCheckV2`（14647 行） | SurfCore `evaluatePurposeTick`（321 行） |
| --- | --- | --- |
| 启用开关 | `cfg.socialV2.proactive.enabled` | `config.enabled` |
| 运行模式 | `currentMode === 'reserved2'` | `env.modeOk` |
| 暂停 | `socialV2.paused` | `env.paused` |
| DSH 就绪 | 隐式（投递时排队） | `env.dshReady` 硬跳过 |
| 安静时段 | 23–8 点概率 ×0.3（软） | `quietStart/End` 硬跳过 |
| **每日上限** | **无** | **`dailyMax = 4`（硬）** |
| 检查间隔 | 30–90 分钟随机 | 2.5–5 小时随机 |
| 主人空闲阈值 | 15 分钟 | 30 分钟 |
| 预算控制 | `wakeThrottle().proactiveFactor` 乘法 | `env.budgetBlocked` 硬跳过 |
| 对话进行中 | `isConversationBusyV2()` | `env.busy` |
| 决策方式 | 基础概率 0.4 × 多因子 | 条件全满足即执行，无概率 |
| 素材利用 | `pendingThoughts` 计数加权 ×1.4 | 从 36 条素材提取「目的候选」带置信度/价值/紧迫度 |

### 4.2 结论

**不整包移植**。理由是两者解决同一问题，本仓库的实现更贴合自身运行模式（`reserved2` 模式 + 预算档位联动 + `wakeThrottle` 系数），而 SurfCore 的 `purpose-engine` 假设了一套它自己的 bridge 接线，硬换会打断已跑通的唤醒链路。

**唯一值得吸收的一点：每日硬上限。** 当前实现是软概率（间隔 30–90 分钟 × 概率 0.4），理论上一天可达 16 次唤醒，无硬顶；SurfCore 用 `dailyMax = 4` 卡死。建议在 `cfg.socialV2.proactive` 增加 `dailyMax`（默认 4），在 `scheduleProactiveCheckV2` 触发前校验当日计数——改动约 10 行，成本极低，直接补上一个成本控制缺口。

`purpose-engine` 的「目的候选」设计（从素材提炼「我这次想做什么」，带置信度与风险）质量确实更高，但它依赖 B 站素材与记忆卡，**建议等 B 站落地后再回头评估**，现在做等于给空数据源写逻辑。

## 5. 未采纳项与理由

| 模块 | 不采纳理由 |
| --- | --- |
| `voice-packs.js` / `voice-tts.js` | 语音栈不同：SurfCore 走 GPT-SoVITS(8765) + 云端声音复刻(8767)，本仓库走 `tts-edge.js`。硬换要重跑整条语音链路 |
| `character-persona.js` | 本仓库 `persona-lib.js` 已接世界层（`dsh-world-memory`），角色包语义不同，硬换会串角色 |
| `memory-card.js` | 本仓库 `memory-forgetting.js` 是轻量遗忘；SurfCore 的五档清晰度+复习效应设计更好，但它是完整记忆体系，需与 `roles/` 与 B 站记忆联动，单独换会半新半旧 |
| `conversation-closure.js` | 本仓库 `closing-lib.js` 已覆盖；其 `nextOpening`（下次怎么接）持久化思路可读，暂不换 |
| `sticker-semantics.js` | 本仓库 `qq-face-lib.js` + `meme-caption.js` 合计功能相当；其单层注意力编码器在无 embedding 环境下的替代方案值得一读，但非必要 |
| `token-budget.js` / `token-guard.js` | 本仓库已有 `token-ledger`(96% 相同) + `group-budget` + `balance-guard`，仅 `dailyUsage()` 41 行可拿 |

## 6. 回滚

新增文件均为独立模块，删除即回滚：

```bash
rm src/history-catchup.js scripts/test-history-catchup.mjs
```

`bridge.js` 的接线改动尚未执行；执行后将按本仓库惯例先 `bridge.js.bak-<日期>` 备份再改。
