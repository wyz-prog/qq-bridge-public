// 整函数搬出：describeImageViaAgnes（29 行，原 src/bridge.js L5609~L5637）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDescribeImageViaAgnes(deps) {
  const loadAgnesAccounts = deps.loadAgnesAccounts;
  const log = deps.log;
  const IMAGE_DESCRIBE = deps.IMAGE_DESCRIBE;
  const DESCRIBE_PROMPT = deps.DESCRIBE_PROMPT;

  async function describeImageViaAgnes({ dataBase64, mimeType, label }) {
    const accounts = loadAgnesAccounts();
    const account = accounts[Math.floor(Math.random() * accounts.length)];
    const t0 = Date.now();
    const resp = await fetch(account.endpoint.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${account.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: IMAGE_DESCRIBE.agnesModel,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: DESCRIBE_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mimeType || 'image/png'};base64,${dataBase64}` } }
          ]
        }],
        max_tokens: 700
      }),
      signal: AbortSignal.timeout(90000)
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error(`识图 API 返回 HTTP ${resp.status}：${String(data?.error?.message ?? '').slice(0, 160) || '未知错误'}`);
    }
    const text = String(data?.choices?.[0]?.message?.content ?? '').trim();
    if (!text) throw new Error('识图 API 返回空内容');
    log(`[image] 识图 ${label} → Agnes/${IMAGE_DESCRIBE.agnesModel}，${((Date.now() - t0) / 1000).toFixed(1)}s / ${text.length} 字`);
    return text;
  }

  return describeImageViaAgnes;
}
