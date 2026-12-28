#!/usr/bin/env node
/**
 * 从 app.asar 提取缺失的依赖包到 profile/node_modules。
 * 安全规则：
 *  - 目标已存在则跳过（绝不覆盖）
 *  - 先 dry-run 统计体积
 * 用法: node scripts/asar-extract-deps.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';

const ASAR = 'D:/DSH-Desktop/resources/app.asar';
const PROFILE_NM = '/home/user/.dsh/profiles/desktop/node_modules';
const ASAR_NM = 'dsh/node_modules';
const APPLY = process.argv.includes('--apply');

const plan = JSON.parse(fs.readFileSync('D:/qq-bridge/state/_dep-plan.json', 'utf8'));
const targets = plan.missing.filter(m => m.inAsar).map(m => m.name);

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

function collect(dirPath, out = []) {
  const n = getNode(dirPath);
  if (!n || !n.files) return out;
  for (const k of Object.keys(n.files)) {
    const c = n.files[k];
    const p = `${dirPath}/${k}`;
    if (c.files) collect(p, out);
    else out.push({ asarPath: p, size: c.size, offset: parseInt(c.offset || 0) });
  }
  return out;
}

let totalFiles = 0, totalBytes = 0;
const work = [];
for (const name of targets) {
  const dest = path.join(PROFILE_NM, name);
  if (fs.existsSync(dest)) { console.log(`跳过（已存在）: ${name}`); continue; }
  const files = collect(`${ASAR_NM}/${name}`);
  if (!files.length) { console.log(`⚠ asar 内为空: ${name}`); continue; }
  const bytes = files.reduce((a, f) => a + f.size, 0);
  work.push({ name, dest, files, bytes });
  totalFiles += files.length;
  totalBytes += bytes;
  console.log(`${String(files.length).padStart(4)} 文件  ${(bytes / 1024).toFixed(0).padStart(7)} KB  ${name}`);
}

console.log(`\n合计: ${work.length} 个包, ${totalFiles} 个文件, ${(totalBytes / 1048576).toFixed(1)} MB`);
if (!APPLY) {
  console.log('\n[dry-run] 未写入。加 --apply 执行提取。');
  process.exit(0);
}

const buf = Buffer.alloc(1024 * 1024);
let written = 0;
for (const w of work) {
  for (const f of w.files) {
    const rel = f.asarPath.slice(`${ASAR_NM}/${w.name}/`.length);
    const outPath = path.join(w.dest, rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const b = Buffer.alloc(f.size);
    if (f.size > 0) fs.readSync(fd, b, 0, f.size, BASE + f.offset);
    fs.writeFileSync(outPath, b);
    written++;
  }
  console.log(`✅ 已提取 ${w.name}`);
}
console.log(`\n完成: ${written} 个文件已写入`);
fs.closeSync(fd);
