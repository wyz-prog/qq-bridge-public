// 整函数搬出：saveAgentTokenGrace（13 行，原 src/bridge.js L7001~L7013）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveAgentTokenGrace(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const retiredAgentTokens = deps.retiredAgentTokens;
  const AGENT_TOKEN_GRACE_PATH = deps.AGENT_TOKEN_GRACE_PATH;

  function saveAgentTokenGrace() {
    try {
      const now = Date.now();
      const out = {};
      for (const [t, g] of retiredAgentTokens) {
        if (Number(g?.exp) > now) out[t] = { key: g.key ?? null, exp: Number(g.exp) };
      }
      fs.writeFileSync(`${AGENT_TOKEN_GRACE_PATH}.${process.pid}.tmp`, JSON.stringify(out, null, 2), 'utf8');
      fs.renameSync(`${AGENT_TOKEN_GRACE_PATH}.${process.pid}.tmp`, AGENT_TOKEN_GRACE_PATH);
    } catch (error) {
      log(`[agentToken] 宽限记录落盘失败（不影响运行）：${error?.message ?? error}`);
    }
  }

  return saveAgentTokenGrace;
}
