// bridge-image-text.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（convertImagesToText）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { recordViewedImage } from './viewed-image-memory-lib.js';
import { log, logThrottled } from './bridge-log.js';
import { directDescribePair } from './bridge-text-utils.js';
import { imageChannelOrder } from './bridge-pure-utils-misc.js';

const REQUIRED_DEPS = ["modelSeesImages","shouldDescribeImages","canReceiveImages","describeImageViaWorker","describeImageViaAgnes","buildPixelGridText","cfg","PIXEL_GRID","IMAGE_DESCRIBE"];

export function createImageText(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const modelSeesImages = deps.modelSeesImages;
  const shouldDescribeImages = deps.shouldDescribeImages;
  const canReceiveImages = deps.canReceiveImages;
  const describeImageViaWorker = deps.describeImageViaWorker;
  const describeImageViaAgnes = deps.describeImageViaAgnes;
  const buildPixelGridText = deps.buildPixelGridText;
  const cfg = deps.cfg;
  const PIXEL_GRID = deps.PIXEL_GRID;
  const IMAGE_DESCRIBE = deps.IMAGE_DESCRIBE;

async function convertImagesToText(parts, target = null, opts = {}) {
    // 2026-12-11 看图记忆：识图成功后记一条画面描述。开关默认开，落盘失败由 lib 吞掉、绝不影响看图。
    const rememberViewed = (desc, via) => {
      try {
        if (cfg.socialV2?.media?.rememberViewedImages === false) return;
        recordViewedImage({
          text: desc, key: String(opts.viewKey || ''), via,
          label: String(opts.viewKey || 'home'), at: Date.now(),
        });
      } catch { /* 看图主流程绝不因记忆落盘失败而中断 */ }
    };
    // 网格开关**独立**于 imageDescribe：后者管「要不要调 Agnes 转述」，
    // 前者管「看不见图的档要不要给它原图的真实采样」。关掉转述不该把「看到」一起关掉。
    const seesImages = modelSeesImages(target?.provider, target?.model);
    const wantGrid = PIXEL_GRID.enabled && !seesImages;
    const wantDescribe = shouldDescribeImages(target);
    if (!wantGrid && !wantDescribe) {
      // 2026-12-05 23:4x 颜色读错根修：直读档不再裸退原图。
      // kilo-vision 这类档实测只到色块级（红蓝花读成黄绿橙红），
      // 先过专职视觉档（VISION_CHAIN，实测逐字读准）写一份描述，
      // 描述 + 原图并存——描述对齐颜色，原图保留细节。转述失败退回仅原图，行为不退化。
      if (IMAGE_DESCRIBE.enabled && IMAGE_DESCRIBE.describeEvenWhenDirect
          && canReceiveImages(target) && Array.isArray(parts)) {
        const out = [];
        let described = 0;
        for (const part of parts) {
          if (part?.type !== 'image' || String(part.name || '').startsWith('face-')) { out.push(part); continue; }
          let text = '';
          try {
            text = await describeImageViaWorker({
              dataBase64: String(part.data || ''), mimeType: part.mediaType,
              label: String(part.name || 'image')
            });
            described += 1;
            if (text) rememberViewed(text, '专职视觉档·直读预描述');
          } catch (e) {
            log(`[vision] 直读档预描述失败（${String(part.name || 'image')}），退回仅原图：${e?.message ?? e}`);
          }
          out.push(...directDescribePair(part, text));
        }
        logThrottled(`vision-direct-describe:${target?.provider}/${target?.model}`, 600_000,
          `[vision] 直读档 ${target?.provider}/${target?.model} 描述+原图并存：${described} 张预描述（失败仅原图，不退化）`);
        return out;
      }
      // 开关关闭 / 收不下原图 → 旧行为：原图直给、不转述。
      if (IMAGE_DESCRIBE.enabled && IMAGE_DESCRIBE.strategy === 'auto' && Array.isArray(parts) && parts.some((p) => p?.type === 'image')) {
        logThrottled(`vision-direct:${target?.provider}/${target?.model}`, 600_000,
          `[image] ${target?.provider}/${target?.model} 有可用识图入口 → 原图直给模型，不做文字转述`);
      }
      return parts;
    }
    // 直接读 cfg 而不是复用 SEND_IMAGES：那个 const 在本文件更靠后的位置声明，
    // 这里读 live 配置既避开声明顺序依赖，也让热改 sendImages 立刻生效。
    const sendImages = cfg.socialV2?.media?.sendImages !== false;
    // 2026-11-29：原图给不给只按「这一档收不收得下」判断，不再按群聊/私聊一刀切。
    // 旧规则让群聊只收文字（怕 zhipu 的孪生看不见像素），但群聊链首已是 kilo，
    // 实测 ✅ 的识图入口能把原图看清楚；继续一刀切只会让群聊永远看图靠猜。
    const keepImage = sendImages && canReceiveImages(target);
    // 2026-12-05 老大定调「转述 > 像素网格」：小吉反馈色块网格「看了跟没看一样」。
    // 顺序交给 imageChannelOrder 决定，默认 describe → grid；改配置 false 即回退 11-17 旧顺序。
    const channels = imageChannelOrder(IMAGE_DESCRIBE.preferDescribeOverGrid);
    logThrottled('vision-channel-order', 600_000,
      `[vision] 图片文字化优先级：${channels.join(' → ')}（转述>网格=${IMAGE_DESCRIBE.preferDescribeOverGrid}）`);
    let lastError = null;
    const out = [];
    for (const part of parts) {
      if (part?.type !== 'image') { out.push(part); continue; }
      const name = String(part.name || 'image');
      if (name.startsWith('face-')) { out.push(part); continue; }
      let done = false;
      for (const channel of channels) {
        if (channel === 'describe') {
          if (!wantDescribe) continue; // 这一档转述关闭 → 试下一通道（网格）
          // 只有「这一档收不下原图」（盲档/未验证孪生）才该转述；收得下就走原图直给。
          try {
            // 专职视觉档转述（独立后台会话，不换主会话模型），失败回落 Agnes。
            let text = '';
            let via = '识图模型';
            try {
              text = await describeImageViaWorker({ dataBase64: String(part.data || ''), mimeType: part.mediaType, label: name });
              via = '专职视觉档';
            } catch (workerError) {
              log(`[vision] 专职转述不可用（${name}），回落 Agnes：${workerError?.message ?? workerError}`);
              text = await describeImageViaAgnes({ dataBase64: String(part.data || ''), mimeType: part.mediaType, label: name });
            }
            out.push({ type: 'text', text: `[${name} 的画面内容，由${via}转述]\n${text}` });
            if (text) rememberViewed(text, `${via}·转述`);
            if (keepImage) out.push(part); // 并存：收得下原图的档自己再看细节
            done = true;
            break;
          } catch (error) {
            lastError = error;
            log(`[image] 转述失败（${name}），退下一通道：${error?.message ?? error}`);
            // 转述失败 → 继续试网格（若开着）
          }
        } else if (channel === 'grid') {
          if (!wantGrid || keepImage) continue; // 网格只在收不下原图时上；收得下还塞 = 多烧 token
          // 转述（主路）失败后的兜底：仍给原图的真实采样，总比什么都没有强。
          const grid = await buildPixelGridText(part, name);
          if (grid) {
            out.push({ type: 'text', text: grid });
            done = true;
            break;
          }
        }
      }
      if (done) continue;
      // 所有通道都没产出 → 收得下原图就给原图，收不下只留占位（硬塞原图会被 DSH 模态拒掉整轮）。
      if (keepImage) {
        log(`[image] 转述+网格都失败（${name}），这张仍按原图交给模型：${lastError?.message ?? lastError ?? '通道未产出'}`);
        out.push(part);
      } else {
        log(`[image] 转述+网格都失败（${name}）且本轮档收不下原图（${target?.provider}/${target?.model}）→ 只留占位说明`);
        out.push({ type: 'text', text: `${name}（这张图既没转述成功、也没能编码成像素网格，本轮模型读不到它的内容）` });
      }
    }
    return out;
  }

  return { convertImagesToText };
}
