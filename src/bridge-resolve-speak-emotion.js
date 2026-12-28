// 整函数搬出：resolveSpeakEmotion（27 行，原 src/bridge.js L3555~L3581）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createResolveSpeakEmotion(deps) {
  const ttsConfig = deps.ttsConfig;
  const resolveEmotionPreset = deps.resolveEmotionPreset;
  const cfg = deps.cfg;
  const peopleEmotion = deps.peopleEmotion;

  function resolveSpeakEmotion(key, explicit) {
    const want = String(explicit || '').trim();
    const tcfg = ttsConfig(cfg.socialV2?.voice?.tts);
    if (want) {
      const preset = resolveEmotionPreset(tcfg, want);
      // 认不出也照传：synthesize 会退回基础参考，一条语音不该因为一个形容词就发不出去
      return preset ? preset.key : want.toLowerCase();
    }
    if (!Object.keys(tcfg.emotionRefs || {}).length) return '';
    const qq = (() => {
      const m = /^(?:private|group):(\d+)$/.exec(String(key || ''));
      return m && venueOf(key).isPrivate ? m[1] : '';
    })();
    let eff = null;
    try { eff = peopleEmotion.snapshot({ qq: qq || undefined })?.effective || null; } catch {}
    if (!eff) return '';
    const v = (k) => Number(eff[k]) || 0;
    // 顺序即优先级：火气/疲惫/失落最先压过其他，其次才是雀跃、撒娇、亲近。
    // 2026-11-25：anger 单独走 annoyed（嗔怪）。以前火气被并进 low，生起气来像在自责，
    // 情绪维度没错、语气全错——嗔怪要顶起来，低落是往下掉的，两者不能共用一个参考。
    if (v('anger') >= 45) return 'annoyed';
    if (v('fatigue') >= 70 || v('sadness') >= 45 || v('anxiety') >= 55) return 'low';
    if (v('joy') >= 65) return 'happy';
    if (v('playfulness') >= 60 || v('shyness') >= 55) return 'pout';
    if (v('affection') >= 70) return 'tender';
    return '';
  }

  return resolveSpeakEmotion;
}
