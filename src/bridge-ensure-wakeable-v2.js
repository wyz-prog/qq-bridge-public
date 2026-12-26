// 整函数搬出：ensureWakeableV2（22 行，原 src/bridge.js L13636~L13657）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEnsureWakeableV2(deps) {
  const normalizeSpeakerIdsV2 = deps.normalizeSpeakerIdsV2;
  const _isWakeableV2 = deps._isWakeableV2;
  const log = deps.log;
  const defaultWakeConfigV2 = deps.defaultWakeConfigV2;
  const saveSocialV2State = deps.saveSocialV2State;
  const setupSleepTimerV2 = deps.setupSleepTimerV2;

  function ensureWakeableV2(st, opts = {}) {
    if (!st || !st.wakeConfig) return;
    const key = opts.key || st.key;
    const wc = st.wakeConfig;
    if (!wc.triggers || typeof wc.triggers !== 'object') wc.triggers = {};
    const tr = wc.triggers;
    // 掉垃圾数据只留有效 QQ 号，避免“null”/对象等脏值被当成可唤醒条件绕过防永眠。
    tr.speakerIds = normalizeSpeakerIdsV2(tr.speakerIds);
    // 真睡（有限睡眠）只作群聊的合法唤醒途径；私聊若被误设 finite+sleepUntil，
    // 不能让 timed 把它保下来，否则私聊会静默到睡醒。
    const wakeable = _isWakeableV2(key, wc, Date.now());
    if (!wakeable) {
      if (st.sleepTimer) {
        clearTimeout(st.sleepTimer);
        st.sleepTimer = null;
      }
      st.wakeConfig = defaultWakeConfigV2();
      if (!opts.skipSave) saveSocialV2State();
      if (key) setupSleepTimerV2(key);
      log(`[reserved2] 唤醒配置无任何触发条件，已重置为默认配置，避免永眠`);
    }
  }

  return ensureWakeableV2;
}
