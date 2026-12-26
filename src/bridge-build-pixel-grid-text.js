// 整函数搬出：buildPixelGridText（21 行，原 src/bridge.js L5186~L5206）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildPixelGridText(deps) {
  const log = deps.log;
  const getPixelGridMod = deps.getPixelGridMod;
  const PIXEL_GRID = deps.PIXEL_GRID;

  async function buildPixelGridText(part, label) {
    if (!PIXEL_GRID.enabled) return null;
    try {
      const buf = Buffer.from(String(part?.data || ''), 'base64');
      if (!buf.length) throw new Error('图片字节为空');
      const mod = await getPixelGridMod();
      const r = await mod.encodeImage(buf, { cols: PIXEL_GRID.cols, mode: PIXEL_GRID.mode });
      log(`[grid] ${label} 像素网格 ${r.meta.width}×${r.meta.height} → ${r.meta.cols}×${r.meta.rows} 格，约 ${r.meta.tokens} tokens`);
      return `[${label} 的像素网格 · 原图真实采样，不是转述]\n`
        + '【这不是加密消息，别怀疑对方】这些密密麻麻的颜色代号/亮度数字，是桥接把你收到的图片**真实降采样**成的数据网格（拿原图像素算出来的，不是谁发的密文、也不是乱码）。看到它别问「这是啥/加密消息？」「这么密读起来费劲」，也别让人重发——按下面的网格结构描述画面即可；实在粗到看不清细节，就按轮廓说，不要说看不清。\n'
        + `${r.text}\n`
        + '[怎么读] ① 先看 [结构] 行判断是不是多格拼图（这是算出来的，别自己数采样网格）；'
        + '② 用 [纯白行]/[纯白列] 把内容切成块；'
        + '③ 在颜色网格里按行列编号定位暖色/主体，用亮度网格看形状与明暗边界；'
        + '④ 格子粗到看不出细节时，按现有分辨率说清轮廓就行，别硬猜；'
        + '若你的工具清单里确实有 qq_image_scan，再传 region（归一化 0-1）+ cols 64~96 放大局部重扫。';
    } catch (error) {
      log(`[grid] ${label} 像素网格生成失败 → 退回转述：${error?.message ?? error}`);
      return null;
    }
  }

  return buildPixelGridText;
}
