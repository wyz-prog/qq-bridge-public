// 整函数搬出：raccoonOfficialModels（33 行，原 src/bridge.js L14325~L14357）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRaccoonOfficialModels(deps) {
  const readRaccoonCredential = deps.readRaccoonCredential;
  const raccoonOfficialCache = deps.raccoonOfficialCache;

  async function raccoonOfficialModels() {
    if (raccoonOfficialCache.models && Date.now() - raccoonOfficialCache.at < 300_000) return raccoonOfficialCache.models;
    const cred = readRaccoonCredential();
    if (!cred) return null;
    const res = await fetch('https://xiaohuanxiong.com/api/web/llm/v2/model_catalog', {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${cred.access_token}`,
        'X-Raccoon-Language': 'zh',
        'X-Client-Platform': 'desktop-windows',
        'X-Client-Channel': 'official',
        'X-Client-Name': '@raccoon/office-desktop',
        'User-Agent': 'Raccoon Work/1.1.5 (Windows)',
        'X-Client-Version': 'v1.1.5',
        ...(cred.office_identity ? { 'X-Org-Code': String(cred.office_identity) } : {}),
        ...(cred.device_id ? { 'X-Client-Device-ID': String(cred.device_id) } : {}),
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const doc = await res.json();
    const cats = doc?.data?.categories || [];
    const models = [];
    for (const c of cats) {
      for (const m of c?.models || []) {
        const name = String(m?.model_name || m?.name || '');
        if (!name || m?.visible === false) continue;
        models.push({ name, tags: Array.isArray(m?.tags) ? m.tags.map(String) : [] });
      }
    }
    if (!models.length) return null;
    raccoonOfficialCache.at = Date.now();
    raccoonOfficialCache.models = models;
    return models;
  }

  return raccoonOfficialModels;
}


