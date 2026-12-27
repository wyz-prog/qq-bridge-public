// 整函数搬出：saveQuotaMonitorState（26 行，原 src/bridge.js L12054~L12079）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveQuotaMonitorState(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const QUOTA_MONITOR_PATH = deps.QUOTA_MONITOR_PATH;
  const quotaMonitorState = deps.quotaMonitorState;
  const STATE_DIR = deps.STATE_DIR;

  function saveQuotaMonitorState() {
    try {
      const tmp = `${QUOTA_MONITOR_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(quotaMonitorState, null, 2), 'utf8');
      fs.renameSync(tmp, QUOTA_MONITOR_PATH);
    } catch {
      /* 落盘失败不影响主流程 */
    }
    // 11-26 补数据缺口：逐次落盘档位快照，让「连续 N 天 X 点前 quota」这类判据可取证。
    // 只存 kind/at/detail/ratio，不复制整份 state；失败一律不影响探针主流程。
    try {
      const historyPath = path.join(STATE_DIR, 'quota-monitor.history.jsonl');
      const at = Date.now();
      const tiers = {};
      for (const [name, v] of Object.entries(quotaMonitorState.tiers || {})) {
        tiers[name] = { kind: v.kind, at: v.at || at, detail: v.detail, ratio: v.ratio };
      }
      fs.appendFileSync(historyPath, JSON.stringify({ at, tiers }) + '\n', 'utf8');
      try {
        if (fs.statSync(historyPath).size > 2 * 1024 * 1024) {
          const lines = fs.readFileSync(historyPath, 'utf8').split('\n').filter(Boolean);
          fs.writeFileSync(historyPath, lines.slice(-5000).join('\n') + '\n', 'utf8');
        }
      } catch { /* 裁剪失败无妨，下次再裁 */ }
    } catch { /* 历史落盘失败不影响主流程 */ }
  }

  return saveQuotaMonitorState;
}
