/**
 * worth-shadow-report.mjs — 「这条值不值得回」审计报告（2026-11-20）
 *
 * 社区对标 mezzwynn/Understudy 的 worth.mjs：逐条消息判"值不值得回"+可审计原因。
 * 但我们不重复造评分器——wake-score 的 idleMessage 场景已经就是这件事，
 * 且已跑 1000+ 条影子。这个脚本只读影子文件，把它按 worth 视角重新聚合，
 * 回答三个问题（纯只读，零线上风险）：
 *   ① 评分器判定"值得回"（verdict=pass）的比例与趋势；
 *   ② 每个加减分信号（question/substance/flood/owner/night…）的出现频次与净贡献；
 *   ③ 被压下去的"本该回却没回"候选（有实质内容/主人/问句，但 verdict=hold），
 *      这是切 gate 前必须人工看的——避免把真该回的也省掉。
 *
 * 注意：shadow 模式下影子里的 legacy/would 恒等（decideWake 的 shadow 分支不改行为），
 * 判断"评分器怎么想"只能看 verdict/score/why，不能用 would。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = path.join(root, 'state', 'wake-score-shadow.jsonl');

function load() {
  try {
    return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((r) => r && r.scene === 'idleMessage' && Number.isFinite(r.score));
  } catch { return []; }
}

const rows = load();
if (!rows.length) {
  console.log('worth 审计：无影子数据（wake-score-shadow.jsonl 为空或不存在）');
  process.exit(0);
}

// ① 总体 pass 率
const pass = rows.filter((r) => r.verdict === 'pass').length;
const rate = (pass / rows.length * 100).toFixed(1);
console.log(`=== worth 审计（${rows.length} 条影子）===`);
console.log(`评分器判"值得回" ${pass} 条 / ${rate}%；判"不值得" ${rows.length - pass} 条`);

// ② 信号频次与净贡献（why 形如 "base+20 substance+10 flood-20"）
const signals = new Map();
for (const r of rows) {
  for (const tok of String(r.why || '').split(/\s+/)) {
    const m = /^([a-zA-Z]+)([+-]\d+)$/.exec(tok);
    if (!m || m[1] === 'base' || m[1] === 'jitter') continue;
    const k = m[1];
    const v = Number(m[2]);
    const s = signals.get(k) || { n: 0, sum: 0 };
    s.n++; s.sum += v;
    signals.set(k, s);
  }
}
console.log('\n-- 加减分信号（次数 / 总贡献）--');
for (const [k, s] of [...signals].sort((a, b) => b[1].n - a[1].n)) {
  console.log(`  ${k.padEnd(12)} ${String(s.n).padStart(5)} 次  ${s.sum >= 0 ? '+' : ''}${s.sum}`);
}

// ③ 本该回却被压下的候选：why 含 substance/question/owner/topicMatch，但 verdict=hold
const GOOD = /substance|question|owner|topicMatch/;
const missed = rows.filter((r) => r.verdict === 'hold' && GOOD.test(String(r.why || '')));
console.log(`\n-- 被压下的"本该回"候选：${missed.length} 条（切 gate 前必看）--`);
const byReason = new Map();
for (const r of missed) {
  // 找负分信号当"被谁压下去的"
  const neg = String(r.why || '').split(/\s+/).filter((t) => /-[1-9]/.test(t)).join(' ') || '(仅分数不够)';
  byReason.set(neg, (byReason.get(neg) || 0) + 1);
}
for (const [reason, n] of [...byReason].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
  console.log(`  ${String(n).padStart(4)} 条 ← ${reason}`);
}

// ④ 按会话分组（只给 top，便于定位是哪个窗口）
const byKey = new Map();
for (const r of rows) {
  const s = byKey.get(r.key) || { n: 0, pass: 0 };
  s.n++; if (r.verdict === 'pass') s.pass++;
  byKey.set(r.key, s);
}
console.log('\n-- 按会话 --');
for (const [k, s] of [...byKey].sort((a, b) => b[1].n - a[1].n).slice(0, 10)) {
  console.log(`  ${k.padEnd(24)} ${String(s.n).padStart(5)} 条  值得回 ${s.pass} (${(s.pass / s.n * 100).toFixed(1)}%)`);
}
console.log('\n结论口径：pass 率≈评分器认为"值得开口"的比例。低于旧逻辑放行率说明切 gate 能省消息；');
console.log('被压下的候选若业务上不该省（如主人问句被 flood 冲掉），先调 wake-score 权重再谈切档。');
