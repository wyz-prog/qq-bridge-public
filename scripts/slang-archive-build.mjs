#!/usr/bin/env node
// 把黑话冷档（append-only 留痕）重建成本地分片文件 + 索引。幂等，可反复跑。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readArchiveRecords, buildArchiveShards, DEFAULT_SHARD_COUNT } from '../src/slang/slang-archive.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const source = path.resolve(arg('--source', path.join(ROOT, 'state/slang-capped-archive.jsonl')));
const dir = path.resolve(arg('--dir', path.join(ROOT, 'state/slang-archive')));
const shards = Math.max(1, Math.min(256, Number(arg('--shards', DEFAULT_SHARD_COUNT)) || DEFAULT_SHARD_COUNT));
const asJson = argv.includes('--json');

if (!fs.existsSync(source)) {
  console.error(`冷档源文件不存在：${source}`);
  process.exit(1);
}
const records = readArchiveRecords(source);
const res = buildArchiveShards(records, dir, { shards, source });
if (asJson) {
  console.log(JSON.stringify(res, null, 2));
} else {
  console.log(`黑话冷档本地文件已生成：${dir}`);
  console.log(`  原始留痕 ${res.rawRecords} 条 → 去重 ${res.uniqueEntries} 条，分 ${res.shards} 片`);
  console.log(`  索引 index.json / 说明 INDEX.md`);
  const nonEmpty = res.byShard.filter((n) => n > 0).length;
  console.log(`  非空分片 ${nonEmpty}/${res.shards}，最大片 ${Math.max(...res.byShard)} 条`);
  console.log(`  查词：node scripts/slang-archive-query.mjs "活人感"`);
}
