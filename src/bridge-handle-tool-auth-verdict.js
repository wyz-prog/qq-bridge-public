// 整函数搬出：handleToolAuthVerdict（26 行，原 src/bridge.js L16406~L16431）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHandleToolAuthVerdict(deps) {
  const readToolPending = deps.readToolPending;
  const issueToolToken = deps.issueToolToken; // gitleaks:allow（键名，不是密钥）
  const sendToQQ = deps.sendToQQ;
  const saveToolPending = deps.saveToolPending;

  function handleToolAuthVerdict(text, key, isOwner) {
    if (!isOwner) return false;
    const rows = readToolPending();
    const now = Date.now();
    const pending = rows.filter((p) => p && p.status === 'pending' && Number(p.expiresAt || 0) > now);
    if (!pending.length) return false;
    const t = String(text ?? '').trim();
    const ok = /^(同意|行|可以|批准|通过|ok|yes|y)(?:\s+(.+))?$/i.exec(t);
    const no = /^(拒绝|不行|不同意|不批准|no|n)(?:\s+(.+))?$/i.exec(t);
    if (!ok && !no) return false;
    const arg = String((ok?.[2] ?? no?.[2] ?? '')).trim();
    let target = pending[pending.length - 1];
    if (arg) target = pending.find((p) => p.tool === arg || p.id === arg || p.tool.endsWith(arg)) || target;
    if (ok) {
      issueToolToken(target.tool, 10 * 60_000, key);
      target.status = 'approved';
      target.decidedAt = now;
      sendToQQ(key, `好，已授权 ${target.tool} 一次，10 分钟内有效。`).catch(() => {});
    } else {
      target.status = 'denied';
      target.decidedAt = now;
      sendToQQ(key, `好，这次不授权 ${target.tool}。`).catch(() => {});
    }
    saveToolPending(rows);
    return true;
  }

  return handleToolAuthVerdict;
}
