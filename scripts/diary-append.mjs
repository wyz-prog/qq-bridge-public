#!/usr/bin/env node
// diary-append.mjs — 给日记追加一篇（2026-11-27 起；2026-12-01 起只有一本）
//
// 用途：QQ 私聊 / QQ 群聊 的每晚兜底闹钟用，也可本地手动补写。
// 写法和桥接的 qq_diary_append 完全一致（同一份 scene-diary.js），不会写出两种格式。
// --scene 只剩标签意义（家 / 私聊 / 群聊），落盘都是同一本 diary/YYYY-MM-DD.md。
//
// 两种落盘路径：
//   1. 直接追加（本地/桥接进程环境，能写 ~/.dsh）——立即生效；
//   2. 如果被沙箱挡住（闹钟会话 workspace-write 写不进 ~/.dsh），自动投递到
//      shared/journal/diary-inbox，由桥接每分钟取走写入。这样闹钟不用改 ACL。
//
// 用法：
//   node scripts/diary-append.mjs --scene=private --text "正文…"
//   node scripts/diary-append.mjs --scene=group  --append        （正文从 stdin 读，适合长文）
//   可选 --date=YYYY-MM-DD 补写某天（默认今天，Asia/Shanghai）
import fs from 'node:fs';
import path from 'node:path';
import { appendSceneDiary, diaryInboxDir, SCENES, sceneLabel } from '../src/scene-diary.js';

const argv = process.argv.slice(2);
const val = (name, fallback = '') => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
};

const scene = val('scene');
if (!SCENES[scene]) {
  console.error(`--scene 必须是 ${Object.keys(SCENES).join(' / ')}`);
  process.exit(2);
}

let text = val('text');
if (!text && argv.includes('--append')) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  text = Buffer.concat(chunks).toString('utf8');
}
if (!String(text || '').trim()) {
  console.error('没有内容可写：用 --text "…" 或 --append 从 stdin 读');
  process.exit(3);
}

const date = val('date') || undefined;
const res = appendSceneDiary(scene, text, { date });
if (res.ok) {
  console.log(`已写入 ${sceneLabel(scene)} 日记：${res.date}（${res.bytes} 字节）→ ${res.file}`);
  process.exit(0);
}

// 直写失败（多半是沙箱）→ 投递到共享投递箱，桥接取走再写
try {
  const dir = diaryInboxDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${scene}-${date || 'today'}-${Date.now()}-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ scene, date: date || null, text: String(text) }), 'utf8');
  console.log(`直写被挡（${res.error}），已投递到桥接：${file}`);
} catch (error) {
  console.error(`写入失败：${res.error}；投递也失败：${error?.message ?? error}`);
  process.exit(1);
}
