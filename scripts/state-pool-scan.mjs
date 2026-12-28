#!/usr/bin/env node
/**
 * C-3 状态池盘点：扫描 main() 顶层 const/let/var 声明，统计引用与赋值分布。
 * 只读，不改源码。用法：node scripts/state-pool-scan.mjs [topN]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'src/bridge.js'), 'utf8').replace(/\r\n/g, '\n');
const lines = src.split('\n');

// 定位 main() 并配对大括号（clean 掉字符串/注释后配对）
function clean(text) {
  let out = '', i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '/') { while (i < n && text[i] !== '\n') { out += ' '; i++; } }
    else if (c === '/' && d === '*') { out += '  '; i += 2; while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { out += text[i] === '\n' ? '\n' : ' '; i++; } out += '  '; i += 2; }
    else if (c === "'" || c === '"' || c === '`') {
      const q = c; out += ' '; i++;
      while (i < n) {
        if (text[i] === '\\') { out += '  '; i += 2; continue; }
        if (text[i] === q) { out += ' '; i++; break; }
        out += text[i] === '\n' ? '\n' : ' '; i++;
      }
    } else { out += c; i++; }
  }
  return out;
}
const cleanSrc = clean(src);
const cleanLines = cleanSrc.split('\n');
const mainLine = lines.findIndex((l) => /^(async\s+)?function main\s*\(/.test(l));
if (mainLine < 0) { console.log('找不到 main()'); process.exit(1); }
let depth = 0, mainEnd = mainLine;
for (let i = mainLine; i < cleanLines.length; i++) {
  for (const c of cleanLines[i]) {
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { mainEnd = i; break; } }
  }
  if (depth === 0 && i > mainLine) break;
}
console.log(`main() 行 ${mainLine + 1}–${mainEnd + 1}，共 ${mainEnd - mainLine + 1} 行`);

// 扫描 main() 内缩进恰好 2 空格的 const/let/var 声明（顶层状态池候选）
const decls = [];
const declRe = /^  (const|let|var)\s+(.+?)\s*(?:;|$)/;
for (let i = mainLine + 1; i <= mainEnd; i++) {
  const m = declRe.exec(cleanLines[i]);
  if (!m) continue;
  const kind = m[1];
  let body = m[2].trim();
  // 去掉尾部分号
  body = body.replace(/;$/, '').trim();
  // 找顶层 "="（不在括号/对象内）
  let eq = -1, d = 0;
  for (let k = 0; k < body.length; k++) {
    const c = body[k];
    if ('([{'.includes(c)) d++;
    else if (')]}'.includes(c)) d--;
    else if (c === '=' && d === 0 && body[k + 1] !== '=' && !'<>!'.includes(body[k - 1] || '')) { eq = k; break; }
  }
  const lhs = eq >= 0 ? body.slice(0, eq).trim() : body;
  let names = [];
  if (lhs.startsWith('{') || lhs.startsWith('[')) {
    // 解构：提取标识符（跳过 rename 的冒号右侧与默认值）
    const inner = lhs.slice(1, -1);
    names = inner.split(',').map((x) => x.trim().split(/[:=]/)[0].trim()).filter((x) => /^[A-Za-z_$][\w$]*$/.test(x));
  } else {
    // 多变量声明 a = 1, b = 2
    names = lhs.split(',').map((x) => x.trim().split(/[=:]/)[0].trim()).filter((x) => /^[A-Za-z_$][\w$]*$/.test(x));
  }
  for (const name of names) decls.push({ name, kind, line: i + 1, raw: lines[i].trim().slice(0, 120) });
}

console.log(`顶层变量声明 ${decls.length} 个（const/let/var，缩进 2 空格）`);
const byName = new Map();
for (const d of decls) {
  if (!byName.has(d.name)) byName.set(d.name, []);
  byName.get(d.name).push(d);
}
console.log(`唯一变量名 ${byName.size} 个`);

// 统计每个变量在 main() 内的引用次数（词边界）
const stats = [];
for (const [name, ds] of byName) {
  const re = new RegExp(`\\b${name}\\b`, 'g');
  let refs = 0;
  for (let i = mainLine + 1; i <= mainEnd; i++) {
    const c = cleanLines[i];
    const mm = c.match(re);
    if (mm) refs += mm.length;
  }
  stats.push({ name, decls: ds.length, kind: ds[0].kind, line: ds[0].line, refs });
}
stats.sort((a, b) => b.refs - a.refs || a.name.localeCompare(b.name));

const topN = Number(process.argv[2] || 40);
console.log(`\n=== 引用次数 TOP ${topN} ===`);
for (const s of stats.slice(0, topN)) {
  console.log(`${String(s.refs).padStart(4)}  ${s.kind.padEnd(5)} ${s.name.padEnd(34)} @${s.line}`);
}
const low = stats.filter((s) => s.refs <= 3);
console.log(`\n=== 低耦合（引用 ≤3）共 ${low.length} 个 ===`);
for (const s of low.slice(0, 60)) console.log(`${String(s.refs).padStart(3)}  ${s.kind.padEnd(5)} ${s.name.padEnd(34)} @${s.line}`);
