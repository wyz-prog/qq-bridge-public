#!/usr/bin/env node
// 人工仲裁清单（2026-11-26）——把两模型标注不一致的条目导成一份可快速过目的清单。
// 用法：node scripts/affinity-eval-dispute.md.mjs > docs/好感度评测-待仲裁清单.md
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\//, ''), '..');
const IN = path.join(ROOT, 'data', 'affinity-eval', 'eval-labeled.jsonl');
const rows = fs.existsSync(IN) ? fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
const dis = rows.filter((r) => !r.agree);
console.log('# 好感度评测 · 待人工仲裁清单\n');
console.log('生成时间：' + new Date().toLocaleString('zh-CN') + '　｜　待仲裁 ' + dis.length + ' 条 / 共 ' + rows.length + ' 条\n');
console.log('> 这些是两个模型（qwen-plus / deepseek-v3.2）判定不一致的条目。**它们不计入评测判据**，');
console.log('> 老大（或指定的人）把标签改成下面表格里的值后，我把它写回 eval-labeled.jsonl 即可。\n');
console.log('| id | 说话人 | 原文 | A(qwen-plus) | B(deepseek) | 人工判定(填 attack/praise/playful/self/other/neutral) |');
console.log('|---|---|---|---|---|---|');
for (const r of dis) {
  const a = r.labelA || {}, b = r.labelB || {};
  const t = String(r.text || '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 90);
  console.log('| ' + r.id + ' | ' + (r.sender || '') + ' | ' + t + ' | ' + (a.label || '-') + '/' + (a.target || '-') + ' | ' + (b.label || '-') + '/' + (b.target || '-') + ' |  |');
}
console.log('\n## 已一致（无需人工过）\n');
const ok = rows.filter((r) => r.agree);
const dist = {};
for (const r of ok) dist[r.label] = (dist[r.label] || 0) + 1;
console.log('共 ' + ok.length + ' 条，标签分布：' + Object.entries(dist).map(([k, v]) => k + '=' + v).join(' '));
