#!/usr/bin/env node
// 轮换 TokenHub API Key：把 /home/user/.dsh/tokenhub-key.txt 的内容
// 写进 .dsh/.credentials.yaml 的 refs 段（TOKENHUB_API_KEY）。
// 全程不回显 key；已存在则覆盖更新。写前自动留一份 .bak。
import fs from 'node:fs';
import path from 'node:path';

const HOME = '/home/user/.dsh';
const KEY_FILE = path.join(HOME, 'tokenhub-key.txt');
const CRED_FILE = path.join(HOME, '.credentials.yaml');

const key = fs.readFileSync(KEY_FILE, 'utf8').trim();
if (!/^sk-/.test(key)) {
  console.error('[rotate-tokenhub-key] key 格式不对（应以 sk- 开头），已中止');
  process.exit(1);
}

const text = fs.readFileSync(CRED_FILE, 'utf8');
const eol = text.includes('\r\n') ? '\r\n' : '\n';
const lines = text.split(/\r?\n/);
const existing = lines.findIndex((l) => l.trim().startsWith('TOKENHUB_API_KEY:'));

let out;
if (existing >= 0) {
  const indent = lines[existing].match(/^\s*/)?.[0] ?? '  ';
  lines[existing] = `${indent}TOKENHUB_API_KEY: ${key}`;
  out = lines.join(eol);
  console.log('[rotate-tokenhub-key] 已更新既有 TOKENHUB_API_KEY');
} else {
  const refsAt = lines.findIndex((l) => l.trim() === 'refs:');
  if (refsAt < 0) {
    console.error('[rotate-tokenhub-key] 找不到 refs 段，已中止');
    process.exit(1);
  }
  let end = lines.length;
  for (let j = refsAt + 1; j < lines.length; j += 1) {
    if (lines[j].trim() && !/^\s/.test(lines[j])) { end = j; break; }
  }
  lines.splice(end, 0, `  TOKENHUB_API_KEY: ${key}`);
  out = lines.join(eol);
  console.log('[rotate-tokenhub-key] 已在 refs 段新增 TOKENHUB_API_KEY');
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
fs.writeFileSync(`${CRED_FILE}.bak-${stamp}`, text);
fs.writeFileSync(CRED_FILE, out);
console.log(`[rotate-tokenhub-key] 备份: ${CRED_FILE}.bak-${stamp}`);
console.log('[rotate-tokenhub-key] 完成（key 内容未输出）');
