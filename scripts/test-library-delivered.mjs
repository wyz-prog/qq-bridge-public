#!/usr/bin/env node
/**
 * 判据：项目卡「已交付」段落 → 控制台字段，先红后绿 + 反向验证。
 * 社区口径（2026-12-07）：已完成须有事先约定的完成条件 + 可查证据，完成后保留不删。
 * 本判据锁三件事：
 *   ① 正向：本地生命卡有「已交付」段且每条带证据路径
 *   ② 反向：抹掉 ✅ / 改段名 → 解析为 0 条（证明不是硬编码或关键词猜测）
 *   ③ 贯通：parseCard 带出 done/doneTotal，buildLibrary 聚合 totals.delivered
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseDelivered, parseCard, buildLibrary, collectDelivered } from './library-index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CARD = path.join(
  os.homedir(), '.workbuddy', 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal',
  'knowledge', '90-本地数字生命', '项目卡.md'
);

const md = await readFile(CARD, 'utf8');

// ① 正向（2026-12-16：主卡已把条目搬进同目录副卡，改为「主卡段 + 点名副卡」聚合口径；
//    反向 A/B/C 仍走 parseDelivered 单卡解析，保证不是关键词硬猜）
const delivered = await collectDelivered(CARD, md);
assert.ok(delivered.length >= 6, `已交付段至少 6 条（含副卡），实得 ${delivered.length}`);
for (const d of delivered) {
  assert.ok(/`/.test(d) || d.length >= 12, `每条须带证据路径或足够描述：「${d}」`);
}

// ② 反向 A：抹掉完成标记 → 0 条
const noCheck = md.replace(/✅/g, '');
assert.equal(parseDelivered(noCheck).length, 0, '反向：抹掉 ✅ 后不应算已交付');

// ② 反向 B：段落名挪走 → 0 条（段落归位，不靠全文关键词猜）
const noSection = md.replace(/^## 已交付[^\n]*$/m, '## 随便换个名');
assert.equal(parseDelivered(noSection).length, 0, '反向：段名不符不应算已交付');

// ② 反向 C：空段 → 0 条
assert.equal(parseDelivered('# 测试\n\n## 已交付\n\n> 只有引用说明\n').length, 0, '反向：空段不应算已交付');

// ③ 贯通
const card = await parseCard(CARD);
assert.equal(card.doneTotal, delivered.length, 'parseCard.doneTotal 与段落解析同源');
assert.deepEqual(card.done, delivered.slice(0, 8), 'parseCard.done 与段落解析同源');
const lib = await buildLibrary();
assert.ok(lib.totals.delivered >= delivered.length, 'buildLibrary.totals.delivered 聚合了本项目');

console.log(`PASS 已交付 ${delivered.length} 条 · 全库 ${lib.totals.delivered} 条 · 反向 3/3 红`);
