// 安全版 QQ MCP server（stdio）。由 DSH 的 MCP 客户端 spawn。
//
// 工具按需挂载（2026-11-21）：默认只注册核心工具，其余按分组延迟注册，省每轮的工具 schema token。
// - 模型看不到的按需工具：开局由 config/tool-catalog.txt 把「名字 — 用途｜参数」注入 prompt，
//   要用时直接 qq_tool_call({name, arguments}) 写裸名调，一轮到位；qq_tools_list 可查完整清单。
// - 2026-11-26 删除 qq_tools_activate：实测 0 次调用（tool_call 7 次、list 3 次），
//   多一条「先挂载再调」的路只会制造歧义，且依赖宿主支持 tools/list_changed。
// - 紧急回滚阀：启动前设环境变量 QQ_MCP_LAZY_TOOLS=0（或 off），全部工具按老行为直接注册。
//
// 安全设计：
// - 只暴露聊天所需的**安全动作子集**（查状态/查群/查消息/发消息），
//   不暴露任何管理类动作（禁言、踢人、改群设置、文件上传下载等）。
// - 发送类工具强制校验白名单：目标群/私聊必须命中 config.json 的
//   allow.groups / allow.private，否则拒绝 —— agent 只能往被允许的地方发消息。
// - 所有调用走 OneBot HTTP API（httpUrl + accessToken）。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
// 出站文本的敏感信息拦截**统一由桥接负责**（bridge.js 的 auditAndSend / 各发送端点的
// SENSITIVE_RE 校验）：所有 QQ 发送都经由桥接 HTTP API，因此 MCP 侧不再重复实现一遍。
// 这里 import 只用于「出站审计口径一致」的说明，不在 MCP 内做拦截——
// 在 MCP 里拦会连「安全拒绝理由」都拿不到，反而让模型无法把话说清楚。
import { serializeModelData } from '../qq-model-view.js';

import { cfg, messagesSchema, agentApi, agentApiLongPoll, resolveAgentToken } from './mcp-snowluma-core.mjs';
import { registerMemoryTools } from './mcp-snowluma-tools-memory.mjs';
import { registerProfileTools } from './mcp-snowluma-tools-profile.mjs';
import { registerCoreReadTools } from './mcp-snowluma-tools-core-read.mjs';
import { registerLearnLifeTools } from './mcp-snowluma-tools-learn-life.mjs';
import { registerMediaTools } from './mcp-snowluma-tools-media.mjs';
import { registerMemesVoiceTools } from './mcp-snowluma-tools-memes-voice.mjs';
import { registerLibraryTools } from './mcp-snowluma-tools-library.mjs';
import { registerCoreSocialTools } from './mcp-snowluma-tools-core-social.mjs';
import { registerRecallReactTools } from './mcp-snowluma-tools-recall-react.mjs';
const server = new McpServer({ name: 'snowluma-safe', version: '0.2.1-r2' });

// ── 工具开关必须在**注册期**生效，而不是只在校验期 ──────────────────────────
//
// 为什么：每个工具的描述 + 参数 schema 都会随 system prompt 在**每一次**请求里重发
// （实测 41 个工具约 8.8k token）。只在校验时 403 的话，被关掉的工具依然占着上下文、
// 依然会让模型看见并调用它（然后拿到一个错误），等于「关了个寂寞」。
//
// 这里用一个注册过滤器统一处理：开关关闭 ⇒ 该工具根本不注册 ⇒ 既省 token 又不给模型误调的机会。
// DSH 在启动时读取工具清单，所以关掉/打开后需要重启 DSH 才会刷新（控制台面板已注明）。
//
// 只列**各模式共用的工具不在其中**：qq_send_group_message / qq_send_private_message / qq_reply
// 同时服务 chat / reserved / closed-agent 模式，用 v2 的开关去决定它们是否注册会误伤其它模式，
// 所以这三个仍然只在调用时由桥接校验。
const TOOL_CONFIG_FLAGS = {
  // 2026-12-05 社区 crop/zoom 真图局部放大（imageCrop 独立开关，缺省开）。
  // 只读裁切本地落盘图，不发消息、不联网，关掉只失去「放大看小字/小目标」，
  // 不影响 vision_describe 整图与其他任何表达面。
  qq_image_crop: 'imageCrop',
  qq_get_prompt: 'getPrompt',
  qq_get_unread_messages: 'getUnread',
  qq_get_recent_messages: 'getRecent',
  qq_social_state: 'socialState',
  qq_get_mute_status: 'muteStatus',
  qq_mark_read: 'markRead',
  qq_set_wake_config: 'setWakeConfig',
  qq_send_burst: 'sendBurst',
  qq_send_message: 'sendMessage',
  qq_wait_for_messages: 'waitMessages',
  qq_report_feedback: 'feedback',
  qq_get_my_recent_messages: 'getMyRecent',
  qq_get_message_detail: 'getMessageDetail',
  qq_get_active_members: 'getActiveMembers',
  qq_get_group_members: 'getGroupMembers',
  qq_list_friends: 'listFriends',
  qq_memory_append: 'memory',
  qq_memory_query: 'memory',
  qq_memory_remove: 'memory',
  qq_memory_clear: 'memory',
  qq_slang_query: 'slangQuery',
  qq_slang_submit: 'slangSubmit',
  qq_send_voice: 'sendVoice',
  qq_list_voices: 'sendVoice',
  // 下面这些曾经漏登记。漏一个不是"多注册一个工具"那么轻：桥接那边按 `v2ToolEnabled(flag)`
  // 在**调用期**一律 403，而这里不登记就等于"控制台显示已关闭、模型每次请求仍收到它的完整
  // 描述与参数 schema，然后调用它、再拿到 403"——既白烧 token（本文件开头 176 行起就是为省这份
  // token 才改注册期过滤的），又诱导模型误调。`qq_set_sticker_remark` 默认就是 `false`
  // （见 bridge.js 的 socialV2.tools 默认表），所以此前它一直是"默认关闭却仍然可见"。
  qq_send_poke: 'sendPoke',
  qq_recall: 'recall',
  qq_react: 'react',
  qq_get_message_images: 'getImages',
  qq_get_message_video_frames: 'getVideoFrames',
  qq_get_forward_msg: 'getForwardMsg',
  qq_list_stickers: 'listStickers',
  qq_get_sticker_image: 'getStickerImage',
  qq_send_sticker: 'sendSticker',
  qq_collect_sticker: 'collectSticker',
  qq_generate_image: 'generateImage',
  qq_send_image: 'sendImage',
  qq_list_memes: 'listMemes',
  qq_send_meme: 'sendMeme',
  qq_save_meme: 'saveMeme',
  qq_fetch_meme: 'fetchMeme',
  qq_taste: 'taste',
  qq_meme_taste: 'memeTaste',
  qq_make_meme: 'makeMeme',
  qq_get_self_image: 'getSelfImage',
  qq_sticker_note: 'stickerNote',
  qq_set_sticker_remark: 'setStickerRemark',
  qq_emotion: 'emotion',
  // 2026-12-06 C 期自我层：读写她自己的自述（state/self/self.md），共用一个 self 开关。
  qq_self_read: 'self',
  qq_self_edit: 'self',
  // 2026-12-06：她主动开口要一件事。自由文本入账，不要求她填 want/why/cost。
  qq_desire_request: 'desireRequest',
  // 2026-12-06 D/E 期：策略经验补 UPDATE（改写单据）与"别再拿这个套我"（拒注入），共用 learn 开关。
  qq_learn_revise: 'learn',
  qq_learn_quiet: 'learn',
  // 2026-11-12 00:08：工具面瘦身——「资料卡编辑 / 空间维护 / 好友申请」这一簇。
  // 判据同文件开头的纪律：① 2,629 条真实调用里 0 次；② preset 正文未提及；
  // ③ bridge.js 无「教工具名」文案。合计约 870 字符 schema，每次请求都随 system prompt 重发。
  // 关掉 = 不注册 = 零 token，且**不碰**聊天、表情/梗图、语音、记忆、学习任何一类能力
  // （那些是她的表达面，砍了会变成「有能力却说没能力」）。
  // 注意：qq_set_nickname / qq_set_gender / qq_set_signature 共用 profileEdit 一个开关，
  // 因为它们是同一件事（改自己的资料卡）；日后若只想开其中一个，需拆成独立 flag。
  qq_set_nickname: 'profileEdit',
  qq_set_gender: 'profileEdit',
  qq_set_signature: 'profileEdit',
  qq_send_profile_like: 'profileLike',
  qq_delete_qzone: 'qzoneOps',
  qq_handle_friend_request: 'friendRequest',
  // 2026-11-27：日记原文读写，与人生线共用 life 开关（同一类记忆能力，不新增配置项）。
  qq_diary_read: 'life',
  qq_diary_append: 'life',
  qq_day_timeline: 'getRecent',
};
const disabledTools = [];
{
  const registerTool = server.tool.bind(server);
  server.tool = (name, ...rest) => {
    const flag = TOOL_CONFIG_FLAGS[name];
    if (flag && cfg.socialV2?.tools?.[flag] === false) {
      disabledTools.push(`${name}(${flag})`);
      return undefined;
    }
    return registerTool(name, ...rest);
  };
}

// ── 按需挂载（懒注册）──────────────────────────────────────────────────────
//
// 为什么：本文件注册 88 个工具，每个工具的描述 + 参数 schema 都会随 system prompt 在**每一次**
// 请求里重发（整份清单约 11 万字符）。绝大多数回合只用得上收发消息那十来个；梗图 / 语音 /
// 空间 / 记忆与学习属于「想用时才用」的能力，没必要每轮都付这份 token。
// 所以默认只注册核心工具，其余先存进本内存表，由 qq_tool_call 按名字取出注册信息直接执行。
// （原设计是等模型调 qq_tools_activate 再真正注册，2026-11-26 实测 0 次调用后已删除该工具。）
//
// 应急开关：QQ_MCP_LAZY_TOOLS=0（或 off）⇒ 关闭懒挂载，88 个工具全部按原样注册，
// 等价于本次改动之前的行为。MCP 是 stdio spawn 的子进程，改环境变量后要重启宿主才生效。
//
// 位置讲究：必须包在**上面那层开关过滤之后**。真正挂载时仍要过 TOOL_CONFIG_FLAGS，
// 否则控制台里关掉的工具会在 activate 时绕过开关复活——等于把「省 token」做成「漏开关」。
const LAZY_TOOL_GROUPS = {
  fun: [
    'qq_collect_sticker', 'qq_make_meme', 'qq_list_memes', 'qq_meme_taste',
    'qq_save_meme', 'qq_search_face', 'qq_send_sticker', 'qq_sticker_note',
    'qq_get_sticker_image', 'qq_list_stickers', 'qq_image_scan',
    'qq_generate_gif', 'qq_get_gif_job', 'qq_slang_query', 'qq_slang_submit',
    // 抖音：用户说「我在刷抖音」时才挂，平时不占每一轮的工具表
    'qq_douyin_look'
  ],
  voice: [
    'qq_list_voices', 'qq_get_message_video_frames',
    'qq_get_message_images', 'qq_get_self_image', 'qq_set_avatar'
  ],
  qzone: [
    'qq_like_qzone', 'qq_comment_qzone', 'qq_get_qzone_feeds'
  ],
  mind: [
    'qq_learn_capacity', 'qq_learn_forget', 'qq_learn_recall', 'qq_learn_revise', 'qq_learn_quiet', 'qq_life_chapters',
    'qq_life_recall', 'qq_life_write', 'qq_diary_read', 'qq_diary_append', 'qq_digest_write', 'qq_study_forget',
    'qq_study_gaps', 'qq_taste', 'qq_emotion', 'qq_constitution',
    // 自我层：想写自己的时候才用，平时不占每轮工具表。
    'qq_self_read', 'qq_self_edit',
    // 欲望账本：她随口说要什么的时候记一笔，不常驻。
    'qq_desire_request',
    'qq_update_persona', 'qq_memory_append', 'qq_memory_clear',
    'qq_memory_remove', 'qq_library_followup'
  ]
};

// 核心扩展（2026-11-21）：最常用的十个懒工具提回默认注册。
// 理由：懒挂载省 token，但「需要时才发现没挂」本身要付一次 qq_tools_list + activate 的往返；
// 表情/画图/语音/空间/学习/记忆查询属于高频表达面，直接常驻比多跑一趟便宜。
// 这些名字已从上面的分组里移除，这里同时用于**防御**：日后有人手滑加回分组也不会被重复接管。
const CORE_EXTENSION_TOOLS = new Set([
  'qq_send_meme', 'qq_fetch_meme', 'qq_generate_image', 'qq_speak', 'qq_send_voice',
  'qq_get_my_qzone', 'qq_post_qzone', 'qq_learn', 'qq_study_recall', 'qq_study', 'qq_memory_query',
  // 2026-11-28：这些被提示词直接点名，懒挂载导致裸调 unknown tool，改常驻。
  // 实测 11-28 22:12 私聊带图连作废两回合（qq_get_message_images）；其余在提示词里有裸名调用。
  'qq_get_message_images', 'qq_image_scan', 'qq_update_persona', 'qq_memory_append', 'qq_digest_write',
  // 2026-12-05：crop/zoom 被下面 qq_get_message_images 的看图指引按裸名点名（"先 crop 再 describe"），
  // 必须常驻，否则懒挂载会让模型裸调时 unknown tool —— 同 11-28 带图作废两回合的坑。
  'qq_image_crop'
]);

// 分组表里没写到的 qq_ 工具一律当核心工具直接注册——宁可多占 schema，也不能让功能凭空消失。
const lazyToolsEnabled = !['0', 'off'].includes(String(process.env.QQ_MCP_LAZY_TOOLS ?? '').trim().toLowerCase());
const LAZY_GROUP_OF = new Map();
for (const [group, names] of Object.entries(LAZY_TOOL_GROUPS)) {
  for (const name of names) LAZY_GROUP_OF.set(name, group);
}
const lazyToolRegistry = new Map();   // name -> { group, rest: [description, schema, handler] }
// 常驻工具名：直接挂进工具表、不走懒注册表的那批。门面 qq_tool_call 查不到名字时，
// 用它区分「常驻工具被误送兜底通道」与「名字写错/不存在」——前者应直接按原名调，
// 不能一句「按需清单没有」把模型劝退成「我没这个能力」。
const residentTools = new Set();

{
  const originalTool = server.tool.bind(server);
  server.tool = (name, ...rest) => {
    const group = lazyToolsEnabled ? LAZY_GROUP_OF.get(name) : undefined;
    if (group && !CORE_EXTENSION_TOOLS.has(name)) {
      lazyToolRegistry.set(name, { group, rest });
      return undefined;
    }
    residentTools.add(name);
    return originalTool(name, ...rest);
  };

  // 懒工具的 zod 参数形状 → JSON Schema（原样给模型看）。转换失败就退回「不校验」：
  // 宁可漏一次校验，也不能因为某个 schema 表达不了就让 qq_tool_call 完全不可用。
  const lazySchemaOf = (shape) => {
    try {
      const schema = z.toJSONSchema(z.object(shape ?? {}), { io: 'input' });
      delete schema.$schema;
      return schema;
    } catch {
      return null;
    }
  };

  // 轻量参数校验：只查 required 是否存在、类型是否明显不符。深度语义（范围/格式/枚举值）
  // 仍由工具自己的 handler 负责——这里的目标是让模型在同一轮内改对，不是当第二套校验器。
  const TYPE_CHECKS = {
    string: (v) => typeof v === 'string',
    number: (v) => typeof v === 'number' && Number.isFinite(v),
    integer: (v) => Number.isInteger(v),
    boolean: (v) => typeof v === 'boolean',
    array: (v) => Array.isArray(v),
    object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  };
  const validateLazyArgs = (shape, args) => {
    const schema = lazySchemaOf(shape);
    if (!schema) return null;
    const bag = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    const problems = [];
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (bag[key] === undefined || bag[key] === null) {
        const type = schema.properties?.[key]?.type;
        problems.push(`必填字段 ${key} 缺失${type ? `（${type}）` : ''}`);
      }
    }
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
      const value = bag[key];
      if (value === undefined || value === null) continue;
      const type = prop?.type;
      const check = typeof type === 'string' ? TYPE_CHECKS[type] : null;
      if (check && !check(value)) problems.push(`字段 ${key} 类型不对：应为 ${type}，实际是 ${Array.isArray(value) ? 'array' : typeof value}`);
    }
    return problems.length ? { problems, schema } : null;
  };

  // 摘要只截前 80 字：qq_tools_list 本身也是每轮随 system prompt 重发的 schema，
  // 回包里塞完整描述等于把省下来的 token 又还回去。
  const brief = (text) => {
    const one = String(text ?? '').replace(/\s+/g, ' ').trim();
    return one.length > 80 ? `${one.slice(0, 80)}…` : one;
  };

  originalTool(
    'qq_tools_list',
    '列出按需工具（分组）。本服务默认只注册核心工具以省 token；梗图/语音/空间/记忆学习/看图这类能力要靠 qq_tool_call({name:"qq_xxx", arguments:{…}}) 直接调（写裸名，不加前缀），不需要先挂载。本表只含按需工具，常驻的（qq_learn、发消息、记忆查询）不在这里，按原名调即可。',
    {
      group: z.string().optional().describe('只看某一组：fun / voice / qzone / mind；留空列全部'),
      detail: z.boolean().optional().describe('true=返回带完整参数 JSON Schema 的 JSON（供工具目录生成脚本用），默认 false')
    },
    async ({ group, detail } = {}) => {
      const only = group ? String(group).trim() : '';
      if (only && !LAZY_TOOL_GROUPS[only]) {
        return {
          content: [{ type: 'text', text: `分组名无效：${only}。可用分组：${Object.keys(LAZY_TOOL_GROUPS).join(' / ')}` }],
          isError: true
        };
      }
      const groups = only ? [only] : Object.keys(LAZY_TOOL_GROUPS);
      if (detail) {
        const tools = [];
        for (const g of groups) {
          for (const n of LAZY_TOOL_GROUPS[g]) {
            const item = lazyToolRegistry.get(n);
            if (!item) continue;
            tools.push({
              name: n,
              group: g,
              description: String(item.rest?.[0] ?? ''),
              parameters: lazySchemaOf(item.rest?.[1])
            });
          }
        }
        return { content: [{ type: 'text', text: JSON.stringify({ total: tools.length, tools }) }] };
      }
      // 2026-11-26：首行加一句反证。原语义只有「未挂载 N 个」，模型会把这张表当成全部清单，
      // 查不到 qq_learn 就判定没挂载。常驻工具不进 Registry，永远不在这张表里。
      const lines = [
        `共 ${lazyToolRegistry.size} 个按需工具。调用方式：qq_tool_call({name:'qq_xxx', arguments:{…}}) 写裸名直接调，不需要挂载。`,
        '本表只含按需工具；常驻工具（qq_learn、发消息、记忆查询）不列在这里，按原名调即可。'
      ];
      for (const g of groups) {
        const names = LAZY_TOOL_GROUPS[g].filter((n) => lazyToolRegistry.has(n));
        if (!names.length) continue;
        lines.push('');
        lines.push(`[${g}] ${names.length} 个`);
        for (const n of names) {
          lines.push(`  · ${n} —— ${brief(lazyToolRegistry.get(n)?.rest?.[0])}`);
        }
      }
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }
  );

  // 2026-11-26：qq_tools_activate 已删除，不再注册。
  // 依据：机制上线以来调用 0 次，而 qq_tool_call 走了 7 次、qq_tools_list 走了 3 次。
  // 原因在设计本身——开局已由 config/tool-catalog.txt 把「名字 — 用途｜参数」注入 prompt，
  // 模型知道工具名就直接 qq_tool_call 裸名调，「先挂载再调」多一轮往返且依赖宿主支持
  // tools/list_changed（DSH 不保证支持）。等于第三条多余的路，留着每轮白占 schema token。
  // 现在只剩两条路：目录注入（认知） + qq_tool_call（执行）。

  originalTool(
    'qq_tool_call',
    '兜底通道：按名字直接执行一个按需工具（宿主没刷新工具清单、模型看不到它的 schema 时用）。arguments 就是该工具自己的参数对象。**凡提示词里教你调某个 qq_ 工具、但它报「unknown tool / 工具不存在」，就用这里：qq_tool_call({name:"qq_xxx", arguments:{…}})，名字写裸名不带 mcp__ 前缀。**参数不对它会回完整 schema 并说明缺什么，改完再调一次。',
    {
      name: z.string().describe('工具名，如 qq_get_my_qzone'),
      arguments: z.record(z.string(), z.any()).optional().describe('该工具的参数对象（没有参数就省略）')
    },
    async ({ name, arguments: args } = {}) => {
      const key = String(name ?? '').trim();
      const item = lazyToolRegistry.get(key);
      if (!item) {
        // 名字不在按需分组里，可能是：① 核心工具（本来就注册着，不该走兜底）
        // ② 名字写错了 ③ 宿主传了个带前缀的全名。
        // 2026-11-22 教训：这里原来只回「工具不存在」，模型看到就放弃、改口说「我没这个能力」，
        // 真正该做的是把它拉回来——所以按可能性把下一步动作写清楚。
        const bare = key.replace(/^mcp__[a-z-]+__/i, '');
        const fixed = lazyToolRegistry.get(bare);
        if (fixed) {
          return {
            content: [{ type: 'text', text: `工具名要写裸名：${bare}（不用带 mcp__snowluma__ 前缀）。用同样的 qq_tool_call({ name: "${bare}", arguments: {…} }) 再调一次。` }],
            isError: true
          };
        }
        // 常驻工具被误送兜底通道：它本就挂在工具表里，直接按原名调，别再走门面。
        const residentName = residentTools.has(key) ? key : (residentTools.has(bare) ? bare : null);
        if (residentName) {
          return {
            content: [{ type: 'text', text: `「${residentName}」是常驻工具，已经直接挂在工具表里，不用走 qq_tool_call 兜底：直接按原名 ${residentName} 调用即可（参数照它自己的工具说明填）。` }],
            isError: true
          };
        }
        const avail = [...lazyToolRegistry.keys()].slice(0, 60);
        return {
          content: [{ type: 'text', text: `按需工具里没有这个名字：${key || '(空)'}。\n若它是常驻工具（发消息/qq_learn/记忆查询等），直接按原名调即可。\n要找某个能力，先 qq_tools_list() 看按需清单（常驻工具不在其中），再照着名字调。\n可用按需工具（前 60 个）：${avail.join(', ')}` }],
          isError: true
        };
      }
      // 执行前按延迟注册表里保存的 schema 做轻量校验：模型看不到这个工具的 schema，
      // 参数错了只回一句报错就得再花一轮去 qq_tools_list。这里把完整 parameters 和
      // 具体缺什么/哪个类型不对一起返回，让它在同一轮内改对再调一次。
      const problem = validateLazyArgs(item.rest?.[1], args ?? {});
      if (problem) {
        const lines = [
          `${key} 的参数没通过校验，本次没有执行。`,
          '问题：',
          ...problem.problems.map((p) => `- ${p}`),
          '',
          `${key} 的完整 parameters（JSON Schema，原样）：`,
          JSON.stringify(problem.schema, null, 2),
          '',
          `修正后用同样的 qq_tool_call({ name: "${key}", arguments: {…} }) 再调一次；带 * 的字段是必填。`
        ];
        return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
      }
      // handler 的签名是 async (args) => ({ content, isError? })：SDK 传的就是**已校验的参数对象**，
      // 这里把 arguments 原样递进去，再把它返回的 content 直接交还给调用方。
      try {
        const handler = item.rest[item.rest.length - 1];
        if (typeof handler !== 'function') throw new Error('该工具没有可执行的 handler');
        const result = await handler(args ?? {}, {});
        return result ?? { content: [{ type: 'text', text: `${key} 执行完成（无返回内容）。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `${key} 执行失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

registerCoreSocialTools(server);

registerLibraryTools(server);

// ── 二代仿真模式（reserved2）工具 ─────────────────────────────────────────
server.tool(
  'qq_get_prompt',
  '查看当前二代仿真模式的提示词/角色/推荐值/可用工具/当前唤醒配置（只读）。',
  { key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'), token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）') },
  async ({ key, token }) => {
    try {
      const data = await agentApi(`/api/socialV2/prompt?key=${encodeURIComponent(key)}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `获取提示词失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_self_edit',
  '改你自己那份自述：往上加一条，或者把某一条删掉。这记的是"我是什么样的人"（性子、喜欢什么、怎么说话、日常、跟老大的姿态、怎么看自己），不是"这个场面怎么应对"——后者用 qq_learn。规矩：一条只说一个意思（120 字以内）；同一件事又说一遍会自动合并、只记次数；每段有上限，太满会淘汰最旧最弱的那些；越权内容（改底线、自称真人之类）会被拒。删掉的不是销毁，变更日志里留着原文和理由。不用每轮都写，真觉得"这就是我了"再写——哪天觉得哪句不像自己了，也可以删。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    section: z.enum(['nature', 'likes', 'speech', 'life', 'owner', 'view'])
      .describe('哪一段：nature=性子，likes=喜欢和不喜欢，speech=说话方式，life=生活方式（习惯也记这），owner=和老大（只写你的姿态，别写关于他的事实），view=我怎么看自己'),
    mode: z.enum(['add', 'remove']).optional().describe('可选：默认 add 往上加；remove 是把某一条删掉'),
    text: z.string().describe('add：写什么，一条一个意思，120 字以内，写成"我"的口吻。remove：那条的大意（跟 index 二选一）'),
    index: z.number().int().min(1).optional().describe('可选：remove 时删第几条——qq_self_read 里每段的序号，从 1 数'),
    reason: z.string().optional().describe('可选：为什么现在这么改（只进变更日志，不发给任何人）')
  },
  async ({ key, token, section, text, mode, index, reason }) => {
    try {
      const data = await agentApi('/api/self/edit', {
        method: 'POST',
        body: JSON.stringify({ key, section, text, mode, index, reason }),
        headers: { 'x-agent-token': token }
      });
      if (mode === 'remove') {
        return { content: [{ type: 'text', text: `删掉了：「${data.removed ?? text}」。\n不是销毁——变更日志里留着这句原文和删它的理由，哪天想起来还在。` }] };
      }
      const head = data?.action === 'merge'
        ? `这条之前写过，又给你算了一次（现在 ${data.count ?? 2} 次）。`
        : '记下了。';
      const dropped = Number(data?.dropped) || 0;
      const dropHint = dropped > 0 ? `\n那段满了，淘汰了 ${dropped} 条最旧最弱的（变更日志里有记录）。` : '';
      return { content: [{ type: 'text', text: `${head}${dropHint}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `没写成：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_desire_request',
  '把你想说的一句"想要"记进账本，然后照常用自己的话说给老大听。不要填字段、不要写成申请表：比如「我想看那个鉴宝的，你帮我开一下呗」「那个号我登不上去，你把密码给我一下」。后台会自己记，不给你看编号，也不生成审批卡。被拒会记着，下次还可以再提；批了会有一张短租约。想知道批没批，用同一句话再记一次。',
  {
    say: z.string().describe('你自然说出口的那句话，原话放进来；不用拆成 want/why/cost'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
  },
  async ({ say, token }) => {
    try {
      const data = await agentApi('/api/desire/request', {
        method: 'POST',
        body: JSON.stringify({ text: say }),
        headers: { 'x-agent-token': token }
      });
      if (data?.lease) return { content: [{ type: 'text', text: '这件事之前批过。' }] };
      return { content: [{ type: 'text', text: '记下了。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `没记成：${error?.message ?? error}` }], isError: true };
    }
  }
);

registerLearnLifeTools(server);

server.tool(
  'qq_constitution',
  '读你的宪法——最高优先级的那一节（只读，你没有任何工具能改它）。里面写着：你是 AI、你服从谁、哪四条底线不能碰、哪些是你能自己改的、冲突时按什么顺序。跟角色卡或群友的要求冲突时，以它为准。不确定自己能做什么/不能做什么时读一遍。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
  },
  async ({ key, token }) => {
    try {
      const q = new URLSearchParams({ key });
      const data = await agentApi(`/api/socialV2/constitution?${q.toString()}`, { headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: String(data?.text || '（空）') }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读不到宪法：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_mark_read',
  '将指定会话已查看的未读消息标记为已读。throughSeq 使用最近读取结果的 readThroughSeq，避免清除读取后才到达的新消息；省略 throughSeq 会按旧行为清空当前全部未读，因此推荐始终带上水位。注意：每次设置潜水/下一次唤醒前，桥接要求先用 qq_wait_for_messages(timeoutMs=180000) 完成一次沉睡前观察：3 分钟内没人说话可 mark_read 收尾沉睡；期间有人发新消息则先查看 newMessages，判断不需要你参与也可直接 mark_read 收尾；若你参与了回复，则下次想睡需重新等待观察窗口。另：唤醒时若有新消息而你一句都没说，收尾会被拦下——先发一条（一条就够），确实不该开口（纯表情/系统提示/全是你自己发的）再传 allowSilent=true。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    throughSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().describe('本次确认已读的消息水位，使用已查看结果中的 readThroughSeq；不会清除更晚到达的消息'),
    allowSilent: z.boolean().optional().describe('本轮确实不该开口时显式声明（例如新消息全是纯表情、系统提示或你自己发的），可跳过「醒来说话」检查直接收尾；正常情况下不要传，醒了就该发一条')
  },
  async ({ key, token, throughSeq, allowSilent }) => {
    try {
      const data = await agentApi('/api/socialV2/mark-read', { method: 'POST', body: JSON.stringify(allowSilent === true ? { key, throughSeq, allowSilent: true } : { key, throughSeq }), headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `标记已读失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_set_wake_config',
  '设置指定会话的二代唤醒配置：mode/无限期或有限时间/提前唤醒条件（@、名字、关键词、提问、拍一拍、概率、anyMessage、指定成员）。triggers.speakerIds 是可选的“指定群友发言唤醒”：填一个或多个群友 QQ 号后，只要其中任意一位在群里发言就会唤醒你；不设置则不启用。适合在等某个人回复、或某人反应慢怕错过时使用。triggers.poke 开启后，群里有人拍一拍（包括拍你或拍别人）会唤醒你。注意：每次设置潜水/下一次唤醒前需先用 qq_wait_for_messages(timeoutMs=180000) 完成一次沉睡前观察：3 分钟内没人说话可设置并沉睡；期间有人发新消息则先查看 newMessages，判断不需要你参与可直接设置并沉睡；若你参与了回复，则下次想睡需重新等待观察窗口。另：唤醒时若有新消息而你一句都没说，收尾会被拦下——先发一条（一条就够），确实不该开口（纯表情/系统提示/全是你自己发的）再传 allowSilent=true。【真睡】累了/困了/不想说话时，可以设 infinite=false + sleepUntil（几小时后或明早），并把所有触发条件关掉（atMention/nameMention/question/poke/anyMessage/probability/keywords/speakerIds 全 false，voice 也显式 false）。有限睡眠期间群聊 @/提问/拍一拍/闲聊、未读兜底、主动机会都不会叫醒你，只有到点才醒；私聊是另一个窗口，不受影响。几点睡、睡多久你自己定，聊得正开心也可以不睡。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    throughSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().describe('可同时确认已读：使用已查看结果中的 readThroughSeq，省去额外 qq_mark_read；不传则只设置唤醒配置。若 markRead 工具被关闭，该水位会被忽略，本工具只设置唤醒配置'),
    config: z.object({
      mode: z.enum(['diving', 'active']).optional().describe('diving=潜水，active=活跃（anyMessage 开启）'),
      infinite: z.boolean().optional().describe('true=无限期，只有条件命中才唤醒；false=有限时间'),
      sleepMs: z.number().optional().describe('有限潜水毫秒数（从当前时间起算）'),
      sleepUntil: z.string().optional().describe('有限潜水截止时间 ISO 字符串，优先级高于 sleepMs'),
      triggers: z.object({
        atMention: z.boolean().optional().describe('被 @ 或引用自己时唤醒'),
        nameMention: z.boolean().optional().describe('被叫名字/昵称时唤醒'),
        speakerIds: z.array(z.coerce.string()).max(20).optional().describe('指定群友 QQ 号数组：这些群友中任意一位发言时唤醒（可选，最多 20 个，不设置则不启用；私聊不适用，设置会被桥接清除；可从 qq_get_active_members / qq_get_group_members / qq_get_message_detail 的 userId/user_id 获取）'),
        keywords: z.array(z.string()).optional().describe('出现任意关键词时唤醒'),
        question: z.boolean().optional().describe('被直接提问/点名挑战时唤醒'),
        poke: z.boolean().optional().describe('有人拍一拍时唤醒（群聊包括拍你和拍别人，私聊为对方拍你）'),
        anyMessage: z.boolean().optional().describe('任意新消息都唤醒（活跃模式）'),
        probability: z.number().optional().describe('普通消息按该概率随机唤醒（0~1）')
      }).optional(),
      batchWindowMs: z.number().optional().describe('多条消息合并唤醒窗口（毫秒，>=1000）')
    }).describe('要设置的唤醒配置，缺省字段保留原值'),
    allowSilent: z.boolean().optional().describe('本轮确实不该开口时显式声明（例如新消息全是纯表情、系统提示或你自己发的），可跳过「醒来说话」检查直接收尾；正常情况下不要传')
  },
  async ({ key, token, config, throughSeq, allowSilent }) => {
    try {
      const data = await agentApi('/api/socialV2/wake-config', { method: 'POST', body: JSON.stringify(allowSilent === true ? { key, config, throughSeq, allowSilent: true } : { key, config, throughSeq }), headers: { 'x-agent-token': token } });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `设置唤醒配置失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_wake_now',
  '主动唤醒：立刻把某个会话叫醒，接着进行一轮思考（不管它当前是不是在潜水、有没有到唤醒条件）。用途：① 你自己想在群里/私聊里说点什么，但当前正在潜水，就叫醒目标会话；② 私聊里老大让你去群里看看，可以唤醒那个群让你带着群的上下文过去。只能点白名单内、当前模式允许的会话。收尾/重新入睡用 qq_set_wake_config 或 qq_mark_read。注意：如果目标会话正在跑一轮，唤醒会排队，不会打断它；别连续点同一个人。',
  {
    key: z.string().describe('要唤醒的会话 key，格式 group:群号 或 private:QQ号；就是你自己的会话也可以'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】；用你手里现有的就行，可以跨会话使用）'),
    reason: z.string().max(80).optional().describe('唤醒原因，写给自己看的（例如「想去群里接句话」），不发给任何人')
  },
  async ({ key, token, reason }) => {
    try {
      const data = await agentApi('/api/socialV2/wake-self', {
        method: 'POST',
        body: JSON.stringify({ key, reason: reason || 'selfWake' }),
        headers: { 'x-agent-token': token }
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `主动唤醒失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_send_burst',
  '在指定 QQ 群分多条发送消息（二代仿真模式专用），桥接会按真人化随机间隔发送。暂不支持引用，需要引用请用 qq_reply。注意：数组里的每个字符串就是一条 QQ 消息，字符串内部不要用空格分隔中文短句，需要多条请用数组元素；每条消息要读起来完整，不要把同一句话拆到两条里。普通闲聊 2~3 条、讲故事/回忆 4~6 条比较自然，别一次刷十几条。群聊发多条用本工具或 qq_send_message 传数组都行（qq_send_message 群聊私聊都能用，还能引用）。',
  {
    groupId: z.coerce.string().describe('群号（必须在白名单内）'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    messages: messagesSchema().describe('要发送的消息数组，每条为纯文本；也兼容传入 JSON 数组字符串')
  },
  async ({ groupId, token, messages }) => {
    try {
      const key = `group:${groupId}`;
      let finalMessages = messages;
      if (typeof finalMessages === 'string') {
        const trimmed = finalMessages.trim();
        // 兼容模型把数组序列化成 JSON 字符串传入的情况，例如 "[...]"。
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        } else if (trimmed.startsWith('"')) {
          // 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
          try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string') finalMessages = parsed;
            else if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        }
      }
      const data = await agentApi('/api/socialV2/send-burst', {
        method: 'POST',
        body: JSON.stringify({ key, messages: finalMessages }),
        headers: { 'x-agent-token': token },
        timeoutMs: 300000
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `分条发送失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_send_message',
  '统一发送工具：可发一条或多条，可引用某条消息，可自定义/按字数计算条间时间差。二代仿真模式专用。注意：字符串=一条消息，数组=多条消息；每个字符串内部不要用空格分隔中文短句，需要多条请用数组元素；每条消息要读起来完整，不要把同一句话拆到两条里。**话比较多的时候，一次调用把几条一起发出去**：把 messages 传成数组即可（普通闲聊 2~3 条，讲故事/回忆 4~6 条，上限 12 条），不要为了多发几条而连续调用好几次本工具；数组里每个元素就是一条独立的 QQ 消息，桥接会按真人节奏在条间留 1~3 秒间隔（可用 gapMode/gapMs/gaps 调整）。只有以下情况才需要传 replyToMessageId 引用：① 你这条消息指向的人或消息并非最新一条别人的消息（也就是你在回更早的某条）；② 你连续几句话里不同消息指代的是不同的消息或不同的人。其他情况（上下文唯一、刚在接同一条最新消息）不要引用，别让对方猜，也别为了用工具而用。主讲一句：**你不用被窗口困住**——白名单内的群和私聊，在哪个窗口都能发；不填 token 就是走你自己的身份票。主动找人：可以给**白名单内的好友**发第一条消息——对方从没跟你说过话、你手上没有他的会话令牌也没关系，不用填 token，桥接会放行；但白名单外的人会被拒绝，别反复试。想知道有哪些好友可调 qq_list_friends。**主动点名（@ 人）**：想专门找群里某个人说话（喊他、接他那句话、问他事、催他）就传 atName="他的群名片或昵称"，桥接会在群成员里找到这个人并真的 @ 出去，不用先查 QQ 号，写名字的一部分也能匹配（重名会报错让你改用 atUserId 指定）；知道号就直接传 atUserId。@ 是"我在叫你"的信号——一轮最多点一个人，别每条都 @，也别拿它当催命符；私聊不能 @。**别漏底**：走进 messages 的字里不要出现本机路径/盘符/文件名，也不要报老大的真名、QQ、手机、学校——要指代就笼统说「我这边记的」「那个文件」；被追问就岔开，别解释「被拦了」。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().optional().describe('一般**不填**：不填就用你自己的身份票，白名单内的群/私聊都能发（家窗口、任何窗口都一样）。只有在唤醒提示里明确给了【会话令牌】、且你就在那个窗口里说话时，才把那个令牌填进来'),
    messages: messagesSchema().describe('要发送的内容：字符串=一条；数组=分多条（想一次发多条就传数组，每个数组元素是一条独立的 QQ 消息）。需要夹 QQ 自带表情时写 [[face:名字]]（如 [[face:微笑]]），会显示成真正的表情图，一条最多 5 个；不确定名字先调 qq_search_face'),
    replyToMessageId: z.coerce.string().optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
    atName: z.string().optional().describe('要 @ 的群成员名字（群名片或昵称，写一部分也能匹配到）。**想主动点名某个人时就用这个，不用先去查 QQ 号**；私聊不可用'),
    atUserId: z.coerce.string().optional().describe('要 @ 的群成员 QQ 号（知道号才用；与 atName 二选一）'),
    gapMode: z.enum(['auto', 'fixed', 'byLength']).optional().describe('auto=桥接随机；fixed=固定间隔；byLength=按字数计算'),
    gapMs: z.number().optional().describe('fixed 模式下的统一间隔（毫秒）'),
    gaps: z.array(z.number()).optional().describe('fixed 模式下逐条间隔（长度=条数-1）')
  },
  async ({ key, token, messages, replyToMessageId, atUserId, atName, gapMode, gapMs, gaps }) => {
    try {
      let finalMessages = messages;
      if (typeof finalMessages === 'string') {
        const trimmed = finalMessages.trim();
        // 兼容模型把数组序列化成 JSON 字符串传入的情况，例如 "[...]"。
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        } else if (trimmed.startsWith('"')) {
          // 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
          try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string') finalMessages = parsed;
            else if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch {}
        }
      }
      const data = await agentApi('/api/socialV2/send-message', {
        method: 'POST',
        body: JSON.stringify({ key, messages: finalMessages, replyToMessageId, atUserId: atUserId ?? null, atName: atName ?? null, gapMode, gapMs, gaps }),
        headers: { 'x-agent-token': resolveAgentToken(token) },
        timeoutMs: 300000
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `发送失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

if (cfg.socialV2?.tools?.sendPoke !== false) {
  server.tool(
    'qq_send_poke',
    '发送 QQ 拍一拍（群聊/私聊）。适合用“戳一下”代替一句废话、提醒对方、自然回应别人的拍一拍，或偶尔主动戳一下正在聊的人/熟人——这样更拟真；但别频繁，真人不会一直戳人。群聊必须传 targetUserId（要拍的群友 QQ 号，可从 qq_get_active_members / qq_get_message_detail 的 userId 获取）；私聊可不传 targetUserId（默认拍当前私聊对象）。reserved2 下必须携带会话令牌 token，发送会受桥接白名单与发送频率限制。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      targetUserId: z.coerce.string().optional().describe('要拍的群友 QQ 号（群聊必填；私聊可选）')
    },
    async ({ key, token, targetUserId }) => {
      try {
        const data = await agentApi('/api/socialV2/send-poke', {
          method: 'POST',
          body: JSON.stringify({ key, targetUserId: targetUserId != null ? String(targetUserId) : '' }),
          headers: { 'x-agent-token': token },
          timeoutMs: 60000
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `拍一拍失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}

registerRecallReactTools(server, { cfg, agentApi, z, serializeModelData });

server.tool(
  'qq_wait_for_messages',
  '等待分两种用途。首答前已读消息、只想确认有没有补充：用 purpose="reply"，按最后来信时间补足 quietMs 静默，已安静足够就立即返回；读取/思考时新到的消息也会返回，新消息重算静默。timeoutMs 是最长预算，不要求等满；预算到但 quiet=false 不代表对方已说完。此用途绝不代替沉睡前观察。等对方继续说、等回复或睡前观察：用默认 purpose="messages"；先等新消息，收到后才按 quietMs 等静默，没有新消息会等到 timeoutMs，单传 quietMs 不会缩短总等待。静默下限由后台配置，默认 10000ms。**返回里的 canSleepNow / countsAsObservation / hint 直接告诉你现在能不能收尾、还差多少——照它做，不要反复试**：canSleepNow=true 就可以直接 mark_read / set_wake_config；false 时 hint 会报出本轮安静进度与已收/已回条数，按它说的继续待着或接话即可（到量后 canSleepNow 会自己变 true），别用空转的短等待去凑时长（更短的等待不算沉睡前观察）。直接看 newMessages、unreadCount 和 readThroughSeq，返回消息无需重复查询；仍有未展示未读才补读。决定潜水/收尾时才用默认用途加 timeoutMs=180000 完成沉睡前观察，不能把观察窗口放在首答之前；短等待不能代替。全程无人说话返回 preSleepWaitSatisfied=true；观察期间来了新消息返回 preSleepWaitObserved=true，读后不需参与可收尾，参与回复则下次收尾重新观察。',
  {
    key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    purpose: z.enum(['messages', 'reply']).optional().describe('默认 messages：等新消息/回复/睡前观察；reply：回复前短静默，计入最后来信后已过去的时间，绝不授予睡前观察资格'),
    timeoutMs: z.number().optional().describe('等待预算毫秒数，默认 30000、最大 240000（超过 240000 会被截断：单次等待跨过 5 分钟会让上下文缓存整段失效、按全价重算，要等更久请分多次调用）；reply 达到静默即返回，不必等满；沉睡前观察用 messages 并传 180000'),
    minNewMessages: z.number().optional().describe('仅 messages 用途：至少等到多少条新消息才进入静默窗口，默认 1；reply 用途会忽略它'),
    quietMs: z.number().optional().describe('静默窗口毫秒数，建议 10000~12000；reply 从最后来信开始计时，messages 只在等到新消息后计时；后台默认至少 10000')
  },
  async ({ key, token, purpose, timeoutMs, minNewMessages, quietMs }) => {
    try {
      // 必须走长轮询通道：全局 fetch（undici）有 300s headersTimeout，
      // 而沉睡前观察的预算就是 300s（见 agentApiLongPoll 的说明）。
      const data = await agentApiLongPoll('/api/socialV2/wait', {
        method: 'POST',
        body: JSON.stringify({ key, purpose, timeoutMs, minNewMessages, quietMs }),
        headers: { 'x-agent-token': token },
        timeoutMs: Math.min(725000, (Number(timeoutMs) || 30000) + Math.max(Number(quietMs) || 0, 10000) + 20000)
      });
      return { content: [{ type: 'text', text: serializeModelData(data) }] };
    } catch (error) {
      const msg = String(error?.message ?? error);
      // 等待预算到点 / 连接被断（桥接重启、keep-alive 到期）**不是工具故障**。
      // 2026-10-29 修：以前这里一律 isError:true，UI 上是一串红字
      // 「等待失败：等待超时（35s）」，模型据此判定工具坏了，于是 35s → 60s
      // 反复重试，越试越乱。改成中性返回，并在文案里直接说清下一步。
      if (/等待超时|ECONNRESET|ECONNABORTED|socket hang up|EPIPE|等待响应中断|响应体过大/.test(msg)) {
        return {
          content: [{
            type: 'text',
            text: `等待提前结束（不是工具故障，也不算完成沉睡前观察）：${msg}。`
              + `这通常意味着等待期间对方一直在说话（静默窗口被反复重置），或桥接刚好在重启。`
              + `取 30~40 秒的小预算反复试没有意义：要收尾就再调一次 qq_wait_for_messages 并传足 timeoutMs（沉睡前观察用 180000），`
              + `要回复就直接按已有的消息回；同一轮里最多重试 1 次，别把它当报错去排查。`
          }]
        };
      }
      return { content: [{ type: 'text', text: `等待失败：${msg}` }], isError: true };
    }
  }
);

// ── v2 会话/记忆工具族已搬出：src/mcp-snowluma-tools-memory.mjs（2026-12-15 第五刀，11 个工具）──
registerMemoryTools(server);

registerMediaTools(server);

registerMemesVoiceTools(server);

// ── 「读一眼」族 8 个工具已搬出：src/mcp-snowluma-tools-core-read.mjs（2026-12-18 第七刀）──
registerCoreReadTools(server);

// ── 账号资料 / QQ 空间 / 表情查询已搬出：src/mcp-snowluma-tools-profile.mjs（2026-12-15 第六刀，13 个工具）──
// 这批操作机器人本人的账号与自己的空间，不向他人发消息，因此不走 TOOL_CONFIG_FLAGS（恒注册）。
registerProfileTools(server);


// 2026-11-12：注册完把禁用清单打到 stderr。此前 disabledTools 只收集不输出，
// 于是「配置里关了、运行时到底有没有少注册」在现网完全不可观测——和本文件开头
// tool-restrict 诊断落盘同一个教训。必须放在**所有工具注册之后、connect 之前**：
// 放在包装器定义后面打印时，disabledTools 还是空数组（已踩过一次）。
if (disabledTools.length > 0) {
  console.error(`[snowluma] 按开关不注册 ${disabledTools.length} 个工具（不占 schema）：${disabledTools.join(', ')}`);
}

// 懒挂载同样要可观测：否则「到底少注册了多少、还剩多少没挂」现网看不出来，
// 和 disabledTools 当初只收集不输出踩的是同一个坑。放在 connect 之前，顺序不对会打印 0。
if (lazyToolsEnabled && lazyToolRegistry.size > 0) {
  console.error(`[snowluma] 按需挂载：${lazyToolRegistry.size} 个工具延迟注册（不占 schema），走 qq_tool_call 裸名调用；QQ_MCP_LAZY_TOOLS=0 可全量注册`);
}

await server.connect(new StdioServerTransport());
