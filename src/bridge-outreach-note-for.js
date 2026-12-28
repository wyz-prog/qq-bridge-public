// 整函数搬出：outreachNoteFor（14 行，原 src/bridge.js L3804~L3817）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createOutreachNoteFor(deps) {
  const log = deps.log;
  const buildOutreachNote = deps.buildOutreachNote;
  const emotionStore = deps.emotionStore;
  const peopleEmotion = deps.peopleEmotion;

  function outreachNoteFor(key, ecfg, now = Date.now()) {
    const oc = ecfg && ecfg.outreach;
    if (!oc || oc.enabled === false || !venueOf(key).isPrivate) return '';
    const tick = emotionStore.noteOutreachIdle(key, oc, now);
    if (tick && tick.ticked && tick.deltas && peopleEmotion && typeof peopleEmotion.applyMoodDeltas === 'function') {
      try {
        // 同步进提示词真正读取的「整体心情」主账本，数值才会出现在模型看到的文本里。
        peopleEmotion.applyMoodDeltas(tick.deltas, { cap: tick.cap, at: now });
      } catch (err) {
        log('[情绪] 整体心情同步失败，忽略：' + String(err && err.message ? err.message : err));
      }
    }
    return buildOutreachNote(emotionStore.getOutreach(key, now), oc, now);
  }

  return outreachNoteFor;
}
