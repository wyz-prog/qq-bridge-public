#!/usr/bin/env node
// git-guards — 五道 pre-commit 确定性闸的统一入口。
//
// 为什么需要它：这五道闸原来是五个独立脚本，各自有参数和退出码语义。
// 对外发布时 bin 指向其中某一个（eol-guard），于是 `npm i git-guards` 之后
// 敲 `git-guards` 实际只做了行尾检查——包名承诺五道，用户拿到一道。
// 这个入口存在的唯一目的就是让「装了什么」和「跑了什么」对得上。
//
// 用法：
//   git-guards                 跑全部五道（默认带 --staged）
//   git-guards --only=json     只跑某一道（eol|json|net-zero|change-risk|file-cap）
//   git-guards --help          看这份说明
// 退出码：0 = 五道全过；1 = 至少一道拦下；2 = 参数不对或某道脚本缺失

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 文案走文案表：默认中文逐字不变（各测与各道闸按中文输出断言），--lang=en 才切英文。
import { pickLang, MSG, gateDesc } from './lib/guards-lang.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const LANG = pickLang(argv);
const M = MSG[LANG];

const GATES = [
  { name: 'eol', script: 'eol-guard.mjs', args: ['--staged'], desc: '行尾统一（LF）' },
  { name: 'json', script: 'json-gate.mjs', args: [], desc: 'JSON 合法（含插件清单语义）' },
  { name: 'net-zero', script: 'net-zero-gate.mjs', args: ['--staged'], desc: '新增必须同步减负' },
  { name: 'change-risk', script: 'change-risk-gate.mjs', args: [], desc: '改动风险必须可追溯（why/how 锚）' },
  { name: 'file-cap', script: 'file-cap-gate.mjs', args: ['--staged'], desc: '单文件体量与行数上限' },
];

if (argv.includes('--help') || argv.includes('-h')) {
  const gateLines = GATES.map((g) => `  ${g.name.padEnd(12)} ${gateDesc(g, LANG)}`).join('\n');
  const scriptLines = GATES.map((g) => `  node ${g.script}${g.args.length ? ' ' + g.args.join(' ') : ''}`).join('\n');
  console.log(M.help(gateLines, scriptLines));
  process.exit(0);
}

// 2026-12-26（发布 git-guards@0.1.8 时被 publish-guard 抓到的真问题）：未知参数原来被静默忽略，
// 敲错一个字母（--onlyy=json）就退化成长跑全五道，用户以为只跑一道、实际全跑，还看不出为什么。
// 认不出来的参数一律报错——宁可停下让人改，也别按默认逻辑替他跑一遍。
const KNOWN_ARGS = new Set(['--help', '-h', '--only']);
const unknownArgs = argv.filter((a) => !KNOWN_ARGS.has(a) && !a.startsWith('--only=') && !a.startsWith('--lang='));
if (unknownArgs.length) {
  console.error(M.unknownArgs(unknownArgs.join(' ')));
  process.exit(2);
}

const onlyArg = argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length) : '';
// 两条参数错误提示都要列一遍闸名，提成一个常量：改闸名时只改一处，不会出现两条提示各说各的
const GATE_NAMES = GATES.map((g) => g.name).join(' / ');
// 显式传了 --only（含裸写 `--only` 或 `--only=` 空值）但没给闸名：参数错误，不能静默退化成跑全量
const onlyProvided = argv.includes('--only') || Boolean(onlyArg);
if (onlyProvided && !only) {
  console.error(M.onlyMissing(GATE_NAMES));
  process.exit(2);
}
if (only && !GATES.some((g) => g.name === only)) {
  console.error(M.noSuchGate(only, GATE_NAMES));
  process.exit(2);
}

const picked = only ? GATES.filter((g) => g.name === only) : GATES;
let failed = null;
let ran = 0;

for (const g of picked) {
  const file = path.join(HERE, g.script);
  if (!existsSync(file)) {
    console.error(M.gateMissing(g.script));
    process.exit(2);
  }
  const r = spawnSync(process.execPath, [file, ...g.args], { stdio: 'inherit' });
  const code = r.status === null ? 2 : r.status;
  ran += 1;
  // 前一道拦下就停：后面的闸再报也没人看，还会掩盖第一处真问题。
  if (code !== 0) {
    failed = { ...g, code };
    break;
  }
}

console.log('');
if (failed) {
  console.error(M.failed({ ...failed, desc: gateDesc(failed, LANG) }));
  process.exit(failed.code === 2 ? 2 : 1);
}
const skipped = picked.length - ran;
console.log(M.allPass(ran, skipped));
process.exit(0);
