// 整函数搬出：flushToolAuthPending（17 行，原 src/bridge.js L15386~L15402）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFlushToolAuthPending(deps) {
  const readToolPending = deps.readToolPending;
  const sendToQQ = deps.sendToQQ;
  const saveToolPending = deps.saveToolPending;
  const cfg = deps.cfg;

  async function flushToolAuthPending() {
    const ownerQQ = String(cfg.ownerQQ ?? '').trim();
    if (!ownerQQ) return;
    const rows = readToolPending();
    const now = Date.now();
    let changed = false;
    for (const p of rows) {
      if (!p || p.status !== 'pending' || p.notifiedAt || Number(p.expiresAt || 0) <= now) continue;
      const detail = p.args && p.args !== '{}' ? `（${String(p.args).slice(0, 160)}）` : '';
      try {
        await sendToQQ(`private:${ownerQQ}`, `小吉想用 ${p.tool}${detail}，同意回「同意」，不同意回「拒绝」。`);
        p.notifiedAt = now;
        changed = true;
      } catch { /* 发不出去下次再试 */ }
    }
    if (changed) saveToolPending(rows);
  }

  return flushToolAuthPending;
}
