// 策略经验自动反刍（2026-11-27）——把「写入」从靠她自觉改成硬机制。
//
// 为什么要有这个模块：看板上的「策略经验」实测只有 1 条，11-22 之后 5 天 0 新增；
// 期间自省提示每天发出 14~21 次，但她 1593 条工具调用里一次 qq_learn 都没调
// （11-25 唯一一次还被 qq_tool_call 的「按需工具里没有这个名字」挡了回去）。
// 根因不是召回算法，是**写入侧全靠 agent 自觉**——这正是项目记忆里那条教训：
// 「仅靠 agent 自觉无法保证用户级规则的落地，必须通过硬门禁机制从根源上拦截」。
//
// 做法：每回合真的发出去话（sendToolSucceeded）之后，在后台拿最近几条对话
// 交给一次小模型复盘：有没有一条以后还能用的「场景 → 做法 → 结果」？
// 有且够格就直接写进经验库，不经过她、不占她的回合。
//
// 边界（宁可漏记，不可乱记）：
//   · 每会话冷却 minGapMs（默认 10 分钟），全天全局上限 maxPerDay（默认 60 次调用）；
//   · 小模型说 worth=false / confidence 不够 / 没有来源原话 → 一律不写；
//   · 落库走 addExperience，宪法闸、去重、容量淘汰、历史审计全部沿用；
//   · 任何失败静默降级，绝不影响消息收发；
//   · 每次调用记一行 state/experience/auto-reflect.jsonl（有界），用来回答「到底触发了没」。

import fs from 'node:fs';
import path from 'node:path';
import { addExperience, resolveExperienceConfig } from './experience-lib.js';
import { bailianChat } from '../bailian-api.js';

export const AUTOREFLECT_DEFAULTS = Object.freeze({
  enabled: true,
  model: 'qwen-flash',
  minGapMs: 10 * 60 * 1000,   // 同一会话两次反刍的最小间隔
  maxPerDay: 60,              // 全局每日调用上限（成本闸）
  lookback: 8,                // 取最近几条消息做素材
  maxInputChars: 1800,
  minConfidence: 0.6,
  llmTimeoutMs: 20000,
  llmMaxTokens: 500,
  statsKeep: 500
});

export function resolveAutoReflectConfig(cfg) {
  const raw = cfg?.experience?.autoReflect;
  if (raw === false) return { ...AUTOREFLECT_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: r.enabled !== false,
    model: String(r.model || AUTOREFLECT_DEFAULTS.model),
    minGapMs: num(r.minGapMs, AUTOREFLECT_DEFAULTS.minGapMs, 60000, 24 * 3600_000),
    maxPerDay: num(r.maxPerDay, AUTOREFLECT_DEFAULTS.maxPerDay, 0, 500),
    lookback: num(r.lookback, AUTOREFLECT_DEFAULTS.lookback, 2, 20),
    maxInputChars: num(r.maxInputChars, AUTOREFLECT_DEFAULTS.maxInputChars, 200, 8000),
    minConfidence: num(r.minConfidence, AUTOREFLECT_DEFAULTS.minConfidence, 0, 1),
    llmTimeoutMs: num(r.llmTimeoutMs, AUTOREFLECT_DEFAULTS.llmTimeoutMs, 1000, 120000),
    llmMaxTokens: num(r.llmMaxTokens, AUTOREFLECT_DEFAULTS.llmMaxTokens, 100, 4000),
    statsKeep: num(r.statsKeep, AUTOREFLECT_DEFAULTS.statsKeep, 50, 5000)
  };
}

// ── 会话节流：全部放内存。重启后每个会话多复盘一次，去重会挡住重复条，代价可接受。 ──
const lastAtByKey = new Map();
let dayKey = '';
let dayCount = 0;

/** 单测用：清空节流状态。 */
export function resetAutoReflectState() {
  lastAtByKey.clear();
  dayKey = '';
  dayCount = 0;
}

function bumpDay(at) {
  const d = new Date(at).toISOString().slice(0, 10);
  if (d !== dayKey) { dayKey = d; dayCount = 0; }
  dayCount += 1;
}

function statsPath(stateDir) {
  return path.join(stateDir, 'experience', 'auto-reflect.jsonl');
}

function recordStat(stateDir, row, keep) {
  try {
    const file = statsPath(stateDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const max = Math.max(50, Number(keep) || AUTOREFLECT_DEFAULTS.statsKeep);
    if (lines.length > max) fs.writeFileSync(file, lines.slice(-max).join('\n') + '\n', 'utf8');
  } catch { /* 观测失败不影响主流程 */ }
}

/** 把最近消息拼成给复盘模型看的对话文本（只取她真发出去过的完整句子）。 */
export function buildTranscript(recent, { lookback = 8, maxInputChars = 1800 } = {}) {
  const list = (Array.isArray(recent) ? recent : [])
    .filter((m) => m && typeof (m.text ?? m.plain) === 'string')
    .slice(-Math.max(1, lookback));
  const lines = [];
  for (const m of list) {
    const text = String(m.text ?? m.plain ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // 表情/语音/文件这类占位符不是内容，标出来但不作为「双方说话」的证据。
    lines.push(`${m.isSelf ? '我' : (String(m.sender || '对方').trim() || '对方')}：${text}`);
  }
  let out = lines.join('\n');
  if (out.length > maxInputChars) out = out.slice(-maxInputChars);
  return out;
}

const REFLECT_SYSTEM = [
  '你是对话复盘员，只做一件事：判断这段对话里有没有一条**以后还能复用**的应对策略。',
  '只输出 JSON，不要解释、不要代码块标记以外的任何文字。',
  '字段：{"worth":true|false,"confidence":0~1,"scene":"...","action":"...","outcome":"good|bad|neutral","evidence":"...","when":"..."}',
  '判定标准：',
  '1) scene 写「什么处境下」，但要写成**处境类型**，不是这一次的具体细节：不出现人名（写成「对方」）、不出现「这句/这个/那次」这类指代。',
  '   判据是复用：下次遇到**同一类**处境能一眼对上号才算合格，只能对上这一次的不算。',
  '   对比：「他熬夜还嘴硬时」只对得上这一次；「对方嘴上说自己没事、其实在硬撑时」才能复用。',
  '   也不能反过来写成「聊天时」「收到消息时」这种空话——那样召回时对不上任何具体处境。',
  '   **scene 只能写对话里看得到的处境，不许引入对话里没出现的词（比如对话只是睡前贫嘴，就不许写成「熬夜加班」）。**',
  '2) action 是「我实际做了什么」，用陈述句，不超过 80 字，不要写成命令；同样避免只对某个人成立的说法。',
  '3) outcome 只有在结果明确时才是 good（有效）/ bad（搞砸了）；拿不准就 neutral。',
  '4) evidence 必须从对话原文里**逐字摘**一段（≤60 字），能支撑 scene/action；摘不出来就说明这条不该记，worth=false。',
  '5) 寒暄、纯信息问答、一次性的情绪安慰、没有明确做法的闲聊 → worth=false。',
  '6) 这条策略只对这一次或这一个人成立（具体请求、一次性事实、只对某人有用的哄法）→ worth=false，不能复用的不算策略。',
  '7) 只复盘这段对话，不要推断没发生的事，不要评价人品。'
].join('\n');

// 证据落地检查（2026-11-27）：实测 qwen-flash 会写出「他熬夜还嘴硬时」这种
// 对话里根本没有的处境——不拦的话，自动写入等于批量生产幻觉经验。
// 这里用字 bigram 覆盖率核对 evidence 是否真的在原文里（容忍标点/换行差异）。
function bigramsOf(text) {
  const s = String(text || '').toLowerCase().replace(/[\s\p{P}]+/gu, '');
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  if (s.length === 1) out.add(s);
  return out;
}
export function isGrounded(evidence, transcript, threshold = 0.6) {
  const ev = bigramsOf(evidence);
  const tx = bigramsOf(transcript);
  if (!ev.size || !tx.size) return false;
  let hit = 0;
  for (const g of ev) if (tx.has(g)) hit++;
  return hit / ev.size >= threshold;
}

/** 解析模型输出里的 JSON（容忍 ```json 包裹和前后废话）。 */
export function parseReflectReply(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    if (!j || typeof j !== 'object') return null;
    return j;
  } catch {
    return null;
  }
}

function normField(v, max) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * 回合计尾调用：同步做完闸门判断，通过才在后台跑。
 * 返回 { scheduled:boolean, reason:string }，绝不抛错。
 *
 * @param {object} p
 * @param {string} p.stateDir
 * @param {object} p.cfg              config.json 全文（读 experience.autoReflect）
 * @param {string} p.key              会话 key（group:xxx / private:xxx）
 * @param {Array}  p.recent           getSocialV2State(key).recentMessages
 * @param {Function} [p.chat]         注入用，默认 bailianChat（单测传假实现）
 * @param {number} [p.at]
 */
export function maybeAutoReflect({ stateDir, cfg, key, recent, log = () => {}, chat = null, at = Date.now() } = {}) {
  const arc = resolveAutoReflectConfig(cfg);
  if (!arc.enabled) return { scheduled: false, reason: 'off' };
  if (!stateDir || !key) return { scheduled: false, reason: 'no-key' };
  const ecfg = resolveExperienceConfig(cfg);
  if (ecfg.enabled === false) return { scheduled: false, reason: 'experience-off' };

  const prev = Number(lastAtByKey.get(key) || 0);
  if (prev && at - prev < arc.minGapMs) return { scheduled: false, reason: 'gap' };
  if (dayKey === new Date(at).toISOString().slice(0, 10) && dayCount >= arc.maxPerDay) {
    return { scheduled: false, reason: 'day-cap' };
  }

  const msgs = Array.isArray(recent) ? recent.slice(-arc.lookback) : [];
  const theirs = msgs.filter((m) => m && !m.isSelf && String(m.text ?? m.plain ?? '').trim().length >= 4);
  const mine = msgs.filter((m) => m && m.isSelf && String(m.text ?? m.plain ?? '').trim().length >= 6
    && !/^\[(表情|语音|文件|图片|图片\/表情|视频)/.test(String(m.text ?? m.plain ?? '').trim()));
  // 两边都得有实际内容：她没说话、或对方只发了个「嗯」，都不值得复盘。
  if (!theirs.length || !mine.length) return { scheduled: false, reason: 'thin' };

  const transcript = buildTranscript(msgs, arc);
  if (!transcript) return { scheduled: false, reason: 'empty' };

  lastAtByKey.set(key, at);
  bumpDay(at);
  const doChat = chat || bailianChat;

  void (async () => {
    let row = { at, key, ok: false, worth: null, stored: false };
    try {
      const res = await doChat({
        model: arc.model,
        system: REFLECT_SYSTEM,
        prompt: '对话：\n' + transcript + '\n\n只输出 JSON。',
        maxTokens: arc.llmMaxTokens,
        temperature: 0,
        timeoutMs: arc.llmTimeoutMs,
        log
      });
      row.usage = res?.usage || null;
      if (!res || typeof res.text !== 'string') { row.reason = 'no-reply'; return; }
      const j = parseReflectReply(res.text);
      if (!j) { row.reason = 'bad-json'; return; }
      row.worth = j.worth === true;
      row.confidence = Number(j.confidence) || 0;
      // D2（2026-12-06）：原来三道硬门（worth / confidence / grounded）实测把她压成 5 天 1 条。
      // 现在硬门只留 isGrounded 一道：模型说"不值"或"没把握"的照样落 observe 层——
      // observe 不注入提示词（等于隔离区），攒够同族次数、被用对了才升级；
      // 误判的代价从"污染提示词"降成"多占一行存储"。

      const scene = normField(j.scene, ecfg.maxCharsPerField);
      const action = normField(j.action, ecfg.maxCharsPerField);
      const evidence = normField(j.evidence, ecfg.maxEvidenceChars);
      const when = normField(j.when, 80);
      const outcome = ['good', 'bad', 'neutral'].includes(j.outcome) ? j.outcome : 'neutral';
      if (scene.length < 4 || action.length < 4) { row.reason = 'thin-fields'; return; }
      // 证据必须真的在原文里：没有落地原话的「经验」就是幻觉，宁可不记。
      if (evidence.length < 6 || !isGrounded(evidence, transcript)) { row.reason = 'evidence-not-grounded'; return; }

      const saved = addExperience(stateDir, {
        scene, action, outcome, evidence, when,
        layer: 'observe',
        conf: Math.min(1, Math.max(0.2, row.confidence || 0.5)),
        tags: ['自动复盘'],
        // 2026-12-12：内核早就做了来源分级（SOURCE_KINDS / SOURCE_TRUST_DEFAULT），
        // normalizeSource 里注释写的是"先做 provenance 标注与信任分级，再谈召回质量"，
        // 但生产写入点一处都没传 —— 实测 196 条全是 kind=unknown / trust=0.5，
        // 等于来源这一维白造了。自动复盘是模型自己看着原文复盘的，
        // 且下面过了 isGrounded（证据必须真的在 transcript 里），按内核约定归 self。
        // 2026-12-13（ADR-0045）：来源身份的失真修正——这条知识是从**哪个群**的原文里摘的，
        // 来源就该是那个群，而不是"self"。原来全写成 self:auto-reflect，194 条来源身份完全相同，
        // 交叉验证（ADR-0044）于是永远找不到第二个投票人——机制修好了却没有第二个来源可用。
        // kind=chat（别人在聊天里说的、她照原文摘）、ref=会话 key：不同群才算不同来源；
        // 同群内多人复述仍算同一来源（保守，不虚抬）。
        // trust 显式给 0.7：比 chat 默认 0.6 高——下面过了 isGrounded，证据确实在原文里；
        // 但比 self 的 0.9 低——这是转述，不是她自己的判断。
        source: { kind: 'chat', ref: String(key), trust: 0.7 },
        // 来源会话只做计量（2026-12-14 深夜）：存 kind + 哈希短码，不落地群号；scope 仍是 global。
        origin: String(key),
        note: 'auto-reflect'
      }, { ecfg, at: Date.now() });
      row.ok = saved?.ok === true;
      row.stored = saved?.ok === true;
      row.reinforced = saved?.reinforced === true;
      row.id = saved?.item?.id || null;
      row.scene = scene.slice(0, 80);
      if (!saved?.ok) row.reason = String(saved?.error || 'add-failed').slice(0, 120);
    } catch (e) {
      row.reason = 'error:' + String(e?.message ?? e).slice(0, 120);
    } finally {
      recordStat(stateDir, row, arc.statsKeep);
      if (row.stored) log(`[auto-reflect] ${key} 自动记下一条策略经验（${row.reinforced ? '强化已有' : '新增'}）：${row.scene || ''}`);
    }
  })().catch(() => { /* 已内部兜底 */ });

  return { scheduled: true, reason: 'ok' };
}
