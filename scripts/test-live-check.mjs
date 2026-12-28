// 「改动是否真的上线」核对器的门禁（2026-11-22）
//
// 门禁守的不是 liveCheck 自己，守的是**它有一天会静默失效**：
// 探针写错成永远 PASS、进程判据容差放过一切、配置读错路径返回空对象当通过。
// 所以每条都有「拿假数据喂 → 必须报 FAIL」的反向用例。
// 反向验证：node scripts/test-live-check.mjs --reverse（把判据退回宽松版，门禁必须红）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  loadedAfter, startedFromLog, runProbes, liveCheck, summarize, ROOT, needsBridgeReload,
  checkDshReachable, judgeDshReach, DSH_TIMEOUT_MS, reloadOwner,
} from '../src/live/live-check.mjs';
import { decideWake } from '../src/wake/wake-score.js';
import { buildFollowupPlan, FOLLOWUP_DEFAULTS } from '../src/followup-lib.js';

let pass = 0; let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}`); }
};
const GROUP = (n) => console.log(`\n【${n}】`);

const REVERSE = process.argv.includes('--reverse');
const NOW = 1_790_000_000_000;

// ── [1] 加载判据：进程启动时间 vs 文件 mtime ────────────────────────────
GROUP('加载判据：文件改过但进程更早启动 = 没加载');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'live-check-'));
const fA = path.join(tmp, 'a.js');
const fB = path.join(tmp, 'b.js');
fs.writeFileSync(fA, '// a\n');
fs.writeFileSync(fB, '// b\n');
const tA = fs.statSync(fA).mtimeMs;
fs.writeFileSync(fB, '// b v2\n');
const tB = fs.statSync(fB).mtimeMs;

ok(loadedAfter([{ pid: 1, startedAt: tB + 60_000 }], [fA, fB]).ok === true,
  '进程在两份文件之后启动 → 视为已加载');

const stale = loadedAfter([{ pid: 1, startedAt: tA - 10_000 }], [fA, fB]);
ok(stale.ok === false, '进程早于 b.js 的修改 → 判为没加载');
ok(stale.stale.includes(fB), '准确地指出是 b.js 没进账（不是笼统说"有改动"）');

ok(loadedAfter([], [fA]).ok === false, '进程一个都没有 → 不装作通过');
ok(loadedAfter([], [fA]).missing.includes(fA), '并说明是"进程未运行"那一类');

ok(loadedAfter([{ pid: 1, startedAt: tA + 1000 }], [fA]).ok === true, '1 秒内的钟差留在余量里（不误报）');
ok(loadedAfter([{ pid: 1, startedAt: tA - 4000 }], [fA]).ok === true, '4 秒内仍算已加载（写盘有延迟）');
ok(loadedAfter([{ pid: 1, startedAt: tA - 60_000 }], [fA]).ok === false, '差一分钟就是没加载（余量不能放大到失去意义）');

ok(loadedAfter([{ pid: 1, startedAt: NOW }], []).ok === true, '没有改动文件时不当成故障');
ok(loadedAfter([{ pid: 1, startedAt: NOW }], [path.join(tmp, '不存在.js')]).ok === true,
  '文件不存在（比如已被改名/删掉）不误报成"没加载"');

// ── [2] 日志兜底判据 ────────────────────────────────────────────────
GROUP('日志兜底：只认真实的启动行，认不出来就说不知道');

ok(startedFromLog('') === null, '空日志 → null（不猜）');
ok(startedFromLog('13:49 [wake-score] idleMessage 分=4') === null, '只有业务日志、没有启动行 → null');
const hit = startedFromLog('[bridge] 已启动 v2 模式=auto pid=26756\n[bridge] 已启动 pid=2900\n');
ok(hit && hit.pid === 2900, '老格式（带 pid）取最后一次启动');

// 真实格式回归（2026-11-22 现场翻车的那条）：
// state/bridge-stdout.log 里写的是 `14:27:19 [bridge] 桥接已启动。按 Ctrl+C 退出。`
// ——没有「已启动」紧跟方括号，也完全没有 pid。上一版正则一条都匹配不上，
// 兜底判据恒为空，于是「进程明明加载了」被报成「没加载」。
const REAL_LINE = '14:25:09 [bridge] 桥接已启动。按 Ctrl+C 退出。\n14:27:19 [bridge] 桥接已启动。按 Ctrl+C 退出。\n';
const realHit = startedFromLog(REAL_LINE, new Date('2026-11-22T14:40:00').getTime());
ok(realHit !== null, '真实日志格式（不带 pid）必须认得出来');
ok(realHit && realHit.startedAt === new Date('2026-11-22T14:27:19').getTime(),
  '时间从行首 HH:MM:SS 还原成绝对时间（取最后一次，不是第一次）');
ok(realHit && realHit.pid === null, '没有 pid 就老实说 null，不编');
const rollover = startedFromLog('23:58:10 [bridge] 桥接已启动。按 Ctrl+C 退出。', new Date('2026-11-23T00:05:00').getTime());
ok(rollover && new Date(rollover.startedAt).getDate() === 22, '跨零点：行首时间比现在晚 → 认成昨天的（不认成明天）');

// ── [3] 行为探针：真模块必须全部通过 ───────────────────────────────────
GROUP('行为探针：刚修的两处缺陷必须在位');

const probes = runProbes();
ok(probes.length >= 10, `探针数量 ${probes.length} 条（>=10）`);
const bad = probes.filter((p) => !p.ok);
ok(bad.length === 0, `全部通过${bad.length ? `｜挂了：${bad.map((b) => `${b.id}(${b.sample || b.err})`).join('、')}` : ''}`);
ok(probes.every((p) => p.sample), '每条探针都带可真伪的读数（不是只看 true/false）');

if (REVERSE) {
  // 反向验证：喂一份「修复前」的实现，探针必须亮红
  const oldDecide = (args) => ({ ...decideWake({ ...args, config: {} }), mode: 'block', blockedBy: [] });
  const oldPlan = (args) => {
    const r = buildFollowupPlan(args);
    return { ...r, viable: args?.state?.wakeConfig?.mode === 'diving' || (r.viable && !args?.state?.mute) };
  };
  const rev = runProbes({ decideWake: oldDecide, buildFollowupPlan: oldPlan });
  const revBad = rev.filter((p) => !p.ok).map((p) => p.id);
  console.log(`\n[reverse] 喂入修复前实现后挂掉 ${revBad.length} 条：${revBad.join('、')}`);
  ok(revBad.includes('block-conflict'), '[reverse] 修复前不拦吵架 → block-conflict 必须红');
  ok(revBad.includes('block-night'), '[reverse] 修复前不拦深夜 → block-night 必须红');
  ok(revBad.includes('followup-mute-active'), '[reverse] 修复前把"静音"判成能开口 → followup-mute-active 必须红');
}

// ── [4] 汇总判据：exit code 必须能区分「没加载」和「行为不符」──
GROUP('汇总判据：两类故障要能分开定位');

const loadFail = summarize([{ id: 'loaded', ok: false }, { id: 'block-night', ok: true }]);
ok(loadFail.code === 2 && loadFail.ok === false, '只是进程没加载 → exit 2');
const behavFail = summarize([{ id: 'loaded', ok: true }, { id: 'block-night', ok: false }]);
ok(behavFail.code === 3, '加载了但行为不符 → exit 3（换修法，不是重启）');
ok(summarize([{ id: 'loaded', ok: true }, { id: 'block-night', ok: true }]).code === 0, '全在线 → exit 0');

// ── [4b] 文件范围：只核会让行为改变的文件 ─────────────────────────────
GROUP('文件范围：资产/日志/临时文件不许算成「改了没加载」');
{
  // 造两个时间点：进程早于全部文件启动，如果范围判断错了就会报红
  const a = path.join(ROOT, 'src', 'tmp-probe-range.js');
  const b = path.join(ROOT, 'assets', 'tmp-probe-range.png');
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.writeFileSync(a, '// probe\n');
  fs.writeFileSync(b, 'x');
  try {
    const onlyCode = liveCheck({ files: ['src/tmp-probe-range.js'] });
    const onlyAsset = liveCheck({ files: ['assets/tmp-probe-range.png'] });
    ok(onlyAsset.find((i) => i.id === 'loaded').ok === true,
      'assets 下的改动不进加载判据（天天在变，报红等于没检查）');
    ok(onlyCode.find((i) => i.id === 'loaded').ok === false,
      'src/*.js 的改动必须进判据（进程更早启动就报红）');
  } finally {
    fs.rmSync(a, { force: true });
    fs.rmSync(b, { force: true });
  }
}

GROUP('归因：MCP server 归 DSH，不归桥接（2026-11-24 20:37 现场）');
{
  // 现场：src/mcp-snowluma-safe.js 改了，探针报红并说「ops.mjs restart」。
  // 但它是 DSH 的 MCP 客户端 spawn 的子进程，重启桥接**换不掉它**——照做一遍红还在。
  ok(reloadOwner('src/mcp/mcp-snowluma-safe.js') === 'dsh',
    'MCP server 归 DSH（桥接重启换不掉 DSH 的子进程）');
  ok(needsBridgeReload('src/mcp/mcp-snowluma-safe.js') === false,
    '所以它不该被算进"桥接要重启"');
  ok(reloadOwner('src/bridge.js') === 'bridge', '被 import 的运行时模块归桥接');
  ok(reloadOwner('scripts/ops.mjs') === null, 'CLI 改了即生效，谁都不用重启');

  // 阳性对照：造一个 src/mcp-*.js，必须进 DSH 那一格并判红（不能静默跳过）。
  const f = path.join(ROOT, 'src', 'mcp-tmp-probe.js');
  fs.writeFileSync(f, '// probe\n');
  try {
    // 候选进程显式注入空数组：并发测试起的子进程命令行也含 mcp-snowluma-safe，
    // 会被 liveMcpChild() 误认成 DSH 子进程导致假绿。这里要验的是判据本身，隔离进程扫描。
    const it = liveCheck({
      files: ['src/mcp-tmp-probe.js'],
      candidates: { bridge: [], dsh: [] }
    }).find((i) => i.id === 'loaded');
    ok(it.ok === false, 'MCP 文件改了没重启 DSH → 必须报红（不许静默跳过）');
    ok(it.dshStale === true && it.bridgeStale === false, '红要落在 DSH 那一格，别指错人');
    ok(/DSH/.test(it.detail || ''), '说明里要点名 DSH，否则人还是会去重启桥接');
  } finally {
    fs.rmSync(f, { force: true });
  }
}

// ── [5] 谁真的需要重启才生效 ────────────────────────────────────────
// 实跑时踩到的假警报（2026-11-22 15:38）：改过 live-check.mjs / ops.mjs / 两个 test-*.mjs，
// loaded 探针报「6 个文件改了没加载，跑的是旧代码」。可这些是**命令行脚本**，
// 每次 `node xxx.mjs` 现读现跑，根本不存在"加载了旧版本"这回事——
// 只有**被桥接 import 的 src/*.js** 才需要重启才换血。判据不收窄，这个探针会常年报红，
// 而常年报红的检查等于没有检查（F.3 同一条）。
GROUP('只核"真的要被桥接加载"的文件');

ok(needsBridgeReload('src/bridge.js') === true, 'src/bridge.js 需要重启（被 import 的运行时模块）');
ok(needsBridgeReload('src/wake/wake-score.js') === true, 'src/wake/wake-score.js 需要重启');
ok(needsBridgeReload('config.json') === true, 'config.json 需要重载（配置改了不重载等于没改）');
ok(needsBridgeReload('src/live/live-check.mjs') === false, 'src/live/live-check.mjs 不需要（没人 import 它，是 CLI）');
ok(needsBridgeReload('src/identity/identity-group-image-lib.js') === true,
  '二级目录的运行时模块要算（2026-12-26 前只认 src/*.js 一层，这类模块改了静默不提示重启）');
ok(needsBridgeReload('src/a/b/c.js') === true,
  '任意层级的 .js 都算（递归兜底，新搬家进子目录的模块不用再手加名单）');
ok(needsBridgeReload('src/memory/memory-domain.js') === true,
  'src/memory/memory-domain.js 要算（二级目录运行时模块，递归兜底覆盖）');
ok(needsBridgeReload('src/social/social-media-domain.js') === true,
  'src/social/social-media-domain.js 要算（同上，防有人把兜底退回一层）');
ok(needsBridgeReload('src/anything.mjs') === false, 'src 下的 .mjs 不算（都是 CLI，跑一次读一次）');
ok(needsBridgeReload('scripts/ops.mjs') === false, 'scripts/ops.mjs 不需要（跑一次读一次）');
ok(needsBridgeReload('scripts/test-live-check.mjs') === false, '测试脚本不需要（更不该算进上线核对）');
ok(needsBridgeReload('scripts/live-check.mjs') === false, '转发入口不需要');

{
  // 反向验证钩子：把判据退回「所有 src/scripts 都算」
  const wide = (f) => /^(src\/[^/]+\.(?:js|mjs)|scripts\/[^/]+\.(?:js|mjs)|config\.json)$/.test(f);
  if (REVERSE) {
    ok(wide('scripts/ops.mjs') === false || needsBridgeReload('scripts/ops.mjs') === true,
      '[reverse] 旧判据把 ops.mjs 也算进要重启 → 门禁必须红');
  }
  const stillNeed = ['src/bridge.js', 'src/wake/wake-score.js', 'src/followup-lib.js', 'config.json'].filter((f) => !needsBridgeReload(f));
  ok(stillNeed.length === 0, '真正的运行时文件一个都不许漏');
}

// ── [6] DSH 可达性：核对器一直没看的那一格 ───────────────────────────
// 为什么要单独一节（2026-11-22 16:11 现场）：
// 那会儿 `ops status` 打的是「DSH 未就绪」，而同一份日志里 16:13:08 刚补投成功 2 条、
// 16:15:24 又写着「DSH 已就绪」，下一分钟又被判不可用。原因是 checkDsh 每 5 秒用
// `settings.describe` 探一次，DSH 冷启动头几十秒这个调用会 30s 超时 → 结论在 ready /
// not-ready 之间抖。而「上线核对：13 项全部在线」**没有一条探针看 DSH 可达性**，
// 于是这几分钟的抖动对核对器完全隐形——最危险的那种：全绿，但链路的对端是黑的。
GROUP('DSH 可达性：不许对端是黑的还说全绿');

ok(typeof DSH_TIMEOUT_MS === 'number' && DSH_TIMEOUT_MS > 0, `探针自带超时上限 ${DSH_TIMEOUT_MS}ms（不能在冷启动时把自己挂死）`);

// 判据本身必须能分三态：通 / 通但慢 / 不通。
// 只分两态就会把「9 秒才回来」和「根本不通」报成同一种颜色，人就没法据此决定是等还是修。
const jOk = judgeDshReach({ ok: true, ms: 200, mode: 'reserved2', baseUrl: 'http://127.0.0.1:51330' });
ok(jOk.ok === true && jOk.warn !== true, '快速返回 → OK（不告警）');

const jSlow = judgeDshReach({ ok: true, ms: 9000, mode: 'reserved2', baseUrl: 'http://127.0.0.1:51330' });
ok(jSlow.ok === true && jSlow.warn === true, '通了但很慢 → OK + 告警（不误判成故障，也不当没事）');
ok(String(jSlow.detail).includes('9000'), '慢的那条要把毫秒数写出来（否则"慢"是没法追的）');

const jDead = judgeDshReach({ ok: false, ms: DSH_TIMEOUT_MS, error: 'The operation was aborted due to timeout' });
ok(jDead.ok === false, '超时 / 不通 → FAIL');
ok(String(jDead.detail).length > 0 && String(jDead.detail).includes('无法完成'), '不通时要说清是哪一种不通，而不是只丢一个 false');

// 注入式核对：给什么就报什么，不偷看真 DSH（门禁要能在 DSH 关着的时候也跑）。
const fakeOk = await checkDshReachable({ settingsDescribe: async () => ({}) });
ok(fakeOk.id === 'dsh-reachable' && fakeOk.ok === true, '注入实现能通 → dsh-reachable OK');

// 注意：这两条要 `optional:false`——默认语义是「DSH 不可达算没核」，那是给门禁用的；
// 要验证「探针本身会不会放水」，必须切到严格模式，否则测的是默认兜底而不是判据。
const fakeDead = await checkDshReachable({
  settingsDescribe: () => new Promise((_, rej) => setTimeout(() => rej(new Error('The operation was aborted due to timeout')), 5)),
  timeoutMs: 300,
  optional: false,
});
ok(fakeDead.ok === false, '注入实现不通 + 严格模式 → dsh-reachable FAIL（不因为自己在核对器里就放水）');

// **这条是给探针自己上的闸**：核对器探针不能被桥接的 API 客户端拖死。
// 上一轮的教训是「探针跑一次 30 秒」，加进 ops status 之后整个 status 变得没人愿意等。
const t0 = Date.now();
const hang = await checkDshReachable({
  settingsDescribe: () => new Promise(() => {}), // 永远不 resolve，模拟 DSH 冷启动卡住
  timeoutMs: 200,
  optional: false,
});
const hung = Date.now() - t0;
ok(hang.ok === false, '对方永远不回应 → FAIL（不是永远挂着）');
ok(hung < 2000, `必须自己掐断（实测 ${hung}ms），不能继承对方的 30s 超时`);

// 真跑一次：结果必须带着完整判据字段，且**任何情况下都不许抛**。
// 注意用 `optional` 模式——门禁要在 DSH 关着的时候也能跑通，否则「改代码时 DSH 恰好在修」
// 就会让整条门禁变红，人会以为是自己改坏了。
let realDsh = null;
try {
  realDsh = await checkDshReachable({ optional: true });
  ok(realDsh.id === 'dsh-reachable', 'id 固定，控制台按 id 取');
  ok(typeof realDsh.ok === 'boolean', '一定给 boolean 判据（哪怕 DSH 关着）');
  ok(typeof realDsh.skipped === 'boolean', '要能区分「核了没通」和「没核」——两者混在一起就是上一轮的盲区');
  ok(realDsh.skipped ? realDsh.ok === true : true, `真跑：${realDsh.skipped ? 'DSH 关着 → 跳过（不算红）' : (realDsh.ok ? '通' : '不通')}｜${String(realDsh.detail).slice(0, 70)}`);
} catch (e) {
  ok(false, `真跑不许抛：${e?.message || e}`);
}

// ── [7] 端到端：真跑一次，不允许自己抛 ──────────────────────────────
GROUP('端到端');
let live = null;
try {
  live = liveCheck();
  ok(Array.isArray(live) && live.length >= 12, `真跑一次产出 ${live?.length} 项（不抛）`);
  ok(live.every((i) => typeof i.ok === 'boolean'), '每项都有 boolean 判据');
  ok(live.some((i) => i.id === 'config'), '包含配置档位核对（声明了却没读到的那类分叉）');
  // DSH 可达性是异步的，不能塞进同步的 liveCheck，否则 DSH 一关核对器就常年报红。
  ok(!live.some((i) => i.id === 'dsh-reachable'), 'DSH 可达性不进同步 liveCheck（red-by-default 会被学会无视）');
} catch (e) {
  ok(false, `真跑一次不能抛：${e?.message || e}`);
}

const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'live-check.mjs'), '--json'], { cwd: ROOT, encoding: 'utf8' });
let parsed = null;
try { parsed = JSON.parse(String(cli.stdout || '')); } catch { /* 下面判 */ }
ok(parsed && Array.isArray(parsed.items), '--json 输出可被机器解析（控制台要用）');
ok(parsed && typeof parsed.code === 'number', '--json 带 exit code，脚本能据此分支');

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
