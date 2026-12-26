// 桥接 ↔ 公开内核包的共享词表（sync-kernel.mjs 与 check-kernel-drift.mjs 共用）
//
// 规则：**只在这里改词表**。两边各写一份一定会走神，而走神的后果是
// "内核里出现宿主专名"或者"漂移检查永远绿但其实早就分叉了"。

import path from 'node:path';

// 内核包仍是平铺 basename；桥接侧按域分目录。basename → 桥接子目录（缺省即根目录）。
export const BRIDGE_SUBDIR = {
  'experience-lib.js': 'experience',
  'experience-bm25.js': 'experience',
  'experience-semantic.js': 'experience',
  'experience-metabolism.js': 'experience',
  'experience-feedback.js': 'experience',
  'experience-refine.js': 'experience',
  'experience-metrics.js': 'experience',
  'experience-recall-nudge.js': 'experience',
};

// 桥接侧模块真实路径（内核侧始终平铺 basename）。
export const bridgePath = (srcDir, m) => path.join(srcDir, BRIDGE_SUBDIR[m] || '', m);

export const MODULES = [
  'experience-lib.js',
  'experience-bm25.js',
  'experience-semantic.js',
  'experience-metabolism.js',
  'experience-feedback.js',
  'experience-refine.js',
  'experience-metrics.js',
  'experience-recall-nudge.js',
  'shared-utils.js'
];

/**
 * 结构性分叉（ADR-0012，2026-12-11 夜）。
 *
 * 桥接侧的 `experience-lib.js` 拆成了「门面 + core/store/audit/gc/refine」六块，
 * 内核侧仍是单文件整合版 —— 逐字节比对从此不可能，强行同步还会让内核 import 到不存在的
 * core/store（更糟的是 constitution-lib：那是私料，绝不能进公开包）。
 *
 * 所以这一份改判**名字面**：桥接导出的每个名字，内核源码里必须还有（导出或私有实现都算），
 * 抓的是"桥接新增了能力、内核悄悄没跟上"这个真风险；函数体是否一致，交给内核自己的冒烟测试。
 */
export const STRUCTURAL_FORK = ['experience-lib.js'];

/** 逐字节比对的模块（MODULES 去掉结构性分叉的那些）。 */
export const BYTE_MODULES = MODULES.filter((m) => !STRUCTURAL_FORK.includes(m));

// [桥接写法, 内核写法]，长的优先替换
export const SWAPS = [
  ['./constitution-lib.js', './policy.js'],
  ['./bailian-api.js', './embedder.js'],
  ['她', '宿主'],
  ['qq_learn_recall', '再查一遍'],
  ['qq_learn', 'learn 工具'],
  ['qq_memory_', '记忆快照_'],
  ['dsh-fish', '通用铁律'],
  ['小吉', '宿主人格'],
  ['qq-bridge', '本项目'],
  ['/srv/\qq-bridge', '工作目录']
];

export function kernelToBridge(s) {
  let out = s.replace(/\r\n/g, '\n');
  for (const [b, k] of [...SWAPS].sort((x, y) => y[1].length - x[1].length)) out = out.split(k).join(b);
  return out;
}

export function bridgeToKernel(s) {
  let out = s.replace(/\r\n/g, '\n');
  for (const [b, k] of [...SWAPS].sort((x, y) => y[0].length - x[0].length)) out = out.split(b).join(k);
  return out;
}