#!/usr/bin/env node
// wake-guard.mjs — 桥接「重启丢失唤醒」的独立补偿守护
//
// 背景（2026-10-27 实测定性）：
//   qq-bridge 的唤醒计划是**内存里的 setTimeout**（见 bridge.js 的
//   scheduleWakeV2 / pendingWakeTimer）。桥接进程一旦被重启，所有待发的
//   唤醒计划随内存消失；而未读消息本身是持久化在 state/social-v2.json 里的，
//   所以表现为「消息明明收到了、也进了未读，但永远没人回」。
//   重启后 bridge 只会安排一次「主动机会检查」，延迟 45~85 分钟 —— 对私聊
//   来说等于不回。
//
// 本守护不碰 bridge.js 内部逻辑，只在外部做三件事：
//   1. 桥接挂了（控制台 3100 探活失败）连续 MISS 轮 → 兜底拉起守护循环；
//   2. 检测到桥接实例**换过**（bridge.lock 里的 PID 变了）→ 判定发生过重启；
//   3. 重启后静置若干秒，对「仍有未读且最近没回复」的会话补投一次唤醒。
//      · 每个（会话, 未读数, 最后回复时间）三元组只补投一次，落盘去重，
//        不会变成反复催它说话的烧 token 机器；
//      · 群会话若机器人处于禁言期，直接跳过 —— QQ 服务端会以
//        result=120 拒绝，试了也只是白费一轮模型调用。
//
// 用法: node scripts/wake-guard.mjs [--once] [--interval 毫秒] [--dry-run]
//   --once      只跑一轮（自检用）
//   --dry-run   只判定不投递（打印将要唤醒的会话）
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rotateLogIfLarge } from '../src/log-rotate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PATH = path.join(ROOT, 'config.json');
const STATE_DIR = path.join(ROOT, 'state');
const LOCK_PATH = path.join(STATE_DIR, 'wake-guard.lock');
const SEEN_PATH = path.join(STATE_DIR, 'wake-guard-seen.json');
const LOG_PATH = path.join(STATE_DIR, 'wake-guard.log');
// 2026-12-17：旧桥移植内部插件期间，state/bridge-parked.off 在位时不兜底拉起外部 bridge。
const BRIDGE_PARK_FLAG = path.join(STATE_DIR, 'bridge-parked.off');
// 启动时按大小轮转（2026-11-27）：此前只追加不裁剪，实测 2.4MB。本脚本常驻或由计划任务
// 反复拉起，每次启动前是唯一能安全换名的时机（Windows 运行中 rename 会 EBUSY）。
rotateLogIfLarge(LOG_PATH);

const ARGV = process.argv.slice(2);
const ONCE = ARGV.includes('--once');
const DRY = ARGV.includes('--dry-run');
const INTERVAL_MS = (() => {
  const i = ARGV.indexOf('--interval');
  const v = i >= 0 ? Number(ARGV[i + 1]) : NaN;
  return Number.isFinite(v) && v >= 5000 ? v : 60_000;
})();
// 由桥接进程在启动后拉起时用：先等控制台/DSH 就绪再检查，避免刚起来就判「控制台不可用」
const DELAY_MS = (() => {
  const i = ARGV.indexOf('--delay');
  const v = i >= 0 ? Number(ARGV[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v * 1000 : 0;
})();

const SPAWN_AFTER_MISSES = 3;      // 常驻模式：连续 3 轮探不到控制台才兜底拉起
const SPAWN_COOLDOWN_MS = 180_000; // 两次兜底拉起的最小间隔（跨进程持久化）
const SETTLE_MS = 25_000;          // 重启后等 DSH 就绪 / 会话策略重算
const STALE_UNREAD_MS = 10 * 60_000; // 无重启也要兜底：未读且超过 10 分钟没回复
// 同一会话两次补投之间的最小间隔。去重表按「(会话, 未读数, 最后回复时间)」记账，
// 未读数一变就换 key —— 群里消息一直在进，等于每分钟都能补投一次。冷却按会话算，
// 才是真的「补过一次就先放着」。
const STALE_COOLDOWN_MS = 30 * 60_000;
// 群禁言的重试间隔（2026-12-15）：以前禁言一次就把 dedupeKey 永久写进去，
// 解禁后 unread/lastReply 都没变 → 同一个 key 永远命中 → 群里有人说话她永远不回。
const MUTED_RETRY_MS = 10 * 60_000;
const PS_PATH = path.join(STATE_DIR, 'wake-guard-state.json');

/* 跨进程持久化状态：本脚本既支持常驻，也支持 `--once` 由 Windows 计划任务
 * 每 2 分钟调一次。后者不依赖任何长活进程 —— 本机存在「拉起的常驻进程会被
 * 宿主连带清理」的现象，只有系统调度器调度的短命进程才真正可靠。 */
function loadPS() {
  try { return JSON.parse(fs.readFileSync(PS_PATH, 'utf8')) || {}; } catch { return {}; }
}
function savePS(o) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(PS_PATH, JSON.stringify(o, null, 2), 'utf8');
  } catch {}
}

function log(msg) {
  const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] [wake-guard] ${msg}`;
  try { fs.appendFileSync(LOG_PATH, line + '\n'); } catch {}
  console.log(line);
}

function readCfg() {
  return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
}

function readBridgePid() {
  try {
    const raw = fs.readFileSync(path.join(STATE_DIR, 'bridge.lock'), 'utf8').trim();
    return /^\d+$/.test(raw) ? Number(raw) : 0;
  } catch { return 0; }
}

function loadSeen() {
  try { return JSON.parse(fs.readFileSync(SEEN_PATH, 'utf8')) || {}; } catch { return {}; }
}
function saveSeen(obj) {
  try {
    // 只保留最近 200 条，避免无限膨胀
    const keys = Object.keys(obj);
    if (keys.length > 200) {
      const trimmed = {};
      for (const k of keys.slice(-200)) trimmed[k] = obj[k];
      obj = trimmed;
    }
    fs.writeFileSync(SEEN_PATH, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) { log(`去重表落盘失败: ${e.message}`); }
}

function imageAlive(image) {
  try {
    const out = execFileSync(EXE('tasklist'), ['/fi', `imagename eq ${image}`],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return out.toLowerCase().includes(image.toLowerCase());
  } catch { return false; }
}

function spawnBridgeGuard() {
  if (fs.existsSync(BRIDGE_PARK_FLAG)) { log('bridge 已停放（bridge-parked.off），跳过兜底拉起'); return; }
  const ps = loadPS();
  const now = Date.now();
  if (now - (Number(ps.lastSpawnAt) || 0) < SPAWN_COOLDOWN_MS) {
    log(`兜底拉起被冷却拦下（距上次 ${Math.round((now - ps.lastSpawnAt) / 1000)}s < ${SPAWN_COOLDOWN_MS / 1000}s）`);
    return;
  }
  if (DRY) { log('（dry-run）本应拉起桥接守护'); return; }
  try {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'spawn-hidden.mjs'), 'bridge'],
      { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
    c.unref();
    ps.lastSpawnAt = now;
    savePS(ps);
    log('控制台长期不可用，已兜底拉起桥接守护（start.bat）');
  } catch (e) { log(`拉起桥接守护失败: ${e.message}`); }
}

async function getJson(url, opts) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    const text = await res.text();
    try { return { ok: res.ok, status: res.status, body: JSON.parse(text) }; }
    catch { return { ok: res.ok, status: res.status, body: text }; }
  } catch (e) {
    // 连接被拒 / 超时都归为「不可用」，交由调用方按 ok:false 处理，不让异常冒泡打断轮询
    return { ok: false, status: 0, body: { error: e?.message ?? String(e) } };
  } finally { clearTimeout(t); }
}

/** 机器人在该群是否处于禁言期。禁言期间发送必然被 QQ 以 result=120 拒绝。 */
async function isMutedInGroup(groupId, botUin, snowluma) {
  if (!snowluma?.httpUrl || !snowluma?.accessToken || !botUin) return false;
  try {
    const r = await getJson(`${snowluma.httpUrl}/get_group_member_info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${snowluma.accessToken}` },
      body: JSON.stringify({ group_id: Number(groupId), user_id: Number(botUin), no_cache: true }),
    });
    const ts = Number(r?.body?.data?.shut_up_timestamp) || 0;
    return ts * 1000 > Date.now();
  } catch { return false; }
}

async function botUin(snowluma) {
  if (!snowluma?.httpUrl || !snowluma?.accessToken) return 0;
  try {
    const r = await getJson(`${snowluma.httpUrl}/get_login_info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${snowluma.accessToken}` },
      body: '{}',
    });
    return Number(r?.body?.data?.user_id) || 0;
  } catch { return 0; }
}

async function consoleUp(cfg) {
  const port = Number(cfg?.consolePort) || 3100;
  const token = String(cfg?.consoleToken || '');
  const r = await getJson(`http://127.0.0.1:${port}/api/status?token=${encodeURIComponent(token)}`);
  return r.ok && r.body && r.body.mode !== undefined ? r.body : null;
}

/** 对「有未读且不在禁言」的会话补投唤醒；三元组去重，同日同状态只补一次。 */
async function recoverWakes(cfg, reasonTag) {
  const port = Number(cfg?.consolePort) || 3100;
  const token = encodeURIComponent(String(cfg?.consoleToken || ''));
  const st = await getJson(`http://127.0.0.1:${port}/api/socialV2/states?token=${token}`);
  const convs = Array.isArray(st?.body?.conversations) ? st.body.conversations : [];
  if (!convs.length) { log(`${reasonTag}: 没有可读的会话状态（桥接可能刚起，稍后再试）`); return 0; }

  const uin = await botUin(cfg.snowluma);
  const seen = loadSeen();
  // 跳过原因分类计数（2026-12-15）：兜底文案以前把所有原因并成「均已处理或处于禁言期」，
  // 真睡/冷却/去重全被说成禁言，排查时分不清卡在哪一步。
  const skip = { asleep: 0, muted: 0, processing: 0, cooldown: 0, dedupe: 0 };
  let woke = 0;

  for (const c of convs) {
    const unread = Number(c.unreadCount) || 0;
    if (unread <= 0) continue;
    // 真睡期间不补投：有限睡眠未到期时，未读留到她睡醒那一轮一起处理（2026-11-27）。
    const wc = c.wakeConfig || {};
    const sleepUntil = Date.parse(wc.sleepUntil) || 0;
    if (!wc.infinite && sleepUntil > Date.now()) {
      skip.asleep += 1;
      log(`${reasonTag}: 跳过 ${c.key}（她在真睡，${new Date(wc.sleepUntil).toLocaleString('zh-CN')} 才醒）`);
      continue;
    }
    // 睡醒首轮（2026-12-15）：真睡刚结束的 5 分钟内豁免冷却/去重。否则睡醒那一刻正好撞上
    // 「刚补投过」的冷却窗口，群里压着的消息就一直挂着没人接。
    const justWoke = sleepUntil > 0 && Date.now() - sleepUntil < 5 * 60_000;
    const lastActive = Math.max(Number(c.lastAiReplyAt) || 0, Number(c.wakeConfig?.lastWakeAt) || 0);
    const lastReply = Number(c.lastAiReplyAt) || 0;
    const firstUnreadAt = Number(c.firstUnreadAt) || 0;
    const dedupeKey = `${c.key}|${unread}|${lastReply}`;
    if (!justWoke && seen[dedupeKey]) { skip.dedupe += 1; continue; } // 这个未读批次已经补投过
    // 会话级冷却：去重 key 带未读数，群里消息一直在进时这个 key 一直在变，
    // 等于每轮都能补投一次。补过一次就按会话冷却，别把"补投"做成"每分钟叫一遍"。
    const coolKey = `cooldown|${c.key}`;
    const cooledAt = Number(seen[coolKey]) || 0;
    if (!justWoke && cooledAt && Date.now() - cooledAt < STALE_COOLDOWN_MS) {
      skip.cooldown += 1;
      log(`${reasonTag}: 跳过 ${c.key}（${Math.round((Date.now() - cooledAt) / 60000)} 分钟前刚补投过，冷却 ${Math.round(STALE_COOLDOWN_MS / 60000)} 分钟）`);
      continue;
    }
    // 判据纠错（2026-11-30）：「仍在处理中」必须拿**这批未读的到达时间**比，
    // 不能只看上次回复/唤醒。旧写法把「21:04 回过 + 21:05 又来新消息」也判成
    // 仍在处理中，于是每分钟跳过，与投递链的回合等待形成死结（实测卡 7 分钟）。
    // 只有未读早于最后一次处理、且那次处理还在 10 分钟内，才算真的在处理中。
    // 老桥接没有 firstUnreadAt 字段时回退旧判据，避免升级窗口里乱补投。
    const processingStill = firstUnreadAt > 0
      ? (lastActive > firstUnreadAt && Date.now() - lastActive < STALE_UNREAD_MS)
      : (lastActive > 0 && Date.now() - lastActive < STALE_UNREAD_MS);
    if (processingStill) {
      skip.processing += 1;
      log(`${reasonTag}: 跳过 ${c.key}（未读 ${unread} 条到达于 ${new Date(firstUnreadAt || lastActive).toLocaleTimeString('zh-CN')}，早于上次处理，仍在处理中）`);
      continue;
    }

    if (c.key.startsWith('group:')) {
      const gid = c.key.split(':')[1];
      // 先看本地冷却，避免每轮都去问 QQ 接口；10 分钟内查过是禁言就沿用结论
      const mutedAt = Number(seen[`muted|${c.key}`]) || 0;
      if (!justWoke && mutedAt && Date.now() - mutedAt < MUTED_RETRY_MS) {
        skip.muted += 1;
        log(`${reasonTag}: 跳过 ${c.key}（${Math.round((Date.now() - mutedAt) / 60000)} 分钟前查过：群里机器人被禁言）`);
        continue;
      }
      if (await isMutedInGroup(gid, uin, cfg.snowluma)) {
        skip.muted += 1;
        seen[`muted|${c.key}`] = Date.now(); // 只挡 10 分钟，解禁后还能补投
        log(`${reasonTag}: 跳过 ${c.key}（机器人被群管理禁言，发送必被 result=120 拒绝，${MUTED_RETRY_MS / 60000} 分钟内不再试）`);
        continue;
      }
    }

    if (DRY) { log(`${reasonTag}: （dry-run）将唤醒 ${c.key}，未读 ${unread} 条`); continue; }

    const r = await getJson(`http://127.0.0.1:${port}/api/socialV2/wake?token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // 用专用原因而不是 private/replyCheck：前者的提示词会走"有人找你"的通用唤醒，
      // 后者干脆谎称"你刚刚发送过消息"（她上一条可能是一小时前）。staleUnread 的文案
      // 如实说"这里压了一批未读，兜底叫你一次"，她才不会以为有人刚叫她。
      body: JSON.stringify({ key: c.key, reason: 'staleUnread' }),
    });
    if (r.ok && r.body?.ok) {
      woke += 1;
      seen[dedupeKey] = Date.now();
      seen[coolKey] = Date.now();
      log(`${reasonTag}: 已补投唤醒 ${c.key}（未读 ${unread} 条）`);
    } else {
      log(`${reasonTag}: 补投失败 ${c.key} -> HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    }
  }

  saveSeen(seen);
  if (!woke) {
    // 文案拆细（2026-12-15）：不再一句话盖成「均已处理或处于禁言期」，谁挡的、挡了几个都写出来。
    const why = [];
    if (skip.asleep) why.push(`真睡中 ${skip.asleep}`);
    if (skip.muted) why.push(`群禁言 ${skip.muted}`);
    if (skip.processing) why.push(`在处理中 ${skip.processing}`);
    if (skip.cooldown) why.push(`冷却中 ${skip.cooldown}`);
    if (skip.dedupe) why.push(`这批已补过 ${skip.dedupe}`);
    log(`${reasonTag}: 无需补投（${why.length ? why.join('、') : '没有未读'}）`);
  }
  return woke;
}

async function tick() {
  const cfg = readCfg();
  const ps = loadPS();
  const status = await consoleUp(cfg);

  if (!status) {
    ps.miss = (Number(ps.miss) || 0) + 1;
    log(`控制台不可用（第 ${ps.miss} 轮${ONCE ? '，--once 模式' : ''}）`);
    // --once 由计划任务每 2 分钟调一次，调度器本身就是防抖，不必再等 3 轮；
    // 但仍受 SPAWN_COOLDOWN_MS 约束，避免连续拉起造成双实例。
    const need = ONCE ? 1 : SPAWN_AFTER_MISSES;
    if (ps.miss >= need) {
      ps.miss = 0;
      savePS(ps);
      if (!imageAlive('node.exe')) log('连 node 进程都没有，疑似整条链停了');
      spawnBridgeGuard();
      return;
    }
    savePS(ps);
    return;
  }
  ps.miss = 0;

  const pid = readBridgePid();
  const lastPid = Number(ps.lastPid) || 0;
  const restarted = pid > 0 && lastPid > 0 && pid !== lastPid;
  if (pid > 0) ps.lastPid = pid;

  // 首次观测到 PID 只建立基线、不补投 —— 避免守护刚上线就给别人发一堆
  // 陈年未读的回复。真正的补投由「PID 更换」或下方超时兜底触发。
  if (!ps.baselineDone && pid > 0) {
    ps.baselineDone = true;
    savePS(ps);
    log(`建立基线（当前桥接 PID ${pid}），不补投历史未读`);
    return;
  }
  savePS(ps);

  if (restarted) {
    log(`检测到桥接实例更换（PID ${pid}），${Math.round(SETTLE_MS / 1000)}s 后检查遗留未读`);
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    await recoverWakes(readCfg(), '重启补投');
    return;
  }

  // 无重启但长期未读：兜底（应对"唤醒计划被别的路径吃掉"的其它形态）
  const port = Number(cfg?.consolePort) || 3100;
  const token = encodeURIComponent(String(cfg?.consoleToken || ''));
  const st = await getJson(`http://127.0.0.1:${port}/api/socialV2/states?token=${token}`);
  const stale = (st?.body?.conversations || []).filter((c) => {
    const unread = Number(c.unreadCount) || 0;
    if (unread <= 0) return false;
    // 判据纠错（2026-11-30）：等待起点 = 这批未读**最早一条**的到达时间。
    // 旧判据用 max(lastAiReplyAt, lastWakeAt)，于是「刚回过 + 又来新消息」的会话
    // 会被当成刚活动过，永远进不了 stale 列表 —— 投递链暂存 + 兜底跳过 = 死结。
    // 真正在处理的会话由 recoverWakes 里的「未读早于上次处理」判据负责跳过；
    // 这里只负责挑出「未读本身已经压了十分钟以上」的会话。
    const firstUnreadAt = Number(c.firstUnreadAt) || 0;
    const lastActive = Math.max(Number(c.lastAiReplyAt) || 0, Number(c.wakeConfig?.lastWakeAt) || 0);
    const waitSince = firstUnreadAt || lastActive;
    return waitSince > 0 && Date.now() - waitSince > STALE_UNREAD_MS;
  });
  if (stale.length) {
    log(`${stale.length} 个会话未读超 ${Math.round(STALE_UNREAD_MS / 60000)} 分钟未回复，走兜底补投`);
    await recoverWakes(cfg, '超时补投');
  }
}

// ---- 单实例锁 ----
function acquireLock() {
  try {
    const old = fs.readFileSync(LOCK_PATH, 'utf8').trim();
    if (old && old !== String(process.pid)) {
      const out = execFileSync(EXE('tasklist'), ['/fi', `PID eq ${old}`],
        { encoding: 'utf8', timeout: 8000, windowsHide: true });
      if (/node\.exe/i.test(out)) {
        log(`已有 wake-guard 在跑（PID ${old}），本实例退出`);
        process.exit(0);
      }
    }
  } catch { /* 锁不存在或损坏 → 覆盖 */ }
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(LOCK_PATH, String(process.pid));
}
function releaseLock() {
  try {
    if (Number(fs.readFileSync(LOCK_PATH, 'utf8').trim()) === process.pid) fs.unlinkSync(LOCK_PATH);
  } catch {}
}

acquireLock();
process.on('exit', releaseLock);
process.on('SIGINT', () => { releaseLock(); process.exit(0); });
process.on('SIGTERM', () => { releaseLock(); process.exit(0); });

log(`启动 (PID ${process.pid}, 间隔 ${INTERVAL_MS}ms, 静置 ${SETTLE_MS / 1000}s${DELAY_MS ? `, 延迟 ${DELAY_MS / 1000}s` : ''}${DRY ? ', dry-run' : ''})`);

if (DELAY_MS) await new Promise((r) => setTimeout(r, DELAY_MS));

while (true) {
  try { await tick(); } catch (e) { log(`轮询异常: ${e?.message ?? e}`); }
  if (ONCE) break;
  await new Promise((r) => setTimeout(r, INTERVAL_MS));
}
