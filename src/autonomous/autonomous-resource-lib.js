// T8 资源降频（2026-12-14「不添堵」口径变更：从一刀切禁掉改为降频排队）。
// 旧口径：CPU>40% / 离电 → 整体静默（paused=true，整轮 return）。
// 新口径：高负载/离电只降频（throttle=2、deferHeavy=true），轻动作照跑，重动作排队，
//   allow 必须为 true；只有信号缺失（无快照/快照过期/信号非法）才 fail-closed 暂停。
// 纪律：降频只动体验层节拍与重动作排队，审计照常；总闸默认关；判定层纯函数、零 I/O。
import fs from 'node:fs';
import path from 'node:path';

export const RESOURCE_DEFAULTS = Object.freeze({
  enabled: false,             // 总闸默认关
  maxCpuPct: 15,
  pauseOnBattery: true,
  pauseOnHighLoad: true,
  normalTickMs: 1000,
  throttleTickMs: 5000,
  consoleRefreshMs: 5000,
  // 快照有效期：超过这个时间没采样，一律当信号缺失（fail-closed），
  // 防止采样器停摆后一份旧的 NORMAL 快照被无限复用。
  maxAgeMs: 60 * 60 * 1000
});

export const RESOURCE_STATES = Object.freeze(['NORMAL', 'ON_BATTERY', 'HIGH_LOAD', 'SIGNAL_MISSING', 'FOREGROUND']);

export function resolveResourceConfig(cfg = {}) {
  const raw = cfg?.autonomous?.resources;
  if (raw === false) return { ...RESOURCE_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    // 必须显式 enabled:true 才启用——总闸默认关，配置块存在不等于授权。
    enabled: r.enabled === true,
    maxCpuPct: num(r.maxCpuPct, RESOURCE_DEFAULTS.maxCpuPct, 1, 100),
    pauseOnBattery: r.pauseOnBattery !== false,
    pauseOnHighLoad: r.pauseOnHighLoad !== false,
    normalTickMs: num(r.normalTickMs, RESOURCE_DEFAULTS.normalTickMs, 250, 60_000),
    throttleTickMs: num(r.throttleTickMs, RESOURCE_DEFAULTS.throttleTickMs, 1000, 120_000),
    consoleRefreshMs: num(r.consoleRefreshMs, RESOURCE_DEFAULTS.consoleRefreshMs, 1000, 60_000),
    maxAgeMs: num(r.maxAgeMs, RESOURCE_DEFAULTS.maxAgeMs, 60_000, 24 * 3600 * 1000)
  };
}

// 唯一判定实现：前端与桥接都通过 API 复用，不在两处各写一套阈值。
// 2026-12-14 口径：paused 只留给 SIGNAL_MISSING（fail-closed）与 FOREGROUND（presence 硬门）；
// HIGH_LOAD / ON_BATTERY 不再 paused，改为 throttle=2 + deferHeavy=true，allow 保持 true。
export function classifyResource({ signals = {}, cfg = {}, at = Date.now() } = {}) {
  const c = resolveResourceConfig(cfg);
  const s = signals && typeof signals === 'object' ? signals : {};
  const fg = s.foreground && typeof s.foreground === 'object' ? s.foreground : null;
  const fgClass = fg && typeof fg.class === 'string' ? fg.class : null;
  // 前台游戏/会议：重动作排队（轻动作照跑）。
  const fgDeferHeavy = fgClass === 'active-heavy' || fgClass === 'meeting';

  const boot = (state, reason, auditEvent) => {
    // paused 收窄：只有信号缺失（fail-closed）与 presence 前台硬门才暂停；
    // 高负载/离电是降频不是停工。
    const paused = state === 'SIGNAL_MISSING' || state === 'FOREGROUND';
    const throttle = (state === 'HIGH_LOAD' || state === 'ON_BATTERY') ? 2
      : (s.consoleViewing === true ? 1 : 0);
    const deferHeavy = !paused && (state === 'HIGH_LOAD' || state === 'ON_BATTERY' || fgDeferHeavy);
    const throttled = throttle > 0;
    return {
      state,
      reason,
      auditEvent,
      paused,
      throttle,
      deferHeavy,
      consoleViewing: s.consoleViewing === true,
      tickMs: throttled ? c.throttleTickMs : c.normalTickMs,
      consoleRefreshMs: throttled ? c.consoleRefreshMs : c.normalTickMs,
      battery: s.battery && typeof s.battery === 'object' ? {
        onBattery: Boolean(s.battery.onBattery),
        level: Number.isFinite(Number(s.battery.level)) ? Number(s.battery.level) : null
      } : null,
      cpuPct: typeof s.cpuPct === 'number' && Number.isFinite(s.cpuPct) ? s.cpuPct : null,
      foreground: fg ? {
        ok: fg.ok !== false,
        process: fg.process ?? null,
        class: fgClass,
        heavy: fg.heavy === true,
        privacyNoCapture: fg.privacyNoCapture === true,
        // 2026-12-25：采样失败要留下原因。原来失败只写 ok:false，reason 被这里丢掉，
        // 快照里只剩「ok:false」→ 谁都看不出是 python 找不到还是窗口拿不到。
        reason: fg.ok === false ? (String(fg.reason ?? '').slice(0, 160) || '未给出原因') : null,
        // 同一个坑：失败时 fg.idleMs 是 null，Number(null)=0 且 isFinite(0)=true，
        // 于是快照里写出 idleMs:0（"刚刚有输入"），比 null 更误导。null 必须原样留着。
        idleMs: fg.idleMs === null || fg.idleMs === undefined
          ? null
          : (Number.isFinite(Number(fg.idleMs)) ? Number(fg.idleMs) : null),
        at: Number.isFinite(Number(fg.at)) ? Number(fg.at) : null
      } : null,
      enabled: c.enabled,
      at
    };
  };

  // 前台有输入：presence 已判 PRESENT，自主流程本来就不触发——不重复写审计。
  if (s.foregroundInput === true) return boot('FOREGROUND', '前台有输入，自主流程不触发', null);

  const battery = s.battery;
  const cpu = s.cpuPct;
  const cpuValid = typeof cpu === 'number' && Number.isFinite(cpu);
  const batteryValid = battery && typeof battery === 'object' && typeof battery.onBattery === 'boolean';

  // fail-closed：关键信号缺失或非法，保守暂停；宁可不自主，不可在资源不明时硬跑。
  if (!cpuValid || !batteryValid) {
    return c.pauseOnHighLoad
      ? boot('SIGNAL_MISSING', '资源信号缺失，保守按高负载处理', 'PAUSE_LOAD')
      : boot('SIGNAL_MISSING', '资源信号缺失（高负载暂停未启用，按正常节拍）', null);
  }
  // 离电：降频排队，不停工（旧口径是 paused=true 整体静默）。
  if (c.pauseOnBattery && battery.onBattery) return boot('ON_BATTERY', '电池供电，降频排队（不停工）', 'PAUSE_BATTERY');
  // 高负载：降频排队，不停工；轻动作照跑，重动作由车道闸门排队。
  if (c.pauseOnHighLoad && cpu > c.maxCpuPct) return boot('HIGH_LOAD', `CPU ${cpu}% > 阈值 ${c.maxCpuPct}%，降频排队（不停工）`, 'PAUSE_LOAD');
  return boot('NORMAL', '资源充足，正常节拍', null);
}

// 读 CLI 采样器落盘的离线快照；缺失/坏文件返回未采样，不抛错。
export function readResourceSnapshot(stateDir) {
  const miss = {
    sampled: false, state: 'SIGNAL_MISSING', reason: '还没有资源采样快照',
    auditEvent: null, paused: true, throttle: 0, deferHeavy: false,
    foreground: null, tickMs: RESOURCE_DEFAULTS.throttleTickMs,
    consoleRefreshMs: RESOURCE_DEFAULTS.consoleRefreshMs, at: null,
    battery: null, cpuPct: null, enabled: false
  };
  try {
    const p = path.join(stateDir, 'resource.json');
    if (!fs.existsSync(p)) return miss;
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!r || !RESOURCE_STATES.includes(r.state)) return miss;
    return { ...r, sampled: true };
  } catch { return miss; }
}

// 执行前闸门：把 T8 判定接到真实执行链路上（2026-12-06；2026-12-14 改降频排队口径）。
// 判定口径与 classifyResource 保持一致：**信号缺失/快照过期 fail-closed（allow=false）；
// 高负载/离电只降频排队，allow=true**（旧口径在这两种状态整体静默，已废除）。
// mode: 'off'（总闸关）| 'throttle'（降频，放行但放慢节拍）| 'run'（正常放行）。
export function resourceGate({ stateDir, cfg = {}, at = Date.now() } = {}) {
  const c = resolveResourceConfig(cfg);
  if (!c.enabled) {
    return {
      allow: true, enabled: false, state: 'DISABLED', mode: 'off',
      throttle: 0, deferHeavy: false, paused: false,
      reason: '资源降频未启用（autonomous.resources.enabled=false）'
    };
  }
  const snapshot = readResourceSnapshot(stateDir);
  if (!snapshot.sampled) {
    return {
      allow: false, enabled: true, state: 'SIGNAL_MISSING', mode: 'off',
      throttle: 0, deferHeavy: false, paused: true,
      reason: '资源信号缺失（没有采样快照），按高负载 fail-closed',
      auditEvent: 'PAUSE_LOAD', snapshot
    };
  }
  const sampledAt = Number(snapshot.at);
  if (!Number.isFinite(sampledAt) || at - sampledAt > c.maxAgeMs) {
    const mins = Number.isFinite(sampledAt) ? Math.round((at - sampledAt) / 60000) : null;
    return {
      allow: false, enabled: true, state: 'SIGNAL_MISSING', mode: 'off',
      throttle: 0, deferHeavy: false, paused: true,
      reason: mins == null
        ? `资源快照缺少采样时间，按高负载 fail-closed`
        : `资源快照已过期 ${mins} 分钟（上限 ${Math.round(c.maxAgeMs / 60000)} 分钟），按高负载 fail-closed`,
      auditEvent: 'PAUSE_LOAD', snapshot
    };
  }
  if (snapshot.paused) {
    return {
      allow: false, enabled: true, state: snapshot.state, mode: 'off',
      throttle: Number(snapshot.throttle) || 0, deferHeavy: snapshot.deferHeavy === true,
      paused: true,
      reason: snapshot.reason, auditEvent: snapshot.auditEvent ?? 'PAUSE_LOAD', snapshot
    };
  }
  const throttle = Number(snapshot.throttle) || 0;
  return {
    allow: true, enabled: true, state: snapshot.state,
    mode: throttle >= 2 ? 'throttle' : 'run',
    throttle, deferHeavy: snapshot.deferHeavy === true, paused: false,
    reason: snapshot.reason, auditEvent: snapshot.auditEvent ?? null, snapshot
  };
}

// 体验层展示对象：只做字段裁剪与措辞，不重新判定。
export function buildResourceView(snapshot) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {
    sampled: false, state: 'SIGNAL_MISSING', reason: '还没有资源采样快照',
    auditEvent: null, paused: true, tickMs: RESOURCE_DEFAULTS.throttleTickMs,
    consoleRefreshMs: RESOURCE_DEFAULTS.consoleRefreshMs, battery: null, cpuPct: null, at: null
  };
  const labels = {
    NORMAL: '资源充足',
    ON_BATTERY: '电池供电 · 降频排队（不停）',
    HIGH_LOAD: '高负载 · 降频排队（不停）',
    SIGNAL_MISSING: '信号缺失 · 保守暂停',
    FOREGROUND: '前台有人 · 不触发'
  };
  return {
    sampled: Boolean(s.sampled),
    state: s.state,
    label: labels[s.state] || s.state,
    reason: String(s.reason ?? ''),
    auditEvent: s.auditEvent ?? null,
    paused: Boolean(s.paused),
    throttle: Number(s.throttle) || 0,
    deferHeavy: s.deferHeavy === true,
    foreground: s.foreground ?? null,
    tickMs: Number(s.tickMs) || RESOURCE_DEFAULTS.normalTickMs,
    consoleRefreshMs: Number(s.consoleRefreshMs) || RESOURCE_DEFAULTS.consoleRefreshMs,
    battery: s.battery ?? null,
    cpuPct: s.cpuPct ?? null,
    at: s.at ?? null
  };
}
