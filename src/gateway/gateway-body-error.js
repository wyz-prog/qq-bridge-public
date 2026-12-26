// src/gateway-body-error.js —— 网关「假成功」识别（2026-12-11，从 bridge.js 外移）
//
// 现场（19:09:21/23/24 连续三轮）：our-free-model 对 particle-ai/particle-1:free 返回
// `{"error":"our free model does not serve ... on this egress"}`，状态码仍是 200 →
// 网关按成功记账（attempts kind=ok、pin 钉住它、不降档）→ DSH 拿到错误 →
// 纠偏重投又撞同一档 → 用户看到「库库报错」。同理 SSE 里的 `data: {"error":...}`。
// 这里只做「认得出」：真失败交给上层按现有降级路径处理（换档 / 冷却 / 不钉钉子）。
// 外移原因：bridge.js 行数硬上限，且这两个函数是纯字符串解析，无闭包依赖，直接可测。

/** 从 200 响应体（JSON 或 SSE）里认出错误包体，返回错误文案；认不出返回 ''。 */
export function gatewayBodyError(raw) {
  const t = String(raw || '').trim();
  if (!t) return '';
  const chunks = [];
  if (t.startsWith('{')) chunks.push(t);
  else {
    for (const line of t.split(/\r?\n/)) {
      const m = line.match(/^data:\s*(\{[\s\S]*\})\s*$/);
      if (m) chunks.push(m[1]);
    }
  }
  for (const c of chunks) {
    let j = null;
    try { j = JSON.parse(c); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    const err = j.error || (j.type === 'error' ? j : null);
    if (!err) continue;
    const msg = typeof err === 'string' ? err : (err.message || err.msg || err.detail || JSON.stringify(err));
    if (String(msg || '').trim()) return String(msg).slice(0, 300);
  }
  return '';
}

/** 「这一档在这条出口上根本不服务」= 永久性，别按限流 30s/5min 反复重撞。 */
export function gatewayPermanentError(msg) {
  return /does not serve|not serve|当前分组不支持|不支持模型|model not found|no such model|model_not_found/i.test(String(msg || ''));
}

/**
 * 200 + 错误包体的统一处置：记台账 → 罚档（永久错误罚 6h）→ 打一条节流日志。
 * 两处调用点（流式 / 非流式）共用，避免 bridge 里重复 14 行。
 */
export function rejectGatewayBodyError({
  tier, bodyErr, tried, attempts, recordTierOutcome, quarantineTierUntil, quarantineTier, logThrottled,
  sig = 'hk-bodyerr', tag = 'housekeeping'
}) {
  const brief = `200/body-error ${String(bodyErr || '').slice(0, 160)}`;
  tried.push(`${tier}:200:body-error`);
  attempts.push({ tier, status: 200, kind: 'hard', err: brief.slice(0, 240) });
  recordTierOutcome(tier, 'hard');
  if (gatewayPermanentError(bodyErr)) quarantineTierUntil(tier, Date.now() + 6 * 3600_000, bodyErr);
  else quarantineTier(tier, bodyErr);
  logThrottled(`${sig}:${tier}`, 60_000,
    `[${tag}] ${tier} 返回 200 但包体是错误（${brief.slice(0, 120)}）→ 降档继续`);
}
