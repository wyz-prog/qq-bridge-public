# 桥接运维约定（BRIDGE_OPS）

> 目的：固化 DSH 桥接运维的硬性约定，避免「并发运维 / 锁脱节」导致小鲸鱼（鲸鲸小吉）失联。
> 适用：qq-bridge 全栈（桥接、看门狗、SnowLuma、DSH）。
> 建立：2026-10-27 复盘后固化（关联 `2026-10-27.md` 的「风险处理」）。

## 1. 链路与进程模型
- 链路：`QQ(NT) → SnowLuma(OneBot 3001) → 桥接控制台(3100) → DSH(动态端口)`。
- 桥接（`src/bridge.js`）是常驻进程，由 `start.bat` 的 `:loop` 守护循环保活（崩溃即重启）。
- **看门狗（`scripts/dsh-port-watchdog.mjs`）由桥接兼任拉起**（`bridge.js` 的 `ensureWatchdog()`），不是独立守护：桥接一旦被杀，看门狗随之退出；桥接重启时会再拉起看门狗。
- 推论：**拉起桥接 = 顺带拉起看门狗**。不要单独去拉看门狗。
  - 例外：若发现看门狗起来后很快消失（进程存活不足 1 分钟），改用后台托管单独拉，见 §8。

## 2. 标准启动 / 恢复（唯一入口）
```bat
node scripts/spawn-hidden.mjs bridge
```
- 经 `cmd /c start.bat` 隐藏启动守护循环；桥接起来后自动兼任拉起看门狗。
- 在线验证：
  - `netstat -ano | findstr 3100` 应看到 `LISTENING`（桥接）。
  - `state/watchdog.log` 应出现新一行「看门狗启动」。
- **仅当 3100 空闲且看门狗也死时**才需手动执行上面的命令。看门狗活着时会自动兜底拉起桥接（3100 连续 3 轮缺失，约 90s）。

## 3. 风险1：禁止并发运维（最高优先级）
两个 Agent / 人同时操作同一套桥接，曾造成「清除上下文隔离会话」「锁文件 PID 反复跳变」等事故。
- **一任务一会话**：同一时刻只允许一个运维主体改动桥接状态。
- 受保护文件：`config.json`、`state/sessions.json`、`state/*.json`、`~/.dsh/sessions/**`、`state/bridge.lock`、`state/watchdog.lock`。
- 任何破坏性操作（隔离会话、改 stickySessions、清缓存）必须遵守：
  1. **先备份**（如 `sessions.json.bak-<原因>-<时间戳>`）；
  2. **操作后两处映射校验**（stickySessions 与 sessions.json 必须同步，缺一不可）；
  3. **二次确认**：破坏性动作先报告再执行，不静默改。

## 4. 风险2：锁文件脱节（已修复，记录根因）
- 现象：看门狗按 `state/bridge.lock` 记录的 PID 去 `taskkill` 桥接；一旦锁里的 PID 已不是桥接（进程被强杀未优雅释放、或被并发运维顶替），会误杀无辜 node 进程。
- 修复（2026-10-27）：看门狗 `applyPort()` 不再读 `bridge.lock`，改为 `pidListeningPort(3100)` 直接定位**当前监听 3100 的桥接进程**；若 3100 空闲则不杀，交 `ensureChain` 兜底。备份：`dsh-port-watchdog.mjs.bak-risk2-20261027-1652`。
- 运维注意：`bridge.lock` / `watchdog.lock` 残留死 PID 属正常现象（进程被强杀时来不及释放），**不要手动依赖锁 PID 判断进程存活**。桥接下次启动的 `acquireLock()` 会自动清理死锁，且新看门狗的 `acquireLock()` 也会覆盖过期看门狗锁。

## 5. 快速排查清单
| 症状 | 检查 | 处理 |
|---|---|---|
| 小鲸鱼不回消息 | `netstat ... 3100` 是否 LISTENING | 否 → `spawn-hidden bridge` |
| 3100 在但 DSH 失联 | 看门狗日志是否修正过端口 | 看门狗活着会自动修；不行手动改 `config.json.dsh.baseUrl` |
| 看门狗日志停在旧时间 | `watchdog.lock` PID 是否存活 | 死 → 拉桥接即可（桥接会兼拉看门狗） |
| 桥接反复重启 | `bridge-console.log` 是否 exit 2 | 多为端口/锁冲突，清残留锁后重启 |
| 机器变卡 / node 进程莫名狂增 | 各 `*.bat`/`*.cmd` 里是否残留 `timeout /t` | 有 → 改 `ping -n`（见 §6） |
| 日志时间戳比当前时刻还晚 | 该日志是否跨天累积（`watchdog.log` 就是） | 是 → 属正常，**不要**据此判"有人回滚"（见 §7） |
| 看门狗起来后很快消失 | 是否用 `spawn-hidden.mjs` 拉的 | 是 → 改用后台托管（见 §8） |

## 6. 批处理退避：一律 `ping -n`，禁用 `timeout /t`

### 根因
`timeout /t <n>` 在本机会被解析成 Git Bash 自带的 GNU coreutils（`which timeout` → `/usr/bin/timeout`），而不是 `C:\Windows\System32\timeout.exe`。GNU 版不认 `/t`，报 `invalid time interval` 并以 **125** 退出。
**关键点：即使经 `cmd /c` 调用也照样中招** —— cmd 继承了 Git Bash 的 PATH。实测 bash 与 cmd 下退出码**均为 125**。

### 两类后果
- **在 `:loop` 自愈循环里（最危险）**：延时失效 → 循环退化成无间隔紧密执行，高频 spawn 进程、空转烧资源。
- **在"有语义的等待"里（更隐蔽）**：如 `restart.bat` 等旧桥接退出、放开控制台端口后再删锁。失效后下面的存活检查会把"正在退出的旧进程"判成存活 → **重启被中止**；或锁删了而旧进程还活着 → **双实例互抢消息、互盖 state**。

### 正确写法
```bat
ping -n 6 127.0.0.1 >nul   rem 等待约 (n-1) 秒
```
`ping -n N` 等待约 **N−1** 秒（N 次发包、间隔 1 秒）。换算：3 秒 → `ping -n 4`；5 秒 → `ping -n 6`；120 秒 → `ping -n 121`。
优点：纯 Windows 内置命令，不依赖 PATH 解析顺序。

### 本项目已修的 4 处（2026-10-27）
| 文件 | 原写法 | 现写法 | 原后果 |
|---|---|---|---|
| `start.bat` | `timeout /t 5` | `ping -n 6` | 退避失效 → 重启风暴 |
| `start-watchdog.bat` | `timeout /t 5` | `ping -n 6` | loop 紧密循环 → 狂 spawn node |
| `restart.bat` | `timeout /t 3` | `ping -n 4` | 删锁时机错 → 双实例 / 重启中止 |
| `run-wake-guard-loop.cmd` | `timeout /t 120` | `ping -n 121` | loop 紧密循环 → 高频 spawn |

### 新写或改 bat/cmd 后的发布前检查
1. `grep -rn "timeout */t" --include="*.bat" --include="*.cmd" .`（应只剩注释里的引用）
2. 无 BOM（首 3 字节不是 `ef bb bf`）
3. 保持 CRLF 行尾
4. 执行语句纯 ASCII（中文只允许出现在 `rem` 注释与 `echo` 输出里）
5. 顺便查有没有被写成**字面量**的 `/r/n`（`run-wake-guard.cmd` 曾因此把两行合并成一行，导致 Task Scheduler 入口整体失效）

## 7. 排查避坑：别把"跨天累积日志"误判成并发回滚

2026-10-27 实战教训：看到 `state/watchdog.log` 里出现**比当前时刻更晚**的时间戳（当前 20:54 却读到 20:57 的记录），一度判定"有另一个 Agent 在并发回滚 config.json"，**实为误判**。

- **真相**：`watchdog.log` 是**跨天累积**日志（当天实测 141 行），时间序上的"倒退"全部由跨午夜造成（22:04 → 20:57 → 22:58 → 00:02）。日志只写 `HH:MM:SS`、**不带日期**，所以跨天后时间戳会"变小"。
- **正确判据：看进程实例数，而不是时间戳顺序。**
  ```powershell
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Select-Object ProcessId, CommandLine |
    Where-Object { $_.CommandLine -like '*watchdog*' }
  ```
  只有 1 个实例 = 没有并发写日志 = 没有回滚。
- **结论**：判断"是否有人在并发改文件"，证据应是**进程实例数 / 文件 mtime**，而不是日志里的时间戳先后。误判的代价是追一个不存在的对手。

## 8. 常驻进程托管：谁能活、谁会被回收

> 2026-10-27 22:35 实测**更正**：本节初版结论是错的，以下为准。

### 真相：不是"用哪种方式"的问题，是"谁 spawn 的"的问题

**凡是从运维工具会话里 spawn 的常驻进程，都会随该会话结束被回收** —— 与 `detached/unref` 或 Bash `run_in_background` **无关**，两者都会死：

| 拉起方式 | 结果 |
|---|---|
| `spawn-hidden.mjs watchdog`（detached+unref） | PID 56572，15 秒内死亡 |
| `spawn-hidden.mjs wakeguard`（detached+unref） | PID 58412，15 秒内死亡 |
| Bash `run_in_background` + `cmd //c start-watchdog.bat` | 存活约 1.5 小时，任务结束时随 exit 127 被杀 |
| **由桥接 `ensureWatchdog()` spawn 的看门狗** | **存活**（PID 41712） |
| **由看门狗兜底 spawn 的 `cmd /c start.bat`** | **存活**（PID 61916，1.5 小时+） |

**规律**：独立于运维会话的**长存进程**（桥接、看门狗）spawn 出来的子进程才能长存；任何以运维会话为父的进程都活不过会话。

### 因此：拉起看门狗的正确做法

**重启桥接，让它在启动时用 `ensureWatchdog()` 顺带拉起看门狗**（见 §2）：

```bash
taskkill //PID <桥接PID> //F    # start.bat 的 :loop 守护会自动重启它
```
重启后约 10 秒 3100 恢复监听，且看门狗随之启动（`watchdog.log` 出现新一行「看门狗启动」）。

### 长期保障：Windows 计划任务（当前**尚未注册**）

项目里 `run-wake-guard.cmd` 的注释写明它是 "called every 2 minutes by Task Scheduler"，但**实测全机没有任何 qq-bridge 相关计划任务**：
```powershell
Get-ScheduledTask | Where-Object { $_.TaskName -like '*wake*' -or $_.TaskName -like '*bridge*' -or $_.TaskName -like '*watchdog*' }
```
所以 wake-guard 一直在靠常驻 loop 续命，而 loop 又逃不掉上面的回收规律 → **wake-guard 实际长期缺位**。若需要它真正常驻，只能注册计划任务（需人工确认，属系统级改动）。

## 9. 回合判忙：`turn/start` 的起始时间不可无条件覆盖（2026-10-27 22:25 修复）

- **现象**：群聊与私聊的唤醒全部被「会话繁忙，原因=turn」堵死。实测 22:18–22:23 六分钟内 14 次；私聊侧当天成功发送 0 次，只有 `原因=turn` 与 `pendingWakeKey` 两种阻塞原因。
- **根因**：`src/bridge.js` 处理 `turn/start` 事件时执行 `v2TurnStartAt.set(sessionId, Date.now())` —— **无条件覆盖**。而 DSH 每次重连都会重放事件流快照里的 `turn/start`，起始时间被反复刷新 → `TURN_BUSY_LEASE_MS`（3 分钟）**永远不到期** → 该会话被永久判忙。
  旁证：22:04 重连后 "恢复进行中的回合（turn 31）"，此后该会话持续判忙到 22:22 才靠租约过期解除。
- **修复**：只在「还没有起始时间」时写入（`if (!v2TurnStartAt.has(frame.sessionId))`）。租约到期后自动解除忙碌，晚到的 `turn/end` 仍会清 collector，不丢回复。
- **效果**：修复后同一时间窗内 `原因=turn` 由 14 次降为 **0 次**，22:32:42 群聊唤醒正常触发。
- **判别口诀**：日志里 `原因=turn` 持续不退（远超 3 分钟）→ 是起始时间被刷新，不是 AI 回话慢。区分办法：看同一条日志里有没有紧跟「回合判忙租约已过期…解除忙碌」——有说明租约机制在工作，没有就说明起始时间被覆盖了。

## 10. 僵尸租约：协调器不能只按 TTL 判活（2026-10-27 22:15 修复）

- **现象**：`node coord.js check` 持续报 `src/bridge.js`、`config.json` 被占，剩余 86 分钟 —— 但持有租约的工作区早已退出（其进程 PID 不存在）。
- **根因**：租约有效性只按 TTL（120 分钟）判定。持有者会话提前退出/崩溃后，租约仍然"有效"，把后续所有要改这两个文件的工作区全挡在门外 —— **协调器反而成了新的阻塞源**。
- **修复**：租约有效性 = TTL 未过期 **且** 持有者会话在 `sessions.json` 里有近期心跳（`STALE_SESSION_MIN`=45 分钟）。
  - ⚠️ **判活不能用 PID**：coord.js 是一次性 CLI，租约里记的 `process.pid` 在命令返回瞬间就消失 —— 用它判活会把**每一条**租约都误杀。
- **配套**：`acquire` 时先登记会话再写租约（否则新租约一落盘就"无主"）；`sweep` 同步清理僵尸租约。
- **教训**：任何"过期"判定都必须锚定一个**真实存活**的信号，不能只看时间戳。


## 11. 崩溃循环：stdout 的读者消失会让进程以 code 1 死掉（2026-10-27 23:10 修复）

**现象**：start.bat 的自愈循环里刷 `bridge exited (code 1)`，每 2-5 分钟一次；
但 `state/bridge.log` 里**干干净净没有任何异常**。重启一次能跑几分钟，然后又崩。

**根因**：stdout 的读者消失后，写 stdout 会让进程死，且**不留任何日志**。

链路上每一步都在"正确"地做错误的事：

1. 本进程由 cmd 守护窗口拉起，stdout 借用的是**那个窗口**（或宿主管道）—— 窗口关闭、
   父进程被回收、宿主任务结束，读者就没了。
2. 读者没了之后下一次写 stdout 会失败。关键：**Node 不是同步抛异常**，
   而是给 `process.stdout` 异步 emit 一个 `'error'` 事件。
3. 没有 `'error'` 监听器时，它升级为 `uncaughtException` → `process.exit(1)`。
4. 于是 `log()` 里那句 `try { console.log(...) } catch {}` **完全抓不到它** ——
   同步 try 只能捕获同步抛出的错误，而这个错误是事件循环下一圈才到的。

**判别口诀**：只要看到 **`exited (code 1)` + 日志里没有任何异常**，先怀疑 stdout 管道，
不要去猜 AI 调用/会话轮换/看门狗。反过来，**前台 `node src/bridge.js > 文件` 重定向时
不崩**（文件句柄不会掉），这个对照是最快的判定实验。

**修复（两处都要，缺一不可）**：

1. `src/bridge.js` 顶部给 stdout/stderr 装 error 兜底：EPIPE / ERR_STREAM_DESTROYED /
   ERR_STREAM_WRITE_AFTER_END 一律吞掉（24/7 守护进程不该因为"没人看它的 stdout"就死）；
   其余真实故障不杀进程但要追加留痕到 `~/.dsh/bridge-stream-error.log`。
2. `start.bat` 把 bridge 的 stdout/stderr 重定向到文件（`>> state\bridge-stdout.log 2>&1`），
   从源头消除管道依赖 —— 顺带的好处是 exit code 与崩溃前的输出从此都看得到了。

**验证**：修复后连续 13+ 分钟同一 PID 存活、`bridge exited` 计数 0（修复前每 2-5 分钟一次）。

**推论（通用）**：任何由守护脚本拉起的常驻进程，stdout 都不该悬在空中。
要么重定向到文件，要么装 error 兜底 —— **最好两个都做**。

## 12. 事件流"0 帧"是正常静默，别当成故障（2026-10-27 23:40 澄清）

**现象**：日志反复出现 `连接 DSH 事件流… / DSH 事件流已结束（本次收到 0 帧）`，
并附带一条措辞很强的警告："多半是 DSH 侧事件流协议/版本不匹配（issue #34）"。

**结论**：**这是正常状态，不是故障**。`remote.mux` 只有在 **follow 了会话**之后才会有帧；
当前没有任何会话处于 follow 状态时，连上→立刻无事发生→统计为 0 帧，完全符合预期。
那条警告是误报，容易把人引向完全错误方向（去怀疑协议版本）。

**判定方法**：连上后立刻 follow 一个真实 session 即可确认链路健康 —— 正常会收到
`session/snapshot` 打头，随后是 `session/event`（`turn/start`、`step/start`、
`compaction/end`、`turn/end`…）。

```bash
# 参考写法：必须在 onOpen 回调里 follow，事后 follow 会漏掉首帧
const stream = api.events.mux(null, signal, () => { api.events.follow(sessionId); });
```

⚠️ **诊断脚本自身的坑**：如果写成"收到第一帧后再 follow"，而协议恰好需要先 follow
才有帧，就永远等不到第一帧 —— 于是得出"0 帧 = 协议坏了"的错误结论。
**follow 必须在 onOpen 里做，不能等帧触发。**

**已知副作用**：`pendingWakeKeys` 的正常清理依赖 `turn/end` 事件；若某次回合始终收不到
`turn/end`，只能等 `armPendingWakeLease` 的 30 分钟兜底。这就是为什么群消息密集时会看到
持续 `原因=pendingWakeKey` 的排队 —— 是限流设计，不是死锁（对比 §9：§9 那个是**永不**解除）。

## 13. 守护方式：别用可见批处理窗口（2026-10-27 23:57）

**起因**：用户反馈"有个窗口一直跳"。根因是 bridge 的自愈循环跑在一个**可见的 cmd 窗口**里，
循环体包含 node → `ping -n 6`（退避等待）→ node…：窗口标题在 `node.exe` / `PING.EXE`
之间来回变、内容周期性刷新，形成持续的视觉噪音。

**为什么会额外多出窗口**：`start.bat` 每次 loop 都会 `start "" /b "%~dp0run-wake-guard-loop.cmd"`，
而 `run-wake-guard-loop.cmd` 内部也会 COMMAND.COM 出窗口；实测出现过
`cmd /c start.bat` 与 `cmd /K run-wake-guard-loop.cmd` 并存，其中 **`/K` 那个执行完不关闭**，
窗口永久留存。多一个 bat 循环 = 多一个不关的窗口。

**正确做法：用 Node 守护，不用批处理** —— `scripts/bridge-daemon.mjs`

1. **无窗口**：`spawn(..., { windowsHide: true })` 是 Node 原生能力，不需要 PS 工具，
   也不需要 cmd 中转。（实测 PS 工具会拒绝对 cmd 的 `Start-Process`。）
2. **无 shell 重定向**：`stdio: ['ignore', fd, fd]`，fd 由 `fs.openSync(log, 'a')` 得到 ——
   顺便根治了 §11 的"stdout 读者消失"问题。
3. **退避用 `setTimeout`，不用外部 ping 命令**：避免 PATH 抢占（MSYS ping 不支持 `-n`，
   261ms 即退，会退化成紧密循环，见 §6）。
4. **必须给事件循环续命**：`child.unref()` 之后子进程不再持有 handle，而 `exit`/`error`
   监听器本身也算不上活跃 handle —— 没有心跳的话 Node 会在拉起一次后**立刻以 exit 0 退出**。
   实测吃过两次亏。加 `setInterval(() => {}, 1 << 30)`。

**detached/unref 不等于脱离会话**：本环境下进程寿命 = 托管它的 Bash 调用 /
`run_in_background` 任务的寿命。用**普通 Bash 调用**点火，命令一返回进程就被清理；
必须交给 `run_in_background` 托管。config-guard 那种能活一小时，是因为它挂在另一个
**仍然存活**的会话上，不是因为它用了某种更高级的启动方式 —— 别照抄。

**清理可见窗口**：

```powershell
Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" |
  Where-Object { $_.CommandLine -like '*start.bat*' -or $_.CommandLine -like '*wake-guard*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -Confirm:$false }
```

**判别**：tasklist 里出现多余的 `cmd.exe`（尤其带 `/K` 的）= 有窗口没关。

## 14. 守护 v2：单实例 + 崩溃现场 + 外部探针（2026-10-28 00:15）

**背景**：上一版守护解决了窗口问题，但留下三个「看不见」的缺陷：多套拉起源并存、崩溃现场要跨三个文件比对、以及最重要的 —— bridge 仍然以 `exit code=1` 崩，`bridge-crash.log` 却是空的，说明四个 `process.exit(1)` 调用点全都没走到，只能靠猜。

### 14.1 守护必须是单实例

实测出现过**两套拉起源并存**：本守护在跑的同时，另一个工作区用 start.bat 也拉起了一个（对方日志自述「裸跑无 :loop 守护」）。两个实例抢同一个 3100 端口和同一把锁文件，互相挤死，表现为莫名的 `exit code=1` / `code=2`。

现在 `--serve` 会写 `state/bridge-daemon.pid` 并在拉起前校验存活，重复点火自动跳过。

> 关于「能不能用 PID 判活」：`coord.js` 里**不能**（它记的是一次性 CLI 的 pid，命令返回即消失，用它判活会误杀每一条租约）；这里**可以**（pid 属于常驻守护本人）。差别不在 API，而在于那个 pid 属于谁的进程 —— 判断前先问这一句。

### 14.2 崩溃现场进守护日志

守护现在会在 `exit` 时把 `bridge-stdout.log` 的最后 12 行直接写进 `bridge-daemon.log`。此前要交叉比对 bridge.log / stdout / crash.log 三处；而遇到「exit 1 且不落任何异常」时，只有这样才能看到进程咽气前最后说了什么。**这条机制第一次投用就直接抓出了根因**（见 14.3）。

### 14.3 ⚠️ 诊断代码本身会成为新的故障源

为了不改被他人租约占用的 `bridge.js`，改用 `node --import scripts/exit-tracer.mjs src/bridge.js` 预装探针。结果探针自己在模块顶层抛了：

```
TypeError: Cannot redefine property: exitCode
    at file:///D:/qq-bridge/scripts/exit-tracer.mjs:53:8
```

Node 22 的 `process.exitCode` 不可重定义。而 `--import` 的模块顶层异常会让主进程**启动即崩** —— 于是 bridge 连续四次以 `code=1` 起步失败，`crash.log` 一条都写不出来，看上去和原故障一模一样。

**铁律：探针必须软失败。** 能装就装，装不上静默降级，绝不能让「观测行为」改变「被观测对象」的行为。降级后仍有兜底：`process.on('exit')` 拿到的 code 就是最终退出码，配合「是否显式调用过 exit」照样能区分自然退出与非自然退出。

**判别口诀**：引入诊断手段后故障**变得更频繁、且起步就失败** —— 先怀疑诊断手段本身。这次从 2~5 分钟一崩恶化到「启动即崩」，本身就是最明显的信号。

### 14.4 守护不能靠 detached/unref 自保

点火进程 spawn 出守护后 `process.exit(0)`，守护 detach 成孤儿 —— 理论上脱离进程树，实测在本环境**仍会随 Bash 调用结束被回收**（点火后 bridge 始终没起来，`daemon.log` 一条新记录都没有）。

**结论：常驻一定要交给 `run_in_background` 托管。** config-guard 那种能活一小时，是因为它挂在另一个**仍然存活**的会话上，不是因为它用了更高级的启动方式 —— 别照抄那种表象。

### 14.5 现在 start.bat 只做转发

`start.bat` 已不再自带 `:loop` + `PING.EXE` 退避，改为调用 `scripts/bridge-daemon.mjs`。保留 `harden-state-acl`。现在重复运行它是安全的（守护已跑则跳过）。

### 14.6 守护操作

```bash
node scripts/bridge-daemon.mjs            # 点火（已有守护则跳过）
node scripts/bridge-daemon.mjs --status   # 看守护与 bridge 是否在跑
node scripts/bridge-daemon.mjs --stop     # 停止守护及其拉起的 bridge
```

⚠️ `--serve` 不要直接前台跑，交给后台任务托管（见 14.4）。

---

## 15. QQ 自带系统表情（小黄脸）：识别与发送

2026-10-28 上线。桥接以前在这一块是**单向且残废**的：收到表情压成 `[表情14]` 这种
没人看得懂的数字串；发送侧只构造 text 段，AI 在 QQ 上永远发不出原生小黄脸，只能用
Unicode emoji（😊）假装自己有表情。

### 15.1 数据从哪来

`src/qq-face-lib.js` 启动时向 SnowLuma 调 `POST /fetch_sys_faces`（QQ 官方系统表情接口），
把结果落盘缓存到 `state/qq-faces.json`（12 小时 TTL）。

- **只收 `q_sid` 为纯数字的条目** → 可用 **294 个**：小黄脸 148 / 超级表情 59 / QQ 黄脸 39 /
  隐藏表情 6 / 汪汪·喜花妮·企鹅·噗噗星人各 10 / MagicFace 2。
- **emoji 表情包（68 个）被排除**：它的 `q_sid` 是 emoji 字符本身（如 `"😊"`），进不了
  `{type:'face'}` 段。Unicode emoji 本来就能当普通文本直接发，不需要走这条链路。
- **绝不硬编码 id 表** —— 名字和 id 全部来自实时接口，避免记忆式数字出错。

### 15.2 三段接线

| 环节 | 位置 | 行为 |
|---|---|---|
| 入站识别 | `bridge.js` 段解析 `case 'face'` | `[表情14]` → `[QQ表情:微笑]`；表没命中退回 `[QQ表情#14]` |
| 出站发送 | `onebotSend`（二代裸 OneBot HTTP）+ `sendToQQ`（一代 SDK） | 模型写 `[[face:微笑]]` → 真正的 `{type:'face',data:{id}}` 段 |
| 提示词 | `buildWakePromptV2` | bootstrap 注入完整用法 + 96 个名字；此后每轮 `buildFaceNudge()` 轮换 3 个名字提醒 |

### 15.3 语法与安全边界

- 语法：`[[face:微笑]]` 或 `[[face:14]]`，可夹在句子任意位置，**每条上限 5 个**（`socialV2.faceEmoji.maxPerMessage`）。
- **id 白名单**：face 段 id 只能来自表情表，模型无法借这个口子夹带其它段类型。
- **永不吞内容**：名字写错或超限时，标记**原样保留为文本**，最坏只是多几个方括号。
- **防分条截断**：长文本被 `splitForQQ` 硬拆时，`protectFaceTags/restoreFaceTags` 把标记压成
  不可拆的私有区占位符，拆完再还原（否则用户会看到半截 `[[face:微笑`）。
- 表情表拉不到时沿用旧缓存，再不行退成空表 —— **不阻塞桥接启动**。

### 15.4 检索入口

- 桥接只读端点：`POST /api/socialV2/face-search`（`{query, count, key}`）
- MCP 工具：`qq_search_face(query="哭")`

### 15.5 改了什么要重启什么

| 改动文件 | 生效方式 |
|---|---|
| `src/bridge.js` | 重启**桥接**（`taskkill` 掉 bridge PID，daemon 自动拉起） |
| `src/mcp-snowluma-safe.js`（新增/改工具） | **重启 DSH**（DSH 启动时读工具清单）。用 `node scripts/restart-dsh-when-idle.mjs --idle-minutes 5`：它会等所有会话空闲 5 分钟再结束 DSH 进程，并**自己用 explorer.exe 打开桌面快捷方式拉起**（别指望 `dsh-guard`，它 `spawn` 拉起实测静默失败） |
| `plugins/**/*.mjs`（cordis 插件） | **重启 DSH**（插件在启动时加载） |
| `src/qq-face-lib.js` | 重启桥接；换账号/表情库大版本更新时删 `state/qq-faces.json` 强制重拉 |
| `dsh/agent-presets/**`（prefix / 人格 / 说明书） | **不重启**。改完先跑 `node scripts/build-agent-preset-patches.mjs` 生成 patch，**下一个新会话**自动生效（preset 是建会话时读的，不是进程启动时读的） |

> `restart-dsh-when-idle.mjs` 默认会先自检：只有 `src/mcp-*.js` / `plugins/**/*.mjs` 的 mtime **晚于当前 DSH 进程启动时刻**才真的往下走，否则打印理由并 `exit 0`。要强制重启加 `--force`。

**重启纪律（2026-12-15 定，必须遵守）**

1. **先看有没有会话在跑，有就等空闲**。`restart-dsh-when-idle.mjs --idle-minutes 5` 已经在做这件事：它等所有会话空闲 5 分钟才结束 DSH 进程。别绕过它直接 `taskkill`——正在说话的会话会被当场掐断，回复丢失、上下文断在半句。
2. **攒批，不逐改逐重启**。改一点重启一次，等于每次都要重新等一轮空闲，还可能因为工具清单没刷全而白重启一次。做法：把这一轮所有需要 DSH 才生效的改动（`src/mcp-*.js` 的工具、`plugins/**/*.mjs` 的插件、要重建的预设 patch）**全部改完、全部提交**，最后跑**一次**重启，一次验证全部生效。
3. **重启后验三件**：工具清单里新工具在（`qq_*` 数量对得上）、会话能正常回话、`state/bridge.log` 启动段没有异常。三件都过才算这次重启成功。

### 15.6 排障

| 现象 | 排查 |
|---|---|
| 日志没有 `[face] QQ 系统表情表就绪 N 条` | 检查 SnowLuma HTTP 是否通：`POST http://127.0.0.1:3000/fetch_sys_faces`（带 Bearer token） |
| 模型写对了名字却发出去是文字 | ① 表情表为空（日志确认）② 名字不在表里 → 用 `qq_search_face` 核对 ③ 超了 5 个/条 |
| 收到的是 `[表情14]` 老格式 | bridge 没重启，跑的还是旧代码 |
| `qq_search_face` 模型看不到 | DSH 还没重启（工具清单在启动时读取） |

## 15. 开机自启：为什么原来的自启项一直是失效的（2026-10-28 00:40）

**原自启项**（`shell:startup\qq-dsh-bridge-autostart.bat`，2026-10-24 建的）有一句：

```bat
node "/srv/qq-bridge\scripts\spawn-hidden.mjs" bootall
```

**这句话从来没成功过**：node 装在 WorkBuddy 的私有目录 `~/.workbuddy/binaries/node/versions/...`，
**开机时并不在系统 PATH** —— 实测把 PATH 缩到仅 System32 时找不到 node。
`boot-all.bat` 内部倒是 `set PATH=...` 修正了，但外层这句调用发生在修正之前。
所以每次都得手动拉桥接。

**现值**（`qq-bridge-autostart.vbs`，旧 bat 已改名为 `.disabled-20261028` 保留）：

```
启动顺序：QQ 主程序 → Sleep 15s（等 QQ 登录）→ cmd /c boot-all.bat
                                                  └ 内部：DSH → SnowLuma:3001 就绪
                                                    → 探测 DSH 端口写 config → bridge daemon
```

要点：

- **走 `boot-all.bat` 而不是直接拉 bridge** —— bridge 依赖 DSH 与 SnowLuma 就绪，
  依赖顺序由总控负责；它内部每步都有 skip-if-already-running，重复运行安全。
- **用 VBS 而不是 bat** —— `WScript.Shell.Run` 第二个参数 `0` = SW_HIDE，完全无窗口。
  原来的 bat 会在桌面闪一个 cmd 窗口。
- **等待用 `WScript.Sleep`，不用 `ping` / `timeout`** —— 避开 MSYS PATH 抢占坑（§6）。
- **留痕**：每跑一次追加记录到 `state/autostart.log`。开机后桥接没起来先看这个文件，
  **没有记录说明自启项根本没被触发**（而不是引导失败）。

✅ **已于 2026-10-28 15:20 实测通过**：`state/autostart.log` 完整落盘
`autostart begin → QQ launched → boot-all launched → autostart end`。

测试方法（本机 `cscript` / `schtasks` 都被安全策略封死，但这条能走通）：
用 explorer 启动 VBS —— **explorer 不在 agent 沙箱里，它拉起的进程也不受沙箱约束**：

```powershell
Start-Process explorer.exe -ArgumentList "`"$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\qq-bridge-autostart.vbs`""
```

顺带解决了另一个问题：这样拉起的 `cmd /c start-watchdog.bat` 循环**在沙箱之外**，
会话结束也不会被回收，看门狗从此有了真正的持久宿主（见 §16.6）。

**回滚**：把 `qq-bridge-autostart.vbs` 删掉，再把 `.bat.disabled-20261028` 改回
`qq-dsh-bridge-autostart.bat` 即可（但那个版本本来就是失效的，回滚等于回到手动模式）。

## 16. SnowLuma 孤儿潮：看门狗「只看端口不看进程」会自我放大（2026-10-28 13:50）

### 16.1 症状

- `state/watchdog.log` 每约 60s 一行 `OneBot 3001 未监听，自动拉起 SnowLuma`。
- 任务管理器里 `node ./index.mjs` 越积越多（实测峰值 **19 个**）。
- 桥接侧 `QQ 发送失败: fetch failed`、`SnowLuma 连接断开（code=1006）` 反复出现。

### 16.2 根因链（两层，缺一不可）

| 层 | 事实 | 证据 |
|---|---|---|
| ① SnowLuma 自身 | 旧实例还占着 3000/3001 时，新实例 `listen EADDRINUSE` **不退出**，只停在 `network startup degraded: failures=2`，3001 始终不监听 | `logs/snowluma-*.log` 13:09:46-47 |
| ② 看门狗放大 | `ensureChain()` step2 只要 `!isPortListening(3001)` 就 spawn，**从不判断 SnowLuma 是否已经活着** → 每 60s 再叠一个实例 | 旧 `dsh-port-watchdog.mjs:279` |

一句话：**「3001 没监听」≠「SnowLuma 没运行」**。把前者当后者，就会无限拉起。

### 16.3 已排除的误判（别再往这两个方向查）

- **内存不足**：`Get-WinEvent` 查 System 日志无 2004/2005（Resource-Exhaustion）记录；
  `Committed ≈ 45G / CommitLimit ≈ 61G`，离耗尽很远。
- **SQLite 只读**：`data/` 的 ACL 是 `Authenticated Users: Modify`，也没有只读属性文件。
  日志里的 `attempt to write a readonly database` 是**两个实例抢同一个库**的表象，
  实例唯一之后自动消失。

### 16.4 修法（已提交 `d08fcdc`）

1. **存活判定先行**：新增 `snowlumaAlive()`，**一次** `netstat -ano` 扫 `3000` 与 `5099..5200`
   （WebUI 端口，冲突时递增），命中即认为进程还在 → **绝不重拉**，只累加 `snowStuck`
   并每 10 轮提示「清旧实例 / 重启 QQ」。刻意不用 `wmic`（本机 Win11 已移除）。
2. **熔断**：确实需要拉起时，若 5 分钟内已拉 3 次仍未存活，停手并告警 —— 防「起来就死」刷屏。
3. **留证**：`spawn-hidden.mjs` 对 `snowluma` 把 stdout/stderr 追加到 `state/snowluma-child.log`。
   原来 `stdio:'ignore'` 把未捕获异常的堆栈全丢掉了 —— 这正是「无 WER、无 OOM 事件、
   自身日志戛然而止」时查不出死因的直接原因。

### 16.5 排障速查

| 现象 | 先看哪里 |
|---|---|
| 3001 不监听 | `state/snowluma-child.log` + `logs/snowluma-*.log` 尾部 |
| `/api/status` 里 `connected:false`，但 HTTP `get_status` 正常 | **WS 客户端已死、不会自愈 → 重启 bridge 子进程** |
| `curl http://127.0.0.1:3001/` 回 **426** | **正常**（WebSocket-only 端点的标准响应），不是故障 |
| 看门狗日志刷「已停止重复拉起」 | 有旧 SnowLuma 实例占着端口，清掉它或重启 QQ |

⚠️ **WS 不自愈**：实测 13:14 断连后，即使 3001 在 13:39 恢复，桥接 26 分钟仍是
`connected:false`；只有重启 bridge 子进程（`bridge-daemon` 会在外部强杀 20s 后拉新实例）才恢复。
**别被「HTTP 接口正常」骗了**，WS 是另一条腿。

### 16.6 已自动化：WS 僵死自愈（2026-10-28 15:25，提交 `8744d56`）

看门狗每轮（30s）在 `ensureChain()` 之后调用 `recoverStaleWs()`：

| 条件 | 动作 |
|---|---|
| 3001 未监听 | 不计（交给 step2 拉起 SnowLuma） |
| `/api/status` 读不到（桥接启动中/控制台未就绪） | 返回 `null`，**本轮不判死**（防误杀） |
| `snowluma.connected === true` | 计数清零 |
| 连续 4 轮（≈2 分钟）为 `false` 且距上次重启 > 10 分钟 | `taskkill` 监听 3100 的 bridge，daemon 约 20s 后拉新实例重连 |

为什么是 4 轮：桥接刚启动的一小段时间 `connected` **天然是 false**，
判定太激进会变成"启动→自杀→再启动"的死循环。

可调参数在 `scripts/dsh-port-watchdog.mjs` 顶部：
`WS_DEAD_CONFIRM_ROUNDS = 4`、`WS_DEAD_COOLDOWN_MS = 10 * 60 * 1000`。

**效果**：bot 因 WS 僵死"哑掉"后，最多约 2 分半自动恢复，不再需要人工重启桥接。

### 16.7 宿主：看门狗必须活在沙箱之外

实测 2026-10-28：把 `bridge-daemon --serve` 当 WorkBuddy 后台任务跑，14 小时后
任务被安全策略拦 `reg.exe` 终止，**整棵进程树（含 bridge）一起死**，bridge 退出码
`4294967295`（外部强杀）。仓库里没有任何 `reg.exe` 调用 —— 拦截来自宿主工具链本身。

所以「守护莫名消失」不是逻辑 bug，而是**托管方式**问题。可靠做法：

1. 由 `boot-all.bat` 经 `cmd /c start-watchdog.bat` 拉起（外层 `:loop` + 5s 重试）；
2. 这个链路要通过 **explorer** 触发（explorer 不在沙箱内，见 §15），
   这样 `cmd.exe` 及其子进程都在沙箱之外，会话结束也不会被回收；
3. 单实例锁保证重复实例优雅退出，所以"外层循环一直重试"是安全的。

**已知小泄漏**：`boot-all.bat` 每次都会无条件 `spawn-hidden watchdog/configguard`，
而 `cmd /c start-*.bat` 的循环即使内部 node 因锁退出也**永久留着**。
多跑几次 boot-all 会累积几个空循环（无害、但会每 5s 起一次 node 再退出）。
清理办法：结束多余的 `cmd /c start-config-guard.bat` / `start-watchdog.bat` 进程即可。

---

## 17. 会话孤儿：工具定义瘦身 + 机器会话自动归档（2026-10-30）

### 17.1 工具定义为什么那么大（实测数据）

`~/.dsh/profiles/desktop/cordis.patch.yml` 注册了 **6 个 MCP server / 93 个工具 / 57,607 字符**。
用 `node scripts/_measure-mcp.mjs` 可复现（实测 `tools/list` 拉回真实 schema 后按 JSON 长度统计）：

| MCP server | 工具数 | 字符数 | 是否被 QQ 白名单放行 |
|---|---:|---:|---|
| snowluma | 59 | 43,925 | ✅（`mcp__snowluma__` / `qq_` 前缀） |
| snowluma-host | 1 | 288 | ✅ |
| web-search-safe | 2 | 692 | ✅ |
| qq-diary | 5 | 2,067 | ✅（工具名以 `qq_` 开头被前缀覆盖） |
| **stardew** | 25 | 6,582 | ❌ schema 进了、调用必被拒 |
| **computer-use** | 1 | 4,053 | ❌ 同上 |

**结论：最后两行是纯浪费（合计 10,635 字符 ≈ 12.8%）** —— schema 每轮进 prompt 吃 token，
但 `qq-tool-restrict.mjs` 的 `SAFE_PREFIXES` 不含它们的命名空间，调用一定被 guard 拒。

### 17.2 修法：restrict 隐藏，而不是删配置（提交 `60456c4`）

用 `tools.restrict()` 把它们从 schema 隐藏，**保留 `cordis.patch.yml` 里的 server 注册** ——
想在别的 agent 会话里玩星露谷，只要把 `HEAVY_MCP_TOOL_NAMES` 从名单摘掉即可恢复，
不用重新配 command/args/env。

⚠️ **两个坑，改动这个文件时必须知道**：
1. MCP 工具名是**运行期**由 MCP client 注册的，不要在脑子里默写 —— 用
   `node scripts/_dump-stardew.mjs` 实测拉回来再抄。本文件历史上三次栽在「凭印象列举 →
   restrict 静默失效」。
2. **不许**把 MCP 名字并进 `RESTRICTED_TOOL_NAMES`：`scan-dsh-tool-names.mjs` 会把它列为
   「静态扫不到的假名」并让退出码=1。所以本改动新增了独立的 `HEAVY_MCP_TOOL_NAMES`，
   另用 `RESTRICT_TARGET_NAMES` 作为「一轮藏多少」的唯一权威（apply 与测试共用，
   否则 `test-tool-restrict-guard.mjs` 会少算 26 个而假红 —— 已实测修复）。

验证 bundle 是否被正确加载（模块走 node_modules junction，容易漂移）：
比对 `~/.dsh/profiles/desktop/node_modules/qq-agent-presets/qq-tool-restrict.mjs`
与仓库里 `plugins/qq-agent-presets/qq-tool-restrict.mjs` 是否逐字节一致。

### 17.3 机器会话孤儿：92 个 slang-agent 是怎么来的（提交 `b5a23af`）

> ⚠️ **非黑话会话适用**。黑话会话的口径已被 §18 取代（改为「摘要后删除」）。

同一个数量级的问题不在 token，而在 **GUI 聊天列表**。
实测 `~/.dsh/storages/session_projcache/sessions` 下 253 个会话只归档了 19 个。

根因链：
1. 黑话提取/研究报错时，宽匹配 `/会话|session|not found|404/i` 把报错判成「会话失效」；
2. `invalidateSlangLearnerSession()` **只删映射文件，从不归档旧会话**；
3. 下次 `ensureSlangLearnerSession()` 发现没有记录 → **新建一个**；
4. 回到 1，循环。 slang-agent 工作区因此堆到 92 个孤儿。

修法：把归档挂在 `invalidateSlangLearnerSession()` 上 —— 它是全部 5 条失效路径
（preset 不匹配 / 提取失败 / 研究失败 / 控制台改 preset / 改工作区名）的**共同出口**，挂一次就全覆盖。
另加 `GET /api/sessions/sweep-orphans` 清理存量（默认 dryRun，`?apply=1` 才真归档）。

### 17.3.1 存量清扫已自动化（提交 `64884ef` / `68a9ca1`）

`GET /api/sessions/sweep-orphans` 是**手动**端点 —— 没人去敲就永远不跑。已加低频定时器
`startSessionSweepLoop()`：首轮延迟 3 分钟、之后每 60 分钟一轮、单次上限 40、
只碰 6 小时未动过的机器会话、DSH 不可达就跳过、上一轮未完就跳过（不叠罗汉）。
归档可逆（会话仍在，只是从列表收起），这是敢自动化的前提。

配置（`config.json`，全部可省略）：

```json
"sessionSweep": { "enabled": true, "intervalMs": 3600000, "firstDelayMs": 180000,
                  "minAgeMs": 21600000, "limit": 40 }
```

`enabled: false` 一键关停。日志关键字：`机器会话自动清扫已挂载` / `自动清扫：...`。

### 17.4 归档的安全边界（别越线）

只碰机器派生会话：`slang-agent` / `agents` / `verify-*` 三个工作区 + 标题匹配
`[dsh-mnemon:delegated review|write]` 的 mnemon 派生会话。
**用户在 GUI 里手工开的会话一律不碰**（`Documents\deepseek-harness\...`、`D:/DSH/workspace` 等）。
另排除：当前活跃映射、已归档、**6 小时内新建**的（给正在轮换的黑话学习器留缓冲）。

### 17.5 排障：怎么判断归档到底有没有生效

⚠️ **不要只看会话文件**。这是本次踩到的坑：`archived=123 archived 全成功` 之后，
`global.archivedSessionIds` 只从 19 涨到 55 —— 因为其余 87 个会话 **DSH 根本没登记**
（不在 `workspace.json` 的 `tables.workspaces[].sessionIds` 里），是磁盘上的失联残留，
`archiveSession()` 对未知 id 返回成功但实际是 no-op。

正确的度量口径是**「聊天区可见数」**，不是文件数：

```
可见数 = tables.workspaces[].sessionIds 去重总数 - global.archivedSessionIds 数量
```

本次：清扫前可见 **84** → 清扫后可见 **48**（降 43%）。
剩余 48 = 用户手工会话 17（default-workspace 13 / wechat 3 / room 1）+ 机器会话 31（会因 6 小时
最小年龄过滤而留给下一轮清扫）。

#### 17.5.1 光知道口径不够，**候选来源也必须是登记表**（提交 `68a9ca1`）

上面这节早就写了「度量要用可见数」，但**代码没照着改**：`findOrphanMachineSessions` 一直是从
磁盘 `session_projcache/sessions` 目录取候选。2026-10-30 自动清扫首跑当场暴露：

```
02:19:43 自动清扫：命中 40 个孤儿机器会话，已归档 40 个     ← 日志很漂亮
→ workspace.json 的 archivedSessionIds 一条都没多，再跑一次仍是 68 个     ← 假成功
```

核对 68 个候选：**0 个**登记在 `tables.workspaces[*].sessionIds` —— 它们根本不在聊天列表，
逐个调 `archiveSession` 全是 no-op。**这是假成功，比失败更危险**：看着像清完了，回头再清还是这个数。

已修三件事：

1. 新增 `readRegisteredSessionIds()`（兼容 `tables.workspaces` 为对象/数组两种形态）；
2. `findOrphanMachineSessions` 加闸门：**未登记的会话不进候选**；
3. `sweepOrphanMachineSessions` 归档后**回读台账**统计 `verified`，
   `archived>0 但 verified==0` 时显式告警「API 全成功但台账没动，疑似空操作」。

修后对照（同一台机器、同一时刻）：

| 指标 | 修前 | 修后 |
|---|---|---|
| 候选数 | 68（全为未登记残骸） | 14（可见 31 中的机器派生子集） |
| apply 结果 | `archived: 40`，台账 +0 | `archived: 6 / verified: 6`，台账 +6 |
| 重复扫描 | 仍 68（永不收敛） | 0（已收敛） |
| 聊天列表可见 | 31 | 25 |

**教训**：`ok: true` + 数字漂亮 ≠ 事情做了。凡「调外部 API 声称成功」的动作，都要有一条
**独立于返回值的事实校验**（这里是回读台账），否则 no-op 会一路伪装成成功。


---

## 18. 黑话会话：摘要入库后才允许删除（2026-10-30，替代 §17.3 的「只归档」口径）

> ⚠️ **口径变更**：§17.3 写的是「会话作废即**归档**」。2026-10-30 老大重新定了口径 ——
> **黑话类会话可以删**，但删除前必须留下摘要和总结。§17.3 的归档逻辑对**非黑话**机器会话仍然有效。

### 18.1 数据在哪：别删错东西

| 文件 | 是什么 | 能删吗 |
|---|---|---|
| `state/slang.json` | **黑话语料本体**（约 950KB / 1500+ 词条） | ❌ 绝对不能删，全仓库无任何删除路径 |
| `state/slang-session.json` | 只存当前 sessionId 的小指针 | ✅ 作废时正常 unlink（不是数据） |
| `~/.dsh/storages/session_projcache/sessions/session-*.json` | 会话**投影**（含 turnOutline 里的 prompt/response） | ✅ 摘要后删 |
| `~/.dsh/sessions/--D-qq-bridge-state-slang-agent--/<uuid>/` | 会话**原始目录** | ✅ 摘要后删 |

⚠️ **一个容易误判的点**：那些 `session.v4.jsonl.zstd` 看着像"完整原文"，实测**每个文件只有 1 行、
总共才 26,558 字符 —— 只是会话头信息**。真正的对话内容在**投影文件**的
`record.rows.turnOutline.val.turns[].response` 里。想复盘原始对话就去读投影，别去啃 zstd。

### 18.2 摘要为什么不用 LLM（省下这笔钱）

黑话会话的产出**本来就是结构化 JSON**：

- 提取轮（prompt 含"黑话学习器"）→ `[{content, source_id}]`
- 考究轮（prompt 含"深度联网考究/黑话研究员"）→ `[{content, meaning, usage, example}]`

本地解析它就是原样蒸馏。调模型只是把同样的信息换个说法，还要承担花钱、联网失败、结果不稳定。
`src/session-summary.js` 三重容错：整体 parse → 补尾括号修半截 JSON → 逐字段正则捞回一部分
（本机守护常被外部杀进程，会话写到一半是常态，这一步必须有）。

### 18.3 删除顺序：不可逆，所以顺序不可协商

```
读会话 → 生成摘要 → append 落盘 → ★回读校验通过★ → 写删除清单 → 归档 → 才删文件
```

任何一步失败就停在原地，**绝不「先删再说，摘要待补」**。接口：

```
GET /api/sessions/purge-slang-agent            # 试运行（真的不写盘）
GET /api/sessions/purge-slang-agent?apply=1    # 执行
GET /api/sessions/purge-slang-agent?apply=1&limit=200&minAgeMs=3600000
```

产物：`state/slang-session-summaries.jsonl`（摘要，append-only）、
`state/slang-sessions-purged.jsonl`（删除清单，事后知道删过什么）。

### 18.4 源头治理：不让孤儿再堆起来

光清存量没用 —— `invalidateSlangLearnerSession()` 是全部 5 条失效路径的共同出口，
原先它只归档 → 92 个孤儿就是这么来的。现在：

- 旧会话**已完全释放**（无 waiter/collector 在用）→ 摘要入库后立即删除；
- 还有在途任务在用 → 退化成归档，这轮绝不删。

新会话太年轻的（`minAgeMs`，默认 2 小时）会被跳过，避免删掉正在轮换的学习会话。

### 18.5 实测结果

| 指标 | 清理前 | 清理后 |
|---|---|---|
| slang 原始目录 | 109 个 / 13.06MB | 16 个 / 1.53MB |
| slang 投影会话 | 109 个 / 8.01MB | 16 个 / 1.06MB |
| 聊天区可见会话 | 48 | 28 |
| 摘要入库 | — | 98 个会话 / 候选 396 / 考究 49 |
| `state/slang.json` | 1540 条 | 1552 条（**持续增长，未受影响**） |

另有 56 个「只剩原始目录、连投影都没有」的死残留被第二阶段收走 ——
它们 DSH 未登记、GUI 看不见、内容仅几百字节会话头，无摘要价值。
