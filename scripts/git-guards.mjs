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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);

const GATES = [
  { name: 'eol', script: 'eol-guard.mjs', args: ['--staged'], desc: '行尾统一（LF）' },
  { name: 'json', script: 'json-gate.mjs', args: [], desc: 'JSON 合法（含插件清单语义）' },
  { name: 'net-zero', script: 'net-zero-gate.mjs', args: ['--staged'], desc: '新增必须同步减负' },
  { name: 'change-risk', script: 'change-risk-gate.mjs', args: [], desc: '改动风险必须可追溯（why/how 锚）' },
  { name: 'file-cap', script: 'file-cap-gate.mjs', args: ['--staged'], desc: '单文件体量与行数上限' },
];

if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`git-guards — 五道 pre-commit 确定性闸

用法
  git-guards                跑全部五道（等价于下面五条依次执行）
  git-guards --only=<名字>  只跑其中一道
  git-guards --help         看这份说明

五道闸
${GATES.map((g) => `  ${g.name.padEnd(12)} ${g.desc}`).join('\n')}

退出码
  0  全部通过
  1  至少一道拦下（前面会打印是哪道、为什么）
  2  参数不对，或某个闸脚本缺失

单独跑某一道
${GATES.map((g) => `  node ${g.script}${g.args.length ? ' ' + g.args.join(' ') : ''}`).join('\n')}

放进 pre-commit
  echo 'npx git-guards' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
`);
  process.exit(0);
}

const onlyArg = argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length) : '';
// 两条参数错误提示都要列一遍闸名，提成一个常量：改闸名时只改一处，不会出现两条提示各说各的
const GATE_NAMES = GATES.map((g) => g.name).join(' / ');
// 显式传了 --only（含裸写 `--only` 或 `--only=` 空值）但没给闸名：参数错误，不能静默退化成跑全量
const onlyProvided = argv.includes('--only') || Boolean(onlyArg);
if (onlyProvided && !only) {
  console.error(`✗ --only 缺少闸名：用法 --only=<名字>，可选：${GATE_NAMES}`);
  process.exit(2);
}
if (only && !GATES.some((g) => g.name === only)) {
  console.error(`✗ 没有这道闸：${only}。可选：${GATE_NAMES}`);
  process.exit(2);
}

const picked = only ? GATES.filter((g) => g.name === only) : GATES;
let failed = null;
let ran = 0;

for (const g of picked) {
  const file = path.join(HERE, g.script);
  if (!existsSync(file)) {
    console.error(`✗ 闸脚本缺失：${g.script}（装包不完整？）`);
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
  console.error(`✗ git-guards：${failed.name}（${failed.desc}）拦下了，退出码 ${failed.code}`);
  process.exit(failed.code === 2 ? 2 : 1);
}
const skipped = picked.length - ran;
console.log(`✓ git-guards：${ran} 道全过${skipped ? `（后面 ${skipped} 道未跑）` : ''}`);
process.exit(0);
