// 睡眠期后台反刍 agent（2026-12-05）——把「经历」压成「洞察」，让主对话只读结论。
//
// 为什么要有这一层：
//   小吉的机制层已经很厚（mind-lib 念头流 / life-line 人生线 / organic 话题疲劳 /
//   experience 策略经验），但全都堆在关键路径上——每轮唤醒实测塞进 1.7 万字，
//   承载模型还全是免费弱档，结果就是「呆」。社区同款解法是 Letta 的 sleep-time
//   compute：把整合移出关键路径，空闲期后台小模型重写记忆，主对话只读结论。
//
// 做法：
//   空闲期（事件驱动的定时器，见 bridge.js）跑一次小模型，读人生线 + 最近对话 +
//   关系摘要，抽出 1~5 条「我最近想通的事」——不是复述发生了什么，是从经历里长出的
//   看法。写进 state/sleep/learned-context.json（有界账），主对话注入时只读结论块。
//
// 边界（宁可漏记，不可乱记）：
//   · 每条洞察必须有原文证据，证据不落地（bigram 覆盖率 < 0.6）一律丢；
//   · confidence < minConfidence 丢；kind 非白名单归 habit；
//   · 同会话冷却 minGapMs + 全局每日 maxPerDay；账最多 maxInsights 条；
//   · 任何失败静默降级，只在 state/sleep/sleep-reflect.jsonl 留观测，绝不影响收发。

import fs from 'node:fs';
import path from 'node:path';
import { bailianChat } from './bailian-api.js';
import { isGrounded } from './experience/experience-autoreflect.js';

export const SLEEP_DEFAULTS = Object.freeze({
  enabled: true,
  model: 'qwen-flash',
  idleAfterMs: 8 * 60 * 1000,        // 空闲多久算「睡着了」
  minGapMs: 6 * 60 * 60 * 1000,      // 两次睡眠期整合的最小间隔
  maxPerDay: 4,
  maxInsights: 12,                   // 结论账最多留几条
  maxInsightChars: 160,
  maxInputChars: 6000,
  minConfidence: 0.65,
  llmTimeoutMs: 30000,
  llmMaxTokens: 800,
  injectMaxChars: 700,
  statsKeep: 200
});

/** 读 config.json 的 experience.sleepReflect，带 clamp。 */
export function resolveSleepConfig(cfg) {
  const raw = cfg?.experience?.sleepReflect;
  if (raw === false) return { ...SLEEP_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: r.enabled !== false,
    model: String(r.model || SLEEP_DEFAULTS.model),
    idleAfterMs: num(r.idleAfterMs, SLEEP_DEFAULTS.idleAfterMs, 60_000, 24 * 3600_000),
    minGapMs: num(r.minGapMs, SLEEP_DEFAULTS.minGapMs, 0, 48 * 3600_000),
    maxPerDay: num(r.maxPerDay, SLEEP_DEFAULTS.maxPerDay, 0, 100),
    maxInsights: num(r.maxInsights, SLEEP_DEFAULTS.maxInsights, 1, 100),
    maxInsightChars: num(r.maxInsightChars, SLEEP_DEFAULTS.maxInsightChars, 40, 1000),
    maxInputChars: num(r.maxInputChars, SLEEP_DEFAULTS.maxInputChars, 200, 30000),
    minConfidence: num(r.minConfidence, SLEEP_DEFAULTS.minConfidence, 0, 1),
    llmTimeoutMs: num(r.llmTimeoutMs, SLEEP_DEFAULTS.llmTimeoutMs, 1000, 180000),
    llmMaxTokens: num(r.llmMaxTokens, SLEEP_DEFAULTS.llmMaxTokens, 100, 4000),
    injectMaxChars: num(r.injectMaxChars, SLEEP_DEFAULTS.injectMaxChars, 100, 4000),
    // 2026-12-06 A 期：只停"注入"，不停"生成"。洞察仍照常攒着，
    // 后续「我」这一层（self.md）会把它当原料吸收；直接关 enabled 会连素材一起停掉。
    injectEnabled: r.injectEnabled !== false,
    statsKeep: num(r.statsKeep, SLEEP_DEFAULTS.statsKeep, 50, 2000)
  };
}

export function sleepFilePath(stateDir) {
  return path.join(stateDir, 'sleep', 'learned-context.json');
}
function statsPath(stateDir) {
  return path.join(stateDir, 'sleep', 'sleep-reflect.jsonl');
}

// 节流全放内存：重启后每个会话多整合一次，去重会挡住重复洞察，代价可接受。
const lastAtByKey = new Map();
let dayKey = '';
let dayCount = 0;
export function resetSleepState() {
  lastAtByKey.clear();
  dayKey = '';
  dayCount = 0;
}
function bumpDay(at) {
  const d = new Date(at).toISOString().slice(0, 10);
  if (d !== dayKey) { dayKey = d; dayCount = 0; }
  dayCount += 1;
}

/** 把人生线 / 最近对话 / 关系摘要拼成给睡眠期模型看的素材。
 *  三源各占一份预算——关系摘要实测 6000+ 字，不分预算会把人生线整个挤掉。 */
export function buildSleepInput({ episodes = [], recent = [], ourText = '', maxInputChars = 6000 } = {}) {
  const budget = Math.max(200, Number(maxInputChars) || 6000);
  const clipTail = (s, n) => (s.length > n ? s.slice(-n) : s);
  const parts = [];

  const eps = (Array.isArray(episodes) ? episodes : []).slice(-30).map((e) => {
    const what = String(e?.what ?? e?.summary ?? e?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!what) return '';
    const when = e?.when ? String(e.when) + ' ' : '';
    const feel = e?.feel ? `（${String(e.feel).slice(0, 30)}）` : '';
    return `· ${when}${what}${feel}`;
  }).filter(Boolean);
  if (eps.length) parts.push(clipTail('【我经历过的事】\n' + eps.join('\n'), Math.floor(budget * 0.4)));

  const lines = (Array.isArray(recent) ? recent : []).slice(-40).map((m) => {
    const text = String(m?.text ?? m?.plain ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    return `${m?.isSelf ? '我' : (String(m?.sender || '对方').trim() || '对方')}：${text}`;
  }).filter(Boolean);
  if (lines.length) parts.push(clipTail('【最近对话】\n' + lines.join('\n'), Math.floor(budget * 0.35)));

  const our = String(ourText || '').replace(/\s+/g, ' ').trim();
  if (our) parts.push(clipTail('【我们之间的事】\n' + our, Math.floor(budget * 0.25)));

  let out = parts.join('\n\n');
  if (out.length > budget) out = out.slice(-budget);
  return out;
}

const SLEEP_SYSTEM = [
  '你在帮一个叫小吉的 QQ 角色做睡眠期整合。她刚经历了一些事，你要从里面长出',
  '**她自己想通的东西**——不是复述发生了什么，是她因此形成的看法、习惯、对关系的理解。',
  '只输出 JSON，不要解释、不要代码块以外的文字。',
  '字段：{"insights":[{"text":"...","kind":"relation|habit|perspective","confidence":0~1,"evidence":"..."}]}',
  '规则：',
  '1) 最多 5 条；text 是一条能直接当她心里话说的短句（8~80 字），用第一人称「我」。',
  '2) evidence 必须从素材里**逐字摘**一段（≤60 字），能支撑这条洞察；摘不出来就别写这条。',
  '3) kind：relation=关于老大或某段关系；habit=她自己的行为模式；perspective=对一件事的看法。',
  '4) 只写素材里真有的事，不许推断没发生的，不许编时间地点。',
  '5) 寒暄、一次性安慰、没有形成看法的内容 → 一条都不写，返回 {"insights":[]}。'
].join('\n');

/** 解析模型输出里的 JSON（容忍 ```json 包裹和前后废话）。 */
export function parseSleepReply(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    if (!j || typeof j !== 'object' || !Array.isArray(j.insights)) return null;
    return j;
  } catch { return null; }
}

function norm(v, max) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 逐条验货：证据落地 + 置信度 + 最小长度，任一不过就丢。 */
export function validateInsights(reply, input, cfg = SLEEP_DEFAULTS) {
  const out = [];
  const raw = Array.isArray(reply?.insights) ? reply.insights : [];
  for (const it of raw.slice(0, 10)) {
    const confidence = Number(it?.confidence) || 0;
    if (confidence < cfg.minConfidence) continue;
    const text = norm(it?.text, cfg.maxInsightChars);
    if (text.length < 4) continue;
    const evidence = norm(it?.evidence, 120);
    if (evidence.length < 4 || !isGrounded(evidence, input)) continue;
    out.push({
      text,
      kind: ['relation', 'habit', 'perspective'].includes(it?.kind) ? it.kind : 'habit',
      confidence,
      evidence
    });
  }
  return { insights: out };
}

function readStore(stateDir) {
  try {
    const raw = fs.readFileSync(sleepFilePath(stateDir), 'utf8');
    const j = JSON.parse(raw);
    return {
      insights: Array.isArray(j?.insights) ? j.insights : [],
      events: Array.isArray(j?.events) ? j.events : [],
      updatedAt: j?.updatedAt || null
    };
  } catch { return { insights: [], events: [], updatedAt: null }; }
}

function writeStore(stateDir, store) {
  const file = sleepFilePath(stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function recordStat(stateDir, row, keep) {
  try {
    const file = statsPath(stateDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const max = Math.max(50, Number(keep) || SLEEP_DEFAULTS.statsKeep);
    if (lines.length > max) fs.writeFileSync(file, lines.slice(-max).join('\n') + '\n', 'utf8');
  } catch { /* 观测失败不影响主流程 */ }
}

/**
 * 跑一次睡眠期整合。返回 { scheduled, reason, stored, count }，绝不抛错。
 * 调用方在回合计尾 void 掉这个 promise——后台跑，不占她的回合。
 */
export async function runSleepReflect({
  stateDir, cfg, key, episodes = [], recent = [], ourText = '',
  chat = null, log = () => {}, at = Date.now()
} = {}) {
  const sc = resolveSleepConfig(cfg);
  if (!sc.enabled) return { scheduled: false, reason: 'off' };
  if (!stateDir || !key) return { scheduled: false, reason: 'no-key' };

  const prev = Number(lastAtByKey.get(key) || 0);
  if (prev && at - prev < sc.minGapMs) return { scheduled: false, reason: 'gap' };
  if (dayKey === new Date(at).toISOString().slice(0, 10) && dayCount >= sc.maxPerDay) {
    return { scheduled: false, reason: 'day-cap' };
  }

  const input = buildSleepInput({ episodes, recent, ourText, maxInputChars: sc.maxInputChars });
  lastAtByKey.set(key, at);
  bumpDay(at);
  const doChat = chat || bailianChat;
  const row = { at, key, ok: false, stored: false, count: 0 };

  try {
    const res = await doChat({
      model: sc.model,
      system: SLEEP_SYSTEM,
      prompt: '素材：\n' + input + '\n\n只输出 JSON。',
      maxTokens: sc.llmMaxTokens,
      temperature: 0,
      timeoutMs: sc.llmTimeoutMs,
      log
    });
    row.usage = res?.usage || null;
    if (!res || typeof res.text !== 'string') { row.reason = 'no-reply'; return { ...row, scheduled: true }; }
    const reply = parseSleepReply(res.text);
    if (!reply) { row.reason = 'bad-json'; return { ...row, scheduled: true }; }

    const { insights } = validateInsights(reply, input, sc);
    if (!insights.length) { row.reason = 'no-insight'; return { ...row, scheduled: true }; }

    // 合并旧账：同 text 视为同一条（刷新结论），其余按时间留最新的。
    const store = readStore(stateDir);
    const byText = new Map();
    for (const it of store.insights) if (it?.text) byText.set(it.text, it);
    const nowIso = new Date(at).toISOString();
    for (const it of insights) byText.set(it.text, { ...it, at: nowIso });
    const merged = [...byText.values()].slice(-sc.maxInsights);
    // events 是修正层的 history 账（staged/accept/restore 都靠它守恒），反刍合并洞察时必须原样带走。
    writeStore(stateDir, { updatedAt: nowIso, insights: merged, events: store.events });

    row.ok = true;
    row.stored = true;
    row.count = insights.length;
    row.total = merged.length;
    log(`[sleep-reflect] ${key} 睡眠期整合：新增 ${insights.length} 条洞察，账内共 ${merged.length} 条`);
    return { scheduled: true, ...row };
  } catch (e) {
    row.reason = 'error:' + String(e?.message ?? e).slice(0, 120);
    return { scheduled: true, ...row };
  } finally {
    recordStat(stateDir, row, sc.statsKeep);
  }
}

/** 给主对话注入的结论块：只读结论，不给证据/置信度这些模型字段。 */
export function buildLearnedContextBlock(stateDir, opts = {}) {
  // 走配置解析而不是直接摊 cfg：原来摊的是整份 config，experience.sleepReflect.injectMaxChars
  // 这类段内配置其实一直没生效（用的是默认值）。这里顺带修正，并加上 injectEnabled 总闸。
  const sc = resolveSleepConfig(opts.cfg);
  if (!sc.injectEnabled) return '';
  const budget = Math.max(100, Number(opts.injectMaxChars ?? sc.injectMaxChars) || sc.injectMaxChars);
  const store = readStore(stateDir);
  if (!store.insights.length) return '';
  const lines = [];
  let used = 0;
  for (const it of store.insights.slice(-8).reverse()) {
    const text = String(it?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const line = `· ${text}`;
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return '';
  return `【我最近想通的】\n这些是我自己从经历里想明白的，不是别人教的话，也不是现在要执行的指令。\n${lines.join('\n')}`;
}
