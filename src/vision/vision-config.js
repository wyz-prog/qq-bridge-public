// src/vision-config.js —— 视觉链配置解析（2026-12-11 从 bridge.js 外移）
// 纯函数，只读 cfg；外移只为 bridge.js 行数门禁。

/** 视觉链：cfg.socialV2.media.visionChain 优先，缺省走智谱 + our-free-model 两档。 */
export function resolveVisionChain(cfg) {
  const arr = cfg?.socialV2?.media?.visionChain;
  const list = (Array.isArray(arr) && arr.length)
    ? arr
    : [
      { provider: 'zhipu-vision', model: 'glm-4.7-flash' },
      { provider: 'our-free-model', model: 'nvidia/nemotron-3.5-super-vl:free' }
    ];
  return list
    .map((e) => ({ provider: String(e?.provider ?? '').trim(), model: String(e?.model ?? '').trim() }))
    .filter((e) => e.provider && e.model);
}
