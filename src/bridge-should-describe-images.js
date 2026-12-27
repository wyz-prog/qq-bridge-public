// 整函数搬出：shouldDescribeImages（9 行，原 src/bridge.js L5128~L5136）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createShouldDescribeImages(deps) {
  const canReceiveImages = deps.canReceiveImages;
  const modelSeesImages = deps.modelSeesImages;
  const IMAGE_DESCRIBE = deps.IMAGE_DESCRIBE;

  function shouldDescribeImages(target) {
    if (!IMAGE_DESCRIBE.enabled) return false;
    // 2026-11-29 老大定调「不能让他真看到图嘛」：这一档真能收到原图（白名单直读，
    // 或实测 ✅ 的 <provider>-vision 孪生入口）就**不转述**，原图直接交给它看。
    // 二手文字描述会把小字、人物细节全丢掉，还要多花 20~45 秒等视觉档。
    if (canReceiveImages(target)) return false;
    if (IMAGE_DESCRIBE.strategy !== 'auto') return true;
    return !modelSeesImages(target?.provider, target?.model);
  }

  return shouldDescribeImages;
}
