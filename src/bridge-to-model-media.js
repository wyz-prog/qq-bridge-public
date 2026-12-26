// 整函数搬出：toModelMedia（31 行，原 src/bridge.js L11140~L11170）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createToModelMedia(deps) {
  const sniffImage = deps.sniffImage;
  const normalizeImageForModel = deps.normalizeImageForModel;
  const log = deps.log;
  const describeAnimatedForModel = deps.describeAnimatedForModel;
  const cacheModelMedia = deps.cacheModelMedia;
  const VIDEO_DESCRIBE = deps.VIDEO_DESCRIBE;
  const modelMediaLimits = deps.modelMediaLimits;

  async function toModelMedia(buffer, mimeType, label = '图片', options = {}) {
    // 动图优先走「视频直读」：抽帧拼图给的是 N 张静止快照，帧之间怎么动永远补不回来。
    // 走通了就直接把「按时间轴的过程描述」当作这一份媒体内容（described=true），
    // 调用方据此塞文本 part、不再塞拼图；走不通（关掉了 / 转码失败 / API 挂了）
    // 就原样往下走老逻辑，退化成拼图 —— 行为只升不降。
    if (options.video !== false && VIDEO_DESCRIBE.enabled && options.enabled !== false) {
      let info = null;
      try { info = sniffImage(buffer); } catch { info = null; }
      if (info?.animated) {
        const described = await describeAnimatedForModel(buffer, info, label);
        if (described) {
          return {
            ok: true,
            described: true,
            description: described.text,
            note: `${described.note}，已按时间轴转述`,
            mimeType: 'text/plain'
          };
        }
      }
    }
    const out = await normalizeImageForModel(buffer, mimeType, { ...modelMediaLimits, label });
    if (!out.ok) {
      log(`[media] ${label} 不提供：${out.error}`);
      return out;
    }
    if (out.note) log(`[media] ${label}: ${out.note}`);
    // 落盘必须在归一化之后：动图已抽帧拼成网格、超大图已缩放，这份才是模型本该看到的像素。
    const localPath = cacheModelMedia(out.buffer, out.mimeType);
    return localPath ? { ...out, localPath } : out;
  }

  return toModelMedia;
}
