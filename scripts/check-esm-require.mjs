#!/usr/bin/env node
// ESM 里用 require 体检。
//
// 为什么有它：2026-12-15 我把 src/*.js 当成 CJS 批量插了
// `const { EXE } = require('../scripts/lib-exe.cjs')`，可 package.json 是 type=module，
// 这些文件全是 ESM —— node --check 照样绿（语法合法），真正 import 时才炸：
// "Cannot find module ... requireStack: [eval]"。语法检查抓不到这类「模块系统用错」。
//
// 判据：type=module 的仓库里，.js 文件出现裸 require( 就报红（createRequire 例外）。
// 用法：node scripts/check-esm-require.mjs [根目录]
// 退出码：0 通过 / 1 有问题
import fs from 'fs';
import path from 'path';

const ROOT = process.argv[2] || process.cwd();
let isModule = false;
try { isModule = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).type === 'module'; } catch {}
if (!isModule) { console.log('非 type=module 仓库，跳过'); process.exit(0); }

const DIRS = [path.join(ROOT, 'src')].filter((d) => fs.existsSync(d));
const bad = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.js$/.test(e.name)) {
      const src = fs.readFileSync(p, 'utf8');
      if (/createRequire/.test(src)) continue;
      src.split('\n').forEach((line, i) => {
        if (/(^|[^.\w])require\s*\(/.test(line) && !/^\s*\/\//.test(line)) {
          // 排除「字符串里的 require」：那是拼给子进程 node -e 的脚本，不是本文件在调。
          // 判据：require 之前同一行已出现过引号。
          const at = line.search(/(^|[^.\w])require\s*\(/);
          const before = line.slice(0, at);
          if (/['"`]/.test(before)) return;
          bad.push(`${path.relative(ROOT, p)}:${i + 1}  ${line.trim().slice(0, 100)}`);
        }
      });
    }
  }
}
for (const d of DIRS) walk(d);

if (!bad.length) { console.log(`ESM 里 require 体检：0 处（src/ 共 ${DIRS.length} 个目录）`); process.exit(0); }
console.log(`ESM 里 require 体检：${bad.length} 处（type=module 却用了 require，运行时才会炸）：`);
for (const b of bad) console.log('  ' + b);
process.exit(1);
