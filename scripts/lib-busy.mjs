#!/usr/bin/env node
// lib-busy.mjs — 「现在到底有没有回合在跑」的唯一判定源（2026-11-20）。
//
// 为什么要有它：三个 agent（WorkBuddy / Trae CN / MiniMax）都能停桥接、重启 DSH。
// 2026-11-19 审计里 trae 一天内 6 次 restart + 2 次 stop，全走 ops，而当时的 ops
// 只有调研闸、没有在途闸 —— 正在生成的那一轮直接被截断，她被问到一半哑掉。
// 等空闲的判定其实早就写好了，但它躺在 restart-dsh-when-idle.mjs / restart-when-idle.mjs
// 两个脚本里，谁也不主动去调。这里把它抽成唯一实现，ops 与 CLI 都引这一份：
// 判定逻辑只有一处，改了不会有一边漏改（经验「判定器必须合流」，分散判定必漏）。
//
// 三条信号取「最新」的那个（照抄 restart-dsh-when-idle.mjs，两个坑都是踩出来的）：
//   1. /api/socialV2/states 的 lastAiReplyAt —— 她最后一次真正发言
//   2. state/bridge.log 最后一条**有意义**的行 —— 桥的一切活动
//      （不能看 mtime：群成员每十几秒一句 `[情绪·人] …chatBoost(joy+0.1)` 就把 mtime
//       刷到 0.1 分钟前，--idle-minutes 5 永远等不到。实测最后 300 行里 110 行是这种噪音）
//   3. ~/.dsh/sessions 下桥专属目录的 session.v4.jsonl.zstd mtime —— 模型正在生成
//      （只看 lastAiReplyAt 会误判：「硬独白 → 标读收尾」这类回合零工具、不代发，
//       字段一动不动，dry-run 报「已空闲 41.9 分钟」而桥日志 2 分钟前还在写）
//
// 用法（只读，不改任何状态）：
//   node scripts/lib-busy.mjs [--idle-minutes=2] [--json]
//     退出码 0 = 空闲（超过阈值）；6 = 在途（不足阈值）；2 = 参数错误
//   import { busySnapshot, describeBusy, dshPids } from './lib-busy.mjs'
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE_LOG = path.join(ROOT, 'state', 'bridge.log');
const SESSIONS_ROOT = path.join(os.homedir(), '.dsh', 'sessions');
const DSH_EXE_NAME = 'DeepSeek Harness.exe';
// 会话文件「上次真的长出字节」的时间缓存（2026-12-19）。
// 为什么需要：DSH 会周期性 touch 会话文件（内容不变、mtime 变），
// 于是任何「按 mtime 判空闲」的闸都会看到「最近写入 0.1 分钟」→ 永远不等不到空闲 →
// 想重启只能 --force，而 --force 就是截断在途回合的元凶（老大连着投诉两次）。
// 判据换成「这个文件最后一次变大小」：真正生成会追加字节；心跳式 touch 不追加。
const SESSION_SIZE_CACHE = path.join(ROOT, 'state', 'session-size-cache.json');

// bridge.log 的「有意义行」= 回合真正进行中的标志，其余全是噪音。
// 2026-11-21 死锁根因：黑名单越补越多仍漏（事件流重连/性情报错108次/唤醒入队/
// 会话繁忙/情绪记账/token账本…），任何一类高频噪音都能把 logAt 刷成"现在" →
// gapMin 永远 <2min → restart 永远被拒。改为**白名单**：只认下列回合活动行。
//   · 唤醒 xxx（reason）prompt N 字 —— 回合真正发给模型
//   · 唤醒快照 —— prompt 组装（硬独白回合也走这里，零工具时不代发）
//   · 工具统一发送 …成功 / 工具已发送消息 —— 回合产出
//   · 已补投 —— 回合补发成功
//   · DSH 事件流已结束（本次收到 N>0 帧）—— 模型确实产出了
// replyAt / sessionAt 两条独立信号照旧参与 max()，所以白名单即使略窄，
// 真回合在跑时那两条也会顶住 gapMin，不会误判空闲而截断。
const TURN_ACTIVE = /唤醒[^：]*prompt \d+ 字|唤醒快照|工具统一发送|工具已发送消息|已补投|DSH 事件流已结束（本次收到 [1-9]\d* 帧）/;
const LOG_WINDOW = 512 * 1024; // 只读尾部 512KB，够覆盖上千行

export function readConsoleCfg() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    return { port: Number(c.consolePort) || 3100, token: String(c.consoleToken || '') };
  } catch {
    return { port: 3100, token: '' };
  }
}

/** bridge.log 最后一条带时间戳、且是「回合活动」的行，折算成毫秒时刻。 */
export function lastMeaningfulLineMs() {
  let stat;
  try { stat = fs.statSync(BRIDGE_LOG); } catch { return 0; }
  const start = Math.max(0, stat.size - LOG_WINDOW);
  let text = '';
  try {
    const fd = fs.openSync(BRIDGE_LOG, 'r');
    try {
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return 0; }
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = /^(\d{2}):(\d{2}):(\d{2})\s/.exec(lines[i]);
    if (!m) continue;                          // 被截断的半行、空行
    if (!TURN_ACTIVE.test(lines[i])) continue; // 只认回合活动行，其余全是噪音
    const d = new Date(stat.mtimeMs);
    d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
    let t = d.getTime();
    // 跨零点：解析出的时刻若比 mtime 还晚 2 小时以上，那就是昨天的行，减一天。
    if (t > stat.mtimeMs + 2 * 3600 * 1000) t -= 24 * 3600 * 1000;
    return t;
  }
  // 2026-12-11 死锁根修：窗口里没有白名单回合行时，旧代码退回 stat.mtimeMs，
  // 而 preset 告警/token 账本这类高频噪音每几秒就刷一次 mtime → gapMin 永远 <2min
  // → restart 永远被拒（实测等满 3 分钟仍判在途，实为假在途）。改为返回 0：
  // 没有回合活动证据就当"日志这条线没动静"，gapMin 由 replyAt / sessionAt 决定——
  // 模型真在生成时 session.v4.jsonl.zstd 会持续写，sessionAt 会顶住，不会误判空闲。
  return 0;
}

/**
 * 所有 DSH 会话目录里 session 文件的最新 mtime。
 *
 * 2026-12-02 修（此前只扫名字含 qq-bridge 的目录 → 漏掉家会话）：
 *   现场：老大正在「小吉的家」跑一个查「图书馆」的任务，我执行 dsh-restart 把它打断了。
 *   根因：家会话是 DSH 桌面版自己的 home session（目录名由工作目录路径编码，
 *   形如 C-Users-user-.dsh-worlds-default-room），**名字里没有 qq-bridge**，
 *   而旧版 newestSessionMtime() 恰好只认 qq-bridge 目录 → 家会话完全不在探测范围。
 *   实测 ~/.dsh/sessions 下 13 个目录只有 4 个在闸内；被打断那条 0.2 分钟前还在写，闸门却说「空闲」。
 *
 * 为什么不能继续靠目录名蒙：DSH 的会话目录名由**工作目录路径**编码，
 * 跟「是不是桥接会话」没有任何关系 —— 桥接会话只是恰好工作目录在 D:/qq-bridge 之下。
 * 按名字猜 = 猜；按「所有会话目录的实际写入时间」看 = 事实。
 *
 * 边界：现在任何 DSH 会话在写都算在途（含家会话与 DSH 自己的探针会话）。
 * 这正是要的语义 —— 「有没有人在用 DSH」比「有没有人在用桥接」更宽，
 * 宁可等久一点，也不要切断正在生成的那一轮。
 */
// 2026-12-05：rootDir 可注入，供离线夹具测试用；生产调用不传参，行为完全不变。
//  Why：第三判据原来对实时目录做三次独立遍历，全套并发时两次之间会话被写入 → 假红。
// 2026-12-15：工装会话不算「在途」。
// 桥接的插件代理（workspace = state/plugin-proxy-ws）给自己建长期复用的 DSH 会话，每次提问都写会话文件，
// mtime 一直在新 → 被上面「最宽判据」罩住 → ops busy 永远「在途」→ stop/restart 全被拒
// （今天重启反复被 config-verify / 在途闸挡住，这是其中一环）。
// 它不是「有人在用 DSH」，是桥接自己的内部问答，排除掉。
// 只排这一个工作目录编码；家会话、探针会话、聊天会话照旧计入。
const BUSY_EXCLUDED_SESSION_DIRS = new Set(['--D-qq-bridge-state-plugin-proxy-ws--']);

export function newestSessionMtime(rootDir = SESSIONS_ROOT) {
  let newest = 0;
  let tops = [];
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(SESSION_SIZE_CACHE, 'utf8')); } catch { cache = {}; }
  const next = {};
  try { tops = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return 0; }
  for (const d of tops) {
    if (!d.isDirectory()) continue;
    if (BUSY_EXCLUDED_SESSION_DIRS.has(d.name)) continue;
    const top = path.join(rootDir, d.name);
    let subs = [];
    try { subs = fs.readdirSync(top, { withFileTypes: true }); } catch { continue; }
    for (const s of subs) {
      if (!s.isDirectory()) continue;
      const file = path.join(top, s.name, 'session.v4.jsonl.zstd');
      let stat;
      try { stat = fs.statSync(file); } catch { continue; /* 还没建或刚轮转 */ }
      const before = cache[file];
      // 大小变了 = 真有字节写进去；没变 = 只是 touch，沿用上一次真正增长的时间。
      const grown = !before || before.size !== stat.size;
      const at = grown ? stat.mtimeMs : Number(before.at) || stat.mtimeMs;
      next[file] = { size: stat.size, at };
      if (at > newest) newest = at;
    }
  }
  // 只留还在的会话，免得缓存无限长；顺手把结果落盘（拿不到写权限也不能判错）。
  try {
    fs.mkdirSync(path.dirname(SESSION_SIZE_CACHE), { recursive: true });
    fs.writeFileSync(SESSION_SIZE_CACHE, JSON.stringify(next));
  } catch { /* 写不下去就下次重算，最多多等一轮 */ }
  return newest;
}

/**
 * 一次快照。三条信号取最新，gapMin = 距「最后一次动静」多少分钟（Infinity = 从没动过）。
 * apiOk=false 表示桥接 API 不可达（可能正在重启/已停）—— 此时只剩文件信号，
 * 调用方要按 degraded 处理，不能当成「空闲」。
 */
export async function busySnapshot({ port, token, timeoutMs = 4000 } = {}) {
  const cfg = readConsoleCfg();
  const p = Number(port) || cfg.port;
  const t = token == null ? cfg.token : token;
  let conversations = [];
  let apiOk = false;
  try {
    const res = await fetch(`http://127.0.0.1:${p}/api/socialV2/states`, {
      headers: t ? { 'x-console-token': t } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await res.json();
    conversations = Array.isArray(j?.conversations) ? j.conversations : [];
    apiOk = true;
  } catch { /* 桥接没起或正在重启 */ }

  const replyAt = conversations.reduce((m, c) => Math.max(m, Number(c.lastAiReplyAt || 0)), 0);
  const logAt = lastMeaningfulLineMs();
  const sessionAt = newestSessionMtime();
  const latestAt = Math.max(replyAt, logAt, sessionAt);
  const gapMin = latestAt > 0 ? Math.max(0, (Date.now() - latestAt) / 60000) : Infinity;
  return {
    gapMin, latestAt, apiOk, replyAt, logAt, sessionAt,
    conversations: conversations.map((c) => ({
      key: c.key,
      lastAiReplyAt: Number(c.lastAiReplyAt || 0) || null,
    })),
  };
}

/** 一句话描述（给 ops status / 拒绝提示复用）。 */
export function describeBusy(snap, thresholdMin = 2) {
  const src = snap.latestAt === snap.replyAt ? '发言'
    : snap.latestAt === snap.sessionAt ? '模型写出' : '桥日志';
  if (!Number.isFinite(snap.gapMin)) return '从没动过（无任何活动记录）';
  const age = snap.gapMin < 1 ? `${Math.round(snap.gapMin * 60)}s 前` : `${snap.gapMin.toFixed(1)} 分钟前`;
  const busy = snap.gapMin < thresholdMin;
  return `${busy ? '在途' : '空闲'}｜最后一次动静在 ${age}（来源 ${src}）${snap.apiOk ? '' : '｜桥接 API 不可达，仅凭文件信号'}`;
}

/** DSH 进程 pid 列表（与 dsh-guard 同一套判据：查进程，不查端口）。 */
export function dshPids() {
  try {
    const out = execFileSync(EXE('tasklist'), ['/fo', 'csv', '/fi', `imagename eq ${DSH_EXE_NAME}`],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return [...out.matchAll(/"DeepSeek Harness\.exe","(\d+)"/g)].map((m) => Number(m[1]));
  } catch {
    return [];
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const argOf = (name, dflt) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : dflt;
  };
  const threshold = Number(argOf('idle-minutes', '2'));
  if (!Number.isFinite(threshold) || threshold < 0) {
    console.error('[busy] --idle-minutes 要给非负数字');
    process.exit(2);
  }
  const snap = await busySnapshot();
  const pids = dshPids();
  const busy = Number.isFinite(snap.gapMin) && snap.gapMin < threshold;
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...snap, dshPids: pids, thresholdMin: threshold, busy }, null, 2));
  } else {
    console.log(`[busy] ${describeBusy(snap, threshold)}`);
    console.log(`[busy] 阈值 ${threshold} 分钟 ｜ DSH ${pids.length ? (pids.length > 1 ? `pid=${pids[0]} 等 ${pids.length} 个进程` : `pid=${pids[0]}`) : '未运行'}`);
    const active = snap.conversations.filter((c) => c.lastAiReplyAt && Date.now() - c.lastAiReplyAt < threshold * 60000);
    if (active.length) {
      console.log(`[busy] 刚说过话的会话：${active.map((c) => `${c.key}（${((Date.now() - c.lastAiReplyAt) / 60000).toFixed(1)} 分前）`).join('｜')}`);
    }
    console.log(busy
      ? '[busy] 结论：在途 —— 现在停/重启会截断正在生成的那一轮'
      : '[busy] 结论：空闲 —— 可以停/重启');
  }
  process.exit(busy ? 6 : 0);
}
