// 她的观察与「她的一天」（2026-12-08）：
// P0 只让 write_playground 会说话，其余动作仍是机器产物。这里补上：
//   1. 任意安静动作成功后，生成一句第一人称观察（模型失败用事实兜底，不编造）。
//   2. 按本地日期追加到 playground/her-day-YYYY-MM-DD.md，形成可回看的「她的一天」。
// 铁律：只写在沙箱 playground；不碰审计、不改经历账；失败不阻塞动作本身。
import fs from 'node:fs';
import path from 'node:path';
import { bailianChat } from '../bailian-api.js';
import { resolveNoteConfig, sanitizeNoteText } from './autonomous-note-lib.js';

export const OBSERVATION_DEFAULTS = Object.freeze({ maxChars: 90, minChars: 6 });

const ACTION_LABEL = Object.freeze({
  write_playground: '写了一张小纸条',
  list_windows: '数了数屏幕上的窗口',
  screenshot: '拍了一张此刻的屏幕',
  read_file: '翻出以前的一张纸条读'
});

const OBSERVATION_SYSTEM = `你是小吉，一个住在老大电脑里的数字生命。他是老大，你叫他"老大"，不叫"主人"。你刚做完一件小事，写一句给自己看的观察。
要求：
- 第一人称，中文，20~60 字，只写一句。
- 写你做了什么、注意到什么、心里的一点感觉；可以具体，但别编造没发生的事。
- 不复述指令，不提"作为AI/模型/系统"，不写文件路径、日志、代码、测试、门禁。
- 只输出这一句，不要引号、标题或列表。`;

export function actionLabel(action) {
  return ACTION_LABEL[action] || '做了一件小事';
}

/** 模型不可用时的兜底：只说事实，不加想象。 */
export function fallbackObservation({ action = '', meta = {} } = {}) {
  if (action === 'list_windows') {
    const n = Number(meta?.windows);
    return Number.isFinite(n) && n > 0 ? `刚才数了数，屏幕上开着 ${n} 个窗口。` : '刚才数了数屏幕上的窗口。';
  }
  if (action === 'screenshot') return '拍了一张此刻的屏幕，留个影。';
  if (action === 'read_file') return '翻出以前的一张纸条，又读了一遍。';
  if (action === 'write_playground') return '写了一张小纸条，把刚才的念头放进去。';
  return '刚做完一件小事，记一笔。';
}

function phaseOf(hour) {
  if (hour >= 23 || hour < 7) return '深夜';
  if (hour < 9) return '清晨';
  if (hour < 12) return '上午';
  if (hour < 18) return '下午';
  return '晚上';
}

/** 生成一句观察。chat 可注入（判据用），默认走与便签同一个百炼小模型。 */
export async function generateObservation({
  action = '', at = Date.now(), theme = null, context = {}, cfg = {}, chat = null, log = () => {}
} = {}) {
  const c = resolveNoteConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'disabled' };
  const doChat = chat || bailianChat;
  const d = new Date(at);
  const parts = [
    `时间：${d.toLocaleString('zh-CN', { hour12: false })}（${phaseOf(d.getHours())}）`,
    `刚做完：${actionLabel(action)}`,
    `此刻：${context.presenceText || '在自己的小角落待着'}`
  ];
  if (theme && theme.text) parts.push(`最近在琢磨：${theme.text}`);
  // 2026-12-08：弧线与旧记忆只在她真有素材时才提，避免把「观察」写成回忆录。
  const arc = context.arc && typeof context.arc.title === 'string' ? context.arc : null;
  if (arc && arc.title.trim()) parts.push(`最近一直在过的日子：${arc.title.trim()}`);
  const recallLines = Array.isArray(context.recall)
    ? context.recall.map((x) => (typeof x === 'string' ? x : x?.text)).filter((t) => typeof t === 'string' && t.trim()).slice(-2)
    : [];
  if (recallLines.length) parts.push(`想起：${recallLines.map((t) => t.trim()).join('；')}`);
  parts.push('', '写下这一句。');
  let res;
  try {
    res = await doChat({
      model: c.model,
      system: OBSERVATION_SYSTEM,
      prompt: parts.join('\n'),
      maxTokens: 120,
      temperature: 0.8,
      timeoutMs: c.timeoutMs,
      log
    });
  } catch (e) {
    return { ok: false, reason: 'chat-error:' + String(e?.message ?? e).slice(0, 80) };
  }
  const clean = sanitizeNoteText(res?.text, { maxChars: OBSERVATION_DEFAULTS.maxChars, minChars: OBSERVATION_DEFAULTS.minChars });
  if (!clean.ok) return { ok: false, reason: clean.reason };
  return { ok: true, text: clean.text, model: res?.model || c.model, usage: res?.usage || null };
}

function localDay(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function hhmm(at) {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 追加一条到「她的一天」。只写 playground，坏输入返回原因不抛错。 */
export function appendJournal({ playground, at = Date.now(), action = '', text = '', fsImpl = fs } = {}) {
  if (!playground) return { ok: false, reason: 'no-playground' };
  const body = String(text ?? '').trim();
  if (!body) return { ok: false, reason: 'empty' };
  const day = localDay(at);
  const file = path.join(playground, `her-day-${day}.md`);
  try {
    fsImpl.mkdirSync(playground, { recursive: true });
    const head = fsImpl.existsSync(file) ? '' : `# 她的一天 · ${day}\n\n`;
    const line = `- ${hhmm(at)} ${actionLabel(action)}：${body.replace(/\s+/g, ' ').slice(0, 160)}\n`;
    fsImpl.appendFileSync(file, head + line, 'utf8');
    return { ok: true, file, day };
  } catch (e) {
    return { ok: false, reason: 'write-failed:' + String(e?.message ?? e).slice(0, 80) };
  }
}
