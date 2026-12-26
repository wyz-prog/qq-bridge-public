#!/usr/bin/env node
// 体量画像：按社区口径量"函数多大"，而不是只看文件多大（2026-12-12）
//
// 为什么需要它：我们一直只有"文件行数上限"（arch-gate 的 800 行 + bridge.js 硬上限）。
// 但社区里真正被判"难维护"的单位是**函数**：
//   - ESLint `max-lines-per-function` 默认 50 行；google/gts 与多数团队用 30~100；
//   - SonarQube 的认知复杂度（S3776）默认阈值 15，超过就叫 HIGH maintainability 问题；
//   - Go 生态的 godlint 把 `function-size` 定在 30 有效行、`file-size` 300 有效行。
// 只看文件，会把"一个 4000 行文件里 40 个 80 行函数"和"一个 4000 行文件里 3 个 1300 行函数"
// 量成同一个数——而后者才是 `bridge.js` 真正的病。
//
// 本脚本只做**可复核的客观量**（行数），不做复杂度估算：
//   effective = 去掉空行与纯注释行后的行数（注释不算负担，godlint/Sonar 同口径）
//   （不估"认知复杂度"：它需要嵌套权重模型，自己写一版就是自欺，宁可承认没有）
//
// 用法：
//   node scripts/size-profile.mjs              全量画像 + 超阈值清单
//   node scripts/size-profile.mjs --json       给门禁用
//   node scripts/size-profile.mjs --top=20     只看最大的 N 个函数

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as espree from 'espree';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

// 三档，对应上面三类社区口径。100 行是"该看一眼"，300 行是"该拆"，800 行是"文件级红线"。
const TIERS = [100, 300, 800];

const isComment = (l) => /^\s*(\/\/|\/\*|\*)/.test(l);

function effectiveLines(text) {
  return text.split('\n').filter((l) => l.trim() && !isComment(l)).length;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.m?js$/.test(e.name)) out.push(p);
  }
  return out;
}

function fnEntries(ast, code) {
  const out = [];
  const visit = (node, depth) => {
    if (!node || typeof node.type !== 'string') return;
    const isFn = node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression'
      || node.type === 'ArrowFunctionExpression';
    if (isFn && node.range) {
      const text = code.slice(node.range[0], node.range[1]);
      const name = node.id?.name
        || (node.parent?.type === 'VariableDeclarator' && node.parent.id?.name)
        || (node.parent?.type === 'Property' && node.parent.key?.name)
        || (node.parent?.type === 'MethodDefinition' && node.parent.key?.name)
        || '(anonymous)';
      out.push({ name, lines: text.split('\n').length, effective: effectiveLines(text), start: node.range[0] });
    }
    for (const k of Object.keys(node)) {
      if (k === 'parent') continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach((c) => visit(c, depth + 1));
      else if (v && typeof v.type === 'string') visit(v, depth + 1);
    }
  };
  visit(ast, 0);
  return out;
}

export function profile() {
  const files = walk(SRC);
  const all = [];
  const skipped = [];
  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8');
    let ast;
    try {
      ast = espree.parse(code, { ecmaVersion: 'latest', sourceType: 'module', range: true, loc: true });
    } catch (e) {
      skipped.push(`${path.relative(ROOT, f)}（解析失败：${e.message.slice(0, 60)}）`);
      continue;
    }
    // parent 指针：espree 不挂，用一遍手挂，取名字时要用
    const attach = (node, parent) => {
      if (!node || typeof node.type !== 'string') return;
      Object.defineProperty(node, 'parent', { value: parent, enumerable: false, configurable: true });
      for (const k of Object.keys(node)) {
        if (k === 'parent') continue;
        const v = node[k];
        if (Array.isArray(v)) v.forEach((c) => attach(c, node));
        else if (v && typeof v.type === 'string') attach(v, node);
      }
    };
    attach(ast, null);
    for (const fn of fnEntries(ast, code)) {
      all.push({ file: path.relative(ROOT, f).replace(/\\/g, '/'), name: fn.name, lines: fn.lines, effective: fn.effective });
    }
  }
  all.sort((a, b) => b.effective - a.effective);
  const counts = Object.fromEntries(TIERS.map((t) => [t, all.filter((f) => f.effective >= t).length]));
  return { total: all.length, files: files.length, skipped, counts, top: all.slice(0, 25), all };
}

if (process.argv[1] && process.argv[1].endsWith('size-profile.mjs')) {
  const p = profile();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ total: p.total, files: p.files, counts: p.counts, top: p.top }, null, 2));
  } else {
    const topN = Number((process.argv.find((a) => a.startsWith('--top=')) || '').slice(6)) || 15;
    console.log(`\n【函数体量画像】${p.files} 个文件、${p.total} 个函数（含嵌套）`);
    console.log(`  有效行 ≥100：${p.counts[100]} 个　≥300：${p.counts[300]} 个　≥800：${p.counts[800]} 个`);
    console.log('  （社区口径：50/30 行是"典型上限"，100 行该看一眼，300 行该拆，800 行是文件级红线）\n');
    console.log('  有效行 / 总行 / 函数（文件）');
    for (const f of p.top.slice(0, topN)) {
      console.log(`  ${String(f.effective).padStart(6)} / ${String(f.lines).padStart(6)}  ${f.name}（${f.file}）`);
    }
    if (p.skipped.length) console.log(`\n  跳过 ${p.skipped.length} 个文件：${p.skipped.join('；')}`);
  }
}