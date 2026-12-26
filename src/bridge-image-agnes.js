// 整函数搬出：generateImageViaAgnes（64 行，原 src/bridge.js L5657~L5720）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGenerateImageViaAgnes(deps) {
  const loadAgnesAccounts = deps.loadAgnesAccounts;
  const log = deps.log;
  const crypto = deps.crypto;
  const path = deps.path;
  const fs = deps.fs;
  const STATE_DIR = deps.STATE_DIR;
  const pruneGeneratedImages = deps.pruneGeneratedImages;
  const saveGeneratedIndex = deps.saveGeneratedIndex;
  const cfg = deps.cfg;
  const GENERATED_IMAGE_MAX_BYTES = deps.GENERATED_IMAGE_MAX_BYTES;
  const generatedImageStore = deps.generatedImageStore;

  async function generateImageViaAgnes({ key, prompt, size, ratio, refImage }) {
    const accounts = loadAgnesAccounts();
    const account = accounts[Math.floor(Math.random() * accounts.length)];
    // 生图模型走配置（2026-10-31）：以前写死 agnes-image-2.1-flash，想换档就得改代码重启。
    // 现在读 config.socialV2.media.imageModel，支持两种写法：
    //   "agnes-image-2.5-flash"        （纯模型名）
    //   { "model": "agnes-image-2.5-flash" }
    // 不配则回落到 2.1，保证旧配置行为完全不变。实测 2.1/2.5 接口一致（都收 size/ratio/
    // extra_body.response_format=url，都回 url），所以换档不需要改请求体结构。
    const imageModel = (() => {
      const m = cfg.socialV2?.media?.imageModel;
      if (m && typeof m === 'object' && m.model) return String(m.model).trim();
      if (typeof m === 'string' && m.trim()) return m.trim();
      return 'agnes-image-2.1-flash';
    })();
    const body = { model: imageModel, prompt, size, extra_body: { response_format: 'url' } };
    // 去框（2026-11-01 老大：现在生的图都有框框）：她整天写表情包 prompt，sticker 类
    // 风格词会诱发模型给画面套一圈边框（对照实验：中性 prompt 无框）。请求层统一压掉；
    // prompt 里明确写过 border/frame/框 的尊重原文，不重复叠加。
    if (!/border|frame|边框|框/i.test(prompt)) {
      body.prompt = `${prompt}. no border, no frame, full-bleed composition`;
    }
    // 打日志而非静默：换了模型后想知道"到底哪档在画图"，只能从日志看。
    // 只打 host（不带 key），size/ratio 一并记，便于对比出图效果。
    log(`[image] 生图模型=${imageModel} size=${size}${ratio ? ' ratio=' + ratio : ''}${refImage?.buffer ? ' +参考图' : ''} → ${account.endpoint.replace(/^https?:\/\//, '').split('/')[0]}`);
    if (ratio && ['1K', '2K', '3K', '4K'].includes(size)) body.ratio = String(ratio);
    // img2img 参考图只允许「QQ 消息里的图」（桥接从 OneBot 安全取字节后转 data-URI），
    // AI 传不了也不需要传任何本地路径或 URL。
    if (refImage?.buffer) {
      body.extra_body.image = [`data:${refImage.mimeType || 'image/png'};base64,${refImage.buffer.toString('base64')}`];
    }
    const resp = await fetch(account.endpoint.replace(/\/+$/, '') + '/images/generations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${account.key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(360000)
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      throw new Error(`画图 API 返回 HTTP ${resp.status}：${String(data?.error?.message ?? '').slice(0, 200) || '未知错误'}`);
    }
    const item = Array.isArray(data?.data) ? data.data[0] : undefined;
    if (!item) throw new Error('画图 API 返回格式异常（data 里没有结果）');
    const imageId = 'img-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const dir = path.join(STATE_DIR, 'generated');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, imageId + '.png');
    if (item.url) {
      const dl = await fetch(item.url, { signal: AbortSignal.timeout(120000) });
      if (!dl.ok) throw new Error(`生成图下载失败（HTTP ${dl.status}）`);
      const buf = Buffer.from(await dl.arrayBuffer());
      if (buf.length > GENERATED_IMAGE_MAX_BYTES) throw new Error('生成图超过 20MB，已丢弃，请换更小的尺寸重试');
      fs.writeFileSync(file, buf);
    } else if (item.b64_json) {
      fs.writeFileSync(file, Buffer.from(item.b64_json, 'base64'));
    } else {
      throw new Error('画图 API 未返回图片内容（无 url 也无 b64）');
    }
    generatedImageStore.set(imageId, { key, file, prompt: String(prompt).slice(0, 200), createdAt: Date.now() });
    pruneGeneratedImages();
    saveGeneratedIndex();
    // file 一并返回：AI 拿到本机路径就能直接喂 qq_set_avatar 换头像，不用再"造进库落盘"（2026-11-01 老大）
    return { imageId, prompt, file };
  }

  return generateImageViaAgnes;
}
