#!/usr/bin/env node
// eol-fix：把给定文件的行尾统一成 LF（仅换行符，一行逻辑不动）。
// 用法：node scripts/eol-fix.mjs scripts/a.mjs scripts/b.mjs
import fs from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('用法：node scripts/eol-fix.mjs <文件...>');
  process.exit(2);
}

let changed = 0;
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  if (!s.includes('\r\n')) continue;
  const n = s.replace(/\r\n/g, '\n');
  fs.writeFileSync(f, n, 'utf8');
  changed += 1;
  console.log(`CRLF→LF: ${f}（${s.length - n.length} 字节）`);
}
console.log(changed === 0 ? '没有需要归一的文件' : `已归一 ${changed} 个文件`);