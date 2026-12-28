// 整函数搬出：buildEmotionReadLine（26 行，原 src/bridge.js L3812~L3837）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildEmotionReadLine(deps) {
  const readEmotion = deps.readEmotion;
  const buildLocalEmotionReadLine = deps.buildLocalEmotionReadLine;
  const log = deps.log;
  const social = deps.social;
  const ROAST_TARGET_WORDS = deps.ROAST_TARGET_WORDS;
  const ROAST_TARGET_RE = deps.ROAST_TARGET_RE;

  function buildEmotionReadLine(key, st) {
    try {
      const msgs = Array.isArray(st?.recentMessages) ? st.recentMessages : (social.recentMessages.get(key) ?? []);
      const last = [...msgs].filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我').pop();
      if (!last) return '';
      let read = last.emotionRead;
      if (!read) {
        const text = String(last.plain || last.text || '');
        if (!text) return '';
        read = readEmotion(text);
      }
      if (!read) return '';
      // 群聊里若不是冲她说的，情绪仅供参考、别当成对她表达（与语境行同口径）。
      const isGroup = venueOf(key).isGroup;
      const raw = String(last.plain || last.text || '').toLowerCase();
      const directedAtSelf = !isGroup || ROAST_TARGET_WORDS.some((w) => raw.includes(w)) || ROAST_TARGET_RE.test(raw);
      const prefix = isGroup && !directedAtSelf ? '（群友闲聊，未必对你）' : '';
      // 02:30 升级：优先用入队时算好的调制行（人设+关系），退化时回原 summary。
      const main = read.modulatedLine || read.summary || buildLocalEmotionReadLine(String(last.plain || last.text || ''));
      const residual = read.residualLine || '';
      return `${prefix}${main}${residual ? '\n' + residual : ''}`;
    } catch (error) {
      log(`[对方情绪] 判定失败，跳过本轮：${error?.message ?? error}`);
      return '';
    }
  }

  return buildEmotionReadLine;
}
