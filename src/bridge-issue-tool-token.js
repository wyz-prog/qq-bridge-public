// 整函数搬出：issueToolToken（12 行，原 src/bridge.js L14864~L14875）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIssueToolToken(deps) {
  const fs = deps.fs;
  const TOOL_TOKEN_PATH = deps.TOOL_TOKEN_PATH;
  const STATE_DIR = deps.STATE_DIR;

  function issueToolToken(tool, ttl, by) {
    let rows = [];
    try { rows = JSON.parse(fs.readFileSync(TOOL_TOKEN_PATH, 'utf8')); } catch { rows = []; }
    if (!Array.isArray(rows)) rows = [];
    const now = Date.now();
    rows = rows.filter((r) => r && Number(r.expiresAt || 0) > now);
    rows.push({ tool, remaining: 1, expiresAt: now + ttl, by, at: new Date(now).toISOString() });
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = `${TOOL_TOKEN_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, TOOL_TOKEN_PATH);
  }

  return issueToolToken;
}
