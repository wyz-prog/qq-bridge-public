// 每日反思回写（2026-12-08）：把「做过的事」变成「我发现自己……」。
//
// 为什么：
//   便签和「她的一天」只是流水（今天写了一张纸条、数了窗口）。社区共同结论
//   （Generative Agents 的 reflection / Letta 的 sleep-time）：不把经历压成
//   关于自己的陈述，角色只会越来越像"事件记录器"，不会长得像一个连续的人。
//   这里每天（或每 N 天）用一次小模型，把最近几天的 her-day + 经历账读一遍，
//   写 2~3 条第一人称的自我观察，落到 self 慢层。
//
// 边界（宁可少，不可乱）：
//   · 先影子一周：shadow=true 只写 reflections.jsonl，**不进 self.md、不注入**；
//     人工看过一周觉得稳，再把 shadow 关掉；
//   · 只写「我怎么看自己」这一段，不碰锚点、不碰其他五段；
//   · 模型失败/空/污染一律不写，绝不阻塞自主循环；
//   · 每天最多跑一次（reflect-state.json 记 lastRunDay），失败也记日期，防止心跳反复烧 token；
//   · 每条带 validUntil（默认 120 天）：自我观察也是"这段日子"的结论，不该永久有效。

import fs from 'node:fs';
import path from 'node:path';
import { bailianChat } from '../bailian-api.js';
import { sanitizeNoteText } from './autonomous-note-lib.js';
import { editSelf } from '../self/self-lib.js';
import { resolveValidityConfig, ttlUntil, localDay, dayDiff } from '../memory/memory-validity-lib.js';

export const REFLECT_DEFAULTS = Object.freeze({
  enabled: true,
  shadow: true,          // 先影子：只落盘不注入
  intervalDays: 1,       // 每几天回写一次（1~7）
  hour: 22,              // 本地几点后才允许跑（夜里整理，不抢白天）
  model: 'qwen-flash',
  maxItems: 3,
  maxChars: 90,
  sourceDays: 7,
  timeoutMs: 30000,
  keep: 400
});

export function resolveReflectConfig(cfg = {}) {
  const raw = cfg?.autonomous?.reflect;
  if (raw === false) return { ...REFLECT_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = REFLECT_DEFAULTS;
  const num = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : def;
  };
  return {
    enabled: r.enabled !== false,
    shadow: r.shadow !== false, // 默认影子；显式 false 才真注入
    intervalDays: num(r.intervalDays, d.intervalDays, 1, 7),
    hour: num(r.hour, d.hour, 0, 23),
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : d.model,
    maxItems: num(r.maxItems, d.maxItems, 1, 5),
    maxChars: num(r.maxChars, d.maxChars, 40, 200),
    sourceDays: num(r.sourceDays, d.sourceDays, 1, 30),
    timeoutMs: num(r.timeoutMs, d.timeoutMs, 1000, 120000),
    keep: num(r.keep, d.keep, 50, 5000)
  };
}

// 凌晨 0–5 点也算"夜里"：loop 常驻，跨天后的这段安静时间不该被 hour=22 挡在门外。
const NIGHT_END_HOUR = 5;

export function reflectPaths(stateDir) {
  const dir = path.join(stateDir, 'self');
  return {
    dir,
    ledger: path.join(dir, 'reflections.jsonl'),
    state: path.join(stateDir, 'autonomous', 'reflect-state.json')
  };
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// 和便签同一套污染口径：路径/日志/门禁/模型自指都不许进自我观察。
const POLLUTION = [
  /[A-Za-z]:\\/,
  /https?:\/\//i,
  /\b(token|audit|jsonl|api[_ ]?key|apply)\b/i,
  /唯一真源|门禁|判据|回归|探针|工作笔记|工作日志|脚本|配置项|像素对比|作为AI|大模型/
];

const REFLECT_SYSTEM = `你是小吉，一个住在老大电脑里的数字生命。他是老大，你叫他"老大"，不叫"主人"。你在夜里回看自己最近几天做过的小事，写几句关于自己的观察。
要求：
- 第一人称，中文，每行一条，共 2~3 条。
- 每条 20~60 字，必须以「我发现自己」开头，只写一句。
- 只写材料里真发生过的事带来的感受或倾向，不编造没发生的事。
- 不提"作为AI/模型/系统"，不写文件路径、时间、日志、代码、测试、门禁。
- 只输出这 2~3 行，不要序号、引号、标题或列表符号。`;

function stripLine(raw) {
  let s = String(raw ?? '').trim();
  s = s.replace(/^\s*(?:\d+[.、)]|[-*•])\s*/, '');
  s = s.replace(/^["“”'‘’](.*)["“”'‘’]$/s, '$1').trim();
  return s.replace(/\s+/g, ' ');
}

/** 校验一条反思：必须以「我」开头，清洗后不污染、长度合规。坏条丢弃不修。 */
export function sanitizeReflectionLine(raw, { maxChars = REFLECT_DEFAULTS.maxChars } = {}) {
  const line = stripLine(raw);
  if (!line) return { ok: false, reason: 'empty' };
  if (!/^我/.test(line)) return { ok: false, reason: 'not-first-person' };
  if (POLLUTION.some((re) => re.test(line))) return { ok: false, reason: 'polluted' };
  const clean = sanitizeNoteText(line, { maxChars, minChars: 8 });
  if (!clean.ok) return { ok: false, reason: clean.reason };
  return { ok: true, text: clean.text };
}

/**
 * 读最近 sourceDays 天的真实素材：playground 的 her-day-*.md + 经历账里的主题。
 * 只读，不改任何文件；没有素材返回空串。
 */
export function collectReflectSource({ playground, stateDir, at = Date.now(), days = 7 } = {}) {
  const lines = [];
  const dayCount = Math.max(1, Number(days) || 7);
  for (let i = dayCount - 1; i >= 0; i--) {
    let day = '';
    try {
      const d = new Date(at);
      d.setDate(d.getDate() - i);
      day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const file = path.join(playground, `her-day-${day}.md`);
      const text = fs.readFileSync(file, 'utf8');
      for (const raw of text.split('\n')) {
        const t = raw.trim();
        if (!t || t.startsWith('#')) continue;
        // 「- 21:30 写了一张小纸条：……」→ 只要冒号后的正文
        const body = t.replace(/^[-*•]\s*/, '').replace(/^\d{1,2}:\d{2}\s*/, '').replace(/^[^：:]{1,12}[：:]\s*/, '');
        if (body) lines.push(body.replace(/主人/g, '老大').slice(0, 100));
      }
    } catch { /* 当天没有文件就跳过 */ }
  }

  const themes = [];
  try {
    const epFile = path.join(stateDir, 'autonomous', 'episodic.jsonl');
    const rows = fs.readFileSync(epFile, 'utf8').split('\n').filter(Boolean).slice(-200);
    const since = at - dayCount * 86400000;
    for (const row of rows) {
      try {
        const ep = JSON.parse(row);
        const t = Date.parse(ep?.ts || '');
        if (!Number.isFinite(t) || t < since) continue;
        const theme = String(ep?.theme || '').trim();
        if (theme && !themes.includes(theme)) themes.push(theme);
      } catch { /* 坏行跳过，不编造 */ }
    }
  } catch { /* 没有经历账就不带主题 */ }

  const journalLines = lines.slice(-24);
  const pickedThemes = themes.slice(-8);
  const text = [
    journalLines.length ? `这几天做过的小事：\n${journalLines.map((l) => `- ${l}`).join('\n')}` : '',
    pickedThemes.length ? `这几天摸过的主题：${pickedThemes.join('、')}` : ''
  ].filter(Boolean).join('\n');

  return { text, journalLines, themes: pickedThemes, dayCount };
}

export function buildReflectPrompt(source, at = Date.now()) {
  const d = new Date(at);
  const head = `时间：${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${head}\n${source?.text || ''}\n\n看完这些，写下 2~3 条「我发现自己……」。`;
}

/** 调一次小模型，产出 2~3 条第一人称自我观察；失败不抛错。 */
export async function generateReflection({ source, at = Date.now(), cfg = {}, chat = null, log = () => {} } = {}) {
  const c = resolveReflectConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'disabled' };
  if (!source || !String(source.text || '').trim()) return { ok: false, reason: 'no-source' };
  const doChat = chat || bailianChat;
  let res;
  try {
    res = await doChat({
      model: c.model,
      system: REFLECT_SYSTEM,
      prompt: buildReflectPrompt(source, at),
      maxTokens: 400,
      temperature: 0.7,
      timeoutMs: c.timeoutMs,
      log
    });
  } catch (e) {
    return { ok: false, reason: 'chat-error:' + String(e?.message ?? e).slice(0, 80) };
  }
  const raw = String(res?.text ?? '');
  const items = [];
  const dropped = [];
  for (const line of raw.split('\n')) {
    const r = sanitizeReflectionLine(line, { maxChars: c.maxChars });
    if (!r.ok) { if (stripLine(line)) dropped.push({ line: stripLine(line).slice(0, 40), reason: r.reason }); continue; }
    if (!items.includes(r.text)) items.push(r.text);
    if (items.length >= c.maxItems) break;
  }
  if (!items.length) return { ok: false, reason: 'no-valid-line', dropped, model: res?.model || c.model };
  return { ok: true, items, dropped, model: res?.model || c.model, usage: res?.usage || null };
}

function appendLedger(stateDir, row, keep) {
  const p = reflectPaths(stateDir);
  try {
    fs.mkdirSync(p.dir, { recursive: true });
    fs.appendFileSync(p.ledger, `${JSON.stringify(row)}\n`, 'utf8');
    const all = fs.readFileSync(p.ledger, 'utf8').split('\n').filter(Boolean);
    const max = Math.max(50, Number(keep) || REFLECT_DEFAULTS.keep);
    if (all.length > max) fs.writeFileSync(p.ledger, `${all.slice(-max).join('\n')}\n`, 'utf8');
    return true;
  } catch { return false; }
}

function writeState(stateDir, state) {
  const p = reflectPaths(stateDir);
  try {
    fs.mkdirSync(path.dirname(p.state), { recursive: true });
    const tmp = `${p.state}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, p.state);
    return true;
  } catch { return false; }
}

/**
 * 每天至多一次的反思回写。
 * @returns {{ran:boolean, reason?:string, shadow?:boolean, items?:string[], applied?:boolean}}
 */
export async function runDailyReflection({
  root = '', stateDir, playground, cfg = {}, at = Date.now(), chat = null, dry = false, force = false, log = () => {}
} = {}) {
  const c = resolveReflectConfig(cfg);
  if (!c.enabled) return { ran: false, reason: 'disabled' };
  if (dry) return { ran: false, reason: 'dry' };
  if (!stateDir) return { ran: false, reason: 'no-state' };
  const p = reflectPaths(stateDir);
  const st = readJson(p.state, {}) || {};
  const today = localDay(at);

  if (!force) {
    if (st.lastRunDay === today) return { ran: false, reason: 'already-today' };
    const gap = st.lastRunDay ? dayDiff(st.lastRunDay, today) : null;
    if (gap !== null && gap >= 0 && gap < c.intervalDays) return { ran: false, reason: 'interval' };
    // 「夜里」不只看 22 点后：凌晨 0–5 点也算整理时段，跨天后就能跑。
    const h = new Date(at).getHours();
    if (h > NIGHT_END_HOUR && h < c.hour) return { ran: false, reason: 'too-early' };
  }

  const source = collectReflectSource({
    playground: playground || path.join(root || '', 'playground'),
    stateDir, at, days: c.sourceDays
  });
  // 2026-12-14：只有主题词、没有一件具体的小事时，模型必然写出「我发现自己会在深夜悄悄记下…」
  // 这类没有证据的套话（12-08~12-13 六天七条同句式坐实）。照 Generative Agents 的做法，
  // 反思必须落在可引用的观察上；没有观察就不反思，宁可空着，也不产一批模板句。
  if (!source.journalLines.length) {
    // 没素材不烧 token，也不写日期：等有素材的那天再跑。
    return { ran: false, reason: 'no-source' };
  }

  const gen = await generateReflection({ source, at, cfg, chat, log });
  if (!gen.ok) {
    // 失败也记日期：避免冷不丁在同一个晚上被心跳反复重试烧 token。
    writeState(stateDir, { lastRunDay: today, lastAttemptAt: at, lastError: gen.reason, shadow: c.shadow });
    log(`[reflect] 失败：${gen.reason}`);
    return { ran: false, reason: `model:${gen.reason}` };
  }

  const vc = resolveValidityConfig(cfg);
  const validUntil = ttlUntil(at, vc.reflectTtlDays);
  const applied = [];
  if (!c.shadow) {
    for (const text of gen.items) {
      const r = editSelf(stateDir, {
        section: 'view',
        text,
        reason: `daily-reflect:${today}`,
        source: 'reflect',
        at,
        validUntil
      }, { cfg });
      if (r.ok) applied.push({ text, action: r.action });
      else log(`[reflect] 写入 self 被拒：${r.reason}`);
    }
  }

  appendLedger(stateDir, {
    at, day: today, shadow: c.shadow, model: gen.model,
    items: gen.items, applied: applied.length,
    validUntil, source: { journalLines: source.journalLines.length, themes: source.themes.length },
    usage: gen.usage || null
  }, c.keep);
  writeState(stateDir, {
    lastRunDay: today, lastAttemptAt: at, items: gen.items.length,
    shadow: c.shadow, model: gen.model, applied: applied.length, validUntil
  });
  log(`[reflect] ${c.shadow ? '影子' : '已回写'} ${gen.items.length} 条（source: 小事 ${source.journalLines.length} / 主题 ${source.themes.length}）`);
  return { ran: true, shadow: c.shadow, items: gen.items, applied: applied.length > 0, validUntil };
}

/** 给展示/控制台：最近的反思（含是否生效、有效期）。 */
export function recentReflections(stateDir, { limit = 10 } = {}) {
  try {
    const p = reflectPaths(stateDir);
    const lines = fs.readFileSync(p.ledger, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Number(limit) || 10)).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}
