#!/usr/bin/env node
// 契约「`.bak` 不进启动项」的机器判据（原来是 kind:null，靠人记）。
//
// 为什么能判：启动项就那几处——仓库根的 `boot-all.bat`、`package.json` 的 scripts、
// 根目录与 `scripts/` 下的 .bat/.ps1。它们都在仓库里，能扫。之前写 null 的理由是
// 「启动项目录在系统盘外部，仓库判据碰不到」——那只说明**外部那份**扫不到，
// 不代表仓库里这几处不能判；而这几个文件恰恰是最容易被 `copy bridge.js bridge.js.bak-x`
// 之后顺手改错的地方。
//
// 判据只认一件事：启动项里出现的可执行目标路径带 `.bak`。注释里提 `.bak` 不算。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.STARTUP_SCAN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FILES = [];
const abs = (rel) => path.join(ROOT, rel);

// ① 仓库根与 scripts/ 下的 .bat / .ps1
for (const dir of ['.', 'scripts']) {
  const p = abs(dir);
  if (!fs.existsSync(p)) continue;
  for (const f of fs.readdirSync(p)) {
    if (/\.(bat|cmd|ps1)$/i.test(f)) FILES.push(path.posix.join(dir === '.' ? '' : dir, f));
  }
}

// ② package.json 的 scripts
const pkgPath = abs('package.json');
const pkgScripts = {};
if (fs.existsSync(pkgPath)) {
  try {
    Object.assign(pkgScripts, JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts || {});
  } catch {
    /* 坏 json 不归这条判据管 */
  }
}

// ③ 常见入口：start.bat 之外还有 daemon 的启动封装
const BAK = /[^\s"'`=]+\.bak[\w.-]*/i;

const hits = [];
const isComment = (line) => /^\s*(?:rem\b|::|#|\/\/)/i.test(line);

for (const rel of FILES) {
  const lines = fs.readFileSync(abs(rel), 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (isComment(line)) return;
    const m = line.match(BAK);
    if (m) hits.push({ where: `${rel}:${i + 1}`, what: m[0], line: line.trim().slice(0, 120) });
  });
}

for (const [name, cmd] of Object.entries(pkgScripts)) {
  const m = String(cmd).match(BAK);
  if (m) hits.push({ where: `package.json scripts.${name}`, what: m[0], line: String(cmd).slice(0, 120) });
}

const json = process.argv.includes('--json');
if (json) {
  console.log(JSON.stringify({ ok: hits.length === 0, checked: FILES.length + Object.keys(pkgScripts).length, hits }, null, 2));
  process.exit(hits.length ? 1 : 0);
}

console.log(`【启动项 .bak 扫描】查了 ${FILES.length} 个脚本 + ${Object.keys(pkgScripts).length} 条 npm script`);
if (!hits.length) {
  console.log('✓ 启动项里没有指向 .bak 的可执行目标');
  process.exit(0);
}
console.log(`✗ ${hits.length} 处启动项指向了 .bak（备份永远不该被启动）`);
for (const h of hits) console.log(`  ${h.where}：${h.what}  ← ${h.line}`);
process.exit(1);