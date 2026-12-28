// 由 scripts/extract-cluster.mjs 从 bridge.js 搬出
// 簇：segmentsToText, sanitizeMediaSummary, extractMediaFromSegments, faceTable
//
// faceTable 是模块级可变状态（main() 启动后异步填充，运行中可能重载）。
// ESM 的 import 绑定是只读的，所以这里不导出变量本身，只导出 getFaceTable / setFaceTable
// —— bridge.js 侧改调用点，避免「搬出去就赋不了值」的隐性炸点。

import { EMPTY_FACE_TABLE, describeIncomingFace } from './qq-face-lib.js';
import { describeVoiceSegment } from './voice-asr.js';
import { formatQuoteWhen } from './quote-meta.js';
import { forwardIdFromData } from './forward.js';
import { truncateText } from './md-to-plain.js';

export async function segmentsToText(segments, options = {}) {
  // translateVoice：注入的 OneBot 通道（onebotHttpAction），用于把语音段转成文字。
  // 不传则行为与旧版一致（渲染成「[语音]」）。
  // voiceSpeaker：这条消息**发送者**的稳定标识（QQ 号，不是昵称——昵称会改）。
  // 传了才去查/建音色档案；不传（回归测试、单条调试）输出与旧版完全一致。
  const { resolveAtName, resolveReply, includeReply = true, translateVoice, voiceSpeaker } = options ?? {};
  // 有些 OneBot 实现直接把纯文本消息放在 message 字段里（string）
  if (typeof segments === 'string') return segments.trim();
  const out = [];
  for (const seg of segments ?? []) {
    const d = seg?.data ?? {};
    switch (seg?.type) {
      case 'text': out.push(d.text ?? ''); break;
      case 'at': {
        if (d.qq === 'all') {
          out.push('@全体成员');
        } else {
          // 优先把 @ 对象解析成群名片/昵称，解析不到再回退成 QQ 号
          let name = null;
          try { name = resolveAtName ? await resolveAtName(String(d.qq)) : null; } catch { name = null; }
          out.push(name ? `@${name}` : `@${d.qq}`);
        }
        break;
      }
      // 以前是 `[表情14]` —— 一串没人看得懂的数字。带上名字后模型才知道对方发的是
      // 「微笑」还是「撇嘴」，而且可以直接照这个名字回同一个表情。
      case 'face': out.push(describeIncomingFace(faceTable, d.id)); break;
      // 市场表情（mface）在部分网关实现里出现：有 summary 就用它，别让模型只看到 "[mface]"。
      // 2026-12-15：统一成「[表情包:名字]」——和 QQ 自带表情的「[QQ表情:名字]」区分开，
      // 不然她会把「对方发了个表情包」理解成「对方用了 QQ 自带表情」或干脆当成「戳了我一下」。
      case 'mface': out.push(stickerLabel(d.summary) ?? '[表情包]'); break;
      // 2026-12-15：image 段也可能**就是表情包**——QQ 的超级表情/收藏表情/动画表情走 image 段，
      // summary 里带表情名（实测 "[animation]"→"[动画表情]"、"[哦鲸鲸]"、"[大脑过载]"、"[]"）。
      // 旧代码一律输出 "[图片]"，她只看到「一张图」不知道是表情包、叫什么名字，
      // 于是常把这些当成拍一拍/戳一戳回（2026-12-15 11:01~11:22 私聊连发九张全中）。
      case 'image': out.push(stickerLabel(d.summary) ?? '[图片]'); break;
      // 语音段：原来只输出两个字面量 `[语音]`，模型完全不知道对方说了什么
      // （表现就是「发了语音她像没听见」）。现在把 SILK 语音转成文字再交给模型。
      // 2026-10-30：成功态刻意渲染成 `（语音）「内容」` 而**不用方括号**——方括号在系统里
      // 统一表示「你看不到/听不到」，`[语音:内容]` 会被她照惯例读成「我听不到的语音」，
      // 于是明明拿到了文字却对对方说听不到。详见 voice-asr.js 的 describeVoiceSegment。
      // 注意 get_record 是按**当前 OneBot 账号**查 media.db 的，跨账号会报
      // record not found —— 所以必须由调用方注入自己那条通道。
      // 转写失败时 describeVoiceSegment 内部自行降级回 `[语音]`，绝不断消息流程。
      case 'record':
        out.push(
          translateVoice
            ? await describeVoiceSegment(d, { callAction: translateVoice, speaker: voiceSpeaker })
            : '[语音]'
        );
        break;
      case 'video': out.push('[视频]'); break;
      case 'file': out.push(`[文件${d.name ?? ''}]`); break;
      case 'reply': {
        // 引用/回复段：默认解析成「被引用人 + 原文」，让 AI 能判断这句话是对谁说的；
        // includeReply=false 时跳过该段，得到“当前消息自己的文字”（用于指令/指向性判断）。
        if (!includeReply) break;
        let replyText = '';
        if (resolveReply) {
          try {
            const info = await resolveReply(String(d.id));
            if (info?.sender || info?.text) {
              // 2026-12-02：引用也要带身份词，不能只给昵称。小吉自己说过的话标
              // 【我方·小吉】，别人才标【对方·名字】——和 PRONOUN_HINT / who 字段同口径。
              // 旧版 `[引用 小吉：…]` 没有身份词，模型按外层 who=对方把引用内容也读成对方说的。
              const who = info.isSelf
                ? '我方·小吉'
                : (info.sender ? `对方·${info.sender}` : '对方');
              // 2026-12-08：引用带上「那句是什么时候说的」。现场 01:09 老大引用的是 01:05 那句，
              // 解析回来的却是另一句，模型根本无法核对「你引用的是哪句话」。
              // 用绝对时间（今天01:05）而不是「3分钟前」：这行会被存进 recentMessages，
              // 相对时间存下来过几天就错了。
              const when = formatQuoteWhen(info.time);
              const body = String(info.text ?? '').trim();
              const whoLine = when ? `${who}·${when}` : who;
              replyText = body ? `[引用 ${whoLine}：${body}]` : `[引用 ${whoLine}]`;
            }
          } catch {}
        }
        out.push(replyText || '[引用消息]');
        break;
      }
      case 'json': out.push('[卡片消息]'); break;
      // markdown：SnowLuma 1.14.9 的线上段落是 `{type:'markdown',data:{content}}`。
      // 上游 1.14.17+（commit 1934e4e7「include text alongside received markdown」）
      // 起还会带上 `data.text`。两个形状都读，这样将来升级 SnowLuma 运行时不会退化成
      // 字面量 `[markdown]` 被喂给模型。SDK 的 KnownMessageSegment 联合里没有 markdown，
      // 所以段类型是运行时多出来的 —— 这正是 default 分支原来会命中的情况。
      case 'markdown': out.push(String(d.text ?? d.content ?? '[Markdown]')); break;
      case 'forward': {
        const fid = forwardIdFromData(d);
        out.push(fid ? `[转发消息 id=${fid}]` : '[转发消息]');
        break;
      }
      default: out.push(`[${seg?.type ?? '未知'}]`); break;
    }
  }
  return out.join('').trim();
}

/**
 * 媒体摘要（QQ 表情的 `summary`）会进入模型上下文、也会被拼进「[表情:…]」这类单行标注。
 * 压掉换行/控制字符并限长：否则一条群消息可以用摘要里的换行伪造出新的提示词段落。
 */
export function sanitizeMediaSummary(value, max = 60) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  return s ? truncateText(s, max) : '';
}

/** summary 里这些是「没有名字」的占位，当成表情名只会让她说错话（"你发的图片"比"你的图片表情"更安全）。 */
const GENERIC_IMAGE_SUMMARY_RE = /^(?:图片|image|mface|表情|sticker)$/i;

/**
 * 把 image/mface 段的 summary 渲染成她能读懂的标签。
 *
 * QQ 对同一个 image 段会给三种 summary：普通照片是 "[图片]"、动画表情是 "[动画表情]"、
 * 有名字的收藏/超级表情是真名（"[哦鲸鲸]"）。旧代码一律写 "[图片]"，于是她只知道
 * 「来了张图」，不知道这是表情包、更不知道叫什么，经常回成「你戳我干嘛」。
 *
 * @returns {string|null} 认出是表情包时返回 "[表情包:名字]"；普通图片返回 null，交给调用处决定。
 */
export function stickerLabel(summary) {
  const name = sanitizeMediaSummary(summary)
    .replace(/^[\[【]\s*/,'')
    .replace(/\s*[\]】]$/,'')
    .trim();
  if (!name || GENERIC_IMAGE_SUMMARY_RE.test(name)) return null;
  // 「动画表情」是 QQ 对无名字动态表情的通用说明：比「[图片]」多一层信息（这是表情不是照片），
  // 但写成「[表情包:动画表情]」会让她以为这是个叫"动画表情"的梗图，所以原样保留。
  if (name === '动画表情') return '[动画表情]';
  return `[表情包:${name}]`;
}

// 从 OneBot 消息段中提取图片/表情元数据（不下载字节，仅记录定位信息）。
// 供一代自动内联、二代按需工具、控制台/日志使用。
//
// 字段必须尽量保留：SnowLuma 收到的 QQ 表情包（收藏/市场表情）是 **image 段 +
// emoji_id/emoji_package_id/key/url**（实测：sub_type 可能是 0，靠 emoji_id 区分），
// 部分网关实现则用 mface 段。以前只留 file/url/subType/summary，emoji 字段被丢掉，
// 一旦 get_image 取不到（市场表情不在网关缓存里），就再也没有其它可用的兜底地址。
export function extractMediaFromSegments(segments) {
  const media = [];
  for (const seg of segments ?? []) {
    if (!seg || typeof seg !== 'object') continue;
    const d = seg.data ?? {};
    const emojiFields = {
      emojiId: String(d.emoji_id ?? d.emojiId ?? ''),
      emojiPackageId: String(d.emoji_package_id ?? d.emojiPackageId ?? ''),
      emojiKey: String(d.key ?? '')
    };
    if (seg.type === 'image') {
      media.push({
        kind: 'image',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        // 线上段落字段是 snake_case 的 `sub_type`（SnowLuma 运行时源码里就这么发）；
        // 而 SDK 的类型描述的是**内部元素**、拼作 `subType`。两个都读，别只认一个
        // —— 只读 camelCase 的话这里会永远是空串，而且不会有任何报错。
        subType: (d.sub_type ?? d.subType) != null ? String(d.sub_type ?? d.subType) : '',
        summary: sanitizeMediaSummary(d.summary),
        ...emojiFields
      });
    } else if (seg.type === 'mface') {
      // 市场表情（mface）：没有 image 段可用，emoji_id/url 是唯一来源。
      media.push({
        kind: 'sticker',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        subType: '1',
        summary: sanitizeMediaSummary(d.summary),
        ...emojiFields
      });
    } else if (seg.type === 'video') {
      // 2026-12-24：视频段以前**根本不进 media**，只在上面的文字渲染里留一个「[视频]」。
      // 结果她调 qq_get_message_video_frames 永远得到「该消息没有可读取的视频」——
      // 人家直接在 QQ 里发的视频她一张帧都看不到。这里补上，file/url 两个来源都留
      // （线上段落一般带 url，走 download；带 file 的走 OneBot get_file）。
      media.push({
        kind: 'video',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        fileSize: d.file_size != null || d.fileSize != null ? String(d.file_size ?? d.fileSize) : '',
      });
    } else if (seg.type === 'face') {
      media.push({
        kind: 'face',
        faceId: String(d.id ?? ''),
        url: String(d.url ?? ''),
        summary: sanitizeMediaSummary(d.summary)
      });
    }
  }
  return media;
}

// QQ 自带系统表情表（id ↔ 名称），由 main() 启动时异步填充。
// 必须是模块级而不是 main() 内的局部：入站段解析 segmentsToText 是模块级函数，
// 要读它（2026-10-28 曾因放错作用域导致 `faceTable is not defined`，整条消息处理抛错）。
// 对外只暴露 get/set：ESM 的导入绑定是只读的，直接导出变量会让调用方赋不了值。
let faceTable = EMPTY_FACE_TABLE;

/** 读当前表情表；未加载时返回空表。 */
export function getFaceTable() {
  return faceTable;
}

/** 替换表情表（启动加载 / 运行中重载）。传 null/undefined 时保持原值。 */
export function setFaceTable(next) {
  if (next) faceTable = next;
}
