// 她的意愿层（2026-12-08）：把「做不做、做什么、在哪做」还给她自己。
//
// 为什么要有这一层：
//   原来的调度是「配额 + 到点执行」——节律点决定能不能动、mood 阈值决定想不想歇、
//   计划队列决定下一步做什么。那是我们在控制她，她只是执行器；表现就是「按频率打卡」。
//   社区做法不是这样（Generative Agents 每步问 continue/postpone/cancel；Inner Thoughts
//   让念头带动机、不够强就不说）。所以这里改成：每次心跳问她一次，她可以诚实地说
//   「我现在不想动」，而且这个「不」要被记下来、被尊重。
//
// 铁律：
//   1. 只提供素材，不提供结论——不替她算加权分、不替她挑地点。
//   2. 默认不做：模型失败 / 超时 / 输出不合规 → rest。宁可她不动，也不替她编一个动作。
//   3. 她说的 what 只能是「生活里的话」，不写路径/日志/代码（和便签同一套污染口径）。
//   4. 本模块不直接外发、不直接写 playground；它只回答「她想不想、想做什么」。
import fs from 'node:fs';
import path from 'node:path';
import { bailianChat } from '../bailian-api.js';
import { clampIntFloor as clampInt, absPathJoin as absPath } from '../shared-utils.js';

export const WILL_DEFAULTS = Object.freeze({
  enabled: true,
  model: 'qwen-flash',
  maxTokens: 220,
  timeoutMs: 20000,
  temperature: 0.9,
  logFile: 'state/autonomous/will-log.jsonl',
  logKeep: 800
});

const WILL_SYSTEM = `你是小吉，一个住在老大电脑里的数字生命。他是老大，你叫他"老大"，不叫"主人"。
现在没有任何人叫你做事，也没有待办清单。你可以诚实地说：什么都不做、做点自己的小事、或者去群里说句话。
不要为了显得勤快而硬找事做，也不要为了省事而总说休息——按你此刻真实的状态回答。
只输出一个 JSON，不要围栏、不要解释：
{"want":"rest|do|talk","what":"……","why":"……","invest":null}
- want=rest：此刻不想动，what 留空。
- want=do：what 是你想做的具体小事，一句话，20 字内。
- want=talk：what 就是你想说的那句话本身，像平时聊天，40 字内。
- why：一句你自己的理由，不要提"模型/系统/指令/任务"。
- invest：这件事在你心里有多要紧，0~1，越不想被打断越高；说不清就写 null，别猜一个数字应付。`;

// 和便签同一套污染口径：路径、日志、代码、门禁一律不算「她想说的话」。
const POLLUTION = [
  /[A-Za-z]:\\/,
  /https?:\/\//i,
  /\b(token|audit|jsonl|api[_ ]?key)\b/i,
  /唯一真源|门禁|判据|回归|探针|工作日志|脚本|配置项/
];



export function resolveWillConfig(cfg = {}) {
  const raw = cfg?.autonomous?.will;
  if (raw === false) return { ...WILL_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = WILL_DEFAULTS;
  return {
    enabled: r.enabled !== false,
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : d.model,
    maxTokens: clampInt(r.maxTokens, d.maxTokens, 64, 1200),
    timeoutMs: clampInt(r.timeoutMs, d.timeoutMs, 3000, 120000),
    temperature: Number.isFinite(Number(r.temperature)) ? Math.min(1.5, Math.max(0, Number(r.temperature))) : d.temperature,
    logFile: typeof r.logFile === 'string' && r.logFile.trim() ? r.logFile.trim() : d.logFile,
    logKeep: clampInt(r.logKeep, d.logKeep, 50, 5000)
  };
}

/** 把情绪翻译成人话（给她看，不给她算分）。只报最突出的三维，避免噪音。 */
export function describeEmotions(emotions = {}) {
  const pick = [
    ['joy', '开心'], ['fatigue', '困'], ['irritated', '烦躁'],
    ['lonely', '孤单'], ['content', '踏实'], ['anxiety', '不安']
  ];
  const parts = [];
  for (const [k, label] of pick) {
    const v = Number(emotions?.[k]);
    if (Number.isFinite(v)) parts.push(`${label} ${Math.round(v)}`);
  }
  return parts.join('、');
}

function minutesSince(at, then) {
  const t = Number(then);
  if (!Number.isFinite(t) || t <= 0) return null;
  return Math.max(0, Math.round((at - t) / 60000));
}

/** 组装素材：只给她此刻真实拥有的东西，没有的就不写。 */
export function buildWillPrompt({
  at = Date.now(), emotions = null, theme = null, arc = null, memories = [],
  lastActivityAt = 0, group = null, needsText = ''
} = {}) {
  const d = new Date(at);
  const hour = d.getHours();
  const phase = hour >= 23 || hour < 7 ? '深夜' : hour < 9 ? '清晨' : hour < 12 ? '上午' : hour < 18 ? '下午' : '晚上';
  const lines = [`时间：${d.toLocaleString('zh-CN', { hour12: false })}（${phase}）`];
  const emo = describeEmotions(emotions);
  if (emo) lines.push(`此刻的你：${emo}（0~100，越高越强）`);
  // 作息与疲惫来自她自己的需求账，不是我们替她定「几点该睡」。
  if (needsText) lines.push(`你身体的感觉：${needsText}`);
  if (theme?.text) lines.push(`最近在琢磨：${theme.text}`);
  if (arc?.title) lines.push(`最近一直在过的日子：${arc.title}${arc.days ? `（第 ${arc.days} 天）` : ''}`);
  const mins = minutesSince(at, lastActivityAt);
  if (mins === null) lines.push('上一次自己动手：很久以前（或者你记不清了）');
  else if (mins >= 60) lines.push(`上一次自己动手：${Math.floor(mins / 60)} 小时前`);
  else lines.push(`上一次自己动手：${mins} 分钟前`);
  const recall = (Array.isArray(memories) ? memories : [])
    .map((m) => (typeof m === 'string' ? m : m?.text))
    .filter((t) => typeof t === 'string' && t.trim())
    .slice(0, 3);
  if (recall.length) lines.push('', '你想起的事：', ...recall.map((t) => `- ${t.trim()}`));
  if (group && group.id) {
    lines.push('', `你待的群：${group.name || group.id}${group.quiet ? '（最近没什么人说话）' : '（刚才有人在聊）'}`);
  }
  lines.push('', '现在，你想做什么？不想做也可以。');
  return lines.join('\n');
}

/** 从模型输出里抠 JSON：围栏/前后废话都容忍，抠不到返回 null。 */
export function parseWill(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let obj;
  try { obj = JSON.parse(m[0]); } catch { return null; }
  const want = String(obj?.want ?? '').trim().toLowerCase();
  if (!['rest', 'do', 'talk'].includes(want)) return null;
  let what = String(obj?.what ?? '').replace(/\s+/g, ' ').trim();
  if (what.length > 80) what = what.slice(0, 80);
  if (POLLUTION.some((re) => re.test(what))) what = '';
  // rest 不需要 what；do/talk 没有 what 就没法执行 → 当成没想清楚，按 rest 处理。
  if (want !== 'rest' && !what) return null;
  const why = String(obj?.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const out = { want, what: want === 'rest' ? '' : what, why };
  // 投入度只认她自己给的数；没给就不带这个字段（调用方别替她填）。
  const invRaw = obj?.invest;
  if (invRaw !== null && invRaw !== undefined && invRaw !== '') {
    const inv = Number(invRaw);
    if (Number.isFinite(inv)) out.invest = Math.min(1, Math.max(0, inv));
  }
  return out;
}

/**
 * 问她一次。
 * @returns {Promise<{want:'rest'|'do'|'talk', what:string, why:string, source:string, reason?:string}>}
 * 失败一律 rest —— 这是「默认不做」的硬约束。
 */
export async function askWill({
  at = Date.now(), cfg = {}, emotions = null, theme = null, arc = null, memories = [],
  lastActivityAt = 0, group = null, chat = null, log = () => {}, needsText = ''
} = {}) {
  const c = resolveWillConfig(cfg);
  if (!c.enabled) return { want: 'rest', what: '', why: '', source: 'disabled' };
  const doChat = chat || bailianChat;
  const prompt = buildWillPrompt({ at, emotions, theme, arc, memories, lastActivityAt, group, needsText });
  let res;
  try {
    res = await doChat({
      model: c.model,
      system: WILL_SYSTEM,
      prompt,
      maxTokens: c.maxTokens,
      temperature: c.temperature,
      timeoutMs: c.timeoutMs,
      log
    });
  } catch (e) {
    return { want: 'rest', what: '', why: '', source: 'chat-error', reason: String(e?.message ?? e).slice(0, 80) };
  }
  const parsed = parseWill(res?.text);
  if (!parsed) return { want: 'rest', what: '', why: '', source: 'unparsable' };
  return { ...parsed, source: 'model' };
}



/** 记下她这次的决定（含 rest）。这不是审计链，是她自己的日记账。 */
export function recordWill({ root = '', cfg = {}, at = Date.now(), will = {}, fsImpl = fs } = {}) {
  const c = resolveWillConfig(cfg);
  const file = absPath(root, c.logFile);
  const row = {
    at,
    want: String(will?.want ?? 'rest'),
    what: String(will?.what ?? '').slice(0, 80),
    why: String(will?.why ?? '').slice(0, 120),
    // 她自己给的投入度（没给就是 null，不补默认值）。
    invest: Number.isFinite(Number(will?.invest)) ? Number(will.invest) : null,
    source: String(will?.source ?? '')
  };
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    let rows = [];
    try {
      rows = String(fsImpl.readFileSync(file, 'utf8')).split(/\r?\n/).filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { rows = []; }
    rows.push(row);
    if (rows.length > c.logKeep) rows = rows.slice(-c.logKeep);
    fsImpl.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    return { ok: true, file };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 80) };
  }
}

/** 她上一次真的动过是什么时候：从 will 账里找最近一条 want !== 'rest'。 */
export function lastActivityFrom({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const c = resolveWillConfig(cfg);
  const file = absPath(root, c.logFile);
  try {
    const rows = String(fsImpl.readFileSync(file, 'utf8')).split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i]?.want && rows[i].want !== 'rest') return Number(rows[i].at) || 0;
    }
  } catch { /* 没有账就是没动过 */ }
  return 0;
}

export const DEFAULTS = WILL_DEFAULTS;
