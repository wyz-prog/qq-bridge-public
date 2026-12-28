#!/usr/bin/env node
/**
 * task-lease.mjs — 任务级租约（跨工具调用持有，专治两个 agent 抢同一个文件）
 *
 * 为什么需要（2026-12-12）：
 *   coord 的 hook 租约「单次工具调用占用、调用完立刻归还」，只防同一毫秒的并发写；
 *   而踩踏现场是「一个会话在半小时里连续改同一批文件」——每次工具调用之间租约是空的，
 *   另一个会话（豆包沙箱，未接 hook）随时插进来改。要用租约覆盖整个任务窗口，就得让
 *   「申请一次 → 一直持有 → 收工释放」，并在持有期间持续心跳（coord 里 heartbeatAt
 *   超 5 分钟即判僵尸自动放行，所以心跳间隔必须远小于 5 分钟）。
 *
 *   verify.mjs 的租约步读的就是 coord 台账；本工具产出的租约和 hook 租约同源同格式，
 *   所以豆包跑 verify 时会看到「本仓库有会话占着文件」的提醒——这是目前唯一能触达
 *   未接 hook 那一方的握手通道（见 verify.mjs steps 'lease'）。
 *
 * 安全边界：
 *   · 只经 coord.js 读写台账，不自己改 leases.json（coord 有写锁 + 僵尸自愈）。
 *   · acquire 冲突时直接退出 2，绝不强行抢占——占不到就停下来问用户由谁改。
 *   · 心跳是独立子进程，PID 落 state 文件；release 必停心跳，避免租约"续命"变僵尸锁。
 *   · 会话崩溃时心跳进程仍在，但 coord 的 TTL / APP_PID / 会话心跳三层判活会兜底失效。
 *
 * 用法：
 *   node scripts/task-lease.mjs status
 *   node scripts/task-lease.mjs board     # 跨会话任务板：谁在做什么、占哪些文件、有无撞车
 *   node scripts/task-lease.mjs check   <file...>
 *   node scripts/task-lease.mjs guard   <file...> -d "说明" [--ttl 45] [--mode ix|x]   # check→acquire，推荐
 *   node scripts/task-lease.mjs acquire <file...> -d "说明" [--ttl 45] [--mode ix|x]
 *   node scripts/task-lease.mjs release [<file...> | --all]
 *   node scripts/task-lease.mjs --heartbeat <file...>   # 内部用：心跳子进程入口
 */
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { emitSpan } from './otel-span.mjs';
import { resolveSession, touchSession } from './session-identity.mjs';
import { pruneLeases } from './lease-prune.mjs';

const COORD = process.env.COORD_CLI || path.join(os.homedir(), '.workbuddy', 'coord', 'coord.js');
const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:')));
// 心跳袋/运行态目录：默认 ROOT/state；测试用 TASK_LEASE_STATE_DIR 指到临时目录。
// 不加这层，board 那组测试会和「正在跑的真实会话」共用一个台账 —— 随机报撞车（实测 26P/1F 偶发），
// 把「多会话互斥坏了」冤枉成被告，而真相是测试在读别人的心跳袋。
const hbDirPath = () => process.env.TASK_LEASE_STATE_DIR || path.resolve(ROOT, 'state');
const SELF_SCRIPT = new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:');
// 会话标识（2026-12-12 修）：同名工作区（两个会话都叫 qq-bridge）下，release --all 曾一次放掉
// 对方 10 条租约——coord 的 release 支持按 sid 精确清，所以这里能拿到 sid 就一路带上。
const SID = String(process.env.COORD_SID || process.env.TRAE_SESSION_ID || process.env.CLAUDE_SESSION_ID || process.env.CODEBUDDY_SESSION_ID || '').trim();
// 工作区标识：与 coord.js currentWorkspace() 同源，用来给心跳文件分袋。
// 多会话共用本工具时，心跳文件必须按会话分开，否则 A 的 release 会杀掉 B 的心跳。
// 2026-12-12：有 sid 时把 sid 拼进文件名——同名工作区不再共用一个心跳袋。
function workspaceId() {
  if (process.env.COORD_WS) return process.env.COORD_WS;
  const proj = process.env.CODEBUDDY_PROJECT_DIR || process.env.WORKBUDDY_PROJECT_DIR;
  if (proj) { const b = path.basename(proj.replace(/[\\/]+$/, '')); if (b) return b; }
  if (process.env.WORKBUDDY_WORKSPACE) return process.env.WORKBUDDY_WORKSPACE;
  return path.basename(ROOT) || 'unknown-ws';
}
const WS = workspaceId();
// 会话身份（2026-12-12 v2）：环境变量 sid → 本地"进程祖先锚点"会话 → 新建。
// 为什么不能只等宿主注入：社区实测（claude-agent-sync）"没有 sid 时所有会话看起来像一个 agent"，
// 我们两个会话同名 qq-bridge 就是同构问题。锚点 = 祖父进程 pid + 启动时间（防 PID 复用）。
let _ident;                                     // 懒解析：status 等命令不必付进程查询的代价
function ident() {
  if (_ident === undefined) _ident = resolveSession({ root: ROOT, ws: WS, sidHint: SID }).sid || '';
  return _ident;
}
const HB_KEY = () => (ident() ? String(ident()).slice(0, 40) : WS).replace(/[^\w-]/g, '_');
// 2026-12-22：袋子按「sid + 本次文件集合」分，不再只按 sid。
// 现场：同一个 sid（loc-57432-…）下同时有两个任务在跑（本会话 + 隔壁 ADR 修复），
// 后起的 guard 调 stopHeartbeat 读同一个袋、杀掉先起的心跳进程并覆盖袋子 ——
// 表现就是「心跳配了却不续」、提交时被租约闸拦。同一任务重复 guard 仍命中同一个袋。
const filesSuffix = (files) => {
  const list = (Array.isArray(files) ? files : []).map((f) => path.resolve(String(f)).toLowerCase()).sort();
  if (!list.length) return '';
  return '-' + crypto.createHash('sha1').update(list.join('|')).digest('hex').slice(0, 8);
};
const hbFile = (files) => path.join(hbDirPath(), `task-lease-hb-${HB_KEY()}${filesSuffix(files)}.json`);
const HB_INTERVAL_MS = 60_000;       // 1 分钟，远小于 coord 的 PROBE_GRACE_MIN=5 分钟
// 协同事件流：与 coord 的 events.log 同一份，同一行格式（时间 | 会话 | 内容），只追加不改写。
// 为什么单独埋点而不改 coord：coord 是跨工作区共享基建，改它影响所有人；追加一行风险为零。
const EVENTS = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');

/** 当前 trace：环境变量优先，其次 state/.trace-current（由 trace.mjs new 写入）。 */
function currentTrace() {
  if (process.env.TRACE_ID) return process.env.TRACE_ID;
  try { return fs.readFileSync(path.join(hbDirPath(), '.trace-current'), 'utf8').trim(); } catch { return ''; }
}

/** 客户端指纹：MCP server 在握手时把 clientInfo 写进来，事件里带 client= 才能区分"谁在调"。
 *  2026-12-12 加这个是因为：ws 名是调用方随手起的，任何进程都能自称 doubao-mcp ——
 *  实测我自己的 test-mcp-lease 就在 doubao-mcp 这个 ws 下留过 3 条事件，差点被当成豆包真调用。 */
const CLIENT = String(process.env.COORD_CLIENT || '').trim().slice(0, 48);

/** 追加一条协同事件。fail-open：日志写不进去绝不能挡住租约本身。 */
function logEvent(text) {
  try {
    fs.mkdirSync(path.dirname(EVENTS), { recursive: true });
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
    const tid = currentTrace();
    const by = CLIENT ? ` client=${CLIENT}` : '';
    fs.appendFileSync(EVENTS, `${ts} | ${WS} | [任务租约]${tid ? ` trace=${tid}` : ''}${by} ${text}\n`);
  } catch { /* 事件流是旁证，不是判据 */ }
}

/** 工具调用也要是标准 span（N21）：OTel GenAI 把 execute_tool 当一等 span。
 *  这里把租约动作写成 `[otel]` 行（gen_ai.* 属性 + 父子可串），文本事件行保留不动。
 *  fail-open：span 写不进去不挡锁。 */
function logSpan(action, status = 'ok', extra = {}) {
  try {
    emitSpan({
      name: 'execute_tool:task-lease',
      kind: 'INTERNAL',
      status,
      ws: WS,
      attrs: {
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': 'task-lease',
        'lease.action': action,
        ...extra,
      },
    });
  } catch { /* 旁证 */ }
}

function coordRaw(args) {
  return spawnSync(process.execPath, [COORD, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, NO_COLOR: '1' },
  });
}
function coord(args) {
  // 有身份就一路带上：acquire 时台账记 sid，release/heartbeat 才能精确到"本会话"。
  const sid = ident();
  const full = sid && !args.includes('--sid') ? [...args, '--sid', sid] : args;
  return coordRaw(full);
}
/** 台账里的 desc 带上 #sid=…：别人 prune 时能顺着 desc 找到会话记录判活，不靠人肉 --owner。 */
function tagDesc(desc) {
  const sid = ident();
  if (!sid || String(desc).includes('#sid=')) return desc || '';
  return `${desc || ''} #sid=${sid}`.trim();
}
function parseFlags(argv) {
  const files = []; let desc = ''; let ttl = '45'; let all = false; let owner = ''; let sidArg = ''; let mode = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-d' || a === '--desc') desc = argv[++i] || '';
    else if (a === '--ttl') ttl = argv[++i] || '45';
    // 2026-12-21 MGL：--mode 必须透传给 coord 的 check 与 acquire。
    // 只传给 acquire 不传 check 的话，check 会按默认 X 去比，别人的目录 IX 会被误判成冲突。
    else if (a === '--mode') mode = argv[++i] || '';
    else if (a === '--all' || a === '--force-all') all = true;
    else if (a === '--owner') owner = argv[++i] || '';
    else if (a === '--sid') sidArg = argv[++i] || '';
    else if (!a.startsWith('-')) files.push(a);
  }
  return { files, desc, ttl, all, owner, sidArg, mode };
}
function readHb(files) {
  try { return JSON.parse(fs.readFileSync(hbFile(files), 'utf8')); } catch { return null; }
}
function writeHb(obj, files) {
  fs.mkdirSync(path.dirname(hbFile(files)), { recursive: true });
  fs.writeFileSync(hbFile(files), JSON.stringify(obj, null, 2));
}
/** 心跳袋集合：指定 files 时只这一份；不给 files（release --all）时扫本会话名下全部袋。
 *  2026-12-22 审查补（task-lease.mjs:63）：分袋后 release --all 的后缀为空，只按 hbFile([]) 找会漏掉
 *  guard 写的袋 —— 心跳停不掉，已释放的租约被下一拍续回来，分袋本身成了新的断裂面。 */
function hbBags(files) {
  const one = hbFile(files);
  if (Array.isArray(files) && files.length) return [one];
  const dir = path.join(hbDirPath());
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return fs.existsSync(one) ? [one] : []; }
  const prefix = `task-lease-hb-${HB_KEY()}`;
  return names.filter((n) => n.startsWith(prefix) && n.endsWith('.json') && !/\.daemon\.json$/.test(n)).map((n) => path.join(dir, n));
}
/** 停掉上一次的心跳子进程（幂等）：只杀记录在案的 PID，且校验命令行含 --heartbeat 标记。
 *  2026-12-23 心跳合并后：袋里 pid 可能是**会话守护**的 pid，守护归整个会话所有、
 *  不能因为释放一个任务就杀；只有老式单任务 `--heartbeat` 进程才杀。袋子本身总是删。 */
function stopHeartbeat(files) {
  for (const bag of hbBags(files)) {
    let hb = null;
    try { hb = JSON.parse(fs.readFileSync(bag, 'utf8')); } catch { /* 半成品袋也照删 */ }
    if (hb && hb.pid) {
      try {
        const r = spawnSync(EXE('powershell'), ['-NoProfile', '-Command',
          `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${hb.pid}" -ErrorAction SilentlyContinue; if($p -and $p.CommandLine -match 'task-lease.mjs'){ if($p.CommandLine -match '--heartbeat-daemon'){'skip'} elseif($p.CommandLine -match '--heartbeat'){Stop-Process -Id ${hb.pid} -Force; 'killed'} else {'skip'} } else {'skip'}`],
          { encoding: 'utf8', windowsHide: true });
        process.stdout.write('心跳进程: ' + (r.stdout || '').trim() + '\n');
      } catch { /* fail-open */ }
    }
    try { fs.unlinkSync(bag); } catch { /* ignore */ }
  }
}
/**
 * 回收僵尸心跳文件（state/task-lease-hb-*.json）。
 * 为什么要有：心跳子进程是 detached 的，会话被 kill / 机器重启 / 没走 release 时，
 * 子进程没了但 hb 文件留在 state 里，人肉看「谁在跑」会被这些死文件带偏（12-15 实测积了 17 个，最老 52 小时）。
 * 口径照抄社区（不是自己拍脑袋）：
 *   · fs-safe 的 shouldReclaim：用 owner 的 pid 是否存活判断，**默认 fail-closed**，判不准就不删；
 *   · Gitaly 的 StaleLocksCleanup：housekeeping 里带 grace period 批量清，best-effort，失败只 warn；
 *   · py-filelock 的 SoftFileLease：租约过期可被接管，阈值要大于预期暂停（这里 grace 默认 2 分钟 = 2 个心跳周期）。
 * 误杀比晚清贵：只认「pid 明确不存活」这一条判据，pid 被复用那种情况宁可留着。
 */
function reapStaleHb({ dry = false, graceMin = 2 } = {}) {
  const dir = path.join(hbDirPath());
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^task-lease-hb-.*\.json$/.test(f)); } catch { return { scanned: 0, reaped: [], kept: 0 }; }
  const now = Date.now();
  const reaped = [];
  let kept = 0;
  for (const f of names) {
    const full = path.join(dir, f);
    let st; try { st = fs.statSync(full); } catch { continue; }
    if (now - st.mtimeMs < graceMin * 60000) { kept++; continue; }   // grace：可能刚拉起
    let hb = null; try { hb = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { hb = null; }
    const pid = Number(hb && hb.pid);
    if (!pid) { /* 解析不出 pid = 半成品文件，按未变化删除 */ }
    else {
      let alive = true;
      try { process.kill(pid, 0); } catch (e) { alive = e && e.code === 'EPERM'; }   // ESRCH=死了；EPERM=别人的进程，算活
      if (alive) { kept++; continue; }
    }
    const ageMin = Math.round((now - st.mtimeMs) / 60000);
    const rec = { file: f, pid: pid || 0, ageMin, desc: (hb && hb.desc || '').slice(0, 40) };
    if (dry) { reaped.push({ ...rec, action: 'would-remove' }); continue; }
    // 先 rename 再删：两个回收者同时动手时只有一个能 rename 成功，避免「检查后被别人替换」的竞删
    const tmp = full + '.reap-' + process.pid + '-' + now;
    try { fs.renameSync(full, tmp); } catch { kept++; continue; }
    try { fs.unlinkSync(tmp); } catch { /* 留 .reap-* 也只是垃圾，不挡事 */ }
    reaped.push({ ...rec, action: 'removed' });
  }
  if (reaped.length) {
    const line = `reap hb ${dry ? '(dry)' : ''} removed=${reaped.length} kept=${kept}: ` +
      reaped.map((r) => `${r.file}(pid ${r.pid || '-'}, ${r.ageMin}min)`).join(', ');
    try { logEvent(line); } catch { /* 记账失败不影响主流程 */ }
  }
  return { scanned: names.length, reaped, kept };
}

/* ── 会话级心跳守护（2026-12-23 心跳进程合并）─────────────────────────────
 * 旧实现：每 guard 一次起一个 detached 子进程（一任务一进程、一进程一个 60s 定时器），
 * 任务一多就是一堆常驻进程，release --all 还得挨个杀。
 * 现在：每个会话一个守护（按 sid 落 state/task-lease-hb-<KEY>.daemon.json），每拍把所有
 * 本会话袋子的 files 合并成**一次** coord heartbeat；续租仍带 files 逐份 compare-and-renew，
 * 不按 sid 一刀切（那会让死租约永不僵尸）。社区同构：k8s lease controller 单循环续所有
 * Lease 对象，但每个对象各有 renewTime。
 * 兼容：老式 `--heartbeat` 单任务进程仍可运行，stopHeartbeat 照旧杀它。
 * 不常驻：袋子空了守护下一拍自行退出；release 清空本会话袋子时立刻停掉。
 */
const DAEMON_RE = /--heartbeat-daemon/;
function daemonFile() { return path.join(hbDirPath(), `task-lease-hb-${HB_KEY()}.daemon.json`); }
function readDaemon() { try { return JSON.parse(fs.readFileSync(daemonFile(), 'utf8')); } catch { return null; } }
function writeDaemon(obj) { fs.mkdirSync(path.join(hbDirPath()), { recursive: true }); fs.writeFileSync(daemonFile(), JSON.stringify(obj, null, 2)); }
/** 读某个 pid 的完整命令行，用来确认「这个 pid 到底是不是我们的心跳进程」（防 pid 复用）。 */
function pidCmdline(pid) {
  try {
    const r = spawnSync(EXE('powershell'), ['-NoProfile', '-Command',
      `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" -ErrorAction SilentlyContinue; if($p){$p.CommandLine} else {''}`],
      { encoding: 'utf8', windowsHide: true });
    return String(r.stdout || '').trim();
  } catch { return ''; }
}
function daemonAlive() {
  const d = readDaemon();
  if (!d || !Number(d.pid)) return false;
  try { process.kill(Number(d.pid), 0); } catch (e) { if (!(e && e.code === 'EPERM')) return false; }
  return DAEMON_RE.test(pidCmdline(d.pid));
}
/** 幂等拉起：已活就复用，不重复起。 */
function ensureDaemon() {
  const d = readDaemon();
  if (daemonAlive()) return { pid: Number(d.pid), started: false };
  const child = spawn(process.execPath, [SELF_SCRIPT, '--heartbeat-daemon'],
    { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
      env: { ...process.env, COORD_WS: WS, COORD_HB_MAX_MIN: String(process.env.COORD_HB_MAX_MIN || 45), ...(ident() ? { COORD_SID: ident() } : {}) } });
  child.unref();
  writeDaemon({ pid: child.pid, sid: ident(), ws: WS, started: new Date().toISOString(), updatedAt: new Date().toISOString(), intervalMs: HB_INTERVAL_MS });
  return { pid: child.pid, started: true };
}
/** 本会话袋子清空后停掉守护：任务全收工就不该留常驻心跳。 */
function stopDaemonIfIdle() {
  const d = readDaemon();
  if (!d || !Number(d.pid)) return false;
  if (hbBags([]).length) return false;
  if (!daemonAlive()) { try { fs.unlinkSync(daemonFile()); } catch { /* ignore */ } return false; }
  try {
    spawnSync(EXE('powershell'), ['-NoProfile', '-Command', `Stop-Process -Id ${Number(d.pid)} -Force`], { encoding: 'utf8', windowsHide: true });
  } catch { return false; }
  try { fs.unlinkSync(daemonFile()); } catch { /* ignore */ }
  process.stdout.write('心跳守护: 已停（本会话无剩余袋子）\n');
  logEvent(`heartbeat-daemon stop idle pid=${d.pid}`);
  return true;
}
/** 守护主循环：逐袋判寿命上限 → 合并本会话所有袋子的 files → 一次心跳 → 空袋即退。 */
function heartbeatDaemonLoop() {
  const maxMin = Number(process.env.COORD_HB_MAX_MIN || 45);
  const prefix = `task-lease-hb-${HB_KEY()}`;
  const bagList = () => {
    const dir = path.join(hbDirPath());
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && n.endsWith('.json') && !/\.daemon\.json$/.test(n)); } catch { return []; }
    const out = [];
    for (const n of names) {
      try { out.push({ path: path.join(dir, n), ...JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) }); } catch { /* 半成品袋跳过 */ }
    }
    return out;
  };
  const exitClean = (why) => {
    try { const d = readDaemon(); if (d && Number(d.pid) === process.pid) fs.unlinkSync(daemonFile()); } catch { /* ignore */ }
    try { logEvent(`heartbeat-daemon exit ${why} pid=${process.pid}`); } catch { /* ignore */ }
    process.exit(0);
  };
  const tick = () => {
    const now = Date.now();
    // ① 逐袋寿命上限：与旧单任务心跳一致（到点按本袋 files 精确释放并删袋，不 --all）
    for (const b of bagList()) {
      const startedAt = Date.parse(b.started || '') || 0;
      if (!(maxMin > 0 && startedAt && now - startedAt > maxMin * 60000)) continue;
      const f = Array.isArray(b.files) ? b.files : [];
      // 袋里没有 files（半成品袋/损坏袋）**不许退化成 --all**：那会把同 sid 名下别人的租约一起放掉。
      // 空 files 本来就没有租约可放，直接删袋即可（2026-12-23 审查发现，与 release 一律列文件的制度对齐）。
      if (f.length) { try { coord(['release', ...f]); } catch { /* fail-open */ } }
      try { fs.unlinkSync(b.path); } catch { /* ignore */ }
      try { logEvent(`release-on-exit max-lifetime ${maxMin}min files=${f.join(',') || '-'}`); } catch { /* ignore */ }
    }
    // ② 合并剩余袋子的 files，一拍一调；袋子空了立即退出，不留常驻进程
    const all = [...new Set(bagList().flatMap((b) => (Array.isArray(b.files) ? b.files : []).map((f) => path.resolve(String(f)).toLowerCase())))];
    if (!all.length) return exitClean('no-bags');
    coord(['heartbeat', ...all, '-d', '[任务租约] 会话心跳']);
    const prev = readDaemon() || {};
    try {
      writeDaemon({ pid: process.pid, sid: prev.sid || ident(), ws: WS, started: prev.started || new Date().toISOString(), updatedAt: new Date().toISOString(), intervalMs: HB_INTERVAL_MS, fileCount: all.length });
    } catch { /* 记账失败不挡续租 */ }
  };
  tick();
  const timer = setInterval(tick, HB_INTERVAL_MS);
  const stop = () => { clearInterval(timer); exitClean('signal'); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.stdout.write(`task-lease daemon pid=${process.pid} interval=${HB_INTERVAL_MS}ms\n`);
}
/** 建立一次任务租约的心跳：先写自己的袋子，再确保会话守护在跑（不再一任务一进程）。
 *  顺序不能反：守护起来会立刻跑第一拍，看不到袋子就会以为「无任务」自行退出。 */
function startHeartbeat(files, desc) {
  stopHeartbeat(files);
  writeHb({ pid: 0, by: 'daemon', files, desc, sid: ident(), started: new Date().toISOString(), intervalMs: HB_INTERVAL_MS }, files);
  const d = ensureDaemon();
  const bag = readHb(files);
  if (bag) writeHb({ ...bag, pid: d.pid }, files);
  return d.pid;
}
/** 心跳子进程主循环：协调器 heartbeat 只续「本会话」租约，故必须继承启动时的会话环境变量 */
function heartbeatLoop(argv) {
  const { files, desc } = parseFlags(argv);
  const maxMin = Number(process.env.COORD_HB_MAX_MIN || 45);
  const startedAt = Date.now();
  /** 2026-12-21（制度）：持有者消失即释放，不等 TTL / 不等人肉 sweep。
   *  社区同款：k8s lease controller 在 holder 过期时回收、etcd lease 在 client 断开时 revoke、
   *  filelock SoftFileLease 在 holder 崩溃后由后继者 evict。本机旧实现只停心跳不释放，
   *  一次批量入库（106 文件 / 56 条租约）就躺到 TTL 之后，实测积压到 71 条、最老的 17 小时。 */
  const releaseOnExit = (why) => {
    try {
      // 2026-12-22：按 files 精确放，不再 --all。--all --sid 只绑了「哪个会话」，
      // 会把同一 sid 名下**其它任务**的租约一起清掉（实测：退出时把隔壁 commit-own 的两条也带走）。
      // 社区口径同款：release 必须 compare-and-delete 到具体资源，不能只按 owner 一刀切。
      // 2026-12-23：files 为空时也不再退化成 --all（没有具体文件就没有「这份租约」，宁可少放也别越权放）。
      if (!files.length) { logEvent(`release-on-exit ${why} skip=no-files sid=${ident() || '-'}`); return; }
      const r = coord(['release', ...files]);
      logEvent(`release-on-exit ${why} exit=${r ? r.status : '?'} sid=${ident() || '-'} files=${files.join(',') || '-'}`);
    } catch { /* 放不掉也没关系：supervisor 的 lease-gc 每 10 分钟兜底 */ }
  };
  const cleanup = (why) => {
    // 只删「记的是我自己 pid」的那份 hb，别碰别人
    try { const hb = readHb(files); if (hb && Number(hb.pid) === process.pid) fs.unlinkSync(hbFile(files)); } catch { /* ignore */ }
    // 会话级终结（父进程没了 / 活过寿命上限）才释放；signal 退出多为 release 主动停心跳，不重复放
    if (/^(parent-gone|max-lifetime)/.test(why)) releaseOnExit(why);
    try { logEvent(`heartbeat exit ${why} pid=${process.pid} files=${files.join(',')}`); } catch { /* ignore */ }
  };
  const tick = () => {
    // 2026-12-22：不再判 parent-gone。guard 是一次性 CLI，跑完就退，把它的 pid 当
    // 「持有者还活着」的判据，等于让每个租约活不过两秒（实测：心跳子进程起来时父进程
    // 已退出，第一拍就 release，紧接着提交闸报「没有租约覆盖」）。历史上它能「活 56 分钟」
    // 只是 pid 被别的常驻进程复用，属于误判而非正确行为。
    // 社区口径（GitLab 分布式租约 S05-c）：holder 是长命进程，进程不在就该过期。
    // 我们的持有者是「一个 agent 任务」，没有对应的长命进程，改用双层兜底：
    //   ① max-lifetime（45 分钟，与默认 TTL 对齐）到点自行 cleanup + 按 files 精确 release；
    //   ② 心跳一停，PROBE_GRACE_MIN=5 分钟后租约自动进僵尸判定，acquire 自动绕过、sweep 可清。
    if (maxMin > 0 && Date.now() - startedAt > maxMin * 60000) { cleanup(`max-lifetime ${maxMin}min`); process.exit(0); }
    // 2026-12-22：把 files 一并带上 —— coord 的心跳只续「这几份」租约，
    // 不再按 sid 把同会话里上一轮任务遗留的租约一起续命（那会让死租约永不僵尸）。
    coord(['heartbeat', ...files, '-d', desc]);
  };
  tick();
  const timer = setInterval(tick, HB_INTERVAL_MS);
  const stop = () => { clearInterval(timer); cleanup('signal'); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  // stdin 关闭即退出（父进程被杀时的兜底）；detached 下 stdio=ignore，靠定时器续命
  process.stdout.write(`task-lease heartbeat pid=${process.pid} interval=${HB_INTERVAL_MS}ms files=${files.join(',')}\n`);
}
function needFiles(files) {
  if (!files.length) { console.error('错误：至少需要一个文件路径'); process.exit(1); }
}
function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  // 除心跳子进程自己和 gc 外，每次调用都顺手做一次静默回收（Gitaly 的 housekeeping 做法）：
  // 判据只有「pid 已不存活」，判不准就留着，所以不会误杀在跑的会话。
  if (cmd !== '--heartbeat' && cmd !== '--heartbeat-daemon' && cmd !== 'gc') {
    try { reapStaleHb(); } catch { /* fail-open：回收失败不能拖累租约本身 */ }
  }
  switch (cmd) {
    case '--heartbeat':
      return heartbeatLoop(argv);
    case '--heartbeat-daemon':
      return heartbeatDaemonLoop();
    case 'status': {
      const r = coord(['status']);
      process.stdout.write(r.stdout || '');
      process.exitCode = r.status || 0;
      return;
    }
    case 'board': {
      // 跨会话任务板（2026-12-23）：回答「另一个会话现在在做什么、会不会撞我」。
      // 数据源只有心跳袋 state/task-lease-hb-*.json —— 它是本地唯一同时带
      // 「谁（sid）/ 做什么（desc）/ 占哪些文件 / 什么时候起跑」的记录；coord 台账只有
      // 文件 + 剩余时间，丢了任务名，人肉看不出两个会话是不是在干同一件事。
      // 社区同款（都是「只读视图 + 不锁」）：
      //   · codeglance board：每 repo 一份 board，claim 要点名文件与原因；
      //   · 黑板模式（Blackboard）：共享存储条目带 kind/status/owner/lease_expires；
      //   · opentask：本地任务树，list 一眼看谁在干什么。
      const dir = path.join(hbDirPath());
      let names = [];
      try { names = fs.readdirSync(dir).filter((f) => /^task-lease-hb-.*\.json$/.test(f)); } catch { names = []; }
      const now = Date.now();
      const bySid = new Map();
      for (const f of names) {
        const full = path.join(dir, f);
        let hb = null; let mtime = 0;
        try { hb = JSON.parse(fs.readFileSync(full, 'utf8')); mtime = fs.statSync(full).mtimeMs; } catch { continue; }
        if (!hb) continue;
        const sid = String(hb.sid || '未知会话');
        if (!bySid.has(sid)) bySid.set(sid, []);
        // 存活判据与 reapStaleHb 同口径：只认 pid 明确不存活（ESRCH）；EPERM=别人的进程，算活。
        // 不能用袋文件 mtime —— 袋只在本任务第一次 guard 时写一次，心跳进程续租不重写它，
        // 拿 mtime 当「最后心跳」会把 9 个活任务全标成已死（实测踩过）。
        const pid = Number(hb.pid) || 0;
        let alive = false;
        if (pid) { try { process.kill(pid, 0); alive = true; } catch (e) { alive = !!(e && e.code === 'EPERM'); } }
        bySid.get(sid).push({
          desc: String(hb.desc || '(没写说明)').replace(/\s*#sid=\S+/, '').trim(),
          files: Array.isArray(hb.files) ? hb.files : [],
          hbAgoMin: Math.round((now - mtime) / 60000),
          pid,
          alive,
        });
      }
      const base = (p) => String(p).split(/[\\/]/).pop();
      const out = [];
      const total = [...bySid.values()].reduce((a, b) => a + b.length, 0);
      out.push(`══ 会话任务板 ══  ${bySid.size} 个会话 / ${total} 个任务`);
      if (!bySid.size) out.push('  （没有活跃任务：state 下没有心跳袋，要么都收工了，要么都没在跑）');
      let i = 0;
      for (const [sid, items] of bySid) {
        i++;
        const liveN = items.filter((x) => x.alive).length;
        out.push('');
        out.push(`【会话 ${i}】…${sid.slice(-12)}  ·  ${items.length} 个任务（${liveN} 个心跳在跑，${items.length - liveN} 个已停心跳）`);
        for (const it of items) {
          const who = it.files.map(base).join(' / ') || '(未登记文件)';
          const state = it.alive ? `起于 ${it.hbAgoMin} 分钟前` : '⚠ 心跳进程已死，租约将自然过期';
          out.push(`   · ${it.desc}`);
          out.push(`       占 ${who}  [${state}]`);
        }
      }
      // 撞车只算「心跳还活着」的任务。死任务的袋是残留（reapStaleHb 会清，但留 2 分钟 grace），
      // 把它们算进撞车会让活任务被误报「停下问人由谁改」—— 审查 2026-12-23 b676cffc 指的就是这条。
      // 死任务的重复声明单独归一段，只当提示，不挡事。
      const seen = new Map();
      const deadSeen = new Map();
      for (const [sid, items] of bySid) for (const it of items) for (const f of it.files) {
        const k = String(f).toLowerCase();
        const dst = it.alive ? seen : deadSeen;
        if (!dst.has(k)) dst.set(k, []);
        dst.get(k).push(`${it.desc}（…${sid.slice(-8)}）`);
      }
      const clash = [...seen.entries()].filter(([, v]) => v.length > 1);
      out.push('');
      if (clash.length) {
        out.push(`⚠ 撞车：${clash.length} 份文件被 2 个以上「在跑的任务」同时声明 —— 先停下问人由谁改`);
        for (const [k, v] of clash) out.push(`   ${base(k)}  ←  ${v.join(' , ')}`);
      } else {
        out.push('✓ 无撞车：没有文件被 2 个在跑的任务同时声明');
      }
      const deadClash = [...deadSeen.entries()].filter(([k, v]) => seen.has(k) || v.length > 1);
      if (deadClash.length) {
        out.push('');
        out.push(`· 另有 ${deadClash.length} 份文件带「已停心跳任务」的残留声明（不算撞车，等 reap 清）：`);
        for (const [k, v] of deadClash) out.push(`   ${base(k)}  ←  ${v.join(' , ')}`);
      }
      process.stdout.write(out.join('\n') + '\n');
      return;
    }
    case 'check': {
      const { files, mode } = parseFlags(argv);
      const modeArg = mode ? ['--mode', mode] : [];
      needFiles(files);
      const r = coord(['check', ...files, ...modeArg]);
      process.stdout.write(r.stdout || '');
      process.exitCode = r.status || 0;
      return;
    }
    case 'guard': {
      // check → acquire：占不到就退出 2，绝不硬抢（见 coord-lease 案例）
      const { files, desc, ttl, mode } = parseFlags(argv);
      const modeArg = mode ? ['--mode', mode] : [];
      needFiles(files);
      // 角色边界（N4）：设了 ROLE 才强制，不设就只当参考——不假装已全覆盖。
      // 放在占锁之前：越界的文件连租约都不该拿到，否则"占了但本不该占"比不占更危险。
      if (process.env.ROLE) {
        const rc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'role-check.mjs'), '--role', process.env.ROLE, ...files.flatMap((f) => ['--file', f])], { encoding: 'utf8', windowsHide: true });
        if (rc.status !== 0) {
          logEvent(`guard 越界拒绝 role=${process.env.ROLE} files=${files.join(',')} desc=${desc || '-'}`);
          logSpan('guard.denied', 'error', { 'lease.reason': 'role' });
          process.stdout.write((rc.stdout || rc.stderr || '').trim() + '\n');
          process.exitCode = 2;
          return;
        }
      }
      // 事前分工（N17）：文件已被别的任务认领时，连租约都不该拿到——
      // "抢得到锁"和"该不该动"是两件事，社区共识是后者优先。
      if (!process.env.SKIP_OWNERSHIP) {
        const oc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ownership.mjs'), 'check', ...files], { encoding: 'utf8', windowsHide: true });
        if (oc.status === 2) {
          logEvent(`guard 分工拒绝 files=${files.join(',')} desc=${desc || '-'}`);
          logSpan('guard.denied', 'error', { 'lease.reason': 'ownership' });
          process.stdout.write((oc.stderr || oc.stdout || '').trim() + '\n');
          process.exitCode = 2;
          return;
        }
      }
      let c = coord(['check', ...files, ...modeArg]);
      if (c.status === 2) {
        // 冲突先回收僵尸（2026-12-22）：guard 后忘了 release、或会话崩掉，都会留下
        // 「持有者进程已死、但 coord 台账还写着剩 N 分钟」的租约。实测它会把下一轮所有提交
        // 挡在「✗ 冲突，未占用」上（同一份文件连挡两次），只能人肉去 coord status 里找 sid。
        // coord 自己会给这类打「[僵尸·可 sweep 清理]」，sweep 只清过期/进程已死的，不动活租约。
        const s = coord(['sweep']);
        c = coord(['check', ...files, ...modeArg]);
        if (c.status === 2) {
          logEvent(`guard 冲突未占用 files=${files.join(',')} desc=${desc || '-'}`);
          logSpan('guard.conflict', 'error', { 'lease.reason': 'held' });
          process.stdout.write('✗ 冲突，未占用。sweep 后仍被占（持有者仍活）。请先处理：\n' + (c.stdout || ''));
          process.exitCode = 2;
          return;
        }
        logEvent(`guard sweep 回收僵尸后放行 files=${files.join(',')} desc=${desc || '-'}`);
        process.stdout.write('↻ 冲突中先回收了僵尸租约，重查已空出：' + (s.stdout || '').trim().replace(/\n/g, ' / ') + '\n');
      }
      const a = coord(['acquire', ...files, '-d', tagDesc(desc), '--ttl', ttl, ...modeArg]);
      process.stdout.write(a.stdout || '');
      if (a.status !== 0) { process.exitCode = a.status || 1; return; }
      const pid = startHeartbeat(files, `[任务租约] ${tagDesc(desc)}`);
      touchSession(ROOT, ident(), files);
      logEvent(`guard 占用 files=${files.join(',')} ttl=${ttl} hb=${pid} sid=${ident() || '-'} desc=${desc || '-'}`);
      logSpan('guard', 'ok', { 'lease.files': files.length, 'lease.ttl': ttl });
      process.stdout.write(`✓ 任务级租约已建立，后台心跳 pid=${pid}（每 ${HB_INTERVAL_MS / 1000}s 续租）。\n收工务必：node scripts/task-lease.mjs release ${files.join(' ')}\n`);
      return;
    }
    case 'acquire': {
      const { files, desc, ttl, mode } = parseFlags(argv);
      needFiles(files);
      const a = coord(['acquire', ...files, '-d', tagDesc(desc), '--ttl', ttl, ...(mode ? ['--mode', mode] : [])]);
      process.stdout.write(a.stdout || '');
      if (a.status !== 0) { process.exitCode = a.status || 1; return; }
      const pid = startHeartbeat(files, `[任务租约] ${tagDesc(desc)}`);
      touchSession(ROOT, ident(), files);
      logEvent(`acquire files=${files.join(',')} ttl=${ttl} hb=${pid} sid=${ident() || '-'} desc=${desc || '-'}`);
      logSpan('acquire', 'ok', { 'lease.files': files.length, 'lease.ttl': ttl });
      process.stdout.write(`✓ 任务级租约已建立，后台心跳 pid=${pid}。\n`);
      return;
    }
    case 'release': {
      const { files, owner, sidArg } = parseFlags(argv);
      const forceAll = argv.includes('--force-all');
      const hb = readHb(files);       // stopHeartbeat 会删心跳文件，先读
      stopHeartbeat(files);

      // 释放范围（2026-12-12 v2：先精确、后兜底，绝不默认按 ws 全清）
      //   ① 指定文件 → 只还这些
      //   ② --owner <词> → 按持有者强制清除（清僵尸用；此时不带 sid，否则 coord 会先走 sid 分支）
      //   ③ 有身份（环境变量 sid 或本地会话锚点）→ --all 也只清本会话
      //   ④ 有本地心跳记录 → 只还本工具这次占的文件
      //   ⑤ --force-all → 才真的按 ws 全清（旧行为，需显式要）
      const effSid = sidArg || ident();
      let args;
      if (files.length) args = ['release', ...files];
      else if (owner) args = ['release', '--owner', owner];
      else if (effSid) args = ['release', '--all', '--sid', effSid];
      else if (hb && Array.isArray(hb.files) && hb.files.length) args = ['release', ...hb.files];
      else if (forceAll) args = ['release', '--all'];
      else {
        console.error('✗ 拒绝按工作区全清：没有身份、也没有本地持有记录，此时 --all 会连别的会话一起放掉');
        console.error('  （2026-12-12 就是这么误放了同 ws 另一会话的 10 条租约）');
        console.error('  想释放本会话：显式列文件 node scripts/task-lease.mjs release <文件...>');
        console.error('  确定要全清本工作区：node scripts/task-lease.mjs release --all --force-all');
        process.exitCode = 2;
        return;
      }
      // owner 场景必须绕开自动补 sid：coord 的 release 分支顺序是 files→sid→owner，
      // 带上 --sid 会把 owner 顶掉，结果清的是自己。
      const r = owner ? coordRaw(args) : coord(args);
      process.stdout.write(r.stdout || '');
      // 身份锚点会随 shell 变（PowerShell 与 Git Bash 的祖父进程不是同一个）→ sid 对不上时，
      // 按"本单文件"回查心跳袋里的旧 sid，再用 --owner 精确解；找不到就不动（宁可留一条，不误放）。
      if (files.length && /已释放 0 项|一条都没解开/.test(r.stdout || '')) {
        const want = new Set(files.map((f) => path.resolve(f).toLowerCase()));
        let names = [];
        try { names = fs.readdirSync(path.join(hbDirPath())); } catch { /* 没有 state */ }
        for (const n of names) {
          if (!n.startsWith('task-lease-hb-') || !n.endsWith('.json')) continue;
          let j;
          try { j = JSON.parse(fs.readFileSync(path.join(hbDirPath(), n), 'utf8')); } catch { continue; }
          const have = new Set((j.files || []).map((f) => path.resolve(f).toLowerCase()));
          if (![...want].every((f) => have.has(f))) continue;
          const oldSid = j.sid || n.replace(/^task-lease-hb-/, '').replace(/\.json$/, '');
          if (!oldSid) continue;
          const rr = coordRaw(['release', '--owner', oldSid]);
          process.stdout.write(rr.stdout || '');
          break;
        }
      }
      const scope = files.length ? files.join(',') : (owner ? `--owner ${owner}` : (args.includes('--all') ? '--all' : '本会话记录'));
      // 袋子清空即停守护：任务全收工就不留常驻心跳（2026-12-23 心跳合并配套）
      try { stopDaemonIfIdle(); } catch { /* 停不掉也有空袋自退兜底 */ }
      logEvent(`release ${scope} sid=${effSid || '-'} exit=${r.status}`);
      logSpan('release', r.status === 0 ? 'ok' : 'error', { 'lease.files': files.length || 'scoped' });
      process.exitCode = r.status || 0;
      return;
    }
    case 'gc': {
      // 显式回收僵尸心跳文件（hb），跟 prune（清 coord 台账租约）是两件事：
      // prune 管「谁还持有文件」，gc 管「state 目录里那些没人认领的心跳文件」。
      const dry = argv.includes('--dry-run') || argv.includes('--dry');
      const gi = argv.indexOf('--grace');
      const graceMin = gi >= 0 ? Number(argv[gi + 1]) || 2 : 2;
      const r = reapStaleHb({ dry, graceMin });
      if (!r.scanned) { console.log('state 里没有心跳文件'); return; }
      for (const x of r.reaped) console.log(`  ${dry ? '可删' : '已删'} ${x.file}  pid ${x.pid || '-'}  ${x.ageMin} 分钟未动  ${x.desc}`);
      console.log(dry
        ? `✓ 扫描 ${r.scanned} 个：${r.reaped.length} 个僵尸可清（--dry-run 未动），${r.kept} 个保留`
        : `✓ 扫描 ${r.scanned} 个：清掉 ${r.reaped.length} 个僵尸心跳，${r.kept} 个保留`);
      return;
    }
    case 'prune': {
      // 逻辑已抽到 scripts/lease-prune.mjs（独立命令，可复用）。这里只做薄壳：
      //   默认 fail-closed：只清锚点进程已死/启动时间对不上的；
      //   --max-age：超龄但持有者还活着的只报告；
      //   --older-than：操作员显式通道，按年龄清（含无会话记录的旧数据），按 id 精确剔除。
      const num = (k) => { const i = argv.indexOf(k); return i >= 0 ? Number(argv[i + 1]) || 0 : 0; };
      pruneLeases({
        root: ROOT,
        dryRun: argv.includes('--dry-run'),
        maxAge: num('--max-age'),
        olderThan: num('--older-than'),
        releaseFn: (sid) => coordRaw(['release', '--owner', sid]),
      });
      return;
    }
    default:
      console.log(`task-lease — 任务级租约（跨工具调用持有）

  node scripts/task-lease.mjs status
  node scripts/task-lease.mjs check   <file...>
  node scripts/task-lease.mjs guard   <file...> -d "说明" [--ttl 45] [--mode ix|x]   # check→acquire，推荐
  node scripts/task-lease.mjs acquire <file...> -d "说明" [--ttl 45] [--mode ix|x]
  node scripts/task-lease.mjs release [<文件...> | --all | --owner <词> | --force-all]
      默认只释放本会话（环境变量 sid 或本地锚点会话）；--force-all 才按工作区全清
  node scripts/task-lease.mjs gc [--dry-run] [--grace 2]
      清僵尸心跳文件（state/task-lease-hb-*.json）：只删 pid 明确不存活且超过 grace 分钟的
  node scripts/task-lease.mjs prune [--dry-run] [--max-age 90] [--older-than 60]
      --older-than：操作员通道，心跳早于 N 分钟的租约按年龄判死（默认不开，fail-closed）
      机械清僵尸：只清"锚点进程已死/启动时间对不上"的；心跳超龄但会话还活着的只报告
`);
  }
}
main();
