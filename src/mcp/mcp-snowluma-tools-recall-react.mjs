// 两个「轻权柄」的 MCP 工具声明：撤回自己刚发的 / 给别人的消息点表情。
//
// 2026-12-24 从 mcp-snowluma-safe.js 拆出来：那个文件已经贴住 800 行硬上限，
// 再往里塞 56 行就过不去 file-cap 闸。拆出来也顺带让「她有哪些带副作用的动作」
// 单独成文，看得见边界。
//
// 两道限制都写在工具描述里（她能读到），不是靠外部提醒：
//   撤回：只认自己发的、5 分钟内、10 分钟 3 次——撤回不可逆，撤错了没有补救。
//   回应：只加不减、1 小时 20 次。
export function registerRecallReactTools(server, { cfg, agentApi, z, serializeModelData }) {
  if (cfg.socialV2?.tools?.recall !== false) {
    server.tool(
      'qq_recall',
      '撤回**你自己**刚发的一条消息（OneBot delete_msg）。只认自己发的、5 分钟内的、记录在案的那条，10 分钟最多撤 3 次；撤不回来会直接告诉你原因。典型用途：话打错了、发重了、刚那句越界了想收回来。撤回不可逆，对方看到的是消息消失，所以要撤就趁刚发完这几分钟。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        messageId: z.string().optional().describe('要撤回的消息 id；不传或传 "last" 表示刚发的那条')
      },
      async ({ key, token, messageId }) => {
        try {
          const data = await agentApi('/api/socialV2/recall', {
            method: 'POST',
            body: JSON.stringify({ key, messageId: messageId != null ? String(messageId) : 'last' }),
            headers: { 'x-agent-token': token },
            timeoutMs: 60000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `撤回失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }

  if (cfg.socialV2?.tools?.react !== false) {
    server.tool(
      'qq_react',
      '给某条消息点一个 QQ 表情回应（OneBot set_msg_emoji_like）。**只有群聊能点**：QQ 私聊本身不支持表情回应，私聊里请改用拍一拍或直接说话。只能点别人发的、必须在这条会话的最近消息里，1 小时最多 20 次。用途：一句话都不用说就表明「看到了/赞同/好笑」，真人刷群就是这个动作；不要给每条都点，那是机器人的手。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        messageId: z.string().describe('要点表情的那条消息 id'),
        emojiId: z.string().describe('QQ 表情 id，如 4=得意、14=微笑、66=爱心、124=鼓掌')
      },
      async ({ key, token, messageId, emojiId }) => {
        try {
          const data = await agentApi('/api/socialV2/react', {
            method: 'POST',
            body: JSON.stringify({ key, messageId: String(messageId), emojiId: String(emojiId) }),
            headers: { 'x-agent-token': token },
            timeoutMs: 60000
          });
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          return { content: [{ type: 'text', text: `表情回应失败：${error?.message ?? error}` }], isError: true };
        }
      }
    );
  }
}
