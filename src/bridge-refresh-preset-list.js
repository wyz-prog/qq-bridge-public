// 整函数搬出：refreshPresetList（12 行，原 src/bridge.js L6618~L6629）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRefreshPresetList(deps) {
  const unwrap = deps.unwrap;
  const log = deps.log;
  const api = deps.api;
  const setDshPresetIds = deps.setDshPresetIds;
  const getDshDefaultPreset = deps.getDshDefaultPreset;
  const setDshDefaultPreset = deps.setDshDefaultPreset;

  async function refreshPresetList() {
    try {
      const { presets: list } = unwrap(await api.agentPresets.list({}), 'agentPresets.list');
      setDshPresetIds(list.map((p) => String(p.id)));
      if (!getDshDefaultPreset()) {
        const marked = list.find((p) => p.isDefault === true);
        if (marked) setDshDefaultPreset(String(marked.id));
      }
    } catch (error) {
      log(`获取 DSH preset 列表失败：${error?.message ?? error}（会话将按配置的 preset 尝试创建）`);
    }
  }

  return refreshPresetList;
}
