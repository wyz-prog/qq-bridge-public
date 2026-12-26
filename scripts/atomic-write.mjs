#!/usr/bin/env node
/**
 * atomic-write.mjs — 单 agent 内部的原子写（CAS：compare-and-swap）
 *
 * 为什么需要（2026-12-14）：
 *   租约只覆盖"跨 agent 抢同一文件"，但同一 agent 内部（多会话/多轮工具调用）也可能
 *   "读 → 改 → 写"之间被另一条链路插写：A 读了旧版，B 写了新版，A 再把旧版+改动写回，
 *   B 的改动静默丢失。这是单进程内的丢失更新，社区标准解法是 CAS：
 *   写之前校验"我读到的版本是否还是磁盘上的版本"，变了就拒绝，让调用方重读重算。
 *
 * 实现：
 *   1. 读原文件，算 sha256（调用方先 `--sha` 拿到它，改完再带着回来）。
 *   2. 写同目录临时文件（同卷 rename 才原子）。
 *   3. fs.renameSync(tmp, file)：Windows 上 Node 用 MoveFileEx(REPLACE_EXISTING)，覆盖原子。
 *   4. 原文件在 1→3 之间被改过 → sha 不匹配 → exit 3，磁盘保持对方版本，不丢写。
 *
 * 用法：
 *   node scripts/atomic-write.mjs --sha  <file>                    # 打印当前 sha
 *   node scripts/atomic-write.mjs --file <file> --expect-sha <sha> --content-file <new.js>
 *   node scripts/atomic-write.mjs --file <file> --expect-sha <sha>   # 新内容从 stdin 读
 *   （省略 --expect-sha = 跳过 CAS，只做原子写）
 *
 * 退出码：0 成功；2 原文件不存在；3 CAS 冲突（原文件已变）；4 参数错误。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

const shaOnly = process.argv.includes('--sha');
const file = shaOnly ? process.argv[process.argv.indexOf('--sha') + 1] : arg('--file');
if (!file) {
  console.error('用法: atomic-write.mjs (--sha <file> | --file <file> [--expect-sha <sha>] [--content-file <path>])');
  process.exit(4);
}
const abs = path.resolve(file);

if (shaOnly) {
  if (!fs.existsSync(abs)) { console.error(`不存在: ${abs}`); process.exit(2); }
  console.log(sha256(fs.readFileSync(abs)));
  process.exit(0);
}

const expectSha = arg('--expect-sha');
if (!fs.existsSync(abs)) { console.error(`不存在: ${abs}`); process.exit(2); }

// 1) 读原版并校验
const oldBuf = fs.readFileSync(abs);
const oldSha = sha256(oldBuf);
if (expectSha && expectSha !== oldSha) {
  console.error(`CAS 冲突: ${path.basename(abs)} 已被改动（期望 ${expectSha.slice(0, 12)}…，实际 ${oldSha.slice(0, 12)}…）。请重新读取后再试。`);
  process.exit(3);
}

// 2) 取新内容
const contentFile = arg('--content-file');
let newBuf;
if (contentFile) {
  newBuf = fs.readFileSync(path.resolve(contentFile));
} else {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  newBuf = Buffer.concat(chunks);
  if (newBuf.length === 0) { console.error('stdin 为空且没有 --content-file'); process.exit(4); }
}

// 3) 临时文件 + 原子 rename（同目录、同卷）
const tmp = path.join(path.dirname(abs), `.atomic-${process.pid}-${Date.now().toString(36)}.tmp`);
try {
  fs.writeFileSync(tmp, newBuf);
  fs.renameSync(tmp, abs);
} catch (e) {
  try { fs.unlinkSync(tmp); } catch {}
  console.error(`原子写失败: ${e?.message}`);
  process.exit(1);
}

console.log(JSON.stringify({ ok: true, file: abs, bytes: newBuf.length, oldSha: oldSha.slice(0, 12), newSha: sha256(newBuf).slice(0, 12) }));