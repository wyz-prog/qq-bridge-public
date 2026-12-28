#!/usr/bin/env node
/**
 * 计算 @deepseek-ai/dsh-mcp-client 的依赖闭包，并对比 profile 已有包。
 * 只读分析：不改任何文件。
 */
import fs from 'node:fs';
import path from 'node:path';

const ASAR = 'D:/DSH-Desktop/resources/app.asar';
const PROFILE_NM = '/home/user/.dsh/profiles/desktop/node_modules';
const ASAR_NM = 'dsh/node_modules';

// ---- asar 读取 ----
const fd = fs.openSync(ASAR, 'r');
const head = Buffer.alloc(16);
fs.readSync(fd, head, 0, 16, 0);
const jsonSize = head.readUInt32LE(12);
const jb = Buffer.alloc(jsonSize);
fs.readSync(fd, jb, 0, jsonSize, 16);
const header = JSON.parse(jb.toString('utf8'));
const BASE = 16 + jsonSize;

function getNode(p) {
  let n = header;
  for (const s of p.split('/')) {
    if (!n.files || !n.files[s]) return null;
    n = n.files[s];
  }
  return n;
}
function readFile(p) {
  const n = getNode(p);
  if (!n || n.files) return null;
  const buf = Buffer.alloc(n.size);
  fs.readSync(fd, buf, 0, n.size, BASE + parseInt(n.offset || 0));
  return buf;
}
function listPkgDirs() {
  const nm = getNode(ASAR_NM);
  const out = new Set();
  if (!nm || !nm.files) return out;
  for (const k of Object.keys(nm.files)) {
    if (k.startsWith('@')) {
      const sc = nm.files[k];
      if (sc.files) for (const k2 of Object.keys(sc.files)) out.add(`${k}/${k2}`);
    } else out.add(k);
  }
  return out;
}

const available = listPkgDirs();
console.log('asar 内可解析包数:', available.size);

function pkgJson(name) {
  const buf = readFile(`${ASAR_NM}/${name}/package.json`);
  if (!buf) return null;
  try { return JSON.parse(buf.toString('utf8')); } catch { return null; }
}

// ---- 递归闭包 ----
const needed = new Map(); // name -> reason
const queue = [['@deepseek-ai/dsh-mcp-client', '入口']];
while (queue.length) {
  const [name, reason] = queue.shift();
  if (needed.has(name)) continue;
  if (!available.has(name)) { needed.set(name, `[缺失!] ${reason}`); continue; }
  const j = pkgJson(name);
  if (!j) { needed.set(name, reason); continue; }
  needed.set(name, reason);
  for (const dep of Object.keys(j.dependencies || {})) queue.push([dep, `${name} 的 dependencies`]);
  for (const dep of Object.keys(j.peerDependencies || {})) queue.push([dep, `${name} 的 peerDependencies`]);
}

// ---- 对比 profile ----
const report = [];
for (const [name, reason] of needed) {
  const inProfile = fs.existsSync(path.join(PROFILE_NM, name));
  const inAsar = available.has(name);
  report.push({ name, reason, inProfile, inAsar });
}

const missing = report.filter(r => !r.inProfile);
const present = report.filter(r => r.inProfile);

console.log(`\n=== 依赖闭包共 ${report.length} 个包 ===`);
console.log(`profile 已有: ${present.length}`);
console.log(`需要补齐: ${missing.length}`);

console.log('\n--- 需要补齐的包 ---');
for (const r of missing) console.log(`  ${r.inAsar ? 'asar有' : '【asar也没有】'}  ${r.name}   <- ${r.reason}`);

console.log('\n--- profile 已有（无需处理）---');
for (const r of present) console.log(`  ${r.name}`);

fs.writeFileSync('D:/qq-bridge/state/_dep-plan.json', JSON.stringify({ missing, present, needed: report }, null, 2));
console.log('\n计划已写入 state/_dep-plan.json');
