// 整函数搬出：refreshEmotionTierV2（18 行，原 src/bridge.js L13260~L13277）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createRefreshEmotionTierV2(deps) {
  const fatigueTierV2 = deps.fatigueTierV2;
  const cfg = deps.cfg;
  const peopleEmotion = deps.peopleEmotion;

  function refreshEmotionTierV2(key, st) {
    if (!st || !venueOf(key).isGroup) return null;
    const now = Date.now();
    const wCfg = cfg.socialV2?.wake ?? {};
    if (Number(st.emotionCheckedAt) && now - Number(st.emotionCheckedAt) < Number(wCfg.emotionCheckMs ?? 60000)) {
      return fatigueTierV2(key, st);
    }
    st.emotionCheckedAt = now;
    try {
      const snap = peopleEmotion.snapshot({});
      st.emotionFatigue = Number(snap?.effective?.fatigue) || 0;
      st.emotionLoad = Number(snap?.fatigueLoad) || 0;
    } catch {
      st.emotionFatigue = 0;
      st.emotionLoad = 0;
    }
    return fatigueTierV2(key, st);
  }

  return refreshEmotionTierV2;
}
