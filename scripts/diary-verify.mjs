#!/usr/bin/env node
// diary-verify.mjs — 看日记有没有被人整篇重写、丢了哪几段、要不要补回（2026-12-01）
//
// 背景：日记合成一本之后，家里那个会话是「先读一遍再整篇写回」，理论上会把 QQ 这边写的段落抹掉。
// 桥接每次写完都会在 diary/.log 下留一份整篇快照 + 一行流水（见 src/scene-diary.js）；
// 这个脚本就是读那两份东西，告诉你「现在盘上这版，比最近一份快照少了什么」。
//
// 用法：
//   node scripts/diary-verify.mjs                 # 看今天
//   node scripts/diary-verify.mjs 2026-11-30      # 看指定日期
//   node scripts/diary-verify.mjs --list 2026-11-30   # 只看快照清单
//   node scripts/diary-verify.mjs 2026-11-30 --restore-missing   # 把丢的段落按原时间补回（只追加，不改别的）
//
// 只读逻辑默认不写盘；只有显式 --restore-missing 才动日记，动之前再存一份快照。
import fs from 'node:fs';
import path from 'node:path';
import {
  diaryRoot, readSceneDay, listDiarySnapshots, diarySnapDir, readDiaryLog,
  splitDiarySections, todaySH, appendSceneDiary,
} from '../src/scene-diary.js';

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const date = argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) || todaySH();
const wantRestore = flags.has('--restore-missing');
const onlyList = flags.has('--list');

const readSnap = (name) => {
  try { return fs.readFileSync(path.join(diarySnapDir(), name), 'utf8'); } catch { return ''; }
};
const keyOf = (s) => `${s.at}|${s.body.length}|${s.body.slice(0, 40)}`;

function main() {
  const current = readSceneDay('home', date);
  const snaps = listDiarySnapshots(date);
  const log = readDiaryLog(date, 300);

  console.log(`日期 ${date}`);
  console.log(`  当前 ${path.join(diaryRoot(), `${date}.md`)}`);
  console.log(`  字数 ${current.length}｜段数 ${splitDiarySections(current).length}｜快照 ${snaps.length} 份｜流水 ${log.length} 条`);

  if (snaps.length) {
    console.log('\n快照（新→旧）：');
    for (const n of [...snaps].reverse().slice(0, 8)) {
      const body = readSnap(n);
      console.log(`  ${n}  ${body.length} 字符 / ${splitDiarySections(body).length} 段`);
    }
  }

  const rewrites = log.filter((r) => r.action === 'external-rewrite');
  if (rewrites.length) {
    console.log(`\n⚠ 检测到 ${rewrites.length} 次「盘上内容跟流水记的对不上」（大概率被整篇重写过）：`);
    for (const r of rewrites.slice(-5)) {
      const at = new Date(Number(r.t) || 0).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
      console.log(`  ${at}  记的是 ${r.expectedSha}，盘上是 ${r.foundSha}｜当时少段：${(r.missingSections || []).join('、') || '（算不出）'}`);
    }
  }

  if (onlyList || !snaps.length) {
    if (!snaps.length) console.log('\n还没有快照（这之前没写过，或写入时钟表没启用）。');
    return;
  }

  // 比「历史上出现过的所有段落」而不是只比最后一份快照：
  // 覆盖发生后桥接还会继续写，最后一份快照本身就已经是缺段之后的版本，
  // 只比它等于把「已经丢了」当成基线，永远补不回来。取并集才找得到丢的段。
  const union = new Map();
  for (const n of snaps) {
    for (const s of splitDiarySections(readSnap(n))) if (!union.has(keyOf(s))) union.set(keyOf(s), s);
  }
  const have = new Set(splitDiarySections(current).map(keyOf));
  const missing = [...union.entries()].filter(([k]) => !have.has(k)).map(([, s]) => s)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));

  if (!missing.length) {
    console.log('\n✅ 当前这版包含历史快照里的全部段落，没丢东西。');
    return;
  }

  console.log(`\n⚠ 当前这版比历史快照少了 ${missing.length} 段：`);
  for (const s of missing) {
    console.log(`  ## ${s.at}  ${s.body.length} 字  ${s.body.slice(0, 50).replace(/\s+/g, ' ')}…`);
  }

  if (!wantRestore) {
    console.log('\n要补回就加 --restore-missing（只追加，不改现有内容）。');
    return;
  }
  // 按原时间顺序补回，每段单独落一次，避免一次塞太长被上限拦。
  let ok = 0;
  for (const s of missing.slice().sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    const res = appendSceneDiary('home', `（补记 ${s.at}）${s.body}`, { date, at: 0 });
    if (res.ok) ok += 1;
    else console.log(`  补「${s.at}」失败：${res.error}`);
  }
  console.log(`\n已补回 ${ok}/${missing.length} 段（都落在文件末尾，标了「补记」；原文不动）。`);
}

main();
