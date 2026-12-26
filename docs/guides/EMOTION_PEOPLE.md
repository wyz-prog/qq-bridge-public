# 按人情绪 + 整体心情 + 可自查（2026-10-30）

> 目标：情绪**因人而异**（对张三的怒气不算到李四头上），但**整体心情会漏出来**（被一个人搅坏的一天，见到别人也带着火），并且她自己能查（谁惹我了、我被夸了几次）。

---

## 1. 为什么原来的情绪是「错的」

原实现 `emotionStore`（`emotion-lib.js`）**按会话 key 存一份情绪**。群聊 `group:xxx` 里十个人共用同一份档案：张三骂她，李四来哄，两边改的是同一个数字。结果是「她对张三是生气的」这句话根本不成立 —— 只存在「她对整个群是生气的」。

这不是参数没调好，是**记账维度错了**。所以这一版不是改数值，是把账本从「按会话」换成「按人」。

---

## 2. 三层结构与各自的职责

| 层 | 文件 | 职责 | 不负责 |
|---|---|---|---|
| 算法 | `src/emotion-lib.js` | 事件识别、半衰期衰减、昼夜节律、唤醒意愿 | 存哪、按谁存 |
| 存储 | `src/emotion-db.js` | SQLite 表、按人读写、事件流水、SQL 查询 | 怎么算 |
| 档位 | `src/emotion-tiers.js` | 0~100 每 20 分一档、回滞、跨档文案 | 数值来源 |
| 缝合 | `src/emotion-people.js` | 把三者编排成「一条消息 → 四处变化」 | 直接面向用户 |

桥接只调 `emotion-people.js` 的四个入口，不碰底层三件套。

---

## 3. 数据库（`state/emotion.db`，node:sqlite，零依赖）

Node v22 自带 `node:sqlite`，**不需要装 better-sqlite3**，少一个原生编译包就少一个换机器跑不起来的坑。

| 表 | 内容 | 谁用 |
|---|---|---|
| `person` | QQ、显示名、备注、首次/最近互动、互动次数 | 亲疏计算、`action=people` |
| `feeling` | 对某个人的 8 维情绪（每人 8 行） | SQL 直接聚合 |
| `mood` | 整体心情 8 维（全局各 1 行） | `action=mood` |
| `event_log` | 事件流水：时间、谁、哪个会话、类型、原因、增量 JSON | **她自己查的主入口** |
| `person_state` | 某人的**完整记录 JSON**（含 history / circadianAt） | 情绪算法无损接续 |
| `mood_state` | 整体心情的完整记录 JSON | 同上 |

### 为什么既要 8 维表又要 JSON 表

8 维表是给 **SQL 查询**用的（「谁最近惹我生气」要能 `WHERE type='attack'`）；JSON 表是给**算法**用的，因为 `feeling` 表存不下两样关键东西：

- `history`：同类型事件 10 分钟内要递减。连骂十句不该每次都满额。丢了就等于没去重。
- `circadianAt`：昼夜漂移的时间锚点。丢了每次读都会「瞬间跳到当前水位」而不是平滑爬。

这不是冗余，是**两种访问模式各要一份**。

---

## 4. 「波及」的数学

见到某人时的实际情绪 = 对这个人 × (1-w) + 整体心情 × w，`w` 随亲疏放大。

一次事件同时改两个账：

```
personRec  ← 满额 delta（人际的账算在人际上）
moodRec    ← delta × leakage × (0.35 + closeness×0.65)
```

所以：**被在意的人骂，整体心情塌得比被路人骂多得多**。这不是 bug，是「波及」的来源 —— 熟人能搅动她整个人，路人只能让她烦一下。

陌生人的实际情绪 = `mood × 0.7 + 基线 × 0.3`。为什么不是对半开：对半开时「心情不好见谁都烦」几乎体现不出来；也不能全给心情，陌生人没惹她，不该替她今天的坏情绪付全款。

### 亲疏怎么算（`closenessOf`）

```
n = min(1, interactions / 40)
a = clamp((affection - 20) / 60)
closeness = n × (0.5 + 0.5a)
```

**乘法而非加法**：没互动就没有亲疏。加法会把「从未互动 + 默认好感」算成 0.25，等于给陌生人凭空发一半关系分。

> ⚠️ `interactions` 只按**消息**计数，不按事件计数。一条消息触发「被骂+被夸」两个事件，仍只算一次互动，否则「聊两句但戏很多」的人会被算成熟人。

---

## 5. 测试

| 脚本 | 断言 | 覆盖 |
|---|---|---|
| `scripts/test-emotion-system.mjs` | 34 | 原有情绪系统回归 |
| `scripts/test-emotion-tiers.mjs` | 62 | 档位、回滞、跨档文案、昼夜 |
| `scripts/test-emotion-db.mjs` | 54 | 建库、读写、流水、持久化、只读、降级 |
| `scripts/test-emotion-people.mjs` | 33 | 按人隔离、波及、跨调用去重、自查、熬夜拒接、降级 |

合计 **183 条**。跑法：

```bash
for f in test-emotion-system test-emotion-tiers test-emotion-db test-emotion-people; do
  node --no-warnings scripts/$f.mjs | tail -1
done
```

三个最容易「假生效」的点，测试是专门盯着写的：

1. **按人隔离**：A 被骂后，B 的 `person` 必须仍是 `null`（没有被平白写档案）。
2. **整体心情波及**：B 感知到的怒气 > 基线，但 < A 本人的怒气。
3. **跨调用去重**：连骂三次，增量必须递减（d1 > d2 > d3 > 0）。这条只有把 `history` 真落库才可能通过 —— 每次 `recordInbound` 都从库里重载记录，不落库必然每次满额。

---

## 6. 她自己查（工具面）

新增只读工具 `qq_emotion`（`src/mcp-snowluma-safe.js`）：

| action | 回答什么 |
|---|---|
| `events`（默认） | 最近谁惹我 / 谁夸我 / 谁在亲近我（可按 `type`、`since_hours` 过滤） |
| `people` | 最近跟谁说过话、聊得多不多 |
| `feeling`（要 `qq`） | 我对某个具体的人什么感觉 |
| `mood` | 我现在的整体底色（与具体某人无关） |
| `count` | 见过多少人 |

实现要点：

- **只读打开**（`readOnly: true`）：不建表、不切 WAL、不抢写锁，与桥接的写并发安全。
- **动态 `import()`** 而非顶层 import：本文件会被若干离线回归用 `vm` / `new Function` 求值，顶层 `import node:sqlite` 会把那些测试直接打红。
- 库不存在时安静降级，回一句「等跟人说过话之后再看」，不报错。
- 可用 `config.json > socialV2.tools.emotion === false` 关闭（`TOOL_CONFIG_FLAGS`）。
- 库路径默认 `state/emotion.db`，可用 `socialV2.emotion.dbPath` 覆盖（支持绝对路径）。

> 生效条件：**改工具描述要重启 DSH**；会话工具清单是 session 级缓存，还需 `POST /api/session/reset`。⚠️ 私聊重建会话 = 小吉失忆，需用户确认。

---

## 7. 桥接接线（`src/bridge.js`，2026-10-30 已完成）

> 已在 02:33 重启桥接加载生效，`state/emotion.db` 首次创建。
> 下表是落地时的改动点。**行号会漂移，按内容 grep 定位，不要照抄行号。**

| # | 位置 | 改了什么 |
|---|---|---|
| 1 | import 区 | `import { createPeopleEmotion } from './emotion-people.js';` |
| 2 | `emotionStore` 初始化之后 | `const peopleEmotion = createPeopleEmotion({ dbPath: path.join(STATE_DIR, 'emotion.db'), getConfig: () => cfg, log });` |
| 3 | `appendRecentMessage(...)` | 末尾加 `senderQq` 参数；入栈对象存 `qq: senderQq` |
| 4 | `appendRecentMessage` 内调用 | `updateEmotionForMessage(..., senderQq)` |
| 5 | 入站调用点（`event` 在作用域内） | 传 `String(event.user_id ?? event.sender?.user_id ?? '')` |
| 6 | `updateEmotionForMessage` | 签名加 `senderQq`；**双写**：旧 `emotionStore.applyMessage`（控制台用）+ `peopleEmotion.recordInbound`（提示词用） |
| 7 | `buildEmotionLine(key, reason, qq)` | 有 qq 走 `peopleEmotion.emotionLine`，返回空才回落旧账本 |
| 8 | `buildWakePromptV2` | 取 `recentMessages.get(key).slice(-1)[0]?.qq`，传给 `buildEmotionLine` |
| 9 | `evaluateWakeTriggerV2` | `weakWake(reason)` 闸门：只拦 `anyMessage` / `probability` |

### 为什么必须动 recentMessages 才拿得到 QQ

`buildWakePromptV2(key, reason)` 只有会话 key，**没有**说话人 QQ。QQ 只在入站处（`event.user_id`）出现过一次。所以第 3/4/5 步不是可选优化，是整条链的前置条件 —— 不把 qq 存进 recentMessages，注入点永远拿不到「这是谁说的」。

### 唤醒闸门为什么只拦两类

`anyMessage` / `probability` 是「偶发参与」：她本来只是碰巧插一句。而 @、点名、引用、提问、指定成员、拍一拍都是**别人真的在找她** —— 因为困就装没听见，比多说一句更伤人。这与既有的预算折减（`wakeThrottle`）保持同一套边界，不另开一套语义。

### 过渡期的取舍

`emotionStore`（JSON，按会话）**保留**：控制台 `GET /api/socialV2/emotion` 那几个快照端点还在用它。两本账并行不会互相污染（各自独立落盘），但会**得出不同结论**（一本按会话、一本按人）。等提示词侧稳定后，再把控制台端点一并切过去、删掉 JSON 账本。

### 生效矩阵

| 改了 | 重启谁 |
|---|---|
| `emotion-lib.js` / `emotion-db.js` / `emotion-people.js` / `emotion-tiers.js` / `bridge.js` | 桥接（`POST /api/restart` 或 `scripts/restart-when-idle.mjs`） |
| `mcp-snowluma-safe.js`（工具描述） | DSH（+ 会话 reset 才刷新工具清单） |
| `config.json` | 桥接（启动快照，不热加载）+ 改前先停 `config-guard.mjs` |

### 改桥接 import 必须同步改 harness（第二次踩）

`scripts/audit-bridge-harness.mjs` 靠**显式 `...spread` 注入模块**到 vm 上下文，不是自动解析 import。这次补了三处：

- `...emotionLib` / `...emotionPeople`（漏了就是 `createEmotionStore is not defined`）
- `...repeatGuard`（`findRepeat is not defined`，被 R2 当成 ReferenceError 抓到）
- `createPeopleEmotion` **桩掉**：真实实现会在临时目录建 SQLite，Windows 下收尾 `rimraf` 时句柄未关 → `EBUSY (errno -4082)`，表现为「测试崩了」而不是断言失败。

---

## 8. 已知未做

- 控制台情绪端点（`/api/socialV2/emotion`）切到 people 层，然后删掉 JSON 账本。
- 把 `emotion.json`（旧的按会话账本）迁移进 SQLite 做一次性合并 —— 目前两边各自从空开始，旧数据留在 JSON 里不读也不删。
- 档位完整描述的注入时机（跨档才给）：`recordInbound` 已经返回 `crossed`，但 `buildWakePromptV2` 没把它传给 `emotionLine`，所以现在只注入一行档位快照，跨档的完整描述还没用上。
- 缺一个「情绪跨档时主动想说点什么」的触发（`crossUrge` 已实现，桥接未消费）。
- 写入放大：每条入站消息会写 `feeling`（8 行）+ `mood`（8 行）+ `person_state` + `mood_state`，实测 21 条消息 ≈ 1.8MB WAL（主库仅 61KB，WAL 到 1000 页会 auto-checkpoint，不会无限涨）。群聊高频时可以改成「数值没变就不写」，目前无消息量压力，先不动。

---

## 9. 二代链路（reserved2）的记账断点 —— 2026-10-30 修正

**这一节是最容易再犯的错误，动手前必读。**

7 节写的九步接线全部落在 `appendRecentMessage` 上。但真实运行时桥接是 **reserved2（二代仿真）** 模式，`handleIncoming` 在这条模式下走的是另一条链路：

```
handleIncoming
  └─ if (currentMode === 'reserved2') {
       appendSocialV2Message(...)     // 写 unread/recent 队列（这才是二代真正用的）
       ...
       appendActivity(...)
       return;                        // ← 就在这里 return 了
     }
  appendRecentMessage(...)            // ← 一代链路，永远到不了
```

后果（当时全部静默，没有任何报错）：

| 现象 | 根因 |
|---|---|
| `[情绪]` 日志 0 条、`state/emotion.db` 空的（person=0） | 记账函数没被调用 |
| 唤醒注入永远拿不到说话人 QQ | `social.recentMessages` 在二代下不更新，`buildWakePromptV2` 从那里取 |
| 「困了就不唤醒」的闸门永远放行 | 库是空的 → `wakeReluctance` 只能读到基线（fatigue 25 < 70） |

**判定方法（别再靠猜）**：`grep -c "\[情绪\]" state/bridge.log` 为 0，同时群里明明在聊天 → 就是断链了。用 `person` 表行数复核，比看日志更直接。

**修法（三处）**：

1. `src/bridge.js` 声明一张内存表 `lastSpeakerQq`（`key -> QQ`）——不持久化，只承载「这一轮是谁引起的」。
2. reserved2 分支里，`const st = getSocialV2State(key)` 之后补两件事：
   `lastSpeakerQq.set(key, String(event.user_id ?? ''))` + `updateEmotionForMessage(key, sender, textContent, isOwner, quoteTargetIsSelf, mediaList, String(event.user_id ?? ''))`。
   **只在二代分支加**：一代走 `appendRecentMessage` 时已经记过，两边都加就是双份。
3. `buildWakePromptV2` 里 `speakerQq` 改成先读 `lastSpeakerQq`，读不到再回落 `social.recentMessages`。

**验证结果（10:51，真实群聊）**：`person`=5、`feeling`=40（5 人 × 8 维）、`mood`=8、`event_log` 有 1 条 `affection`；`person_state` 里的完整 JSON（含 `history` 去重与 `circadianAt`）确认落库。WAL 从 94KB 涨到 1.8MB，主库 61KB。

---

## 10. 唤醒状态闸门：哪些能被困倦跳过（2026-10-30）

用户原话：「群里鱼很多，大肥鱼等那种点名也可以跳过」。实测群里三个人昵称分别叫**肥鱼 / 欧鲸鲸 / 小肥鱼爱吃米** —— 泛称点名确实密集到会把人一直拽起来。

`evaluateWakeTriggerV2` 现在的分级：

| 触发器 | 困/烦时 | 理由 |
|---|---|---|
| `atMention`（真 @ 或引用） | **放行** | 明确的、一次性的指向动作 |
| 手打「@昵称」 | **放行** | 等同 @，是强指向 |
| `nameMention`（裸昵称） | 可跳过 | 「小吉今天好安静」这类不算找她 |
| `keywords`（大肥鱼 / 鲸鱼 / D老师…） | 可跳过 | 泛称密集，误指概率高 |
| `question` | **放行** | 真在问她 |
| `speakerIds` | **放行** | 指定了要看谁说话 |
| `anyMessage` / `probability` | 可跳过 | 偶发参与 |

实现要点（改之前先读这段，否则很容易改坏）：

- 闸门函数 `gateClosed(reason)` 返回**「是否该闭嘴」**，不返回 reason。旧版 `weakWake` 直接 `return null`，会让「被拦」等于「整条消息作废」—— 那样困了就既不接点名、也不回提问，过头。
- 被拦后必须**继续往下判断**，`question` / `speakerIds` 仍可能命中并放行。
- `directedAtSelf` 一律传 `false`。传 `true` 会让 `wakeReluctance` 减 0.18，困倦判定几乎失效，等于没改。
- 一条消息只判定一次（`gatedReason` 作标记，避免重复查库、重复刷日志）。
- 拿不到说话人 QQ 就不拦 —— 宁可多说一句，也别因为查不到人就不理人。

回归测试：`scripts/test-wake-gate.mjs`（24 条断言）。它从源码里抠出 `evaluateWakeTriggerV2` 的函数体，在最小桩环境里跑 —— 因为该函数是 `main()` 的闭包内函数，harness 拿不到。**测试里 `check()` 的 detail 参数无论真假都会求值**，所以每条只算一次 `run()` 再复用，否则同一条消息跑两遍、日志计数翻倍（这个坑踩过一次）。
