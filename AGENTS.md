# AGENTS.md — 给 agent 的入口（先读这一页，细则在 docs/）

> 本文件是**目录**，不是规范正文。2026-12-11 从 344 行压到 ~100 行：原文一字没删，
> 按主题搬进了 `docs/` 四份细则里（见文末索引）。改细则请改 docs/，别往这里加长文。

## 一、三条不变式（违反就等于拆掉这层设计）

1. **存储与注入分离**：长期记忆无限长落盘，每轮只注入固定预算的片段。
2. **老对话不整段进注入**：窗口外用它之前的滚动摘要，不用原文。
3. **`memoryTurns`（读取上界）必须 > `hotTurns`（原文窗口）**，否则 `earlier` 恒空、摘要永不生成。

## 二、Always / Ask / Never

**Always**
- 动手前先查：只要出现「应该 / 一般是 / 我记得」，先查本机 + 社区，再改（第 0 条的由来见 `docs/工作纪律-先查再动.md`）。
- 改 `src/` 之后重启，并跑 `node scripts/live-check.mjs`——它没绿，"做完了"不成立。
- 改完跑 `npm run verify`（提交前）/ `npm run verify:changed`（改的过程中）。
- 长任务收尾写 `handoff/<taskId>.json`——**不写单＝下一个会话找不到你**；`HANDOFF.md` 只留 ≤8KB 索引，超了 verify 判红。
- 新增会被 `bridge.js` import 的模块，同时加进 `live-check.mjs` 的 `RUNTIME_MODULES`（漏报比误报更难发现）。
- 写文件走 `src/atomic-write.js`（`writeFileAtomic`，`options` 必传 `{}`）。
- **审查回执/审查建议里的「可改进项」自己核实并做完，不逐条问老大**（2026-12-24 明令）：只要不属于大风险（不可逆、删文件、改规则/技能/MCP、外发、装东西、需业务判断）。核实后「改了反而削弱既有保护」的登记 wontfix 并给理由。汇报只报汇总：几条 + 提交号 + PASS。

**Ask（先问再做）**
- 删文件、批量改（74 个模块 `writeFileSync`、106 处读 `config.json` 一律不批量动）。
- 改 `/home/user/.dsh/`（那是运行中的 DSH 世界，改它等于改现网）。
- 改 `config.json` 里模型链 / 压缩阈值 / 注入轮数。
- 任何"顺手把别人未提交的改动一起提交"的操作。

**Never**
- 用 `--no-verify` 绕过 `pre-commit` 的五道闸。
- 为了过门禁去删测试、抬上限、往基线里塞新债（棘轮只许往下收紧）。
- 在 `AGENTS.md` 里堆长文——放 `docs/` 并在索引里加一行。
- 把 `.bak` / `.disabled-*` / `.ps1` 留在登录启动目录（会弹「选取应用」，见启动项纪律）。
- 启动文件夹 VBS 不许 UTF-8 无 BOM + 中文注释（WSH 按 ANSI 解码，会吞换行并报缺少对象 sh）。

## 三、改完必跑的单一命令

```
npm run verify            # 9 步：语法 / 架构棘轮 / 模块准入 / 文件租约 / lint / 核心测试 / 覆盖率 / 文档
npm run verify -- --committed   # 有别的会话在改 bridge.js 时用它，只量 HEAD
npm run verify -- --with-harness  # 另跑 45 个 harness 脚本（约 5 分钟）
npm run new -- <模块名>     # 加新模块：生成 src/<名>.js + scripts/test-<名>.mjs 骨架
```

哪一步红了就先修那一步，别跳过去提交。判据怎么写的见 `docs/ARCHITECTURE.md` 第六节。

加新模块不要直接建空文件——`npm run new -- order-archive` 生成的骨架天生过模块准入（不 import `bridge.js`、依赖全从参数进、测试锚点同时建好），比照文档手写更快也更不容易错。三条准入规则见 `docs/ARCHITECTURE.md` 判据表的「模块准入」行。

## 四、动手前先占租约（2026-12-11 起）

同一文件两个 agent 改过一次 `bridge.js`（13:59、14:31 各一次，行数从 42,203 漂到 42,218）。
动共享文件（`src/bridge.js` 等）之前用**任务级租约**占住全程，收工释放。一条命令 check→acquire：

```
node scripts/task-lease.mjs guard D:/qq-bridge/src/bridge.js -d "这次要干什么" --ttl 45
node scripts/task-lease.mjs check   D:/qq-bridge/src/bridge.js
node scripts/task-lease.mjs release D:/qq-bridge/src/bridge.js
```

为什么要任务级而不是 coord 裸租约：hook 租约「用完即还」只防同一毫秒并发，防不住「半小时里轮流改」——两次工具调用之间台账是空的，另一个会话（豆包沙箱未接 hook）随时插进来。`task-lease guard` 会起后台心跳（每分钟续租，远小于 coord 的 5 分钟僵尸阈值），让租约覆盖整个任务窗口；占不到就退出 2，停下来问用户由谁改。心跳文件按会话分袋，A 的 release 不会误杀 B。回归判据 `scripts/test-task-lease.mjs`（8/8）。

`verify` 的文件租约步**只提醒不判红**，但已是双向握手点：它读 coord 台账 + 任务租约心跳文件，豆包跑 verify 时会看到「谁占着本仓库文件、哪个文件、多久前续租」。之所以能触达它，是因为它跑的就是我们仓库的 `verify.mjs`（用 `--committed`）。把别人的习惯变成红灯会卡住所有人，故不判红。
为什么这套东西曾经没拦住，见 `docs/租约系统为什么没拦住-20261211.md`。

**别把 M 状态当并行线**（2026-12-18）：判定某脏文件是不是有人在写，跑 `node scripts/who-writes.mjs <file>`（租约 + mtime + 最后登记触达 + 在线会话 → `leased` 别动 / `recent` 先等再问 / `orphan` 是残留可接手）。不带参数 = 全仓总览。细则见 `docs/提交与分账制度-20261212.md` 三.9。

## 五、细则索引（正文都在这里，按需读，不要整页读）

| 想知道什么 | 读哪个 |
| --- | --- |
| 记忆存哪、每轮注入多少预算、学习闭环的五道闸 | `docs/记忆与上下文规范.md` |
| 待续话题表怎么抽、什么时候该开口、wake-score 的四种模式 | `docs/待续话题与开口判断.md` |
| 「改了没生效」怎么核、宿主级公共服务清单 | `docs/上线核对与宿主服务.md` |
| Windows 启动项为什么不能改后缀 | `docs/Windows启动项纪律.md` |
| 先查再动的两条实锤与反向验证要求 | `docs/工作纪律-先查再动.md` |
| 目录结构、判据在哪、已知的债 | `docs/ARCHITECTURE.md` |
| 一条决策一页（为什么这么改） | `docs/adr/README.md` 是索引（编号/状态/落在哪），正文在同目录 |
| 交接单怎么写、状态机、`HANDOFF.md` 索引规则 | `docs/交接单规范-20261212.md` |
| 加功能怎么加才不把 bridge 撑爆 | `docs/加功能规范-健康加法-20261211.md` |
| 工程成熟度怎么算、当前弱项 | `docs/工程成熟度评估-20261211.md` |
| 哪些文件能进 GitHub 私有镜像、怎么同步 | `docs/镜像仓库与入库边界.md` |

## 六、常用入口

```
npm run map             # 找功能在哪：--find=关键词 / --file=文件名（先这个，别满目录 grep）
npm run map:check       # 体检：有没有新文件还没归类
npm run verify          # 全量校验（提交前）
npm run check:core      # 17 项核心测试（快）
npm run test:coverage   # 覆盖率棘轮（行/函数逐文件、分支平均值）
node scripts/ci-sync.mjs            # 推镜像并后台盯 CI（post-commit 已自动做，这是手动补推）
node scripts/ci-sync.mjs --auto     # post-commit 调用的模式：同 sha 不重推、2 分钟内合并成一批
node scripts/arch-gate.mjs --committed   # 架构棘轮，看上帝文件/巨型/重复/死码
node scripts/adr-index.mjs --write       # 加完 ADR 重建索引（verify 会比对新鲜度）
node scripts/doctor.mjs                  # 运行时体检
node scripts/bridge-daemon.mjs --status  # 桥接进程状态
```

**远端 CI 的地位（2026-12-19 起）**：`npm run verify` 在你本机跑，很多判据看不见
「干净检出 + Linux」的差异。远端 CI（`<owner>/private-mirror`，workflow `verify.yml`）
每笔提交由 post-commit 自动推镜像触发，结果落在 `state/ci-last.json`，红了写
`state/ci-fail.md` 并弹窗。**提交后不要以为本机 verify 绿就完事**：等那条 CI 结局，
红了先看 `state/ci-fail.md` 再改；连续红就先修 CI，不要继续堆提交。

推送链路自己会找路，不需要人记代理端口：`mirror-push` 先直连（45s 没数据就放弃），
判成网络类失败自动改走本机 `28080`；撞镜像锁最多等 7×30s。两条路都不通时，失败会写
`state/ci-sync-fail.json`，**下一次任何人提交前** `ci-hint` 都会打印「上一笔 xxx 没推上去：
原因」并后台补推——所以看到这行就去修网络，别以为已经推上去了。