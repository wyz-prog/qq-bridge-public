// 情绪账本只读工具（2026-12-15 从 src/mcp-snowluma-safe.js 第 406-456 行整段搬出，第四刀）。
// 为什么单独一刀：它只读情绪库、不发送、不碰白名单，依赖面最窄（getConfig + ROOT + path）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { getConfig } from './mcp-snowluma-core.mjs';
import { serializeModelData } from '../qq-model-view.js';

// 2026-12-20 修：本文件在 src/mcp/ 子目录，ROOT 须上跳两级到仓库根（原先单跳落到 src/，默认 emotion.db 拼成 src/state 不存在）。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// 情绪库位置：与桥接共用同一个 SQLite 文件（桥接写、这里只读）。
// 默认 state/emotion.db，可用 config.json 的 socialV2.emotion.dbPath 覆盖（支持绝对路径）。
function emotionDbPath() {
  const rel = String(getConfig().socialV2?.emotion?.dbPath ?? 'state/emotion.db');
  return path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
}


export function registerEmotionTool(server) {
  server.tool(
    'qq_emotion',
    '查你自己的情绪账本（只读）。不是查别人对你的看法，是查你自己此刻到底是什么状态。\n'
    + 'action="events"（默认）：最近发生了哪些让情绪变动的事 —— 谁惹你了、谁夸你了、谁在亲近你。\n'
    + 'action="people"：最近跟谁说过话、聊得多不多。\n'
    + 'action="feeling"：你对某个具体的人是什么感觉（要传 qq）。\n'
    + 'action="mood"：你现在整体的底色（跟具体某个人无关，是整个人的状态）。\n'
    + '什么时候用：当你隐约觉得自己对某个人有点冲/有点冷，想知道「这是不是我真对他有意见，还是我今天整体就不太对」——先查 mood，再查 feeling。',
    {
      action: z.enum(['events', 'people', 'feeling', 'mood', 'count']).optional()
        .describe('默认 events'),
      qq: z.string().optional().describe('action=feeling/events 时用：对方 QQ'),
      type: z.enum(['attack', 'attack_dirty', 'hurt_owner', 'apology', 'praise', 'affection', 'laughter', 'worry', 'tease']).optional()
        .describe('只看某一类事件'),
      since_hours: z.number().optional().describe('只看最近多少小时'),
      limit: z.number().optional().describe('最多几条，默认 20，上限 200')
    },
    async ({ action = 'events', qq, type, since_hours, limit }) => {
      try {
        // 动态 import：本文件会被若干离线回归用 vm/new Function 求值，
        // 顶层 import node:sqlite 会直接把这些测试打红。
        const { createPeopleEmotion } = await import('../emotion/emotion-people.js');
        const pe = createPeopleEmotion({
          dbPath: emotionDbPath(),
          getConfig,
          log: () => {},
          readOnly: true
        });
        if (!pe.available) {
          pe.close();
          return { content: [{ type: 'text', text: '情绪库还没建立（或暂时读不到）。等跟人说过话之后再看。' }] };
        }
        const q = { action, qq, type, limit: limit ?? 20 };
        if (Number.isFinite(Number(since_hours)) && Number(since_hours) > 0) {
          q.since = Date.now() - Number(since_hours) * 3600 * 1000;
        }
        const data = pe.selfQuery(q);
        pe.close();
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `查情绪失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );
}
