// 整函数搬出：gatewayLimits（36 行，原 src/bridge.js L12486~L12521）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGatewayLimits(deps) {
  const cfg = deps.cfg;
  const GW_DEFAULT_CONCURRENCY = deps.GW_DEFAULT_CONCURRENCY;
  const GW_DEFAULT_RPM = deps.GW_DEFAULT_RPM;

  function gatewayLimits() {
    const g = (cfg.dsh && cfg.dsh.gateway && typeof cfg.dsh.gateway === 'object') ? cfg.dsh.gateway : {};
    const conc = (g.providerConcurrency && typeof g.providerConcurrency === 'object')
      ? { ...GW_DEFAULT_CONCURRENCY, ...g.providerConcurrency } : GW_DEFAULT_CONCURRENCY;
    const rpm = (g.providerRpm && typeof g.providerRpm === 'object')
      ? { ...GW_DEFAULT_RPM, ...g.providerRpm } : GW_DEFAULT_RPM;
    return {
      deadlineMs: Number(g.deadlineMs) > 0 ? Number(g.deadlineMs) : 90_000,
      // 2026-12-01：普通请求仍 3 次；**大请求**（DSH 压缩摘要，needTokens ≥32k）放宽到 5 次。
      // 现场：12-01 23:02:55 / 23:04:03 / 23:26:16 三次压缩失败，attempts 全是
      // 「The operation was aborted due to timeout」——teleai / our-free-model / router 三档
      // **同时**撞上上游慢（旧版一档吃光 90s 的问题 12-01 已用时间切片修掉，现在每档只吃 20~35s），
      // 但 maxAttempts=3 用满就判「auto 链上无可用档」→ 压缩失败、上下文只涨不减。
      // 同一批 48k 请求里 officeace/glm-5.3 成功均耗时 2.8s、teleai 成功均 5.8s，
      // 说明链上确实还有能成的档，只是没轮到它。多给 2 次换档余量即可覆盖这种尾部抖动。
      // 代价：大请求最坏耗时从 3 档 ×20s=60s 涨到 5 档 ×20s=100s，仍受 deadlineMs(90s) 封顶。
      maxAttempts: Number(g.maxAttempts) > 0 ? Number(g.maxAttempts) : 3,
      defaultConcurrency: Number(g.defaultConcurrency) > 0 ? Number(g.defaultConcurrency) : 4,
      concurrency: conc,
      rpm,
      // 2026-12-01（压缩失败根因修复）：每档时间切片。旧版一档可以吃光整个 90s 预算 ——
      // officeace/openpangu-2.1-pro 在 49k tokens 摘要请求上必超时（实测 43/43 全断），
      // 90s 一过，后面的档连 1s 都拿不到 → 整条链被判「无可用档」。
      // 现在非最后一档最多 tierTimeoutMs，最后一档拿剩余时间。
      tierTimeoutMs: Number(g.tierTimeoutMs) > 0 ? Number(g.tierTimeoutMs) : 35_000,
      // 大请求（≥32k tokens，典型是 DSH 压缩摘要）专用切片：慢档在这类请求上必超时，
      // 早换档比等满预算强。20s 足够能成的档（teleai 实测 1~9s）。
      bigRequestTierTimeoutMs: Number(g.bigRequestTierTimeoutMs) > 0 ? Number(g.bigRequestTierTimeoutMs) : 20_000,
      // 给后面档位预留的兜底时间（总预算的剩余部分的一半与它的较小者）。
      reserveMs: Number(g.reserveMs) > 0 ? Number(g.reserveMs) : 35_000,
      // 2026-12-01：流式请求是否先缓冲上游再一次性下发。开启后上游中途断可以对下一档重试
      // （写头之前一个字节都没发给调用方）；代价是调用方拿不到逐字流。
      // 实测本网关的流式调用方只有 DSH 内部摘要/任务（needTokens 全部 ≥42k），缓冲不影响正确性。
      bufferStreams: g.bufferStreams === false ? false : true,
    };
  }

  return gatewayLimits;
}
