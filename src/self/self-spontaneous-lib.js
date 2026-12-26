/**
 * 自发时段（C8）：无对话时她可以自己做点事。
 *
 * 为什么这版是"只做事、不开口"：社区结论一边倒——
 *   · ProAct（arXiv 2605.25971）：空闲算力有价值，但"自主决定说什么"是风险最高的一环；
 *   · Inner Thoughts（CHI 2025）：思考与出场必须分两道闸，出场阈值单独调；
 *   · When Should the Agent Speak?（2026 综述）：学习式时机模型误报率 >50%，
 *     生产系统干脆回避这个决策，交给用户设的日程；
 *   · What Do LLM Agents Do When Left Alone?（2509.21224）：无任务的自由时间不会长出多样，
 *     18 次运行收敛到 3 类固定模式，还会主动去找操作者说话；
 *   · Relationship-Based Deceptive Patterns（2609.14696）：伴侣型 AI 主动挑起话题、
 *     索要关心，最后出现索爱甚至以自伤相威胁——这条是**禁止项**，不是优化项。
 * 所以本模块恒定 `allowSpeak:false`：产出的东西只入库，绝不 push。
 * 这不是"还没做"，是设计：以后要开口必须另开一道闸，并在代码里写清楚。
 *
 * 本版（2026-12-06）先跑**影子模式**：
 *   只算"如果开启，这会儿会不会触发、会做哪件事"，写进账本但什么都不做。
 *   跑两天有数据了，再决定是否真跑——一次上太多变量，后面说不清是谁起的作用。
 */

import fs from 'node:fs';
import { atomicWriteTextSync } from '../atomic-write-sync.js';
import path from 'node:path';

export const SPONTANEOUS_DEFAULTS = Object.freeze({
  enabled: false,      // 真跑的总闸（默认关）
  shadow: true,        // 影子模式：只记决策，不执行
  // 静音窗：这个区间一律不触发。夜里她"自己忙"没有价值，只会烧 CPU。
  quietStart: 23,
  quietEnd: 8,
  minIdleMs: 20 * 60 * 1000, // 有人刚走开不算独处
  dailyMax: 2,
  minGapHours: 4,
  backoffAfter: 3,     // 连续 3 次无产出 → 开始退避
  backoffMaxX: 8,
  ledgerKeep: 1000,
  // 恒定不开口。写成常量而不是配置项：这不是"参数"，是边界。
  allowSpeak: false
});

export function resolveSpontaneousConfig(cfg = {}) {
  const s = (cfg && cfg.self && cfg.self.spontaneous) || {};
  return { ...SPONTANEOUS_DEFAULTS, ...s, allowSpeak: false };
}

export function spontaneousPaths(stateDir) {
  return { ledger: path.join(stateDir, 'self', 'spontaneous.jsonl') };
}

function dayOf(at) {
  return new Date(Number(at) || Date.now()).toISOString().slice(0, 10);
}

export function readLedger(stateDir, { limit = 200 } = {}) {
  try {
    const lines = fs.readFileSync(spontaneousPaths(stateDir).ledger, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Number(limit) || 200))
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function appendLedger(stateDir, row, cfg) {
  const c = resolveSpontaneousConfig(cfg);
  const p = spontaneousPaths(stateDir);
  try {
    fs.mkdirSync(path.dirname(p.ledger), { recursive: true });
    fs.appendFileSync(p.ledger, `${JSON.stringify(row)}\n`, 'utf8');
    const all = fs.readFileSync(p.ledger, 'utf8').split('\n').filter(Boolean);
    if (all.length > c.ledgerKeep) {
      atomicWriteTextSync(p.ledger, `${all.slice(-c.ledgerKeep).join('\n')}\n`);
    }
    return true;
  } catch {
    return false;
  }
}

function inQuietHour(at, c) {
  const h = new Date(Number(at) || Date.now()).getHours();
  if (c.quietStart <= c.quietEnd) return h >= c.quietStart && h < c.quietEnd;
  return h >= c.quietStart || h < c.quietEnd;
}

/**
 * 闸门：顺序即优先级，第一个命中就返回。
 * @returns {{run:boolean, reason:string, shadow:boolean}}
 */
export function shouldRun({ at = Date.now(), presence = 'AWAY', idleMs = 0, ledger = null, cfg = {} } = {}) {
  const c = resolveSpontaneousConfig(cfg);
  const shadow = c.enabled !== true;
  if (c.enabled !== true && c.shadow !== true) return { run: false, reason: 'off', shadow: false };
  if (inQuietHour(at, c)) return { run: false, reason: 'quiet', shadow };
  // 在场（或刚离开）不算独处：这时候"自己待着"是假的，她随时会被叫。
  if (presence !== 'AWAY') return { run: false, reason: 'present', shadow };
  if (Number(idleMs) < c.minIdleMs) return { run: false, reason: 'not-idle', shadow };

  // ledger 由调用方传入（本函数保持纯函数，方便测）；不传就当"今天还没跑过"。
  // invalid=true 的行是"当时输入就是假的"（如 presence 写死），一律不参与判定——
  // 留着是为了可追溯，不是为了当证据。
  const rows = (Array.isArray(ledger) ? ledger : []).filter((r) => r && r.invalid !== true);
  // 只数"真跑过"的次数；影子决策不占每日预算，否则观察期会被自己挡住。
  const today = dayOf(at);
  const runsToday = rows.filter((r) => r.delivery && r.delivery !== 'shadow' && dayOf(r.at) === today).length;
  if (runsToday >= c.dailyMax) return { run: false, reason: 'budget', shadow };

  const lastRun = [...rows].reverse().find((r) => r.delivery && r.delivery !== 'shadow');
  if (lastRun && at - Number(lastRun.at) < c.minGapHours * 3600 * 1000) return { run: false, reason: 'gap', shadow };

  // 连续无产出 → 退避（空转熔断的轻量版：不是停，是拉长间隔）。
  let streak = 0;
  for (const r of [...rows].reverse()) {
    if (r.delivery === 'shadow') continue;
    if (r.later_used === true) break;
    streak++;
    if (streak >= c.backoffAfter) break;
  }
  if (streak >= c.backoffAfter) {
    const x = Math.min(c.backoffMaxX, Math.pow(2, streak - c.backoffAfter + 1));
    if (lastRun && at - Number(lastRun.at) < c.minGapHours * 3600 * 1000 * x) {
      return { run: false, reason: `backoff-x${x}`, shadow };
    }
  }
  return { run: true, reason: 'ok', shadow };
}

/**
 * 做什么：给具体清单并按天轮换，不给"自由发挥"。
 * 依据 2509.21224：无任务的自由时间会退化成自我沉思和主动找人。
 */
export function pickTask({ at = Date.now(), hasBadExperience = false } = {}) {
  const tasks = [
    { kind: 'experience-rewrite', detail: '把一条被判"不好用"的经验重写成候选', need: 'bad' },
    { kind: 'interest-note', detail: '从兴趣主题里挑一个，写进自述第二段', need: null },
    { kind: 'diary-draft', detail: '给今天补一段场景草稿（只入草稿区）', need: null },
    { kind: 'noop', detail: '什么都不做，只记一笔（允许空手）', need: null }
  ];
  const day = new Date(Number(at) || Date.now()).getDate();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[(day + i) % tasks.length];
    if (t.need === 'bad' && !hasBadExperience) continue;
    return t;
  }
  return tasks[tasks.length - 1];
}

/**
 * 影子跑一次：只记决策，不动任何数据。
 * @returns {{ok:boolean, decision:object}}
 */
export function shadowTick(stateDir, { at = Date.now(), presence = 'AWAY', idleMs = 0, hasBadExperience = false, cfg = {} } = {}) {
  const ledger = readLedger(stateDir, { limit: 200 });
  const g = shouldRun({ at, presence, idleMs, ledger, cfg });
  const task = g.run ? pickTask({ at, hasBadExperience }) : null;
  const row = {
    at, decision: g.run ? 'WOULD_RUN' : 'SKIP', reason: g.reason,
    shadow: g.shadow !== false, task: task ? task.kind : '', detail: task ? task.detail : '',
    delivery: 'shadow', later_used: false, user_reaction: null, undo_ptr: null
  };
  if (g.shadow !== false) appendLedger(stateDir, row, cfg);
  return { ok: true, decision: row };
}

/** 记账（真跑时用；影子模式不写这一条，避免污染"值不值"的分母）。 */
export function noteRun(stateDir, { at = Date.now(), task = '', detail = '', artifact = '', hash = '', undo = '' } = {}, { cfg = {} } = {}) {
  const c = resolveSpontaneousConfig(cfg);
  if (c.allowSpeak) throw new Error('自发时段不允许开口：allowSpeak 恒为 false');
  const row = {
    at, decision: 'RUN', reason: 'ok', shadow: false,
    task, detail, artifact, hash, delivery: 'silent',
    later_used: false, user_reaction: null, undo_ptr: undo
  };
  appendLedger(stateDir, row, cfg);
  return { ok: true, row };
}

/** 回填"这条产物后来被用上了吗"（关键字命中即可，不调模型）。 */
export function markLaterUsed(stateDir, { at, text = '' } = {}, { cfg = {} } = {}) {
  const p = spontaneousPaths(stateDir).ledger;
  try {
    const rows = readLedger(stateDir, { limit: 1000 });
    let changed = 0;
    for (const r of rows) {
      if (r.delivery !== 'silent' || r.later_used || r.invalid === true) continue;
      const key = String(r.artifact || r.detail || '').slice(0, 12);
      if (key && String(text).includes(key)) { r.later_used = true; changed++; }
    }
    if (changed) {
      atomicWriteTextSync(p, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
    }
    return { ok: true, changed };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}

/** 周报口径：后面按这个反算阈值（低于 0.2 降预算，低于 0.1 关闸）。 */
export function weeklyStats(stateDir, { at = Date.now(), days = 7, cfg = {} } = {}) {
  // invalid=true 的行是"输入是假的"那批（presence 写死时代），不进任何分母。
  const rows = readLedger(stateDir, { limit: 1000 }).filter((r) => r && r.invalid !== true);
  const since = at - days * 86400000;
  const real = rows.filter((r) => r.delivery === 'silent' && Number(r.at) >= since);
  const shadowRows = rows.filter((r) => r.delivery === 'shadow' && Number(r.at) >= since);
  const used = real.filter((r) => r.later_used === true).length;
  return {
    days,
    delivered: real.length,
    laterUsed: used,
    hitRate: real.length ? Number((used / real.length).toFixed(3)) : 0,
    shadowWouldRun: shadowRows.filter((r) => r.decision === 'WOULD_RUN').length,
    shadowSkips: shadowRows.filter((r) => r.decision === 'SKIP').length,
    topReasons: Object.entries(shadowRows.reduce((m, r) => {
      const k = String(r.reason || '');
      m[k] = (m[k] || 0) + 1;
      return m;
    }, {})).sort((a, b) => b[1] - a[1]).slice(0, 4)
  };
}
