// 网关失败分类：从 bridge-stage-06c.js 的 startConsoleServer 外壳里搬出来的纯判定。
//
// 为什么搬（2026-12-22）：这两个函数原来写在外壳内部，外壳要跑起来得装配 800+ 依赖，
// 测试只能 readBridgeSource + cutFunction 抽源码文本喂 new Function 执行——函数确实跑了，
// 但 V8 把那些行记在匿名脚本上，**src/bridge-stage-06c.js 的行覆盖一分不涨**。
// 于是外壳每加一段纯判定，覆盖率分母涨、分子不动，门禁必红（66.48%→64.43% 就是这么来的）。
// 搬到独立模块后测试直接 import，覆盖记在真文件上，判定也只有这一份真源。

// 账号级封禁/风控预警（teleagent 私有码段）：40109 确认封禁、40105 疑似攻击。
// 40108 含义未在官方码表/社区文档核实，不纳入，避免把未核实的失败误判成封禁。
export function isTeleagentBanned(s) {
  // 分隔符兼容两种形态：上游原始 JSON 是 `"code":"40109"`（冒号），
  // openai-compat 归一化后的错误文案是 `code=40109`（等号）。只认冒号会
  // 把等号形态漏给 auth 兜底，封禁被当成密钥失效。
  return /"?code"?\s*[:=]\s*"?40109"?/.test(s)
    || /current user is banned/i.test(s)
    || /"?code"?\s*[:=]\s*"?40105"?/.test(s)
    || /疑似攻击/.test(s);
}

// 分类顺序是语义，不是风格：额度墙、封禁都必须排在 auth 兜底之前，
// 否则 401/403 会被判成「密钥失效」→ 隔离整厂/换号重登，封禁期再探只会加重风控。
// deps 由调用方（bridge-stage-06c.js 外壳）传 scope 上的同名判定，本模块不碰 scope。
export function createGatewayFailureClassifier(deps) {
  const {
    isContentRefusal,
    isUpstreamBillingWall,
    isTierQuotaExhausted,
    isTierThrottled,
  } = deps;
  return function classify(status, txt) {
    const s = String(txt || '');
    if (isContentRefusal(s)) return 'content';
    if (isUpstreamBillingWall(s)) return 'quota';
    if (isTierQuotaExhausted(s)) return 'quota';
    if (isTierThrottled(s)) return 'throttle';
    if (isTeleagentBanned(s)) return 'banned';
    if (status === 401 || status === 403) return 'auth';
    if (status === 400 || status === 404 || status === 422) return 'client';
    if (status >= 500) return 'server';
    return 'hard';
  };
}
