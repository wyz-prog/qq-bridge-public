// mcp-snowluma-tools-v2 — 二代仿真模式（reserved2）工具，2026-12-26 从 mcp-snowluma-safe.js 抽出。
// 为什么抽：同一批工具要同时供 MCP 服务端和 DSH 内部插件（her-qq-read）复用，逻辑只能有一份，
// 不然改一处两边不一致。这里只有注册逻辑，不建 server、不连 stdio。
import { z } from 'zod';
import { serializeModelData } from '../qq-model-view.js';
import { cfg, messagesSchema, agentApi, agentApiLongPoll, resolveAgentToken } from './mcp-snowluma-core.mjs';

export function registerV2Tools(server) {
  registerPromptTools(server);
  registerSelfTools(server);
  registerReadTools(server);
  registerWakeTools(server);
  registerSendBurstTool(server);
  registerSendMessageTool(server);
  registerPokeTool(server);
  registerWaitTool(server);
// ── v2 会话/记忆工具族已搬出：src/mcp-snowluma-tools-memory.mjs（2026-12-15 第五刀，11 个工具）──
}

function registerPromptTools(server) {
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

}

function registerSelfTools(server) {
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

}

function registerReadTools(server) {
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

}

function registerWakeTools(server) {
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

}

function registerSendBurstTool(server) {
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
          } catch { /* 不是合法 JSON 就按原始字符串发，别为一次解析失败整条消息发不出去 */ }
        } else if (trimmed.startsWith('"')) {
          // 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
          try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string') finalMessages = parsed;
            else if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch { /* 同上：解析不了就保留原始字符串，发送本身不受影响 */ }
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

}

function registerSendMessageTool(server) {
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
          } catch { /* 不是合法 JSON 就按原始字符串发，别为一次解析失败整条消息发不出去 */ }
        } else if (trimmed.startsWith('"')) {
          // 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
          try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string') finalMessages = parsed;
            else if (Array.isArray(parsed)) finalMessages = parsed.map(String);
          } catch { /* 同上：解析不了就保留原始字符串，发送本身不受影响 */ }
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

}

function registerPokeTool(server) {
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

}

function registerWaitTool(server) {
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

}
