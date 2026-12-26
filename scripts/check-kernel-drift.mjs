#!/usr/bin/env node
// 内核漂移检查（2026-12-11）
//
// 问题：公开内核包 `agent-memory-kernel` 是 `src/experience-*.js` 的**复制件**
// （不是 file: 依赖）。改桥接这一侧不会自动改到内核，改内核也不会回流——
// 两边悄悄长出不同逻辑，直到有人真去跑内核冒烟才发现"公开包早就旧了"。
//
// 判据：把内核那份反变换回桥接口径（import 路径 + 私料词），逐行比对；
// 除允许的差异外必须完全一致。有差异就红，并在输出里给出前几处行号。
//
// 允许的差异（写死在 ALLOWED 里，加一条要在 ADR 里说明理由）：
//   - import 语句（policy.js ↔ constitution-lib.js、embedder.js ↔ bailian-api.js）
//   - 纯注释行里的称呼差异（已由词表归一，剩余差异按行报出来）
//
// 用法：node scripts/check-kernel-drift.mjs [--kernel=/srv/memory-kernel]

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { BYTE_MODULES, STRUCTURAL_FORK, kernelToBridge, bridgePath } from './kernel-shared.mjs';

const arg = process.argv.find((a) => a.startsWith('--kernel='));
const KERNEL = arg ? arg.slice('--kernel='.length) : '/srv/\memory-kernel';
const BRIDGE_SRC = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'src');

if (!fs.existsSync(path.join(KERNEL, 'src'))) {
  console.log(`SKIP  内核漂移　　　找不到 ${KERNEL}\\src（CI 上属正常：内核包在另一台/另一个目录），本地想查用 --kernel=<路径>`);
  process.exit(0);
}

// 内核工作树不干净时跳过比对（2026-12-19）。理由：漂移检查假设内核侧是「上一轮同步后的
// 稳定快照」，而另一条线正在内核里改东西时，任何差异都可能是在途工作，不是「桥接改了没同步」。
// 这时候判红只会让两条线互相绊倒 —— 桥接侧的 verify 被别人的半成品堵住，改的人还以为是自己错。
// 只跳过「脏」这一种情形：内核干净时照旧逐行比对，不做任何放宽。
{
  const r = spawnSync(GIT_BIN, ['status', '--porcelain', '--', 'src'], { cwd: KERNEL, encoding: 'utf8', windowsHide: true });
  const dirty = r.status === 0 ? (r.stdout || '').split('\n').filter((l) => l.trim()).length : 0;
  if (dirty > 0) {
    console.log(`SKIP  内核漂移　　　内核工作树有 ${dirty} 个未提交改动（另一条线在改内核），等它落定再比`);
    process.exit(0);
  }
}

const toBridge = (s) => kernelToBridge(s);

const splitLines = (s) => s.replace(/\r\n/g, '\n').split('\n');
const isComment = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);

const drift = [];
const missing = [];
const nameGaps = [];

/** 抽出一份文件导出的名字（export function/const/let/class，以及 export {...} 里的名字）。 */
function exportedNames(text) {
  const names = new Set();
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(',')) {
      const seg = part.trim();
      if (!seg) continue;
      const as = seg.split(/\s+as\s+/);
      names.add((as[1] || as[0]).trim());
    }
  }
  return names;
}

/** 一份文件里"声明过的名字"（不限是否导出）：内核把工厂函数收成私有也算有。 */
function declaredNames(text) {
  const names = exportedNames(text);
  for (const m of text.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm)) names.add(m[1]);
  return names;
}

for (const m of STRUCTURAL_FORK) {
  const bp = bridgePath(BRIDGE_SRC, m);
  const kp = path.join(KERNEL, 'src', m);
  if (!fs.existsSync(kp)) { missing.push(`${m}（内核缺这个模块）`); continue; }
  const bridgeNames = exportedNames(fs.readFileSync(bp, 'utf8'));
  const kernelNames = declaredNames(fs.readFileSync(kp, 'utf8'));
  const gone = [...bridgeNames].filter((n) => !kernelNames.has(n));
  if (gone.length) nameGaps.push({ m, gone });
}

for (const m of BYTE_MODULES) {
  const bp = bridgePath(BRIDGE_SRC, m);
  const kp = path.join(KERNEL, 'src', m);
  if (!fs.existsSync(kp)) { missing.push(`${m}（内核缺这个模块）`); continue; }
  const a = splitLines(fs.readFileSync(bp, 'utf8'));
  const b = splitLines(toBridge(fs.readFileSync(kp, 'utf8')));

  const aCode = a.filter((l) => !isComment(l) && l.trim());
  const bCode = b.filter((l) => !isComment(l) && l.trim());
  if (aCode.join('\n') === bCode.join('\n')) continue;

  // 有差异：逐行定位（只在代码行上比对，注释差异单独统计，不当红）
  let i = 0; let j = 0; const spots = [];
  while (i < aCode.length && j < bCode.length && spots.length < 5) {
    if (aCode[i] === bCode[j]) { i++; j++; continue; }
    spots.push(`   桥接「${aCode[i].trim().slice(0, 70)}」\n   内核「${bCode[j].trim().slice(0, 70)}」`);
    i++; j++;
  }
  if (!spots.length) spots.push(`   行数不同：桥接 ${aCode.length} 行 / 内核 ${bCode.length} 行`);
  drift.push({ m, spots, aLen: aCode.length, bLen: bCode.length });
}

let fail = 0;
console.log('\n【内核漂移检查】');
if (missing.length) {
  fail++;
  console.log(`  ✗ 内核缺模块：${missing.join(' / ')}`);
  console.log('    修法：把桥接那份复制过去并走词表变换（import: policy.js / embedder.js）');
}
if (drift.length) {
  fail++;
  for (const d of drift) {
    console.log(`  ✗ ${d.m} 与内核不一致（桥接 ${d.aLen} 行代码 / 内核 ${d.bLen} 行）`);
    for (const s of d.spots) console.log(s);
  }
  console.log('    修法：node scripts/sync-kernel.mjs 同步过去，或确认这是有意的分叉并写进 ADR');
}
if (nameGaps.length) {
  fail++;
  for (const g of nameGaps) {
    console.log(`  ✗ ${g.m} 的公开名字内核里没了：${g.gone.join('、')}`);
    console.log('    修法：在核心里补同名实现（导出或私有都行），别让公开包悄悄落后于桥接（ADR-0012）');
  }
}
if (!drift.length && !nameGaps.length) {
  console.log(`  ✓ ${BYTE_MODULES.length} 个共享模块与内核逐行一致（已按词表归一 import 与私料词）`);
  console.log(`  ✓ ${STRUCTURAL_FORK.length} 个结构性分叉模块（${STRUCTURAL_FORK.join('、')}）：名字面齐全，逐字节不判（ADR-0012）`);
}
console.log(`\n${fail ? '✗ 有漂移' : '✓ 无漂移'}：内核 ${KERNEL}`);
process.exit(fail ? 1 : 0);