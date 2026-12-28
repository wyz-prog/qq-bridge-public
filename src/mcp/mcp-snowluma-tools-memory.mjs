// v2 会话 / 记忆工具族（2026-12-15 从 src/mcp-snowluma-safe.js 第 2041-2280 行整段搬出，第五刀）。
// 为什么这一块能整段搬：这 11 个工具全是同一个模子 —— 收 {key, token, ...}、
// 调 agentApi('/api/socialV2/...')、把结果 serializeModelData 出去，中间没有夹任何辅助函数，
// 依赖只有 agentApi + serializeModelData + z，所以整段搬不牵动主文件其他状态。
import { z } from 'zod';
import { agentApi } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';

export function registerMemoryTools(server) {
  server.tool(
    'qq_report_feedback',
    '向控制台/管理端反馈 AI 遇到的问题、困惑或需要管理员介入的情况。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      level: z.enum(['info', 'warning', 'error']).optional().describe('反馈级别，默认 info'),
      message: z.string().describe('反馈内容')
    },
    async ({ key, token, level, message }) => {
      try {
        const data = await agentApi('/api/socialV2/feedback', {
          method: 'POST',
          body: JSON.stringify({ key, level, message }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `反馈失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_my_recent_messages',
    '查看自己最近发过的消息（只读），避免重复/保持人设。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      limit: z.number().optional().describe('最多返回条数，默认 10，最大 50')
    },
    async ({ key, token, limit }) => {
      try {
        const data = await agentApi(`/api/socialV2/my-recent?key=${encodeURIComponent(key)}&limit=${limit ?? 10}`, { headers: { 'x-agent-token': token } });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取自己消息失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_message_detail',
    '按 message_id / 本地 seq 查看单条消息的发送者、引用信息与正文（只读）。注意：正文最多返回 200 字符，textTruncated=true 表示被截断，这里不是读取长消息全文的入口。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      messageId: z.coerce.string().describe('要查看的消息 id（QQ 消息 id 可能为负数）')
    },
    async ({ key, token, messageId }) => {
      try {
        const data = await agentApi(`/api/socialV2/message-detail?key=${encodeURIComponent(key)}&messageId=${encodeURIComponent(String(messageId))}`, { headers: { 'x-agent-token': token } });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取消息详情失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_get_active_members',
    '查看最近活跃成员列表（只读），帮助判断话题参与者。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      limit: z.number().optional().describe('最多返回人数，默认 10，最大 20')
    },
    async ({ key, token, limit }) => {
      try {
        const data = await agentApi(`/api/socialV2/active-members?key=${encodeURIComponent(key)}&limit=${limit ?? 10}`, { headers: { 'x-agent-token': token } });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `获取活跃成员失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_memory_append',
    '记录一条轻量记忆：activeTopic=进行中的话题；pendingThought=你想说但还没说的话；memberImpression=对某位群友的印象；profile=关于这个人长期不变的档案（怎么称呼、生日、喜欢/不喜欢、长期事实）。记忆会持久化，并在后续唤醒/qq_get_prompt 中自动出现。同一件事有新进展时：用**同一个开头标签**再写一遍（如「八点开饭：…」），系统按标签合并成一条，旧版留档不会与新版并存。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      category: z.enum(['activeTopic', 'pendingThought', 'memberImpression', 'profile']).describe('记忆类别'),
      content: z.string().describe('记忆内容，例如话题、想说的话、对某人的印象标签、档案条目'),
      extra: z.object({
        target: z.string().optional().describe('memberImpression 时的群友名字/昵称'),
        field: z.enum(['name', 'nickname', 'birthday', 'address', 'like', 'dislike', 'note']).optional().describe('profile 时的字段：称呼/昵称/生日/常驻地/喜欢/不喜欢/其他事实。不填按 note 处理'),
        participants: z.array(z.string()).optional().describe('activeTopic 的参与者列表'),
        pendingQuestion: z.string().optional().describe('activeTopic 里还没问出口的问题'),
        motivation: z.string().optional().describe('pendingThought 的动机，如 curiosity/sociability'),
        expiresAtMs: z.number().optional().describe('pendingThought 过期毫秒数，默认 2 小时'),
        importance: z.number().min(0.6).max(1.8).optional().describe('这件事有多重要（0.6~1.8）。越重要忘得越慢；不填则按内容判断：约定/待兑现的事 1.3，闲聊 1')
      }).optional().describe('附加信息')
    },
    async ({ key, token, category, content, extra }) => {
      try {
        const data = await agentApi('/api/socialV2/memory-append', {
          method: 'POST',
          body: JSON.stringify({ key, category, content, extra: extra || {} }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `记忆写入失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_memory_query',
    '查看当前会话的轻量记忆：进行中的话题、你想说但还没说的话、对群友的印象、关于对方的长期档案（只读）。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).optional().describe('可选：只看某一类记忆')
    },
    async ({ key, token, category }) => {
      try {
        const q = new URLSearchParams({ key });
        if (category) q.set('category', category);
        const data = await agentApi(`/api/socialV2/memory?${q.toString()}`, { headers: { 'x-agent-token': token } });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `记忆读取失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_memory_remove',
    '删除一条轻量记忆：activeTopic/pendingThought 用 content 匹配原文删除；memberImpression 用 target 参数指定群友名字删除。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).describe('记忆类别'),
      content: z.string().optional().describe('要删除的话题/想法原文（memberImpression 不需要）'),
      target: z.string().optional().describe('memberImpression 时要删除的群友名字')
    },
    async ({ key, token, category, content, target }) => {
      try {
        const data = await agentApi('/api/socialV2/memory-remove', {
          method: 'POST',
          body: JSON.stringify({ key, category, content: content || '', target: target || '' }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `记忆删除失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_memory_clear',
    '清空轻量记忆：不传 category 清空全部；传 activeTopic/pendingThought/memberImpression 只清空对应类别。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).optional().describe('要清空的类别，缺省清空全部')
    },
    async ({ key, token, category }) => {
      try {
        const data = await agentApi('/api/socialV2/memory-clear', {
          method: 'POST',
          body: JSON.stringify({ key, category: category || '' }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `记忆清空失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_notify_window',
    '跨窗口传话：给另一个窗口（某群或某私聊）留一句话/提醒，对方下次在那个窗口唤醒时能在记忆里看到。例如你在群里得知老大想让你私聊提醒他某事，就用这个把话带到 private:老大的QQ号。不能给自己传话（fromKey 与 toKey 不能相同）。',
    {
      fromKey: z.string().describe('来源窗口 key，格式 group:群号 或 private:QQ号（填你当前所在的窗口）'),
      toKey: z.string().describe('目标窗口 key，格式 group:群号 或 private:QQ号（要带话过去的那个窗口）'),
      token: z.string().describe('来源窗口的会话令牌（见唤醒提示中的【会话令牌】）'),
      content: z.string().describe('要带过去的话/提醒内容'),
      asReminder: z.boolean().optional().describe('true=以「提醒」语气带过去，false/缺省=普通带信')
    },
    async ({ fromKey, toKey, token, content, asReminder }) => {
      try {
        const data = await agentApi('/api/socialV2/notify-window', {
          method: 'POST',
          body: JSON.stringify({ fromKey, toKey, content, asReminder: asReminder === true }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `传话失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_slang_query',
    '查看当前已确认的群聊黑话/梗/网络表达（只读）。返回已确认词条列表和格式化黑话表；遇到不熟悉的词可先查这里，再决定是否搜索/使用。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().min(1).describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      q: z.string().optional().describe('可选搜索词，按词条/含义/用法/示例过滤')
    },
    async ({ key, token, q }) => {
      try {
        const query = q ? `&q=${encodeURIComponent(String(q))}` : '';
        const data = await agentApi(`/api/socialV2/slang/query?key=${encodeURIComponent(key)}${query}`, { headers: { 'x-agent-token': token } });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查询黑话失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  server.tool(
    'qq_slang_submit',
    '把你在群里经常看到但不确定含义/用法的陌生词、黑话、梗或网络表达提交给管理员筛选。提交后进入候选库，管理员确认后会被写入黑话提示词，成为你后续可查询和使用的记忆。',
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      content: z.string().describe('要提交的陌生词/黑话/梗（最多 50 字）'),
      context: z.string().optional().describe('可选：你是在什么语境/哪条消息里看到的，帮助管理员判断')
    },
    async ({ key, token, content, context }) => {
      try {
        const data = await agentApi('/api/socialV2/slang/submit', {
          method: 'POST',
          body: JSON.stringify({ key, content, context: context || '' }),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `提交黑话失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}
