// DSH 客户端尾部工具函数（2026-12-28 从 dsh-client.js 拆出）
//
// 为什么拆：`src/dsh/dsh-client.js` 正好顶在 src 的 800 行天花板上（file-cap-gate 实测 800/800），
// arch-gate 也把它记成「新生巨型文件」，评分因此从 65 掉到 64。这三段是纯逻辑（不碰 I/O、不发请求），
// 搬出来最小风险：dsh-client.js 仍原样再导出，所有 `import { unwrap } from './dsh/dsh-client.js'`
// 的调用方（bridge-imports-06c/08 等）一个都不用改。
//
// 规矩：这里只放「不依赖 socket/请求」的纯函数；需要连接状态的留在 dsh-client.js。

/** 把 RpcResponse 的结果槽解出来；业务错误直接抛出。 */
export function unwrap(response, label) {
  if (response.result.ok) return response.result.value;
  const { code, message } = response.result.error;
  throw new Error(`${label} failed: ${code}: ${message}`);
}

/** 在会话事件流里收集一次 turn 的 assistant 文本（按 turn 分组）。 */
export function createTurnCollector() {
  const turns = new Map(); // turn -> { text, narration }
  return {
    /** 处理一条 session/event，返回该事件是否终结了一个 turn（此时可取最终文本）。 */
    push(event) {
      if (event.type === 'turn/start') {
        turns.set(event.data.turn, { text: '', narration: '' });
        return null;
      }
      if (event.type === 'assistant/chunk') {
        // 忽略流式分块：assistant/message 携带同一内容的完整组装文本，
        // 两者都累加会导致回复文本翻倍（曾因此把「收到」发成「收到收到」）。
        return null;
      }
      if (event.type === 'assistant/message') {
        const t = turns.get(event.data.turn);
        if (!t) return null;
        const content = event.data.message?.content ?? [];
        let chunk = '';
        for (const block of content) {
          if (block?.type === 'text' && typeof block.text === 'string') chunk += block.text;
        }
        // 带工具调用的那条正文是叙述（「我看看」「等我一下」），不是对对方说的话，
        // 照 dsh-world ecosystem/bridge/bridge.js：有 tool-call 就不算最终回复。
        if (content.some((block) => block?.type === 'tool-call')) t.narration += chunk;
        else t.text += chunk;
        return null;
      }
      if (event.type === 'turn/end') {
        const t = turns.get(event.data.turn);
        turns.delete(event.data.turn);
        if (!t) return null;
        // 整回合只说叙述、一句正文都没有时退回叙述，免得一个字都发不出去。
        const narrationOnly = !t.text.trim() && !!t.narration.trim();
        return {
          turn: event.data.turn,
          reason: event.data.reason,
          text: narrationOnly ? t.narration : t.text,
          narrationOnly,
        };
      }
      return null;
    },
    has(turn) {
      return turns.has(turn);
    },
    /** 当前仍在跟踪（有 start 无 end）的回合数。供调用方判断 collector 是否已成空壳。 */
    size() {
      return turns.size;
    }
  };
}

/** 从 assistant 消息的 ContentBlock[] 中提取纯文本。 */
export function blocksToText(content) {
  return (content ?? [])
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
}
