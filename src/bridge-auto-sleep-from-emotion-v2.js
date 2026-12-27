// 整函数搬出：autoSleepFromEmotionV2（33 行，原 src/bridge.js L14910~L14942）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createAutoSleepFromEmotionV2(deps) {
  const log = deps.log;
  const saveSocialV2State = deps.saveSocialV2State;
  const setupSleepTimerV2 = deps.setupSleepTimerV2;
  const cfg = deps.cfg;

  function autoSleepFromEmotionV2(key, st) {
    if (!st || !venueOf(key).isGroup) return false;
    const wCfg = cfg.socialV2?.wake ?? {};
    const fromH = Number(wCfg.autoSleepHourFrom ?? 23);
    const toH = Number(wCfg.autoSleepHourTo ?? 7);
    const hour = new Date().getHours();
    const night = fromH > toH ? (hour >= fromH || hour < toH) : (hour >= fromH && hour < toH);
    if (!night) return false;
    // 已在真睡中不重复设置，避免每条群消息都刷一次日志/重排定时器。
    if (!st.wakeConfig.infinite && st.wakeConfig.sleepUntil && Date.parse(st.wakeConfig.sleepUntil) > Date.now()) return false;
    const fatigue = Number(st.emotionFatigue) || 0;
    const load = Number(st.emotionLoad) || 0;
    const threshold = Number(wCfg.autoSleepFatigue ?? 78);
    if (fatigue < threshold) return false;
    const until = new Date();
    until.setHours(toH, 0, 0, 0);
    if (until.getTime() <= Date.now()) until.setDate(until.getDate() + 1);
    st.wakeConfig = {
      ...st.wakeConfig,
      mode: 'diving',
      infinite: false,
      sleepUntil: until.toISOString(),
      triggers: {
        anyMessage: false, atMention: false, nameMention: false, poke: false,
        question: false, voice: false, keywords: [], speakerIds: [], probability: 0
      }
    };
    if (st.sleepTimer) { clearTimeout(st.sleepTimer); st.sleepTimer = null; }
    saveSocialV2State();
    setupSleepTimerV2(key);
    log(`[reserved2] 情绪联动真睡 ${key}（真疲惫 ${Math.round(fatigue)}/100 ≥ ${threshold}｜客观负荷 ${load}｜夜间 ${hour} 点）→ ${until.toLocaleString('zh-CN')}`);
    return true;
  }

  return autoSleepFromEmotionV2;
}
