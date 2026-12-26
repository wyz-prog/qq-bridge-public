#!/usr/bin/env node
/**
 * E5 · REMP 四维抽检：汇总打分（2026-12-11）
 *
 * 读 docs/情绪一致性抽检-R1-*.md 的人工评分列，算：
 *   · 四维均分（人格 / 情绪 / 记忆 / 关系）——这就是「情绪一致性」基线；
 *   · 与影子判定的一致率——写进 state/emotion-phase2-review.json，供
 *     scripts/emotion-phase2-gate.mjs 当第二阶段的人工门槛。
 *
 * 人工列空着时，允许回退到 state/emotion-review-ai.json（AI 初评，仅作参考）；
 * 报告会分开标注「人工 / AI 参考」各自占多少，不把参考分冒充人工结论。
 *
 * 用法：node scripts/emotion-review-score.mjs [--file docs/xxx.md] [--check]
 *   --check 只算不写 state/emotion-phase2-review.json（默认写）
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const CHECK_ONLY = args.includes('--check');
const FILE = path.resolve(argOf('--file', `docs/情绪一致性抽检-R1-${new Date().toISOString().slice(0, 10)}.md`));
const AI = path.resolve('state/emotion-review-ai.json');
const OUT = path.resolve('state/emotion-phase2-review.json');
const DIMS = ['persona', 'emotion', 'memory', 'relation'];

const scoreOf = (v) => {
  const n = Number(String(v ?? '').trim());
  return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null;
};
const agreeOf = (v) => {
  const s = String(v ?? '').trim();
  if (/^(是|y|yes|✓|对|一致)$/i.test(s)) return true;
  if (/^(否|n|no|×|错|不一致)$/i.test(s)) return false;
  return null;
};

if (!fs.existsSync(FILE)) {
  console.log(`找不到抽检表：${FILE}\n先跑 node scripts/emotion-review-sample.mjs 生成。`);
  process.exit(1);
}
const aiMap = (() => {
  if (!fs.existsSync(AI)) return {};
  try {
    const j = JSON.parse(fs.readFileSync(AI, 'utf8'));
    const m = {};
    for (const it of Array.isArray(j.items) ? j.items : []) m[String(it.id)] = it;
    return m;
  } catch { return {}; }
})();

const rows = fs.readFileSync(FILE, 'utf8').split(/\r?\n/);
const parsed = [];
for (const line of rows) {
  if (!/^\|\s*\d{2}\s*\|/.test(line)) continue;
  // 只按未转义的竖线切（原话里可能有 \|）
  const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((s) => s.trim());
  if (cells.length < 10) continue;
  const [id, time, sender, text, judge, persona, emotion, memory, relation, agree] = cells;
  const manual = {
    persona: scoreOf(persona), emotion: scoreOf(emotion), memory: scoreOf(memory), relation: scoreOf(relation), agree: agreeOf(agree)
  };
  const ai = aiMap[id] || {};
  const used = {
    persona: manual.persona ?? scoreOf(ai.persona),
    emotion: manual.emotion ?? scoreOf(ai.emotion),
    memory: manual.memory ?? scoreOf(ai.memory),
    relation: manual.relation ?? scoreOf(ai.relation),
    agree: manual.agree ?? (typeof ai.agree === 'boolean' ? ai.agree : agreeOf(ai.agree))
  };
  const manualCount = DIMS.filter((d) => manual[d] !== null).length + (manual.agree === null ? 0 : 1);
  const source = manualCount >= 5 ? 'manual' : (manualCount === 0 && Object.keys(ai).length ? 'ai' : 'mixed');
  parsed.push({ id, time, sender, text, judge, manual, used, source });
}

const complete = parsed.filter((r) => DIMS.every((d) => r.used[d] !== null) && r.used.agree !== null);
const dims = {};
for (const d of DIMS) {
  const vals = complete.map((r) => r.used[d]);
  dims[d] = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : 0;
}
const agreed = complete.filter((r) => r.used.agree === true).length;
const total = complete.length;
const rate = total ? Math.round((agreed / total) * 10000) / 10000 : 0;
const srcCount = { manual: 0, ai: 0, mixed: 0 };
for (const r of complete) srcCount[r.source] += 1;

const label = { persona: '人格', emotion: '情绪', memory: '记忆', relation: '关系' };
console.log(`抽检表：${FILE}`);
console.log(`已评条目：${total} / ${parsed.length}（人工 ${srcCount.manual} · 混合 ${srcCount.mixed} · AI 参考 ${srcCount.ai}）`);
if (total) {
  console.log(`四维均分：${DIMS.map((d) => `${label[d]} ${dims[d]}`).join('  ')}`);
  console.log(`综合分（四维平均）：${Math.round((DIMS.reduce((a, d) => a + dims[d], 0) / DIMS.length) * 100) / 100} / 5`);
  console.log(`与影子判定一致：${agreed}/${total} = ${(rate * 100).toFixed(1)}%（门槛 75%）`);
}
if (total < 20) console.log(`⚠️ 方案要求每批 20 条，当前 ${total} 条；不足 20 时结论只作参考。`);
if (srcCount.ai || srcCount.mixed) console.log('⚠️ 含 AI 参考分：请人工复核后在表格里覆盖，再重跑本脚本。');

if (CHECK_ONLY) {
  console.log('（--check：未写 state/emotion-phase2-review.json）');
  process.exit(0);
}
if (!total) {
  console.log('没有可汇总的评分，未写文件。');
  process.exit(1);
}
fs.writeFileSync(OUT, JSON.stringify({
  total,
  agreed,
  rate,
  dims,
  baseline: Math.round((DIMS.reduce((a, d) => a + dims[d], 0) / DIMS.length) * 100) / 100,
  source: srcCount.ai ? 'ai-assisted' : 'manual',
  file: path.basename(FILE),
  at: new Date().toISOString()
}, null, 2));
console.log(`已写 ${OUT}`);
