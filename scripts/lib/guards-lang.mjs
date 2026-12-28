/**
 * git-guards 的中英文案表（2026-12-27）。
 *
 * 与 privacy-scan / spawn-safety 同一套口径：默认中文一个字不改（仓里各测与
 * 各道闸按中文输出断言），`--lang=en` 或 `GIT_GUARDS_LANG=en` 才切英文。
 *
 * 五道闸的 desc 也在这里翻译——help 会把 desc 列出来，光翻标题不翻它不算翻完。
 */
import { makePickLang } from './cli-lang.mjs';

export const pickLang = makePickLang('GIT_GUARDS_LANG');

const DESC_EN = {
  eol: 'line endings (LF only)',
  json: 'JSON validity (incl. plugin manifest semantics)',
  'net-zero': 'new code must remove something',
  'change-risk': 'risky changes must be traceable (why/how anchors)',
  'file-cap': 'file size and line-count caps',
};

/** 某道闸的显示名：中文用网关里的原 desc，英文按 name 查表。 */
export function gateDesc(g, lang) {
  return lang === 'en' ? (DESC_EN[g.name] || g.desc) : g.desc;
}

export const MSG = {
  zh: {
    help: (gates, scripts) => `git-guards — 五道 pre-commit 确定性闸

用法
  git-guards                跑全部五道（等价于下面五条依次执行）
  git-guards --only=<名字>  只跑其中一道
  git-guards --lang=en      英文输出（默认中文）
  git-guards --help         看这份说明

五道闸
${gates}

退出码
  0  全部通过
  1  至少一道拦下（前面会打印是哪道、为什么）
  2  参数不对，或某个闸脚本缺失

单独跑某一道
${scripts}

放进 pre-commit
  echo 'npx git-guards' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
`,
    unknownArgs: (a) => `✗ 不认识的参数：${a}。可用：--only=<名字>、--help`,
    onlyMissing: (names) => `✗ --only 缺少闸名：用法 --only=<名字>，可选：${names}`,
    noSuchGate: (only, names) => `✗ 没有这道闸：${only}。可选：${names}`,
    gateMissing: (s) => `✗ 闸脚本缺失：${s}（装包不完整？）`,
    failed: (f) => `✗ git-guards：${f.name}（${f.desc}）拦下了，退出码 ${f.code}`,
    allPass: (ran, skipped) => `✓ git-guards：${ran} 道全过${skipped ? `（后面 ${skipped} 道未跑）` : ''}`,
  },
  en: {
    help: (gates, scripts) => `git-guards — five deterministic pre-commit gates

Usage
  git-guards                run all five (same as running the five below in order)
  git-guards --only=<name>  run just one
  git-guards --lang=en      English output (Chinese by default)
  git-guards --help         print this

The five gates
${gates}

Exit codes
  0  all passed
  1  at least one gate stopped the commit (it prints which one and why)
  2  bad arguments, or a gate script is missing

Run one gate directly
${scripts}

Wire into pre-commit
  echo 'npx git-guards' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
`,
    unknownArgs: (a) => `x unknown argument: ${a}. Use --only=<name> or --help`,
    onlyMissing: (names) => `x --only needs a gate name: --only=<name>, available: ${names}`,
    noSuchGate: (only, names) => `x no such gate: ${only}. Available: ${names}`,
    gateMissing: (s) => `x gate script missing: ${s} (incomplete install?)`,
    failed: (f) => `x git-guards: ${f.name} (${f.desc}) stopped the commit, exit code ${f.code}`,
    allPass: (ran, skipped) => `ok git-guards: ${ran} gate(s) passed${skipped ? ` (${skipped} not run)` : ''}`,
  },
};
