// createProbeDetectRoutes：由 AST 切段器从 bridge.js 搬出的端点族（/api/console/probe-detect）
// 依赖全部走 deps.*（按引用注入；let 状态请传 getter）；返回 { 'METHOD /path': handler }，命中即已处理。

export function createProbeDetectRoutes(deps) {
  return {
    'POST /api/console/probe-detect': (ctx) => H0(deps, ctx),
  };
}

const H0 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return;
  try {
    const body = await deps.readBody(32 * 1024);
    const q = String(body?.text ?? '').trim();
    if (!q) { deps.sendJson({ ok: false, error: '缺少 text' }, 400); return; }
    const ab = deps.detectAbandon(q);
    // 2026-11-28：把三级判定一起回放（kind=closing 表示"落幕，不算告别"），
    // 修完告别类问题先调它确认，再决定要不要重启。
    const fw = deps.detectFarewell(q);
    // 情绪事件也一并回放：hurt_owner 那 6 次查不出触发源，就是缺这种「同一句话喂给判定器」的口子。
    let events = [];
    try {
      events = (deps.detectEmotionEvents(q, { sender: String(body?.sender || '老大'), isOwner: body?.isOwner !== false }) || [])
        .map((e) => ({ type: e?.type ?? null, cause: e?.cause ?? null }));
    } catch (error) {
      events = [{ type: '__error', cause: String((error && error.message) || error).slice(0, 160) }];
    }
    deps.sendJson({ ok: true, text: q, abandon: ab, farewell: fw, events, pid: process.pid, uptimeSec: Math.round(process.uptime()) });
  } catch (error) {
    deps.sendJson({ ok: false, error: String((error && error.message) || error) }, 500);
  }
  return;
};

export const __deps = ["detectAbandon","detectEmotionEvents","detectFarewell","readBody","sendJson"];
