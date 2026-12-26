// 话题新鲜度引擎自测：轮换、冷却、节流、问句回避、账本落盘
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickFreshAngle, DEFAULT_ANGLES, readTopicLedger } from '../src/topic-freshness.js';

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`✓ ${name}`); }
  else { fail += 1; console.log(`✗ ${name} ${extra}`); }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-'));
const ledger = path.join(dir, 'topic-ledger.json');
const now = Date.now();

// 1) 第一次必给，且不会和最近三次重样
const first = pickFreshAngle({ recentTexts: ['嗯嗯', '那张图我看到啦'], ledgerPath: ledger, now });
ok('首次给出角度', !!first && !!first.text, JSON.stringify(first));
ok('文本带方向不带台词', !!first && first.text.includes('【想换个角度】') && first.text.includes('别解释为什么要换'));

// 2) 节流：20 分钟内再调直接 null（省钱）
const second = pickFreshAngle({ recentTexts: ['嗯嗯'], ledgerPath: ledger, now: now + 5 * 60 * 1000 });
ok('20 分钟节流命中静默', second === null);

// 3) 超过节流但仍在 45 分钟冷却内 → 必须换一个角度
const third = pickFreshAngle({ recentTexts: ['嗯嗯'], ledgerPath: ledger, now: now + 25 * 60 * 1000 });
ok('冷却期内换角度不重样', !!third && third.angle.id !== first.angle.id, `${first?.angle?.id} -> ${third?.angle?.id}`);

// 4) 连续三次不重样
const fourth = pickFreshAngle({ recentTexts: [], ledgerPath: ledger, now: now + 50 * 60 * 1000 });
const ids = [first?.angle?.id, third?.angle?.id, fourth?.angle?.id];
ok('最近三次角度互不重复', new Set(ids).size === ids.length, ids.join(','));

// 5) 连问了两句 → 不再推追问/二选一
const asked = pickFreshAngle({
  recentTexts: ['你吃了吗？', '今天累不累？', '几点到家呢'],
  ledgerPath: path.join(dir, 'l2.json'),
  now,
  force: true
});
ok('她已经在连问就不推追问角度', !!asked && asked.angle.id !== 'ask-detail' && asked.angle.id !== 'either-or', asked?.angle?.id);

// 6) 账本落盘可读
const back = readTopicLedger(ledger);
ok('账本落盘', Object.keys(back.uses).length >= 3, JSON.stringify(back.uses));

// 7) 冷启动没有账本也不炸
ok('无账本冷启动不炸', !!pickFreshAngle({ recentTexts: [], ledgerPath: path.join(dir, 'nope.json'), now }));

// 8) 角度池覆盖足够多方向（>=8，否则轮一圈就腻）
ok('角度池 >=8 条', DEFAULT_ANGLES.length >= 8, String(DEFAULT_ANGLES.length));

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n话题新鲜度：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);