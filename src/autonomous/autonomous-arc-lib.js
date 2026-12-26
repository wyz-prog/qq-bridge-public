// 生活弧线（2026-12-08）：把散点经历聚成 3~5 条持续的生活线。
//
// 为什么要有它：
//   episodic.jsonl 是一行一行的事件（"翻出一张旧纸条""数了数窗口"），一天几十条，
//   单看全是碎片。人记住自己靠的不是流水，而是"这阵子在弄什么"——一条有起止、
//   有天数、还在不在继续的线。社区做法（Generative Agents 的 reflection、
//   Letta 的记忆分层）都是把事件压成更高一层的陈述，这里压成「弧线」。
//
// 铁律：
//   1. **只从真实 theme 派生**：theme 是经历账里已经落好的真实主题，
//      没有 theme 的条目一律不参与；绝不在这里现场编一个主题凑数。
//   2. **门槛双保险（条数 + 天数）**：同一个主题一晚上重复五次不算"人生线"，
//      必须跨过 minDays 个不同的本地日期才算成弧——这是防刷线的唯一办法。
//   3. 只写 state/autonomous/arcs.json，不碰审计链、不碰经历账（分层契约）。
//   4. **顶层零副作用**：import 本模块不建目录、不读真实 state、不写盘；
//      只有调用 deriveArcs / writeArcs 才落盘。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readEpisodes } from './autonomous-interest-lib.js';
import { localDay } from '../memory/memory-validity-lib.js';
import { clampIntFloor as clampInt } from '../shared-utils.js';

export const ARC_DEFAULTS = Object.freeze({
  enabled: true,
  minEpisodes: 2,   // 至少两条经历才算一条线
  minDays: 2,       // 至少跨两个本地日期（防一次重复刷成线）
  activeDays: 7,    // 最近一次经历在 N 天内 → 视为仍在活跃
  maxArcs: 5,       // 展示上限：人的生活线本来就只有三五条
  file: 'state/autonomous/arcs.json'
});



// 配置口径与其余 autonomous 模块一致：整块关掉（false）或字段缺失都退回默认值。
export function resolveArcConfig(cfg = {}) {
  const raw = cfg?.autonomous?.arcs;
  if (raw === false) return { ...ARC_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = ARC_DEFAULTS;
  return {
    enabled: r.enabled !== false,
    minEpisodes: clampInt(r.minEpisodes, d.minEpisodes, 1, 20),
    minDays: clampInt(r.minDays, d.minDays, 1, 20),
    activeDays: clampInt(r.activeDays, d.activeDays, 1, 90),
    maxArcs: clampInt(r.maxArcs, d.maxArcs, 1, 10),
    file: typeof r.file === 'string' && r.file.trim() ? r.file.trim() : d.file
  };
}

function arcsPath(root, cfg = {}) {
  const file = resolveArcConfig(cfg).file;
  return path.isAbsolute(file) ? file : path.join(root || '', file);
}

// 标题 → 稳定 id：只做规范化（去空白、转小写），同标题永远同 id。
// 空标题返回 null——没有主题就没有弧，不拿时间戳硬凑一个 id。
export function arcIdForTitle(title) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!t) return null;
  return 'arc-' + crypto.createHash('sha1').update(t).digest('hex').slice(0, 8);
}

// 从 episode 里取真实主题：兼容 string 与 {text} 两种历史形状，取不到就是空串。
function themeOf(ep) {
  if (!ep || typeof ep !== 'object') return '';
  if (typeof ep.theme === 'string') return ep.theme.trim();
  if (typeof ep?.theme?.text === 'string') return ep.theme.text.trim();
  return '';
}

/**
 * 派生弧线。
 * 数据源只有经历账（或调用方传入的 episodes），没有别的"素材库"。
 * @returns {{arcs: object[], written: {ok:boolean, reason?:string, file?:string}}}
 */
export function deriveArcs({ root = '', cfg = {}, episodes = null, at = Date.now(), fsImpl = fs } = {}) {
  const c = resolveArcConfig(cfg);
  const atMs = Number(at);
  const now = Number.isFinite(atMs) ? atMs : Date.now();
  if (!c.enabled) return { arcs: [], written: { ok: false, reason: 'disabled' } };

  const eps = Array.isArray(episodes) ? episodes : readEpisodes(root, cfg, fsImpl);

  // theme → 聚合桶。无 theme / 坏时间戳的条目不进桶：无法证明"发生在哪天"，
  // 硬算会把 days 算错，等于偷偷放宽成弧门槛。
  const buckets = new Map();
  for (const ep of eps) {
    const theme = themeOf(ep);
    if (!theme) continue;
    const ts = Date.parse(ep?.ts ?? '');
    if (!Number.isFinite(ts)) continue;
    let b = buckets.get(theme);
    if (!b) {
      b = { title: theme, count: 0, days: new Set(), firstAt: ts, lastAt: ts, episodeIds: [] };
      buckets.set(theme, b);
    }
    b.count += 1;
    b.days.add(localDay(ts));
    if (ts < b.firstAt) b.firstAt = ts;
    if (ts > b.lastAt) b.lastAt = ts;
    if (ep.id) b.episodeIds.push(ep.id);
  }

  const arcs = [];
  for (const b of buckets.values()) {
    // 双门槛：条数不够或天数不够，都不成弧（宁可少一条，不凑一条）。
    if (b.count < c.minEpisodes || b.days.size < c.minDays) continue;
    const id = arcIdForTitle(b.title);
    if (!id) continue;
    arcs.push({
      id,
      title: b.title,
      count: b.count,
      days: b.days.size,
      firstAt: b.firstAt,
      lastAt: b.lastAt,
      active: (now - b.lastAt) <= c.activeDays * 86400000,
      episodeIds: b.episodeIds
    });
  }

  // 排序：活跃的在前（现在还在做的事更该被看到），同组内按最近一次经历倒序。
  arcs.sort((a, b) => (Number(b.active) - Number(a.active)) || (b.lastAt - a.lastAt));
  const limited = arcs.slice(0, c.maxArcs);

  const written = writeArcs({ root, cfg, arcs: limited, at: now, fsImpl });
  return { arcs: limited, written };
}

// 写盘：先写临时文件再改名，避免心跳被打断留下半个 JSON。
// 失败只返回原因，不抛——弧线是体验层投影，坏了不该连累自主循环。
export function writeArcs({ root = '', cfg = {}, arcs = [], at = Date.now(), fsImpl = fs } = {}) {
  const file = arcsPath(root, cfg);
  const list = Array.isArray(arcs) ? arcs : [];
  const derivedAt = Number(at);
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const body = JSON.stringify({ derivedAt: Number.isFinite(derivedAt) ? derivedAt : 0, arcs: list }, null, 2);
    const tmp = `${file}.tmp-${process.pid}`;
    fsImpl.writeFileSync(tmp, body, 'utf8');
    fsImpl.renameSync(tmp, file);
    return { ok: true, file, count: list.length };
  } catch (e) {
    return { ok: false, reason: 'write-failed:' + String(e?.message ?? e).slice(0, 80), file };
  }
}

// 容错读取：文件缺失 / 坏 JSON / 形状不对，一律回空账，绝不抛错。
export function readArcs({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const file = arcsPath(root, cfg);
  let obj;
  try { obj = JSON.parse(fsImpl.readFileSync(file, 'utf8')); } catch { return { derivedAt: 0, arcs: [] }; }
  const list = Array.isArray(obj?.arcs) ? obj.arcs : (Array.isArray(obj) ? obj : []);
  const arcs = list.filter((a) => a && typeof a === 'object' && typeof a.title === 'string' && a.title.trim());
  const derivedAt = Number(obj?.derivedAt);
  return { derivedAt: Number.isFinite(derivedAt) ? derivedAt : 0, arcs };
}

// 当前最该被拿来接着做的一条弧：必须 active===true，且最近一次经历最靠后。
// 没有活跃弧返回 null——不拿旧弧冒充"现在还在继续"。
export function activeArc(arcs, at = Date.now()) {
  if (!Array.isArray(arcs)) return null;
  let best = null;
  for (const a of arcs) {
    if (!a || a.active !== true) continue;
    const last = Number(a.lastAt);
    if (!Number.isFinite(last)) continue;
    if (!best || last > Number(best.lastAt)) best = a;
  }
  return best;
}

// 给一条 episode 标注它属于哪条弧（无匹配为 null）。
// 返回新对象：经历账是只追加的历史，任何"就地加字段"都会污染已经落盘的账。
export function attachArc(ep, arcs) {
  const theme = themeOf(ep);
  let id = null;
  if (theme && Array.isArray(arcs)) {
    const hit = arcs.find((a) => a && typeof a.title === 'string' && a.title.trim() === theme);
    if (hit && typeof hit.id === 'string' && hit.id) id = hit.id;
  }
  return { ...(ep && typeof ep === 'object' ? ep : {}), arc: id };
}
