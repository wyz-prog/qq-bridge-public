#!/usr/bin/env node
/**
 * coverage-gate.mjs — 覆盖率棘轮：只许涨，不许跌。
 *
 * 为什么要有它：`verify` 到这一轮为止只能回答"测试绿不绿"，回答不了"我的改动被测到多少"。
 * 12-11 抽 `text-split.js` 时才发现，`isRecord()` 的跨 realm 缺口能潜伏一年多，就是因为
 * 没人量过"这块代码到底被走过没有"。绿灯是必要条件，不是充分条件。
 *
 * 口径（四条，故意保守）：
 *   1. 只量 `SRC` 里被这些测试**真的加载过**的文件——没加载的不算 0%，算"没测到"，单独列出来。
 *   2. 行覆盖率是**逐文件**判据；函数覆盖率同样逐文件判。
 *   3. 分支覆盖率只判**平均值**（`BRANCH_TOLERANCE` 0.5 个百分点的容差）：单文件分支占比很容易
 *      被一次等价重构改掉，逐文件判就会逼人写怪代码来"换数字"；但平均值是不会说谎的——
 *      它掉 0.5 个点以上，一定是真删了用例或漏了场景。2026-12-11 加这一条时，
 *      7 个文件的分支只有 47%~83%，而"配置写错时的兜底"全在这段里。
 *   4. 基线在 `scripts/coverage-baseline.json`，`--update` 才写。跌了就红，涨了只提示收紧。
 *
 * 用法：
 *   node scripts/coverage-gate.mjs            # 检查（0=没跌 / 1=跌了 / 2=工具错）
 *   node scripts/coverage-gate.mjs --json     # 机器可读
 *   node scripts/coverage-gate.mjs --update   # 把当前值写进基线（先确认不是靠删测试涨的）
 */
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFailedFiles, recheckFailed, formatRecheck } from './lib/flaky-recheck.mjs';
import { writeCoverageFailLog } from './lib/coverage-fail-log.mjs';
import { parseLcov, judgeLine, judgeFuncs } from './lib/coverage-judge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/**
 * 测试清单 / 仓库根：可从外部注入（2026-12-24）。
 *
 * 为什么开这个口：本文件会作为 coverage-ratchet 发到 npm。被装在 `node_modules/` 里跑时，
 * 脚本所在包根不是「使用者的仓库」——外部仓库传 --tests 也解析到包内，必然报两百多个
 * scripts/test-*.mjs 不存在。工具声称「量你仓库的测试」，实际量的是打包者自己的。
 * 社区同类（nyc / c8 / jest 的覆盖率门槛）一律从参数或配置取目标，没有把清单写死在包里。
 *
 * 优先级：--tests=a,b > COVERAGE_TESTS=a,b > 内置清单。
 * 仓库根：--root= > COVERAGE_ROOT > （注入清单时取 cwd）> 脚本所在包根（本仓行为不变）。
 */
const TESTS_OVERRIDE = (() => {
  const hit = process.argv.slice(2).find((a) => a.startsWith('--tests='));
  const raw = (hit ? hit.slice('--tests='.length) : '') || process.env.COVERAGE_TESTS || '';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
})();
const ARGV_ROOT = (() => {
  const hit = process.argv.slice(2).find((a) => a.startsWith('--root='));
  return hit ? hit.slice('--root='.length) : '';
})();
const ROOT = ARGV_ROOT
  ? path.resolve(ARGV_ROOT)
  : process.env.COVERAGE_ROOT
    ? path.resolve(process.env.COVERAGE_ROOT)
    : TESTS_OVERRIDE.length
      ? process.cwd()
      : path.resolve(HERE, '..');
// 基线路径可用 COVERAGE_BASELINE 覆盖：自测要拿"假的基线"验判据（比如把广度调大看是否判红），
// 不能为此去改真正的基线文件——测试不该动仓库里的判据。
// 2026-12-24：基线跟着「仓库根」走。本仓 HERE 就是 scripts/，路径不变；
// 外部注入清单/根时 ROOT 是使用者仓库，基线落在那里，而不是写进 node_modules——
// 写进包里的基线一升级就丢，还污染包目录（实测 0.1.1 在外部首次运行写到了包内 src/ 下）。
const EXTERNAL_ROOT = Boolean(TESTS_OVERRIDE.length || ARGV_ROOT || process.env.COVERAGE_ROOT);
const BASELINE = process.env.COVERAGE_BASELINE
  || path.join(EXTERNAL_ROOT ? ROOT : HERE, 'coverage-baseline.json');

/**
 * 被量的测试集：全部是 `check:core` 里的、纯本地无网络的脚本。
 * 扩容规矩：新抽出的模块，先给它写测试，再把测试文件加到这里——覆盖率门禁就跟着长一块。
 * 注意别把需要起 MCP/DSH 才能跑的测试放进来（如 test-qq-model-view.mjs 里那条要连本地 API 的用例）。
 */
let TEST_FILES = [
  // 2026-12-28：凭据读取回归（12 用例）。纯函数为主、零网络零端口；最后一条读真实
  // ~/.dsh/.credentials.yaml，没这文件时自己 SKIP。它锁的是 YAML 折叠块不被当成 key
  // 这件事——那条 bug 曾让语音识别/文生图/性情沉淀静默失效而日志只显示 401。
  'scripts/test-credentials-read.mjs',
  // 2026-12-28：换本子「生活摘要」回归。锁的是「换本子时她自己的经历也要跟过去」——
  // 这条缺口的现场表现是用户说的「一换本子就失忆」：新本子只有 2500 字对话，
  // 不知道自己今天说过什么、写过什么日记。
  'scripts/test-life-recap.mjs',
  // 2026-12-25：发布前硬闸直测（它一静默变绿，私料就直接进 registry，事后只能 unpublish）。
  // 加进来的原因不只是「该跑」——它在这之前就红着没人知道：publish-guard 后来加了
  // 「bin 敲 --help 必须打得出用法」「认不出的参数必须非 0 退出」两道检查，夹具没跟上，
  // 「干净包应放行」那条永久红，而它不在任何批跑清单里。没 npm 的环境它会自己 SKIP 退出 0。
  'scripts/test-publish-guard.mjs',
  // 2026-12-25：公开包接口表防漂（六个 manifest 的 cli/exitCodes 必须与源文件对得上）——
  // 纯本地静态检查，零网络零端口。cac58e47 那笔先走 test-registry-allow 豁免（同笔新增文件
  // 会被 registered-paths 判「被点名但没入库」），这一笔转正。
  'scripts/test-manifest-cli.mjs',
  // 2026-12-25：端口探测三态（超时不许当「端口空着」）—— 自己起 127.0.0.1 随机端口，不依赖外部进程。
  // 上一笔（ffcc421b）先走 test-registry-allow 豁免，因为 registered-paths-tracked-check 只认主索引
  // 已跟踪的文件，同笔「新增测试 + 在 coverage-gate 点名」必被误判；这一笔才是它的真归属。
  'scripts/test-proxy-guard-port.mjs',
  // 2026-12-24：json-gate 在没有 git 仓时不许假装通过（裸装实测把 git 用法刷满屏且退出码不是 2）
  'scripts/test-json-gate-nonrepo.mjs',
  // 2026-12-26：git-guards --only 空值/裸参/非法名必须 fail-fast 退出，不许静默跑全量；纯本地子进程，零网络零端口
  'scripts/test-git-guards-only.mjs',
  // 2026-12-26：audit-models-live --align 与 --json 互斥，避免计划文本污染 JSON 输出；纯本地子进程，不真连 DSH
  'scripts/test-audit-models-flags.mjs',
  // 2026-12-26：导出物必须带上 publish-guard 与 privacy-scan（含 lib 依赖），发布闸⑤层不断链；临时目录跑一次导出
  'scripts/test-oss-export-guard-deps.mjs',
  // 2026-12-26：出站 push 判据补数组末项/行尾写法盲区，点调用与无 git 不命中；临时目录注入
  'scripts/test-check-spawn-usage.mjs',
  // 2026-12-24：睡眠/挂起恢复后补一次聊天历史（11:50 他没被回的那条）
  'scripts/test-resume-catchup.mjs',
  // 2026-12-22：收尾口径守卫（他在这句道别之后又开口时，不得再注入「别再打招呼」）
  'scripts/test-closing-guard.mjs',
  'scripts/test-console-static.mjs',
  // 2026-12-26：两条静态 JS 路由读盘抛错时不得二次写头（HEADERS_SENT）
  'scripts/test-console-static-headers-sent.mjs',
  // 2026-12-24：调研闸「验笔迹」——编造的 quote 必须被拒
  'scripts/test-recon-gate-strict.mjs',
  'scripts/test-md-to-plain.mjs',
  'scripts/test-role-card.mjs',
  'scripts/test-hardening.mjs',
  'scripts/test-text-split.mjs',
  'scripts/test-thought-harvest.mjs',
  // 既有测试：本来就绿，之前只是没被门禁看见，所以 sticker-lib 的覆盖被低估了一半
  'scripts/test-stickers.mjs',
  'scripts/test-sticker-store.mjs',
  'scripts/test-slang-learn.mjs',
  // 12-14：accounts-claim 8 个平台的直测（之前这一片完全没被覆盖量看见）
  'scripts/test-accounts-claim-routes.mjs',
  // 12-14：accounts-overview 的 35 条直测（748 行的只读汇总端点，之前只靠变异口径看见）
  'scripts/test-console-routes-accounts-overview.mjs',
  // 12-27：控制台提速线的两份直测。先豁免入库（registered-paths 只认已跟踪文件），
  // 本笔转正——耗时聚合是纯函数、SWR 只断言不依赖库内容的口径，都快且无外部依赖。
  'scripts/test-console-route-timing.mjs',
  'scripts/test-library-swr.mjs',
  'scripts/test-model-prices.mjs',
  'scripts/test-md-to-plain-edges.mjs',
  // 12-11 下半场：补分支。行覆盖已经很高、但"配置写错/存盘失败"这些分支没走过，
  // 而它们恰好是静默算错钱、静默丢数据的入口。
  'scripts/test-sticker-branches.mjs',
  'scripts/test-model-prices-branches.mjs',
  'scripts/test-slang-branches.mjs',
  'scripts/test-thought-harvest-branches.mjs',
  'scripts/test-role-card-edges.mjs',
  // 12-12：token 账本拆出报表层 / 工具层，金样本 + 接线测试进来，
  // 让 token-ledger*.js 三块都被棘轮看见（之前这一片根本没人量）。
  'scripts/test-token-ledger-report.mjs',
  'scripts/test-token-ledger-split.mjs',
  'scripts/test-token-usage.mjs',
  'scripts/test-bridge-pure-split.mjs',
  // 12-22：私聊「零发送」回滚判据的直测（回滚 / 不回滚 / 水位没推进 / 快照跨回合作废）。
  // 之前这段判据只在真实回合里被间接踩到，加了门禁才量得到 rollback-read-state-if-no-reply-v2。
  'scripts/test-wake-turn-sent-rollback.mjs',
  // 12-22 晚：孤儿桥判定（父进程已死才算孤儿）与「7ms 假失败不进熔断闸」的直测，
  // 分别护着 ops stop 的清理判据与 tier-fail-breaker 的 strikes 记账。
  'scripts/test-ops-orphan-bridge.mjs',
  'scripts/test-desktop-tier-nofail.mjs',
  'scripts/test-bridge-stage-10-startup.mjs', // 2026-12-21：runStage10 启动副作用直测（脚本在→起子进程→写 state/*.log）
  'scripts/test-commit-own-tree-guard.mjs', // 2026-12-21：commit-own 提交后自审（钩子偷改索引必须拒绝并撤回）
  'scripts/test-recon-gate.mjs', // 2026-12-22：开工调研闸（代码改动须有新鲜调研记录，本地现状+社区口径带来源）
  'scripts/test-recon-prune.mjs', // 2026-12-22：调研记录过期清扫（只删超 24h 的失效记录，dry-run 先行，坏 JSON 保留）
  'scripts/test-file-lock.mjs',
  // 12-12 夜间：三片"小而热"的纯函数（归属判定 / 引用时间 / 桶宽）第一次进棘轮。
  // 它们一直在每条消息的路径上，但体量小、看着不会错，所以从来没被测过。
  'scripts/test-small-pure.mjs',
  // 12-12 深夜 N22：任务归因（byTask）在报表层，必须让棘轮看见，否则新代码一进来就判"覆盖跌了"。
  'scripts/test-task-attribution.mjs',
  // 12-13 N23/N24：从 bridge.js 搬出来的纯函数簇（脱敏/标识符清洗、入站段渲染），
  // 搬完必须让棘轮看见 —— 否则「搬出去」只是换了文件放，还把原来的覆盖分母稀释了。
  'scripts/test-text-guards.mjs',
  'scripts/test-message-segments.mjs',
'scripts/test-social-wake-routes.mjs',
  'scripts/test-social-sticker-routes.mjs',
  'scripts/test-social-media-routes.mjs',
  'scripts/test-social-meme-routes.mjs',
  'scripts/test-social-voice-face-routes.mjs',
  'scripts/test-social-meme-make-routes.mjs',
  'scripts/test-social-study-routes.mjs',
  'scripts/test-social-life-routes.mjs',
  'scripts/test-self-ledger-routes.mjs',
  'scripts/test-diagnostics-routes.mjs',
  'scripts/test-media-send-routes.mjs',
  'scripts/test-social-send-gate.mjs',
  'scripts/test-knowledge-routes.mjs',
  'scripts/test-slang-routes.mjs',
  'scripts/test-social-selfwake-routes.mjs',
  'scripts/test-social-window-routes.mjs',
  'scripts/test-initial-prompt-routes.mjs',
  'scripts/test-stickers-admin-routes.mjs',
  // 43 刀：情绪聚合端点的两份测试（主流程 5 条 + 边界 14 条，桩共用 emotion-console-fixture）。
  // 两份都登记，否则这个模块的行覆盖只按主流程那 5 条算，边界那段等于没量。
  'scripts/test-emotion-console-routes.mjs',
  'scripts/test-emotion-console-edges.mjs',
  'scripts/test-probe-detect-routes.mjs',
  'scripts/test-model-chain-routes.mjs',
  'scripts/test-library-routes.mjs',
  'scripts/test-role-preset-routes.mjs',
  'scripts/test-owner-todo-routes.mjs',
  'scripts/test-sessions-routes.mjs',
  'scripts/test-autonomous-routes.mjs',
  'scripts/test-slang-admin-routes.mjs',
  'scripts/test-slang-id-routes.mjs',
  'scripts/test-send-operator-routes.mjs',
  'scripts/test-send-unified-routes.mjs',
  'scripts/test-send-message-parse.mjs',
  'scripts/test-plan-stamp.mjs',
  // 12-14：四个控制台路由模块的直测，之前只被变异口径看见，覆盖率门禁没量到
  'scripts/test-console-routes-social-wake-config.mjs',
  'scripts/test-console-routes-social-wait.mjs',
  'scripts/test-console-routes-evolution.mjs',
  // 12-15：三个模块一直有测试，但从没登记进门禁，于是「有测试」在报表里等于「没测」——
  // self-lib 实测 92.55% 却被报成 39.98%，taste-lib 72.22% 被报成 28.4%，
  // experience-gc 12.17% 里有一半是拆分裂变测试没算进来。后果是代码一长就「假跌」判红，
  // 逼人去补本来就测过的分支。三者都纯本地（mkdtemp 隔离根 / 纯函数），无网络、无外部服务。
  'scripts/test-self.mjs',
  'scripts/test-taste-capture.mjs',
  'scripts/test-experience-split.mjs',
  // 12-15：experience-gc 直测（20 条用例）。这个模块管同族晋升 / TTL / 合并 / 容量淘汰，
  // 全都会写库，此前 12% 行、0% 函数覆盖 —— 等于「遗忘层」从没被真跑过。
  'scripts/test-experience-gc.mjs',
  // 12-15：/api/socialV2/send-message 出站主链。此前两个测试其实都在、都绿，只是从没登记 ——
  // 门禁从没量到这块，18.7KB 的「她开口说话的唯一出口」在覆盖率上是空白。
  // 两份互补：老的是第二十刀搬出时随代码写的回归（96.22/84.95），新的是判据式（失败分型 200+ok:false vs 500、
  // 预占按条数撤回、插话登记本回合账本）。合并后 100/93.37/100。
  'scripts/test-console-routes-social-send-message.mjs',
  'scripts/test-social-send-message-routes.mjs',
  // 2026-12-27：三个「早就有专测、却从没进门禁批次」的文件——poke 路由、雪鹿状态轮询、私聊压缩配置。
  // 它们只在白盒批被顺带加载过（poke 因此被记成 22.15%，而专测实测近 100%），棘轮把「没测」误当成「掉了」。
  'scripts/test-console-routes-poke.mjs',
  'scripts/test-poll-snowluma-status.mjs',
  'scripts/test-private-compaction-config.mjs',
  // 12-17：源码定位器直测。此前 listSourceFiles / cutFunction 只被接线测试顺带触到、
  // 没进门禁批次；新增 readMainOnly / readRouteTable 后函数分母被稀释，棘轮假跌。
  'scripts/test-lib-bridge-source.mjs',
  // 12-17：好感账本的落盘层直测（11 条）。白盒进来后 affinity-lib 的函数分母变真
  // （29.17% → 20.51%），差的正是 load/save/容量护栏/平滑推进/自然回落/markSeen/snapshot
  // 这一段——之前只被线上顺带跑到。这份测试是把它补上，不是把地板降下去。
  'scripts/test-affinity-store.mjs',
  // 12-17：经验面板指标直测（12 条）。这个 413 行的模块是"经验层到底有没有用"的唯一读数，
  // 之前行 13.8% / 函数 0%——只有 CLI 顺带跑过默认路径，样本不足、兜底过多、降级分因、
  // 延迟分位、宽松否定这些判据全没被走过。现在行 92.49 / 函数 100。
  'scripts/test-experience-metrics-direct.mjs',
  // 12-27：淘汰质量审计的误删判据拆成两笔（hit≥3 / 仅importance），用临时 archive.jsonl 钉边界。
  'scripts/test-experience-evict-audit.mjs',
  // 12-28：唤醒注入审计段从 bridge-wake-prompt.js 搬到 src/wake/wake-blocks-audit.js，用临时 stateDir 钉落行与吞错。
  'scripts/test-wake-blocks-audit.mjs',
  // 12-28：媒体发送路由的四个公共件搬到 console-routes/media-send-shared.js，用假 d/st 钉限频/退位/气泡/引用解析。
  'scripts/test-media-send-shared.mjs',
  // 12-28：EPIPE 兜底从 bridge.js 搬到 src/bridge-process-guards.js，用假流钉「吞 EPIPE / 真故障留痕 / 无 on 不炸」。
  'scripts/test-bridge-process-guards.mjs',
  // 12-17：管家观测清单段的直测（15 条）**没进这批**，进了总套件 test-audit.mjs。
  // 原因查实了但没根治：它一旦进常规批（73 个文件并发 + --experimental-test-coverage），
  // runner 稳定报 `not ok - Unable to deserialize cloned data due to invalid or unsupported
  // version`（文件级 ERR_TEST_FAILURE）；同一文件单跑、两文件跑、五文件跑全绿，
  // 改掉 process.argv 改写与 http server 未等 close 两处之后依旧复现——是 runner 侧的
  // 序列化问题，不是测试本身红。宁可让它去总套件逐个 spawn（真跑、判退出码），
  // 也不把它塞进批次里换一个绿。
  // 12-17：唤醒提示词直测（5 条）。1061 行的聊天入口此前只被加载过（行 0.47%），
  // 补完行 78.21 / 分支 41.54 / 函数 63.64。四个场景：私聊 / 群聊 / bootstrap / 段内抛错。
  'scripts/test-build-wake-prompt.mjs',
  // 12-18：管家 QQ P0 兜底通知的桥侧消费函数直测（11 条）。这条路默认关、此前从没被任何测试走过；
  // 打开开关前先把「发到 private:ownerQQ / 24h 去重 / 发送失败保留重试 / 抛错吞掉」钉死。
  'scripts/test-butler-notify.mjs',
  // 12-18：管家 P0 桌面弹窗通知（scripts/butler-notify.mjs）直测 11 条——两路通道、24h 去重、
  // 弹窗失败不记已发。该模块是从 butler.mjs 搬出来的，不登记等于新代码没人量。
  'scripts/test-butler-notify-desktop.mjs',
  // 12-18：wake-score.js 的直测（1 条大用例，实测该文件行 100% / 函数 100%）。文件 24KB 一直在，
  // 只是从没登记进批次，所以 343 行的大文件在报表里只算「被加载」（行 39% / 函数 0%）。
  'scripts/test-wake-score.mjs',
  // 12-18：盘账发现 scripts 里大量测试文件早就在磁盘上、单跑全绿，只是从没登记进常规批，
  // 对应的 ≥300 行大文件在报表里只有「被顺带加载」的 20~45% 覆盖。以下 23 个逐个单跑验绿并实测
  // 目标文件行覆盖 ≥50% 后登记（不是新写测试，是把已有直测的账补上）。
  'scripts/test-emotion-db.mjs', // emotion-db.js 75.92%
  'scripts/test-experience-feedback.mjs', // experience-feedback.js 99.34%
  'scripts/test-emotion-veto.mjs', // emotion-semantic.js 53.16%
  'scripts/test-peer-emotion-state.mjs', // peer-emotion-state-lib.js 90.22%
  'scripts/test-affinity-axes.mjs', // affinity-axes.js 90.91%
  'scripts/test-owner-todo.mjs', // owner-todo-lib.js 91.13%
  'scripts/test-learning.mjs', // learning-lib.js 98.52%
  'scripts/test-person-model.mjs', // person-model-lib.mjs 94.41%
  'scripts/test-experience-semantic.mjs', // experience-semantic.js 89.98%
  // 2026-12-24：三个离线假 embed 专测此前漏登记，mem/disk 缓存命中、向量去重、零命中兜底
  // 分支的覆盖没被算进棘轮（测试一直存在且单跑全绿，是清单漏项，不是测试不够）。
  'scripts/test-semantic-cache.mjs', // 查询向量 mem/disk 两层缓存 + 结果缓存失效
  'scripts/test-semantic-dedupe.mjs', // dedupeByVector 纯函数：同族名额压 keep
  'scripts/test-experience-fallback.mjs', // 零命中兜底：最接近条目垫 1 条 / 门槛不够不垫
  'scripts/test-life-line.mjs', // life-line-lib.js 99.35%
  'scripts/test-guide-lib.mjs', // guide-lib.js 91.64%
  'scripts/test-emotion-people.mjs', // emotion-people.js 75.73%
  'scripts/test-offline-rollup.mjs', // offline-rollup-lib.js 96.17%
  'scripts/test-diary-attribution.mjs', // diary-attribution-check.js 93.18%
  'scripts/test-autonomous-interest.mjs', // autonomous-interest-lib.js 56.41%
  'scripts/test-autonomous-attempt.mjs', // recordAttempt 失败尝试入经历账（2026-12-25）
  'scripts/test-diary-single-book.mjs', // scene-diary.js 82.95%
  'scripts/test-console-routes-memory.mjs', // console-routes-social-memory.js 96.20%
  'scripts/test-tier-chat.mjs', // bailian-api.js 79.09%
  'scripts/test-memory-consolidate.mjs', // memory-consolidate-lib.js 81.27%
  'scripts/test-memory-affect.mjs', // memory-domain.js 遗忘曲线 enabled 分支 + 接线位置（2026-12-27）
  'scripts/test-socialv2-state-serialize.mjs', // bridge-socialv2-state-serialize.js 撤回/表情额度账本（2026-12-27）
  'scripts/test-inbound-video.mjs', // message-segments.js 视频段进 media（12-24 新增的 L187-196，专测一直在、只是没登记）
  'scripts/test-autonomous-view.mjs', // autonomous-view-lib.js 76.75%
  'scripts/test-owner-commands.mjs', // bridge-owner-commands.js 99.34%
  'scripts/test-batch-132.mjs', // bridge-model-failure.js 62.25%
  'scripts/test-batch-114.mjs', // bridge-wake-send.js 81.66%
  // 12-21：wake/wake-speech.js 在报表里只有 39%（只是被别的测试顺带加载），而磁盘上
  // scripts/test-wake-speech.mjs 单跑实测该文件行 98% / 函数 92%——又是「直测没登记」这一类的账。
  'scripts/test-wake-speech.mjs', // wake-speech.js 98%（地板 40.63%）
  // 12-21：149/150/151 一直在测 mux-handle-tool-events.js 与 experience-recall-nudge.js，
  // 但从没登记进覆盖率批 —— 于是那两个文件的地板永远报「跌了」，涨的覆盖也白涨。
  // 同理 test-experience-recall-nudge.mjs 单跑就有 95.83%，也没登记。
  'scripts/test-batch-149.mjs', // console-routes/console-gateway-route.js
  'scripts/test-batch-150.mjs', // mux-handle-tool-events.js 84.52%（地板 2.11%）
  'scripts/test-batch-151.mjs', // experience-recall-nudge.js
  'scripts/test-experience-recall-nudge.mjs', // experience-recall-nudge.js 95.83%（地板 44.53%）
  'scripts/test-gate-receipt-indexcopy.mjs', // gate-receipt.mjs 索引副本算 tree 的两条路
  'scripts/test-wiring-keys-consistency.mjs', // 装配键对账（声明了 deps.X 却没人传 → 运行时 undefined）
  'scripts/test-slim-layer3-memory.mjs', // memory-domain.js 57.78%
  'scripts/test-dsh-split.mjs', // dsh-endpoint.js 49.84%（与常规批取并集）
  // 12-18：白盒 harness 拆分（audit-bridge-harness 1192→793）后，几个模块只剩「被加载」的覆盖，
  // 跌破了 12-17 基线。补直测把地板顶回去（不是 --update 往下改地板）。
  'scripts/test-experience-inject.mjs', // bridge-experience-inject.js 98.27%（基线 9.76%）
  'scripts/test-failure-classify.mjs', // quota-scope-policy.js 64.02%（基线 62.36%）
  'scripts/test-state-acl-unit.mjs', // state-acl.mjs 91.43%（基线 70.71%）
  'scripts/test-bridge-islands-core-unit.mjs', // bridge-islands-core.js 读写安全/allowed/key/canonical 纯函数直测
  'scripts/test-send-text-unit.mjs', // bridge-send-text.js isRetriableSendError 纯函数直测
  'scripts/test-fns-store-unit.mjs', // bridge-fns-store.js 47.45%（基线 41.08%）
  'scripts/test-recover-switch-compaction-failure-unit.mjs', // 100%（基线 8.2%）
  'scripts/test-quota-tier-unit.mjs', // bridge-quota-tier.js 45.12%（基线 14.13%）
  'scripts/test-plugin-session-chat-unit.mjs', // bridge-plugin-session-chat.js 67.52%（基线 5.15%）
  'scripts/test-stage-06b-wiring.mjs', // bridge-stage-06b.js 补装配/纯函数路径，与白盒并集顶回 47.99%
  'scripts/test-stage-04b-wiring.mjs', // bridge-stage-04b.js 直测 89.57%（基线 83.17%，补白盒波动余量）
  'scripts/test-session-maint-unit.mjs', // reconcile-session-titles / find-superseded-bridge-sessions 直测 100%（补白盒波动）
  'scripts/test-session-create-path.mjs', // bridge-session.js 建会话主体（157~233）分支直测：preset 两次尝试/state 落盘/登记册修剪/reset 丢弃/二次校验
  'scripts/test-session-notfound-keep.mjs', // bridge-session.js not-found 不换本子（探针 present/absent/unknown + 连挂阈值）—— 此前漏登记，白盒批 80.82% 的主因
  'scripts/test-stage-05-wiring.mjs', // bridge-stage-05.js 装配层直测 87.55%（基线 86.54%）：runStage05 挂载 + promotion/健康态/白名单委托
  'scripts/test-stage-03b-wrappers.mjs', // bridge-stage-03b.js 壳函数直测（runStage03b 纯装配 + 标题解析/字段缺口三组），补 45.71→43.24 那段
  'scripts/test-dsh-endpoint-unit.mjs', // dsh-endpoint.js 直测 96.76%（基线 49.84%，大文件达标 90→91/113）
  'scripts/test-tier-intimacy-units.mjs', // cool-down-tier 100% / group-budget-of 100% / intimacy-detail-of-v2 100% / pick-downgrade-tier 97.14%
  'scripts/test-wiring-batch2-units.mjs', // build-context-output-line / chain-index-for-context / apply-healed-tokens / flush-summaries 四个 100%
  'scripts/test-wiring-batch3-units.mjs', // archive-recall-event / smooth-intimacy-v2 / poll-snowluma-status / release-tier-quarantine 四个 100%
  'scripts/test-wiring-batch4-units.mjs', // affinity-update / refresh-mode / append-social-v2-poke / build-meme-nudge 四个 100%
  'scripts/test-wiring-batch5-units.mjs', // sent-record 100% / media-list 95% / upgrade-target 100%
  'scripts/test-wiring-batch6-units.mjs', // poke-notice / dsh-resync / video-gif-job 三个 100%
  'scripts/test-wiring-batch7-units.mjs', // avoid-saturated-tier 92% / config-reload 98% / reply-info 95%
  'scripts/test-wiring-batch8-units.mjs', // send-messages 100% / meme-fetch 91%
  'scripts/test-quota-tier-deep.mjs', // quota-tier 45.67%→95.67%（探针全分支 + 隔离阶梯 24h/3d/7d/30d）
  'scripts/test-micro-factories-batch9.mjs', // 40 个单函数搬运工厂批量直测，38 个 100%
  'scripts/test-micro-factories-batch10.mjs', // 20 个单函数搬运工厂（含定时器/文件读写桩），19 个 100%
  'scripts/test-micro-factories-batch11.mjs', // 20 个单函数搬运工厂，全 100%
  'scripts/test-micro-factories-batch12.mjs', // 20 个单函数搬运工厂，全 100%
  'scripts/test-micro-factories-batch13.mjs', // 10 个 ≤30 行工厂，全 100%
  'scripts/test-micro-factories-batch14.mjs', // 10 个 ≤40 行工厂（定时器桩/异步 catch），全 100%
  'scripts/test-micro-factories-batch15.mjs', // 10 个工厂（含 fetch/async 探针），全 100%
  'scripts/test-micro-factories-batch16.mjs', // 10 个工厂（出站/裁剪/自愈），全 100%
  'scripts/test-micro-factories-batch17.mjs', // 10 个工厂（脱敏/审计/探活/日记），全 100%
  'scripts/test-micro-factories-batch18.mjs', // 10 个工厂（收尾/表情索引/挂起/讨饭），全 100%
  'scripts/test-micro-factories-batch19.mjs', // 10 个工厂（会话快照/去重/退场/唤醒/看图档），全 100%
  'scripts/test-micro-factories-batch20.mjs', // 10 个工厂（忙判定/情绪因子/超限自愈/成员校验），全 100%
  'scripts/test-micro-factories-batch21.mjs', // 10 个工厂（召回归档/置顶链/额度比/范围配置），全 100%
  'scripts/test-micro-factories-batch22.mjs', // 10 个工厂（尾巴/预热/富余/升档/退避），全 100%
  'scripts/test-micro-factories-batch23.mjs', // 10 个工厂（读情绪/日记箱/网关取号/角色提示），全 100%
  'scripts/test-micro-factories-batch24.mjs', // 10 个工厂（换会话/收藏表情/预算文案/健康度），全 100%
  'scripts/test-micro-factories-batch25.mjs', // 10 个工厂（唤醒判定/收尾拦截/关系动态/权限提醒/外联闸/粘会话/升档/情绪睡/回复目标）
  'scripts/test-micro-factories-batch26.mjs', // 11 个工厂（说话闸/媒体归一/收消息/唤醒队列/人格卡/黑话摘要/网关限额/视频任务/跨窗口目录/表情搜索/参与度）
  'scripts/test-micro-factories-batch27.mjs', // 10 个工厂（压缩策略/口味提示/健康快照/跨私聊/桌面简报/还嘴/时间感/识图判定/排空队列/黑话落盘）
  'scripts/test-micro-factories-batch28.mjs', // 12 个工厂（实时积分/工具日志/会话清扫/隔离判定/任务恢复/升档评估/raw-config/免费段/配额状态/识图孪生/唤醒提醒）
  'scripts/test-micro-factories-batch29.mjs', // 10 个工厂（@目标/并发快照/表情图预算/整链静默/回复检查/后台造表情/话题锚点/收藏表情/表情索引入库/模型链复原）
  'scripts/test-micro-factories-batch30.mjs', // 10 个工厂（发图编排/在途回合恢复/求职求知/挂起问答/生成图发送/压缩前换本子/发表情/发相册图/会话判忙/黑话研究）
  'scripts/test-micro-factories-batch31.mjs', // 10 个工厂（表情图取回/回合事件跟踪/进程裁决/关系信号/历史归一/表情目录/回访/求知选题/人设节流/分镜动图）
  'scripts/test-micro-factories-batch32.mjs', // 10 个工厂（文件发送/凌晨日记唤醒/图片取回/媒体取回/看图描述/视觉工作档/唤醒排程/回合模型切换/灵犀探测/Qoder 探测）
  'scripts/test-batch-99-101.mjs', // fetchOneBotImage 直测：CDN URL/get_image/base64/本地文件/坏名过滤全分支（bridge-onebot-image）
  'scripts/test-self-sent-image.mjs', // 自己发过的本地图取回：isSafeSelfMediaPath 白名单 + fetchOneBotImage 本地路径口（bridge-is-safe-local-media-path / bridge-onebot-image）
  'scripts/test-onebot-image-branches.mjs', // fetchOneBotImage 拆成 5 个模块级函数后的错误分支直测：本地图超限/坏图/读不出、视频无 URL/空字节/超限/容器头/下崩、get_image 的 base64 超限与本地文件超限与抛错（bridge-onebot-image）
  'scripts/test-outreach-gate-pending.mjs', // 退避第一道前置 hasPendingInbound 全分支：真消息算待回、只 poke 不算、状态拿不到/形状不对/抛错一律不拦、退避 hold 与亲密度兜底（bridge-evaluate-outreach-gate）
  'scripts/test-media-video-bytes.mjs', // 静态契约：safe-fetch 图片/字节双出口、视频分支走 safeFetchRawBuffer、stage-15 装配传参、/api/video/ 白名单（bridge-onebot-image / bridge-stage-15 / console-route-table）
  'scripts/test-micro-factories-batch33.mjs', // 10 个工厂（断线实话/收图自动识图/换会话抄尾巴/降级链推进/桌面失败回传/复读换角度/Agnes 生图/图片转文字/额度台账对账/表情收藏落盘）
  'scripts/test-micro-factories-batch34.mjs', // 10 个工厂（自造表情/记忆排版/出站统一口/主动巡检排期/促销插档/额度见底处理/网关用途 key/200 假成功识别/退出清理清单/画面指纹）
  'scripts/test-micro-factories-batch35.mjs', // 10 个工厂（重启审计/身份校验/白名单读写/生活切片/日记注入/社会状态端点/每日摘要/测试发送/视频转 GIF/识图选档）
  'scripts/test-gate-guards.mjs', // 自动防线两件新闸：过闸回执（--no-verify 记账）+ 门禁耗时 SLO（P90/预算）
  'scripts/test-change-risk-gate.mjs', // 变更风险分级闸（R2 必须带 why/how/verify + 变更台账）
  'scripts/test-adr-audit.mjs', // ADR 闭环审计（被引用 / 不断链 / 复核台账）
  'scripts/test-config-drift-guard.mjs', // 配置漂移守卫（模型链/压缩阈值/注入轮数的快照比对）
  'scripts/test-bulk-change-gate.mjs', // 删除/批量改闸（删文件要点名、删测试要写明）
  'scripts/test-hook-coverage-check.mjs', // 钩子覆盖闸（每道闸都还在钩子里、且拦得住）
  'scripts/test-her-state-contract.mjs', // her.state.v1 契约（14 用例：两形态 / 陈旧标记 / 摊平 fields）
  'scripts/test-dsh-writes-gate.mjs', // .dsh 写入闸（新增写入点要交代，只读不误伤）
  'scripts/test-hedge-lint.mjs', // 模糊断言闸（没锚的「我记得/一般是」要红）
  'scripts/test-cross-repo-gate.mjs', // 跨仓接口闸（版本漂/目录没了要红）
  // 2026-12-19：这三个测试一直在跑，但不在覆盖率清单里 —— 于是 bridge-io-utils /
  // bridge-islands-peel-1 / scripts/lib-pending-exec 只能靠别的测试顺带覆盖，
  // 本机有 ~/.dsh 数据看着还行，CI 干净检出就整片跌（覆盖率棘轮在 CI 上一直红）。
  // 三个都是纯本地无网络（切片 IO 真临时文件、islands 逐字比对、待执行单走 OWNER_EXEC_DIR）。
  'scripts/test-bridge-slice2-utils.mjs', // 第二刀 IO/文本工具直测（DSH_HOME 造整套样本）
  'scripts/test-bridge-islands.mjs', // islands 逐字比对 64 个函数
  // 2026-12-20：补 301a065 新增分支的直测（原先只有注入路径，内部实现一行没跑，棘轮报 8 项下跌）
  'scripts/test-tier-cooldown.mjs', // markTierBlocked / isTierCoolingDown（零发送坏档按住 20min）
  'scripts/test-islands-peel1-smoke.mjs', // islands-peel-1 直测：3 组真断言 + 38 个函数入口（原来只靠逐字比对，一行不执行）
  'scripts/test-upgrade-cooling.mjs', // 升档前冷却闸（不放回坏档）
  'scripts/test-raccoon-headers.mjs', // 小浣熊官方目录请求头（X-Client-Channel/Name/UA/Version）
  'scripts/test-vision-timeout-invalidate.mjs', // 视觉会话超时也失效 + 5min 节流
  'scripts/test-cov-fetch-model-catalog.mjs', // 模型目录拉取直测（8 组，bridge-fetch-model-catalog 行/分支/函数 100/95.83/100）
  'scripts/test-cov-life-line-funcs.mjs', // 人生线库函数级直测（59 组，life-line-lib 函数 85.29%→100%）
  'scripts/test-cov-wake-schedule-rows.mjs', // 唤醒排班行补测（读 state / 在场闸 / 兜底分支，bridge-wake-schedule 行 100%）
  'scripts/test-cov-console-library.mjs', // 控制台资料库路由直测（48 组，console-routes-library 行 98.33 / 函数 100）
  'scripts/test-cov-social-send.mjs', // 社交发消息路由直测（console-routes-social-send-message 行 100 / 函数 100）
  'scripts/test-cov-audit-harness.mjs', // 审计工具桥接面直测（audit-bridge-harness 的状态包装/回合事件/探活结果落库）
  'scripts/test-cov-model-applier-branches.mjs', // 模型应用器 5 条失败/重试分支（bridge-model-applier 行 100 / 函数 100）
  'scripts/test-cov-peel-small.mjs', // dsh-our-memory 四导出 + 看门狗存在性守卫（our-memory 行 94.15）
  'scripts/test-cov-ledger-fns.mjs', // bridge-fns-ledger 纯函数簇直测（先按 bridge.js:685 的键名把 S 注满）：行 41.00 / 分支 91.84 / 函数 56.82
  'scripts/test-cov-outage.mjs', // dsh-outage 三条判定分支（no-down / too-short / 记账抛错）直测：行 97.18 / 分支 86.36 / 函数 100.00
  'scripts/test-cov-flush-queue.mjs', // outbound-flush-queue 补投五条失败路径（未授权/回执去重/失败放回/抛错/退避三档）：行 98.23 / 分支 93.55
  'scripts/test-cov-runtime-bridge.mjs', // runtime-event-bridge 入口 fail-closed 边界（__proto__ 穿透/duplicate/stale/error:/empty）：行 100.00 / 分支 80.30
  // 2026-12-23：出口隐私闸的第一条回归。同一个文件两处私料必须都报出来 —— 防「正则缺 g 只扫第一个命中」
  // 那个假绿 bug 复发（它让整道闸绿了很久，还在导出公开仓时报 0 命中）。
  'scripts/test-privacy-scan-gate.mjs', // 两处私料都报 + 「缺 g 只能取到 1 处」自证
  // 2026-12-20：dsh-client 的函数覆盖在 CI 只有 19.35%（地板 50%），不是代码退步，是**守它的测试
  // 一直没进清单**——只有 test-dsh-split 在名单里，而它只断言导出名字，不调函数。
  // 本机实测：把下面六个（都是既有、都能过）拉进统计后，dsh-client 行 58.65 / 分支 62.07 / 函数 63.27，
  // 17 通过 0 失败。以后新写 dsh 相关测试，记得同时登记进来，否则覆盖数字永远反映不了真实覆盖。
  'scripts/test-dsh-auth.mjs', // 登录/会话 cookie 路径
  'scripts/test-dsh-inbox-projection.mjs', // 收件箱投影
  'scripts/test-dsh-session-retire.mjs', // 会话退役
  'scripts/test-dsh-v2-wait.mjs', // v2 等待回合
  'scripts/test-mux-reconnect.mjs', // mux 重连
  'scripts/test-normalize-selfuser-refresh.mjs', // 历史归一：selfUserId 取值函数登录后异步刷新，isSelf 实时反映
  'scripts/test-quarantine-retention.mjs', // 隔离区批次目录超保留期回收（hidden/quarantine 前缀 + 反向注入）
  'scripts/test-src-evidence-retention.mjs', // 回滚基线/取证按 base 留版 + 年龄闸
  'scripts/test-turn-collector-narration.mjs', // 叙述回合收集
  // 2026-12-20 查出：下面三个测试一直没进清单 → 它们守的分支从没进过覆盖率统计，
  // 所以 301a065 一加新代码，棘轮就报「下跌」而不是「覆盖不足」。
  'scripts/test-wake-presence-gate.mjs', // 「一个身体」唤醒闸（含真读 state/self 的内部分支）
  'scripts/test-chain-advance.mjs', // 链路推进 + 零发送按住坏档
  'scripts/test-batch-144.mjs', // 工厂化装配清单（40 个 createXxx 导出存在性）
  'scripts/test-owner-reminder.mjs', // 决断提醒 + 待执行单（读单/更新/销账）
  // 覆盖 bridge-islands-peel-1 的主力：层1 搬运直测（导出/接线/行为）
  'scripts/test-slim-layer1.mjs',
  // 2026-12-19：控制台签到这一族的测试一直在跑（`npm run check:core` 与宽测里都有），
  // 但没进覆盖率清单，于是这 5 个模块 CI 上「根本不加载」，覆盖率只能靠 localMax 兜着。
  // 结果就是「签到接口被改没了也没人发现」——这不是覆盖率问题，是没人守。全部登记。
  // 这些测试都不联网、不碰真实 state、不真去签到（各自文件头写了纪律）。
  'scripts/test-check-inventory.mjs', // audit-check-inventory：签到清单读写与盘点
  'scripts/test-console-routes-trae-checkin.mjs', // trae 签到路由的守卫与失败路径
  'scripts/test-doubao-checkin-console.mjs', // 豆包签到控制台路由
  'scripts/test-doubao-checkin-schedule.mjs', // 豆包签到排期决策
  'scripts/test-doubao-checkin-throttle.mjs', // 豆包签到节流
  'scripts/test-teleagent-checkin-schedule.mjs', // teleagent 签到排期（失败封顶）
  'scripts/test-watchlist-governance.mjs', // watchlist：采集项治理（临时台账）
  // 2026-12-23：又是「守它的测试没进清单」这一型（和 12-20 的 dsh-client、12-23 的 outreach 同根）。
  // 现场：bridge-wake-delivery.js 函数覆盖基线 50%，CI 上只剩 33.33% —— 不是代码退步，
  // 36c8d2c0 把媒体判定/回滚潜水拆成新函数后，只有顺带 import 的边角料在统计，真正的直测从没跑。
  // 本机实测：两个文件各自单跑全绿（1 通过 0 失败），拉进统计后 wake-delivery 函数 80.56%。
  'scripts/test-wake-delivery.mjs', // bridge-wake-delivery 唤醒投递（媒体判定闭包 / 回滚潜水）：函数 80.56
  'scripts/test-episode-store.mjs', // memory-episode-store 增量缓存（行 34.6% 那笔地板就是靠它撑住的）
  // 2026-12-19：'scripts/test-butler-watchlist.mjs' 移到 ISOLATED_FILES —— 它和任何文件同批
  // 都会让 runner 偶发 "Unable to deserialize cloned data"（10 个一批也挂，单跑必绿）。
  // 2026-12-20：启动期「ROOT 下一定有 scripts/xxx」的守卫（备份 tick / 会话清扫 tick 的跳过分支）。
  'scripts/test-startup-root-scripts.mjs',
  // 2026-12-22：存量「从没进过批跑」的测试第一次收编。
  // 起因：scripts/ 下 844 个 test-*.mjs，批跑只覆盖 207 个；实证 test-key-hint.mjs 断言写死
  // 已改名的 qq_send_message，28 过 1 败躺了很久没人知道——它不在清单里，CI 从不跑。
  // 收编判据（缺一不进）：① 形态是 node:test；② 不写死本机路径/端口/真实 state；③ 本机实跑通过。
  // 这一批 89 个都过了三条：85 个直接通过，bridge-state 是修了「写死 63 个导出」的腐化后通过，
  // role-card 两个改成「私料不在就 skip」（roles/identity 不入库，CI 上必然没有），
  // arch-gate-committed 要读 git 历史所以 26 秒，是这批里最慢的一个。
  // 也故意没进来的：test-role-card-index / test-role-card-slim 读 roles/小鲸鱼.md（私料、不入库），
  // 已改成「私料不在就 skip」，但本机那份人设卡当前锚点漂移（slim 报丢 7 条锚点、identity-core 标记块 0 个），
  // 加进批跑就是每轮整批红。等有人把人设卡修好再登记（判据：node scripts/test-role-card-slim.mjs 自己绿）。
  // 另有一条 test-bridge-mcp-tool-names → scripts/dsh-tool-names.mjs：收集器实现已随同一笔入库，
  // 本批登记进上表，不再挂账。test-tool-name-routing 所测
  // salvage.js 一族已入库，本批登记进上表。
  // 故意没进来的：test-onebot-adapter 会真连本机 3001（运行中的 SnowLuma）+ 读 config.json，
  // 在 CI 上必崩——它是「本机端到端可行性验证」，不是单元测试。
  'scripts/test-a2-interest.mjs',
  'scripts/test-allow-path-fix.mjs',
  'scripts/test-arch-gate-committed.mjs',
  'scripts/test-auto-consolidate.mjs',
  'scripts/test-autonomous-arc.mjs',
  'scripts/test-autonomous-attention.mjs',
  'scripts/test-autonomous-clock.mjs',
  'scripts/test-autonomous-foreground.mjs',
  'scripts/test-autonomous-homecoming.mjs',
  'scripts/test-autonomous-lane.mjs',
  'scripts/test-autonomous-mood.mjs',
  'scripts/test-autonomous-needs.mjs',
  'scripts/test-autonomous-p0-fix.mjs',
  'scripts/test-autonomous-p1-fix.mjs',
  'scripts/test-autonomous-permission.mjs',
  'scripts/test-autonomous-plan.mjs',
  'scripts/test-autonomous-presence.mjs',
  'scripts/test-autonomous-real-actions.mjs',
  'scripts/test-autonomous-recall.mjs',
  'scripts/test-autonomous-regression.mjs',
  'scripts/test-autonomous-resource.mjs',
  'scripts/test-autonomous-social.mjs',
  'scripts/test-autonomous-theme-affinity.mjs',
  'scripts/test-autonomous-will.mjs',
  'scripts/test-autonomy-freedom.mjs',
  'scripts/test-boundary-precision.mjs',
  'scripts/test-boundary.mjs',
  'scripts/test-bridge-mcp-tool-names.mjs', // 后端 MCP 工具名收集器（dsh-tool-names.mjs）形状/不漏扫直测
  'scripts/test-bridge-pure-utils.mjs',
  'scripts/test-bridge-state.mjs',
  'scripts/test-console-routes-media-inspect.mjs',
  'scripts/test-content-hash-dedup.mjs',
  'scripts/test-content-source.mjs',
  'scripts/test-coverage-abs.mjs',
  'scripts/test-desire.mjs',
  'scripts/test-emotion-affinity-coupling.mjs',
  'scripts/test-exitcode-check.mjs',
  'scripts/test-flaky-recheck.mjs',
  'scripts/test-gate-visibility.mjs',
  'scripts/test-hfapi-residue-cleanup.mjs',
  'scripts/test-hops-persist-day.mjs',
  'scripts/test-hops-rollover.mjs',
  'scripts/test-identity-anchor.mjs',
  'scripts/test-identity-drift-probe.mjs',
  'scripts/test-identity-facts-conflict.mjs',
  'scripts/test-identity-facts-staleness.mjs',
  'scripts/test-identity-facts.mjs',
  'scripts/test-inject-audit.mjs',
  'scripts/test-interest-anchor-grow.mjs',
  'scripts/test-journal.mjs',
  'scripts/test-mcp-core.mjs',
  'scripts/test-mcp-douyin-tools.mjs',
  'scripts/test-mcp-emotion-tool.mjs',
  'scripts/test-mcp-learn-life-tools.mjs',
  'scripts/test-mcp-media-tools.mjs',
  'scripts/test-mcp-memory-tools.mjs',
  'scripts/test-memory-validity.mjs',
  'scripts/test-model-prices-edges.mjs',
  'scripts/test-outgoing-text.mjs',
  'scripts/test-path-normalization.mjs',
  'scripts/test-presence-tier.mjs',
  'scripts/test-preset-prompt.mjs',
  'scripts/test-qq-mode-plugin.mjs',
  'scripts/test-qq-preset-contract.mjs',
  'scripts/test-relation-stance.mjs',
  'scripts/test-rhythm-budget.mjs',
  'scripts/test-runtime-event-sourcing.mjs',
  'scripts/test-runtime-projection.mjs',
  'scripts/test-sandbox-playground.mjs',
  'scripts/test-scheduler-log-file.mjs',
  'scripts/test-scheduler-presence-pass.mjs',
  'scripts/test-sleep-reflect.mjs',
  'scripts/test-snowluma-upstream-health.mjs',
  'scripts/test-src-change-gate.mjs',
  'scripts/test-text-tool-call-salvage.mjs',
  'scripts/test-tool-name-routing.mjs',
  'scripts/test-theme-behavior.mjs',
  'scripts/test-tier-capability.mjs',
  'scripts/test-tier-family.mjs',
  'scripts/test-txn-index-sweep.mjs', // 事务临时索引孤儿清扫：只删陈旧 txn 索引/锁，保留新索引与其它产物
  'scripts/test-wake-diary.mjs',
  'scripts/test-wake-home-digest.mjs',
  'scripts/test-wake-life-inject.mjs',
  'scripts/test-wake-my-day.mjs',
  'scripts/test-wake-sections.mjs',
  'scripts/test-where.mjs',
  'scripts/test-whitelist-firewall.mjs',
  // 2026-12-23：补函数覆盖率地板的直测（签到编排 schedule/早退、创作账本 patch）。
  // 加它是因为这两处「代码加了、测试没跟上」把 funcs 百分比顶破了地板。
  'scripts/test-cov-floor-topup.mjs',
  // 2026-12-23：bridge-outreach-gate 的直测一直没进棘轮清单，它的覆盖率全靠别的测试
  // 顺带 import 出来的边角料——别人改一句文案（9ab3f3ea +6/-1）就把行覆盖率拽下来，
  // 本地单跑这个测试明明 100%。测试存在却没被算，是清单漏登记，不是测试不够。
  'scripts/test-outreach-gate.mjs',
  // 2026-12-27：发送幂等账本的写入时机。两处发送链路曾在 await 之前就落账，
  // 失败也占位 → 之后任何重试都被当成『近期已发过同句』永久拦下（发消息不回）。
  'scripts/test-send-ledger-order.mjs',
  // 2026-12-27：入站必须自带来源（kind 取值 private / group），以及「这条是不是机器播报」的标记 fromNotice。
  // 原来唯一入站口没标这两样，电脑侧通知混进来后和用户发言完全一样。
  'scripts/test-inbound-kind-source.mjs',
  // 2026-12-27：断连观测的 5 个场景（抖动 / 进程内长断 / 电脑休眠跨进程 / 跨进程短断 / 不重放）。
  // 原来只测同一进程内存里的 downAt → noteDshUp，而最长的断档（电脑睡 9.5 小时、桥接重启）恰恰不在这条路上。
  'scripts/test-outage-cross-restart.mjs',
];

// 外部注入的清单在这里生效（解析与理由见文件头 TESTS_OVERRIDE 那段）。
// 上面这份是本仓的测试集，只在没人注入时用；什么都不给时行为与本仓完全一致。
if (TESTS_OVERRIDE.length) TEST_FILES = TESTS_OVERRIDE;

/**
 * 白盒单独一批跑，不和常规批混在一起。
 *
 * 为什么必须分开：白盒会把整个 src 复制到 temp 再 vm 装配，它一个脚本就"看见"851 个模块。
 * 同一文件在两批里都出现时，node 只吐一行（它自己合并），而合并结果可能取到白盒那份
 * "只 import 没真跑"的低数字 —— 实测 emotion-core.js 从分支 100% 被压到 3.45%，
 * 看着像"测试被删了"，其实常规批里的专测一直在跑。分开跑、各自解析、按文件取最大值，
 * 才是"宽而浅"和"窄而深"两份证据的并集。
 *
 * 代价：整条门禁从 ~2 分钟变成 ~13 分钟（白盒带插桩实测 715s）。值得，因为它把
 * 覆盖广度从 112/922 抬到 857/931。
 */
const WHITEBOX_FILES = ['scripts/test-audit-bridge.mjs'];

/**
 * 隔离批：单独一个进程跑，不跟任何文件同批。
 *
 * 2026-12-19 起因：test-butler-watchlist 在批里反复报
 * "Unable to deserialize cloned data due to invalid or unsupported version"，
 * 同一个文件单跑必绿；按 40 个一批切了之后仍在「10 个一批」时挂 —— 说明不是批次大小，
 * 是它和别的文件共用 runner 时出事（那个文件里 spawnSync 起过子 node 进程）。
 * 隔离跑**不是跳过**：它照样执行、照样入选覆盖率并集，红了照样算红。
 */
const ISOLATED_FILES = ['scripts/test-butler-watchlist.mjs', 'scripts/test-skeleton-gate.mjs', 'scripts/test-photo-grant.mjs'];

const argv = process.argv.slice(2);
// 对外包的 bin 就是这个入口：--help 只打用法并 exit 0（2026-12-25 补）。
// 之前没有分支，外部用户敲 --help 会直接跑默认逻辑、拿内置清单去他仓库里找测试，
// 报一屏「一条都找不到」——把「想看用法」变成「像是装坏了」。
if (argv.includes('--help') || argv.includes('-h')) {
  console.log([
    'coverage-ratchet —— 覆盖率棘轮（每个测试脚本单跑并记账，只允许往上走）',
    '',
    '用法',
    '  coverage-ratchet --tests=<a.mjs,b.mjs>   指定要跑的测试（外部仓库必给）',
    '  coverage-ratchet --root=<仓库根>         指定仓库根（默认脚本所在仓库）',
    '  coverage-ratchet --json                  末行输出 JSON 判定',
    '  coverage-ratchet --update                重设基线（首次接入跑一次）',
    '  coverage-ratchet --help | -h             打这段，什么都不做',
    '',
    '不给 --tests 时用包内置清单——那是本包作者仓库的测试集，在你的仓库里基本不存在。',
    '首次接入先跑一次：coverage-ratchet --tests=<你的测试...> --update',
    '',
    '退出码',
    '  0 = 达标（首次无基线时的说明性通过也算 0）；1 = 有文件退步；2 = 参数或环境不对'
  ].join('\n'));
  process.exit(0);
}
const UPDATE = argv.includes('--update');
// 2026-12-27：--tighten（日常只上收紧）与 --dry-run（只算不写，供验证）。
const TIGHTEN = argv.includes('--tighten');
const DRY_RUN = argv.includes('--dry-run');
const JSON_OUT = argv.includes('--json');

const die = (msg, code = 2) => {
  console.error(`[coverage-gate] ${msg}`);
  process.exit(code);
};

// 2026-12-27 审查建议（38a16f9a）：两个都写基线的开关互斥，必须在这里就拒。
// 放晚了会先跑完全量测试（本机十几分钟）才轮到判定，等于白发一次力还看不出错在哪。
if (UPDATE && TIGHTEN) die('--update 与 --tighten 不能同时用：前者全量重写（含放松），后者只上不下，语义互斥', 2);

// 测试批红时的原始输出落在这里，verify.yml 的失败步骤会 cat 出来（见「测试本身没通过」分支）。
const FAIL_LOG_DIR = path.join(ROOT, '.task-state');

// 白盒批与隔离批跑的是本仓特有的 harness：注入清单时整组关掉。
// 「缺文件检查」与「批运行」共用这一处判断，避免两处各写一遍条件、日后改一处漏一处（审查建议 544）。
const EXTRA_BATCHES = TESTS_OVERRIDE.length
  ? []
  : [{ name: '白盒', files: WHITEBOX_FILES }, { name: '隔离', files: ISOLATED_FILES }];
const missingAll = [...TEST_FILES, ...EXTRA_BATCHES.flatMap((b) => b.files)].filter((f) => !fs.existsSync(path.join(ROOT, f)));
if (missingAll.length) {
  // 2026-12-24：外部用户最常见的一幕是装完包、在自己项目里直接跑、没传 --tests。
  // 这时内置清单一条都对不上，原来会打印几千字符的文件名清单——屏幕刷满，却没说下一步该做什么。
  // 分两种：一条都不存在（多半是装到别人项目里了）→ 给指路；只缺几个（真是清单登记错）→ 列前几个。
  const totalListed = TEST_FILES.length + EXTRA_BATCHES.reduce((n, b) => n + b.files.length, 0);
  if (!TESTS_OVERRIDE.length && missingAll.length === totalListed) {
    die([
      `这里一条都找不到：内置清单是本包作者仓库的 ${totalListed} 个测试文件，在你这里不存在。`,
      '  改用你自己的测试：--tests=scripts/test-a.mjs,scripts/test-b.mjs（或环境变量 COVERAGE_TESTS）',
      '  或指定仓库根：--root=<你的仓库根>。外部首次先跑一次 --update 显式建基线。',
    ].join('\n'), 2);
  }
  const head = missingAll.slice(0, 5).join('、');
  const more = missingAll.length > 5 ? ` 等 ${missingAll.length} 个` : '';
  die(`测试文件不存在：${head}${more}`, 2);
}

/**
 * 解析 node 的覆盖率表：
 *   Node 22：`#  text-split.js | 100.00 | 82.18 | 100.00 | 12-15`
 *   Node 24：`ℹ  md-to-plain.js |  69.68 |    61.11 |   66.67 | 62-75 ...`（前缀从 # 换成 ℹ）
 * 先把 ℹ 归一成 #，再按同一正则解析；文件名取 basename（与基线键一致，Node 24 按目录分组）。
 */
const normTable = (raw) => raw.replace(/^ℹ/gm, '#');
const RE = /^#\s+(\S+\.m?js)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|/;

const parseTable = (raw) => {
  const out = {};
  for (const line of normTable(raw).split(/\r?\n/)) {
    const m = RE.exec(line);
    if (!m) continue;
    const name = m[1].split(/[\\/]/).pop();
    out[name] = { line: Number(m[2]), branch: Number(m[3]), funcs: Number(m[4]) };
  }
  return out;
};

// 12-17：两批分别跑，按文件取最大值（合并理由见 WHITEBOX_FILES 上方的注释）。
// 覆盖率只该量我们自己的代码：src/ 与 scripts/ 两处（scripts 下有 bridge-source、
// file-lock、emotion-console-fixture 这些被基线登记过的模块，只写 src/** 会把它们判成
// "之前被统计到、这次完全没加载"）。
const INCLUDE = ['--test-coverage-include=src/**', '--test-coverage-include=scripts/**'];
const keepMax = (a, b) => {
  const out = {
    line: Math.max(a.line, b.line),
    branch: Math.max(a.branch, b.branch),
    funcs: Math.max(a.funcs, b.funcs),
  };
  // 绝对量（lcov）：两批里取覆盖到这个文件更高的那批，与百分比同向。
  // 字段缺失就留 undefined，判定侧会自动退回百分比口径。
  for (const k of ['lf', 'lh', 'brf', 'brh', 'fnf', 'fnh']) {
    const av = Number.isFinite(a[k]) ? a[k] : -1;
    const bv = Number.isFinite(b[k]) ? b[k] : -1;
    if (av >= 0 || bv >= 0) out[k] = Math.max(av, bv);
  }
  return out;
};
const cur = {};
// 2026-12-19：快照注入，只给自测用。
// scripts/test-coverage-breadth.mjs 要证明的是「基线 > 实测 → 报缩水」这条关系，原来得真跑三遍
// 全量测试（本机 ~13 分钟/遍，三遍 40 分钟；CI 的 job timeout 才 20 分钟，一旦测试不早退就必超时）。
// 这里允许外部给一份「已经量好的 cur 表」，跳过跑测试直接走判定。
// 硬约束：与 --update 同时出现直接拒——不许拿快照更新基线（那就成了自己给自己盖章）。
const SNAPSHOT = process.env.COVERAGE_SNAPSHOT || '';
if (SNAPSHOT) {
  if (UPDATE) die('COVERAGE_SNAPSHOT 与 --update 不能同时用：快照只用于判定，不能拿来更新基线', 2);
  // 2026-12-27 补：--tighten 也是「写基线」，逻辑上同样不许拿快照盖章。
  // 唯一例外是 --dry-run（只算不写），留给自测验证收紧逻辑用。
  if (TIGHTEN && !DRY_RUN) die('COVERAGE_SNAPSHOT 与 --tighten 同时用必须加 --dry-run：快照不能拿来给基线盖章', 2);
  let snap;
  try { snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')); } catch (e) { die(`快照读不动：${e.message}`); }
  Object.assign(cur, snap.floors || {});
  if (!Object.keys(cur).length) die('快照里没有 floors（应形如 { floors: { "x.js": {line,branch,funcs} } }）');
}
const RUN_BATCHES = !SNAPSHOT;
// 2026-12-22：每批的超时预算。白盒是端到端 harness，本机实测 918 秒，不能和常规批同一条线。
const BATCH_TIMEOUT_MS = { 常规: 12 * 60 * 1000, 隔离: 12 * 60 * 1000, 白盒: 22 * 60 * 1000 };
const batchNotes = [];
// 每个文件的覆盖率数字是哪一批胜出的（keepMax 之后按批记录），跌的时候一起印出来。
const batchWins = {};
// 注入清单时只跑常规批：白盒/隔离是本仓的 harness，外部仓库没有（2026-12-24）。
const BATCHES = RUN_BATCHES ? [{ name: '常规', files: TEST_FILES }, ...EXTRA_BATCHES] : [];
for (const run of BATCHES) {
  const t0 = Date.now();
  // 2026-12-19：这套批（169 个文件）里 node:test 偶发 IPC 半包
  // （Unable to deserialize cloned data due to invalid or unsupported version），
  // 同一批立刻重跑往往就绿了 —— 挂在 runner 层，不是用例红。所以整批最多跑两次：
  // 两次都红才算红，只有第二次绿就说明是偶发（并打一行警告留痕）。
  // 试过按 40 个切块，没用：换一批组合又冒出别的偶发（saveSlang 只在 40 个那组挂、
  // 169 个一起跑反而全绿），所以别用切块当解法。真红由单文件复验负责定位。
  let raw = '';
  let r = { status: 1 };
  // 2026-12-20：每批额外挂一个 lcov reporter 写临时文件，用来拿绝对行数（LH/LF）。
  // spec 仍写 stdout，保证 parseTable 那条路径一点不变；lcov 只做旁证。
  let lcovText = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const lcovFile = path.join(os.tmpdir(), `cov-${run.name}-${process.pid}-${attempt}.info`);
    try { fs.rmSync(lcovFile, { force: true }); } catch { /* 删不掉不影响 */ }
    const one = spawnSync(process.execPath, ['--test', '--experimental-test-coverage',
      '--test-reporter=spec', '--test-reporter-destination=stdout',
      '--test-reporter=lcov', `--test-reporter-destination=${lcovFile}`,
      ...INCLUDE, ...run.files], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      // 2026-12-22：整批自己也要带超时。原来只有 verify.mjs 外层有 15 分钟 timeout，
      // 外层到点 kill 掉的是本进程，spawnSync 起的这批 node 子进程不会被一起收走，
      // 表现就是「三个 coverage-gate 进程挂了 40 分钟、CPU 各只用了零点几秒」。
      // 内层默认要短于外层（外层已同步放到 25 分钟），保证是内层先到点、能留下明确的超时结论。
      //
      // 2026-12-22 二次修正：原来一律 12 分钟，白盒批必然超时打红。
      // 白盒批是端到端 harness（把整个 src 复制到 temp 再 vm 装配、起真 bridge 跑真会话），
      // 本机实测约 918 秒（15.3 分钟）——12 分钟一到就 SIGTERM，判红理由是「白盒批整批超时」，
      // 而常规批只要 62 秒。一律 12 分钟等于让白盒在本机永久红灯，所以按批给：
      // 常规/隔离 12 分钟，白盒 22 分钟（918s 的 1.4 倍余量）。
      timeout: Number(process.env.COVERAGE_GATE_TIMEOUT_MS) || BATCH_TIMEOUT_MS[run.name] || 12 * 60 * 1000,
    });
    raw = `${one.stdout || ''}${one.stderr || ''}`;
    r = { status: one.status };
    try { lcovText = fs.readFileSync(lcovFile, 'utf8'); } catch { lcovText = ''; }
    try { fs.rmSync(lcovFile, { force: true }); } catch { /* 临时文件，删不掉也无所谓 */ }
    if (one.signal === 'SIGTERM') {
      // 超时被 kill：整批重跑和单文件重跑都只会再耗一轮，直接定红并说清是超时
      const tmoMs = Number(process.env.COVERAGE_GATE_TIMEOUT_MS) || BATCH_TIMEOUT_MS[run.name] || 720000;
      const tmoLabel = tmoMs >= 60000 ? `${Math.round(tmoMs / 60000)} 分钟` : `${Math.round(tmoMs / 1000)} 秒`;
      console.error(`[coverage-gate] ${run.name}批整批超时（${tmoLabel}）被强制结束；先查是不是某个测试卡死`);
      r = { status: 124 };
      break;
    }
    if (one.status === 0) break;
    if (attempt === 1) console.error(`[coverage-gate] ${run.name}批第 1 次红了（${run.files.length} 个脚本），整批重跑一次确认是偶发还是真红`);
  }
  // 测试本身红了就不量覆盖率：覆盖率再高，红着也是假的。
  if (r.status !== 0) {
    // 2026-12-19：CI 上这一步的输出会被 verify 折成摘要一行（只剩 not ok 的文件名），
    // 看不到到底断在哪条断言 —— 只能靠"本地绿、CI 红"猜，猜了七八轮。
    // 把原始输出落盘，verify.yml 的失败步骤会把它 cat 出来，下一次红就能直接读。
    // 2026-12-19：批红时把每个红文件单跑一遍，把「真红」和「批内偶发」分开。
    // node:test 的批内失败常挂在文件级（uncaughtException / 通道半包），单跑全绿，
    // 光看批输出只能靠猜（test-butler-watchlist 就是这么被误判成 exitCode 问题的）。
    // 只产出诊断，判定仍然是红。
    const failedFiles = r.status === 124 ? [] : parseFailedFiles(raw);   // 超时没有“文件级失败”，别再去单跑一遍耗时间
    const rechecks = recheckFailed(failedFiles, (f) => {
      const rr = spawnSync(process.execPath, ['--test', '--experimental-test-coverage', ...INCLUDE, f], {
        cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 180000,
      });
      const tail = `${rr.stdout || ''}${rr.stderr || ''}`.split(/\r?\n/).filter((l) => /^#\s*fail\s+\d+/.test(l)).pop() || '';
      return { ok: rr.status === 0, note: rr.status === 0 ? '' : tail };
    });
    const recheckText = formatRecheck(rechecks);
    try {
      fs.mkdirSync(FAIL_LOG_DIR, { recursive: true });
      fs.appendFileSync(path.join(FAIL_LOG_DIR, `coverage-fail-${Date.now()}.log`),
        `==== ${run.name}批（${run.files.length} 个脚本）exit ${r.status} ====\n${raw}\n${recheckText}\n`, 'utf8');
    } catch { /* 落盘失败不影响判定 */ }
    const failed = raw.split(/\r?\n/).filter((l) => /^#\s*fail\s+[1-9]/.test(l)).join(' ');
    console.error(`[coverage-gate] ${run.name}批测试本身没通过（${failed || `exit ${r.status}`}），先修测试再谈覆盖率`);
    // 只报「哪批红了」等于让人自己重跑一遍找凶手：把失败用例名与首条错误一起打出来。
    const lines = raw.split(/\r?\n/);
    const badCases = lines.filter((l) => /^\s*not ok \d+/.test(l)).slice(0, 6);
    const reasons = lines.filter((l) => /^\s*(error|code):|AssertionError|\bError: /.test(l)).slice(0, 6);
    if (badCases.length) console.error(badCases.join('\n'));
    if (reasons.length) console.error(reasons.join('\n'));
    if (recheckText) console.error(recheckText);
    // 2026-12-23 修（根因）：verify.mjs 折摘要时只取输出的**第一行**，而凶手名单排在后面，
    // 于是 CI 每红一次只暴露一个文件名，修一轮推一轮、连修四五轮才见底（覆盖率棘轮打地鼠的成因）。
    // 这里把「哪个脚本红、单跑是仍红还是批内偶发」压成一行，verify 取的任何一行都能直接指凶。
    if (failedFiles.length) {
      const verdict = new Map(rechecks.map((x) => [x.file, x.ok]));
      const names = failedFiles.slice(0, 8).map((f) => `${f}${verdict.get(f) === true ? '(单跑绿=批内偶发)' : verdict.get(f) === false ? '(单跑仍红)' : ''}`);
      console.error(`[coverage-gate] 红文件：${names.join('、')}${failedFiles.length > 8 ? ` 等 ${failedFiles.length} 个` : ''}`);
    }
    process.exit(1);
  }
  const table = parseTable(raw);
  if (!Object.keys(table).length) die(`${run.name}批没解析到覆盖率表（node 版本不支持 --experimental-test-coverage？）`);
  // 绝对行数并进同一张表：有 lcov 就用绝对量判，没有就自动退回百分比（老 node 也不会崩）。
  const absTable = parseLcov(lcovText);
  if (!Object.keys(absTable).length) console.error(`[coverage-gate] ${run.name}批没拿到 lcov（绝对行数），这批退回百分比判定`);
  for (const [k, v] of Object.entries(table)) {
    if (absTable[k]) Object.assign(v, absTable[k]);
    const before = cur[k];
    cur[k] = before ? keepMax(before, v) : v;
    // 只在「这一批把数抬上去了」时才记批名：跌的时候看的就是谁给出的高值。
    if (!before || v.line > before.line || v.funcs > before.funcs) batchWins[k] = run.name;
  }
  // 2026-12-20：批次留痕。此前一批里少跑了几个测试、或某批的覆盖没算进来，
  // 表现只是「某个文件跌了 0.2%」——然后所有人去猜代码退步（猜了好几轮）。
  // 把每批的 pass/fail/skipped 计数和产出文件数打出来，跌幅就能对上「哪批这次少给了」。
  // 只在 COVERAGE_VERBOSE 之外也打一行，成本一行日志，省掉一整轮误判。
  // 2026-12-20 修正：这一行此前恒为 `pass 0 / fail 0 / skipped 0`——
  // 因为采集用的是 `--test-reporter=spec`，spec 的汇总行是 `ℹ pass 5`，
  // 而这里只认 TAP 的 `# pass 5`，正则一次都没命中过。
  // 后果正是注释里想避免的那种：CI 上真红了一次（bridge-experience-inject 覆盖率跌），
  // 看到"pass 0 / fail 0"只能反过来怀疑「是不是哪批少给了覆盖」，白猜一轮。
  // 现在两种口径都认，且**逐文件累加**（每个测试文件自己一行汇总，取第一个永远是 1）。
  const cnt = (label) => {
    const re = new RegExp(`^[^\\S\\n]*(?:#|ℹ)\\s*${label}\\s+(\\d+)`, 'gm');
    let sum = 0;
    for (const m of raw.matchAll(re)) sum += Number(m[1]);
    return sum;
  };
  const batchLine = `[coverage-gate] ${run.name}批：${run.files.length} 个脚本 → pass ${cnt('pass')} / fail ${cnt('fail')} / skipped ${cnt('skipped')}，产出 ${Object.keys(table).length} 个文件，${Math.round((Date.now() - t0) / 1000)}s`;
  console.log(batchLine);
  batchNotes.push(batchLine);
  if (process.env.COVERAGE_VERBOSE) {
    console.log(`[coverage-gate] ${run.name}批（明细）：${run.files.length} 个脚本，${Object.keys(table).length} 个文件，${Math.round((Date.now() - t0) / 1000)}s`);
  }
}

// 测试文件自己的行覆盖不是判据：它由"测试跑没跑到最后一行"决定，平台分支一多就天然抖动。
// 2026-12-12 CI 就是这么红的：`test-role-card.mjs` 在 Windows 上 100%、Linux 上 92.79%，
// 于是"我本机 --update 抬上去的地板"在 CI 上每次必跌。棘轮要守的是**被测代码**，不是量它的那根尺。
const SELF = /^test-.*\.m?js$/;
for (const key of Object.keys(cur)) if (SELF.test(key)) delete cur[key];

const loadBaseline = () => {
  if (!fs.existsSync(BASELINE)) return null;
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch (e) { die(`基线读不动：${e.message}`); }
};

// 分支只看平均：单文件分支比受等价重构影响太大，逐文件判会逼人写怪代码换数字。
const BRANCH_TOLERANCE = 0.5;
// 「基线之后这个文件被改过吗」——只给跌项用。基线是一张旧快照，代码在它之后动过，
// 地板就可能是「旧代码的分数」，永远够不着（2026-12-20 stage-10 就是这么跌的）。
// 拿不到 git / 拿不到基线时间就返回空串，不影响判定。
const changedSinceBaseline = (file, since) => {
  if (!since) return '';
  // 覆盖率表里的键是 basename（`bridge-stage-10.js`），git 要的是仓库相对路径。
  // 2026-12-20 第一版只拿 basename 去问 git，结果永远查不到（那次白挂了一轮标签）。
  const cands = file.includes('/') ? [file] : [file, `src/${file}`];
  for (const cand of cands) {
    try {
      const r = spawnSync(GIT_BIN, ['log', `--since=${since}`, '--format=%h %ad %s', '--date=short', '--numstat', '--', cand], {
        cwd: ROOT, encoding: 'utf8', timeout: 20000, windowsHide: true,
      });
      if (r.status !== 0 || !r.stdout) continue;
      const lines = String(r.stdout).split(/\r?\n/).filter(Boolean);
      if (!lines.length) continue;
      const stats = lines.filter((l) => /^\d+\t\d+\t/.test(l));
      const [add, del] = (stats[0] || '').split('\t');
      const delta = add ? `（+${add}/-${del}）` : '';
      const more = stats.length > 1 ? ` 等 ${stats.length} 笔` : '';
      return `　[基线之后改过：${lines[0]}${delta}${more}]`;
    } catch { /* 试下一个候选 */ }
  }
  return '';
};
// 端到端白盒批（起真 bridge 的 harness）数字自己会抖 ±1pp：这些文件给 2pp 抖动容差，
// 超过照旧红。只按「本数来自白盒批」判定，常规/隔离批的文件一点都不放宽。
const E2E_JITTER_TOLERANCE = 2.0;
const avgOf = (obj, key) => {
  const vals = Object.values(obj);
  return vals.length ? vals.reduce((a, v) => a + v[key], 0) / vals.length : 0;
};

const saveBaseline = () => {
  const doc = {
    at: new Date().toISOString(),
    // 记基线是在哪台平台/哪个 node 量出来的：Windows 本机 --update 的基线拿到 Linux runner 上会天然偏低，
    // 每次红都像"代码退步"，实际是尺子换了（12-12 test-role-card 92.79% vs 100% 就是这么来的）。
    // node 版本也要记：--experimental-test-coverage 的口径会随版本变（22.23 与 22.24 的分支统计就不一样），
    // 版本不一致时下面的检查只提醒、不判红。
    atPlatform: `${process.platform}-${process.arch}`,
    atNode: process.version,
    note: '覆盖率棘轮基线：line%/funcs% 逐文件只许涨不许跌；branchAvg 容差 0.5 个百分点；breadth.tested（受测文件数）只许涨。由 scripts/coverage-gate.mjs --update 生成。',
    testFiles: TEST_FILES,
    whiteboxFiles: WHITEBOX_FILES,
    branchAvg: Number(avgOf(cur, 'branch').toFixed(2)),
    // 广度：13 个文件 96% 行覆盖，和"275 个文件 96%"是两件事。
    // 只记行覆盖容易被读成后者，所以把"受测文件数"也钉进基线，且只许涨。
    breadth: { tested: Object.keys(cur).length },
    floors: Object.fromEntries(Object.entries(cur).sort().map(([f, v]) => [f, v])),
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return doc;
};

const prev = loadBaseline();
// 2026-12-20：--update-abs 只补绝对行数字段（lf/lh/fnf/fnh/brf/brh），一个百分比都不动。
// 为什么单独开一个开关：12-18 及更早的基线只有百分比，绝对口径第一次用要垫一层数；
// 但拿 --update 补会把当前百分比一并「认可」——那等于把退步固化，正是明令禁止的凑绿。
if (argv.includes('--update-abs')) {
  if (!prev) die('没有基线可补：先普通 check 一次或 --update 生成基线', 2);
  let added = 0; let missing = 0;
  for (const [f, v] of Object.entries(cur)) {
    const fl = prev.floors?.[f];
    if (!fl) continue;
    if (Number.isFinite(v.lh) && Number.isFinite(v.lf)) {
      fl.lf = v.lf; fl.lh = v.lh; fl.fnf = v.fnf; fl.fnh = v.fnh; fl.brf = v.brf; fl.brh = v.brh;
      added += 1;
    } else missing += 1;
  }
  prev.absAt = new Date().toISOString();
  prev.absNote = '绝对行数（lcov 的 LF/LH/FNF/FNH/BRF/BRH）补录时间。补录不动任何百分比判据。';
  fs.writeFileSync(BASELINE, `${JSON.stringify(prev, null, 2)}\n`, 'utf8');
  console.log(`【coverage-gate】已给 ${added} 个文件补录绝对行数${missing ? `，${missing} 个文件这批没拿到 lcov` : ''}；百分比判据一个都没动`);
  process.exit(0);
}
// 2026-12-27 补：--tighten —— 只把「实测高于地板」的部分抬上去，跌的一律不动。
// 为什么不再拿 --update 做日常收紧：saveBaseline() 是拿 cur 全量重写，等于把当前所有跌幅一并认可。
// 12-27 全库实测里就有 8 处容差内跌幅（bridge-mode-preset 75→73.33、bridge-proactive-check
// 97.83→96.77、bridge-repeat-wake 22.75→21.56、bridge-stage-02 88.34→87.13 等），
// 跑 --update 会把它们一起固化成新地板，正是上面那条注释明令禁止的「凑绿」。
// 分工从此明确：--tighten 日常收紧（只上不下）；--update 只留给首次建基线 / 显式接受新文件。
if (TIGHTEN) {
  if (!prev) die('没有基线可收紧：先用 --update 建一次基线', 2);
  const fl0 = prev.floors || {};
  const PCT = ['line', 'funcs', 'branch'];
  const ABS = ['lf', 'lh', 'fnf', 'fnh', 'brf', 'brh'];
  const raised = [];
  let untouchedNew = 0;
  for (const [f, v] of Object.entries(cur)) {
    const fl = fl0[f];
    if (!fl) { untouchedNew += 1; continue; }
    for (const k of PCT) {
      if (Number.isFinite(v[k]) && Number.isFinite(fl[k]) && v[k] > fl[k]) {
        raised.push(`${f} ${k} ${fl[k]}→${v[k]}`);
        fl[k] = v[k];
      }
    }
    // 绝对行数（lcov 的 LF/LH/FNF/FNH/BRF/BRH）同样只补涨不补跌
    for (const k of ABS) {
      if (Number.isFinite(v[k]) && Number.isFinite(fl[k]) && v[k] > fl[k]) fl[k] = v[k];
    }
  }
  const branchAvgNow = avgOf(Object.fromEntries(Object.entries(cur).filter(([f]) => fl0[f])), 'branch');
  let branchUp = false;
  if (Number.isFinite(branchAvgNow)) {
    // 审查 dbd2c191（中）：先按基线精度（2 位）舍入再比，否则 50.01→50.0139 这种
    // 小于 0.005 的涨幅会置 branchUp=true 却写回同一个值，等于空跑也写盘。
    const rounded = Number(branchAvgNow.toFixed(2));
    if (rounded > Number(prev.branchAvg || 0)) { prev.branchAvg = rounded; branchUp = true; }
  }
  const testedNow = Object.keys(cur).length;
  if (!prev.breadth) prev.breadth = {};
  let breadthUp = false;
  if (testedNow > Number(prev.breadth.tested || 0)) { prev.breadth.tested = testedNow; breadthUp = true; }
  // 审查 38a16f9 建议（perf·收低）：一处都没抬、branchAvg/breadth 也没动时就不写盘，
  // 否则每次空跑都把 at/note 刷一遍，基线文件的 diff 噪音全来自这里。
  const changed = raised.length > 0 || branchUp || breadthUp;
  if (changed) {
    prev.at = new Date().toISOString();
    prev.note = '覆盖率棘轮基线：line%/funcs% 逐文件只许涨不许跌；branchAvg 容差 0.5 个百分点；breadth.tested（受测文件数）只许涨。2026-12-27 起日常收紧走 --tighten（只上不下），--update 只用于首次建基线/显式接受新文件。';
  }
  if (changed && !DRY_RUN) fs.writeFileSync(BASELINE, `${JSON.stringify(prev, null, 2)}\n`, 'utf8');
  if (JSON_OUT) { console.log(JSON.stringify({ mode: DRY_RUN ? 'tighten-dry' : 'tighten', pass: true, raised: raised.length, newFiles: untouchedNew })); process.exit(0); }
  console.log(`【coverage-gate】只上收紧${DRY_RUN ? '（dry-run，未写盘）' : ''}：抬了 ${raised.length} 处地板，${untouchedNew} 个新文件没动（要收进地板请显式 --update）`);
  for (const r of raised.slice(0, 20)) console.log(`  ↑ ${r}`);
  if (raised.length > 20) console.log(`  …… 另有 ${raised.length - 20} 处`);
  process.exit(0);
}
// 2026-12-24 审查缺陷修复（高）：注入清单/根时**不许**把"读不到基线"静默当首次运行放行。
// 否则谁在本仓带 --tests 跑一次，基线换个位置读不到，就 exit 0 —— 覆盖率棘轮被一句话绕过。
// 外部首次使用改成显式两步：先 --update 建一次基线，之后照常判定。
if (!prev && EXTERNAL_ROOT && !UPDATE) {
  const where = path.relative(process.cwd(), BASELINE).replace(/\\/g, '/') || BASELINE;
  die(`注入模式不自建基线：${where} 不存在。先跑 --update 显式建一次，之后正常判定。`, 2);
}
if (UPDATE || !prev) {
  const doc = saveBaseline();
  const baseShown = path.relative(process.cwd(), BASELINE).replace(/\\/g, '/') || 'coverage-baseline.json';
  const msg = UPDATE ? '基线已更新' : `首次运行，已生成基线 ${baseShown}`;
  if (JSON_OUT) { console.log(JSON.stringify({ mode: UPDATE ? 'update' : 'bootstrap', pass: true, floors: doc.floors })); process.exit(0); }
  console.log(`【coverage-gate】${msg}：${Object.keys(doc.floors).length} 个文件`);
  for (const [f, v] of Object.entries(doc.floors)) console.log(`  ${f.padEnd(22)} 行 ${String(v.line).padStart(6)}%`);
  process.exit(0);
}

const fails = [];
const wins = [];
const floors = prev.floors || {};
// 分支平均只和「基线里已有的文件」同比：新进入统计的文件没有历史基线，
// 把它算进平均等于拿一个没立过基线的低分支文件惩罚所有人（与上面 --update 立基线的口径矛盾）。
const curBranchAvg = avgOf(Object.fromEntries(Object.entries(cur).filter(([f]) => floors[f])), 'branch');
for (const [f, v] of Object.entries(cur)) {
  const floor = floors[f];
  if (!floor) { wins.push(`${f} 新进入统计：行 ${v.line}%（确认后 --update 立基线）`); continue; }
  // 2026-12-20：跌了要能指到「这个数字是哪一批给出来的」。加了批次留痕还不够——
  // 知道三批各跑了多少，仍然不知道某个文件的数是白盒批给的还是常规批给的，
  // 于是「跌 0.2%」还是得靠猜。把胜出的批名一起印出来，下一次直接知道去哪查。
  const src = batchWins[f] ? `　[本数来自${batchWins[f]}批]` : '';
  // 2026-12-20：跌项后面再挂一句「基线之后这个文件被谁改过」。
  // 今天 stage-10 的行覆盖从 78.07 掉到 76.91，追下去是 81b27c4 在基线之后加了 8 行
  // （`if (!existsSync) 跳过` 那条守卫）——这 8 行在测试里永远走不到，于是地板永远够不着。
  // 这类「基线随新代码失真」的坑每次都要人去 git log 翻，索性让闸自己翻。
  // 2026-12-21：这一行原来是「每个文件都算一次」—— 889 个文件 × 一次 git log ≈ 60 秒。
  // 覆盖率盯的是「谁跌了」，真跌的通常只有几个；给没跌的也算 git，等于让门禁陪跑一分钟。
  // 更糟的是自测：test-coverage-breadth.mjs 走快照模式本该毫秒级，被这一行拖到 60 秒超时，
  // CI 的核心测试因此红了（run 50837764697「应点名广度缩水」其实是它自己超时）。
  // 改成：跌了才翻 git，翻一次缓存下来给行/函数两条判据共用。
  let chgCache;
  const chg = () => (chgCache ??= changedSinceBaseline(f, prev.at));
  // 2026-12-20：白盒批是**端到端 harness**（起真 bridge、跑真会话），同一个提交连跑两次，
  // 它给出来的数字自己就会差 1pp 上下（本机实测 stage-10 76.91，CI 也是 76.91，但基线 78.07
  // 是更早某一次采样存的）。这种文件不是代码退步，是量法抖动；判死它等于逼人去写怪代码换数字。
  // 所以：只对「本数来自白盒批」的文件给 2pp 抖动容差，超过 2pp 照旧红——真退步跑不掉。
  // 2026-12-20 追加：容差只在**百分比**口径下用；有 lcov 绝对量时按命中行数判，0 容差。
  const shaky = batchWins[f] === '白盒';
  const TOL = shaky ? E2E_JITTER_TOLERANCE : 0;
  const lj = judgeLine({ floor, cur: v, shaky, tol: TOL });
  if (lj.verdict === 'fail') fails.push(`${f} ${lj.text}（不许靠删测试降下来）${src}${chg()}`);
  else if (lj.verdict === 'near') wins.push(`${f} ${lj.text}${src}`);
  else if (lj.verdict === 'win') wins.push(`${f} ${lj.text}`);
  const fj = judgeFuncs({ floor, cur: v, shaky, tol: TOL });
  if (fj.verdict === 'fail') fails.push(`${f} ${fj.text}${src}${chg()}`);
  else if (fj.verdict === 'win') wins.push(`${f} ${fj.text}`);
}
if (typeof prev.branchAvg === 'number') {
  const delta = curBranchAvg - prev.branchAvg;
  if (delta < -BRANCH_TOLERANCE) {
    fails.push(`分支覆盖率平均跌了 ${prev.branchAvg}%→${curBranchAvg.toFixed(2)}%（超出 ${BRANCH_TOLERANCE} 个百分点的容差）`);
  } else if (delta > 1) {
    wins.push(`分支覆盖率平均 ${prev.branchAvg}%→${curBranchAvg.toFixed(2)}%，可 --update 收紧`);
  }
}
for (const f of Object.keys(floors)) {
  if (!(f in cur)) fails.push(`${f} 之前被统计到，这次完全没加载——它的测试可能被删/被跳过了`);
}

// 广度棘轮：受测文件数只许涨。这一条是防"行覆盖率很好看，其实只量了几个文件"。
const testedNow = Object.keys(cur).length;
const prevTested = prev.breadth && typeof prev.breadth.tested === 'number' ? prev.breadth.tested : null;
if (prevTested != null && testedNow < prevTested) {
  fails.push(`受测文件数从 ${prevTested} 降到 ${testedNow}——测试少加载了文件，广度不许缩`);
}

// 没进统计的 src 文件：不算失败，但要说出来，否则"没测"会长期伪装成"没事"。
const srcDir = path.join(ROOT, 'src');
const untested = fs.existsSync(srcDir)
  ? fs.readdirSync(srcDir).filter((n) => /\.(m?js)$/.test(n) && !(n in cur)).sort()
  : [];

// 把这次实测落一份盘：成熟度里「可测试」那一维要按实测算，读基线会滞后一版
// （基线只在 --update 时动，新补的测试要等下一次 update 才反映到分数上）。
const CURRENT = path.join(HERE, 'coverage-current.json');
try {
  // 快照模式（自测）不落盘：否则假数据会覆盖真实测快照，把 maturity-testability 的读数带歪。
  if (SNAPSHOT) throw new Error('snapshot-mode-skip');
  fs.writeFileSync(CURRENT, `${JSON.stringify({
    at: new Date().toISOString(),
    note: 'coverage-gate 每次 check 落一份实测快照，供 scripts/maturity-testability.mjs 算分；基线另存于 coverage-baseline.json。',
    branchAvg: Number(curBranchAvg.toFixed(2)),
    breadth: { tested: testedNow, srcTotal: testedNow + untested.length },
    floors: cur,
  }, null, 2)}\n`, 'utf8');
} catch { /* 写不了盘不影响门禁判定 */ }

const pass = fails.length === 0;
// 2026-12-19：这三行原来在 --json 分支之后才声明，--json 提前用到就踩 TDZ
// （ReferenceError: Cannot access 'srcTotal' before initialization）。以前测试从没全绿过，
// 这条路径一直没被跑到；改成先算再用。
const avg = avgOf(cur, 'line');
const srcTotal = testedNow + untested.length;
const breadthPct = srcTotal ? (testedNow / srcTotal) * 100 : 0;
if (JSON_OUT) {
  console.log(JSON.stringify({ mode: 'check', pass, current: cur, floors, branchAvg: Number(curBranchAvg.toFixed(2)), breadth: { tested: testedNow, srcTotal, pct: Number(breadthPct.toFixed(1)) }, fails, wins, untestedCount: untested.length }));
  process.exit(pass ? 0 : 1);
}

const report = [];
// 尺子换了要先说，别让人以为代码退步：平台和 node 版本任一不同，同一份代码本来就差零点几个点
// （2026-12-20 实测：CI 是 node v22.24.0 + linux，本机是 v22.23.2 + win32，10 个文件差 0.1~1.3 个百分点，
//  而这些文件里一个 process.platform 分支都没有——差的不是代码，是量具）。
const rulerNotes = [];
if (prev.atPlatform && prev.atPlatform !== `${process.platform}-${process.arch}`) {
  rulerNotes.push(`基线量于 ${prev.atPlatform}，本轮跑在 ${process.platform}-${process.arch}：差零点几个点是量具差异，先看该文件有没有平台分支再判断`);
}
if (prev.atNode && prev.atNode !== process.version) {
  rulerNotes.push(`基线量于 node ${prev.atNode}，本轮跑在 ${process.version}：--experimental-test-coverage 口径可能不同，别把小差当退步`);
}
report.push(`【coverage-gate】${pass ? '✅ 没跌' : '❌ 跌了'}　覆盖广度 ${testedNow}/${srcTotal} 个 src 文件（${breadthPct.toFixed(1)}%），这 ${testedNow} 个平均行覆盖 ${avg.toFixed(1)}%，分支 ${curBranchAvg.toFixed(1)}%`);
rulerNotes.forEach((n) => report.push(`  ⚠ ${n}`));
for (const [f, v] of Object.entries(cur).sort((a, b) => a[1].line - b[1].line)) {
  const fl = floors[f] ? `（基线 ${floors[f].line}%）` : '（新）';
  report.push(`  ${f.padEnd(22)} 行 ${String(v.line).padStart(6)}%　分支 ${String(v.branch).padStart(5)}%　函数 ${String(v.funcs).padStart(5)}% ${fl}`);
}
if (untested.length) report.push(`  · src 里还有 ${untested.length} 个文件没被这批测试加载（未计入，不算失败）`);
if (fails.length) { report.push('  ── 必须处理 ──'); fails.forEach((s) => report.push(`  ✗ ${s}`)); }
if (wins.length) { report.push('  ── 变好了 ──'); wins.forEach((s) => report.push(`  ↑ ${s}`)); }
report.forEach((l) => console.log(l));

// 跌了就把整份报告落盘：CI 上 verify 只抄 900 字符的备注，明细会被截断
// （2026-12-20 就吃过这个亏——CI 只回「✗ bridge-stage-06c.js 行覆盖率跌了 6…」半句话，
//  剩下十几个文件、广度、未测试清单全看不到，只能再推一版碰运气）。.github 的
//  「Coverage fail details」步骤本来就会 cat 这个目录，所以写在这里就能直接看见。
if (!pass && !SNAPSHOT) {
  writeCoverageFailLog(FAIL_LOG_DIR, [
    `at: ${new Date().toISOString()}`,
    `platform: ${process.platform} ${process.arch}　node: ${process.version}　cwd: ${ROOT}`,
    `基线 at: ${prev.at || '(无)'}　基线平台: ${prev.atPlatform || '(未标)'}　基线 node: ${prev.atNode || '(未标)'}　基线文件数: ${Object.keys(floors).length}　基线 breadth: ${prevTested ?? '(无)'}　本次 breadth: ${testedNow}`,
    `TEST_FILES: ${TEST_FILES.length} 个　WHITEBOX_FILES: ${WHITEBOX_FILES.length} 个`,
    '',
    // 2026-12-20：verify 的备注只抄 900 字符，批次留痕挤在折叠行里就被截掉。
    // 落盘这份不经截断，跌幅到底对应哪批少给了，看这几行。
    ...(batchNotes.length ? ['── 各批这次跑了多少（对不上就说明某批少给了覆盖） ──', ...batchNotes, ''] : []),
    ...report,
    '',
    '── 基线里有、这次没通过的（逐条对照平台差异用） ──',
    ...Object.keys(floors).filter((f) => f in cur && cur[f].line < floors[f].line)
      .map((f) => `  ${f}: 行 ${floors[f].line}%→${cur[f].line}%　函数 ${floors[f].funcs}%→${cur[f].funcs}%`),
  ]);
}
process.exit(pass ? 0 : 1);
