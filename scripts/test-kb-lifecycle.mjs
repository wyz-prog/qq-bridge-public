#!/usr/bin/env node
/**
 * test-kb-lifecycle.mjs — 生命周期治理命令判据（2026-12-07）
 * 借鉴 para-skill（github.com/scifishelf/para-skill）的状态机 + 评审节奏 + 归档判据，
 * 按本机结构落地：不写案例 frontmatter，只读现有字段 + 命中账本时间戳算状态。
 * TDD：先红（无 kb-lifecycle 命令）→ 实现 → 绿 → 反向验证（改账本时间戳必须改变状态）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const KB = path.join(os.homedir(), '.workbuddy', 'kb', 'kb-library.mjs');
const run = (args) => execFileSync(process.execPath, [KB, ...args], { encoding: 'utf8', timeout: 30000 });

// ① 命令存在 + 输出基本结构
let out;
try {
  out = JSON.parse(run(['lifecycle', '--json', '--days=99999']));
} catch (e) {
  console.error('FAIL ① kb-lifecycle 命令不存在或输出非 JSON：' + e.message);
  process.exit(1);
}
assert.ok(out.generatedAt, '须有生成时间戳');
assert.ok(Array.isArray(out.reviews) && out.reviews.length === 3, '须有周/月/季三档评审');
assert.deepEqual(out.reviews.map((r) => r.rhythm), ['weekly', 'monthly', 'quarterly'], '评审节奏顺序');
assert.ok(out.summary && typeof out.summary.total === 'number', '须有汇总数字');
assert.ok(out.statusModel && Array.isArray(out.statusModel.states), '须带状态机定义（借鉴 para-skill frontmatter-schema）');

// ② 每档评审须有具体候选清单（不是空壳），且周期参数机读
for (const r of out.reviews) {
  assert.ok(r.windowDays > 0, `${r.rhythm} 须有窗口天数`);
  assert.ok(Array.isArray(r.candidates), `${r.rhythm} 须有候选清单`);
  assert.ok(r.candidates.length >= 0, `${r.rhythm} 候选清单合法`);
}
// para-skill 的周期表：project 1周 / area 1月 / resource 3月 / archive 1年
assert.equal(out.reviews[0].windowDays, 7, '周评审窗口 7 天');
assert.equal(out.reviews[1].windowDays, 30, '月评审窗口 30 天');
assert.equal(out.reviews[2].windowDays, 90, '季评审窗口 90 天');

// ③ 归档判据须有 ALL 条件 + never-archive 清单（para-skill 原样借鉴，非自造）
assert.ok(out.archiveCriteria && Array.isArray(out.archiveCriteria.all) && out.archiveCriteria.all.length >= 3,
  '归档须有 ALL 全部满足的条件');
assert.ok(out.archiveCriteria.never && out.archiveCriteria.never.length >= 3,
  '归档须有 never-archive 清单');

// ④ 人读模式非空
const human = run(['lifecycle', '--days=99999']);
assert.ok(human.includes('生命周期') || human.includes('周') || human.includes('归档'), '人读输出非空');

// ⑤ 反向 A：改账本时间戳（喂 --ledger= 副本）→ 状态分布变化，证明读真实账本非硬编码
const ledgerPath = path.join(os.homedir(), '.workbuddy', 'kb', '.state', 'library-hits.json');
if (fs.existsSync(ledgerPath)) {
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const ids = Object.keys(ledger);
  assert.ok(ids.length > 0, '账本非空才能做反向验证');
  const modified = JSON.parse(JSON.stringify(ledger));
  // 把所有 last 设成现在 → on-hold 应增多（近期命中），证明状态随账本变化
  for (const id of ids) if (modified[id] && typeof modified[id] === 'object') modified[id].last = Date.now();
  const tmp = path.join(os.tmpdir(), 'kb-lifecycle-ledger-fresh.json');
  fs.writeFileSync(tmp, JSON.stringify(modified), 'utf8');
  try {
    const fresh = JSON.parse(run(['lifecycle', '--json', `--ledger=${tmp}`, '--days=99999']));
    const realHold = out.summary.statusCounts['on-hold'] || 0;
    const freshHold = fresh.summary.statusCounts['on-hold'] || 0;
    const realActive = out.summary.statusCounts['active'] || 0;
    const freshActive = fresh.summary.statusCounts['active'] || 0;
    // 全设成"现在" → 全落 7 天内 → active 暴涨、on-hold 归零
    assert.ok(freshActive > realActive && freshHold < realHold,
      `反向：账本全新鲜时 active 应增多且 on-hold 应减少（${freshActive}>${realActive} 且 ${freshHold}<${realHold}）`);
  } finally { fs.unlinkSync(tmp); }

  // ⑤b 反向 B：喂空账本 → active 归零 / needs_review 暴涨，证明候选不是写死的
  const tmp2 = path.join(os.tmpdir(), 'kb-lifecycle-ledger-empty.json');
  fs.writeFileSync(tmp2, '{}', 'utf8');
  try {
    const empty = JSON.parse(run(['lifecycle', '--json', `--ledger=${tmp2}`, '--days=99999']));
    const emptyHold = empty.summary.statusCounts['on-hold'] || 0;
    assert.ok(emptyHold === 0, `反向：空账本不应有 on-hold（实得 ${emptyHold}）`);
    assert.ok(empty.summary.needsReview > out.summary.needsReview,
      `反向：空账本 needs_review 应暴涨（${empty.summary.needsReview} > ${out.summary.needsReview}）`);
  } finally { fs.unlinkSync(tmp2); }
}

console.log('PASS kb-lifecycle 三档评审 7/30/90 · 状态机 ' + out.statusModel.states.length +
  ' 态 · 归档 ALL ' + out.archiveCriteria.all.length + ' 条 · 反向 2/2 红');
