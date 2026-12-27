#!/usr/bin/env node
/**
 * kb-reuse-snapshot.mjs —— 每天给「复用率 + Revise 环」落一行时间序列（2026-12-15）
 *
 * 为什么需要它：
 *   成熟度七格里，「绩效评估」停在 0.5 的理由只有一条——**缺跨周趋势**，单个快照看不出
 *   「库开始被复用」到底是发生了还是在退化。现成的日快照 `library-adopt-daily.jsonl` 由
 *   `kb-closeout.mjs` 落，但它只在人主动收工时跑（至今只有 1 行：20261214）。
 *
 * 口径：**不自己算统计**，直接调 `kb-library.mjs adopt-report` 读它印出来的那两行数字。
 *   自己复刻公式必然与源分叉（adopt-from-log 的判据改一次，这里就对不上一次）。
 *   代价是依赖文本格式，所以解析失败要**原样报错并 exit 2**，绝不写半截数据。
 *
 * 只读 kb-library 的状态；唯一副作用是往 .state/kb-reuse-daily.jsonl 追加一行。
 * 同日重复跑只留第一次（append-only，不回头改历史）。
 *
 * 用法：
 *   node scripts/kb-reuse-snapshot.mjs           落今天的行（今天已有则跳过）
 *   node scripts/kb-reuse-snapshot.mjs --show    只打印不写盘
 *   node scripts/kb-reuse-snapshot.mjs --json    机读
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const KB = '/home/user/.workbuddy/kb';
const LIB = path.join(KB, 'kb-library.mjs');
const STATE = path.join(KB, '.state');
const OUT = path.join(STATE, 'kb-reuse-daily.jsonl');
const NODE = process.execPath;

const argv = process.argv.slice(2);
const showOnly = argv.includes('--show');
const asJson = argv.includes('--json');

const ymd = (() => {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
})();

let text = '';
try {
  text = execFileSync(NODE, [LIB, 'adopt-report'], { encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
} catch (e) {
  console.error(`[kb-reuse] 调 adopt-report 失败：${e?.message || e}`);
  process.exit(2);
}

// 露过面 307 条 · 有引用证据 6 条 → 复用率 2%（Wilson 95%: 0.9%~4.2%）· 累计被引用 6 次
const m1 = text.match(/露过面\s*(\d+)\s*条\s*·\s*有引用证据\s*(\d+)\s*条\s*→\s*复用率\s*([\d.]+)%/);
// 用了成不成（Revise 环）：helped 3 · hurt 0 · neutral 0 · inapplicable 0（共 3 次回填）
const m2 = text.match(/helped\s*(\d+)\s*·\s*hurt\s*(\d+)\s*·\s*neutral\s*(\d+)\s*·\s*inapplicable\s*(\d+)/);
if (!m1 || !m2) {
  console.error('[kb-reuse] adopt-report 输出格式不认识，拒绝写盘。原文前 400 字：');
  console.error(text.slice(0, 400));
  process.exit(2);
}

const rec = {
  date: ymd,
  seen: Number(m1[1]),
  cited: Number(m1[2]),
  ratePct: Number(m1[3]),
  helped: Number(m2[1]),
  hurt: Number(m2[2]),
  neutral: Number(m2[3]),
  inapplicable: Number(m2[4]),
  at: new Date().toISOString(),
};

if (asJson) {
  console.log(JSON.stringify(rec));
}

if (!showOnly) {
  let hasToday = false;
  try {
    const tail = fs.readFileSync(OUT, 'utf8').trim().split('\n').slice(-1)[0] || '';
    hasToday = tail.includes(`"date":"${ymd}"`);
  } catch { /* 首次 */ }
  if (hasToday) {
    if (!asJson) console.log(`[kb-reuse] 今天（${ymd}）已有快照，append-only 不覆盖`);
  } else {
    try {
      fs.mkdirSync(STATE, { recursive: true });
      fs.appendFileSync(OUT, JSON.stringify(rec) + '\n');
      if (!asJson) console.log(`[kb-reuse] 已落 ${path.basename(OUT)}：${ymd} 复用 ${rec.cited}/${rec.seen} = ${rec.ratePct}% · helped ${rec.helped}/hurt ${rec.hurt}`);
    } catch (e) {
      console.error(`[kb-reuse] 写盘失败：${e?.message || e}`);
      process.exit(2);
    }
  }
} else if (!asJson) {
  console.log(`[kb-reuse] --show：${ymd} 复用 ${rec.cited}/${rec.seen} = ${rec.ratePct}% · helped ${rec.helped}/hurt ${rec.hurt}`);
}
process.exit(0);
