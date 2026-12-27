#!/usr/bin/env node
// 好感度判定评测门禁（2026-11-26）——node scripts/verify-affinity-judge.mjs
//
// 干什么：拿带标注的评测集跑现行判定，输出误扣/漏记清单，并按阈值决定退出码。
//
// 判据口径（关键）：
//   记账只关心「这条是不是在骂她」，所以**二分类共识**就是硬判据：
//     两个模型都判 attack        → 真骂（规则判了 = 命中；规则没判 = 漏记）
//     两个模型都判非 attack      → 不是骂（规则判了 = 误扣，最伤）
//     两模型在六分类上不一致但二分类一致（如 playful vs other）→ 仍算一致
//   只有单一模型标注的条目 → 暂定判据（单独统计，不与硬判据混算）
//
// 用法：
//   node scripts/verify-affinity-judge.mjs
//   node scripts/verify-affinity-judge.mjs --max-fp 0.05 --list-fp
//   node scripts/verify-affinity-judge.mjs --semantic     # 附带语义引擎对照
import fs from 'node:fs';
import path from 'node:path';
import { classifyMessage } from '../src/affinity/affinity-lib.js';
import { createAffinitySemanticJudge, resolveSemanticConfig } from '../src/affinity/affinity-semantic.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\//, ''), '..');
const IN = path.join(ROOT, 'data', 'affinity-eval', 'eval-labeled.jsonl');
const args = process.argv.slice(2);
const argOf = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const MAX_FP = Number(argOf('--max-fp', '0.05'));
const LIST_FP = args.includes('--list-fp');

if (!fs.existsSync(IN)) { console.log('NO_EVAL_SET: ' + IN); process.exit(2); }
const rows = fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
if (!rows.length) { console.log('EMPTY_EVAL_SET'); process.exit(2); }

/** 把一行标注整理成：二分类共识 + 六分类共识 + 模型数。 */
function consensus(r) {
  const votes = Object.entries(r.votes || {});
  const labels = votes.map(([, v]) => String(v).split('/')[0]);
  const known = labels.length;
  const atk = labels.filter((l) => l === 'attack').length;
  const binaryAgree = known >= 2 && (atk === 0 || atk === known);
  const sixAgree = known >= 2 && new Set(votes.map(([, v]) => v)).size === 1;
  const label = binaryAgree ? (atk > 0 ? 'attack' : 'non-attack')
    : known === 1 ? (labels[0] === 'attack' ? 'attack' : 'non-attack')
      : '';
  return { known, atk, binaryAgree, sixAgree, label, provisional: !binaryAgree && known >= 1 };
}

const hard = [], provisional = [], disputed = [];
for (const r of rows) {
  const c = consensus(r);
  if (c.binaryAgree) hard.push({ r, c });
  else if (c.provisional) provisional.push({ r, c });
  else disputed.push({ r, c });
}

const tp = [], fp = [], fn = [], tn = [];
for (const { r, c } of hard) {
  const v = classifyMessage(r.text);
  const ruleAttack = v.attack;
  if (c.label === 'attack') { if (ruleAttack) tp.push({ r, v }); else fn.push({ r, v }); }
  else { if (ruleAttack) fp.push({ r, v }); else tn.push({ r, v }); }
}
const n = hard.length || 1;
const fpRate = fp.length / n;
const recall = tp.length / (tp.length + fn.length || 1);
const precision = tp.length / (tp.length + fp.length || 1);

console.log('== 好感度判定评测 ==');
console.log('硬判据（两模型「是不是骂」一致）' + hard.length + ' 条 · 暂定（单模型）' + provisional.length + ' 条 · 六分类分歧 ' + disputed.length + ' 条');
console.log('规则判攻击 ' + (tp.length + fp.length) + ' 条，其中真骂 ' + tp.length + ' → **误扣 ' + fp.length + ' 条（' + (fpRate * 100).toFixed(1) + '%）**');
console.log('真骂共 ' + (tp.length + fn.length) + ' 条 → 漏记 ' + fn.length + ' 条');
console.log('攻击判定 precision=' + (precision * 100).toFixed(1) + '% recall=' + (recall * 100).toFixed(1) + '%');
if (provisional.length) {
  let pFp = 0;
  for (const { r } of provisional) { const v = classifyMessage(r.text); if (v.attack && r.label !== 'attack') pFp++; }
  console.log('（暂定判据里另有 ' + pFp + ' 条疑似误扣，未计入上面数字）');
}

if (fp.length && (LIST_FP || true)) {
  console.log('\n-- 误扣分明细（最伤：她会对无辜的人冷脸）--');
  for (const { r, v } of fp) console.log('  [' + r.id + '] ' + r.sender + ' | 规则判 ' + v.types.join('/') + ' | 标注=' + (r.votes ? Object.values(r.votes).join(' / ') : '') + ' | ' + String(r.text).replace(/\n/g, ' ').slice(0, 100));
}
if (fn.length) {
  console.log('\n-- 漏记分明细（真骂没记账）--');
  for (const { r } of fn) console.log('  [' + r.id + '] ' + r.sender + ' | ' + String(r.text).replace(/\n/g, ' ').slice(0, 100));
}

if (args.includes('--semantic')) {
  const idxPath = argOf('--index', path.join(ROOT, 'data', 'affinity-eval', 'sample-index.json'));
  if (!fs.existsSync(idxPath)) {
    console.log('\n[语义] 样例库不存在，跳过。先跑：node scripts/build-affinity-sample-index.mjs');
  } else {
    const index = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    const scfg = { ...resolveSemanticConfig({}), enabled: true, shadow: true };
    const judge = createAffinitySemanticJudge({ index, config: scfg, log: (m) => console.error(m) });
    let sTp = 0, sFp = 0, sFn = 0, sSkip = 0, sLlm = 0, sVec = 0, sDis = 0;
    const EVAL_SPLIT = argOf('--eval-split', 'all');
    const idxOf = (id) => Number(String(id).replace(/\D/g, '')) || 0;
    const evalRows = EVAL_SPLIT === 'all' ? hard : hard.filter(({ r }) => (idxOf(r.id) % 2 === 0 ? 'even' : 'odd') === EVAL_SPLIT);
    console.log('（评测子集 ' + EVAL_SPLIT + '，' + evalRows.length + ' 条）');
    for (const { r } of evalRows) {
      const v = await judge.judge(r.text, { prev: r.prev || [] });
      if (!v.label) { sSkip++; continue; }
      if (v.method === 'vector') sVec++; else sLlm++;
      // 语义引擎给的是六分类标签 → 折成二分类再比（记账只关心「是不是骂」）
      const semBinary = v.label === 'attack' ? 'attack' : 'non-attack';
      const gt = c0(r);
      const isAttack = semBinary === 'attack';
      if (gt === 'attack') { if (isAttack) sTp++; else sFn++; }
      else if (isAttack) sFp++;
      if (semBinary !== gt) sDis++;
    }
    const n2 = evalRows.length || 1;
    console.log('\n== 语义引擎对照（' + evalRows.length + ' 条硬判据）==');
    console.log('走向量近邻 ' + sVec + ' · 走LLM兜底 ' + sLlm + ' · 判不出不记账 ' + sSkip);
    console.log('与标注一致 ' + (n2 - sDis) + ' 条（' + ((n2 - sDis) / n2 * 100).toFixed(1) + '%），不一致 ' + sDis);
    console.log('语义侧：真骂命中 ' + sTp + ' · 误扣 ' + sFp + '（' + (sFp / n2 * 100).toFixed(1) + '%） · 漏记 ' + sFn);
    if (sFp === 0 && sTp === 0 && sFn === 0) console.log('（硬判据里真骂为 0 → 语义侧的 TP/FN 天然为 0，重点看「误扣」与「一致率」）');
  }
}
function c0(r) { const c = consensus(r); return c.label; }

const ok = fpRate <= MAX_FP;
console.log('\n门禁：误扣率 ' + (fpRate * 100).toFixed(1) + '% vs 阈值 ' + (MAX_FP * 100).toFixed(1) + '% → ' + (ok ? 'PASS' : 'FAIL'));
process.exit(ok ? 0 : 1);
