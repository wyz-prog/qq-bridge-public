// 整函数搬出：saveSendLedgerSoon（14 行，原 src/bridge.js L9839~L9852）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveSendLedgerSoon(deps) {
  const recentSendLedger = deps.recentSendLedger;
  const fs = deps.fs;
  const getSendLedgerTimer = deps.getSendLedgerTimer;
  const setSendLedgerTimer = deps.setSendLedgerTimer;
  const SEND_LEDGER_FILE = deps.SEND_LEDGER_FILE;

  function saveSendLedgerSoon() {
    if (getSendLedgerTimer()) return;
    setSendLedgerTimer(setTimeout(() => {
      setSendLedgerTimer(null);
      try {
        const obj = {};
        for (const [k, v] of recentSendLedger) {
          if (Array.isArray(v) && v.length) obj[k] = v.slice(-20);
        }
        fs.writeFileSync(SEND_LEDGER_FILE, JSON.stringify({ savedAt: Date.now(), ledger: obj }));
      } catch { /* 落盘失败只影响重启后的判重，不影响发送本身 */ }
    }, 1500));
    try { getSendLedgerTimer().unref?.(); } catch { /* 老 node 没有 unref 就算了 */ }
  }

  return saveSendLedgerSoon;
}
