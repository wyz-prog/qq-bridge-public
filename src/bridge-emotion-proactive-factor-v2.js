// 整函数搬出：emotionProactiveFactorV2（24 行，原 src/bridge.js L16010~L16033）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEmotionProactiveFactorV2(deps) {
  const intimacyCurrentOfV2 = deps.intimacyCurrentOfV2;
  const intimacyDetailOfV2 = deps.intimacyDetailOfV2;
  const peopleEmotion = deps.peopleEmotion;

  function emotionProactiveFactorV2(key, st = null) {
    let eff = null;
    try {
      const qq = /^private:(\d+)$/.exec(String(key || ''))?.[1];
      eff = peopleEmotion.snapshot({ qq: qq || undefined })?.effective || null;
    } catch { eff = null; }
    const detail = intimacyDetailOfV2(key, st);
    const intimacy = intimacyCurrentOfV2(st, detail.score);
    if (!eff) return { factor: 1, fatigue: 0, joy: 0, anger: 0, sadness: 0, intimacy, intimacyTarget: detail.score, lowMood: false, close: intimacy >= 70 };
    const v = (k) => Number(eff[k]) || 0;
    const fatigue = v('fatigue');
    const joy = v('joy');
    const anger = v('anger');
    const sadness = v('sadness');
    let factor = 1;
    if (fatigue >= 70) factor = 0;
    else if (fatigue >= 55) factor = 0.35;
    else if (fatigue >= 40) factor = 0.7;
    const lowMood = anger >= 45 || sadness >= 50;
    const close = intimacy >= 70;
    if (factor > 0 && lowMood) factor *= close ? 1.3 : 0.3;
    if (factor > 0 && !lowMood && fatigue < 40 && joy >= 55) factor *= 1.2;
    return { factor: Math.round(factor * 100) / 100, fatigue, joy, anger, sadness, intimacy, intimacyTarget: detail.score, lowMood, close };
  }

  return emotionProactiveFactorV2;
}
