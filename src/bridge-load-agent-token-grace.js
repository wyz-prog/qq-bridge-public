// 整函数搬出：loadAgentTokenGrace（16 行，原 src/bridge.js L7076~L7091）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLoadAgentTokenGrace(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const AGENT_TOKEN_GRACE_PATH = deps.AGENT_TOKEN_GRACE_PATH;
  const retiredAgentTokens = deps.retiredAgentTokens;

  function loadAgentTokenGrace() {
    try {
      if (!fs.existsSync(AGENT_TOKEN_GRACE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(AGENT_TOKEN_GRACE_PATH, 'utf8')) || {};
      const now = Date.now();
      let n = 0;
      for (const [t, g] of Object.entries(raw)) {
        if (!t || !g || Number(g.exp) <= now) continue;
        retiredAgentTokens.set(t, { key: g.key ?? null, exp: Number(g.exp) });
        n += 1;
      }
      if (n) log(`[agentToken] 恢复了 ${n} 条旧令牌宽限（重启后仍在途的会话不会立刻 403）`);
    } catch (error) {
      log(`[agentToken] 宽限记录恢复失败（忽略）：${error?.message ?? error}`);
    }
  }

  return loadAgentTokenGrace;
}
