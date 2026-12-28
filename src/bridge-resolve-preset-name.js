// 整函数搬出：resolvePresetName（13 行，原 src/bridge.js L6680~L6692）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolvePresetName(deps) {
  const logThrottled = deps.logThrottled;
  const log = deps.log;
  const dshDefaultPreset = deps.dshDefaultPreset;
  const getDshPresetIds = deps.dshPresetIds;

  function resolvePresetName(name, { strict = false } = {}) {
    const wanted = String(name ?? '').trim();
    if (!wanted) return strict ? '' : (dshDefaultPreset || '');
    // DSH 可能接受未知 preset 并套用默认值；清单未知时也必须 fail-closed。
    const ids = getDshPresetIds();
    if (ids.length === 0) return strict ? '' : wanted;
    if (ids.includes(wanted)) return wanted;
    logThrottled(`preset-missing-${wanted}`, 10 * 60_000, `⚠️ preset "${wanted}" 不在 DSH 可用清单（${ids.join(', ')}）中`);
    if (strict) {
      log(`⛔ 群聊/仿真会话缺少 preset "${wanted}"，拒绝回退到 DSH 默认 preset（会把本地工具暴露给 QQ 群）；请运行 node scripts/setup-dsh.mjs 并重启 DSH`);
      return '';
    }
    return dshDefaultPreset || '';
  }

  return resolvePresetName;
}
