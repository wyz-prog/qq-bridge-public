#!/usr/bin/env node
// 查黑话冷档本地文件（精确词走索引单片，模糊词扫全片）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryArchiveShards } from '../src/slang/slang-archive.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const dir = path.resolve(arg('--dir', path.join(ROOT, 'state/slang-archive')));
// 位置参数必须跳过「--limit 5」这类 flag 的值，否则会把 5 当成查询词。
const valueFlags = new Set(['--dir', '--limit', '--q', '--source', '--shards']);
let positional = '';
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--json') continue;
  if (a.startsWith('--')) { if (valueFlags.has(a)) i += 1; continue; }
  if (!positional) positional = a;
}
const q = String(arg('--q', positional)).trim();
const limit = Math.max(1, Math.min(100, Number(arg('--limit', 10)) || 10));
const asJson = argv.includes('--json');

if (!q) {
  console.error('用法：node scripts/slang-archive-query.mjs "词" [--limit 10] [--json]');
  process.exit(2);
}
const res = queryArchiveShards(dir, q, { limit });
if (asJson) {
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
if (!res.ok) {
  console.error(`冷档索引不可用（${res.reason}）：先跑 node scripts/slang-archive-build.mjs`);
  process.exit(1);
}
if (!res.total) {
  console.log(`冷档里没查到「${q}」`);
  process.exit(0);
}
console.log(`冷档命中 ${res.total} 条${res.exact ? '（含精确匹配）' : ''}：`);
for (const e of res.entries) {
  console.log(`\n· ${e.content}${e.status === 'confirmed' ? '  [已确认]' : ''}${e.count ? `  出现${e.count}次` : ''}`);
  if (e.meaning) console.log(`  释义：${e.meaning}`);
  if (e.usage) console.log(`  用法：${e.usage}`);
  if (e.example) console.log(`  例：${e.example}`);
  if (e._archivedAt) console.log(`  挤出时间：${e._archivedAt}`);
}
