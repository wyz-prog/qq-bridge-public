// 整函数搬出：fetchOneBotImage（79 行，原 src/bridge.js L13614~L13692）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 审查建议 85ec4d8 / 0098058（同一条错法：常量散在分支里、注释和实现对不上）：
// 视频体积上限原来在 video 分支里每次调用现算一遍 Math.min，别处想引用只能在注释里抄数字。
// 提到模块级，默认值与上限同一处，deps 仍可覆盖（测试要传小值）。
//
// 2026-12-27 拆：原 createFetchOneBotImage 内联的 fetchOneBotImage 148 行超 size 闸线。
// 按「自己发过的本地图 / 视频 / 表情图片（URL 与 get_image 两条路）」四段提到模块级，
// 每段依赖一律走 deps 直传（deps 就是 ctx，不另造对象，免得漏字段）。
const MAX_VIDEO_BYTES_DEFAULT = 16 * 1024 * 1024;

export function createFetchOneBotImage(deps) {
  const fetchOneBotImage = async (media) => {
    const selfLocal = resolveSelfLocalImage(media, deps);
    if (selfLocal) return selfLocal;
    // 视频：只走 URL 直下（OneBot get_file 各地实现不一致，不押注），并且单独卡体积。
    if (media && media.kind === 'video') return fetchVideoBytes(media, deps);

    const sticker = classifySticker(media, deps.emojiIdFromFileName);
    const failures = [];
    const result = sticker.isSticker
      ? (await fetchImageViaUrls(media, deps, sticker, failures)) ?? (await fetchImageViaGetImage(media, deps, failures))
      : (await fetchImageViaGetImage(media, deps, failures)) ?? (await fetchImageViaUrls(media, deps, sticker, failures));
    if (result) return result;
    if (failures.length) {
      deps.log(`[media] ${sticker.label}获取失败（${failures.length} 次尝试）：${failures.slice(0, 3).join(' | ')}`);
    }
    return null;
  };

  return fetchOneBotImage;
}

// ① 她自己发出去的图先看本机路径。她的自述气泡以前只记一句
// 「[图片:AI生成]」、media 是空的，于是她事后调 qq_get_message_images 看自己那张图
// 只会得到「该消息没有可读取的图片/表情元数据」——自己发的东西自己看不了。
// 这里只认白名单 roots（state/generated、state/album-out），不吃任意路径。
function resolveSelfLocalImage(media, deps) {
  const { fs, isSafeSelfMediaPath, acceptImageBuffer, MAX_MEDIA_BYTES, log } = deps;
  const hasLocalPath = media && typeof media === 'object' && media.localPath
    && typeof isSafeSelfMediaPath === 'function' && isSafeSelfMediaPath(media.localPath);
  if (!hasLocalPath) return null;
  try {
    const localPath = String(media.localPath);
    const stat = fs.statSync(localPath);
    if (stat.size > MAX_MEDIA_BYTES) {
      log(`本地图片文件超限，已跳过（${Math.round(stat.size / 1024)}KB）`);
      return null;
    }
    const acceptedLocal = acceptImageBuffer(fs.readFileSync(localPath), '自己发过的本地图');
    if (acceptedLocal) {
      return { ...acceptedLocal, mimeType: acceptedLocal.mimeType || media.mimeType || 'image/png' };
    }
    log('[media] 自己发过的本地图不是有效图片，改走网关');
  } catch (error) {
    log(`[media] 自己发过的本地图读取失败：${error?.message ?? error}`);
  }
  return null;
}

// ② 视频段：以前这段不存在，video 连 media 都进不来；现在进得来，取数口必须给料。
// 16MB 封顶：本机内存本来就紧，32MB 视频的 base64 串要 43MB，解码再翻一倍，划不来。
async function fetchVideoBytes(media, deps) {
  const { log } = deps;
  const MAX_VIDEO_BYTES = Math.min(MAX_VIDEO_BYTES_DEFAULT, Number(deps.MAX_VIDEO_BYTES) || MAX_VIDEO_BYTES_DEFAULT);
  const url = String(media.url ?? '').trim();
  if (!/^https?:\/\//i.test(url)) {
    log('[media] 视频没有可直下的 URL（只有 file 引用），跳过');
    // 失败一律带原因回去：调用方会把 vid.error 拼进「（视频获取失败：…）」，
    // 只回 null 的话她那边看到的永远是光秃秃的「获取失败」，没人知道卡在哪一步。
    return { error: 'QQ 只给了 file 引用，没有可直下的 URL' };
  }
  try {
    // 视频必须走「只抓字节、不校验图片格式」的口子：safeFetchBuffer 只认四种图片容器，
    // 视频喂进去必被判成「不是有效图片」，她就会收到一句「（视频获取失败）」。
    // 审查建议 32a4248（收中）：原来缺 safeFetchRawBuffer 时**静默回退**到 safeFetchBuffer，
    // 等于把「依赖没装上」变成「视频被判成坏图」——症状指向完全相反的地方。
    // 现在缺就直接报清原因，让人一眼看到是注入面缺了。
    const fetchRaw = deps.safeFetchRawBuffer;
    if (typeof fetchRaw !== 'function') {
      log('[media] 缺 safeFetchRawBuffer 注入，视频没法取（不会退化成图片口）');
      return { error: '视频取数口缺失（safeFetchRawBuffer 未注入）' };
    }
    const fetched = await fetchRaw(url, MAX_VIDEO_BYTES);
    const buf = fetched?.buffer;
    if (!buf || !buf.length) return { error: '下载下来是空字节' };
    if (buf.length > MAX_VIDEO_BYTES) {
      log(`[media] 视频超限（${Math.round(buf.length / 1024 / 1024)}MB > ${Math.round(MAX_VIDEO_BYTES / 1024 / 1024)}MB）`);
      return { error: `视频 ${Math.round(buf.length / 1024 / 1024)}MB 超过 ${Math.round(MAX_VIDEO_BYTES / 1024 / 1024)}MB 上限` };
    }
    // 只认容器头，不认后缀：QQ 的 url 后缀经常是 .mp4?xxx 或没有后缀。
    const head = buf.subarray(0, 12);
    const isMp4 = head.length >= 8 && head.subarray(4, 8).toString('latin1') === 'ftyp';
    const isOtherVideo = (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) // mkv/webm
      || (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'AVI ');
    if (!isMp4 && !isOtherVideo) {
      log(`[media] 视频 URL 下回来的不是视频（头部 ${head.toString('hex')}），已拒绝`);
      return { error: `下回来的不是视频容器（头部 ${head.toString('hex').slice(0, 12)}）` };
    }
    return { buffer: buf, mimeType: isMp4 ? 'video/mp4' : (head.subarray(0, 4).toString('latin1') === 'RIFF' ? 'video/x-msvideo' : 'video/x-matroska') };
  } catch (error) {
    log(`[media] 视频下载失败：${error?.message ?? error}`);
    return { error: `下载失败：${error?.message ?? error}` };
  }
}

// ③ 判这是不是表情包（市场/收藏表情），顺带算出日志里用的称呼。
function classifySticker(media, emojiIdFromFileName) {
  const emojiId = String(media.emojiId || emojiIdFromFileName(media.file) || '');
  const isSticker = media.kind === 'sticker' || !!emojiId || String(media.subType || '') === '1';
  return { emojiId, isSticker, label: isSticker ? '表情' : '图片' };
}

// ④ URL 直取一路：表情包优先走 CDN——get_image 对市场表情必然失败
// （SnowLuma 缓存里没有该文件），先试 URL 能省一次失败往返，也更可靠。
async function fetchImageViaUrls(media, deps, sticker, failures) {
  const { safeFetchBuffer, acceptImageBuffer, mimeFromUrl, emojiCdnCandidates, MAX_MEDIA_BYTES } = deps;
  const urls = [];
  const pushUrl = (raw) => {
    const s = String(raw ?? '').trim();
    if (!/^https?:\/\//i.test(s) || urls.includes(s)) return;
    urls.push(s);
  };
  pushUrl(media.url);
  for (const candidate of emojiCdnCandidates(sticker.emojiId)) pushUrl(candidate);

  for (const url of urls) {
    try {
      const fetched = await safeFetchBuffer(url, MAX_MEDIA_BYTES);
      const accepted = acceptImageBuffer(fetched.buffer, `${sticker.label} URL `);
      if (accepted) return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(url) };
      failures.push(`${url} 不是有效图片`);
    } catch (error) {
      failures.push(`${url}: ${error?.message ?? error}`);
    }
  }
  return null;
}

// ⑤ 网关 get_image 一路：只有 file 是安全缓存文件名时才允许交给网关（防任意路径/内网 URL 注入）。
async function fetchImageViaGetImage(media, deps, failures) {
  const { bot, fs, base64FromMaybe, acceptImageBuffer, safeFetchBuffer, mimeFromUrl,
    isProbablySafeImageFileRef, isSafeLocalMediaPath, MAX_MEDIA_BYTES, log } = deps;
  if (!(media.kind === 'image' || media.kind === 'sticker')) return null;
  if (!media.file || !isProbablySafeImageFileRef(media.file)) return null;
  try {
    const info = await bot.getImage({ file: String(media.file) });
    const obj = info && typeof info === 'object' ? info : {};
    const base64 = base64FromMaybe(obj.data) || base64FromMaybe(obj.base64) || base64FromMaybe(obj.file);
    if (base64) {
      // 粗略估计 base64 解码后大小，超限直接拒绝，避免超大字符串撑爆内存
      if (base64.length * 3 / 4 <= MAX_MEDIA_BYTES) {
        const accepted = acceptImageBuffer(Buffer.from(base64, 'base64'), 'get_image 返回的图片');
        if (accepted) return accepted;
      } else {
        log(`get_image 返回的图片 base64 超限，已跳过（${Math.round(base64.length * 3 / 4 / 1024)}KB）`);
      }
    }
    if (obj.url) {
      try {
        const fetched = await safeFetchBuffer(String(obj.url), MAX_MEDIA_BYTES);
        const accepted = acceptImageBuffer(fetched.buffer, 'get_image URL 图片');
        if (accepted) return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(obj.url) };
      } catch (error) {
        failures.push(`get_image url: ${error?.message ?? error}`);
      }
    }
    const localFile = typeof obj.file === 'string' && !obj.file.startsWith('base64://') ? obj.file : '';
    if (localFile && fs.existsSync(localFile) && isSafeLocalMediaPath(localFile)) {
      const stat = fs.statSync(localFile);
      if (stat.size > MAX_MEDIA_BYTES) {
        log(`本地图片文件超限，已跳过（${Math.round(stat.size / 1024)}KB）`);
      } else {
        const accepted = acceptImageBuffer(fs.readFileSync(localFile), '本地图片');
        if (accepted) return accepted;
      }
    }
  } catch (error) {
    failures.push(`get_image: ${error?.message ?? error}`);
  }
  return null;
}
