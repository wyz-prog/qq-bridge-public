// 整函数搬出：agentTokenInGrace（11 行，原 src/bridge.js L6946~L6956）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAgentTokenInGrace(deps) {
  const retiredAgentTokens = deps.retiredAgentTokens;

  function agentTokenInGrace(token, canonicalKey, nowMs = Date.now()) {
    if (typeof token !== 'string' || !token) return false;
    const grace = retiredAgentTokens.get(token);
    if (!grace) return false;
    if (!(grace.exp > nowMs)) {
      retiredAgentTokens.delete(token); // 过期顺手清掉，别让它无限长
      return false;
    }
    if (canonicalKey == null) return true;
    return grace.key === canonicalKey;
  }

  return agentTokenInGrace;
}
