// src/image-describe-config.js —— 识图配置解析（2026-12-11 从 bridge.js 外移）
// 行为与原 bridge.js 里的 IIFE 逐字一致，只是搬出来不占 bridge 行数配额。
//
// 背景（原注释）：图片先交给 Agnes 转成文字，再进对话。为什么不再靠「切视觉模型」：
// 桥接原本是发现有图就临时把会话切到能看图的模型，但那样用的是 DSH 侧的 provider，
// 不是老大自己装的 Agnes。改成「先识图、转文字」后：任何对话模型都能读到图片内容，
// 也不用为了看图切来切去。描述失败时保留原 image part，退回老路让视觉模型直接看。
//
// 【2026-11-05 自动开关】切到没有视觉的模型才打开识图插件：实测能直读图的档直接把原图给它
// （原图保真、省一次 Agnes 调用和 2~5 秒），只有看不见图的档才走识图转述。判定只认
// `visionCapable` 白名单——模型目录里的 inputModalities 是**声明**，实测经常说谎。
// strategy：auto = 按白名单自动开/关；always = 老行为，任何档都先转述。
// **默认取 always**：配置里没写这个字段就保持旧行为，回退只需把 strategy 改回 always + 重启桥。
export function resolveImageDescribeConfig(cfg) {
  const m = cfg?.socialV2?.media?.imageDescribe;
  if (!m || typeof m !== 'object') {
    return { enabled: false, model: 'agnes-2.5-flash', agnesModel: 'agnes-2.5-flash', strategy: 'always', visionCapable: [] };
  }
  return {
    enabled: m.enabled !== false,
    model: (typeof m.model === 'string' && m.model.trim()) ? m.model.trim() : 'agnes-2.5-flash',
    // Agnes 兜底路专用端点模型名（2026-12-11 修复）：跟 IMAGE_DESCRIBE.model 解耦。
    // model 字段是 DSH 内部档名（当前=our-free-model-vision/kilo-auto/free 色块档），
    // 直接发给 Agnes 的 /chat/completions 会 404「当前分组不支持模型」——这条兜底从来没成功过。
    // Agnes 端点真实支持的是 agnes-2.5-flash（实测 /v1/models + Lena 真图精读通过）。
    agnesModel: (typeof m.agnesModel === 'string' && m.agnesModel.trim()) ? m.agnesModel.trim() : 'agnes-2.5-flash',
    strategy: m.strategy === 'auto' ? 'auto' : 'always',
    // 2026-12-05：目录声明档是否放行原图。默认 false 保持旧行为（只看实测白名单），
    // 要让「目录声明 image」的档真的看到图（而不是拿像素网格糊弄），显式开 true。
    // 盲名单/排除/付费闸门照旧——开关只放宽「声明层」，不放宽「实测拒收层」。
    trustCatalogImages: m.trustCatalogImages === true,
    // 2026-12-05 老大定调：转述 > 像素网格。看不见图的档先让专职视觉档把画面说成文字，
    // 像素网格降为转述失败后的兜底（小吉反馈色块「看了跟没看一样」）。改 false 可回退 11-17 的旧顺序。
    preferDescribeOverGrid: m.preferDescribeOverGrid !== false,
    // 2026-12-05 23:4x 颜色读错根修：直读档（kilo-vision 等）实测只到色块级，
    // 内联看图会把红蓝读成黄绿橙红。开启后直读档也过一次专职视觉档写描述，
    // 描述+原图并存（转述失败退回仅原图，行为不退化）。默认开；显式 false 回退旧裸直读。
    describeEvenWhenDirect: m.describeEvenWhenDirect !== false,
    visionCapable: (Array.isArray(m.visionCapable) ? m.visionCapable : [])
      .map((s) => String(s).trim()).filter(Boolean)
  };
}
