#!/usr/bin/env node
// 把桥接侧的共享记忆模块同步进公开内核包（2026-12-11）
//
// 为什么是"复制 + 词表变换"而不是 file: 依赖：
// 桥接那份带着宿主专名、人称、本机路径与私料配置，直接当依赖会把私料带进公开包；
// 抽一层 adapter 又要多维护一层映射，反而更容易错。所以选"单向复制"，
// 用 scripts/check-kernel-drift.mjs 兜底防漂移（CI 里内核不在时就 SKIP）。
//
// 用法：node scripts/sync-kernel.mjs [--kernel=/srv/memory-kernel] [--dry-run]
//
// 变换表与 check-kernel-drift.mjs 的 SWAPS 必须一致——两处共用 build.mjs 里的定义，
// 改词表只改一处（见 scripts/kernel-shared.mjs）。

import fs from 'node:fs';
import path from 'node:path';
import { BYTE_MODULES, SWAPS, kernelToBridge, bridgePath } from './kernel-shared.mjs';

const arg = process.argv.find((a) => a.startsWith('--kernel='));
const KERNEL = arg ? arg.slice('--kernel='.length) : '/srv/\memory-kernel';
const DRY = process.argv.includes('--dry-run');
const SRC = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'src');
const DST = path.join(KERNEL, 'src');

if (!fs.existsSync(DST)) {
  console.error(`✗ 找不到内核源码目录：${DST}`);
  process.exit(1);
}

const toKernel = (s) => {
  let out = s;
  // 长的先换，避免 'qq_learn' 先吃掉 'qq_learn_recall'
  for (const [b, k] of [...SWAPS].sort((x, y) => y[0].length - x[0].length)) {
    out = out.split(b).join(k);
  }
  return out;
};

const changed = [];
for (const m of BYTE_MODULES) {
  const src = bridgePath(SRC, m);
  const dst = path.join(DST, m);
  if (!fs.existsSync(src)) continue;
  const next = toKernel(fs.readFileSync(src, 'utf8'));
  const prev = fs.existsSync(dst) ? fs.readFileSync(dst, 'utf8') : null;
  // 内核侧已经是等价内容（反向归一后一致）就不动，避免来回改行尾
  if (prev != null && kernelToBridge(prev) === fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n')) continue;
  if (!DRY) fs.writeFileSync(dst, next, 'utf8');
  changed.push(m);
}

if (!changed.length) {
  console.log('[sync-kernel] 无变化');
} else {
  console.log(`[sync-kernel] ${DRY ? '将更新' : '已更新'} ${changed.length} 个模块：`);
  for (const m of changed) console.log(`  ${m}`);
  if (DRY) console.log('[sync-kernel] --dry-run：未写盘');
}