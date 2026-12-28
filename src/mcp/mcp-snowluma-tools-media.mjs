// 图片 / 视频帧 / QQ 收藏表情 / 生图 —— 12 个工具（2026-12-15 第七刀从 mcp-snowluma-safe.js 整段搬出）。
//
// 这 12 个工具都在条件块里（getImages / imageCrop / getVideoFrames / sticker.* 等各自一个开关），依赖 MEDIA_CACHE_ROOT 与 ROOT 两个路径常量，与收发消息主链路零耦合；条件块整段带着走，模块内 cfg 可用，开关语义不变
//
// 边界体检：段内 0 个顶层定义、0 个条件注册块，只用 server 与下列 import —— 所以能整块搬，
// 不需要连带任何辅助函数。判据脚本 D:/agent-data/scan-deps.mjs（切前必跑，漏一个依赖
// 在 MCP 启动时不报错，只有真调用那个工具时才炸）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { cfg, errorText, agentApi } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';

// 本模块在 src/mcp/ 下，ROOT 要回到仓库根（两级），否则 state/ 会被解析到 src/state/。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

export function registerMediaTools(server) {
  // ── 图片/表情查看工具（一代/二代仿真共用） ─────────────────────────────────
  if (cfg.socialV2?.tools?.getImages !== false) {
    server.tool(
      'qq_get_message_images',
      '获取指定 QQ 消息中的图片/表情，并直接以图像内容返回给模型（视觉模型可“看懂”）。当消息文本里出现 [图片]、[表情] 或 hasMedia=true 时调用。看完如果觉得哪张好用、以后还想发，顺手用 qq_save_meme(key, messageId) 收进本地表情库（messageId 传这条消息的 id 或 seq 都行）。支持一条消息里的多张图片/表情；二代模式下必须携带会话令牌。**动图（GIF/动态表情）会被桥接抽帧拼成多格图再给你**：说明里会写「动图 N 帧/…s，已抽 X 帧拼成 A×B 网格，行优先 左上→右下」——按格子顺序理解动作即可，不要把它当成一张九宫格照片；没有这类说明就是静态图。体积过大的图会被自动缩放/重编码，说明里会给出原始尺寸与体积；如果真的压不到可用体积，返回里会直接写明原因（例如「超过上限」），此时如实告诉对方你看不到，不要编造画面。返回的每一项还会带一个「本地路径：<绝对路径>」——如果图像内容在你这边只显示为占位符/看不到像素（纯文本路由就是这样），不要就此说看不见：可用 qq_image_scan 读这台机器上的这些本地路径的色块结构（那是同一份字节），或用 qq_image_crop 放大局部后再看。**你自己发出去的图（qq_generate_image 的生成图、相册导出的图）也走这条通道**：去 qq_get_my_recent_messages 找到那条「[图片:AI生成]」/「[图片:相册]」，把它的 messageId 传进来就能取回原图，不用重新画一张。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        messageId: z.coerce.string().describe('要查看的消息 id（QQ 消息 id 可为负数；二代也可用本地 seq）'),
        token: z.string().optional().describe('二代会话令牌（reserved2 下必填，见唤醒提示中的【会话令牌】）')
      },
      async ({ key, messageId, token }) => {
        try {
          const q = new URLSearchParams({ key, messageId: String(messageId) });
          const data = await agentApi(`/api/images/message?${q.toString()}`, {
            headers: token ? { 'x-agent-token': token } : {},
            timeoutMs: 180000
          });
          const images = Array.isArray(data?.images) ? data.images : [];
          if (!images.length) {
            return { content: [{ type: 'text', text: `消息 ${messageId} 没有可返回的图片/表情：${data?.note || '未找到'}` }] };
          }
          const content = [];
          const textParts = [];
          for (const img of images) {
            const label = `${img.kind === 'face' ? '表情' : '图片'}${img.index ?? ''}`;
            const tail = img.text ? ` ${img.text}` : '';
            const where = img.localPath ? `（本地路径：${img.localPath}）` : '';
            if (img?.data && img?.mimeType) {
              textParts.push(`[${label}${tail}${where}]`);
              content.push({ type: 'image', mimeType: img.mimeType, data: img.data });
            } else {
              textParts.push(`[${label}${tail || '（获取失败）'}]`);
            }
          }
          const localPaths = images.map((img) => img?.localPath).filter(Boolean);
          if (localPaths.length) {
            textParts.push(
              `如果你看到的是「图片占位符」或读不出像素，按下面的顺序真看图，别急着说看不见、也别只看色块：\n`
              + `① 真看图主通道：调 qq_get_message_images（key 传本会话 key，messageId 传本条消息 ID），它直接把原图作为图像返回给你——视觉模型能真正看懂画面里是什么、谁长什么样、什么颜色、有几格，这是「真看到了」。本条消息若已内联原图，直接用视觉看即可，无需重复调用。\n`
              + `② 看清局部：整图看清了主体、但某处小字/小目标读不准时，调 qq_image_crop（path 传上面的本地路径，region 传归一化区域如 "0,0.55,0.5,0.8"，zoom 2~4）把那块裁出来放大后再看。一张图最多放大一两次、锁定区域就停，别反复无意义放大。\n`
              + `③ 只有你的模型确实看不见图像输入、且 qq_get_message_images 也返回不了真图时，才退到 qq_image_scan（path 传同一本地路径）读像素网格——那是量化色块，只看行列/颜色占比的大致结构，看不出具体物件，是最后的文本兜底，不是首选。\n`
              + `这些工具读的都是桥接归一化后落盘的同一份字节。别把色块网格当正文——先想办法看到原图。`
            );
          }
          if (textParts.length) {
            content.unshift({ type: 'text', text: `消息 ${messageId} 的媒体内容（${images.length} 项）：\n${textParts.join('\n')}` });
          }
          return { content };
        } catch (error) {
          return { content: [{ type: 'text', text: `获取图片失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  // ── 像素网格查看工具（2026-11-17 新增）────────────────────────────────────
  // 为什么需要：有些档在协议层就拒收 image part（实测 officeace/openpangu-2.1-pro
  // 直接回 session/attachment-invalid: Model does not support image input），给它注册
  // 「✓ 识图」孪生也救不回来 —— 孪生只改 inputModalities 声明并把字节透传，上游照样拒。
  //
  // 社区成熟做法是：把图降采样成颜色/亮度网格，让纯文本模型从数据里自己推画面。
  // 关键区别 —— 这不是「转述」：没有第二个模型替它写「图里有一只猫在沙发上」。
  // 它拿到的是原始像素的量化值（每个区域面积最大的那个颜色 + 平均亮度），
  // 位置、占比、形状轮廓全得自己读，所以能回答任意追问，也能自己标置信度。
  //
  // 实测（2026-11-17，六宫格表情包 736×492）：
  //   hfapi/hy3 仅凭网格答对「2行3列」「暖色在第4-7行」「蓝在每格右上（列8-15/23-31/40-47）」
  //   并自行描述出「上尖下宽的楔形压在一条横线上」（那是火焰压在桌沿）。
  //   对比：zhipu/glm-4-flash 会把 48×16 采样网格误当成 768 个内容小格 —— 所以编码里
  //   必须带 [结构] 周期检测行，且第一句就要声明「这是整图的采样，不是元素清单」。
  const MEDIA_CACHE_ROOT = path.join(ROOT, 'state', 'agents', 'media-cache');

  if (cfg.socialV2?.tools?.getImages !== false) {
    server.tool(
      'qq_image_scan',
      '把一张本地图片编码成「像素网格」文本，让你在当前模型不吃图片输入时也能真正读出画面。'
      + '返回全是量化的像素值，不含任何文字描述：尺寸、主色占比、颜色网格（每格=该区域面积最大的颜色代号+图例）、亮度网格（0黑9白）、周期结构、纯白分隔行。'
      + '读法：先看 [结构] 行的重复周期判断是不是多格拼图 → 用 [纯白行] 切出内容块 → 在颜色网格里按行列定位暖色/主体 → 结合亮度看形状（平坦=大色块，杂乱=细节）。'
      + '看不清就放大：先 cols=24 看全局，锁定可疑区域后传 region（归一化 "x0,y0,x1,y1"，如 "0,0.4,0.3,0.8"）并把 cols 提到 64-96，可反复调。'
      + '注意：这是量化色块，只能看行列/颜色占比的大致结构，看不出具体物件是什么。真要看清画面，优先调 qq_get_message_images 拿原图直接看；只有模型确实看不见图像输入时才用本工具兜底。'
      + '只接受媒体缓存目录（state/agents/media-cache）内的文件；path 传 qq_get_message_images 给出的「本地路径」。',
      {
        path: z.string().describe('图片绝对路径，必须在媒体缓存目录内（用 qq_get_message_images 返回的「本地路径」）'),
        cols: z.number().optional().describe('横向格数 4-200，默认 48。越大越细，token 也越多（24≈400 / 48≈900 / 96≈3000）'),
        region: z.string().optional().describe('局部放大，归一化坐标 "x0,y0,x1,y1"（0-1），默认整图'),
        mode: z.enum(['full', 'color', 'gray']).optional().describe('full=颜色+亮度（默认）；gray=只要亮度，省一半 token；color=只要颜色'),
      },
      async ({ path: p, cols, region, mode }) => {
        // 动态 import：canvas 是原生模块，万一本机加载失败也只干掉这一个工具，不拖垮整个 MCP
        let encodeImage;
        try {
          ({ encodeImage } = await import('../../scripts/image-pixels.mjs'));
        } catch (error) {
          return { content: [{ type: 'text', text: `像素扫描不可用（图像库加载失败：${error?.message ?? error}）。改用 qq_get_message_images 拿原图直接看。` }], isError: true };
        }
        try {
          const abs = path.resolve(String(p || ''));
          const rootReal = fs.existsSync(MEDIA_CACHE_ROOT) ? fs.realpathSync(MEDIA_CACHE_ROOT) : MEDIA_CACHE_ROOT;
          const real = fs.existsSync(abs) ? fs.realpathSync(abs) : abs;
          if (!(real === rootReal || real.startsWith(rootReal + path.sep))) {
            return { content: [{ type: 'text', text: `拒绝：只能扫描媒体缓存目录内的文件（${MEDIA_CACHE_ROOT}）。` }], isError: true };
          }
          const r = await encodeImage(real, { cols: cols ?? 48, region: region || '', mode: mode || 'full' });
          return { content: [{ type: 'text', text: r.text }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `扫描失败：${error?.message ?? error}。改用 qq_get_message_images 拿原图直接看。` }], isError: true };
        }
      }
    );
  }

  // ── 真图局部裁切+放大（2026-12-05，社区 crop/zoom 组合拳落地） ─────────────
  // 这一层解决「整图送进去小字/小目标丢失」：按归一化 region 裁出原始像素再放大、落回 media-cache。
  // ViCrop/ZoomLynx 的确定性版本：裁关键区域比整图高清更有效；zoom 限幅 1~4 防无限放大。
  if (cfg.socialV2?.tools?.imageCrop !== false) {
    server.tool(
      'qq_image_crop',
      '真图局部放大：把一张本地图片按区域裁切+放大，返回放大后的本地路径与放大图，用来看清小字/小目标。'
      + '用法：看不清某处文字/小物件时，先传 region（归一化 "x0,y0,x1,y1"，如 "0,0.55,0.5,0.8" 取左下角）把那块放大，zoom 给 2~4，放大后的图像会作为结果返回给你，直接用视觉看。'
      + '预算：一张图最多放大一两次、锁定可疑区域就停，别无意义反复 zoom（那是社区里记过的坑）。'
      + '只接受媒体缓存目录（state/agents/media-cache）内的文件；path 传 qq_get_message_images 给出的「本地路径」。',
      {
        path: z.string().describe('图片绝对路径，必须在媒体缓存目录内（用 qq_get_message_images 返回的「本地路径」）'),
        region: z.string().optional().describe('局部区域，归一化 "x0,y0,x1,y1"（0-1），如 "0.5,0,1,1" 取右半；缺省整图'),
        zoom: z.number().optional().describe('放大倍数 1~4，默认 2。看清小字建议 3~4，别超过 4')
      },
      async ({ path: p, region, zoom }) => {
        try {
          const { cropAndZoom } = await import('../../scripts/image-crop.mjs');
          const r = await cropAndZoom(String(p || ''), { region: region || '', zoom }, MEDIA_CACHE_ROOT);
          return {
            content: [{ type: 'text', text: `已裁切放大：源 ${r.source} → 裁片 ${r.crop} → 输出 ${r.width}×${r.height}${r.cached ? '（命中缓存，同参数复用）' : ''}。\n`
              + `放大路径：${r.outPath}\n`
              + `放大后的图像已随本结果返回，直接用视觉看；看清即止，别反复放大。若你的模型看不到图像，可改用 qq_image_scan 读 "${r.outPath}" 的色块结构。` }]
          };
        } catch (error) {
          return { content: [{ type: 'text', text: `裁切失败：${error?.message ?? error}。可用 qq_get_message_images 直接看原图，或 qq_image_scan 看色块结构。` }], isError: true };
        }
      }
    );
  }

  // ── 视频抽帧查看工具（2026-11-10 新增） ───────────────────────────────────
  if (cfg.socialV2?.tools?.getVideoFrames !== false) {
    server.tool(
      'qq_get_message_video_frames',
      '获取指定 QQ 消息中的视频并看懂它：按时长自适应抽关键帧（短则 8 帧、两三分钟可到 30-40 帧）当图片返回，另外补场景切点前后帧，并附带音轨的文字转写与听感判断（有口播时相当于把台词也给你）。当消息文本里出现 [视频] 或提示里有【最近有视频】时调用。按帧名里的 @秒数 对齐时间；音轨证据已直接写进返回文本，别再自己调用 ASR。二代模式下必须携带会话令牌。返回「该消息没有可读取的视频」说明 QQ 没下发这条视频，别猜内容、也别让人重发；返回「视频抽帧失败」通常是本机缺 ffmpeg，如实告诉对方暂时看不到视频即可，不要编造画面。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        messageId: z.coerce.string().describe('要查看的消息 id（QQ 消息 id 可为负数；二代也可用本地 seq）'),
        token: z.string().optional().describe('二代会话令牌（reserved2 下必填，见唤醒提示中的【会话令牌】）')
      },
      async ({ key, messageId, token }) => {
        try {
          const q = new URLSearchParams({ key, messageId: String(messageId) });
          const data = await agentApi(`/api/video/frames?${q.toString()}`, {
            headers: token ? { 'x-agent-token': token } : {},
            timeoutMs: 180000
          });
          const frames = Array.isArray(data?.frames) ? data.frames : [];
          const notes = Array.isArray(data?.notes) ? data.notes : [];
          if (!frames.length && !notes.length) {
            return { content: [{ type: 'text', text: `消息 ${messageId} 没有可返回的视频：${data?.note || '未找到'}` }] };
          }
          const content = [];
          const textParts = [];
          for (const fr of frames) {
            const where = fr?.localPath ? `（本地路径：${fr.localPath}）` : '';
            if (fr?.data && fr?.mimeType) {
              textParts.push(`[${fr.name || '视频帧'}${fr.index ?? ''}${where}]`);
              content.push({ type: 'image', mimeType: fr.mimeType, data: fr.data });
            } else {
              textParts.push(`[${fr.name || '视频帧'}（获取失败）]`);
            }
          }
          // 音轨转写/听感：text 字段直接交给模型。漏掉这段等于白跑一次 ASR（11-26）。
          const noteText = notes.map((n) => String(n?.text || '').trim()).filter(Boolean).join('\n');
          const framePaths = frames.map((fr) => fr?.localPath).filter(Boolean);
          if (framePaths.length) {
            // 关键：必须明说"一次可以传多个路径"。不写这句，模型会一帧一次调用——
            // 30 帧就是 30 次识图往返（每次都带完整上下文），实测是最贵的浪费（11-26）。
            const sample = [framePaths[0], framePaths[1], framePaths[2], framePaths[3]].filter(Boolean).map((p) => `"${p}"`).join(', ');
            textParts.push(
              `这些帧已作为图像内容随本结果返回，直接用视觉看；若你这边只显示占位符/看不到像素，别猜也别说看不见，可用 qq_image_scan 读 "${framePaths[0]}" 等本地路径的色块结构。`
              + `（本地路径示例：${sample}）按时间顺序看即可。`
            );
          }
          if (textParts.length || noteText) {
            const head = `消息 ${messageId} 的视频（已抽 ${frames.length} 帧，按时间先后）`;
            const body = textParts.join('\n');
            const tail = noteText
              ? `\n\n【音轨证据】已顺手做了语音转写/听感，直接读，不用另外调用工具：\n${noteText}`
              : '';
            content.unshift({ type: 'text', text: `${head}：\n${body}${tail}` });
          }
          return { content };
        } catch (error) {
          return { content: [{ type: 'text', text: `视频抽帧失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  // ── 表情包体系工具（二代仿真模式） ─────────────────────────────────────────
  if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.listStickers !== false) {
    server.tool(
      'qq_list_stickers',
      '查看 QQ 账号上已收藏的表情包（自定义表情）列表：包含 emoji_id、备注 desc、本地笔记 localNote、标签 tags、使用次数等。可通过 query 按备注/笔记/标签搜索；无备注的表情可以先调用 qq_get_sticker_image 看图理解，再用 qq_sticker_note 记下含义。刚新增/删除表情后如需立即同步，请传 refresh=true。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        query: z.string().optional().describe('可选搜索词，按备注/本地笔记/标签/用法过滤'),
        count: z.number().optional().describe('最多返回条数，默认 48，受 socialV2.sticker.maxListCount 配置上限约束（当前通常 100）'),
        refresh: z.boolean().optional().describe('是否强制从 QQ 重新同步收藏表情，默认 false（走缓存）')
      },
      async ({ key, token, query, count, refresh }) => {
        try {
          // 强制同步走 POST：GET 上的 refresh 参数会让「读接口」产生写副作用
          // （真的去问 OneBot 拉收藏表情并落盘 state/stickers.json），
          // 从而绕开控制台对所有非 GET 请求的 CSRF 防护（一个 <img src=...> 就能触发）。
          const data = await agentApi('/api/socialV2/sticker-list', {
            method: 'POST',
            headers: { 'x-agent-token': token },
            body: JSON.stringify({ key, query: query ? String(query) : '', count, refresh: refresh === true, token })
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `获取表情列表失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.getStickerImage !== false) {
    server.tool(
      'qq_get_sticker_image',
      '获取指定收藏表情的图片内容并直接以图像返回给模型（视觉模型可“看懂”）。当 qq_list_stickers 返回的表情 desc/localNote 为空、或你想确认表情实际长什么样时调用。stickerId 可用 qq_list_stickers 返回的 id / md5 / url。动图表情会被抽帧拼成多格图（行优先：左上→右下），说明里会写帧数与网格尺寸；体积过大时会自动缩放，说明里会给出原始尺寸。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）')
      },
      async ({ key, token, stickerId }) => {
        try {
          const q = new URLSearchParams({ key, stickerId: String(stickerId) });
          const data = await agentApi(`/api/socialV2/sticker-image?${q.toString()}`, { headers: { 'x-agent-token': token }, timeoutMs: 180000 });
          if (!data?.image?.data || !data?.image?.mimeType) {
            return { content: [{ type: 'text', text: `表情没有可返回的图片：${errorText(data?.error, '未知')}` }], isError: true };
          }
          const content = [
            {
              type: 'text',
              text: `表情 ${data.sticker?.id || stickerId}${data.sticker?.desc ? '（备注：' + data.sticker.desc + '）' : ''} 的图片内容：${data.note ? '（' + data.note + '）' : ''}${
                data.image.localPath
                  ? `\n图像已内联返回，直接看；若只显示占位符/看不到像素，可用 qq_image_scan 读 "${data.image.localPath}" 的色块结构，那是同一份像素。`
                  : ''
              }`
            },
            { type: 'image', mimeType: data.image.mimeType, data: data.image.data }
          ];
          return { content };
        } catch (error) {
          return { content: [{ type: 'text', text: `获取表情图片失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.sendSticker !== false) {
    server.tool(
      'qq_send_sticker',
      '在指定会话发送一个 QQ 收藏表情包（自定义表情）。stickerId 用 qq_list_stickers 返回的 id / md5 / url。注意：一条消息只能是一张表情，不能在同一气泡里附带文字；想说的话请先用 qq_send_message / qq_reply 作为单独气泡发送，再单独发这张表情。需要引用/点名时可用 replyToMessageId / atUserId（群聊）。真人偶尔用表情包很自然，但别刷屏。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
        replyToMessageId: z.coerce.string().optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
        atName: z.string().optional().describe('要 @ 的群成员名字（群名片或昵称，写一部分也能匹配；群聊可选，私聊不可用）'),
        atUserId: z.coerce.string().optional().describe('要 @ 的群成员 QQ 号（群聊中可选，私聊不可用；与 atName 二选一）')
      },
      async ({ key, token, stickerId, replyToMessageId, atUserId, atName }) => {
        try {
          const data = await agentApi('/api/socialV2/send-sticker', {
            method: 'POST',
            body: JSON.stringify({ key, stickerId: String(stickerId), replyToMessageId, atUserId: atUserId ?? null, atName: atName ?? null }),
            headers: { 'x-agent-token': token },
            timeoutMs: 300000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `发送表情失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.collectSticker !== false) {
    server.tool(
      'qq_collect_sticker',
      '收藏当前会话里别人发的一张表情/图片到你的 QQ 收藏表情，并可写一句简短备注（如“好图偷了，兄弟”）。messageId 用 qq_get_unread_messages / qq_get_recent_messages 返回的 messageId 或 seq。注意：不要频繁收藏，只在真的觉得有意思/好用/戳中你时才偷图；收藏后你可以在 qq_list_stickers 里看到并继续使用。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        messageId: z.string().describe('要收藏的那条消息的 messageId 或 seq（来自 qq_get_unread_messages / qq_get_recent_messages）'),
        remark: z.string().optional().describe('简短备注，最多 20 字，例如“好图偷了，兄弟”')
      },
      async ({ key, token, messageId, remark }) => {
        try {
          const data = await agentApi('/api/socialV2/collect-sticker', {
            method: 'POST',
            body: JSON.stringify({ key, messageId: String(messageId), remark: remark || '' }),
            headers: { 'x-agent-token': token },
            timeoutMs: 60000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `收藏表情失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.tools?.generateImage !== false) {
    server.tool(
      'qq_generate_image',
      '画一张图（文生图/改图，agnes-image-2.1-flash）。prompts 传 1~2 条图片描述（英文描述效果更稳），每条生成一张。改图/参考别人的图时传 refMessageId=图片所在消息的 messageId（qq_get_unread_messages / qq_get_recent_messages 里的 id）。成功返回 images 数组，每项带 imageId 和 file（本机文件路径）——拿到后用 qq_send_image 发送；要把这张图设成头像时，直接把 file 路径喂给 qq_set_avatar；想发带图说说就把 file 路径转成 file:/// 开头（反斜杠改正斜杠，如 /srv/qq-bridge\state\img-x.png → file:///D:/qq-bridge/state/img-x.png）传给 qq_post_qzone 的 images。注意：① imageId 只用于 qq_send_image，不要把它写进文字消息发出去；② 画图有限频（每分钟 3 张、每 10 分钟 8 张），别连画；③ 生成失败要如实说明，不要假装画了；④ 不要生成违规、低俗或针对群友的图。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        prompts: z.array(z.string().min(1).max(800)).min(1).max(2).describe('图片描述数组，1~2 条，每条生成一张图；英文描述效果更稳'),
        size: z.enum(['1K', '2K', '3K', '4K']).optional().describe('清晰度档位，默认 1K（快）；2K 更清晰更慢'),
        ratio: z.enum(['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9']).optional().describe('宽高比，默认 1:1'),
        refMessageId: z.string().optional().describe('改图时：作为参考图的图片所在消息的 messageId（可选）')
      },
      async ({ key, token, prompts, size, ratio, refMessageId }) => {
        try {
          const data = await agentApi('/api/socialV2/generate-image', {
            method: 'POST',
            body: JSON.stringify({ key, prompts, size: size || '1K', ratio: ratio || null, refMessageId: refMessageId || null }),
            headers: { 'x-agent-token': token },
            timeoutMs: 400000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `生成图片失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.tools?.generateImage !== false) {
    server.tool(
      'qq_generate_gif',
      '画会动的图（GIF）。\n'
      + '① frames（不传 mode）= 连画 3 帧轮流播，十几秒出图；只适合眨眼、点头、摇尾巴这类小幅循环动作，动作一大就成了幻灯片。占 3 张画图额度。\n'
      + '② video（mode="video"）= 真视频模型生成连续视频再转 GIF，动作连贯、有轨迹（转身、走两步、镜头推近都行）。调用后**立刻返回 jobId，图不会马上有**：桥接在后台排队生成，做好后**自动发到本会话**——你不需要、也不要再用 qq_send_image 发它。排队加生成可能要几分钟到十几分钟，调之前先跟对方说「在画了，要等一会儿」。10 分钟最多 2 条。\n'
      + '成功返回 imageId（frames）或 jobId（video）。**拿不准动作怎么描述，先 qq_guide_search("动图") 查手册**。想知道 video 进度用 qq_get_gif_job。失败如实说，video 不许偷偷降级成 frames 蒙混。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        prompt: z.string().min(1).max(800).describe('动图描述；video 模式可写连续动作与镜头运动，英文更稳'),
        mode: z.enum(['frames', 'video']).optional().describe('默认 frames（快）；video=视频模型生成（慢、连贯）'),
        delayMs: z.number().int().min(80).max(2000).optional().describe('仅 frames 有效：每帧停留毫秒，默认 320')
      },
      async ({ key, token, prompt, mode, delayMs }) => {
        const video = String(mode ?? '').toLowerCase() === 'video';
        try {
          const data = await agentApi('/api/socialV2/generate-gif', {
            method: 'POST',
            body: JSON.stringify({ key, prompt, mode: video ? 'video' : 'frames', delayMs: delayMs || 320 }),
            headers: { 'x-agent-token': token },
            // 视频模式已经是后台任务：接口受理后立刻返回 jobId，成品由桥接自动发。
            // 这里只需覆盖「受理」这一次请求，30 秒足够；再挂长超时只会拖住整轮对话。
            timeoutMs: video ? 30000 : 600000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `生成动图失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.tools?.generateImage !== false) {
    server.tool(
      'qq_get_gif_job',
      '查视频动图任务进度（qq_generate_gif 传 mode="video" 时返回的 jobId）。成品会自动发到会话，这个工具只用来回答对方问的「图呢 / 好了没」。status：running=还在排队或生成；done=已生成并已自动发出；failed=失败了，error 字段是原因。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        jobId: z.string().describe('qq_generate_gif(mode="video") 返回的 jobId')
      },
      async ({ key, token, jobId }) => {
        try {
          const q = new URLSearchParams({ key, jobId }).toString();
          const data = await agentApi(`/api/socialV2/gif-job?${q}`, {
            headers: { 'x-agent-token': token },
            timeoutMs: 20000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `查询视频任务失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.tools?.sendImage !== false) {
    server.tool(
      'qq_send_image',
      '把 qq_generate_image 刚生成的图发到会话里。imageId 必须来自本会话 qq_generate_image 的返回结果（不能发任意路径或 URL 的图）。一张图一条消息，不能附带文字；想说的话先用 qq_send_message / qq_reply 单独发。发送前如需引用某条消息，传 replyToMessageId。注意：qq_generate_gif 的 mode="video" 是后台任务，成品会自动发送，不需要再调这个工具。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        imageId: z.string().describe('生成图 ID（来自 qq_generate_image 返回的 images[].imageId）'),
        replyToMessageId: z.coerce.string().optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）')
      },
      async ({ key, token, imageId, replyToMessageId }) => {
        try {
          const data = await agentApi('/api/socialV2/send-image', {
            method: 'POST',
            body: JSON.stringify({ key, imageId: String(imageId), replyToMessageId }),
            headers: { 'x-agent-token': token },
            timeoutMs: 60000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `发送图片失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }
}
