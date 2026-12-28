// 整函数搬出：buildSoftForOwnerLine（12 行，原 src/bridge.js L3977~L3988）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildSoftForOwnerLine(deps) {
  const log = deps.log;
  const cfg = deps.cfg;

  function buildSoftForOwnerLine(key, st) {
    if (!cfg.ownerQQ) return '';
    const isOwnerSession = String(key).startsWith(`private:${cfg.ownerQQ}`);
    if (!isOwnerSession) return '';
    // 只在最近有互动时注入，避免没说话时也提醒
    const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf);
    if (!last) return '';
    if (Date.now() - Number(last.time || 0) > 30 * 60 * 1000) return; // 30分钟内互动过
    log(`[软化] ${key} 对管理员启用冲突提示，注入提示`);
    return '【跟老大有分歧时】他凶多半是累了或着急，不是真想吵——顶一句就够了，别追打。关系比输赢重要。\n\n';
  }

  return buildSoftForOwnerLine;
}
