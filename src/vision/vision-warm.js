// src/vision-warm.js —— 魔搭视觉档冷启动预热（2026-11-29 22:54，2026-12-11 从 bridge.js 外移）
//
// Intern-S2-Preview 首次加载可到 90s+（probe 实测第一次 timeout、第二次答"绿色"）。
// 桥接启动时后台打一个 1-token 文本请求，把模型加载时间藏进启动阶段：
// 用户第一张图到达时已是热态，不占对话回合；失败不影响启动，也不动模型链。
// 只在视觉链里确实配了 modelscope 时才做，避免白耗免费额度。

/**
 * @param {{chain:Array, pickKeys:Function, report:Function, classify:Function, log:Function}} deps
 */
export async function warmModelScopeVision({ chain, pickKeys, report, classify, log = () => {} }) {
  const target = (chain || []).find((e) => e.provider === 'modelscope');
  if (!target) return;
  let cand = null;
  try {
    cand = pickKeys().find((c) => !c.cooling) || null;
  } catch { return; }
  if (!cand) return;
  const started = Date.now();
  try {
    const res = await fetch('https://api-inference.modelscope.cn/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cand.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: target.model, messages: [{ role: 'user', content: '1' }], max_tokens: 1, stream: false }),
      signal: AbortSignal.timeout(180_000)
    });
    const txt = await res.text();
    if (res.ok) {
      try { report(cand.key, 'ok'); } catch { /* 池落盘失败不影响预热 */ }
      log(`[vision-warm] ${target.provider}/${target.model} 预热完成 ${Date.now() - started}ms（${cand.key}）`);
    } else {
      const kind = classify(res.status, txt);
      try { report(cand.key, kind, txt.slice(0, 160)); } catch { /* 同上 */ }
      log(`[vision-warm] ${target.provider}/${target.model} 预热失败 ${res.status}/${kind} ${Date.now() - started}ms（${cand.key}）`);
    }
  } catch (err) {
    log(`[vision-warm] ${target.provider}/${target.model} 预热异常 ${String(err?.message ?? err).slice(0, 120)}（${cand.key}）`);
  }
}
