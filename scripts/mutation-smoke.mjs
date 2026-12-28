#!/usr/bin/env node
/**
 * 变异冒烟（mutation smoke）：验证"这些测试到底能不能失败"。
 *
 * 为什么必须有：
 *   行覆盖率只证明"这行被执行过"，不证明"这行错了会被发现"。一个 `if (a) return x` 里
 *   把 x 改成 y，覆盖率一分不掉。所以覆盖率 96% 的模块也可能是"无论怎么改都全绿"。
 *   变异测试的做法是反过来：**故意把代码改错**，看测试是否变红。改错了还全绿＝测试没在测。
 *
 * 为什么只做"冒烟"而不是全套：
 *   完整变异测试（Stryker 那类）是"每个变异体跑一遍相关测试"，大项目要几十分钟。
 *   这里只对**已抽出、可独立 import 的小模块**做有限个变异体（每个模块 12 个），
 *   ～30 秒以内，目的是拿一个"测试有牙齿"的持续指标，而不是追求学术上的 mutation score。
 *
 * 做法（关键：不改仓库里的真文件）：
 *   把被测模块的**变异副本**和它依赖的文件、它的测试一起镜像到临时目录（保持相对结构），
 *   在那里跑测试。测试里的 ROOT 是相对自己位置算的，镜像后自然指向临时目录，
 *   于是结构断言看的是未变异的依赖文件、行为断言看的是变异副本——两边都对。
 *
 * 用法：
 *   node scripts/mutation-smoke.mjs             跑全部目标，超额/退步就红
 *   node scripts/mutation-smoke.mjs --update    重建基线（改了模块或测试后用）
 *   node scripts/mutation-smoke.mjs --json      给机器读
 *   node scripts/mutation-smoke.mjs --only=gateway   只跑名字含该词的模块
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { repoRootOr } from './lib/git-bin.mjs';

// 默认仓根：主仓内保持脚本相对位置（仓里各道闸与本脚本彼此的调用不受影响），
// 装成 npm 包后改问「当前目录属于哪个仓」。2026-12-27 与 privacy-scan 同一个坑：
// `node_modules/test-teeth` 下没有 `scripts/mutation-baseline.json`，装完第一跑就是空转。
const ROOT = repoRootOr(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const BASELINE = path.join(ROOT, 'scripts', 'mutation-baseline.json');
// 2026-12-23：允许用 MUTATION_ALLOW 指向别的白名单文件，只为了能给它写自证测试
// （否则测「候选不唯一」得去改仓库里那份真白名单，跑完还得记得还原）。不设时行为完全不变。
const ALLOW_FILE = process.env.MUTATION_ALLOW || path.join(ROOT, 'scripts', 'mutation-allow.json');
let ALLOW = [];
try {
  const raw = JSON.parse(fs.readFileSync(ALLOW_FILE, 'utf8'));
  ALLOW = Array.isArray(raw.entries) ? raw.entries : [];
} catch {
  /* 没有白名单文件就按"一个都不排除"跑；白名单是可选的，不能因为缺它跑不了 */
}
const argv = process.argv.slice(2);
// 对外包的 bin 就是这个入口：--help 只打用法并 exit 0（2026-12-25 补）。
// 之前没有分支，外部用户敲 --help 会直接跑起来，然后因为没装解析器报「没装 espree」——
// 新装即失败的观感，与「想看用法」差得太远。
if (argv.includes('--help') || argv.includes('-h')) {
  console.log([
    'test-teeth —— 变异冒烟（往代码里注入小变异，看测试杀不杀得掉）',
    '',
    '用法',
    '  test-teeth                 全量跑',
    '  test-teeth --only=<目标>   只跑一个目标',
    '  test-teeth --json          机器可读',
    '  test-teeth --update        重设基线',
    '  test-teeth --help | -h     打这段，什么都不做',
    '',
    '依赖',
    '  需要一个 JS 解析器：npm i -D eslint --ignore-scripts 会带上 espree。',
    '  没有解析器就不出数，会直接说清楚缺什么。',
    '',
    '退出码',
    '  0 = 注入的变异全被杀掉；1 = 有存活变异（说明测试没牙齿）；2 = 环境不全（缺解析器/缺目标）'
  ].join('\n'));
  process.exit(0);
}
const UPDATE = argv.includes('--update');
const JSON_OUT = argv.includes('--json');
const ONLY = (argv.find((a) => a.startsWith('--only=')) || '').slice('--only='.length);
const PER_MODULE = 12;
// 取样器：equal = 现行等距取样（默认，历史基线都按它建的）；stable = 按语句指纹取样。
// 切换取样器会重排几乎所有模块的变异集合（实测 38 个模块里绝大多数重叠 <50%），
// 等于一次口径换代，必须单独评审、重设基线，所以 --sampler=stable 不允许配 --update。
const SAMPLER = (argv.find((a) => a.startsWith('--sampler=')) || '').slice('--sampler='.length) || 'equal';
const RATE_TOLERANCE = 5; // 百分点：变异集合会随代码变，留一点噪声空间

// 目标：小、纯、可独立 import 的模块。加目标的前提是"它的测试不依赖真实运行环境"。
const TARGETS = [
  { name: 'gateway-keys', module: 'src/gateway/gateway-keys.js', tests: ['scripts/test-gateway-keys.mjs'], deps: [] },
  { name: 'gateway-routing', module: 'src/gateway/gateway-routing.js', tests: ['scripts/test-gateway-routing.mjs'], deps: [] },
  { name: 'gateway-usage', module: 'src/gateway/gateway-usage.js', tests: ['scripts/test-gateway-usage.mjs'], deps: [] },
  // 控制台路由：守卫顺序与「跨会话只读不推水位」都在这里，搬出来后第一次可单测。
  { name: 'social-read-routes', module: 'src/console-routes/console-routes-social-read.js', tests: ['scripts/test-console-routes-social-read.mjs'], deps: [] },
  // 沉睡/收尾判定族：预算写反是「她永远不说话」或「她赖着不走」，两种都不报错。
  { name: 'social-wake-rules', module: 'src/social/social-wake-rules.js', tests: ['scripts/test-social-wake-rules.mjs'], deps: ['src/presleep-gate.js'] },
  // 给模型看的三段文案：多一个字是钱，少一句是「回一句就下班」或「反复空转」，都静默。
  {
    name: 'social-wake-config',
    module: 'src/social/social-wake-config.js',
    tests: ['scripts/test-social-wake-config.mjs', 'scripts/test-fatigue-tiers.mjs'],
    deps: []
  },
  { name: 'social-resident-prompt', module: 'src/social/social-resident-prompt.js', tests: ['scripts/test-social-resident-prompt.mjs'], deps: ['src/presleep-gate.js', 'src/social/social-wake-rules.js'] },
  // 写端点：三道闸 + 五处状态副作用，任何一处写反都是「她不说话了」或「已读不回」。
  {
    name: 'social-memory-routes',
    module: 'src/console-routes/console-routes-social-memory.js',
    tests: ['scripts/test-console-routes-memory.mjs'],
    deps: []
  },
  {
    name: 'social-state-routes',
    module: 'src/console-routes/console-routes-social-state.js',
    tests: ['scripts/test-console-routes-state.mjs'],
    deps: []
  },
  {
    name: 'social-poke-routes',
    module: 'src/console-routes/console-routes-social-poke.js',
    tests: ['scripts/test-console-routes-poke.mjs'],
    deps: []
  },
  {
    name: 'accounts-claim-routes',
    module: 'src/console-routes/console-routes-accounts-claim.js',
    tests: ['scripts/test-console-routes-accounts-claim.mjs', 'scripts/test-accounts-claim-routes.mjs'],
    deps: []
  },
  {
    name: 'accounts-overview-route',
    module: 'src/console-routes/console-routes-accounts-overview.js',
    tests: ['scripts/test-console-routes-accounts-overview.mjs'],
    deps: []
  },
  {
    name: 'social-config-route',
    module: 'src/console-routes/console-routes-social-config.js',
    tests: ['scripts/test-console-routes-social-config.mjs'],
    deps: []
  },
  // 长轮询等待：闸门顺序、租约归属、缓存护栏、补发水位，任何一处写反都不报错——表现为「她不理人」或「她烧钱空转」。
  {
    name: 'social-wait-route',
    module: 'src/console-routes/console-routes-social-wait.js',
    tests: ['scripts/test-console-routes-social-wait.mjs'],
    deps: ['src/repeat-guard.js', 'src/v2-wait.js']
  },
  // 从 bridge.js 本体搬出来的第一个纯函数簇：脱敏漏 g 就是「日志里漏真 token」，
  // ownerQQ 收 0 就是「白名单被绕过」——两种都不报错。
  {
    name: 'text-guards',
    module: 'src/text/text-guards.js',
    tests: ['scripts/test-text-guards.mjs'],
    deps: []
  },
  {
    name: 'message-segments',
    module: 'src/message-segments.js',
    tests: ['scripts/test-message-segments.mjs'],
    deps: ['src/qq-face-lib.js', 'src/voice-asr.js', 'src/quote-meta.js', 'src/forward.js', 'src/md-to-plain.js']
  },
  {
    name: 'social-wake-routes',
    module: 'src/console-routes/console-routes-social-wake.js',
    tests: ['scripts/test-social-wake-routes.mjs'],
    deps: []
  },
  {
    name: 'social-sticker-routes',
    module: 'src/console-routes/console-routes-social-stickers.js',
    tests: ['scripts/test-social-sticker-routes.mjs'],
    deps: []
  },
  {
    name: 'social-media-routes',
    module: 'src/console-routes/console-routes-social-media.js',
    tests: ['scripts/test-social-media-routes.mjs'],
    deps: []
  },
  {
    name: 'social-meme-routes',
    module: 'src/console-routes/console-routes-social-memes.js',
    tests: ['scripts/test-social-meme-routes.mjs'],
    deps: []
  },
  {
    name: 'social-voice-face-routes',
    module: 'src/console-routes/console-routes-social-voice-face.js',
    tests: ['scripts/test-social-voice-face-routes.mjs'],
    deps: []
  },
  {
    name: 'social-meme-make-routes',
    module: 'src/console-routes/console-routes-social-meme-make.js',
    tests: ['scripts/test-social-meme-make-routes.mjs'],
    deps: []
  },
  {
    name: 'social-study-routes',
    module: 'src/console-routes/console-routes-social-study.js',
    tests: ['scripts/test-social-study-routes.mjs'],
    deps: []
  },
  {
    name: 'social-life-routes',
    module: 'src/console-routes/console-routes-social-life.js',
    tests: ['scripts/test-social-life-routes.mjs'],
    deps: []
  },
  {
    name: 'self-ledger-routes',
    module: 'src/console-routes/console-routes-self-ledger.js',
    tests: ['scripts/test-self-ledger-routes.mjs'],
    deps: []
  },
  {
    name: 'send-gate',
    module: 'src/social/social-send-gate.js',
    tests: ['scripts/test-social-send-gate.mjs'],
    deps: []
  },
  {
    name: 'media-send-routes',
    module: 'src/console-routes/console-routes-media-send.js',
    tests: ['scripts/test-media-send-routes.mjs'],
    deps: []
  },
  {
    name: 'knowledge-routes',
    module: 'src/console-routes/console-routes-knowledge.js',
    tests: ['scripts/test-knowledge-routes.mjs'],
    deps: [
      'src/guide-lib.js',
      'src/dsh/dsh-recall.js',
      'src/memory/memory-checkup-core.js',
      'src/dsh/dsh-our-memory.js',
      'src/daily-digest.js',
      'src/lib-memory-store.mjs'
    ]
  },
  {
    name: 'slang-routes',
    module: 'src/console-routes/console-routes-slang.js',
    tests: ['scripts/test-slang-routes.mjs'],
    deps: []
  },
  {
    name: 'social-selfwake-routes',
    module: 'src/console-routes/console-routes-social-selfwake.js',
    tests: ['scripts/test-social-selfwake-routes.mjs'],
    deps: []
  },
  {
    name: 'social-window-routes',
    module: 'src/console-routes/console-routes-social-window.js',
    tests: ['scripts/test-social-window-routes.mjs'],
    deps: []
  },
  {
    name: 'initial-prompt-routes',
    module: 'src/console-routes/console-routes-initial-prompt.js',
    tests: ['scripts/test-initial-prompt-routes.mjs'],
    deps: []
  },
  {
    name: 'stickers-admin-routes',
    module: 'src/console-routes/console-routes-stickers-admin.js',
    tests: ['scripts/test-stickers-admin-routes.mjs'],
    deps: []
  },
  {
    name: 'emotion-console-routes',
    module: 'src/console-routes/console-routes-emotion-console.js',
    // 两个测试文件都算：主流程 5 条在 routes，边界 14 条在 edges，桩共用 fixture。
    tests: ['scripts/test-emotion-console-routes.mjs', 'scripts/test-emotion-console-edges.mjs'],
    deps: []
  },
  {
    name: 'probe-detect-routes',
    module: 'src/console-routes/console-routes-probe-detect.js',
    // 只读回放口：判据全在「怎么回」上（400 / 500 / __error 包一层），不止一个断言就够杀。
    tests: ['scripts/test-probe-detect-routes.mjs'],
    deps: []
  },
  {
    name: 'model-chain-routes',
    module: 'src/console-routes/console-routes-model-chain.js',
    // 模型链族：错一处就是「页面说可用、真调用熔断」或「手动解除隔离只解了一半」，两种都不报错。
    tests: ['scripts/test-model-chain-routes.mjs'],
    deps: []
  },
  {
    name: 'library-routes',
    module: 'src/console-routes/console-routes-library.js',
    // 图书馆/监察组/冗余/日报：缓存 vs 重算搞反 = 点刷新永远看旧结论；agent 白名单少了 = AI 一调就 403。
    tests: ['scripts/test-library-routes.mjs'],
    deps: []
  },
  {
    name: 'role-preset-routes',
    module: 'src/console-routes/console-routes-role-preset.js',
    // 人格卡与预设：重命名/删除不跟随当前人格 = 小吉当场失忆；还原不查安全不变量 = 弱化版提示词被写回去。
    tests: ['scripts/test-role-preset-routes.mjs'],
    deps: []
  },
  {
    name: 'owner-todo-routes',
    module: 'src/console-routes/console-routes-owner-todo.js',
    // 收件箱：打开面板顺手自洁，扫完不重读 = 老大看到旧视图；锁忙回 400 = 老大以为参数填错。
    tests: ['scripts/test-owner-todo-routes.mjs'],
    deps: []
  },
  {
    name: 'sessions-routes',
    module: 'src/console-routes/console-routes-sessions.js',
    // 会话族：回绑不 saveState = 被 SIGTERM 冲掉；apply 判据写错 = 一条 GET 就把会话删了。
    tests: ['scripts/test-sessions-routes.mjs'],
    deps: []
  },
  {
    name: 'autonomous-routes',
    module: 'src/console-routes/console-routes-autonomous.js',
    // 自主观测族：三个投影端点异常时必须降级 ok:true，写成 500 就是「控制台白屏」；
    // artifact 的错误码映射决定 EDENY 是 403 还是 200（越界被当成「文件不在了」）；
    // decision 校验放宽 = 任意字符串都能授权；regression 缓存判反 = 永远读旧报告。
    tests: ['scripts/test-autonomous-routes.mjs'],
    deps: []
  },
  {
    name: 'slang-admin-routes',
    module: 'src/console-routes/console-routes-slang-admin.js',
    // 黑话库管理族：全在写盘，错了不报错但会「删错/写丢/白删一遍」——
    // status 校验放宽 = 错别字把整库删空；按 status 删时清窗口 = 刚提取的窗口被无故丢弃；
    // 0 条匹配回 ok:0 = 控制台报「删除成功」而库没动；确认时不查释义 = 没释义的黑话被注入上下文；
    // 配置端点数字不夹紧 = 传 0 把研究门槛变成「每条都研究」，一把烧穿学习会话。
    tests: ['scripts/test-slang-admin-routes.mjs'],
    deps: []
  },
  {
    name: 'slang-id-routes',
    module: 'src/console-routes/console-routes-slang-ids.js',
    // 黑话单条子资源族（PATCH/DELETE :id、confirm、reject）：错法全是静默的——
    // 404 判据放宽 = 改不存在的 id 也回 ok，控制台以为改成功而库里没动；
    // PATCH 重名不拦 = 两条同 content 的黑话，注入上下文时抖；
    // content 只填空格不拦 = 空条目留在库，inject 出空串；
    // status 白名单放宽 = 非法值写脏状态，之后 confirm/reject 判据全乱；
    // confirm 不查含义 = 没释义的黑话被确认并注入（等于教她瞎用）；
    // sources 不截断 = 单条挂几十条来源吃光注入预算；
    // route() 未命中回 undefined/true = 把后面的端点整段吞掉。
    tests: ['scripts/test-slang-id-routes.mjs'],
    deps: []
  },
  {
    name: 'send-operator',
    module: 'src/console-routes/console-routes-send-operator.js',
    // 操作者发送通道（voice/file 各 2 个别名）：错法全是静默的——
    // /api/send/voice|file 带 x-agent-token 不拦 = AI 借操作者通道绕过「只能发自己会话」；
    // currentMode 传值不传函数 = 启动时模式被拷死，切模式后白名单用旧值；
    // 音量校验放到发之后 = 写错 volume 要等消息进了群才炸；
    // dryRun 走额度 = 试算一次就把每分钟配额吃掉；
    // 失败仍 commit 额度 = 越失败越发不出去；
    // verify 默认反了 = 回执说 ok 但群里没落地；
    // 文件名不走 sanitize = 群文件列表出现控制字符/路径分隔符。
    tests: ['scripts/test-send-operator-routes.mjs'],
    deps: []
  },
  {
    name: 'send-unified',
    module: 'src/console-routes/console-routes-send-unified.js',
    // 统一发送（group/private/reply，qq_reply 与 MCP 旧发送工具都走这里）：错法全是静默的——
    // 模式闸放宽 = prompt injection 有越权出口；paused / token / 工具开关漏判 = 暂停期照发；
    // key 正则与 id<=0 放过 = 给不存在的会话发；私聊带 @、reply 无引用 id 照发 = 回执成功但没引用；
    // 字数上限不判 = 上游截断而模型以为发全了；出站清洁不接 = 后台自述随正文发出去；
    // 复读闸不回 notice = 模型换参数重试；限频判据写错 = 假 429 或彻底不限频；
    // st/now 写进 try = catch 回滚额度时 ReferenceError，失败响应变「st is not defined」。
    tests: ['scripts/test-send-unified-routes.mjs'],
    deps: []
  },
  {
    name: 'console-admin',
    module: 'src/console-routes/console-routes-console-admin.js',
    // 控制台管理面板族七条路由（health-alerts / token / notify-ai / context / refine-experiences ×2 / refine-rollback）：
    // 错法都是「看着成功、实际没生效」——告警混源把链尾告警并进 health targets、令牌写回不回显、
    // notify-ai 投错会话、上下文水位算成绝对值、refine 回滚取错快照。这些都是静默的，只能靠变异逼出来。
    tests: ['scripts/test-console-admin-routes.mjs'],
    deps: []
  },
  {
    name: 'diagnostics-routes',
    module: 'src/console-routes/console-routes-diagnostics.js',
    tests: ['scripts/test-diagnostics-routes.mjs'],
    deps: []
  },
  {
    name: 'evolution-route',
    module: 'src/console-routes/console-routes-evolution.js',
    tests: ['scripts/test-console-routes-evolution.mjs'],
    deps: []
  },
  {
    name: 'trae-tasks-route',
    module: 'src/console-routes/console-routes-trae-tasks.js',
    tests: ['scripts/test-console-routes-trae-tasks.mjs'],
    deps: []
  },
  {
    name: 'album-route',
    module: 'src/console-routes/console-routes-album.js',
    tests: ['scripts/test-console-routes-album.mjs'],
    deps: []
  },
  { name: 'mark-read-route', module: 'src/console-routes/console-routes-social-markread.js', tests: ['scripts/test-console-routes-markread.mjs'], deps: [] },
  { name: 'bridge-config-route', module: 'src/console-routes/console-routes-bridge-config.js', tests: ['scripts/test-console-routes-bridge-config.mjs'], deps: ['src/console-routes/console-route-table.js'] },
  { name: 'butler-route', module: 'src/console-routes/console-routes-butler.js', tests: ['scripts/test-console-routes-butler.mjs'], deps: ['src/console-routes/console-route-table.js'] },
  { name: 'diary-route', module: 'src/console-routes/console-routes-diary.js', tests: ['scripts/test-console-routes-diary.mjs'], deps: [] },
  { name: 'media-inspect-route', module: 'src/console-routes/console-routes-media-inspect.js', tests: ['scripts/test-console-routes-media-inspect.mjs'], deps: [] },
  { name: 'restart-route', module: 'src/console-routes/console-routes-restart.js', tests: ['scripts/test-console-routes-restart.mjs'], deps: [] },
  { name: 'runtime-state-route', module: 'src/console-routes/console-routes-runtime-state.js', tests: ['scripts/test-console-routes-runtime-state.mjs'], deps: ['src/console-routes/console-route-table.js'] },
  { name: 'session-lifecycle-route', module: 'src/console-routes/console-routes-session-lifecycle.js', tests: ['scripts/test-console-routes-session-lifecycle.mjs'], deps: ['src/console-routes/console-route-table.js'] },
  { name: 'social-legacy-route', module: 'src/console-routes/console-routes-social-legacy.js', tests: ['scripts/test-social-legacy-routes.mjs'], deps: [] },
  { name: 'test-send-route', module: 'src/console-routes/console-routes-test-send.js', tests: ['scripts/test-test-send-routes.mjs'], deps: [] },
  { name: 'trae-checkin-route', module: 'src/console-routes/console-routes-trae-checkin.js', tests: ['scripts/test-console-routes-trae-checkin.mjs'], deps: [] },
  { name: 'whitelist-route', module: 'src/console-routes/console-routes-whitelist.js', tests: ['scripts/test-whitelist-routes.mjs'], deps: [] },
  { name: 'social-wake-config-route', module: 'src/console-routes/console-routes-social-wake-config.js', tests: ['scripts/test-console-routes-social-wake-config.mjs'], deps: ['src/social/social-wake-rules.js'] },
  { name: 'send-burst-route', module: 'src/console-routes/console-routes-social-send-burst.js', tests: ['scripts/test-console-routes-social-send-burst.mjs'], deps: ['src/reply/reply-quality.js'] },
  { name: 'prompt-route', module: 'src/console-routes/console-routes-social-prompt.js', tests: ['scripts/test-console-routes-social-prompt.mjs'], deps: ['src/sticker-lib.js', 'src/slang/slang-learner.js', 'src/emotion/emotion-lib.js', 'src/tts-edge.js', 'src/social/social-wake-rules.js', 'src/taste/taste-lib.js'] },
  { name: 'send-message-route', module: 'src/console-routes/console-routes-social-send-message.js', tests: ['scripts/test-console-routes-social-send-message.mjs'], deps: ['src/reply/reply-quality.js', 'src/text/text-split.js', 'src/repeat-guard.js'] },
  { name: 'bridge-pure', module: 'src/bridge-pure.js', tests: ['scripts/test-bridge-pure-split.mjs', 'scripts/test-bridge-pure-boundary.mjs'], deps: ['src/bridge.js'] },
  // 下面三个的共同点：测试只 import 模块本身、不读仓库路径，所以可以直接镜像到临时目录跑。
  { name: 'md-to-plain', module: 'src/md-to-plain.js', tests: ['scripts/test-md-to-plain.mjs', 'scripts/test-md-to-plain-edges.mjs', 'scripts/test-md-to-plain-mutation.mjs'], deps: [] },
  { name: 'model-prices', module: 'src/model-prices.js', tests: ['scripts/test-model-prices.mjs', 'scripts/test-model-prices-branches.mjs', 'scripts/test-model-prices-edges.mjs'], deps: [] },
  { name: 'slang-learner', module: 'src/slang/slang-learner.js', tests: ['scripts/test-slang-learn.mjs', 'scripts/test-slang-branches.mjs'], deps: ['src/md-to-plain.js'] },
];

// 抽出型卫生检查：凡是从 bridge.js 搬出来的路由模块（src/console-routes-*.js），
// 都必须有变异目标。漏登记不会红任何东西，只会让这个模块悄悄退出变异网——
// 那正是「抽得越多、守得越少」的退化，而且退化本身是静默的。
const SKIP_FILE = path.join(ROOT, 'scripts/mutation-skip.json');
// --probe-sampler 是只读探针（不算变异、不碰基线），卫生检查对它放行：
// 探针本来就是「看看取样怎么选」的工具，不该被"有这个模块没目标"挡住。
const PROBE_MODE = argv.includes('--probe-sampler');
const skipped = (() => {
  if (!fs.existsSync(SKIP_FILE)) return [];
  try { return JSON.parse(fs.readFileSync(SKIP_FILE, 'utf8')).skip || []; } catch { return []; }
})();
{
  const dir = path.join(ROOT, 'src');
  const orphans = [];
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!/^console-routes-.*\.js$/.test(f)) continue;
      if (skipped.includes(`src/${f}`)) continue;
      if (!TARGETS.some((t) => t.module === `src/${f}`)) orphans.push(`src/${f}`);
    }
  }
  if (orphans.length && !ONLY && !PROBE_MODE) {
    console.error('[mutation] ✗ 下列路由模块没有变异目标，等于搬出来就没人守：');
    for (const o of orphans) console.error(`  ${o}`);
    console.error('  加进 TARGETS（module + 它的测试）；确实不适用就写进 scripts/mutation-skip.json 的 skip 并注明原因。');
    process.exit(2);
  }
  if (orphans.length && ONLY) console.error(`[mutation] ⚠ --only 模式跳过卫生检查：${orphans.join('、')} 没有变异目标`);
}
{
  // 同一条卫生线的另一端：抽出模块的测试必须进 CI 清单，否则变异在本地跑得再绿，
  // CI 上那条测试压根没执行，守的是空气。
  const batchFile = path.join(ROOT, 'scripts/test-batch.json');
  if (!ONLY && fs.existsSync(batchFile)) {
    const raw = JSON.parse(fs.readFileSync(batchFile, 'utf8'));
    const files = Array.isArray(raw) ? raw : raw.files || [];
    const missing = [];
    for (const t of TARGETS) {
      for (const tf of t.tests) {
        if (/^scripts\/test-console-routes-/.test(tf) && !files.includes(tf)) missing.push(`${tf}（${t.name}）`);
      }
    }
    if (missing.length) {
      console.error('[mutation] ✗ 下列变异测试没登记进 scripts/test-batch.json，CI 不会跑：');
      for (const m of missing) console.error(`  ${m}`);
      process.exit(2);
    }
  }
}

let espree;
for (const rel of ['espree/dist/espree.cjs', 'espree/dist/espree.js']) {
  const p = path.join(ROOT, 'node_modules', ...rel.split('/'));
  if (fs.existsSync(p)) { espree = (await import(pathToFileURL(p).href)).default || (await import(pathToFileURL(p).href)); break; }
}
if (!espree) {
  console.error('[mutation] 没装 espree（npm i -D eslint --ignore-scripts 会带上）；没有解析器就不出数。');
  process.exit(2);
}

// 变异算子：只做"语义必变"的那几种。数值 0/1 互换经常是等价变异（改完行为一样），
// 那种变异体杀不死不代表测试弱，所以一开始就不生成，免得分数被噪音拉低。
const OP_PAIRS = [
  ['===', '!=='], ['!==', '==='], ['==', '!='], ['!=', '=='],
  ['<', '<='], ['<=', '<'], ['>', '>='], ['>=', '>'],
  ['&&', '||'], ['||', '&&'],
];

const collect = (ast, code) => {
  const out = [];
  const visit = (n) => {
    if (!n || typeof n.type !== 'string') return;
    if ((n.type === 'BinaryExpression' || n.type === 'LogicalExpression')) {
      const pair = OP_PAIRS.find(([a]) => a === n.operator);
      if (pair) {
        const at = code.indexOf(n.operator, n.left.range[1]);
        // 运算符在左操作数结束与右操作数开始之间；找不到就跳过（比如注释里也有）
        if (at >= 0 && at < n.right.range[0]) out.push({ start: at, end: at + n.operator.length, from: n.operator, to: pair[1], kind: 'op' });
      }
    }
    if (n.type === 'BooleanLiteral') {
      out.push({ start: n.range[0], end: n.range[1], from: String(n.value), to: String(!n.value), kind: 'bool' });
    }
    for (const k of Object.keys(n)) {
      if (['loc', 'range', 'parent'].includes(k)) continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v.type === 'string') visit(v);
    }
  };
  visit(ast);
  return out.sort((a, b) => a.start - b.start);
};

// 均匀取样：同一个文件每次取样结果一致（不随机），指标才可比。
const pick = (all, n) => {
  if (all.length <= n) return all;
  const stride = all.length / n;
  return Array.from({ length: n }, (_, i) => all[Math.floor(i * stride)]);
};

// 稳定指纹：不含行号，由「该行原文 trim + 行内列偏移 + 原运算符 + 替换值 + 变异种类」算出。
// 这是 Stryker 的 stable mutant key 口径（它的 key 不含行号，所以文件别处改动不改变 key）。
// 用途有二：① --probe-sampler 对比两种取样；② --sampler=stable 按指纹取样。
// 为什么需要它：等距取样（上面那个 pick）的分母一变、步长就变，删掉 24 行会让选中的 12 个
// 位置整体右移，同一模块的"杀伤率"在两个提交间不可比——12-14 因此误判过一次"测试变弱"。
const stableKey = (m, src) => {
  const lineText = src.split('\n')[lineOf(src, m.start) - 1] || '';
  const col = m.start - src.lastIndexOf('\n', m.start) - 1;
  return crypto.createHash('sha1').update(`${lineText.trim()}|${col}|${m.from}|${m.to}|${m.kind}`).digest('hex').slice(0, 10);
};

const pickStable = (all, n, src) => {
  if (all.length <= n) return [...all].sort((a, b) => a.start - b.start);
  return [...all].sort((a, b) => (stableKey(a, src) < stableKey(b, src) ? -1 : 1))
    .slice(0, n).sort((a, b) => a.start - b.start);
};

const lineOf = (code, pos) => code.slice(0, pos).split('\n').length;

const mirror = (dir, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, text, 'utf8');
  }
  // 镜像目录里没有 node_modules，测试一旦 require 第三方包（acorn 之类）就 MODULE_NOT_FOUND，
  // 控制组直接红、整个目标被跳过——看着像"测试没守"，其实是环境没搭。
  // 用 junction（Windows）/ dir symlink 指回仓库，镜像里的依赖解析与原地一致。
  const nm = path.join(dir, 'node_modules');
  if (!fs.existsSync(nm)) {
    try {
      fs.symlinkSync(path.join(ROOT, 'node_modules'), nm, process.platform === 'win32' ? 'junction' : 'dir');
    } catch { /* 建不了就让控制组照常红，别把红吞掉 */ }
  }
};

const runTest = (dir, testRel) =>
  spawnSync(process.execPath, [path.join(dir, testRel)], { cwd: dir, encoding: 'utf8', timeout: 120000 });

const results = [];
let hardFail = false;
// fails 必须在这里就声明：循环里「控制组红」那条路会 push 原因（见下），
// 声明放在循环后面会踩 TDZ，直接 ReferenceError 崩掉整轮——比红着更有误导性。
const fails = [];

// ── --probe-sampler：只读对比「等距取样 vs 稳定指纹取样」──────────────────────
// 背景（2026-12-14 实测）：删掉两处各 23/24 行的重复代码、测试一条没改，send-burst-route 的
// 杀伤率从 83.3% 掉到 75%、send-message-route 从 100% 掉到 66.7%。根因不是测试变弱，是 pick()
// 用等距取样——分母一变，步长就变，选中的 12 个位置集体右移，等于换了一批变异体。
// Stryker 的官方做法是给每个变异体算一个**不含行号**的稳定 key（文件 + 该行原文 trim + 列偏移
// + mutator 名 + 替换值），按 key 排序取前 N：别处增删代码不会改变已选中的集合。
// 这里先只读比较两种取样的重叠度与差异明细，不改判定、不碰基线。
if (PROBE_MODE) {
  let totalAll = 0;
  let totalOverlap = 0;
  let movedModules = 0;
  for (const t of TARGETS) {
    if (ONLY && !t.name.includes(ONLY)) continue;
    const moduleAbs = path.join(ROOT, t.module);
    if (!fs.existsSync(moduleAbs)) continue;
    const src = fs.readFileSync(moduleAbs, 'utf8');
    const ast = espree.parse(src, { ecmaVersion: 2023, sourceType: 'module', loc: true, range: true });
    const all = collect(ast, src);
    const curSet = new Map(pick(all, PER_MODULE).map((m) => [stableKey(m, src), m]));
    const sorted = [...all].sort((a, b) => (stableKey(a, src) < stableKey(b, src) ? -1 : 1));
    const stSet = new Map(sorted.slice(0, PER_MODULE).map((m) => [stableKey(m, src), m]));
    const overlap = [...curSet.keys()].filter((k) => stSet.has(k)).length;
    totalAll += all.length;
    totalOverlap += overlap;
    if (overlap < curSet.size) movedModules += 1;
    const mark = overlap === curSet.size ? '  ' : '≠ ';
    console.log(`${mark}${t.name.padEnd(28)} 全部 ${String(all.length).padStart(3)} 个｜等距 ${curSet.size} 个里 ${overlap} 个与稳定取样相同`);
    if (overlap < curSet.size) {
      const only = [...curSet.entries()].filter(([k]) => !stSet.has(k)).map(([, m]) => `L${lineOf(src, m.start)} ${m.from}→${m.to}`);
      const take = [...stSet.entries()].filter(([k]) => !curSet.has(k)).map(([, m]) => `L${lineOf(src, m.start)} ${m.from}→${m.to}`);
      console.log(`    − 只被等距选中：${only.slice(0, 4).join('、')}${only.length > 4 ? ` …+${only.length - 4}` : ''}`);
      console.log(`    + 只被稳定选中：${take.slice(0, 4).join('、')}${take.length > 4 ? ` …+${take.length - 4}` : ''}`);
    }
  }
  console.log(`\n合计：可变异位点 ${totalAll} 个，等距与稳定选中重叠 ${totalOverlap} 个；${movedModules} 个模块的选中集合会变，其余不变`);
  process.exit(0);
}

for (const t of TARGETS) {
  if (ONLY && !t.name.includes(ONLY)) continue;
  const moduleAbs = path.join(ROOT, t.module);
  const testAbsList = (t.tests || []).map((r) => ({ rel: r, abs: path.join(ROOT, r) }));
  const missing = testAbsList.filter((x) => !fs.existsSync(x.abs));
  if (!fs.existsSync(moduleAbs) || !testAbsList.length || missing.length) {
    console.error(`[mutation] 目标 ${t.name} 的文件不存在，跳过（${[t.module, ...missing.map((m) => m.rel)].join(' / ')}）`);
    continue;
  }
  const code = fs.readFileSync(moduleAbs, 'utf8');
  const ast = espree.parse(code, { ecmaVersion: 2023, sourceType: 'module', loc: true, range: true });
  const mutants = SAMPLER === 'stable' ? pickStable(collect(ast, code), PER_MODULE, code) : pick(collect(ast, code), PER_MODULE);
  // 白名单：语义等价/观测不到的变异体计分时既不算分子也不算分母，
  // 否则"分数低"会变成"写着一堆永远杀不死的变异体"，指标失去意义。
  const allowedHere = ALLOW.filter((a) => a.module === t.module);
  const isAllowed = (m) => allowedHere.some((a) => a.line === lineOf(code, m.start) && a.from === m.from && a.to === m.to);
  const effective = mutants.filter((m) => !isAllowed(m));
  const excluded = mutants.length - effective.length;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mut-${t.name}-`));
  const files = {};
  for (const x of testAbsList) files[x.rel] = fs.readFileSync(x.abs, 'utf8');
  for (const dep of t.deps) files[dep] = fs.readFileSync(path.join(ROOT, dep), 'utf8');
  // 依赖自动展开：搬出来的路由模块会 import 一串仓库内的库（constitution-lib / experience-lib…），
  // 手工列 deps 必漏，漏一个就是「控制组就红了」——那不是测试弱，是镜像不全。
  // 这里按相对 import 递归收齐，只镜像、不改判据。
  // 2026-12-14：起点加上测试文件自己——测试也可能 import 仓库内的共享桩
  // （如 scripts/emotion-console-fixture.mjs），只从 module 出发会漏，控制组当场红。
  const seen = new Set([t.module, ...t.deps, ...testAbsList.map((x) => x.rel)]);
  const queue = [...seen];
  while (queue.length) {
    const rel = String(queue.shift()).replace(/\\/g, '/');
    let text;
    try { text = fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/from\s+'(\.\.?\/[^']+)'/g)) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (seen.has(resolved)) continue;
      if (!fs.existsSync(path.join(ROOT, resolved))) continue;
      seen.add(resolved);
      queue.push(resolved);
    }
  }
  for (const rel of seen) {
    if (rel === t.module || files[rel]) continue;
    files[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  }

  // 控制组：不改任何代码，测试必须绿。不绿就说明变异测试的前提不成立，先修测试。
  mirror(dir, { ...files, [t.module]: code });
  const ctrl = testAbsList.map((x) => runTest(dir, x.rel)).find((r) => r.status !== 0);
  if (ctrl) {
    console.error(`[mutation] ${t.name} 控制组就红了（未变异时测试不通过），变异测无意义：`);
    console.error(`  ${(ctrl.stdout || ctrl.stderr || '').split(/\r?\n/).filter(Boolean).slice(-4).join('\n  ')}`);
    fs.rmSync(dir, { recursive: true, force: true });
    hardFail = true;
    // 2026-12-19：CI 上变异冒烟红了两轮都只知道「有问题」，因为这里只置 hardFail、不记原因，
    // 摘要里 fails 又是空数组，等于把所有信息丢在 stderr 里给 CI 截断。原因必须进 fails 一起报出来。
    const tail = (ctrl.stdout || ctrl.stderr || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' / ');
    fails.push(`${t.name} 控制组红：未变异时代码就过不了测试（改测试或补依赖，别动基线）｜${tail}`.slice(0, 400));
    continue;
  }

  let killed = 0;
  const survived = [];
  for (const m of effective) {
    const mutated = code.slice(0, m.start) + m.to + code.slice(m.end);
    mirror(dir, { ...files, [t.module]: mutated });
    // 任何一个测试红了就算杀死：这条逻辑被至少一处断言守着。
    const bad = testAbsList.some((x) => runTest(dir, x.rel).status !== 0);
    // 崩了也算"被杀死"：测试能察觉到这里不对，只是察觉方式是抛错。判据是"测试不再全绿"。
    if (bad) killed += 1;
    else survived.push({ line: lineOf(code, m.start), from: m.from, to: m.to, ctx: code.slice(m.start, m.start + 34).replace(/\s+/g, ' ') });
  }
  fs.rmSync(dir, { recursive: true, force: true });

  const rate = effective.length ? Number(((killed / effective.length) * 100).toFixed(1)) : 0;
  results.push({ name: t.name, module: t.module, mutants: effective.length, killed, rate, survived, excluded });
}

if (!results.length) {
  console.error('[mutation] 没有可跑的目标（--only 没匹配到？）');
  process.exit(2);
}

// 白名单新鲜度：条目必须还能匹配到一个真实变异点。
// 代码改过、行号漂移之后，失效的豁免不报错、只是悄悄不生效——分数看起来正常，
// 其实那条守卫早就不在了；反过来行号漂到别处，可能豁免掉一个本该被杀的变异体。
// 所以这里不信采样，直接对白名单涉及的模块收集**全部**变异点再比对。
const staleAllow = [];
// 2026-12-23 加：原来「同形态候选不止 1 处」也被塞进 staleAllow，报的是「过期条目，删掉它」——
// 但那种情况条目并没失效，只是行号漂了而形态不唯一（同模块里有 N 个同样的 a→b 变异点），
// 按提示删掉就等于**扔了一个还在生效的豁免**，下一轮变异跑起来就红，人再去改测试白费工。
// 现在分开报：候选 0 处 = 真过期（该删）；候选 >1 处 = 定位不唯一（该把 line 改成提示里给的某一处）。
const ambiguousAllow = [];
// 2026-12-23 加（用户要求「同类错别再来一次」）：行号漂移不等于条目失效。
// 现场：src/model-prices.js 在 normalizeUsage 上面多了几行注释，`v > 0`（第 535 行那条豁免）挪到 542 行，
// 白名单按 line|from|to 精确匹配 → 直接判「过期条目」把 CI 打红，人只能手改 JSON 行号，下次再漂再红。
// 社区口径一致（Stryker 的 perTest/ignore、cargo-mutants 的 exempt 都按「变异描述」定位，行号只是提示）。
// 改成：行号对不上时看同模块里同形态（from→to）是否唯一命中，唯一就按实际行号就地归位并提示。
const driftedAllow = [];
{
  // --only 时只检查本次会跑到的模块，保证这条门禁在单模块调试时也能立刻验到。
  const activeMods = new Set(TARGETS.filter((t) => !ONLY || t.name.includes(ONLY)).map((t) => t.module));
  const byModule = new Map();
  for (const a of ALLOW) {
    if (!byModule.has(a.module)) byModule.set(a.module, []);
    byModule.get(a.module).push(a);
  }
  const deadAllow = [];
  for (const [mod, entries] of byModule) {
    const p = path.join(ROOT, mod);
    // 2026-12-19：原来这里对「不在 activeMods / 文件不存在」一律静默 continue。
    // 路由文件搬进 src/console-routes/ 后，18 条豁免全部失效：不报过期、excluded 归 0，
    // 分数从 100% 悄悄掉到 91.7% 才被看见。现在这两种情形是硬错，不再交给「清理」。
    if (!TARGETS.some((t) => t.module === mod)) {
      deadAllow.push(`${mod}（${entries.length} 条）：模块不在 TARGETS 里，豁免永不生效（多半是文件搬家了）`);
      continue;
    }
    if (ONLY && !activeMods.has(mod)) continue; // --only 跑的是别的模块，不是失效
    if (!fs.existsSync(p)) {
      deadAllow.push(`${mod}（${entries.length} 条）：文件不存在`);
      continue;
    }
    const code2 = fs.readFileSync(p, 'utf8');
    const ast2 = espree.parse(code2, { ecmaVersion: 2023, sourceType: 'module', loc: true, range: true });
    const pts = collect(ast2, code2).map((m) => ({ line: lineOf(code2, m.start), from: m.from, to: m.to }));
    const keys = new Set(pts.map((m) => `${m.line}|${m.from}|${m.to}`));
    const taken = new Set();
    for (const a of entries) {
      const key = `${a.line}|${a.from}|${a.to}`;
      if (keys.has(key)) {
        taken.add(key);
        continue;
      }
      // 行号漂了：同模块里同形态只剩唯一一处 → 归位（不改 JSON，运行时纠正；后面 isAllowed 用新行号）
      const cands = pts.filter((m) => m.from === a.from && m.to === a.to && !taken.has(`${m.line}|${m.from}|${m.to}`));
      if (cands.length === 1) {
        const oldLine = a.line;
        a.line = cands[0].line;
        taken.add(`${a.line}|${a.from}|${a.to}`);
        driftedAllow.push(`${mod}:${oldLine}→${a.line} \`${a.from}\`→\`${a.to}\``);
      } else if (cands.length === 0) {
        staleAllow.push(`${mod}:${a.line} ${a.from}→${a.to}`);
      } else {
        ambiguousAllow.push(`${mod}:${a.line} ${a.from}→${a.to} —— 同形态候选 ${cands.length} 处（行 ${cands.map((m) => m.line).join(' / ')}）`);
      }
    }
  }
  if (deadAllow.length) {
    console.error('[mutation] ✗ 白名单指向的模块已不在变异网里，这些豁免永远不会生效：');
    for (const s of deadAllow) console.error(`  ${s}`);
    console.error('  搬家/改名时请同步改写 scripts/mutation-allow.json 的 module 字段。');
    process.exit(2);
  }
}
if (driftedAllow.length) {
  // 只提示不判红：豁免仍然指对了变异体，只是行号漂了（后面按新行号生效）。
  console.log(`[mutation] · ${driftedAllow.length} 条豁免行号漂了，已按形态自动归位（有空把 mutation-allow.json 的行号同步一下）：`);
  for (const s of driftedAllow) console.log(`  ${s}`);
}
if (ambiguousAllow.length) {
  console.error('[mutation] ✗ 白名单有条目定位不唯一（形态在模块里有多处，行号又对不上）：');
  for (const s of ambiguousAllow) console.error(`  ${s}`);
  console.error('  这些豁免**还在生效**，别删；把 mutation-allow.json 里对应条目的 line 改成上面列出的某一处行号即可。');
  process.exit(2);
}
if (staleAllow.length) {
  console.error('[mutation] ✗ 白名单有过期条目（匹配不到任何变异点），它现在是一条永不生效的豁免：');
  for (const s of staleAllow) console.error(`  ${s}`);
  console.error('  代码改过就删掉该条或改成新行号；别留着当记分工具。');
  process.exit(2);
}

const loadBaseline = () => {
  if (!fs.existsSync(BASELINE)) return null;
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { return null; }
};
const prev = loadBaseline();

for (const r of results) {
  const p = prev && prev.modules && prev.modules[r.name];
  if (p && typeof p.rate === 'number' && !UPDATE && SAMPLER === 'equal') {
    if (r.rate < p.rate - RATE_TOLERANCE) {
      fails.push(`${r.name} 变异杀伤率 ${p.rate}%→${r.rate}%（测试变弱了：改错代码不再被发现）`);
    }
  }
}
// 2026-12-19：基线只防「回落」，不防「停在低位」。4 个目标长期挂在 83.3/91.7 时 CI 一直是绿的，
// 因为判据只有「比基线低 5 个点才红」——那等于这张网只保证"不比上次差"，不保证"真的能杀"。
// 现在 70 个目标全到 100%（770 个变异体全杀），口径收成「必须满」：
// 未满 100% 且还有存活体就红，语义等价的走 scripts/mutation-allow.json（计分时两边都不算）。
// --update 时不拦，否则连基线都建不出来。
// 2026-12-23 加（用户要求：不许拿「单跑绿」糊过去）：
// 批内串扰会造出两种假结论——全量红、单跑绿（把串扰误判成"测试变弱"，去补断言白费工）；
// 以及全量绿、单跑红（真问题被别的目标顺手遮住）。出现存活体时单跑同一个目标复验一次，
// 两种情形分开报：串扰要说「查隔离」，真存活才说「补断言」。
// 复验子进程的输出上限（审查建议 8550dd0，收低）：原来这个 16MB 直接写死在调参里，
// 下面报 ENOBUFS 的提示语又抄了一遍同样的算法，两处容易漂；提成常量一处改。
const RECHECK_MAX_BUFFER = 16 * 1024 * 1024;

function recheckOne(name) {
  const self = fileURLToPath(import.meta.url);
  // 2026-12-24 修（审查 b092478e 的建议，成立）：没显式给 maxBuffer，spawnSync 默认只收 1MB，
  // 子进程把全部变异体明细打出来后会被 ENOBUFS 截断，而「N/M 杀死」汇总行恰在末尾 ——
  // 截断后 parse 不到就等于「复验没结论」，会被当成「单跑仍存活」去补断言，误判方向。
  const r = spawnSync(process.execPath, [self, `--only=${name}`], {
    cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: RECHECK_MAX_BUFFER,
  });
  if (r.error && r.error.code === 'ENOBUFS') {
    return { code: r.status, killed: null, total: null, bufs: true };
  }
  const txt = `${r.stdout || ''}${r.stderr || ''}`;
  // 正则必须绑住目标名：只匹配 `<name> N/M 杀死` 这一行，免得取到汇总/别的目标行的同名形态（审查 2fab8055 提的格式契约）。
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = txt.match(new RegExp(`${esc}\\s+(\\d+)/(\\d+)\\s+杀死`, 'u'));
  return { code: r.status, killed: m ? Number(m[1]) : null, total: m ? Number(m[2]) : null };
}

for (const r of results) {
  if (UPDATE || r.mutants <= 0) continue;
  if (r.rate < 100 && r.survived.length) {
    const lines = r.survived.slice(0, 4).map((x) => `第 ${x.line} 行 \`${x.from}\`→\`${x.to}\``).join('、');
    const rc = ONLY ? { killed: null, total: null } : recheckOne(r.name);
    const alone = rc.total != null && rc.killed === rc.total;
    if (alone) {
      fails.push(`${r.name} 全量批 杀伤率 ${r.rate}%（${r.killed}/${r.mutants}），单独跑却 ${rc.killed}/${rc.total} 全杀（${lines}）：这是**批内串扰**不是测试变弱——先查这个目标的测试之间共享的 state/env/端口，别去补断言`);
    } else if (rc.bufs) {
      // 复验输出自己就撑爆了缓冲：这时既不能判串扰也不能判真存活，直说复验没结论。
      fails.push(`${r.name} 杀伤率 ${r.rate}%（${r.killed}/${r.mutants}），${r.survived.length} 个变异体仍存活（${lines}）：单跑复验输出超过 ${Math.round(RECHECK_MAX_BUFFER / 1024 / 1024)}MB 被截断，**复验没有结论**——先让这个目标少打日志再跑，别按「仍存活」补断言`);
    } else {
      const note = rc.killed != null ? `；单跑复验仍存活 ${rc.killed}/${rc.total}` : '';
      fails.push(`${r.name} 杀伤率 ${r.rate}%（${r.killed}/${r.mutants}），${r.survived.length} 个变异体仍存活（${lines}）${note}：补断言，确认等价再登记 scripts/mutation-allow.json；这道门不许停在「没变差」`);
    }
  }
}

if (SAMPLER !== 'equal' && UPDATE) {
  console.error(`【mutation】✗ --sampler=${SAMPLER} 不能配 --update：换取样器等于换口径，基线上的 rate 是按 equal 建的，直接写会把两套口径混成一套。要先评审、再全量重跑、再单独重设基线。`);
  process.exit(2);
}

if (UPDATE || !prev) {
  // 2026-12-13（第二十四刀踩到）：--only + --update 早先写成「整份覆盖」，
  // 会把基线覆盖成单模块、其余棘轮静默丢失，所以当时直接拒绝 --only --update。
  // 但拒绝的副作用是「新模块永远进不了基线」——send-unified 就是这么漏了一整轮，
  // 它的 12 个变异体没有任何棘轮看着。
  // 2026-12-15 改成与 Stryker incremental 同款思路：报告按模块**合并**，
  // 未跑到的模块原样保留；同时补一条反放水闸——本次跑到的模块杀伤率不许下降，
  // 否则 --update 就成了「跑一次就把分洗回来」的工具。
  const prevModules = { ...(prev?.modules || {}) };
  if (UPDATE) {
    const allowDrop = String(process.env.MUT_ALLOW_DROP || '').split(',').map((s) => s.trim()).filter(Boolean);
    const dropped = results
      .filter((r) => {
        const p = prevModules[r.name];
        return p && typeof p.rate === 'number' && r.rate < p.rate - RATE_TOLERANCE;
      })
      .map((r) => ({ name: r.name, from: prevModules[r.name].rate, to: r.rate }));
    const blocked = dropped.filter((d) => !allowDrop.includes(d.name));
    if (blocked.length) {
      console.error('【mutation】✗ 拒绝写基线：以下模块杀伤率下降，--update 不许用来把分洗回来：');
      for (const d of blocked) console.error(`  ${d.name} ${d.from}% → ${d.to}%`);
      console.error('  先补测试把存活体杀掉；确认是等价体就登记 scripts/mutation-allow.json；只有口径真的变了才用 MUT_ALLOW_DROP=<模块名> 显式放行。');
      process.exit(2);
    }
  }
  for (const r of results) {
    prevModules[r.name] = { module: r.module, mutants: r.mutants, killed: r.killed, rate: r.rate };
  }
  const doc = {
    at: new Date().toISOString(),
    note: '变异冒烟基线：每个模块固定 12 个变异体（按范围均匀取样，不随机）。rate 允许 5 个百分点噪声，跌超过即红。由 scripts/mutation-smoke.mjs --update 生成；--only 更新只合并不覆盖，未跑到的模块原样保留，且本次跑到的模块杀伤率不许下降（要降须显式 MUT_ALLOW_DROP=<模块名>）。',
    perModule: PER_MODULE,
    modules: prevModules,
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  if (JSON_OUT) { console.log(JSON.stringify({ mode: UPDATE ? 'update' : 'bootstrap', pass: true, modules: doc.modules })); process.exit(0); }
  console.log(`【mutation】${UPDATE ? '基线已更新' : '首次运行，已生成基线'}`);
  for (const r of results) console.log(`  ${r.name.padEnd(14)} ${r.killed}/${r.mutants} 杀死（${r.rate}%）  剩余存活：${r.survived.length}`);
  process.exit(0);
}

if (JSON_OUT) {
  console.log(JSON.stringify({ mode: 'check', pass: fails.length === 0 && !hardFail, hardFail, results, fails }));
  process.exit(fails.length === 0 && !hardFail ? 0 : 1);
}

console.log(`【mutation】${hardFail || fails.length ? '❌ 有问题' : '✅ 测试有牙齿'}`);
for (const r of results) {
  const p = prev.modules && prev.modules[r.name];
  const cmp = p ? `（基线 ${p.rate}%）` : '（新）';
  console.log(`  ${r.name.padEnd(14)} ${String(r.killed).padStart(2)}/${r.mutants} 杀死 = ${String(r.rate).padStart(5)}% ${cmp}`);
  for (const s of r.survived) console.log(`     存活：第 ${s.line} 行 \`${s.from}\`→\`${s.to}\` 改了测试仍全绿`);
}
if (fails.length) { console.log('  ── 必须处理 ──'); fails.forEach((s) => console.log(`  ✗ ${s}`)); }
process.exit(hardFail || fails.length ? 1 : 0);