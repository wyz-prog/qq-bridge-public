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

import { cfg, agentApi } from './mcp-snowluma-core.mjs';
import { registerMemoryTools } from './mcp-snowluma-tools-memory.mjs';
import { registerProfileTools } from './mcp-snowluma-tools-profile.mjs';
import { registerCoreReadTools } from './mcp-snowluma-tools-core-read.mjs';
import { registerLearnLifeTools } from './mcp-snowluma-tools-learn-life.mjs';
import { registerV2Tools } from './mcp-snowluma-tools-v2.mjs';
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

// ── 退役名单（2026-12-26）：工具已由 DSH 内部插件 her-qq-tools 接管，MCP 侧不再注册 ──
// 为什么不用 cfg.socialV2.tools.* 那几个开关：那些开关同时把 HTTP 路由也关掉
// （见 console-routes-social-prompt.js 的 v2ToolEnabled 判断），而内部插件的 handler
// 走的正是同一批 HTTP 路由，一并关掉会把新工具也打死。
// 所以这里只掐「注册到工具表」这一步：路由、处理器、白名单一行不动。
// 回滚：把名字从这个环境变量里删掉、重启 DSH，MCP 侧立刻恢复。
const RETIRED_TOOLS = new Set(
  String(process.env.QQ_MCP_RETIRED ?? '').split(',').map((s) => s.trim()).filter(Boolean)
);
const retiredRegistered = [];
// 名单里退役的工具：记一笔并返回 true 表示不注册；懒包装与门面常驻包装共用这道判断，
// 日后改退役行为（加日志/改计数口径）只动这一处，不会漏一处重现「名单里有却照样注册」。
const retireIfListed = (name) => {
  if (!RETIRED_TOOLS.has(name)) return false;
  retiredRegistered.push(name);
  return true;
};

{
  const originalTool = server.tool.bind(server);
  server.tool = (name, ...rest) => {
    if (retireIfListed(name)) return undefined;
    const group = lazyToolsEnabled ? LAZY_GROUP_OF.get(name) : undefined;
    if (group && !CORE_EXTENSION_TOOLS.has(name)) {
      lazyToolRegistry.set(name, { group, rest });
      return undefined;
    }
    residentTools.add(name);
    return originalTool(name, ...rest);
  };

  // 门面 qq_tool_call / qq_tools_list 直接用 originalTool 注册，为的是绕开懒挂载（它们必须常驻）。
  // 但那样也就绕过了上面这道退役拦截：2026-12-26 把两个门面加进 QQ_MCP_RETIRED 后实测它们照样
  // 注册（MCP 侧还剩 2 个），因为整个文件里只有它们走 originalTool。这里补同一道判断，
  // 让「名单里有就真不注册」对所有工具都成立。
  const residentTool = (name, ...rest) => {
    if (retireIfListed(name)) return undefined;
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

  residentTool(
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

  residentTool(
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
registerV2Tools(server);


registerLearnLifeTools(server);

registerRecallReactTools(server, { cfg, agentApi, z, serializeModelData });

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

// 退役名单同样要可观测：否则「说退役了、其实还在注册」现网看不出来。
if (retiredRegistered.length > 0) {
  console.error(`[snowluma] 已退役 ${retiredRegistered.length} 个工具（改由内部插件提供，MCP 侧不再注册）：${retiredRegistered.join(', ')}`);
}
const notHit = [...RETIRED_TOOLS].filter((n) => !retiredRegistered.includes(n));
if (notHit.length > 0) {
  console.error(`[snowluma] 退役名单里这 ${notHit.length} 个没被注册到（名字写错或已不在此服务端）：${notHit.join(', ')}`);
}

// 懒挂载同样要可观测：否则「到底少注册了多少、还剩多少没挂」现网看不出来，
// 和 disabledTools 当初只收集不输出踩的是同一个坑。放在 connect 之前，顺序不对会打印 0。
if (lazyToolsEnabled && lazyToolRegistry.size > 0) {
  console.error(`[snowluma] 按需挂载：${lazyToolRegistry.size} 个工具延迟注册（不占 schema），走 qq_tool_call 裸名调用；QQ_MCP_LAZY_TOOLS=0 可全量注册`);
}

await server.connect(new StdioServerTransport());
