/**
 * 换本子时带过去的「生活摘要」。
 *
 * 【要解决什么】2026-12-28 实测：她换本子（上下文压缩换新会话）时只交接最近 60 条
 * 对话（约 2500 字），而她的生活记忆分散在四份文件里——当天 activity 流水、日记、
 * her/state.json 的 doing/mood/plan、以及更早的对话——一份都没跟过去。结果就是
 * 用户说的「一换本子就失忆」：新本子只接得住「刚才聊到哪」，接不住「我今天干了什么」。
 *
 * 【为什么是纯模板不调模型】
 * 换本子本来就发生在上下文要爆的时刻，这时候再调一次 LLM 摘要，既慢又可能同样撞窗口，
 * 还会把费用和失败点加在关键路径上。这里只做「把已有的事实挑出来、按固定格式拼成一段」，
 * 零延迟、零成本、可离线断言。
 *
 * 【约占多少】默认封顶 400 字。尾巴本身有 18000 字的空间（实际只用掉两千多），
 * 400 字只占 2%，不会把压缩问题搬到换本子上。
 *
 * 【输入是原始文本】不做文件 IO，读文件的活留给调用方——这样这个函数可以在用例里
 * 用几行假数据直接断言，不必碰她的真实资料。
 */

/** 从 activity 流水里挑出她「说过的话」（qq_say 的正文），去重、按出现顺序。 */
export function pickSays(activityLines, { limit = 6, maxCharsEach = 40 } = {}) {
  const seen = new Set();
  const out = [];
  for (const line of Array.isArray(activityLines) ? activityLines : []) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || row.tool !== 'qq_say') continue;
    let inner;
    try { inner = JSON.parse(row.summary); } catch { continue; }
    const text = String(inner?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // 同一句说两遍只留第一遍：摘要里重复等于给她示范「复读是对的」。
    const norm = text.replace(/[，。！？、,.!?~～…\s]/g, '');
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(text.length > maxCharsEach ? text.slice(0, maxCharsEach) + '…' : text);
    if (out.length >= limit) break;
  }
  return out;
}

/** 把日记正文压成一句：去 Markdown 记号、去空行、超长截断。 */
export function squeezeDiary(diaryText, { maxChars = 160 } = {}) {
  const flat = String(diaryText ?? '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\n{2,}/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > maxChars ? flat.slice(0, maxChars) + '…' : flat;
}

/**
 * 拼一段「她还记得自己是谁、今天在干嘛」的摘要，放在换本子尾巴的最前面。
 * @param {{activityLines?:string[], diaryText?:string, herState?:object, now?:number, maxChars?:number}} input
 * @returns {string} 摘要正文；什么都没读到就返 ''（调用方据此不插空段）
 */
export function buildLifeRecap({ activityLines = [], diaryText = '', herState = null, now = Date.now(), maxChars = 400 } = {}) {
  const parts = [];

  const state = herState && typeof herState === 'object' ? herState : {};
  const doing = String(state.doing ?? '').trim();
  const mood = String(state.mood ?? '').trim();
  const plan = String(state.plan ?? '').trim();
  const planFor = String(state.planFor ?? '').trim();
  const bits = [];
  if (doing) bits.push(`在做：${doing}`);
  if (mood) bits.push(`心情：${mood}`);
  if (plan) bits.push(`打算${planFor ? `（${planFor}）` : ''}：${plan}`);
  const sleeping = state.sleeping === true;
  const sleepSince = Number(state.sleepSince ?? 0);
  if (sleeping) {
    const hours = sleepSince > 0 ? Math.max(0, Math.round((now - sleepSince) / 3600_000)) : null;
    bits.push(hours == null ? '状态：睡着' : `状态：睡着约 ${hours} 小时`);
  }
  if (bits.length) parts.push(`【我自己】${bits.join('；')}`);

  const says = pickSays(activityLines);
  if (says.length) parts.push(`【今天说过】${says.map((s, i) => `${i + 1}. ${s}`).join('  ')}`);

  const diary = squeezeDiary(diaryText);
  if (diary) parts.push(`【最近的日记】${diary}`);

  let text = parts.join('\n');
  if (!text) return '';
  if (text.length > maxChars) text = text.slice(0, maxChars) + '…';
  return text;
}
