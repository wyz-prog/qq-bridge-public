#!/usr/bin/env node
// token-ledger.js 拆出「报表层 + 共享小工具」后的接线测试（2026-12-12）
//
// 这一刀和前几次的差别：账本是**同一个内存状态被两份代码读**。函数搬走以后，
// 状态还留在账本本体的闭包里，报表层只能通过 getCtx() 拿。所以这里重点查三件事：
//   1. 对外 API 一个不差（createTokenLedger 返回面 11 个键 + 两个模块级导出）；
//   2. 依赖方向单向（报表层 / 工具层绝不回头 import 账本本体）；
//   3. 状态是「活」的 —— 同一份 getCtx 闭包必须看到 ingest 之后的最新读数，
//      而不是构造那一刻的快照。这一条正是拆分最容易悄悄搞错的地方。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
const importsOf = (f) => read(f).split('\n').filter((l) => /^import\s/.test(l)).join('\n');
const mod = (f) => import(pathToFileURL(path.join(ROOT, 'src', f)).href);

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label} ${extra}`); }
};

const ledger = await mod('token/token-ledger.js');
const util = await mod('token/token-ledger-util.js');
const prices = await import(pathToFileURL(path.join(ROOT, 'src', 'model-prices.js')).href);

console.log('\n【token 账本拆分接线】');

// 1. 模块级导出
ok('pickBucketMs 仍从 token-ledger.js 导出（离线 fixture 在用）', typeof ledger.pickBucketMs === 'function');
ok('BUCKET_LADDER_MS 仍从 token-ledger.js 导出', Array.isArray(ledger.BUCKET_LADDER_MS));
ok('两者与工具层是同一份实现（不是复制了一份常量）',
  ledger.pickBucketMs === util.pickBucketMs && ledger.BUCKET_LADDER_MS === util.BUCKET_LADDER_MS);

// 2. 依赖单向
ok('报表层不 import token-ledger（不然成环）', !/token-ledger\.js/.test(importsOf('token/token-ledger-report.js')));
ok('工具层不 import 任何 token-* （它是叶子）', !/token-ledger/.test(importsOf('token/token-ledger-util.js')));

// 3. 行数都在上帝线以下
for (const f of ['token/token-ledger.js', 'token/token-ledger-report.js', 'token/token-ledger-util.js']) {
  const n = read(f).split('\n').length;
  ok(`${f} ${n} 行 < 800`, n < 800);
}

// 4. 返回面：11 个键一个不少，且类型对
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-split-'));
const t = ledger.createTokenLedger({
  file: path.join(dir, 'ledger.jsonl'),
  log: () => {},
  priceTable: prices.DEFAULT_PRICE_TABLE,
  resolveKey: () => null,
  maxLines: 500,
  now: () => Date.UTC(2026, 11, 7, 4, 0, 0)
});
const FACE = { ingestEvent: 'function', ingestBaseline: 'function', ingestSnapshotRecords: 'function',
  summary: 'function', conversation: 'function', series: 'function', recent: 'function',
  stats: 'function', reset: 'function', compact: 'function', hasSession: 'function', file: 'string' };
const wrong = Object.entries(FACE).filter(([k, ty]) => typeof t[k] !== ty);
ok(`返回面 ${Object.keys(FACE).length} 个键类型正确`, wrong.length === 0, JSON.stringify(wrong));

// 5. 状态是活的：ingest 之后再读，读数必须跟着变（快照式接线的典型故障）
const before = t.summary().totals?.totalTokens ?? 0;
const T0 = Date.UTC(2026, 11, 7, 4, 0, 0);
t.ingestEvent({
  sessionId: 'split-check',
  event: {
    seq: 1,
    time: T0 + 1000,
    type: 'assistant/message',
    data: { turn: 1, step: 1, usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 } }
  }
});
const after = t.summary();
const afterTokens = after.totals?.totalTokens ?? 0;
ok('ingest 之后 summary 立即反映新用量（不是构造时快照）', afterTokens > before, `before=${JSON.stringify(before)} after=${JSON.stringify(afterTokens)}`);
ok('hasSession 认得刚写进去的会话', t.hasSession('split-check') === true);
ok('stats 读得到当前上限（ctx 传的是 maxLines 而不是死数）', (t.stats()?.maxLines ?? t.stats()?.limits?.maxLines) === 500, JSON.stringify(t.stats()).slice(0, 160));

// 6. 桶宽规则没变（同一窗口给同一粒度）
ok('pickBucketMs(7 天, 48 桶) 落在阶梯里', util.BUCKET_LADDER_MS.includes(ledger.pickBucketMs(7 * 864e5, 48)));
ok('窗口越大桶越粗（单调不减）', ledger.pickBucketMs(864e5, 48) <= ledger.pickBucketMs(7 * 864e5, 48));

fs.rmSync(dir, { recursive: true, force: true });

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);