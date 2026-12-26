// M1 · 离场判定（presence）——DSH大肥鱼「离场自主生活」MVP 的第一个模块。
//
// 职责仅一个：把「输入 / 锁屏 / 桥接回合在途」三类信号，判成四个状态之一。
// 不触发任何动作、不碰真实输入、不做任何 I/O——纯函数，信号全部由调用方注入。
// 这样既能用假信号做 TDD，又能接 lib-busy 的 busySnapshot.gapMin 做真实判定。
//
// 分层判定的核心是「防误触发」：
//   · 回合在途（roundActive=true）时，哪怕空闲超 20min 也判 PRESENT——
//     模型正在生成/刚发过言，人可能在看屏幕，这时候启动自主探索就是打扰。
//   · 信号缺失一律保守 PRESENT——宁可不自主，不可误判离开。
//   · 锁屏只是辅助信号，不单独把人判成离开（锁屏 3min 仍只是疑似）。
//
// 状态机：PRESENT → SUSPECT → AWAY → RETURNED → PRESENT
//   SUSPECT = 空闲≥suspectMs（疑似）  AWAY = 空闲≥awayMs（确认）
//   RETURNED = 从 AWAY 检测到输入/解锁，进入 returnGraceMs 归位窗口。

export const PRESENCE_DEFAULTS = Object.freeze({
  enabled: true,
  suspectMs: 3 * 60 * 1000,          // 3 分钟疑似空闲
  awayMs: 20 * 60 * 1000,            // 20 分钟确认离开
  returnGraceMs: 5 * 1000,           // 回来 5 秒归位窗口
  minSignalMs: 1000                  // 信号去抖下限
});

export const PRESENCE_STATES = Object.freeze(['PRESENT', 'SUSPECT', 'AWAY', 'RETURNED']);

/** 读 config.json 的 autonomous.presence，带 clamp。 */
export function resolvePresenceConfig(cfg) {
  const raw = cfg?.autonomous?.presence;
  if (raw === false) return { ...PRESENCE_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  const suspectMs = num(r.suspectMs, PRESENCE_DEFAULTS.suspectMs, 1000, 6 * 3600_000);
  return {
    enabled: r.enabled !== false,
    suspectMs,
    // away 必须 ≥ suspect，否则分层塌成一层
    awayMs: Math.max(suspectMs, num(r.awayMs, PRESENCE_DEFAULTS.awayMs, suspectMs, 24 * 3600_000)),
    returnGraceMs: num(r.returnGraceMs, PRESENCE_DEFAULTS.returnGraceMs, 1000, 60_000),
    minSignalMs: num(r.minSignalMs, PRESENCE_DEFAULTS.minSignalMs, 0, 60_000)
  };
}

function finite(v, d = 0) {
  // null / '' 会被 Number() 转成 0，那是合法时间戳（1970）——必须当成「无效」。
  if (v === null || v === undefined || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/**
 * 判一次状态。
 * @param {{
 *   signals?: { lastInputAt?:number|null, locked?:boolean|null,
 *               roundActive?:boolean|null, busyGapMin?:number|null },
 *   prev?: {state:string, since:number, why:string}|null,
 *   cfg?: object, at?: number
 * }} opts
 * @returns {{state:string, why:string, since:number, changed:boolean, idleMs:number}}
 */
export function classifyPresence({ signals = {}, prev = null, cfg, at = Date.now() } = {}) {
  const c = resolvePresenceConfig(cfg);
  const now = finite(at, Date.now());
  const s = signals && typeof signals === 'object' ? signals : {};

  const lastInput = finite(s.lastInputAt, NaN);
  const busyGap = finite(s.busyGapMin, NaN);
  const roundActive = s.roundActive === true ? true : s.roundActive === false ? false : null;
  const locked = s.locked === true;

  // 空闲时长：优先本机输入时间；缺失时用 lib-busy 的 gapMin 兜底。
  let idleMs;
  let fromSignal;
  if (Number.isFinite(lastInput)) {
    idleMs = Math.max(0, now - lastInput);
    fromSignal = '输入';
  } else if (Number.isFinite(busyGap)) {
    idleMs = Math.max(0, busyGap * 60_000);
    fromSignal = '桥日志';
  } else {
    // 信号不足——保守 PRESENT。
    return result('PRESENT', '信号不足，保守判定在场', prev, now, 0, c);
  }

  const prevState = prev && PRESENCE_STATES.includes(prev?.state) ? prev.state : 'PRESENT';

  // ① 回合在途：只在本机键鼠还没空闲到离场阈值时一票否决。
  //    2026-12-07 用户指出：QQ 有消息 = 机器在忙，不等于人在电脑前。
  //    原来无条件一票否决会把离场永久锁死——她自己发言也会刷 roundActive，
  //    等于自己的动作把自己的自主时段关掉（自指死锁）。
  //    在场只能由人的键鼠输入证明；空闲已 ≥ awayMs 就判离开，机器活动不反证。
  if (roundActive === true && idleMs < c.awayMs) {
    return result('PRESENT', '桥接回合在途，不判离开', prev, now, idleMs, c);
  }

  // ② 从 AWAY 回来 → RETURNED（给归位层一个 ≤5s 的窗口）。
  if (prevState === 'AWAY' && idleMs < c.awayMs) {
    return result('RETURNED', locked ? '锁屏解除，回来了' : '检测到输入，回来了', prev, now, idleMs, c);
  }

  // ③ RETURNED 窗口内保持，超时回 PRESENT（归位完成）。
  if (prevState === 'RETURNED') {
    const since = finite(prev?.since, now);
    if (now - since <= c.returnGraceMs) {
      return result('RETURNED', '归位窗口内', prev, now, idleMs, c);
    }
    return result('PRESENT', '归位完成', prev, now, idleMs, c);
  }

  // ④ 常规分层。
  if (idleMs >= c.awayMs) {
    return result('AWAY', `确认离开：${fromSignal}已空闲 ${Math.round(idleMs / 60000)} 分钟`, prev, now, idleMs, c);
  }
  if (idleMs >= c.suspectMs) {
    return result('SUSPECT', `疑似空闲：${fromSignal}已空闲 ${Math.round(idleMs / 60000)} 分钟`, prev, now, idleMs, c);
  }
  return result('PRESENT', fromSignal ? `刚有${fromSignal}` : '在场', prev, now, idleMs, c);
}

function result(state, why, prev, now, idleMs, c) {
  const prevState = prev && PRESENCE_STATES.includes(prev?.state) ? prev.state : null;
  const changed = prevState !== state;
  return {
    state,
    why,
    since: changed ? now : finite(prev?.since, now),
    changed,
    idleMs
  };
}
