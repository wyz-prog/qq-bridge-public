#!/usr/bin/env node
// mcp-qq-diary.js — 鲸鲸小吉的长期记事本（SQLite，仅本地）
//
// 设计目标（老大 2026-10-24 指定）：
//   1. 只记重要节点：人生事件、约定、老大的重要事实、她的喜恶——不记流水账
//   2. 平时不注入：这条不进每轮 prompt，零 token 占用
//   3. 记不得才翻：想不起某件事时主动查询，检索结果按需返回
//
// 存储：D:/qq-bridge/state/diary.db（SQLite，node:sqlite 内置，无需安装）
// 只在私聊场景使用由人设卡约束（工具层面无法感知会话类型）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

// 2026-12-20 修：本文件在 src/mcp/ 子目录，ROOT 须上跳两级到仓库根（原先单跳落到 src/，state/diary.db 拼成 src/state 不存在）。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DB_PATH = path.join(ROOT, 'state', 'diary.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    keywords TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_memories_keywords ON memories(keywords);
  CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category);
`);

const CATEGORIES = {
  milestone: '重要节点（人生事件：第一次做的事、生日、纪念日、重要变化）',
  promise: '约定（和老大的约定、答应过的事、待兑现的承诺）',
  owner_fact: '老大的事（老大的重要事实：计划、喜恶、背景、关系）',
  preference: '我的喜恶（她自己确认过的偏好、雷点、习惯）',
  other: '其他值得长期记住的事'
};

const server = new McpServer({ name: 'qq-diary', version: '1.0.0' });

function fmtRow(r) {
  return `[${r.id}] ${r.created_at} 【${r.category}】${r.content}${r.keywords ? `（关键词：${r.keywords}）` : ''}`;
}

server.tool(
  'qq_diary_write',
  '写一条长期记忆到自己的记事本。只在真正重要的节点才用（重要事件、约定、老大的重要事实），日常闲聊禁止写入。写之前可先 qq_diary_search 查重，避免重复。',
  {
    category: z.enum(Object.keys(CATEGORIES)).describe(`分类：${Object.entries(CATEGORIES).map(([k, v]) => `${k}=${v}`).join('；')}`),
    content: z.string().min(2).max(500).describe('要记住的事，一句话写清时间/人物/事件'),
    keywords: z.string().max(100).optional().describe('便于日后检索的关键词，空格分隔（如「生日 10月 老大」）')
  },
  async ({ category, content, keywords }) => {
    try {
      const dup = db.prepare('SELECT id, created_at FROM memories WHERE category = ? AND content = ? LIMIT 1').get(category, content);
      if (dup) return { content: [{ type: 'text', text: `这条已经记过了（#${dup.id}，${dup.created_at}），没有重复写入。` }] };
      const r = db.prepare('INSERT INTO memories (category, content, keywords) VALUES (?, ?, ?)').run(category, content, keywords ?? '');
      return { content: [{ type: 'text', text: `已记入记事本 #${r.lastInsertRowid} 【${CATEGORIES[category] ?? category}】${content}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `写入失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_diary_search',
  '翻自己的记事本：按关键词检索长期记忆。只在你想不起来某件事、或老大提到过去的事需要确认时才用，日常对话不要调用。',
  {
    query: z.string().min(1).max(100).describe('关键词（匹配内容或关键词字段，多个词用空格分隔，任意命中即返回）'),
    limit: z.number().int().min(1).max(50).optional().describe('最多返回条数（默认 10）')
  },
  async ({ query, limit }) => {
    try {
      const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 5);
      if (!words.length) return { content: [{ type: 'text', text: '请给至少一个关键词。' }] };
      const rows = db.prepare(
        `SELECT * FROM memories WHERE ${words.map(() => '(content LIKE ? OR keywords LIKE ?)').join(' OR ')}
         ORDER BY id DESC LIMIT ?`
      ).all(...words.flatMap(w => [`%${w}%`, `%${w}%`]), limit ?? 10);
      if (!rows.length) return { content: [{ type: 'text', text: `记事本里没找到和「${query}」相关的记录。` }] };
      return { content: [{ type: 'text', text: `找到 ${rows.length} 条：\n${rows.map(fmtRow).join('\n')}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `检索失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_diary_recent',
  '翻自己的记事本：按时间倒序看最近写入的记录。偶尔想回顾时用，不要每次对话都调用。',
  { limit: z.number().int().min(1).max(50).optional().describe('条数（默认 10）') },
  async ({ limit }) => {
    try {
      const rows = db.prepare('SELECT * FROM memories ORDER BY id DESC LIMIT ?').all(limit ?? 10);
      if (!rows.length) return { content: [{ type: 'text', text: '记事本还是空的。' }] };
      return { content: [{ type: 'text', text: `最近 ${rows.length} 条：\n${rows.map(fmtRow).join('\n')}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_diary_forget',
  '从记事本删除一条记忆（写错了或老大要求忘掉时用）。需要精确的编号。',
  { id: z.number().int().describe('要删除的记录编号（从检索结果里拿到）') },
  async ({ id }) => {
    try {
      const r = db.prepare('DELETE FROM memories WHERE id = ?').run(id);
      return r.changes > 0
        ? { content: [{ type: 'text', text: `已删除 #${id}。` }] }
        : { content: [{ type: 'text', text: `记事本里没有 #${id} 这条。` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `删除失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

server.tool(
  'qq_diary_stats',
  '看记事本的概况：总共记了多少条、各分类多少（只读，开销极小）。',
  {},
  async () => {
    try {
      const total = db.prepare('SELECT COUNT(*) AS n FROM memories').get().n;
      const byCat = db.prepare('SELECT category, COUNT(*) AS n FROM memories GROUP BY category').all();
      const lines = byCat.map(r => `  ${r.category}: ${r.n} 条`);
      return { content: [{ type: 'text', text: `记事本共 ${total} 条。\n${lines.join('\n')}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `统计失败：${error?.message ?? error}` }], isError: true };
    }
  }
);

await server.connect(new StdioServerTransport());
