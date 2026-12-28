// 整函数搬出：assertGroupSpeakable（9 行，原 src/bridge.js L9878~L9886）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAssertGroupSpeakable(deps) {
  const muteStatusText = deps.muteStatusText;
  const refreshGroupMuteV2 = deps.refreshGroupMuteV2;

  async function assertGroupSpeakable(kind, id) {
    if (kind !== 'group') return;
    const mute = await refreshGroupMuteV2(`group:${id}`).catch(() => null);
    const text = muteStatusText(mute);
    if (!text) return;
    const error = new Error(`消息没发出去：本群${text}。这不是工具坏了，是被群管理禁言了；禁言期间不用重试、也别换别的工具硬发，等解禁后自然能说。`);
    error.muted = true;
    throw error;
  }

  return assertGroupSpeakable;
}
