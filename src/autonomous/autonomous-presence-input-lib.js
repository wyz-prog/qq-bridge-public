// 真实输入判定：给 --loop 供真实 presence 信号，不再写死 AWAY。
// 三路信号：① Windows GetLastInputInfo（本机键鼠空闲） ② 锁屏（OpenInputDesktop）
//           ③ 桥接回合在途（busySnapshot.gapMin / lastAiReplyAt）
// 边界：本模块只采集信号 + 调纯函数 classifyPresence，不写审计、不触发任何动作。
// 信号全缺一律保守 PRESENT（宁可不自主，不可误判离开）——沿用 presence-lib 的红线。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { classifyPresence, resolvePresenceConfig } from './autonomous-presence-lib.js';

export const PRESENCE_INPUT_DEFAULTS = Object.freeze({
  roundActiveGapMin: 2,        // 桥日志/发言 < 2min 视为回合在途
  pythonTimeoutMs: 4000,       // ctypes 采集超时（卡住就降级，不拖死心跳）
  stateFileName: 'presence.json'
});

// 解释器候选：python3 常被 Windows 商店存根占位（执行直接 9009 失败），
// 真能跑 ctypes 的是 python / py -3。只认第一个能跑通的，全失败才降级成桥日志兜底。
export const PY_CANDIDATES = Object.freeze([
  { cmd: 'python3', args: [] },
  { cmd: 'python', args: [] },
  { cmd: 'py', args: ['-3'] }
]);

/**
 * 读 Windows 真实键鼠空闲 + 锁屏。python ctypes 直调 user32，零依赖。
 * @returns {{ok:boolean, lastInputAt:number|null, locked:boolean|null, idleMs:number|null, source:string, error?:string}}
 */
export function readWindowsInput(deps = {}) {
  const exec = deps.execFileSync || execFileSync;
  const timeout = Number(deps.timeoutMs) || PRESENCE_INPUT_DEFAULTS.pythonTimeoutMs;
  const py = [
    'import ctypes,time,json',
    'from ctypes import wintypes',
    'class LI(ctypes.Structure):',
    '    _fields_=[("cbSize",wintypes.UINT),("dwTime",wintypes.DWORD)]',
    'li=LI(); li.cbSize=ctypes.sizeof(LI)',
    'ok=ctypes.windll.user32.GetLastInputInfo(ctypes.byref(li))',
    'idle=(ctypes.windll.kernel32.GetTickCount()-li.dwTime)&0xffffffff if ok else None',
    'h=ctypes.windll.user32.OpenInputDesktop(0,False,0x0001)',
    'locked = (h == 0)',
    'if h: ctypes.windll.user32.CloseDesktop(h)',
    'print(json.dumps({"ok":bool(ok),"idleMs":idle,"locked":locked}))',
  ].join('\n');
  let lastErr = null;
  for (const cand of PY_CANDIDATES) {
    try {
      const raw = exec(cand.cmd, [...cand.args, '-c', py], { encoding: 'utf8', timeout });
      const j = JSON.parse(String(raw).trim().split('\n').pop());
      if (!j || !j.ok || typeof j.idleMs !== 'number' || j.idleMs < 0) {
        lastErr = new Error('采样无效');
        continue;
      }
      const now = (deps.now || Date.now)();
      return {
        ok: true,
        lastInputAt: now - j.idleMs,
        locked: j.locked === true,
        idleMs: j.idleMs,
        source: 'GetLastInputInfo'
      };
    } catch (e) {
      lastErr = e;
    }
  }
  return {
    ok: false, lastInputAt: null, locked: null, idleMs: null,
    source: 'GetLastInputInfo', error: String(lastErr?.message || lastErr || '无可用解释器')
  };
}

/**
 * 读桥接回合在途。优先用注入的 readBridgeRound，否则动态加载 lib-busy 的 busySnapshot。
 * @returns {{ok:boolean, gapMin:number|null, roundActive:boolean|null, source:string, error?:string}}
 */
export async function readBridgeRound(deps = {}) {
  const now = (deps.now || Date.now)();
  const threshold = Number(deps.roundActiveGapMin) || PRESENCE_INPUT_DEFAULTS.roundActiveGapMin;
  let snap;
  if (typeof deps.busySnapshot === 'function') {
    snap = await deps.busySnapshot();
  } else {
    try {
      const m = await import('../../scripts/lib-busy.mjs');
      snap = await m.busySnapshot();
    } catch (e) {
      return { ok: false, gapMin: null, roundActive: null, source: 'busySnapshot', error: String(e?.message || e) };
    }
  }
  if (!snap || !Number.isFinite(snap.gapMin)) {
    return { ok: false, gapMin: null, roundActive: null, source: 'busySnapshot', error: '无有效 gapMin' };
  }
  const replyAt = Number(snap.replyAt || 0);
  const replyGapMin = replyAt > 0 ? Math.max(0, (now - replyAt) / 60000) : Infinity;
  const roundActive = snap.gapMin < threshold || replyGapMin < threshold;
  return { ok: true, gapMin: snap.gapMin, roundActive, source: 'busySnapshot' };
}

/**
 * 合成 signals。两路采集可注入（TDD），也可真采。
 * @returns {{signals:object, sources:string[], win:object, bridge:object}}
 */
export async function collectPresenceSignals({ cfg = {}, deps = {}, at = Date.now() } = {}) {
  const now = typeof deps.now === 'function' ? deps.now : () => at;
  const win = typeof deps.readWindowsInput === 'function'
    ? deps.readWindowsInput()
    : readWindowsInput({ ...deps, now });
  const bridge = typeof deps.readBridgeRound === 'function'
    ? await deps.readBridgeRound()
    : await readBridgeRound({ ...deps, now });
  const signals = {
    lastInputAt: win && win.ok ? win.lastInputAt : null,
    locked: win && win.ok ? win.locked : null,
    roundActive: bridge && bridge.ok ? bridge.roundActive : null,
    busyGapMin: bridge && bridge.ok ? bridge.gapMin : null
  };
  const sources = [];
  if (signals.lastInputAt !== null) sources.push('输入');
  if (signals.locked !== null) sources.push('锁屏');
  if (signals.busyGapMin !== null) sources.push('桥日志');
  return { signals, sources, win: win || {}, bridge: bridge || {} };
}

/** 用真实信号判一次 presence（薄包装纯函数）。 */
export function classifyPresenceWithInput({ signals = {}, prev = null, cfg = {}, at = Date.now() } = {}) {
  return classifyPresence({ signals, prev, cfg, at });
}

/**
 * 一次心跳：读磁盘 prev → 判状态 → 写回（dry 不写）。
 * @returns {{state:string, why:string, since:number, changed:boolean, idleMs:number, prev:object|null}}
 */
export function registerPresenceHeartbeat({ file, prev = null, signals = {}, cfg = {}, at = Date.now(), dry = false } = {}) {
  let cached = prev;
  if (!dry && file && fs.existsSync(file)) {
    try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cached = null; }
  }
  const r = classifyPresenceWithInput({ signals, prev: cached, cfg, at });
  if (!dry && file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ state: r.state, since: r.since, why: r.why, at }), 'utf8');
    fs.renameSync(tmp, file);
  }
  return { ...r, prev: cached };
}

/** 给 CLI 用：判一次 presence，返回 state 和展示用 detail。 */
export async function presenceForHeartbeat({ cfg = {}, deps = {}, at = Date.now(), stateFile = null, dry = false, forceAway = false } = {}) {
  if (forceAway) {
    return { state: 'AWAY', why: '--away 强制（测试）', idleMs: 0, signals: {}, sources: [], forced: true };
  }
  const c = await collectPresenceSignals({ cfg, deps, at });
  const r = registerPresenceHeartbeat({
    file: stateFile,
    prev: null,
    signals: c.signals,
    cfg,
    at,
    dry
  });
  return { ...r, signals: c.signals, sources: c.sources, win: c.win, bridge: c.bridge };
}

export { resolvePresenceConfig };
