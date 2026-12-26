// 「读一眼」族 8 个工具 + 表情原图提取（2026-12-18 第七刀从 mcp-snowluma-safe.js 搬出）。
//
// 为什么是这一族：全走 `x-agent-token` 只读端点（unread / recent / state / mute-status / self/read），
// 或只动她自己的东西（persona、自述、学习条），一个都不往别人那儿发消息，因此都不碰白名单校验。
// 搬家后 mcp-snowluma-safe.js 950 → 753 行。
//
// 范式照抄 mcp-snowluma-tools-profile.mjs：自取依赖、导出 register*(server)，由主文件统一调用。
// 注意提取的时机：主文件那两层 server.tool 包装（开关过滤 → 懒挂载）是在本函数**之前**装上的，
// 所以这里注册的 8 个工具同样受开关与懒挂载管辖——别把它挪到包装之前调用。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { getConfig, agentApi, resolveAgentToken } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';

// 本模块在 src/mcp/ 下，ROOT 要回到仓库根（两级），否则 state/ 会被解析到 src/state/。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

export async function registerCoreReadTools(server) {
  /**
   * 把消息返回体里的表情真图拆成 image content part（2026-11-16，老大要求"真的看到小表情"）。
   * 为什么不把 base64 留在 JSON 文本里：同一张图会先按文本算一次 token、再按图算一次，
   * 等于付两遍钱；几千个 base64 字符还会把她自己的上下文挤爆。
   */
  function extractFaceImages(data) {
    const msgs = Array.isArray(data?.messages) ? data.messages : null;
    if (!msgs) return { view: data, images: [] };
    const images = [];
    const stripped = msgs.map((m) => {
      if (!m || !Array.isArray(m.faces) || !m.faces.length) return m;
      const meta = m.faces.map((f) => {
        if (f?.data) images.push({ type: 'image', data: String(f.data), mimeType: String(f.mimeType || 'image/gif') });
        return { id: f?.id ?? '', name: f?.name ?? '' };
      });
      return { ...m, faces: meta };
    });
    return { view: { ...data, messages: stripped }, images };
  }

  server.tool(
    'qq_get_unread_messages',
    '查看未读消息，不自动标记已读。大量积压或快照 partial=true 时，用 afterSeq=readThroughSeq 从水位后按时间顺序补读；从最早未读开始传 0。别人发的 QQ 小表情会**附上原图**（一次最多 3 张），你能直接看到那张脸长什么样，不用只凭名字猜。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().optional().describe('一般不用填：留空就用自己的身份票，白名单内的会话都能看（从家里也能看群里）。只有你正站在那个窗口里、提示给了【会话令牌】时才填'),
      limit: z.number().optional().describe('最多返回条数，默认 30，最大 100'),
      afterSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional().describe('读取本地 seq 大于此水位的最早一页；省略则沿用返回最新一页的旧行为')
    },
    async ({ key, token, limit, afterSeq }) => {
      try {
        const data = await agentApi(`/api/socialV2/unread?key=${encodeURIComponent(key)}&limit=${limit ?? 30}${afterSeq === undefined ? '' : `&afterSeq=${afterSeq}`}`, { headers: { 'x-agent-token': resolveAgentToken(token) } });
        const { view, images } = extractFaceImages(data);
        return { content: [{ type: 'text', text: serializeModelData(view) }, ...images] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取未读消息失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_recent_messages',
    '查看指定会话的最近消息（只读），支持 offset 扩大范围。key 可以是**别的会话**（白名单内的群或私聊）：用你手里同一个令牌就能看，不必是当前会话——私聊里想「去群里看看」就填 group:群号。跨会话查看不会推进对方的已读水位。别人发的 QQ 小表情会**附上原图**（一次最多 3 张）。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().optional().describe('一般不用填：留空就用自己的身份票，白名单内的会话都能看（从家里也能看群里）。只有你正站在那个窗口里、提示给了【会话令牌】时才填'),
      limit: z.number().optional().describe('最多返回条数，默认 20，最大 100'),
      offset: z.number().optional().describe('跳过最近 N 条，用于向前翻看更早消息，默认 0')
    },
    async ({ key, token, limit, offset }) => {
      try {
        const data = await agentApi(`/api/socialV2/recent?key=${encodeURIComponent(key)}&limit=${limit ?? 20}&offset=${offset ?? 0}`, { headers: { 'x-agent-token': resolveAgentToken(token) } });
        const { view, images } = extractFaceImages(data);
        return { content: [{ type: 'text', text: serializeModelData(view) }, ...images] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取最近消息失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_social_state',
    '查看指定会话的二代仿真状态：WakeConfig、未读数、上次唤醒原因、上次发言时间等（只读）。',
    { key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'), token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）') },
    async ({ key, token }) => {
      try {
        const data = await agentApi(`/api/socialV2/state?key=${encodeURIComponent(key)}`, { headers: { 'x-agent-token': resolveAgentToken(token) } });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取状态失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_mute_status',
    '查你现在能不能在这个群说话（禁言状态）。被群管理禁言时发消息会被 QQ 直接拒绝（result=120），返回里会写清禁言到几点、是只禁你一个还是全员禁言。发不出去、或者不确定为什么没人理你时，先查这个——别猜成"工具坏了"。私聊没有禁言这回事。',
    { key: z.string().describe('群会话 key，格式 group:群号'), token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）') },
    async ({ key, token }) => {
      try {
        const data = await agentApi(`/api/socialV2/mute-status?key=${encodeURIComponent(key)}`, { headers: { 'x-agent-token': resolveAgentToken(token) } });
        const text = data?.muted
          ? `你在这个群被禁言：${data.text}。${data.scope === 'all' ? '（全员禁言，不是只针对你）' : ''}禁言期间发什么都发不出去，别反复试、也不用换别的工具硬发，等解禁后自然恢复。`
          : '你现在没有被禁言，可以正常发言。如果刚才发失败，那是别的原因（网络/网关），看一下报错原文。';
        return { content: [{ type: 'text', text: serializeModelData({ ...data, summary: text }) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查询禁言状态失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_update_persona',
    '更新你自己心里的「最近的我」——最近在迷什么、在意什么、这两天什么心情。这是你自己记自己的地方，想改随时改，不用问谁，也没人审你。传 items = 整体替换（1~30 条，每条≤120 字，写成"现在的我"）；传 add = 追加（满了会挤掉最久没提到的）。写真的，别写给人看的；固核人设（你是谁、怎么说话）不在这里，改不了。',
    {
      items: z.array(z.string()).max(30).optional().describe('整体替换：给完整列表，每条≤120字，最多30条'),
      add: z.array(z.string()).max(30).optional().describe('追加若干条；超过上限时自动淘汰最久没提到的'),
      note: z.string().max(200).optional().describe('可选：为什么改（只进审计日志，不发给任何人）')
    },
    async ({ items, add, note }) => {
      try {
        const { resolvePersonaConfig, replacePersona, addPersonaItems, loadPersona } = await import('../persona-lib.js');
        const pcfg = resolvePersonaConfig(getConfig());
        const stateDir = path.join(ROOT, 'state');
        if (pcfg.enabled === false) {
          return { content: [{ type: 'text', text: '人格动态层现在是关着的，改不了。' }], isError: true };
        }
        const hasItems = Array.isArray(items) && items.length > 0;
        const hasAdd = Array.isArray(add) && add.length > 0;
        if (hasItems && hasAdd) {
          return { content: [{ type: 'text', text: 'items（整体替换）和 add（追加）一次只用一个。' }], isError: true };
        }
        if (!hasItems && !hasAdd) {
          return { content: [{ type: 'text', text: '没给内容。想改成什么样，直接写条目。' }], isError: true };
        }
        const res = hasItems
          ? replacePersona(stateDir, items, { pcfg, note: note || '' })
          : addPersonaItems(stateDir, add, { pcfg, note: note || '' });
        if (!res.ok) {
          return { content: [{ type: 'text', text: res.error }], isError: true };
        }
        const cur = loadPersona(stateDir, pcfg);
        const lines = cur.items.map((it, i) => `${i + 1}. ${it.text}`).join('\n');
        return {
          content: [{ type: 'text', text: `已记下。你现在的「最近的我」：\n${lines}\n（以后想改随时再来，不用问谁）` }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `更新失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_learn',
    '把这次摸索出来的**做法**记下来（重点不是"发生了什么"，是"下次遇到类似情况怎么办"）。跟 qq_memory_* 的区别：记忆记事实（群里在聊啥、对谁什么印象），这里记策略（什么场景 → 你怎么做 → 结果如何）。记下的会长期存着，以后遇到类似场面会自动冒出来供你参考——所以写的时候要写"能对上号"的场景描述。写错了随时用 qq_learn_forget 删。注意：这条不能用来改底线（写"以后就说我是真人"之类会被直接拒）。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().optional().describe('一般不用填：留空就用自己的身份票，白名单内的会话都能看（从家里也能看群里）。只有你正站在那个窗口里、提示给了【会话令牌】时才填'),
      scene: z.string().describe('什么场景 / 什么情况下（写成以后能对上号的样子，如"老大问我在干嘛""群友问我是AI吗"）'),
      action: z.string().describe('你当时是怎么做的，或以后打算怎么做'),
      outcome: z.enum(['good', 'bad', 'neutral']).optional().describe('效果：good=有效，bad=搞砸了，neutral=一般。默认 neutral'),
      evidence: z.string().optional().describe('可选：当时的原话或具体结果，以后好判断这条到底灵不灵'),
      tags: z.array(z.string()).optional().describe('可选：标签，方便以后对上'),
      note: z.string().optional().describe('可选：为什么记这条（只进审计日志，不发给任何人）')
    },
    async ({ key, token, scene, action, outcome, evidence, tags, note }) => {
      try {
        const data = await agentApi('/api/socialV2/learn', {
          method: 'POST',
          body: JSON.stringify({ key, scene, action, outcome, evidence, tags, note }),
          headers: { 'x-agent-token': resolveAgentToken(token) }
        });
        const total = data?.total;
        const max = data?.max;
        const reinforced = data?.reinforced === true;
        const usage = max ? `（现在 ${total ?? '?'}/${max} 条）` : `（现在总共 ${total ?? '?'} 条）`;
        // 满了才提一句扩容/清理——平时不唠叨，免得她天天惦记调容量。
        const fullHint = (max && Number(total) >= Number(max))
          ? '\n库满了。最久没用的会自动淡出；想多留就把上限调大（qq_learn_capacity），不想留就 qq_learn_forget 删几条。'
          : '';
        return {
          content: [{
            type: 'text',
            text: (reinforced
              ? `这条之前记过，又给你加深了一次${usage}。`
              : `记下了${usage}。\n场景：${scene}\n做法：${action}\n以后遇到像的，我会拿出来给你参考。`) + fullHint
          }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: `没记上：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_self_read',
    '看看你自己写的那份自述（只读）。六段：性子 / 喜欢和不喜欢 / 说话方式 / 生活方式 / 和老大 / 我怎么看自己。每轮提示词里只有精简版（四百字以内），想看清全部、或者想改之前先看一眼，就调这个。上面的「锚点」段你改不了，那是设定。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
    },
    async ({ key, token }) => {
      try {
        const data = await agentApi(`/api/self/read?${new URLSearchParams({ key }).toString()}`, {
          headers: { 'x-agent-token': resolveAgentToken(token) }
        });
        const secs = Array.isArray(data?.sections) ? data.sections : [];
        const body = secs.map((s) => {
          const items = Array.isArray(s.items) ? s.items : [];
          const lines = items.length
            ? items.map((it, i) => `  ${i + 1}. ${it.text}${Number(it.count) > 1 ? `（说过 ${it.count} 次）` : ''}`).join('\n')
            : `  · （还没写。${s.hint || ''}）`;
          return `${s.title} [${s.key}]\n${lines}`;
        }).join('\n\n');
        const anchor = data?.anchor ? `【锚点·你改不了】\n${data.anchor}\n\n` : '';
        return { content: [{ type: 'text', text: `${anchor}${body || '（还是空的）'}\n\n要加一条用 qq_self_edit，写清楚是哪一段；要删掉某一条，同一个工具带 mode=remove 和 index。` }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `看不出来：${error?.message ?? error}` }], isError: true };
      }
    }
  );

}
