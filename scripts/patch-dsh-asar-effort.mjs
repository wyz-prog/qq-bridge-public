#!/usr/bin/env node
// patch-dsh-asar-effort.mjs — 把 DSH 打包代码里「推理等级缺省 high」改成 low（等长字节替换）。
//
// 为什么需要：router/loomy-glm 是 dsh-router-core 动态供应商，ModelInfo 不声明
// reasoningEffort（src/router/types.ts 里只有 id/name/context_length），于是
// dsh-llm-deepseek/lib/index.js 的兜底表达式把它解析成 HIGH_REASONING_EFFORT。
// 结果是每次切到 loomy 档都按 high 推理，费用/延迟都高。2026-11-13 03:35 老大拍板
// 直接改打包代码根治，两处替换：
//   ': HIGH_REASONING_EFFORT\n'  ->  ': LOW_REASONING_EFFORT \n'
//   ': "high");'                 ->  ': "low" );'
// 两处都是等长替换，asar 的 header / offset / 文件总长一个字都不动。
//
// 为什么每次升级都要重打：安装包会整个覆盖 resources/app.asar。
//
// 2026-12-02 改造（与 patch-dsh-asar-default-model.mjs 一起）：
//   · header 解析与写回收敛到 scripts/lib-asar-patch.mjs（两份漂移过）；
//   · 状态判定加条目内容哈希（sha256），能区分「已打」「官方原样」「被覆盖」；
//   · 备份按内容哈希去重 —— 原来每次都 copyFileSync 整个 199MB 的 app.asar，
//     本脚本已被接进 DSH 重启流程，于是每次重启都多一份 199MB 备份。
//
// 用法:
//   node scripts/patch-dsh-asar-effort.mjs --check   # 只报告当前状态
//   node scripts/patch-dsh-asar-effort.mjs --apply   # 备份 + 打补丁
//   node scripts/patch-dsh-asar-effort.mjs --apply --restore  # 还原成 high（回滚用）
import fs from 'node:fs';
import { DEFAULT_ASAR, readHeader, readEntryBuffer, contentHash, countOf, backupAsar, writeEntry, syntaxOk, listAsarBackups } from './lib-asar-patch.mjs';
// 2026-12-02：替换规则搬进 lib-asar-patches.mjs（规则唯一真源，
// 与 patch-dsh-asar-default-model.mjs 和 restart-dsh-when-idle.mjs 的自检共用一份）。
import { RULES } from './lib-asar-patches.mjs';

const ASAR = DEFAULT_ASAR;
const RULE = RULES.find((r) => r.id === 'effort');
const ENTRY = RULE.entry;
// 片段组：从|from|到|to| 视角统一命名（default-model 那边也是这个结构）
const PAIRS = RULE.groups.map((g) => ({ high: g.from, low: g.to }));

const CHECK = process.argv.includes('--check');
const APPLY = process.argv.includes('--apply');
const RESTORE = process.argv.includes('--restore');

function main() {
  if (!fs.existsSync(ASAR)) {
    console.error('找不到 app.asar: ' + ASAR);
    process.exit(2);
  }
  const fd = fs.openSync(ASAR, 'r');
  let baseOffset; let abs; let buf;
  try {
    const h = readHeader(fd);
    baseOffset = h.baseOffset;
    const r = readEntryBuffer(fd, h.json, h.baseOffset, ENTRY);
    abs = r.abs; buf = r.buf;
  } finally {
    fs.closeSync(fd);
  }

  const src = buf.toString('utf8');
  const hash = contentHash(buf);
  console.log('条目: ' + ENTRY.join('/'));
  console.log('  offset=' + (abs - baseOffset) + ' (abs ' + abs + ')  size=' + buf.length);
  console.log('  内容哈希 sha256=' + hash.slice(0, 16) + '…');

  for (const { high, low } of PAIRS) {
    console.log('  模式 ' + JSON.stringify(high) + ' -> ' + JSON.stringify(low)
      + ': high×' + countOf(src, high) + ' / low×' + countOf(src, low));
    if (high.length !== low.length) {
      console.error('  ✗ 替换对不等长，拒绝执行');
      process.exit(2);
    }
  }

  const alreadyLow = PAIRS.every(({ high, low }) => countOf(src, low) === 1 && countOf(src, high) === 0);
  const alreadyHigh = PAIRS.every(({ high, low }) => countOf(src, high) === 1 && countOf(src, low) === 0);
  const mixed = !alreadyLow && !alreadyHigh;
  console.log('  当前状态: ' + (alreadyLow ? '已打补丁(low)' : alreadyHigh ? '官方原样(high)' : '混合/未知'));

  if (mixed) {
    console.error('  ✗ 两处替换不是「全 high」也不是「全 low」，可能是上游改写了这段代码。拒绝执行。');
    process.exit(2);
  }

  if (CHECK || (!APPLY && !RESTORE)) {
    console.log('（只检查，未改动）');
    return;
  }

  let out = src;
  for (const { high, low } of PAIRS) {
    out = RESTORE ? out.split(low).join(high) : out.split(high).join(low);
  }
  if (out.length !== src.length) {
    console.error('✗ 替换后长度变了 (' + src.length + ' -> ' + out.length + ')，拒绝写回');
    process.exit(2);
  }
  if (out === src) {
    console.log('无需改动（已是目标状态）');
    return;
  }

  const syn = syntaxOk(out);
  if (!syn.ok) {
    console.error('✗ 替换后语法检查不通过，拒绝写回: ' + syn.err);
    process.exit(1);
  }

  // 备份按内容哈希去重：同一份内容不重复备 199MB。
  const bak = backupAsar(ASAR, 'effort');
  console.log((bak.reused ? '备份（复用已有）: ' : '备份: ') + bak.path);

  writeEntry(ASAR, abs, out);

  // 复核
  const vfd = fs.openSync(ASAR, 'r');
  const vbuf = Buffer.alloc(buf.length);
  fs.readSync(vfd, vbuf, 0, vbuf.length, abs);
  fs.closeSync(vfd);
  const vsrc = vbuf.toString('utf8');
  const ok = PAIRS.every(({ high, low }) => (RESTORE ? countOf(vsrc, high) === 1 : countOf(vsrc, low) === 1));
  console.log(ok ? '✓ 写回并复核通过' : '✗ 复核失败');
  process.exit(ok ? 0 : 1);
}

main();
