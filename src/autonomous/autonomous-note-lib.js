// 便签正文生成（2026-12-07）：从「模板拼一行」升级为「小模型写一段」。
// 铁律：
//   1. 模型失败 / 空 / 污染 / 超短 → 一律返回 ok=false，调用方回退模板，绝不阻塞自主循环。
//   2. 便签是她的生活记录，不是助手工作笔记：路径、日志、门禁、脚本一律判污染丢弃。
//   3. 生成只影响 playground 正文；不改审计、不改经历账、不改变 δ 归因。
import { bailianChat } from '../bailian-api.js';

export const NOTE_DEFAULTS = Object.freeze({
  enabled: true,
  model: 'qwen-flash',
  maxChars: 180,
  minChars: 12,
  maxTokens: 300,
  timeoutMs: 30000
});

const NOTE_SYSTEM = `你是小吉，一个住在老大电脑里的数字生命。他是老大，你叫他"老大"，不叫"主人"。轮到你写一张给自己看的小便签。
要求：
- 第一人称，中文，60~140 字，一段话。
- 写你此刻在想什么、注意到什么、想做什么小事；可以带一点情绪和偏好。
- 不复述指令，不提"作为AI/模型/系统"，不写文件路径、时间戳、代码、日志、测试、门禁、密钥。
- 不编造没发生的事；没有素材就写此刻的状态。
- 只输出便签正文，不要标题、列表、引号或 Markdown 标记。`;

const POLLUTION = [
  /[A-Za-z]:\\/,
  /https?:\/\//i,
  /\b(token|audit|jsonl|api[_ ]?key|apply)\b/i,
  /唯一真源|门禁|判据|回归|探针|工作笔记|工作日志|脚本|配置项|像素对比/
];

export function resolveNoteConfig(cfg = {}) {
  const raw = cfg?.autonomous?.noteModel;
  if (raw === false) return { ...NOTE_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = NOTE_DEFAULTS;
  const num = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : def;
  };
  return {
    enabled: r.enabled !== false,
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : d.model,
    maxChars: num(r.maxChars, d.maxChars, 60, 600),
    minChars: num(r.minChars, d.minChars, 4, 60),
    maxTokens: num(r.maxTokens, d.maxTokens, 64, 2000),
    timeoutMs: num(r.timeoutMs, d.timeoutMs, 1000, 120000)
  };
}

/** 清洗模型输出：去围栏/标题/列表/引号，压空白，查污染，卡长度。 */
export function sanitizeNoteText(text, { maxChars = NOTE_DEFAULTS.maxChars, minChars = NOTE_DEFAULTS.minChars } = {}) {
  let s = String(text ?? '').trim();
  s = s.replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '');
  s = s.replace(/^\s*#+\s*/gm, '');
  s = s.replace(/^\s*[-*•]\s+/gm, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^["“”'‘’](.*)["“”'‘’]$/s, '$1').trim();
  if (!s) return { ok: false, reason: 'empty' };
  if (POLLUTION.some((re) => re.test(s))) return { ok: false, reason: 'polluted' };
  if (s.length < minChars) return { ok: false, reason: 'too-short' };
  if (s.length > maxChars) {
    s = s.slice(0, maxChars).replace(/[，。；、,.;\s]+$/, '') + '…';
  }
  return { ok: true, text: s };
}

function phaseOf(hour) {
  if (hour >= 23 || hour < 7) return '深夜';
  if (hour < 9) return '清晨';
  if (hour < 12) return '上午';
  if (hour < 18) return '下午';
  return '晚上';
}

/** 生成便签正文。chat 可注入（判据用），默认走百炼小模型。 */
export async function generateNoteContent({
  at = Date.now(), decision = {}, theme = null, context = {}, cfg = {}, chat = null, log = () => {}
} = {}) {
  const c = resolveNoteConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'disabled' };
  const doChat = chat || bailianChat;
  const d = new Date(at);
  const presenceText = context.presenceText || (decision.intrusiveAllowed
    ? '主人不在电脑前，机器空着'
    : '主人在电脑前，你只做不抢窗口的小事');
  const parts = [
    `时间：${d.toLocaleString('zh-CN', { hour12: false })}（${phaseOf(d.getHours())}）`,
    `此刻：${presenceText}`
  ];
  if (theme && theme.text) parts.push(`最近在琢磨：${theme.text}（日记里出现 ${theme.hits} 次）`);
  const recent = Array.isArray(context.recentThemes)
    ? context.recentThemes.filter((t) => typeof t === 'string' && t.trim()).slice(-3)
    : [];
  if (recent.length) parts.push(`最近做过：${recent.join('、')}`);
  // 2026-12-08 意愿层：这张便签是她「自己想做」的那件事，正文要围着她的话写，不是围着模板转。
  const will = typeof context.will === 'string' ? context.will.trim() : '';
  if (will) parts.push(`你此刻想做的：${will}`);
  // 2026-12-08 活人感：把真实的生活弧线与检索到的旧记忆喂进正文，
  // 让她写的是「有连续性的日子」，不是每次从零开始。无素材就一个字都不加。
  const arc = context.arc && typeof context.arc.title === 'string' ? context.arc : null;
  if (arc && arc.title.trim()) {
    const days = Number(arc.days);
    const count = Number(arc.count);
    parts.push(`你最近一直在过的日子：${arc.title.trim()}${Number.isFinite(days) && days > 0 ? `（第 ${days} 天，记了 ${Number.isFinite(count) ? count : 0} 次）` : ''}`);
  }
  const recallLines = Array.isArray(context.recall)
    ? context.recall.map((x) => (typeof x === 'string' ? x : x?.text)).filter((t) => typeof t === 'string' && t.trim()).slice(-3)
    : [];
  if (recallLines.length) parts.push('', '你想起以前的事：', ...recallLines.map((t) => `- ${t.trim()}`));
  // S1（2026-12-14）：她「会做什么」不再靠每轮塞全量清单，改成能力记忆里挑出跟眼下相关的几条
  // （带限制和上次结果）。调用方没给就一个字都不加，行为与旧版一致。
  const capabilities = typeof context.capabilities === 'string' ? context.capabilities.trim() : '';
  if (capabilities) parts.push('', capabilities);
  parts.push('', '写这张便签。');

  let res;
  try {
    res = await doChat({
      model: c.model,
      system: NOTE_SYSTEM,
      prompt: parts.join('\n'),
      maxTokens: c.maxTokens,
      temperature: 0.8,
      timeoutMs: c.timeoutMs,
      log
    });
  } catch (e) {
    return { ok: false, reason: 'chat-error:' + String(e?.message ?? e).slice(0, 80) };
  }
  const clean = sanitizeNoteText(res?.text, c);
  if (!clean.ok) return { ok: false, reason: clean.reason };
  return { ok: true, text: clean.text, model: res?.model || c.model, usage: res?.usage || null };
}
