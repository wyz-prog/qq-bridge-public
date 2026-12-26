// 整函数搬出：describeAnimatedForModel（26 行，原 src/bridge.js L5662~L5687）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDescribeAnimatedForModel(deps) {
  const toModelVideo = deps.toModelVideo;
  const log = deps.log;
  const describeVideoViaAgnes = deps.describeVideoViaAgnes;
  const VIDEO_DESCRIBE = deps.VIDEO_DESCRIBE;
  const modelMediaLimits = deps.modelMediaLimits;

  async function describeAnimatedForModel(buffer, info, label) {
    if (!VIDEO_DESCRIBE.enabled) return null;
    let video;
    try {
      video = await toModelVideo(buffer, info, modelMediaLimits);
    } catch (error) {
      log(`[video] ${label} 转视频失败：${error?.message ?? error}`);
      return null;
    }
    if (!video?.ok) {
      log(`[video] ${label} 走不了视频通道（${video?.error}），回落抽帧拼图`);
      return null;
    }
    try {
      const text = await describeVideoViaAgnes({
        dataBase64: video.buffer.toString('base64'),
        mimeType: video.mimeType,
        label
      });
      return { text, note: video.note };
    } catch (error) {
      // 视频通道失败不是错误，是「这条路暂时不通」——拼图还在下面接着。
      log(`[video] ${label} 视频描述失败，回落抽帧拼图：${error?.message ?? error}`);
      return null;
    }
  }

  return describeAnimatedForModel;
}
