// 整函数搬出：readPoolLedger（11 行，原 src/bridge.js L10482~L10492）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReadPoolLedger(deps) {
  const fs = deps.fs;
  const POOL_LEDGER_FILE = deps.POOL_LEDGER_FILE;
  const getPoolLedgerCache = deps.getPoolLedgerCache;
  const setPoolLedgerCache = deps.setPoolLedgerCache;

  function readPoolLedger() {
    try {
      const mtime = fs.statSync(POOL_LEDGER_FILE).mtimeMs;
      if (getPoolLedgerCache().data && getPoolLedgerCache().mtime === mtime) return getPoolLedgerCache().data;
      const data = JSON.parse(fs.readFileSync(POOL_LEDGER_FILE, 'utf8'));
      setPoolLedgerCache({ mtime, data });
      return data;
    } catch {
      return getPoolLedgerCache().data || null; // 台账缺失/半截写入：沿用上一份，绝不因此动链
    }
  }

  return readPoolLedger;
}
