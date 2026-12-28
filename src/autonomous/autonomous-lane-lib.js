// 单车道闸门（2026-12-14「不添堵」口径）：同一时刻只允许一个重动作。
// 纪律：轻动作永远 run（CPU 再高也照跑，这是本次口径的核心）；
// 重动作遇车道被占 / 前台忙 → defer（排队等下一个空档），不是 block、不是拒绝；
// 只有 killSwitch/冻结才 block（判定在调用方，这里只留接口）。
// 车道文件用 fs.openSync(..., 'wx') 原子占位，持有者过期可被接管。
import fs from 'node:fs';
import path from 'node:path';

export const LANE_DEFAULTS = Object.freeze({
  ttlMs: 5 * 60 * 1000,       // 单次重动作占位上限；超过可被下一个接管
  deferWaitMs: 5 * 60 * 1000 // 前台忙时指向下一个空档（5 分钟，可配）
});

// 重动作集合：只列仓库里真实存在的动作名。
// 已对齐 config.autonomous.beat 的 quietActions/deepActions 与
// autonomous-exec-lib.js 的执行器表（write_playground/list_windows/read_file 为本地轻操作，不入道）；
// 仓库里没有 web_open/browser/video/watch 这类动作，不臆造。
export const HEAVY_ACTIONS = new Set([
  'draw',        // 生图 API：几十秒~几分钟，占网络与模型档
  'sing',        // RVC/语音渲染：吃 CPU、写音频文件
  'screenshot',  // 全屏截图：读屏落盘
  'web_read',    // 同步网络请求，占带宽
  'open_app'     // 起新应用实例，占资源（浏览器/播放只允许一个实例）
]);

export function isHeavyAction(action) {
  return HEAVY_ACTIONS.has(String(action || ''));
}

const LANE_FILE = 'heavy-lane.json';

function lanePath(stateDir) {
  return path.join(stateDir, LANE_FILE);
}

function readLaneFile(p) {
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

/**
 * 尝试占道。wx 原子占位；已有持有者未过期 → acquired:false（排队，不抢）；
 * 持有者过期 → 接管并记 staleTakeover:true。
 * @param {{stateDir:string, action:string, ttlMs?:number, now?:number, owner?:string}} opts
 * @returns {{acquired:boolean, staleTakeover?:boolean, lane:object|null, reason?:string}}
 */
export function acquireHeavyLane({ stateDir, action, ttlMs = LANE_DEFAULTS.ttlMs, now = Date.now(), owner = `pid:${process.pid}` } = {}) {
  if (!stateDir) throw new Error('acquireHeavyLane: stateDir 必填');
  const p = lanePath(stateDir);
  fs.mkdirSync(stateDir, { recursive: true });
  const expiresAt = Number(now) + Number(ttlMs);
  const lane = { action: String(action || ''), owner, since: Number(now), expiresAt, ttlMs: Number(ttlMs), staleTakeover: false };

  const tryPlace = () => {
    const fd = fs.openSync(p, 'wx');
    try {
      fs.writeFileSync(fd, JSON.stringify(lane, null, 2), 'utf8');
      return lane;
    } finally { fs.closeSync(fd); }
  };

  try {
    const placed = tryPlace();
    return { acquired: true, staleTakeover: false, lane: placed };
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  // 已有占位：未过期 → 排队；过期 → 接管。
  const existing = readLaneFile(p);
  const expired = !existing || !Number.isFinite(Number(existing.expiresAt)) || Number(now) >= Number(existing.expiresAt);
  if (!expired) {
    return { acquired: false, reason: 'lane-busy', lane: existing };
  }
  // 陈旧接管：删掉旧占位再占；若窗口期被别人抢先，则按占道失败处理。
  try { fs.unlinkSync(p); } catch { /* 已被删，继续抢 */ }
  try {
    const placed = tryPlace();
    return { acquired: true, staleTakeover: true, lane: placed };
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    return { acquired: false, reason: 'lane-busy', lane: readLaneFile(p) };
  }
}

/** 放道：只放自己占的（owner 不符不动别人的车道）。 */
export function releaseHeavyLane({ stateDir, owner } = {}) {
  const p = lanePath(stateDir);
  const lane = readLaneFile(p);
  if (!lane) return { released: false, reason: 'no-lane' };
  if (owner !== undefined && lane.owner !== owner) {
    return { released: false, reason: 'not-owner', lane };
  }
  try { fs.unlinkSync(p); } catch { return { released: false, reason: 'unlink-failed', lane }; }
  return { released: true, lane };
}

/** 读车道状态（不占不放）。 */
export function readHeavyLane(stateDir, now = Date.now()) {
  const lane = readLaneFile(lanePath(stateDir));
  if (!lane) return { held: false, lane: null };
  const expired = !Number.isFinite(Number(lane.expiresAt)) || Number(now) >= Number(lane.expiresAt);
  return { held: !expired, expired, lane };
}

/**
 * 纯函数闸门：这一步动作现在怎么跑。零 I/O。
 * @param {{action:string, snapshot?:object|null, lane?:object|null, now?:number,
 *   deferWaitMs?:number, blocked?:boolean}} opts
 * @returns {{mode:'run'|'defer'|'block', waitMs:number, reason:string}}
 */
export function decideActionGate({ action, snapshot = null, lane = null, now = Date.now(), deferWaitMs = LANE_DEFAULTS.deferWaitMs, blocked = false } = {}) {
  const act = String(action || '');
  // 唯一 block 来源：killSwitch/冻结（调用方判定后传 blocked=true）。
  if (blocked === true) {
    return { mode: 'block', waitMs: 0, reason: 'killSwitch/冻结，拒绝执行' };
  }
  // 轻动作：永远 run，CPU 再高、车道再忙都不拦。
  if (!isHeavyAction(act)) {
    return { mode: 'run', waitMs: 0, reason: `轻动作 ${act} 永不受阻` };
  }
  // 车道被别人占（未过期）→ defer，等剩余 ttl 排空，不抢。
  const held = lane && lane.held === true && Number.isFinite(Number(lane.lane?.expiresAt));
  if (held) {
    const waitMs = Math.max(0, Number(lane.lane.expiresAt) - Number(now));
    return { mode: 'defer', waitMs, reason: `重动作 ${act}：车道被 ${lane.lane.action} 占用，等 ${Math.round(waitMs / 1000)}s` };
  }
  // 前台 active-heavy（游戏/渲染/编译/虚拟机）或 meeting（会议）→ defer 到下一个空档。
  const fg = snapshot && typeof snapshot.foreground === 'object' && snapshot.foreground ? snapshot.foreground.class : null;
  if (fg === 'active-heavy' || fg === 'meeting') {
    return { mode: 'defer', waitMs: Number(deferWaitMs), reason: `重动作 ${act}：前台 ${fg}，排到下一个空档（${Math.round(Number(deferWaitMs) / 1000)}s）` };
  }
  // 车道空、前台不忙 → run。CPU 高于阈值也照跑，由外部把 tickMs 调大降频，不在此拒绝。
  return { mode: 'run', waitMs: 0, reason: `重动作 ${act}：车道空、前台不忙，放行（高负载由外部降频）` };
}
