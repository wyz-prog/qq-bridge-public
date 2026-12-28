// 整函数搬出：describeVideoViaAgnes（31 行，原 src/bridge.js L5833~L5863）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDescribeVideoViaAgnes(deps) {
  const loadAgnesAccounts = deps.loadAgnesAccounts;
  const log = deps.log;
  const VIDEO_DESCRIBE = deps.VIDEO_DESCRIBE;
  const IMAGE_DESCRIBE = deps.IMAGE_DESCRIBE;
  const DESCRIBE_VIDEO_PROMPT = deps.DESCRIBE_VIDEO_PROMPT;

  async function describeVideoViaAgnes({ dataBase64, mimeType, label }) {
    const accounts = loadAgnesAccounts();
    const account = accounts[Math.floor(Math.random() * accounts.length)];
    const t0 = Date.now();
    const resp = await fetch(account.endpoint.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${account.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: VIDEO_DESCRIBE.model || IMAGE_DESCRIBE.agnesModel,
        messages: [{
          role: 'user',
          content: [
            // 顺序照实测成功的那个来（video 在前、text 在后）。
            { type: 'video_url', video_url: { url: `data:${mimeType};base64,${dataBase64}` } },
            { type: 'text', text: DESCRIBE_VIDEO_PROMPT }
          ]
        }],
        max_tokens: 700
      }),
      signal: AbortSignal.timeout(120000)
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error(`视频描述 API 返回 HTTP ${resp.status}：${String(data?.error?.message ?? data?.message ?? '').slice(0, 160) || '未知错误'}`);
    }
    const text = String(data?.choices?.[0]?.message?.content ?? '').trim();
    if (!text) throw new Error('视频描述 API 返回空内容');
    const vt = Number(data?.usage?.prompt_tokens_details?.video_tokens) || 0;
    log(`[video] ${label} 动图直读 → ${VIDEO_DESCRIBE.model || 'Agnes/' + IMAGE_DESCRIBE.agnesModel}，${((Date.now() - t0) / 1000).toFixed(1)}s / ${text.length} 字${vt ? ` / video_tokens ${vt}` : ''}`);
    return text;
  }

  return describeVideoViaAgnes;
}
