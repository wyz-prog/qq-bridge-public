#!/usr/bin/env node
// 判官桩（2026-12-12，N23）：只给 CI / 测试用，不是真判官。
// 契约与 script/judge-reply.mjs 的 --judge-cmd 一致：
//   stdin: {"id","dim","prompt","a","b"} → stdout: {"pick":"A"|"B"|"TIE"}
// 模式：
//   correct   按金标作答（模拟"判得准"）
//   always-a  永远选 A（模拟位置偏好，用翻转率判红）
//   wrong     反着金标作答（模拟"判得差"，用一致率判红）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const GOLD = path.join(ROOT, 'data', 'judge', 'gold-20.jsonl');
const modeEq = process.argv.find((a) => a.startsWith('--mode='));
const modeAt = process.argv.indexOf('--mode');
const mode = modeEq ? modeEq.split('=')[1] : (modeAt >= 0 && process.argv[modeAt + 1] ? process.argv[modeAt + 1] : 'correct');

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  let c = {};
  try { c = JSON.parse(input || '{}'); } catch { /* 空输入当空案例 */ }
  let pick = 'A';
  if (mode === 'always-a') {
    pick = 'A';
  } else {
    const rows = fs.readFileSync(GOLD, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const gold = rows.find((r) => r.id === c.id);
    // 按"内容"认好坏，而不是按位置：正反双序会交换 a/b，位置写在桩里就成了假判官。
    const goodText = gold ? (gold.human_pick === 'a' ? gold.candidate_a : gold.candidate_b) : '';
    const goodSide = c.a === goodText ? 'A' : 'B';
    pick = mode === 'wrong' ? (goodSide === 'A' ? 'B' : 'A') : goodSide;
  }
  process.stdout.write(`${JSON.stringify({ pick })}\n`);
});
