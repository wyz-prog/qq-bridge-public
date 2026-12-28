#!/usr/bin/env node
/**
 * 判据：本地账本「昨日用量」读取，快版本与老实现逐条等价 + 文件缓存真的生效。
 * 2026-12-25 起因：用户报「控制台越用越卡，点开一块十几秒」。量下来 /api/daily-brief 里最大一块是
 * readDayUsage —— 6.8 MB / 24062 行账本，每行都调 bjDay()（Intl 时区格式化）花掉 1366ms。
 * 换纯算术 fastBjDay + 按 size/mtime 的文件级缓存。本判据锁四件事：
 *   ① 等价：2024-01-01 ~ 2027-12-31 每小时抽样，fastBjDay 必须与 bjDay 完全一致
 *   ② 边界：北京 00:00 / 23:59 两侧不串日（UTC 16:00 是北京次日）
 *   ③ 语义：readDayUsage 的 scanned 仍是「有效对象总数」，与老实现同口径
 *   ④ 缓存：同文件同 stamp 第二次读不再解析（用只允许一次的假 fs 证明确实走了缓存）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bjDay, fastBjDay, readDayUsage, aggregateDay, __clearDayUsageCache } from '../src/local-usage.mjs';

// ① 逐小时等价（跨 4 年、含夏令时已废除后的全部日期）
let checked = 0;
for (let t = Date.UTC(2024, 0, 1, 0, 30); t < Date.UTC(2028, 0, 1); t += 3600_000) {
  const a = bjDay(t);
  const b = fastBjDay(t);
  assert.equal(b, a, `t=${new Date(t).toISOString()} fastBjDay=${b} 与 bjDay=${a} 不一致`);
  checked += 1;
}

// ② 跨日边界
assert.equal(fastBjDay(Date.UTC(2026, 11, 24, 15, 59)), '2026-12-24', '北京 23:59 应算当天');
assert.equal(fastBjDay(Date.UTC(2026, 11, 24, 16, 0)), '2026-12-25', 'UTC 16:00 = 北京次日 00:00');
assert.equal(fastBjDay(0), '', '无效时间戳返回空串，不抛错');

// ③ scanned 口径与老实现一致（3 条有效对象、其中 1 条不属当天、1 条 k 不是 base/turn）
const day = '2026-12-24';
const evts = [
  { t: Date.UTC(2026, 11, 24, 2, 0), k: 'base', provider: 'raccoon', b: { cacheHit: 10, output: 5 } },
  { t: Date.UTC(2026, 11, 23, 2, 0), k: 'turn', provider: 'raccoon', b: { cacheHit: 99 } },
  { t: Date.UTC(2026, 11, 24, 3, 0), k: 'evict', provider: 'raccoon', b: { cacheHit: 7 } },
];
const aggLegacy = aggregateDay(evts, day);
assert.equal(aggLegacy.scanned, 3, 'scanned 是有效对象总数');
assert.equal(aggLegacy.raccoon.calls, 1, '只算当天 + base/turn');
assert.equal(aggLegacy.raccoon.tokens, 15);

// ④ 文件缓存：写临时账本，第一次读后把 fs 换成「只允许第一次读」的桩，第二次仍要能出结果
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'day-usage-'));
const file = path.join(tmp, 'token-usage.jsonl');
fs.writeFileSync(file, evts.map((e) => JSON.stringify(e)).join('\n') + '\n');
__clearDayUsageCache();
const first = readDayUsage(file, day);
assert.equal(first.raccoon.calls, 1);
assert.equal(first.scanned, 3);
let readCalls = 0;
const fakeFs = {
  statSync: (p) => fs.statSync(p),
  readFileSync: (p, enc) => { readCalls += 1; return fs.readFileSync(p, enc); },
};
const second = readDayUsage(file, day, fakeFs);
assert.equal(second.raccoon.calls, 1, '缓存命中，结果一致');
assert.equal(readCalls, 0, '缓存命中时不再读文件（readFileSync 一次都没调）');
// 追加一行 → stamp 变 → 必须重新解析
fs.appendFileSync(file, JSON.stringify({ t: Date.UTC(2026, 11, 24, 5, 0), k: 'base', provider: 'qoder', b: { output: 3 } }) + '\n');
const third = readDayUsage(file, day);
assert.equal(third.qoder.calls, 1, '账本追加后必须重新读盘，而不是一直吃旧缓存');
assert.equal(third.scanned, 4);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`✔ local-usage-cache：逐小时等价 ${checked} 个时间点 + 边界 3 + 口径 3 + 缓存命中/失效 4，全部通过`);
