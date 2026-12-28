#!/usr/bin/env node
// live-check 的模块名单一致性：`RUNTIME_MODULES` 与「桥接真的 import 了谁」必须对得上。
//
// 为什么要有（AGENTS.md「Always」第 4 条的机器判据）：
//   改完 `src/` 要跑 live-check，而 live-check 判断"这个文件改了要不要重启"靠两份名单：
//     RUNTIME_MODULES（显式列出的运行时模块）+ 兜底规则（src/*.js 一律算运行时，CLI_MODULES 除外）。
//   兜底规则救过场，但也留了两个静默洞：
//     1) 名单里写了不存在的文件——说明模块被改名/搬走，这条"显式"已经名存实亡；
//     2) CLI_MODULES 里写了个其实被 bridge.js import 的模块——它会被当成 CLI 跳过，
//        改了不重启、live-check 也不查它，属于"漏报比误报更难发现"的那类。
//   本判据只查这两件事，不猜"要不要重启"（那是运行时的事）。
//
// 用法：node scripts/live-check-modules.mjs [--json]
//   环境变量 LIVE_CHECK_IMPL / BRIDGE_JS 可指向别的文件（自测用）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMPL = process.env.LIVE_CHECK_IMPL || path.join(ROOT, 'src', 'live/live-check.mjs');
const BRIDGE = process.env.BRIDGE_JS || path.join(ROOT, 'src', 'bridge.js');
const BASE = process.env.LIVE_CHECK_ROOT || ROOT; // 自测用临时根

/** 从 live-check 实现里抠出两份名单（数组字面量，按行读，不 eval）。 */
export function listsOf(src) {
  const grab = (name) => {
    const i = src.indexOf(`const ${name} = Object.freeze([`);
    if (i < 0) return null;
    const j = src.indexOf(']);', i);
    if (j < 0) return null;
    const body = src.slice(i, j);
    return [...body.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
  };
  return { runtime: grab('RUNTIME_MODULES'), cli: grab('CLI_MODULES') };
}

/** 桥接（以及它 import 的 src 模块）静态 import/require 了哪些 src 文件。 */
export function importedOf(code) {
  const out = new Set();
  const re = /(?:require\s*\(\s*|from\s+|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
  for (const m of code.matchAll(re)) {
    // 保留原扩展名：`.mjs` 的 CLI 与 `.js` 的运行时模块不是一回事，抹掉扩展名会把两者混成一个名字
    let rel = m[1].replace(/^\.\//, '');
    if (!/\.(js|mjs|cjs)$/.test(rel)) rel += '.js';
    if (/^(src\/)?[\w/-]+\.(js|mjs|cjs)$/.test(rel)) out.add(rel.startsWith('src/') ? rel : `src/${rel}`);
  }
  return out;
}

function main() {
  const json = process.argv.includes('--json');
  const problems = [];

  for (const [label, file] of [['live-check 实现', IMPL], ['bridge.js', BRIDGE]]) {
    if (!fs.existsSync(file)) problems.push(`${label} 不存在：${path.relative(ROOT, file)}`);
  }
  if (problems.length) return report(sqlNull(), problems, json);

  const { runtime, cli } = listsOf(fs.readFileSync(IMPL, 'utf8'));
  if (!runtime) problems.push('在 live-check 里找不到 `const RUNTIME_MODULES = Object.freeze([` —— 名单被改名了，本判据失效，回去对齐');
  if (!cli) problems.push('在 live-check 里找不到 `const CLI_MODULES = Object.freeze([` —— 同上');

  const imported = importedOf(fs.readFileSync(BRIDGE, 'utf8'));
  for (const f of runtime || []) {
    if (!fs.existsSync(path.join(BASE, f))) problems.push(`RUNTIME_MODULES 里的 ${f} 不存在（模块改名/搬走，这条显式名单已名存实亡）`);
  }
  for (const f of cli || []) {
    if (imported.has(f)) problems.push(`CLI_MODULES 里的 ${f} 其实被 bridge.js import 了 —— 它会被当 CLI 跳过，改了不重启也不查`);
  }

  const doc = {
    at: new Date().toISOString(),
    runtime: (runtime || []).length,
    cli: (cli || []).length,
    imported: imported.size,
    problems,
  };
  return report(doc, problems, json);
}

function sqlNull() {
  return { at: new Date().toISOString(), runtime: 0, cli: 0, imported: 0 };
}

function report(doc, problems, json) {
  if (json) {
    console.log(JSON.stringify({ ...doc, ok: problems.length === 0 }, null, 2));
  } else if (problems.length) {
    console.log(`【live-check 名单】✗ ${problems.length} 处不一致`);
    for (const p of problems) console.log(`  ✗ ${p}`);
  } else {
    console.log(`【live-check 名单】✓ RUNTIME_MODULES ${doc.runtime} 条都在、CLI_MODULES ${doc.cli} 条都真是 CLI（桥接静态 import 了 ${doc.imported} 个 src 模块）`);
  }
  process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();