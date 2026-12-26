// 改动是否真的上线了（2026-11-22）
//
// 为什么要有它：老大原话「我们有些东西做了没去核对有没有生效，导致问题反复修」。
// 这个病有固定形状——**先信了「文件是对的」，再在里面找 bug**。找半天找不到，
// 因为跑的根本不是这份代码。它比「没改」更贵：后续所有排查都建在错误的假设上。
//
// 三类静默失败，各自有独立的核对手段，缺一个都会留盲区：
//   1. 文件没进去      —— 改的是 .bak / 另一个目录 / 编辑器没保存（mtime 判据）
//   2. 进程没加载      —— 文件对了，跑的还是旧代码（启动时间 vs 文件时间）
//   3. 加载了但没生效  —— 代码对、进程新，但分支没走到 / 配置挡住了（行为探针）
// 第 3 类最坑：前两类都会亮红灯，唯独第三种全绿却是坏的。所以探针不能省。
//
// 判据来源刻意做成**独立**的：mtime 不依赖 git（工作区常年是脏的，git 只能看提交）；
// 启动时间不依赖日志措辞（措辞会改，日志会轮转，刚才就被轮转坑过一次）。
//
// 用法：
//   node scripts/live-check.mjs                 # 全链路核对
//   node scripts/live-check.mjs --json          # 给桥接控制台/脚本吃
//   node scripts/live-check.mjs --since=HEAD~3  # 只核最近几次提交动过的文件
// 退出码：0 全部在线 / 2 进程没加载 / 3 行为不符 / 4 配置未生效 / 5 有文件未进账
import fs from 'node:fs';
import { EXE } from '../lib-exe.mjs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decideWake } from '../wake/wake-score.js';
import { buildFollowupPlan, FOLLOWUP_DEFAULTS } from '../followup-lib.js';
import { buildSelfSaidNudge, sameBeatScene, captureSteeredMessages } from '../repeat-guard.js';

import { HERE } from './live-check-probe-utils.mjs';
import { wakeProbes } from './live-check-probes-wake.mjs';
import { beatProbes } from './live-check-probes-beat.mjs';
import { diaryProbes } from './live-check-probes-diary.mjs';

// readAllSrc 已随探针族搬进 live-check-probe-utils.mjs（三个族都要用）。
export const ROOT = path.resolve(HERE, '..', '..');
const STATE = path.join(ROOT, 'state');

const argv = process.argv.slice(2);
const opt = (name, fb = '') => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fb;
};
const JSON_OUT = argv.includes('--json');
const SINCE = opt('since');

/**
 * 有没有一次运行加载过某个「最近改过的」文件。
 * 判据只看时间，不看内容——内容对不对是另一回事（那是行为探针的活）。
 * 给 5 秒余量：写盘与进程启动都可能有毫秒级的钟差与抖动。
 */
export function loadedAfter(candidates, files, graceMs = 5000) {
  const ps = (files || [])
    .map((f) => {
      const abs = path.isAbsolute(f) ? f : path.join(ROOT, f);
      try {
        return { file: f, mtime: fs.statSync(abs).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (!ps.length) return { ok: true, stale: [], missing: [], maxMtime: 0 };
  const newest = ps.reduce((a, b) => (b.mtime > a.mtime ? b : a));
  const alive = (candidates || []).filter((c) => c && c.pid);
  if (!alive.length) {
    return { ok: false, reason: '进程未运行', stale: ps.map((p) => p.file), missing: ps.map((p) => p.file), maxMtime: newest.mtime };
  }
  const stale = ps.filter((p) => !alive.some((c) => Number(c.startedAt) + graceMs > p.mtime));
  return {
    ok: stale.length === 0,
    stale: stale.map((p) => p.file),
    newestFile: newest.file,
    newestMtime: newest.mtime,
    pid: alive[0].pid,
    startedAt: alive[0].startedAt,
    missing: [],
  };
}

/** 从日志里认一次启动。日志被轮转就返回 null——宁可说「不知道」，也不猜。
 *
 * 这个函数被写错过一次，记下来（2026-11-22）：
 *   1. 原来只认 `[bridge] 已启动 ... pid=`，可真实日志行是
 *      `14:27:19 [bridge] 桥接已启动。按 Ctrl+C 退出。`——**既没有「已启动」紧跟方括号，
 *      也没有 pid**。一条都匹配不上 → 兜底判据恒为空 → loaded 探针拿着空证据直接判 FAIL，
 *      把「进程明明加载了」报成「没加载」。**判据写得过窄的后果是假警报，假警报会让人不再看它。**
 *   2. 时间是行首的 `HH:MM:SS`，要自己拼回绝对时间（日志不写日期）。
 * 现在两种行都认：先找带 pid 的（老格式），找不到再找不带 pid 的。
 */
export function startedFromLog(logText, now = Date.now()) {
  const text = String(logText || '');
  // 老格式允许没有时间前缀（早期日志如此），所以行首时间是可选的；
  // 但只要有一行带时间，就得把它也算进去——上一版要求必须有 `HH:MM:SS `，
  // 于是同一条日志里「带 pid」的老格式因缺前缀全被漏掉。
  const withPid = /^(?:(\d{2}):(\d{2}):(\d{2}) )?.*\[bridge\] 已启动[^\n]*?pid=(\d+)/gm;
  const plain = /^(\d{2}):(\d{2}):(\d{2}) \[bridge\] 桥接已启动[^\n]*$/gm;
  const pick = (re) => {
    let last = null;
    for (let m = re.exec(text); m; m = re.exec(text)) last = m;
    return last;
  };
  const m = pick(withPid) || pick(plain);
  if (!m) return null;
  const hasClock = m[1] != null && m[2] != null && m[3] != null;
  const d = new Date(now);
  // 没有时间前缀的老日志行：拿不到启动时刻。宁可说「不知道」也不能编成 now，
  // 否则「刚改的文件」会被判成「早些时候就加载了」——假通过比假警报更危险。
  if (!hasClock) return { pid: m[4] ? Number(m[4]) : null, startedAt: null, viaClock: false };
  d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
  // 日志没写日期：行首时间比「现在」还晚，说明是昨天的最后一行（跨零点），减一天。
  if (d.getTime() - now > 60_000) d.setDate(d.getDate() - 1);
  return { pid: m[4] ? Number(m[4]) : null, startedAt: d.getTime(), viaClock: true };
}

export function bridgeCandidates() {
  const out = [];
  // 首选：守护/桥接自己写的 pid 文件（有精确 mtime，不用猜）。
  // 顺序有讲究：bridge.lock 是「每次拉起 bridge 就重写一次」，最贴近真实启动时刻；
  // bridge-daemon.pid 只守护换代时才动，拿它当依据会把「bridge 刚重启」判成「没重启」。
  for (const name of ['bridge.lock', 'bridge.pid', 'bridge-daemon.pid']) {
    const p = path.join(STATE, name);
    try {
      const pid = Number(String(fs.readFileSync(p, 'utf8')).trim().split(/\s+/)[0]);
      if (Number.isFinite(pid) && pid > 0) out.push({ pid, startedAt: fs.statSync(p).mtimeMs, via: name });
    } catch { /* 没有就算了 */ }
  }
  // 兜底：日志里的启动行。bridge-stdout.log 是常驻输出，比轮转过的 bridge.log 靠谱，
  // 但它的 mtime 是「最后一行写出」的时间、不是启动时间，所以按唯一时钟判据处理。
  for (const name of ['bridge-stdout.log', 'bridge.log']) {
    try {
      const hit = startedFromLog(fs.readFileSync(path.join(STATE, name), 'utf8'));
      if (hit && hit.startedAt) out.push({ ...hit, via: name });
    } catch { /* 没有就算了 */ }
  }
  return out;
}

/**
 * 行为探针：不经过桥接，直接拿真模块算出「应该是什么」。
 *
 * 关键设计：每条探针对应的**正是刚修的那个缺陷**，探针挂了就说明那处的修复不在线。
 * 为什么不用「日志里出现过某个字样」当判据——日志会轮转、会改措辞，
 * 上一轮就出现过「日志里搜不到 [回访]」被误读成「功能没生效」，其实只是没人触发。
 *
 * @param deps 允许注入替代实现，供门禁做反向验证（不注入时用真实模块）。
 */
export function behaviorProbes(deps = {}) {
  const decideWakeFn = deps.decideWake ?? decideWake;
  const planFn = deps.buildFollowupPlan ?? buildFollowupPlan;
  const saidFn = deps.buildSelfSaidNudge ?? buildSelfSaidNudge;
  const sceneFn = deps.sameBeatScene ?? sameBeatScene;
  const steerFn = deps.captureSteeredMessages ?? captureSteeredMessages;
  const D = deps.FOLLOWUP_DEFAULTS ?? FOLLOWUP_DEFAULTS;
  const t9 = new Date('2026-11-22T14:00:00').getTime();
  const t2 = new Date('2026-11-22T02:00:00').getTime();
  const base = { scene: 'idleMessage', legacyProbability: 0.9999, random: () => 0 };
  // 话题形状必须跟 pending-topics.json 真的一条一致：`weight` + `createdAt`。
  // 此前这里写的是 `at:`——真话题根本没有这个键，urgency() 读不到 weight 就取默认 50，
  // 碰巧蒙混过关（50>30 判"能开口"）。但 `weight:0` 的同类话题会被同样蒙成 50，
  // 也就是「真不值一提的事也会回访」。改成真实形状后 70 分话题两边都过，探针不再掩蔽问题。
  const hotTopic = { topic: '明天体检报告还没看', weight: 70, createdAt: t9 - 4 * 3600_000, status: 'open' };
  const deadTopic = { topic: '随口提过的天气', weight: 0, createdAt: t9 - 4 * 3600_000, status: 'open' };
  const plan = (state, topics = [hotTopic]) => planFn({
    now: t9,
    lastInteractionAt: t9 - 3 * 3600_000,
    pendingTopics: topics,
    state,
    config: {},
  });

  // 三个探针族共用这一份注入面（deps 允许门禁替换实现做反向验证，不注入时用真实模块）。
  const ctx = { decideWakeFn, planFn, saidFn, sceneFn, steerFn, D, t9, t2, base, hotTopic, deadTopic, plan };

  return [
    ...wakeProbes(ctx),
    ...beatProbes(ctx),
    ...diaryProbes(),
  ];
}

export function runProbes(deps) {
  return behaviorProbes(deps).map((p) => {
    let got;
    let err = '';
    try {
      got = p.run();
    } catch (e) {
      err = String(e?.message || e).slice(0, 120);
    }
    const ok = !err && (() => { try { return !!p.expect(got); } catch { return false; } })();
    return { id: p.id, what: p.what, ok, err, sample: err ? '' : briefSample(p.id, got) };
  });
}

function briefSample(id, got) {
  // 放行类探针返回 null（没命中闸门才是正常的）——这也是可真伪读数，不能当"没读数"。
  // 否则 test-live-check 的「每条探针都带读数」会假红，逼人放宽判据。
  if (!got) return id.startsWith('beat') || id.startsWith('stale') || id.startsWith('scene-') ? '放行（未命中闸门）' : '';
  if (id.startsWith('wake')) return `trigger=${got.trigger} 分=${got.scored?.score ?? '?'} 压住=${JSON.stringify(got.blockedBy ?? [])}`;
  if (id === 'followup-default-shadow') return `mode=${got}`;
  if (id === 'repeat-gate-wired') return `wired=${got}`;
  if (id.startsWith('beat') || id.startsWith('stale')) {
    return got ? `命中 ${String(got.matched || got.newestIncoming || '').slice(0, 24)}` : '放行';
  }
  return `viable=${got.viable} ${String(got.reason || '').slice(0, 30)}`;
}

/**
 * dsh-huawei-connect 的模型黑名单补丁是否在位（2026-11-27）。
 *
 * 为什么要单列：这个补丁只在「插件升级整包覆盖 node_modules」时悄悄失效，症状是
 * 码道（已不可用）的 8 个 seed 模型又出现在模型选择器里，而其它探针全绿 ——
 * 又是一次「全绿但是坏的」。判据只核机制（同步读在场），不核黑名单内容：
 * 码道将来恢复时删黑名单是人为策略，不该天天报红。
 */
function huaweiPatchProbe() {
  const home = (process.env.DSH_HOME ?? '').trim() || path.join(os.homedir(), '.dsh');
  const file = path.join(home, 'profiles', 'desktop', 'node_modules', 'dsh-huawei-connect', 'lib', 'index.mjs');
  if (!fs.existsSync(file)) {
    return { id: 'huawei-patch', ok: true, skipped: true, what: '华为插件黑名单补丁（插件未安装 → 跳过）' };
  }
  let code = '';
  try {
    code = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { id: 'huawei-patch', ok: false, what: '读不到华为插件入口', detail: String(e?.message || e).slice(0, 120) };
  }
  const patched = code.includes('readFileSync(modelBlacklistPath()');
  const upstreamFixed = /await\s+readJson\(modelBlacklistPath\(\)\)/.test(code);
  const ok = patched || upstreamFixed;
  return {
    id: 'huawei-patch',
    ok,
    what: '华为插件黑名单补丁在位（落盘的黑名单真的会被读）',
    detail: ok
      ? (patched ? '同步读补丁在位' : '上游已自行修复')
      : '插件升级把补丁覆盖了 → node scripts/patch-huawei-connect-blacklist.mjs（DSH 重启时会自动重打）',
  };
}

/** 配置里「声明了一份，进程却没读到」——两套东西同时存在时最典型的分叉。 */
function configProbe() {
  const want = { wakeScoreMode: 'block', followupEnabled: true, followupMode: 'shadow' };
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  } catch (e) {
    return { id: 'config', ok: false, what: '读不到 config.json', detail: String(e?.message || e) };
  }
  const ws = cfg?.social?.wakeScore ?? {};
  const fu = cfg?.social?.followup ?? {};
  const got = { wakeScoreMode: ws.mode, followupEnabled: fu.enabled, followupMode: fu.mode };
  const bad = Object.keys(want).filter((k) => got[k] !== want[k]);
  return {
    id: 'config',
    ok: bad.length === 0,
    what: '配置声明的档位与约定一致',
    detail: bad.length ? bad.map((k) => `${k}=${JSON.stringify(got[k])}（期望 ${JSON.stringify(want[k])}）`).join('；') : `wakeScore=${got.wakeScoreMode} followup=${got.followupEnabled ? got.followupMode : 'off'}`,
    warn: ws.mode === 'shadow' || fu.mode === 'shadow',
  };
}

/** `git status` 里改过但还没提交的代码文件——它们最容易「以为改了其实改在备份里」。
 *
 * 两条口径（都是被现场打回来的）：
 *   1. porcelain 前两列是 XY 状态，路径从第 4 个字符开始。`slice(3)` 对 `dir/file`
 *      恰好对，对 `file` 会吃掉首字母（`M scripts/x.mjs` → `cripts/x.mjs`）。
 *      这不影响后面的正则过滤（首字母没了依然匹配得到），但**报给人看的路径是错的**。
 *   2. 只认 M/A/??（新建、改动）。删掉的文件（D）不该进「改了没加载」判据——
 *      它们已经不在了，没有加载一说。第一批实跑就是被 200 多条已删除脚本拖成了红。
 */
function uncommitted() {
  try {
    const out = execFileSync('git', ['status', '--porcelain', '--', 'src', 'scripts', 'config.json'], { cwd: ROOT, encoding: 'utf8' });
    return String(out).split('\n').filter(Boolean).map((l) => {
      const xy = l.slice(0, 2);
      const rest = l.slice(3).trim();
      // 重命名行是 "R  old -> new"，取新路径
      const file = rest.includes(' -> ') ? rest.split(' -> ')[1].trim() : rest;
      return { xy, file };
    }).filter(({ xy }) => !xy.includes('D')).map(({ file }) => file);
  } catch {
    return [];
  }
}

function sinceFiles(ref) {
  try {
    const out = execFileSync('git', ['diff', '--name-only', `${ref}..HEAD`], { cwd: ROOT, encoding: 'utf8' });
    return String(out).trim().split('\n').filter(Boolean).filter((f) => f.startsWith('src/') || f === 'config.json');
  } catch {
    return [];
  }
}

// 「该核哪些文件」的口径（2026-11-22 现场教出来的）：
// 第一次实跑报了「340 个改动文件」——把 assets/、state/、日志、临时文件全算进去了。
// 那类东西天天在变，拿它们当判据等于每次都报红，**天天报红的检查等于没有检查**。
// 只认会让进程行为改变的：src/*.js|mjs、scripts/*.js|mjs（长驻的才相关）、config.json。
/**
 * 哪些文件**改了必须重启桥接**才算生效。
 *
 * 这一条是实跑踩出来的（2026-11-22 15:38）：改过 live-check.mjs / ops.mjs / test-live-check.mjs，
 * loaded 探针报「6 个文件改了没加载，跑的是旧代码」。但这几个是**命令行脚本**，
 * `node xxx.mjs` 每次现读现跑，根本不存在"加载了旧版本"——报的是假警报。
 * 假警报的代价比漏报还大：人会学会无视这个红灯，真出事时也不看了（F.3）。
 *
 * 界线只看一件事：**有没有进程把它 import 住**。
 *   - `src/*.js`（CommonJS/ESM 运行时模块）→ 桥接启动时 import 一次，改完必须重启
 *   - `config.json` → 有热载，但热载失败会静默留在旧值，仍按"需要重载"核
 *   - `src/*.mjs` 里的 CLI（live-check、owner-todo 等）→ 没人 import，跑一次读一次
 *   - `scripts/**` → 全是 CLI，都不需要
 * 新增运行时模块时记得把它加进 RUNTIME_MODULES，否则它会被静默跳过。
 */
const RUNTIME_MODULES = Object.freeze([
  'src/bridge.js',
  'src/followup-lib.js',
  'src/bond-stage-lib.js',   // 相处基调阶段（2026-12-05）
]);

export function needsBridgeReload(file) {
  const f = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!f) return false;
  // MCP server 是 DSH 拉起并 import 的**子进程**，桥接重启换不掉它 → 不归这条判据管（见 reloadOwner）。
  if (DSH_MCP_MODULES.test(f)) return false;
  if (f === 'config.json') return true;
  if (RUNTIME_MODULES.includes(f)) return true;
  // 兜底：src 下任意层级的 .js（被 import 的运行时模块都是 .js；.mjs 是 CLI），
  // 但排除 CLI 白名单，否则以后再加个 CLI 又会出现本次这种假警报。
  // 2026-12-26 由「只认一层」改成递归：原来 ^src/[^/]+\.js$ 看不见 src/identity/*.js 这类二级模块，
  // 改了它既不提示重启也不进名单，是静默洞（当时靠往 RUNTIME_MODULES 手工补一条绕过去，治标不治本）。
  // 二级目录里的 DSH MCP server 已由上面 DSH_MCP_MODULES 挡掉，不会误报「重启桥接」。
  if (/^src\/.+\.js$/.test(f)) return !CLI_MODULE_SET.has(f);
  return false;
}

const CLI_MODULES = Object.freeze(['src/live/live-check.mjs', 'src/owner-todo.mjs']);
// 比对用集合、且键统一成斜杠：needsBridgeReload 入参已归一化，名单若有人写成反斜杠也不会漏排除。
const CLI_MODULE_SET = new Set(CLI_MODULES.map((x) => String(x).replace(/\\/g, '/')));

/**
 * 哪些文件是**DSH 托管的 MCP server**，不是桥接 import 的模块。
 *
 * 2026-11-24 20:37 实跑教出来的：`src/mcp/mcp-snowluma-safe.js` 20:30 改完，loaded 探针报红，
 * 给的建议是「node scripts/ops.mjs restart」。可这个文件是 DSH 的 MCP 客户端 spawn 的
 * stdio 子进程（scripts/setup-dsh.mjs 里注册成 `mcp-snowluma`），**重启桥接根本不换它**——
 * 照着修法做一遍红还在，人就开始不信这个灯了（F.3，比漏报更坏的假警报）。
 *
 * 判据：`src/mcp/mcp-*.js`（迁移前旧根目录 `src/mcp-*.js`）是 stdio MCP server 的命名约定，随 DSH 重启重建。
 */
const DSH_MCP_MODULES = /^src\/(?:mcp\/)?mcp-[^/]+\.js$/;

/**
 * 这份文件改了，要**谁**重启才算生效。
 *   'dsh'    → DSH 拉起的 MCP server，跟着 DSH 重启换代码
 *   'bridge' → 桥接 import 的运行时模块 / config.json
 *   null     → 改了即生效（CLI 脚本，跑一次读一次）
 */
export function reloadOwner(file) {
  const f = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!f) return null;
  if (DSH_MCP_MODULES.test(f)) return 'dsh';
  return needsBridgeReload(f) ? 'bridge' : null;
}

/**
 * DSH 的启动时刻。优先用拉起方写的 mark（restart-dsh-when-idle / dsh-guard 都会写）。
 * 没有 mark 就回空数组让上层说「不知道」——绝不拿"现在"顶替，那会把刚改的文件判成已加载。
 */
export function dshCandidates() {
  const out = [];
  /* 2026-11-28 加：拉起标记（dsh-launching.json）只在「脚本自己拉起 DSH」时写；
   * 老大手动重启、或走 ops 的别的入口时，它停在几天前的时刻 —— 于是
   * 「子进程 18:37 才起、文件 18:28 改的」照样报红。假红比不报更贵
   * （11-22 那条案例的原话：假警报会让人不再看它）。
   * 真账只能问系统：现役 mcp-snowluma-safe 子进程是哪一刻起的。查不到就退回旧判据，不猜。 */
  const live = liveMcpChild();
  if (live) out.push(live);
  try {
    const j = JSON.parse(fs.readFileSync(path.join(STATE, 'dsh-launching.json'), 'utf8'));
    if (j && Number(j.at) > 0) {
      out.push({ pid: Number(j.pid) || null, startedAt: Number(j.at), via: 'dsh-launching.json' });
    }
  } catch { /* 没有就算了 */ }
  return out;
}

/** 现役桥接 MCP 子进程的（pid, 启动毫秒）。取最新那个：旧的是没退干净的孤儿，时间更早、不作数。 */
function liveMcpChild() {
  if (process.platform !== 'win32') return null;
  try {
    const script = 'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'"'
      + ' | Where-Object { $_.CommandLine -match \'mcp-snowluma-safe\' }'
      + ' | Sort-Object CreationDate -Descending | Select-Object -First 1'
      + ' | ForEach-Object { "$($_.ProcessId) " + [int64]($_.CreationDate.ToUniversalTime() - [datetime]\'1970-01-01\').TotalMilliseconds }';
    const out = execFileSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    const line = String(out).trim().split(/\r?\n/).filter(Boolean)[0] || '';
    const [pid, ms] = line.split(/\s+/).map(Number);
    if (pid > 0 && ms > 0) return { pid, startedAt: ms, via: 'mcp-child' };
  } catch { /* powershell 不在或被拦 → 退回旧判据 */ }
  return null;
}

const LOADABLE = /^(src\/[^/]+\.(?:js|mjs)|scripts\/[^/]+\.(?:js|mjs)|config\.json)$/;

function loadProbe(overrideFiles, candidates) {
  // 先按「改了这个文件要谁重启」分组，再按扩展名收。两层都要：分组那条是业务判据，
  // LOADABLE 那条只是防 assets/state 之类的噪音（两层任一放宽都会回到"每次报红"）。
  const all = (overrideFiles ?? (SINCE ? sinceFiles(SINCE) : uncommitted())).filter((f) => LOADABLE.test(f));
  const bridgeFiles = all.filter((f) => reloadOwner(f) === 'bridge');
  const dshFiles = all.filter((f) => reloadOwner(f) === 'dsh');
  const skipped = all.filter((f) => reloadOwner(f) === null);
  const files = [...bridgeFiles, ...dshFiles];

  // 2026-12-05：补上候选注入口。并发跑测试时，别的测试启动的 MCP 子进程命令行也含
  // mcp-snowluma-safe，会被 liveMcpChild() 误认成 DSH 的生产子进程，判据假绿。
  // 门禁/测试传 candidates:{bridge:[],dsh:[]} 即可隔离进程扫描；生产默认走真实扫描，行为不变。
  const cands = candidates?.bridge ?? bridgeCandidates();
  const res = loadedAfter(cands, bridgeFiles);
  // MCP server 拿 DSH 的启动时刻核，不拿桥接的：桥接重启换不掉 DSH 的子进程。
  const dshCands = dshFiles.length ? (candidates?.dsh ?? dshCandidates()) : [];
  const dshRes = loadedAfter(dshCands, dshFiles);

  const ok = res.ok && dshRes.ok;
  const how = (list) => (list.length ? `${list[0].via}${list[0].viaClock ? '（按启动行里的时钟推）' : ''}` : '无');
  const later = (r) => `${r.pid ? `pid=${r.pid}，` : ''}比最新的 ${r.newestFile} 晚 ${Math.round(((r.startedAt ?? 0) - (r.newestMtime ?? 0)) / 1000)}s 启动`;

  const parts = [];
  if (bridgeFiles.length) parts.push(res.ok ? `桥接${later(res)}｜依据：${how(cands)}` : `桥接启动早于 ${(res.stale || []).join('、')}`);
  if (dshFiles.length) {
    parts.push(dshRes.ok
      ? `DSH${later(dshRes)}（MCP server 随 DSH 换代码）｜依据：${how(dshCands)}`
      : `DSH 启动早于 ${(dshRes.stale || []).join('、')}`);
  }
  const why = [res, dshRes].map((r) => r.reason).filter(Boolean)[0];
  // 2026-12-03：FAIL 文案只列**真正过期**的那一方。原来把 ok 的 DSH 也用
  // later()（「晚 Ns 启动」=已加载）拼进红文案，读的人以为 DSH 也要重启，
  // 结果是白重启一次 DSH（在途回合被切）。ok 的一方单独标「已加载，无需动」。
  const staleParts = [];
  if (bridgeFiles.length && !res.ok) staleParts.push(`桥接启动早于 ${(res.stale || []).join('、')}`);
  if (dshFiles.length && !dshRes.ok) staleParts.push(`DSH 启动早于 ${(dshRes.stale || []).join('、')}`);
  const loadedParts = [];
  if (bridgeFiles.length && res.ok) loadedParts.push(`桥接${later(res)}（已加载）`);
  if (dshFiles.length && dshRes.ok) loadedParts.push(`DSH${later(dshRes)}（已加载，无需重启）`);

  return {
    id: 'loaded',
    ok,
    what: files.length
      ? `${files.length} 个改动文件（另有 ${skipped.length} 个 CLI 脚本不需要重启）是否已被对应进程加载`
      : (skipped.length ? `没有需要重启的改动（${skipped.length} 个 CLI 脚本改了即生效）` : '没有未进账的改动'),
    detail: ok
      ? (files.length ? parts.join('；') : '进程在跑')
      : `${why || '进程启动时间早于这些文件'}：${staleParts.join('；')} —— 改了没加载，跑的是旧代码${loadedParts.length ? `（${loadedParts.join('；')}）` : ''}`,
    pid: res.pid ?? dshRes.pid,
    startedAt: res.startedAt ?? dshRes.startedAt,
    // 给修法分流用：别再把「DSH 的 MCP 子进程没换代码」指成「重启桥接」。
    bridgeStale: bridgeFiles.length > 0 && !res.ok,
    dshStale: dshFiles.length > 0 && !dshRes.ok,
    skipped: skipped.length,
  };
}

export function liveCheck({ deps, files, candidates } = {}) {
  // 只核「代码/配置」类改动。assets、state、日志天天在变，拿它们当判据等于每次都报红。
  const items = [loadProbe(files, candidates), configProbe(), huaweiPatchProbe(), ...runProbes(deps)];
  return items;
}

// ── DSH 可达性：核对器一直没看的那一格（2026-11-22） ─────────────────────────
//
// 现场的教训（16:11~16:15）：`ops status` 打「DSH 未就绪」，可同一份日志里 16:13:08
// 刚补投成功、16:15:24 又写「DSH 已就绪」。桥接 checkDsh 每 5 秒用 `settings.describe`
// 探一次，DSH 冷启动头几十秒这个调用要 9s 甚至 30s 超时 → 结论在 ready/not-ready 之间抖。
// 而「上线核对：13 项全部在线」**没有任何一条看 DSH 可达性**，所以这几分钟对核对器隐形。
//
// 为什么不塞进上面的 behaviorProbes：
//   1. 那些是纯函数、同步、无副作用；这条走网络、异步、依赖外部进程。
//   2. DSH 挂了 / 在修 / 没开是**常态**。塞进去就会常年报红——
//      「天天报红的检查等于没有检查」，人学会无视红灯后，真出事也不看了。
// 所以：独立函数、自带短超时、默认 `optional` 语义（DSH 不可达时给 skipped 而不是红）。
// 想在 DSH 必须可用时严格拦（例如发消息前自检），传 `optional: false`。
export const DSH_TIMEOUT_MS = 8000;
const DSH_SLOW_MS = 3000;

/**
 * 三态判据：通 / 通但慢 / 不通。
 * 只分两态会把「9 秒才回来」和「根本不通」报成同一种颜色，人就没法据此决定是等还是修。
 */
export function judgeDshReach({ ok, ms = 0, mode = '', baseUrl = '', error = '', skipped = false }) {
  if (skipped) {
    return { ok: true, skipped: true, detail: `跳过：${error || 'DSH 不可达（optional 模式不算失败）'}` };
  }
  if (!ok) {
    return { ok: false, skipped: false, detail: `DSH 无法完成 settings.describe（${ms}ms）：${error || '未知原因'}` };
  }
  const slow = ms >= DSH_SLOW_MS;
  return {
    ok: true,
    skipped: false,
    warn: slow,
    detail: `${baseUrl || 'DSH'} 响应 ${ms}ms${mode ? `｜模式 ${mode}` : ''}${slow ? '｜偏慢（冷启动常见，持续慢要看 sessionController）' : ''}`,
  };
}

/** 真的去敲一次 DSH。返回 {ok, ms, error}，**永不抛**。 */
async function probeDsh({ settingsDescribe, timeoutMs }) {
  const t0 = Date.now();
  const call = settingsDescribe();
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(`超过自身上限 ${timeoutMs}ms 无响应`)), timeoutMs);
  });
  try {
    await Promise.race([call, timeout]);
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String(e?.message || e) };
  } finally {
    clearTimeout(timer);
    // 对方可能永远不 resolve（冷启动卡住）：这个 promise 的拒绝必须在当场吃掉，
    // 否则延迟到超时之后会变成 unhandledRejection，把核对器自己掀翻。
    if (typeof call?.catch === 'function') call.catch(() => {});
  }
}

/**
 * 核对 DSH 现在是否能应答 RPC。
 *
 * @param deps.settingsDescribe 注入实现（门禁用假实现，不依赖真 DSH）
 * @param deps.timeoutMs        自身上限，默认 DSH_TIMEOUT_MS。**必须自己掐断**——
 *                              上一轮的坑就是继承了 API 客户端的 30s 超时，探针比业务还慢。
 * @param deps.optional         true（默认）= DSH 不可达记 skipped（不算失败）；false = 记 FAIL
 */
export async function checkDshReachable(deps = {}) {
  const optional = deps.optional !== false;
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : DSH_TIMEOUT_MS;

  let settingsDescribe = deps.settingsDescribe;
  let cfg = {};
  if (!settingsDescribe) {
    // 懒加载：只在真跑时把 dsh-client 拉进来，门禁注入实现时完全不碰网络栈。
    try {
      cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    } catch { /* 读不到就按默认兜底，下面会如实报错 */ }
    const { NodeApiClient } = await import('../dsh/dsh-client.js');
    const api = new NodeApiClient(cfg?.dsh?.baseUrl, undefined, {
      token: cfg?.dsh?.authToken || undefined,
      header: cfg?.dsh?.authHeader,
      prefix: cfg?.dsh?.authPrefix,
      tokenExplicit: cfg?.dsh?.authTokenExplicit === true,
    });
    settingsDescribe = () => api.settings.describe({});
  }

  const res = await probeDsh({ settingsDescribe, timeoutMs });
  const j = judgeDshReach({ ...res, baseUrl: cfg?.dsh?.baseUrl || '' });
  // optional 模式下，连不上是「没核」而不是「核了没通过」——两者混在一起正是上一轮的盲区。
  if (!j.ok && optional) {
    return { id: 'dsh-reachable', ok: true, skipped: true, warn: true, what: 'DSH 可达性（optional，未核）', detail: `未核：${j.detail}` };
  }
  return { id: 'dsh-reachable', ok: j.ok, skipped: j.skipped === true, warn: j.warn, what: 'DSH 现在能不能应答 RPC', detail: j.detail };
}

export function summarize(items) {
  const fail = items.filter((i) => !i.ok);
  const code = fail.some((i) => i.id === 'loaded') ? 2 : fail.length ? 3 : 0;
  return { ok: fail.length === 0, fail, code };
}

export async function main() {
  const items = liveCheck();
  // `--dsh` 才把 DSH 可达性一起核，且在命令行里**严格**拦（这里是人主动问"DSH 通不通"，
  // 不是每次 status 都问，所以红灯不会变成日常噪音）。
  if (argv.includes('--dsh')) items.push(await checkDshReachable({ optional: false }));
  const { ok, fail, code } = summarize(items);
  if (JSON_OUT) {
    console.log(JSON.stringify({ at: new Date().toISOString(), ok, code, items }, null, 2));
    return process.exit(code);
  }
  console.log(`[live-check] ${new Date().toLocaleString('zh-CN')} ｜ ${ok ? '全部在线' : `${fail.length} 项不在线`}`);
  for (const it of items) {
    console.log(`  ${it.ok ? 'OK  ' : 'FAIL'} ${it.id.padEnd(24)} ${it.what}`);
    if (it.detail) console.log(`       ${it.detail}`);
    if (it.sample) console.log(`       ${it.sample}`);
    if (it.err) console.log(`       抛出：${it.err}`);
  }
  if (!ok) {
    console.log('');
    console.log('[live-check] 修法：');
    if (fail.some((i) => i.id === 'loaded' && i.bridgeStale)) console.log('  · 桥接没加载新代码 → node scripts/ops.mjs restart（等空闲，别硬杀）');
    if (fail.some((i) => i.id === 'loaded' && i.dshStale)) console.log('  · DSH 的 MCP server 还是旧代码 → node scripts/ops.mjs dsh-restart（MCP 子进程随 DSH 重启重建，重启桥接没用）');
    if (fail.some((i) => i.id === 'config')) console.log('  · 配置档位与约定不符 → 看上面一行给了什么值，改回 config.json');
    if (fail.some((i) => i.id === 'huawei-patch')) console.log('  · 华为插件补丁被升级覆盖 → node scripts/patch-huawei-connect-blacklist.mjs（DSH 重启会自动重打）');
    if (fail.some((i) => i.id.startsWith('block-') || i.id.startsWith('followup-') || i.id.startsWith('wake-'))) {
      console.log('  · 行为不符 → 代码不在线，或修复被回退了；别在这上面继续叠修改，先确认跑的是哪份代码');
    }
  }
  process.exit(code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
