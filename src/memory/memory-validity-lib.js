// 生活记忆有效期（2026-12-08）：过期结论不许当现状。
//
// 为什么：
//   长期记忆（感知种子 / self.md 自述 / interest-seeds 兴趣池）都只写"结论"，
//   没有"这条结论什么情况下不再成立"。于是三个月前的一句「最近在琢磨X」
//   会一直被她当成"现在"，比没记忆更糟——社区把这种叫 stale belief：
//   不是忘了，是记错了还当真。
//
// 口径（宁可少，不可乱）：
//   · 只做「判定 + 标注」，不删原文：过期条目留在文件里，只是不再注入；
//   · 没有时间戳的旧数据一律不判过期（无法证明它过期），避免升级即清空；
//   · 时间统一按**本地日**比较：validUntil 是"含当天有效"，过了那天才算过期；
//   · 配置 experience.validity 总开关，关掉后行为与改造前完全一致。
//
// 三层各自的默认有效期（天）：
//   · 感知种子：慢变洞察/总览 90 天；月度底色 30 天（"最近"不该挂几个月）；
//   · self.md「最近在琢磨X」类：60 天；
//   · 每日反思写入的自我观察：120 天；
//   · interest-seeds.json 派生结果：14 天不重算就不再当"当前兴趣"。

export const VALIDITY_DEFAULTS = Object.freeze({
  enabled: true,
  seedTtlDays: 90,
  monthlySeedTtlDays: 30,
  selfInterestTtlDays: 60,
  reflectTtlDays: 120,
  interestSeedsMaxAgeDays: 14
});

function clampNum(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function resolveValidityConfig(cfg = {}) {
  const raw = cfg?.experience?.validity;
  if (raw === false) return { ...VALIDITY_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = VALIDITY_DEFAULTS;
  return {
    enabled: r.enabled !== false,
    seedTtlDays: clampNum(r.seedTtlDays, d.seedTtlDays, 1, 3650),
    monthlySeedTtlDays: clampNum(r.monthlySeedTtlDays, d.monthlySeedTtlDays, 1, 365),
    selfInterestTtlDays: clampNum(r.selfInterestTtlDays, d.selfInterestTtlDays, 1, 3650),
    reflectTtlDays: clampNum(r.reflectTtlDays, d.reflectTtlDays, 1, 3650),
    interestSeedsMaxAgeDays: clampNum(r.interestSeedsMaxAgeDays, d.interestSeedsMaxAgeDays, 1, 365)
  };
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** 本地日 YYYY-MM-DD。不能用 toISOString：本地 00:00–08:00 会与 UTC 日错位。 */
export function localDay(at = Date.now()) {
  const d = new Date(Number(at) || Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 把 'YYYY-MM-DD' / ISO / 毫秒 归一成本地日；坏值返回 ''（= 不判过期）。 */
export function parseDay(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) return v > 0 ? localDay(v) : '';
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (m) return m[1];
  const t = Date.parse(s);
  return Number.isFinite(t) ? localDay(t) : '';
}

/** 在某个本地日上加 n 天，返回 YYYY-MM-DD。 */
export function addDays(day, n) {
  const base = parseDay(day);
  if (!base) return '';
  const d = new Date(`${base}T00:00:00`);
  d.setDate(d.getDate() + Number(n || 0));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 从 at 起算 days 天后的有效期（含当天）。 */
export function ttlUntil(at, days) {
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) return '';
  return addDays(localDay(at), n);
}

/** 过了 validUntil 当天才算过期；空/坏值一律不算过期（无法证明）。 */
export function isExpired(validUntil, at = Date.now()) {
  const day = parseDay(validUntil);
  if (!day) return false;
  return localDay(at) > day;
}

/** 展示用标记：过期返回 ⚠️，否则空串。 */
export function expiryMark(validUntil, at = Date.now()) {
  return isExpired(validUntil, at) ? '⚠️已过期' : '';
}

/** 两条本地日之间差几天（b - a）；坏值返回 null。 */
export function dayDiff(a, b) {
  const da = parseDay(a), db = parseDay(b);
  if (!da || !db) return null;
  const ta = Date.parse(`${da}T00:00:00`);
  const tb = Date.parse(`${db}T00:00:00`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.round((tb - ta) / 86400000);
}
