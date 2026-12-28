// 自主节拍：冷却、每日上限、允许休息；意图必带决策原因。
// 纯函数，不碰真实系统。闸门：presence.state !== PRESENT 且 idle >= idleMs。

// P2 创作回路：creative.enabled 开时，draw/sing 作为一等动作并入安静动作池。
// 默认关 → creativeActions 返回 [] → 池逐位不变（向后兼容）。
import { creativeActions } from './autonomous-creative-lib.js';

export const INTENT_DEFAULTS = Object.freeze({
  enabled: true,
  idleMs: 600000,      // 10min 轻动作闸门
  minGapMs: 900000,    // 15min 冷却（>= idleMs）
  maxPerDay: 6,
  restStreakMax: 3,
  // 动作池（2026-12-06）：动作名必须是执行器真做得到的事。
  // 默认只写便签——测试/新环境不外溢截图、开应用这类真动作；生产在 config.json 显式开。
  quietActions: Object.freeze(['write_playground']),
  deepActions: Object.freeze(['write_playground'])
});

function resolveActionList(raw, fallback) {
  if (!Array.isArray(raw)) return [...fallback];
  const list = raw.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim());
  return list.length ? list : [...fallback];
}

export function resolveIntentConfig(cfg = {}) {
  const raw = cfg?.autonomous?.beat;
  if (raw === false) return { ...INTENT_DEFAULTS, enabled: false };
  const b = raw ?? {};
  const idleMs = Number.isFinite(b.idleMs) && b.idleMs >= 1000 ? b.idleMs : INTENT_DEFAULTS.idleMs;
  const minGapMs = Number.isFinite(b.minGapMs) && b.minGapMs >= idleMs ? b.minGapMs : Math.max(idleMs, INTENT_DEFAULTS.minGapMs);
  const maxPerDay = Number.isFinite(b.maxPerDay) && b.maxPerDay >= 1 ? Math.floor(b.maxPerDay) : INTENT_DEFAULTS.maxPerDay;
  const restStreakMax = Number.isFinite(b.restStreakMax) && b.restStreakMax >= 0 ? Math.floor(b.restStreakMax) : INTENT_DEFAULTS.restStreakMax;
  // P2：creative 开时把 draw/sing 并入两个池（安静动作，不抢鼠标）。
  const creative = creativeActions(cfg);
  const quiet = resolveActionList(b.quietActions, INTENT_DEFAULTS.quietActions);
  const deep = resolveActionList(b.deepActions, INTENT_DEFAULTS.deepActions);
  return {
    enabled: b.enabled !== false, idleMs, minGapMs, maxPerDay, restStreakMax,
    quietActions: creative.length ? [...new Set([...quiet, ...creative])] : quiet,
    deepActions: creative.length ? [...new Set([...deep, ...creative])] : deep
  };
}

export function decideIntent({ presence = {}, lastDecisionAt = null, countToday = 0, cfg, at = Date.now(), forceRest = false } = {}) {
  const c = cfg ?? resolveIntentConfig({});
  if (!c.enabled) return { tick: false, reason: '节拍器已关闭', intrusiveAllowed: false };
  // 2026-12-06 用户语义：不抢窗口鼠标的安静动作，在场也能做；
  // 只有抢窗口/鼠标的侵入动作才要求「真离场 + 空闲达标」。
  const state = presence && typeof presence === 'object' ? presence.state : null;
  const idleOk = Number.isFinite(presence?.idleMs) && presence.idleMs >= c.idleMs;
  const intrusiveAllowed = state === 'AWAY' && idleOk;
  const tier = intrusiveAllowed ? 'deep' : 'light';
  if (countToday >= c.maxPerDay) return { tick: false, reason: '已达今日上限', intrusiveAllowed: false };
  if (lastDecisionAt !== null && Number.isFinite(lastDecisionAt) && at - lastDecisionAt < c.minGapMs) {
    return { tick: false, reason: '冷却期内', intrusiveAllowed: false };
  }
  if (forceRest) return { tick: true, tier, rest: true, intrusiveAllowed, reason: '现在想休息，留空档' };
  const reason = intrusiveAllowed
    ? '空闲且过冷却，做一件白名单内的小事'
    : '在场空闲，做一件不抢窗口鼠标的安静小事';
  return { tick: true, tier, rest: false, intrusiveAllowed, reason };
}

/** 确定性散列下标：同一 at 可复算，不靠 Math.random（与调度器 mood 同思路）。 */
export function hashIndex(n, at = Date.now()) {
  const size = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (!size) return 0;
  let h = (Number(at) ^ 0x9e3779b9) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) % size;
}

/**
 * 兴趣 → 动作亲和表（2026-12-14）。
 *
 * 为什么加：原来 chooseAction 纯按时间散列挑，跟「她这会儿在琢磨什么」毫无关系——
 * 审计里能看到她正想着青花瓷，转头去写了张记账便签。社区成熟做法是 utility AI：
 * 给每个候选动作按当前动机打分、取最高分（The Sims 的需求驱动、Dave Mark 的
 * utility 曲线）。我们只借最小的一层：主题命中词 → 加分，全不命中才回退散列。
 *
 * 铁律：这张表只影响「顺序偏好」，不放大权限、不绕过策略；池子由调用方先过滤好。
 */
export const THEME_ACTION_AFFINITY = Object.freeze({
  draw: ['画', '青花瓷', '鉴宝', '花纹', '纹样', '图案', '颜色', '照片', '拍照', '好看', '艺术', '像'],
  sing: ['歌', '唱', '点歌', '练歌', '旋律', '嗓子', '听声音', '音乐', '哼', '抖音'],
  write_playground: ['记账', '核实', '数字', '额度', '琢磨', '想不通', '日记', '写', '计划', '分诊', '房间']
});

/** 某动作与主题文本的亲和分；0 表示不沾边。 */
export function scoreActionForTheme(action, themeText = '') {
  const text = String(themeText ?? '');
  if (!text) return 0;
  const words = THEME_ACTION_AFFINITY[String(action ?? '')];
  if (!words) return 0;
  let hit = 0;
  for (const w of words) if (text.includes(w)) hit += 1;
  return hit;
}

/**
 * 动作轮转：从给定池里确定性挑一个；空池兜底 write_playground。
 * 池由调用方按「在场/离场 + 配置」先过滤（可用性判断不塞进这里）。
 * 传了 theme 就先按兴趣亲和打分取最高分那组，组内仍用散列保持可复算；
 * 全不沾边才退回纯散列（行为与旧版一致）。
 */
export function chooseAction({ actions = [], at = Date.now(), theme = null } = {}) {
  const pool = Array.isArray(actions) ? actions.filter((a) => typeof a === 'string' && a.trim()) : [];
  if (!pool.length) return 'write_playground';
  const text = typeof theme === 'string' ? theme : String(theme?.text ?? '');
  if (text) {
    let best = 0;
    let top = [];
    for (const a of pool) {
      const s = scoreActionForTheme(a, text);
      if (s > best) { best = s; top = [a]; } else if (s === best && s > 0) top.push(a);
    }
    if (best > 0 && top.length) return top[hashIndex(top.length, at)];
  }
  return pool[hashIndex(pool.length, at)];
}

export function buildIntent({
  decision = {}, at = Date.now(), target = '[TARGET]', content = '', action = 'write_playground', app = null,
  to = null, tid = null, ugcRight = null, targetUin = null, fileName = null
} = {}) {
  const tier = decision.tier ?? 'light';
  const reason = decision.reason ?? '自主探索';
  return {
    id: `it-${at}-${Math.random().toString(36).slice(2, 7)}`,
    action,
    target: String(target),
    content: String(content ?? ''),
    ...(app ? { app } : {}),
    // 外发动作的附加字段（2026-12-06）：dm 的接收人、comment 的 tid/作者、publish 的可见范围。
    ...(to != null ? { to: String(to) } : {}),
    ...(tid != null ? { tid: String(tid) } : {}),
    ...(ugcRight != null ? { ugcRight: Number(ugcRight) } : {}),
    ...(targetUin != null ? { targetUin: String(targetUin) } : {}),
    ...(fileName != null ? { fileName: String(fileName) } : {}),
    tier,
    reason,
    rest: decision.rest === true,
    at
  };
}
