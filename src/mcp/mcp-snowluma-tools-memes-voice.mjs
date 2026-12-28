// 本地表情库 / 品味 / 语音 / 自我形象 / 合并转发 —— 14 个工具（2026-12-15 第七刀从 mcp-snowluma-safe.js 整段搬出）。
//
// 这 14 个工具全在条件块里（memes/taste/voice/sticker 各自 enabled + tools 双层开关），依赖的都是 agentApi 与本地表情库路径，与收发消息主链路零耦合；条件块整段带着走，模块内 cfg 可用
//
// 边界体检：段内 0 个顶层定义、0 个条件注册块，只用 server 与下列 import —— 所以能整块搬，
// 不需要连带任何辅助函数。判据脚本 D:/agent-data/scan-deps.mjs（切前必跑，漏一个依赖
// 在 MCP 启动时不报错，只有真调用那个工具时才炸）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { z } from 'zod';

import { cfg, errorText, agentApi } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';

export function registerMemesVoiceTools(server) {
  // ── 本地表情库（assets/memes，AstrBot Meme Pack 规范）──────────────────────
  // 与 qq_list_stickers / qq_send_sticker（QQ 收藏表情）是两套独立资源：
  // 本库文件直接发字节，不占收藏夹上限、不消耗生图额度、毫秒级。
  if (cfg.socialV2?.memes?.enabled !== false && cfg.socialV2?.tools?.listMemes !== false) {
    server.tool(
      'qq_list_memes',
      '查看本地表情库。库里的表情按情绪分类整理，文件名本身就是含义（如「点赞」「无语」「带薪拉屎(困难模式)」）。不带 category/query 时返回分类摘要与各分类数量；带上则返回具体可发的表情（含 memeId）。这个库和 QQ 收藏表情（qq_list_stickers）是两套资源：本库用 qq_send_meme 直接发，不占收藏夹、无收藏上限、无生图限频，优先用它。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        category: z.string().optional().describe('英文分类名：happy / angry / sad / confused / surprised / shy / sleep / affection / food / money / greeting / work / entertainment / teasing / reply'),
        query: z.string().optional().describe('想要的具体含义关键词，如「无语」「点赞」「庆祝」「带薪拉屎」「冒泡」'),
        limit: z.number().int().min(1).max(100).optional().describe('最多返回多少条，默认 30')
      },
      async ({ key, token, category, query, limit }) => {
        try {
          const q = new URLSearchParams({ key });
          if (category) q.set('category', category);
          if (query) q.set('query', query);
          if (limit) q.set('limit', String(limit));
          const data = await agentApi(`/api/socialV2/memes?${q.toString()}`, { headers: { 'x-agent-token': token }, timeoutMs: 20000 });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `查询本地表情库失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.memes?.enabled !== false && cfg.socialV2?.tools?.sendMeme !== false) {
    server.tool(
      'qq_send_meme',
      '在指定会话发一张本地表情库里的表情，可以顺带先说一句话。三种挑图方式：① 只传 category（推荐）—— 按情绪分类挑，效率最高；② category + query（query 填具体含义，如「无语」「点赞」，中文口语词有别名映射）；③ 传 memeId（来自 qq_list_memes，最准）。**text 参数（2026-10-25 新增）**：想「说一句 + 补一张」时，把这句话放进 text，桥接会先发文字、紧接着发这张表情（两条独立气泡，像真人连发）——不用再单独调 qq_send_message，一次调用搞定。只发表情就省掉 text。注意：① 语气要匹配，严肃/敏感话题别发；② 同一分类会随机挑，不会每次都同一张；③ 返回里会说明实际发了哪张；④ 失败（如图片过大）会明确告知，别假装发了。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        memeId: z.string().optional().describe('表情 ID（来自 qq_list_memes 或唤醒提示里列出的 memeId）；不传则按 category + query 自动挑'),
        category: z.string().optional().describe('英文分类名，如 happy / teasing / confused / sleepy 等（不传 memeId 时用）'),
        query: z.string().optional().describe('想要的具体含义关键词，如「无语」「点赞」「冒泡」（不传 memeId 时用）'),
        text: z.string().optional().describe('可选：要在表情之前说的一句话。传了它，桥接先发这句文字、再发这张表情，一条回复一次调用完成；不传就只发表情。'),
        replyToMessageId: z.coerce.string().optional().describe('要引用/回复的消息 id（非零整数，可为负数，可选）')
      },
      async ({ key, token, memeId, category, query, text, replyToMessageId }) => {
        try {
          let targetId = memeId ? String(memeId) : '';
          let pickedNote = '';
          if (!targetId) {
            // pick=1 让服务端随机挑一张（避开最近发过的），比取列表第一条更自然。
            const q = new URLSearchParams({ key, pick: '1' });
            if (category) q.set('category', category);
            if (query) q.set('query', query);
            const found = await agentApi(`/api/socialV2/memes?${q.toString()}`, { headers: { 'x-agent-token': token }, timeoutMs: 20000 });
            const first = found?.picked || (Array.isArray(found?.memes) ? found.memes[0] : null);
            if (!first) {
              return { content: [{ type: 'text', text: `表情库里没有匹配「${category || ''}${query ? '/' + query : ''}」的表情，请换关键词，或用 qq_list_memes 看有哪些分类。` }], isError: true };
            }
            targetId = String(first.id);
            pickedNote = `（自动挑选：${first.category}/${first.label}）`;
          }
          const data = await agentApi('/api/socialV2/send-meme', {
            method: 'POST',
            body: JSON.stringify({ key, memeId: targetId, replyToMessageId, ...(text ? { text } : {}) }),
            headers: { 'x-agent-token': token },
            timeoutMs: 60000
          });
          const sent = data?.meme;
          const info = sent ? `已发出表情：${sent.category}/${sent.label}${pickedNote}${data?.text ? '（文字已先发出）' : ''}` : `已发出表情${pickedNote}`;
          return { content: [{ type: 'text', text: `${info}\n${serializeModelData(data)}` }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `发表情失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.memes?.enabled !== false && cfg.socialV2?.tools?.saveMeme !== false) {
    server.tool(
      'qq_save_meme',
      '把聊天里看到的一张图片/表情收进**本地表情库**，以后 qq_send_meme 就能反复发。和 qq_collect_sticker 的区别：那个是把图塞进 QQ 收藏夹（有名额上限、还要依赖 QQ 侧同步）；这个是存进本地表情库（不占收藏名额、存完立刻能被检索到、可以自己命名和分类）。什么时候该用：看到特别好用、以后还会再用的表情（吐槽、无语、笑死、点赞这类通用情绪）才收；只为某个一次性梗、情绪很窄的别收，库会变脏。同一张图自动去重（按 SHA-256），重复收不会占空间。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        messageId: z.coerce.string().describe('图片/表情所在消息的 id（来自 qq_get_recent_messages / qq_get_unread_messages 的 id 或 seq）'),
        category: z.string().optional().describe('收进哪个英文分类，建议复用 qq_list_memes 里已有的分类名（如 happy / teasing / confused / sad）；不传则归到 collected'),
        label: z.string().optional().describe('给这张表情起的名字（中文、简短，以后按关键词找就靠它，如「小鲸鱼翻白眼」）；不传会自动生成'),
        note: z.string().optional().describe('可选：一句场景说明（如「被问到不想回答的问题时用」），会存进分类说明供以后参考')
      },
      async ({ key, token, messageId, category, label, note }) => {
        try {
          const data = await agentApi('/api/socialV2/save-meme', {
            method: 'POST',
            body: JSON.stringify({ key, messageId, category, label, note }),
            headers: { 'x-agent-token': token },
            timeoutMs: 60000
          });
          const m = data?.meme;
          const head = data?.duplicated ? '这张之前已经收过了，不用再收' : '已收进本地表情库';
          const detail = m ? `${m.category}/${m.label}（${(Number(m.bytes || 0) / 1024).toFixed(0)}KB）` : '';
          return { content: [{ type: 'text', text: `${head}${detail ? '：' + detail : ''}\n${serializeModelData(data)}` }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `收藏表情失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.memes?.enabled !== false && cfg.socialV2?.tools?.fetchMeme !== false) {
    server.tool(
      'qq_fetch_meme',
      '从网上下载一张图片/表情，收进**本地表情库**（之后 qq_send_meme 就能反复发）。这是「自己上网找表情」的落地接口：先用 web_search 搜（如「无语表情包 gif」），再把结果里**真实存在的**图片直链或表情包页面地址传进来。两种用法：① url 是 .gif/.png/.jpg/.webp 直链 → 直接下载；② url 是网页 → 服务端自动从页面里挑图（og:image 优先，其次 img 标签）并逐个尝试。注意：① **绝对不能编造 URL**，必须是 web_search / web_fetch 返回结果里出现过的真实地址，编的链接 100% 失败；② 不少站点有反爬/防盗链，失败就换一个来源，不要对同一个地址反复重试（有每分钟 6 次的限频）；③ 下载内容会校验魔数，伪装成图片的文件进不来；④ 单张 ≤8MB，超大 GIF 会失败，换小的；⑤ 收图和发表情是两件事，收完想发要另外调 qq_send_meme；⑥ 版权上只作私人聊天使用，别外传。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        url: z.string().describe('图片直链或表情包网页地址（必须是 web_search / web_fetch 结果里真实出现过的，禁止编造）'),
        category: z.string().optional().describe('收进哪个英文分类，建议复用 qq_list_memes 里已有的分类名（如 happy / teasing / confused / sad）；不传则归到 collected'),
        label: z.string().optional().describe('给这张表情起的名字（中文、简短，如「小鲸鱼翻白眼」）；不传会自动生成'),
        note: z.string().optional().describe('可选：一句场景说明，会存进分类说明供以后参考')
      },
      async ({ key, token, url, category, label, note }) => {
        try {
          const data = await agentApi('/api/socialV2/fetch-meme', {
            method: 'POST',
            body: JSON.stringify({ key, url, category, label, note }),
            headers: { 'x-agent-token': token },
            timeoutMs: 120000
          });
          const m = data?.meme;
          const head = data?.duplicated ? '这张之前已经收过了，不用再收' : '已从网上收进本地表情库';
          const detail = m ? `${m.category}/${m.label}（${(Number(m.bytes || 0) / 1024).toFixed(0)}KB）` : '';
          return { content: [{ type: 'text', text: `${head}${detail ? '：' + detail : ''}\n${serializeModelData(data)}` }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `网络取图失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  // ── 好恶（2026-10-27）──────────────────────────────────────────────────────
  //
  // 这三个工具的意义不在"功能"，在**性格**：一个人格如果只会接话，读起来就是客服。
  // 有明确的好恶、有对表情的品味、还会自己照着这个品味造东西，别人才会觉得"这是个人"。
  //
  // 工具描述刻意写得松（"真觉得有感觉才记"），不写配额：旧版表情策略写成配额
  // 就被读成任务清单（见 sticker-lib 的教训），这里不能再犯。
  if (cfg.socialV2?.taste?.enabled !== false && cfg.socialV2?.tools?.taste !== false) {
    server.tool(
      'qq_taste',
      '记录/查看你自己对某个东西的好恶。这是你的"口味账本"——喜欢吃什么、讨厌什么天气、看见猫就走不动路，都是你自己定的。\n'
      + '什么时候记：聊着聊着发现自己对某个东西有明确态度（不只是附和对方）就顺手记一条。不用每句都记，一天记个一两条才像自然长出来的口味。\n'
      + '不会自动记账：系统猜不出"我喜欢奶茶"，所以只有你写了才算数。\n'
      + 'action="record" 记一条（thing + sentiment + why）；"forget" 删掉一条（比如发现自己其实没那么喜欢了）；"list" 查自己都记过什么（含表情审美）。\n'
      + '注意：记下来之后聊到这个东西时，提示词里会提醒你原本的立场，所以别记自己都不信的——那会让你前后矛盾。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        action: z.enum(['record', 'forget', 'list']).optional().describe('默认 record（给了 thing 就记，没给就 list）'),
        thing: z.string().optional().describe('那个东西（20 字以内，具体一点：「香菜」而不是「食物」）'),
        sentiment: z.coerce.string().optional().describe('态度：数字 -1~1，或直接写「喜欢」「超喜欢」「有点喜欢」「不喜欢」「讨厌」「超讨厌」「一般」'),
        why: z.string().optional().describe('为什么（60 字以内，如「甜、有嚼劲」）。这个会跟着立场一起被记住'),
        kind: z.enum(['like', 'hate', 'neutral']).optional().describe('list 时筛选：只看喜欢的/只看讨厌的')
      },
      async ({ key, token, action, thing, sentiment, why, kind }) => {
        try {
          const data = await agentApi('/api/socialV2/taste', {
            method: 'POST',
            body: JSON.stringify({ key, action: action || (thing ? 'record' : 'list'), thing, sentiment, why, kind }),
            headers: { 'x-agent-token': token },
            timeoutMs: 20000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `口味账本操作失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.taste?.enabled !== false && cfg.socialV2?.tools?.memeTaste !== false) {
    server.tool(
      'qq_meme_taste',
      '管理你自己的表情审美：给库里的表情投票，或者写下你偏爱什么风格。\n'
      + 'action="rate"：对某张表情表态（memeId + verdict=like/dislike/neutral + why）。别乱投——你投的票会被统计成"我喜欢哪类表情"，并直接决定你以后自己造出来的表情长什么样。\n'
      + 'action="style"：用一句话写下你的审美（style 给中文自述、promptSuffix 给造图用的英文风格词），例如 style="喜欢大字压在图上、表情夸张、线条粗糙的那种"。这个会拼进你造图的 prompt。\n'
      + '什么时候用：翻 qq_list_memes 时看到特别对味/特别不对味的就投一票；攒够几次之后写一次 style，之后 qq_make_meme 就照这个来画。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        action: z.enum(['rate', 'style']).describe('rate=给表情投票，style=写自己的审美'),
        memeId: z.string().optional().describe('action=rate 时必填：表情 id（qq_list_memes 返回的 memeId）'),
        verdict: z.enum(['like', 'dislike', 'neutral']).optional().describe('action=rate 时必填'),
        why: z.string().optional().describe('为什么喜欢/讨厌（60 字内），会作为审美依据'),
        style: z.string().optional().describe('action=style 时：中文自述你的审美（300 字内）'),
        promptSuffix: z.string().optional().describe('action=style 时可选：英文风格词，会追加到造图 prompt（如 "bold text, flat colors, meme style"）')
      },
      async ({ key, token, action, memeId, verdict, why, style, promptSuffix }) => {
        try {
          const data = await agentApi('/api/socialV2/meme-taste', {
            method: 'POST',
            body: JSON.stringify({ key, action, memeId, verdict, why, style, promptSuffix }),
            headers: { 'x-agent-token': token },
            timeoutMs: 20000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `表情审美操作失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.memes?.enabled !== false && cfg.socialV2?.taste?.create?.enabled !== false && cfg.socialV2?.tools?.makeMeme !== false) {
    server.tool(
      'qq_make_meme',
      '自己造一张表情包：按你的审美画一张新图，直接收进你的表情库，以后能反复发。\n'
      + '和 qq_generate_image 的区别：那个是画图（画完发一次就没了）；这个是**造表情**——会按你写下的审美自动加风格词（避免画成精致插画）、自动入库、之后跟别的表情一样用 qq_send_meme 发。\n'
      + '想照库里某张的风格来：传 refMemeId（那张表情的 id），它会把那张当参考图学着画。\n'
      + '想在图里压一句话：传 caption（10 字内，如「无语」「好耶」）。\n'
      + '注意：① prompt 描述**画面**，别描述风格（风格软件会加）；② 限频与画图共用（每分钟 3 张、每 10 分钟 8 张），单日最多造十几张，别连着造；③ 造出来先自己看一眼，丑就重造，别把丑图发群里；④ 不要造低俗、针对群友或带真实人脸的图。\n'
      + '【异步】这个工具会立刻返回 queued，画图在后台跑（要几十秒）；返回后不要等、不要重复调用，继续聊天/回消息，画好或失败我会再唤醒你一次并给回执。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        prompt: z.string().describe('画面描述（600 字内）：谁、在做什么、什么表情。例如「一只蓝色小鲸鱼把头埋进水里，只露出眼睛，一脸不想上班」'),
        caption: z.string().optional().describe('可选：压在图上的文字（10 字内，中文）'),
        category: z.string().optional().describe('收进哪个英文分类（建议复用 qq_list_memes 里已有的，如 teasing/confused/happy）；不传归到 created'),
        label: z.string().optional().describe('给这张表情起的中文名（简短，以后按名字找）；不传自动生成'),
        refMemeId: z.string().optional().describe('可选：照这张库里表情的风格画（memeId，来自 qq_list_memes）'),
        size: z.enum(['1K', '2K', '3K', '4K']).optional().describe('清晰度，默认 1K（表情包 1K 就够）'),
        ratio: z.enum(['1:1', '3:4', '4:3', '16:9', '9:16']).optional().describe('宽高比，默认 1:1'),
        send: z.boolean().optional().describe('画完直接发到当前会话（默认 false：先自己看，满意再发）'),
        replyToMessageId: z.coerce.string().optional().describe('send=true 时可选：引用某条消息')
      },
      async ({ key, token, prompt, caption, category, label, refMemeId, size, ratio, send, replyToMessageId }) => {
        try {
          const data = await agentApi('/api/socialV2/make-meme', {
            method: 'POST',
            body: JSON.stringify({ key, prompt, caption, category, label, refMemeId, size, ratio, send: send === true, replyToMessageId }),
            headers: { 'x-agent-token': token },
            timeoutMs: 15000
          });
          if (data?.queued) {
            return { content: [{ type: 'text', text: `${data.message || '已经在后台造了，画好会再叫你一次。'}\n（这是异步任务：现在不要等、不要重复调用 qq_make_meme，继续聊你的；造好或失败我都会再唤醒你并给回执。）` }] };
          }
          const m = data?.saved;
          const head = m ? `造好了，已经进你的表情库：${m.category}/${m.label}` : '已经画好，但没入库（表情库可能关了）';
          return { content: [{ type: 'text', text: `${head}\n${serializeModelData(data)}` }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `造表情失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.voice?.enabled !== false && cfg.socialV2?.tools?.sendVoice !== false) {
    // 语音合成：文字直接变成语音条。只有 tts 开启时才注册，否则模型会看到并调用一个必然 403 的工具。
    if (cfg.socialV2?.voice?.tts?.enabled === true) {
      // 音色名要反映**实际生效的引擎**：切到 gptsovits 后还写微软的音色名，
      // 模型会照着说"我用的是小艺的声音"，等于主动穿帮。
      const ttsEngine = cfg.socialV2?.voice?.tts?.engine;
      const ttsVoice = ttsEngine === 'gptsovits'
        ? '本地微调声线'
        : (cfg.socialV2?.voice?.tts?.voice || '默认音色');
      const ttsMaxChars = Number(cfg.socialV2?.voice?.tts?.maxChars) > 0 ? Number(cfg.socialV2.voice.tts.maxChars) : 80;
      server.tool(
        'qq_speak',
        `开口说一句话：把你给的一段文字即时合成语音，作为 QQ 语音条发到指定会话（音色 ${ttsVoice}）。`
        + '适合：短句、撒娇、抱怨、道晚安、情绪比文字更浓的时候。'
        + '\n【语气】这句话想怎么说出来，用 emotion 指定，别让所有话一个调：'
        + 'happy=开心雀跃（好消息、被夸、邀约）、tender=温柔心疼（关心他累不累、哄他）、'
        + 'pout=撒娇黏人（想要什么、被冷落、拖着不让走）、annoyed=嗔怪生气（他熬夜/不回消息/说话欠揍）、'
        + 'low=低落抱怨（委屈、累、被放鸽子）、calm=平静认真（交代事情、讲道理、正经回答）。'
        + '判断标准是**这句话本身**要传递什么，不是你此刻的整体心情——同一份心情下也能说六种语气。不写则按当下心情自动挑。'
        + '注意 annoyed 和 low 别混：嗔怪是顶起来的、句尾有重量（"你怎么又熬夜！"），低落是往下掉的（"算了，你忙吧"）。'
        + `\n注意：① 台词控制在 ${ttsMaxChars} 字以内（约 15 秒），超了会被截断，截断位置可能断在半句；`
        + '② 语音说出去就收不回，也不能像文字那样改，别用它念长内容、代码、解释或列表——那些该用文字发；'
        + '③ 受频率上限约束（默认每分钟 2 条、每小时 10 条），超了会被拒绝；'
        + '④ 返回 verified=true 才能说"我发语音了"；返回 synthesized.truncated=true 说明你说太长了被截断；'
        + '⑤ 别每条回复都发语音。语音是"开口"，不是默认表达方式，偶尔一条才有分量。'
        + '\n【点歌】对方说「唱首歌吧」「来一首 XXX」时，改用 sing 传歌名（此时不用填 text 的念白内容，随便给个空串即可）。'
        + '这是**异步**的：返回只代表「已开始准备」，约 1~2 分钟后成品会自动作为语音条发到这个会话；'
        + '回一句「我去准备一下」就好，不要说已经唱完、不要反复催、不要重复点同一首。'
        + '歌声转换需要找原唱音频再换音色，不是凭空合成，找不到音源会失败。',
        {
          key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
          token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
          text: z.string().describe(`要念出来的台词（纯文本，${ttsMaxChars} 字以内）。不要带 markdown、表情符号、链接——这些会被自动剥掉，剥不干净会被念出来。仅点歌时可给空串`),
          label: z.string().optional().describe('可选：写进会话记录里的说明，如「哼了一声」'),
          emotion: z.string().optional().describe('这句话的语气（可选）：happy 开心雀跃 / tender 温柔心疼 / pout 撒娇黏人 / annoyed 嗔怪生气 / low 低落抱怨 / calm 平静认真。按这句话要传递的情绪选，不要按整体心情。留空则自动按当下心情挑'),
          sing: z.string().optional().describe('点歌时用：传歌名（如「晴天」）。传了就走唱歌流程，约 1~2 分钟后自动发语音，text 不再用于念白'),
          seconds: z.number().optional().describe('点歌时用：唱多少秒，默认 60，范围 20~120')
        },
        async ({ key, token, text, label, emotion, sing, seconds }) => {
          // 点歌走异步流水线。复用本文件后面定义的 RVC_ROOT / RVC_PY / activeSingJob：
          // handler 只在 RPC 到达时执行，那时这些常量早已初始化。
          if (sing && String(sing).trim()) {
            try {
              const busy = activeSingJob();
              if (busy) {
                return { content: [{ type: 'text', text: serializeModelData({
                  ok: false, busy: true, stage: busy.stage, jobId: busy.id,
                  hint: '上一首还在准备（约 1~2 分钟），先别重复点。'
                }) }] };
              }
              const jobId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
              const sec = Math.min(120, Math.max(20, Number(seconds) || 60));
              const child = spawn(RVC_PY, [
                path.join(RVC_ROOT, 'sing_on_demand.py'),
                '--song', String(sing).trim(), '--seconds', String(sec),
                '--job-id', jobId, '--send', '--key', String(key)
              ], {
                cwd: RVC_ROOT, detached: true, stdio: 'ignore', windowsHide: true,
                env: { ...process.env, SING_TOKEN: String(token) }
              });
              child.unref();
              return { content: [{ type: 'text', text: serializeModelData({
                ok: true, jobId, song: String(sing).trim(), seconds: sec,
                status: 'running', etaSeconds: 120,
                hint: '已开始找音源并转换，约 1~2 分钟后会自动把语音发到这个会话。现在只回一句「我去准备一下」。'
              }) }] };
            } catch (error) {
              return { content: [{ type: 'text', text: `点歌失败：${error?.message ?? error}` }], isError: true };
            }
          }
          try {
            const data = await agentApi('/api/socialV2/send-voice', {
              method: 'POST',
              body: JSON.stringify({
                key,
                token,
                text: String(text),
                label: label || '',
                emotion: emotion || '',
                verify: true
              }),
              headers: { 'x-agent-token': token },
              timeoutMs: 300000
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
          } catch (error) {
            return { content: [{ type: 'text', text: `说话失败：${error?.message ?? error}` }], isError: true };
          }
        }
      );
    }

    server.tool(
      'qq_send_voice',
      '在指定会话发一条 QQ 语音（把语音库里准备好的音频当语音条发出去）。voice 传 qq_list_voices 返回的 name（文件名，可带子目录），也可以直接传语音库里的文件名（不带扩展名也能匹配）。注意：① 只能发语音库（qq-bridge/audio/）里的文件，不能发任意本地路径，也不能发 URL/base64；② 受时长与频率上限约束（见 qq_list_voices 的 limits），超限会被拒绝；③ 语音是「开口说话」的强表达，别滥用，闲聊里偶尔发一条即可；④ 返回的 verified=true 表示已经用 get_msg 回读到这条消息的 record 段（语音确实落地了）—— 只有 verified=true 才能对用户说你发了语音；⑤ readback 只对「收到的」语音有意义（QQ 会转写别人的语音），自己发的语音一般拿不到转写文本，默认关闭，别依赖它。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        voice: z.string().describe('语音库里的文件名（来自 qq_list_voices 的 name，可带子目录/可省略扩展名）'),
        label: z.string().optional().describe('可选：写进会话记录里的说明，如「说了句晚安」'),
        verify: z.boolean().optional().describe('是否回读校验语音已落地（默认 true，建议保持开启）'),
        readback: z.boolean().optional().describe('是否额外索取 QQ 转写文本（自己发的语音通常没有，默认 false）')
      },
      async ({ key, token, voice, label, verify, readback }) => {
        try {
          const data = await agentApi('/api/socialV2/send-voice', {
            method: 'POST',
            body: JSON.stringify({
              key,
              voice: String(voice),
              label: label || '',
              verify: verify !== false,
              readback: readback === true,
              token
            }),
            headers: { 'x-agent-token': token },
            timeoutMs: 300000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `发送语音失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );

    server.tool(
      'qq_list_voices',
      '查看可用的语音库（qq-bridge 的 audio 目录里准备好的音频文件）：文件名、时长、大小。想发语音前先调用这个看有哪些能发（名字用返回的 name）。返回里 limits 是时长/体积/频率上限。语音库里没有合适内容时不要硬发，也不要假装发了语音。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        probe: z.boolean().optional().describe('是否逐个探测时长（默认 true；文件多时可传 false 加快）')
      },
      async ({ key, token, probe }) => {
        try {
          const q = new URLSearchParams({ key });
          if (probe === false) q.set('probe', '0');
          const data = await agentApi(`/api/socialV2/voices?${q.toString()}`, { headers: { 'x-agent-token': token } });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `获取语音库失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );

    // 点歌：异步跑 RVC 歌声转换流水线，成品自动作为语音条发回当前会话。
    // 不占 MCP 调用时长（spawn 后立即返回），也不需要改动 bridge.js：
    // 完成后由 Python 侧复用已有的 /api/socialV2/send-voice 发送。
    const RVC_ROOT = 'D:/RVC';
    const RVC_PY = 'D:/GPT-SoVITS/GPT-SoVITS-v5-20261006/runtime/python.exe';
    const SONG_JOBS = path.join(RVC_ROOT, 'songs', 'jobs');

    function activeSingJob() {
      try {
        for (const f of fs.readdirSync(SONG_JOBS)) {
          if (!f.endsWith('.json')) continue;
          const p = path.join(SONG_JOBS, f);
          try {
            const j = JSON.parse(fs.readFileSync(p, 'utf8'));
            // 超过 10 分钟的 running 视为僵死，不阻塞后续点歌
            if (j.status === 'running' && Date.now() - fs.statSync(p).mtimeMs < 600000) return j;
          } catch { /* 单个状态文件损坏不影响其它任务 */ }
        }
      } catch { /* 目录还没建 */ }
      return null;
    }

  }

  if (cfg.socialV2?.tools?.getSelfImage !== false) {
    server.tool(
      'qq_get_self_image',
      '查看你自己的默认 Q 版形象图片（DeepSeek 小鲸鱼形象）。当你被问“你长什么样/发张自拍/你是什么形象”时，可以调用这个工具看自己的样子；返回的图片会直接进入你的视觉上下文。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
      },
      async ({ key, token }) => {
        try {
          const q = new URLSearchParams({ key });
          const data = await agentApi(`/api/socialV2/self-image?${q.toString()}`, { headers: { 'x-agent-token': token } });
          if (!data?.image?.data || !data?.image?.mimeType) {
            return { content: [{ type: 'text', text: `没有可返回的形象图片：${errorText(data?.error, '未知')}` }], isError: true };
          }
          return {
            content: [
              { type: 'text', text: '这是你的默认 Q 版形象：' },
              { type: 'image', mimeType: data.image.mimeType, data: data.image.data }
            ]
          };
        } catch (error) {
          return { content: [{ type: 'text', text: `获取形象图片失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.stickerNote !== false) {
    server.tool(
      'qq_sticker_note',
      '给一个收藏表情记录你自己的理解/备注/标签/用法，供以后选择表情时参考。这是本地记忆，不会修改 QQ 账号的官方备注；适合对没有备注的表情看图后记住含义。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
        note: z.string().optional().describe('你理解的表情含义/适合场景，最多 200 字'),
        tags: z.array(z.string()).optional().describe('可选标签，如 ["嘲讽","笑哭","怼人"]'),
        usage: z.string().optional().describe('可选用法说明，最多 200 字')
      },
      async ({ key, token, stickerId, note, tags, usage }) => {
        try {
          const payload = { key, stickerId: String(stickerId) };
          if (note !== undefined && note !== null) payload.note = String(note);
          if (tags !== undefined && tags !== null) payload.tags = Array.isArray(tags) ? tags.map(String) : [];
          if (usage !== undefined && usage !== null) payload.usage = String(usage);
          const data = await agentApi('/api/socialV2/sticker-note', {
            method: 'POST',
            body: JSON.stringify(payload),
            headers: { 'x-agent-token': token }
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `记录表情备注失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.setStickerRemark !== false) {
    server.tool(
      'qq_set_sticker_remark',
      '修改 QQ 账号里收藏表情的官方备注（desc）。这是写操作，会直接影响 QQ 账号的表情备注；仅在管理员明确允许（socialV2.tools.setStickerRemark=true）时可用。一般优先用 qq_sticker_note 记录自己的理解，不要随意改官方备注。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
        remark: z.string().describe('新的表情备注，最多 50 字')
      },
      async ({ key, token, stickerId, remark }) => {
        try {
          const data = await agentApi('/api/socialV2/sticker-remark', {
            method: 'POST',
            body: JSON.stringify({ key, stickerId: String(stickerId), remark: String(remark || '') }),
            headers: { 'x-agent-token': token }
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `修改表情备注失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  // ── 合并转发消息查看工具（二代仿真模式） ────────────────────────────────────
  if (cfg.socialV2?.tools?.getForwardMsg !== false) {
    server.tool(
      'qq_get_forward_msg',
      '查看当前会话中出现的合并转发消息/聊天记录内容（只读）。当消息文本里出现 `[转发消息 id=...]`，或 `qq_get_unread_messages` / `qq_get_recent_messages` / `qq_get_message_detail` 返回的某条消息带 `forwardIds` / `hasForward: true` 时调用。只能查看当前会话确实收到过的转发消息 id，不能任意读取。返回内容会包含每条消息的 text、media（图片/表情元数据）与 nestedForwardIds；如果合并转发里有图片，工具会直接把最多 5 张图片以图像内容返回给视觉模型；如果里面有嵌套合并转发，会附带嵌套转发 id 和前几条预览，必要时可继续用本工具查看嵌套 id。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        id: z.string().describe('合并转发消息 id（来自消息里的 [转发消息 id=...] 或 forwardIds 数组）')
      },
      async ({ key, token, id }) => {
        try {
          const q = new URLSearchParams({ key, id: String(id) });
          const data = await agentApi(`/api/socialV2/forward-message?${q.toString()}`, {
            headers: { 'x-agent-token': token },
            timeoutMs: 120000
          });
          const content = [{ type: 'text', text: serializeModelData(data) }];
          // 收集所有层级的图片/表情元数据（含嵌套预览），最多返回 5 张。
          const images = [];
          const seen = new Set();
          const collectMedia = (msgs) => {
            if (!Array.isArray(msgs)) return;
            for (const m of msgs) {
              if (!m || typeof m !== 'object') continue;
              for (const media of Array.isArray(m.media) ? m.media : []) {
                if (!media || typeof media !== 'object') continue;
                const keyId = media.url || media.file || media.faceId || '';
                if (!keyId || seen.has(keyId)) continue;
                seen.add(keyId);
                images.push(media);
              }
            }
          };
          collectMedia(data?.messages);
          if (Array.isArray(data?.nestedPreviews)) {
            for (const np of data.nestedPreviews) collectMedia(np?.messages);
          }
          const MAX_IMAGES = 5;
          const imageTexts = [];
          if (images.length) {
            try {
              const mediaRes = await agentApi('/api/socialV2/forward-media', {
                method: 'POST',
                body: JSON.stringify({ key, media: images.slice(0, MAX_IMAGES) }),
                headers: { 'x-agent-token': token },
                timeoutMs: 180000
              });
              const mediaImages = Array.isArray(mediaRes?.images) ? mediaRes.images : [];
              for (const img of mediaImages) {
                if (img?.data && img?.mimeType) {
                  content.push({ type: 'image', mimeType: img.mimeType, data: img.data });
                  imageTexts.push(`[转发内图片${img.index != null ? ' ' + img.index : ''}${img.text ? ' ' + img.text : ''}]`);
                } else {
                  imageTexts.push(`[转发内图片${img.index != null ? ' ' + img.index : ''}（${img.text || '获取失败'}）]`);
                }
              }
            } catch (error) {
              imageTexts.push(`[转发内图片（批量获取失败：${error?.message ?? error}）]`);
            }
          }
          if (imageTexts.length) {
            content.unshift({ type: 'text', text: `合并转发 ${id} 的图片内容（${imageTexts.length} 项）：\n${imageTexts.join('\n')}` });
          }
          return { content };
        } catch (error) {
          return { content: [{ type: 'text', text: `查看合并转发失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }
}
