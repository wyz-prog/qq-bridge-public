// 整函数搬出：probeUsageOnce（38 行，原 src/bridge.js L13510~L13547）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createProbeUsageOnce(deps) {
  const readCredential = deps.readCredential;
  const isTierQuotaExhausted = deps.isTierQuotaExhausted;

  async function probeUsageOnce(p) {
    const key = readCredential(p.keyEnv);
    if (!key) return { kind: 'skip', detail: `${p.keyEnv} 未配置` };
    try {
      const r = await fetch(p.url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
      const txt = await r.text();
      if (!r.ok) {
        if (isTierQuotaExhausted(txt)) return { kind: 'quota', detail: txt.slice(0, 120) };
        return { kind: 'fail', detail: `usage http=${r.status}` };
      }
      let j = null;
      try {
        j = JSON.parse(txt);
      } catch {
        return { kind: 'fail', detail: 'usage 返回非 JSON' };
      }
      const limit = Number(j?.limits?.daily_tokens_limit) || 0;
      const used = Number(j?.today?.tokens) || 0;
      // 2026-11-04 追加：hfapi 这类公益站真正的硬墙是**请求次数**（daily_requests_limit 700/天），
      // 不是 token。token 超了能走累计池，请求数超了当天直接 429，没有兜底。
      // 旧版只看 tokens，于是「token 用到 306% 还判 pool 可用、请求数已经 640/700」完全看不见，
      // 等真实对话撞 429 才发现——白白把额度烧在降级重试上。
      const reqLimit = Number(j?.limits?.daily_requests_limit) || 0;
      const reqUsed = Number(j?.today?.requests) || 0;
      if (!limit && !reqLimit) return { kind: 'ok', detail: '无日额度上限' };
      return {
        kind: 'usage',
        ratio: limit ? used / limit : 0,
        limit,
        used,
        reqRatio: reqLimit ? reqUsed / reqLimit : 0,
        reqLimit,
        reqUsed,
      };
    } catch (error) {
      return { kind: 'fail', detail: String(error?.message ?? error).slice(0, 100) };
    }
  }

  return probeUsageOnce;
}
