#!/usr/bin/env node
// 自己说过的话不该被记两遍：同一句「无 id 自记 + 带 id 补记」会让她以为说了两遍
// （2026-12-24 现场：chat-days 18:04:41 无 id / 18:05:09 同文本带 id）
// 覆盖：
//   D1 记过一次的同一句 → 判为已记
//   D2 换会话不串（同文本不同 key 各算各的）
//   D3 太短的句子（「嗯」「好」）不参与去重，照样能连说
//   D4 超窗口就不算「刚说过」
//   D5 批量挑选：重复的进 skipped，没记过的进 fresh
//   D6 空格差异算同一句（归一化后才比）

import {
  resetSelfSentDedupe, noteSelfSent, isSelfSentRecently, pickUnrecorded,
} from '../src/social/self-sent-dedupe.js';

let pass = 0;
let fail = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
};

const LINE = '汤里那条鱼说自己还没困，捞之前先给它添碗白饭';

// D1：记一次就认
{
  resetSelfSentDedupe();
  noteSelfSent('private:10001', LINE, 1_000);
  check('D1 同会话同文本判为已记', isSelfSentRecently('private:10001', LINE, 2_000), true);
}

// D2：换会话不串
{
  resetSelfSentDedupe();
  noteSelfSent('private:10001', LINE, 1_000);
  check('D2 换会话不算已记', isSelfSentRecently('group:20002', LINE, 2_000), false);
}

// D3：短句不去重
{
  resetSelfSentDedupe();
  check('D3 「嗯」不记账', noteSelfSent('private:10001', '嗯', 1_000), false);
  check('D3 「嗯」不算已记', isSelfSentRecently('private:10001', '嗯', 2_000), false);
}

// D4：窗口外不算
{
  resetSelfSentDedupe();
  noteSelfSent('private:10001', LINE, 1_000);
  check('D4 11 分钟后不算刚说过', isSelfSentRecently('private:10001', LINE, 1_000 + 11 * 60_000), false);
}

// D5：批量挑选
{
  resetSelfSentDedupe();
  noteSelfSent('private:10001', LINE, 1_000);
  const r = pickUnrecorded('private:10001', [LINE, '另一句没记过的完整句子，长度够'], 2_000);
  check('D5 重复进 skipped、新的进 fresh', { skipped: r.skipped, fresh: r.fresh.length }, { skipped: 1, fresh: 1 });
}

// D6：空格差异归一
{
  resetSelfSentDedupe();
  noteSelfSent('private:10001', LINE, 1_000);
  const messy = LINE.replace('，', ' ， ');
  check('D6 多空格也算同一句', isSelfSentRecently('private:10001', messy, 2_000), true);
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
