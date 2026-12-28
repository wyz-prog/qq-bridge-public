# 决策索引（ADR）

> 本文件由 `node scripts/adr-index.mjs --write` 生成，不要手改——`npm run verify` 会比对它和磁盘是否一致。
> 加新决策：复制 `TEMPLATE.md` 为 `NNNN-短标题.md`，跑一次 `--write`。

| 编号 | 决策 | 状态 | 落在哪 |
| --- | --- | --- | --- |
| [0001](0001-状态容器-APP_STATE.md) | 0001 用 APP_STATE 单容器承接桥接全局状态，模块只读写容器不各自存状态 | 已采纳（2026-12-10） | `src/bridge.js`、`src/*-lib.js`、`docs/加功能规范-健康加法-20261211.md` |
| [0002](0002-棘轮门禁代替一次性清理.md) | 0002 用棘轮门禁盯住架构，不做一次性大清理 | 已采纳（2026-12-11） | `scripts/arch-gate.mjs`、`scripts/arch-baseline.json` |
| [0003](0003-codemod-写前SHA锁与逐字节保真.md) | 0003 机械改造必须带写入前 SHA 锁与逐字节保真判据 | 已采纳（2026-12-10） | 拆分 `bridge.js` 的 codemod 脚本、`.task-state/` |
| [0004](0004-分层单向禁止反向依赖.md) | 0004 分层单向：除 bridge.js 外任何 src 模块不许 import bridge.js | 已采纳（2026-12-11） | `scripts/arch-gate.mjs` 的 `scanLayering()`、`docs/加功能规范-健康加法-20261211.md` |
| [0005](0005-判据收敛到verify一条命令.md) | 0005 判据收敛到一条 `npm run verify`，本地跑的就是 CI 那套 | 已采纳（2026-12-11） | `scripts/verify.mjs`、`eslint.config.mjs`、`eslint-suppressions.json`、`scripts/syntax-baseline.json` |
| [0006](0006-提交按目录分批与入库边界.md) | 0006 提交按目录分批，仓库只收"源码+判据+文档"，不收备份与个人内容 | 已采纳（2026-12-11） | `.gitignore`、`.githooks/pre-commit`、本次四批提交（`src` 211 / `scripts` 738 / `docs+plugins` 76 / 配置） |
| [0007](0007-抽模块先抽零闭包纯函数.md) | 0007 从 bridge.js 抽模块的顺序：先零闭包纯函数，再带依赖的簇 | 已采纳（2026-12-11） | `src/text/text-split.js`、ADR-0003（写前 SHA 锁）、ADR-0004（分层单向）（当时用的一次性 codemod 脚本 scripts/codemod-20261211-textsplit.mjs，已随搬家用完即删；ADR 只记历史不回溯，这里留字面记录，不当作活链接） |
| [0008](0008-棘轮只量已提交的-bridge.md) | 0008 棘轮只量「已提交」的 bridge.js：`--committed` | 已采纳（2026-12-11） | `scripts/arch-gate.mjs`、`scripts/verify.mjs`、ADR-0002（上涨必须写理由）、`docs/租约系统为什么没拦住-20261211.md` |
| [0009](0009-判据只量提交-不读工作树草稿.md) | 0009 判据只量「这次提交」：所有门禁的取样口径统一到 HEAD，不读工作树里的草稿 | 已采纳（2026-12-11） | `scripts/verify.mjs`、`scripts/arch-gate.mjs`、`scripts/module-gate.mjs`、ADR-0008（先只在 bridge.js 上做了这件事） |
| [0010](0010-新模块准入与脚手架.md) | 0010 新模块准入三条规则 + 脚手架：让「正确的写法」成为阻力最小的写法 | 已采纳（2026-12-11） | `scripts/module-gate.mjs`、`scripts/module-baseline.json`、`scripts/new-module.mjs`、`docs/加功能规范-健康加法-20261211.md` |
| [0011](0011-记忆存储不换库但定四条硬线.md) | 0011 记忆存储暂不换库，但把「什么时候必须换」写成四条硬线 | 已采纳（2026-12-11） | `src/memory/memory-scale.js`、`scripts/memory-scale.mjs`、`scripts/test-memory-scale.mjs`、`scripts/verify.mjs`（第 12 步「存储规模」）、`docs/记忆架构成熟度-20261211.md` |
| [0012](0012-内核漂移分两类判据.md) | 0012 内核漂移拆成两类判据：8 个模块判逐字节，experience-lib 只判名字面 | 已采纳（2026-12-11） | `scripts/kernel-shared.mjs`、`scripts/check-kernel-drift.mjs`、`scripts/sync-kernel.mjs`、`docs/记忆架构成熟度-20261211.md`、ADR-0011 |
| [0013](0013-改库前信任复核.md) | 0013 改库前先问来源：低信任经验不许靠反复强化洗白 | 已采纳（2026-12-12） | `src/experience/experience-trust.js`、`src/experience/experience-lib.js`（两处更新分支）、`src/experience/experience-metrics.js`（面板 `trust` 段）、`scripts/test-experience-trust.mjs`、`docs/记忆架构成熟度-20261211.md` |
| [0014](0014-拆文件固定五步.md) | 0014 拆大文件固定五步：先依赖图，再切，再验三条 | 已采纳（2026-12-12） | `src/experience/experience-core.js`、`src/experience/experience-store.js`、`src/experience/experience-audit.js`、`src/experience/experience-gc.js`、`src/experience/experience-lib.js`、`src/mind/mind-signals.js`、`src/mind/mind-store.js`、`src/mind/mind-lib.js`、`src/repeat-text.js`、`src/repeat-guard.js`、`src/tts-text.js`、`src/tts-edge.js`、`src/token/token-ledger.js`、`src/token/token-ledger-report.js`、`src/token/token-ledger-util.js`、`scripts/test-experience-split.mjs`、`scripts/test-mind-split.mjs`、`scripts/test-repeat-split.mjs`、`scripts/test-tts-split.mjs`、`scripts/test-token-ledger-report.mjs`、`scripts/test-token-ledger-split.mjs`、`scripts/coverage-gate.mjs`、`scripts/arch-gate.mjs`、`scripts/module-gate.mjs`、ADR-0003、ADR-0004、ADR-0010 |
| [0015](0015-主动查询的用上回流.md) | 0015 主动查询也要有「用上了」：召回后印证回流 | 已采纳（2026-12-12） | `src/experience/experience-recall-usage.js`、`src/experience/experience-lib.js`（`recallExperiences` 的 via='tool' 分支 + 两条印证分支）、`src/experience/experience-metrics.js`（`proactive.reuse`）、`scripts/memory-metrics.mjs`、`scripts/test-experience-recall-usage.mjs` |
| [0016](0016-同场景两种做法打墓碑.md) | 0016 同场景两种做法：老条打墓碑，不许强行并成一条 | 已采纳（2026-12-12） | `src/experience/experience-lib.js`（`addExperience` 的去重分支与新增分支）、`scripts/experience-forget.mjs`、`scripts/test-experience-supersede.mjs`、`docs/记忆成熟度-社区对标校准-20261212.md` |
| [0017](0017-拒答两道闸.md) | 0017 拒答：先量再加两道闸，把「像但不是」挡在门外 | 已采纳 |  |
| [0018](0018-成本侧进面板.md) | 0018 成本侧进面板：延迟与上下文 token 成为可量的数 | 已采纳 |  |
| [0019](0019-双时态三时间点.md) | 0019 双时态：validAt / invalidAt / expiredAt 三个时间点 | 已采纳 |  |
| [0020](0020-多证据召回去重.md) | ADR-0020：多证据召回——反复念同一件事会挤掉"另一面" | 已采纳 |  |
| [0021](0021-判错率口径-口水否定.md) | ADR-0021：判错率的口径——口水否定不是判错 | 已采纳 |  |
| [0022](0022-主动查询要看分母.md) | 0022 主动查询率只在"有场合"时才判：提示账本必须记分母 | 已采纳（2026-12-12） | `src/experience/experience-recall-nudge.js`、`src/experience/experience-metrics.js`、`scripts/test-experience-recall-nudge.mjs`、`scripts/test-experience-metrics.mjs`、ADR-0021（同一个毛病的前一例） |
| [0023](0023-零命中兜底.md) | 0023 零命中时垫一条：检索是系统的责任，不寄望她自己想起来查 | 已采纳（2026-12-12） | `src/experience/experience-semantic.js`、`src/experience/experience-core.js`、`src/experience/experience-metrics.js`、`scripts/test-experience-fallback.mjs`、`scripts/memory-abs-bench.mjs`、ADR-0022 |
| [0024](0024-公开基准LoCoMo.md) | 0024 接公开基准 LoCoMo：先只量召回，不拿它冒充端到端成绩 | 已采纳（2026-12-12） | `scripts/memory-locomo.mjs`、`src/experience/experience-lib.js`、`src/experience/experience-semantic.js`、ADR-0020、ADR-0023 |
| [0025](0025-查询超时分离.md) | 0025 查询超时与建向量超时分开：首字延迟不该给 embedding 网络往返陪葬 | 已采纳（2026-12-12） | `src/experience/experience-semantic.js`、`src/experience/experience-metrics.js`、`scripts/test-experience-semantic.mjs`、ADR-0023、ADR-0024 |
| [0026](0026-端到端口径与时间戳.md) | 0026 · 补端到端口径，并把时间戳补进注入文本 | 已采纳 |  |
| [0027](0027-多跳探针-查询改写.md) | 0027 · 多跳探针：查询改写只值 1.8pt，不上线 | 已采纳（结论：不改默认行为） |  |
| [0028](0028-换库判据补趋势.md) | 0028 · 换库判据补上「还有多久」与「会不会真到」 | 已采纳 |  |
| [0029](0029-淘汰质量审计.md) | 0029 · 淘汰质量审计：先分清"晋升"和"丢弃" | 已采纳 |  |
| [0030](0030-能力基线锁进体检.md) | 0030 · 把能力基线锁进日常体检 | 已采纳 |  |
| [0031](0031-preset-装配的三处登记.md) | ADR-0031 preset 装配的三处登记（少一处就静默降级） | 已采纳 |  |
| [0032](0032-成本口径-三类计费与实测优先.md) | ADR-0032 成本口径：先测真值，再分三类计费 | **已采纳（2026-12-12 落地，实施记录见文末）** |  |
| [0033](0033-召回基准的语料与判据.md) | ADR-0033 召回基准的语料与判据：解析器别决定语料面，语料变化别当算法回归 | 已采纳 |  |
| [0034](0034-语义闸门从0.55降到0.50.md) | ADR-0034 语义闸门从 0.55 降到 0.50：召回与精度的量化取舍 | 已采纳 |  |
| [0035](0035-备份可恢复性演练.md) | ADR-0035 备份可恢复性：从"有备份"到"备份读得回" | 已采纳 |  |
| [0036](0036-备份演练验每一份.md) | 0036 备份演练要验每一份：旧备份只判"读得回" | 已采纳（2026-12-12） | `scripts/restore-drill.mjs`、`scripts/verify.mjs`（`restore-drill` 步骤）、ADR-0035 |
| [0037](0037-bridge触顶抽模块.md) | 0037 bridge.js 触顶的处置：抽模块，不抬上限 | 已采纳（2026-12-12） | `src/bridge.js`、`src/dsh/dsh-snapshot.js`、`scripts/arch-gate.mjs`、`scripts/test-dsh-snapshot.mjs` |
| [0038](0038-提交边界按会话分.md) | 0038 提交边界要按会话分：路径提交也必须声明清单 | 已采纳（2026-12-12） | `scripts/lease-commit-gate.mjs`、`scripts/commit-own.mjs`、`scripts/session-identity.mjs`、ADR-0037 |
| [0039](0039-会话隔离用worktree.md) | 0039 会话隔离用 worktree：租约让人排队，worktree 让人并行 | 已采纳（2026-12-12） | `scripts/worktree-session.mjs`、`scripts/task-lease.mjs`、`scripts/lease-commit-gate.mjs`、ADR-0038 |
| [0040](0040-会话隔离对多宿主通用.md) | 0040 会话隔离对多宿主通用：owner 自报，不读宿主的 sid | 已采纳（2026-12-13） | `scripts/worktree-session.mjs`、ADR-0039、ADR-0038 |
| [0041](0041-恢复后向量必须能重建.md) | 0041 恢复演练加第 ④ 步：向量必须能重建，不是"设计上能" | 已采纳（2026-12-13） | `scripts/restore-drill.mjs`、`src/experience/experience-semantic.js`（`syncItemVectors`）、ADR-0035、ADR-0036 |
| [0042](0042-分层拿磁盘对账.md) | 0042 分层不许只写在文档里：一条命令拿磁盘对账 | 已采纳（2026-12-13） | `scripts/layer-map.mjs`、`scripts/verify.mjs`（`layer-map` 步骤）、`docs/记忆七层对账-20261211.md` |
| [0043](0043-WAL回收做成命令.md) | 0043 WAL 回收做成一条命令：dry-run 默认，busy 就跳过 | 已采纳（2026-12-13） | `scripts/wal-maintain.mjs`、`scripts/layer-map.mjs`（WAL 告警来源）、ADR-0042 |
| [0044](0044-来源交叉验证.md) | 0044 来源交叉验证：只有另一个来源也这么说，才抬信任 | 已采纳（2026-12-13） | `src/experience/experience-corroboration.js`、`src/experience/experience-lib.js`（写入热路径）、`scripts/trust-review.mjs`（`--corroborate` 子命令）、九维文档「安全与来源」、ADR-0041~0043 |
| [0045](0045-来源身份跟着会话走.md) | 0045 来源身份跟着会话走：auto-reflect 不该把自己标成唯一来源 | 已采纳（2026-12-13） | `src/experience/experience-autoreflect.js`、`src/experience/experience-metrics.js`、`scripts/memory-metrics.mjs`、ADR-0044 |
| [0046](0046-经验图先影子不进召回.md) | 0046 经验图：向量救措辞，图救关系（先影子，不进召回） | 已采纳（2026-12-13） | `src/experience/experience-graph.js`、`scripts/graph-extract.mjs`、`scripts/graph-shadow.mjs`、`scripts/test-experience-graph.mjs`、九维文档「存储选型」，ADR-0044/0045 |
| [0047](0047-实体消歧路径归一.md) | 0047 实体消歧：同一个文件只有一种写法才连得上 | 已采纳（2026-12-13） | `src/experience/experience-graph.js`、`scripts/graph-dedup.mjs`、`scripts/test-experience-graph.mjs`、`scripts/verify.mjs`（`memory-graph` 步骤）、ADR-0046 |
| [0048](0048-图接召回先换分母.md) | 0048 图接召回：先换分母再谈，线上形态上是负收益 | 已采纳（不接主召回，2026-12-13） | `scripts/graph-recall-eval.mjs`、`src/experience/experience-lib.js`、`src/experience/experience-semantic.js`、`scripts/graph-shadow.mjs`、ADR-0046、ADR-0047 |
| [0049](0049-技术经验池建成但不接.md) | 0049 技术经验池：建成了，但真实流量里没有需求 | 已采纳（建池 + 影子记账，不接注入，2026-12-13） | `scripts/tech-sync.mjs`、`scripts/tech-shadow.mjs`、`scripts/tech-pool-eval.mjs`、`src/experience/experience-semantic.js`、`state/experience/tech-policy.json`、ADR-0048 |
| [0050](0050-技术检索的离线基准.md) | 0050 技术检索的离线基准：把"两个手测例子"变成门禁里的数 | 已采纳（2026-12-13） | `scripts/tech-bench.mjs`、`scripts/tech-recall.mjs`、`scripts/tech-sync.mjs`、`docs/tech-bench-baseline.json`、`scripts/verify.mjs`（6.82 步）、ADR-0049 |
| [0051](0051-召回棘轮在无私料检出里跳过.md) | 0051 · 召回棘轮在「无私料检出」里跳过，而不是长期报红 | 已采纳 |  |
| [0052](0052-分层盘点空目录按不适用跳过.md) | 0052 · 分层盘点只看「state 里有没有东西」，空目录不等于有运行数据 | 已采纳 |  |
| [0053](0053-按专名查历史事故.md) | 0053 按专名查历史事故：图当排查索引，不当召回通道 | 已采纳（2026-12-13） | `scripts/graph-lookup.mjs`、`scripts/graph-kind-fix.mjs`、`src/experience/experience-graph.js`（`isPathLikeName` / `demoteBadFileKinds`）、ADR-0046、ADR-0047、ADR-0048、ADR-0050 |
| [0054](0054-observe层是社交话术暂存区.md) | 0054 observe 层是社交话术的暂存区，不是"提升失败" | 已采纳（2026-12-13） |  |
| [0055](0055-发布出口闸.md) | 0055 发布出口闸：安全这一维缺的不是"核真伪"，是"别把私料带出去" | 已采纳（2026-12-13） |  |
| [0056](0056-写入出口-归档可查.md) | 0056 写入维出口：过期归档要有入口，否则等于"存了找不回来" | 已采纳（2026-12-13） |  |
| [0057](0057-召回缓存三层.md) | 0057 召回缓存三层：把"同一句话问第二遍"的成本从 130ms 压到 2ms | 已采纳（2026-12-13） |  |
| [0058](0058-LongMemEval证据级召回.md) | ADR-0058 · LongMemEval 证据级召回基线（oracle 子集先行） | 落地（2026-12-13） | ADR-0024（LoCoMo 公开基准）、ADR-0034（语义准入门槛）、ADR-0057（召回缓存）、`docs/记忆成熟度-社区对标校准-20261212.md` 第七节 |
| [0059](0059-召回延迟与embed熔断.md) | 0059 · 注入侧召回延迟：280ms 阈值误降级 → 600ms + embed 熔断 | 已采纳 |  |
| [0060](0060-注释式准入minSim.md) | 0060 · 注释式准入：minSim 0.1→0.3（拒答 80%→90%） | 已采纳 |  |
| [0061](0061-社区口径校准-202612.md) | 0061 · 社区口径校准（2026-12）：我们缺的是"质量指标"和"动态更新"，不是层数 | 已采纳（结论 + 分数下修；recency 开关默认关） |  |
| [0062](0062-记忆质量测量.md) | 0062 · 记忆质量测量：陈旧分布 + 矛盾率接进日检（可观测 4.7→4.9） | 已采纳 |  |
| [0063](0063-动态更新稳健性.md) | 0063 · 动态更新稳健性：drill 证明"旧结论会压新结论"，recency 转默认开 | 已采纳 |  |
| [0064](0064-文本级矛盾抽检.md) | 0064 · 文本级矛盾抽检：0.0% 是真空还是测不到 | 已采纳 | ADR-0062（记忆质量测量）、ADR-0057（注入同族去冗余） |
| [0065](0065-recency真实侧折损.md) | 0065 · recency 乘子的真实侧折损：地板 0.5 从未触发 | 已采纳 | ADR-0063（动态更新 drill）、ADR-0057（召回缓存） |
| [0066](0066-同场景扇出.md) | 0066 · 同场景扇出：矛盾是 0，但库不成族 | 已采纳 | ADR-0064（文本级矛盾抽检）、ADR-0057（注入同族去冗余） |
| [0067](0067-整合候选盘点.md) | 0067 · 整合候选 0 组：库还太年轻，先攒数再蒸馏 | 已采纳 | ADR-0066（同场景扇出）、社区睡眠期整合（arXiv 2605.08538） |
| [0068](0068-账本条目标识.md) | 0068 · 召回账本补条目 id：注入面口径的前提 | 已采纳（2026-12-14 落地，主树 `ccd1552` ← 工作树 `wt/mem-ids` 的 `bb9a9bf`）；先前的阻塞见「阻塞证据与处置」 | ADR-0065（recency 真实侧折损） |
| [0069](0069-并行会话写入隔离.md) | ADR-0069：并行会话的写入隔离与原子合回 | 已采纳（2026-12-14） | ADR-0039（会话工作树）、ADR-0068（账本 ids，首次按本流程落地） |
| [0070](0070-压力消融与拓展排序.md) | ADR-0070：压力消融口径与拓展方向排序（社区对照） | 已采纳（2026-12-14） | ADR-0065（recency 真实侧折损）、ADR-0066/0067（扇出与整合候选）、ADR-0068（账本 ids） |
| [0071](0071-DSH插件生态借鉴.md) | ADR-0071：DSH 插件生态的对照与借鉴（注入预算 / 前缀稳定 / 限长硬门） | 已采纳（2026-12-14） | ADR-0070（压力消融与拓展排序）、ADR-0068（账本 ids）、ADR-0039/0069（工作树与原子提交） |
| [0072](0072-注入块指纹与冻结方案.md) | ADR-0072：注入块指纹与「会话内冻结注入」方案 | 部分落地（指纹已写，代码在 worktree `wt/mem-ids` 的 `5a97d2e`，合回待主树空闲）；冻结注入待数据后开 | ADR-0071（DSH 插件借鉴）、ADR-0068（账本 ids）、ADR-0069（并行会话写入隔离） |
| [0073](0073-原句留存episode方案.md) | ADR-0073：原句留存（episode）旁路方案与最小试点 | 试点已落地（骨架脚本，未接主链路）；注入开关默认 off | ADR-0070（拓展排序，B 方向第一）、ADR-0071（DSH 插件借鉴）、ADR-0057（去冗余）、ADR-0064（矛盾抽检） |
| [0074](0074-提交片段级暂存评估.md) | 0074 提交片段级（hunk 级）暂存可行性评估 | **草案 · 待拍板**（2026-12-25，本轮未改动提交闸） | `scripts/commit-own.mjs`、`docs/adr/0006-提交按目录分批与入库边界.md`、框架任务 #180 |
