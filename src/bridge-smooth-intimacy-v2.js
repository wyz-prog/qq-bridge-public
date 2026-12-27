// 整函数搬出：smoothIntimacyV2（39 行，原 src/bridge.js L18587~L18625）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSmoothIntimacyV2(deps) {
  const resolveEmotionConfig = deps.resolveEmotionConfig;
  const resolveIntimacyEmotionConfig = deps.resolveIntimacyEmotionConfig;
  const applyIntimacyMood = deps.applyIntimacyMood;
  const log = deps.log;
  const milestoneFor = deps.milestoneFor;
  const recordIntimacyChangeV2 = deps.recordIntimacyChangeV2;
  const isOwnerPrivateKey = deps.isOwnerPrivateKey; // gitleaks:allow（函数名/键名，不是密钥）
  const appendMemoryV2 = deps.appendMemoryV2;
  const cfg = deps.cfg;
  const peopleEmotion = deps.peopleEmotion;

  function smoothIntimacyV2(st, target, key) {
    const now = Date.now();
    const prev = Number(st?.intimacyState?.score);
    if (!Number.isFinite(prev)) {
      st.intimacyState = { score: Math.round(target * 10) / 10, target, at: now };
      return st.intimacyState.score;
    }
    const hours = Math.max(0, (now - Number(st.intimacyState.at || now)) / 3600_000);
    const step = Math.min(1, 0.2 + hours * 0.08);
    let next = prev + (target - prev) * step;
    const capUp = Math.max(0.3, 1.5 * hours);
    const capDown = Math.max(0.2, 0.8 * hours);
    next = Math.min(prev + capUp, Math.max(prev - capDown, next));
    st.intimacyState = { score: Math.round(next * 10) / 10, target, at: now };
    recordIntimacyChangeV2(st, key, prev, st.intimacyState.score, target);
    // 补点②④（2026-11-17）：跨档情绪 + 里程碑心念，唯一出口就在这里。
    // 用平滑后的当前分，跨档才触发、seen 防重复（纯函数内部维护）。
    try {
      const smoothScore = st.intimacyState.score;
      const owner = isOwnerPrivateKey(key);
      const emoCfg = resolveEmotionConfig(cfg);
      const imCfg = resolveIntimacyEmotionConfig(cfg);
      if (emoCfg.enabled) {
        const mood = applyIntimacyMood(smoothScore, st, { owner, enabled: emoCfg.enabled && imCfg.enabled }, imCfg);
        if (mood && peopleEmotion && typeof peopleEmotion.applyMoodDeltas === 'function') {
          peopleEmotion.applyMoodDeltas(mood.deltas, { cap: Number(emoCfg.outreach?.tickCap) || 80, at: now });
          log(`[情绪] 亲密度跨档 ${mood.from}→${mood.to}（${key}），心情增量 ${JSON.stringify(mood.deltas)}`);
        }
      }
      const milestone = milestoneFor(smoothScore, st, { owner, enabled: imCfg.enabled }, imCfg);
      if (milestone && typeof appendMemoryV2 === 'function') {
        appendMemoryV2(st, 'pendingThought', milestone.text, { motivation: milestone.motivation, expiresAtMs: 6 * 60 * 60 * 1000 });
        log(`[情绪] 亲密度里程碑（${key}）：${milestone.text}`);
      }
    } catch (err) {
      log("[情绪] 亲密度联动异常，忽略：" + String(err && err.message ? err.message : err));
    }
    return st.intimacyState.score;
  }

  return smoothIntimacyV2;
}
