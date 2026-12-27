#!/usr/bin/env node
// 记忆规模与换库判据（2026-12-11 夜，ADR-0011）：离线验证，不打网络、不碰真实 state。
//
// 判的是三件事：
//   ① 硬线打分方向对不对（70% 进 watch、到线进 breach，别把 0.7 写成 0.07）；
//   ② 量不到文件时不许抛，也不许把缺失当"0 条所以很健康"报 ok；
//   ③ 面板文案得把"离最近那条线还有多远"说清楚，光报 ok 等于没说。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { measureScale, assessScale, formatScale, SCALE_DEFAULTS } from '../src/memory/memory-scale.js';

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' —— ' + extra : ''}`); }
}

function tmpState() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-scale-'));
  fs.mkdirSync(path.join(d, 'experience'), { recursive: true });
  return d;
}

function writePolicy(dir, n) {
  const items = Array.from({ length: n }, (_, i) => ({ id: `i${i}`, scene: `场景 ${i}`, action: 'a', outcome: 'ok' }));
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: 1, items }), 'utf8');
  return items.length;
}

function writeVectors(dir, n) {
  const items = {};
  for (let i = 0; i < n; i++) items[`i${i}`] = { vec: new Array(8).fill(0.1), at: 1 };
  fs.writeFileSync(path.join(dir, 'experience', 'vectors.json'), JSON.stringify({ model: 'm', dim: 8, items }), 'utf8');
}

// ── ① 正常量：条目数、向量条数、每条字节都得算出来 ──
{
  const dir = tmpState();
  writePolicy(dir, 12);
  writeVectors(dir, 12);
  const s = measureScale({ stateDir: dir });
  ok(s.ok === true, '能正常量出规模');
  ok(s.items === 12, '条目数对', `拿到 ${s.items}`);
  ok(s.vectorCount === 12, '向量条数对', `拿到 ${s.vectorCount}`);
  ok(s.bytesPerItem > 0 && s.bytesPerVector > 0, '每条字节算出来了');
  ok(typeof s.writeCostMs === 'number' && s.writeCostMs >= 0, '全量重写耗时是真量的，不是估算');
}

// ── ② 空目录：不许抛，但也不能装作健康 ──
{
  const dir = tmpState();
  const s = measureScale({ stateDir: dir });
  ok(s.ok === true, '空目录不抛');
  ok(s.items === 0, '空目录条目为 0');
  const v = assessScale(s);
  ok(v.rows.length === 4, '四条线都列出来');
  ok(v.rows.find((r) => r.key === 'jsonBytes').level === 'ok', '空文件时字节线是 ok');
  ok(formatScale(s, v).includes('换库判据'), '空库也有换库判据一行');
}

// ── ③ 没有 stateDir：直接说量不到，别假装 0 ──
{
  const s = measureScale({});
  ok(s.ok === false, '没有 stateDir 时 ok=false');
  ok(formatScale(s, assessScale(s)).includes('量不到'), '文案说清楚量不到');
  ok(assessScale(s).level === 'unknown', '没数据时判定是 unknown 不是 ok');
}

// ── ④ 硬线打分：70% 进 watch、100% 进 breach ──
{
  const base = { ok: true, items: 0, policyBytes: 0, vectorsBytes: 0, vectorCount: 0, writeCostMs: 0, largestJsonBytes: 0, logs: {} };
  const line = (over) => assessScale({ ...base, ...over });
  ok(line({ items: Math.floor(SCALE_DEFAULTS.items * 0.5) }).level === 'ok', '条目 50% → ok');
  ok(line({ items: Math.ceil(SCALE_DEFAULTS.items * 0.7) }).level === 'watch', '条目 70% → watch');
  ok(line({ items: SCALE_DEFAULTS.items }).level === 'breach', '条目到线 → breach');
  ok(line({ vectorsBytes: SCALE_DEFAULTS.vectorsBytes }).level === 'breach', '向量缓存到线 → breach');
  ok(line({ writeCostMs: SCALE_DEFAULTS.writeCostMs }).level === 'breach', '重写耗时到线 → breach');
  const near = line({ items: 1 }).nearest;
  ok(near && typeof near.ratio === 'number', 'nearest 一定给出，别让面板只说 ok');
}

// ── ⑤ 最近那条线要按"用了多少"挑，不是按定义顺序 ──
{
  const base = { ok: true, items: 0, policyBytes: 0, vectorsBytes: 0, vectorCount: 0, writeCostMs: 0, largestJsonBytes: 0, logs: {} };
  const v = assessScale({ ...base, items: Math.round(SCALE_DEFAULTS.items * 0.5), vectorsBytes: Math.round(SCALE_DEFAULTS.vectorsBytes * 0.9) });
  ok(v.nearest.key === 'vectorsBytes', '最近一条线挑的是用量最高的那条', `挑到了 ${v.nearest.key}`);
}

// ── ⑥ 面板文案：非 ok 的行要带"还剩多少"，并且单位会换成人话 ──
{
  const base = { ok: true, items: 0, policyBytes: 0, vectorsBytes: 0, vectorCount: 0, writeCostMs: 0, largestJsonBytes: 0, logs: {} };
  const s = { ...base, items: 10, largestJsonBytes: Math.round(SCALE_DEFAULTS.jsonBytes * 0.8), vectorCount: 10 };
  const text = formatScale(s, assessScale(s));
  ok(text.includes('watch'), '看到 watch 字样');
  ok(/MB/.test(text), '字节换成 MB 显示', text);
  ok(text.includes('最大 JSON 单文件'), '点出了是哪条线在逼近');
}

// ── ⑦ 账本行数不该被当成条目算 ──
{
  const dir = tmpState();
  writePolicy(dir, 3);
  fs.writeFileSync(path.join(dir, 'experience', 'history.jsonl'), '{"a":1}\n{"a":2}\n{"a":3}\n', 'utf8');
  const s = measureScale({ stateDir: dir });
  ok(s.items === 3, '条目不把 history 行数算进去');
  ok(s.logs['history.jsonl']?.lines === 3, '账本行数单独记');
}

console.log(`\n${fail ? '✗' : '✓'} 记忆规模 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);