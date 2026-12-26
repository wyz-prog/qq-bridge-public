#!/usr/bin/env node
// lib-asar-patch.mjs — asar 就地改字节的共享库（2026-12-02）。
//
// 为什么要有它：DSH 的 app.asar（199MB）里有两处需要打补丁的代码
//（切断「切模型顺手改写部署默认模型」+ 「推理等级缺省 high 改 low」）。
// 之前是两个脚本各自抄一份 header 解析与写回逻辑，判据是「字符串片段命中数」，
// 备份是「每次都 copyFileSync 整个 199MB 的文件」。三个问题：
//   1) 判据只看片段命中，分不清「这个 asar 是打过补丁的」还是「被升级覆盖回官方版」；
//   2) 每次 DSH 重启都跑一遍 apply，已打过也走一遍全量复制，磁盘上堆出一串 199MB 备份；
//   3) 两份 header 解析漂移，改一处忘一处（11-13 那次 asar 定位法就是这么定下来的）。
//
// 现在统一到本库：
//   · 状态判定用条目内容哈希（sha256），不只看片段命中 ——
//     「已打补丁」「官方原样」「被覆盖」三态分明；
//   · 备份按内容去重：目标条目内容没变就不备份、不写回（幂等）；
//   · header 解析只有这一份。
//
// asar 结构（2026-11-13 实测记录）：
//   [0..3]  size pickle 的 payload 长度（恒为 4）
//   [4..7]  header pickle 的总长度 S
//   [8..11] header pickle 内 json 字符串长度 L
//   [12..]  json
//   数据区起点 = 8 + S（header pickle 自带 4 字节对齐填充，S 已含）
//   实际偏移 = 数据区起点 + Number(node.offset)
//
// 为什么必须等长替换：asar 是「header + 定长数据区」，长度变化会让后面所有条目 offset 失效。
// 等长写只动目标文件的几万字节，头部 size/offset 与文件总长都不变，运行中的进程也读不坏，
// 所以不必停应用（改动在下次启动生效）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const DEFAULT_ASAR = process.env.DSH_ASAR || '/srv/\DSH-Desktop\\resources\\app.asar';

/** 读 asar 头部：返回 { json, baseOffset }。 */
export function readHeader(fd) {
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, 0);
  const headerSize = head.readUInt32LE(4);
  const headerBuf = Buffer.alloc(headerSize);
  fs.readSync(fd, headerBuf, 0, headerSize, 8);
  const jsonLen = headerBuf.readUInt32LE(4);
  const json = JSON.parse(headerBuf.slice(8, 8 + jsonLen).toString('utf8'));
  return { json, baseOffset: 8 + headerSize };
}

/** 在 asar 的 json 树里按路径找条目。 */
export function findEntry(node, parts) {
  let cur = node;
  for (const p of parts) {
    if (!cur || !cur.files || !cur.files[p]) return null;
    cur = cur.files[p];
  }
  return cur;
}

/** 读出某个条目的原始字节。 */
export function readEntryBuffer(fd, json, baseOffset, parts) {
  const entry = findEntry(json, parts);
  if (!entry) throw new Error('asar 里找不到条目: ' + parts.join('/'));
  if (!entry.offset) throw new Error('条目没有 offset（可能被标记为 unpacked）: ' + parts.join('/'));
  const abs = baseOffset + Number(entry.offset);
  const buf = Buffer.alloc(Number(entry.size));
  fs.readSync(fd, buf, 0, buf.length, abs);
  return { entry, abs, buf };
}

/** 条目内容的 sha256（十六进制）。用于判断「这个 asar 是不是我们打过的那一版」。 */
export function contentHash(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 统计子串出现次数。 */
export function countOf(text, needle) {
  if (!needle) return 0;
  return text.split(needle).length - 1;
}

/**
 * 整文件内容哈希（流式读，不把 199MB 塞进内存）。
 * 备份去重必须用**整文件**哈希：补丁只改文件中部（条目数据区），
 * 头 1MB + 尾 1MB 的采样哈希分不出「官方原样」和「已打补丁」——
 * 那是本脚本 12-02 上午的实测结论（头尾采样会把 5 份不同内容的 asar 误判成同一份）。
 */
export function fileHash(p) {
  const fd = fs.openSync(p, 'r');
  const h = crypto.createHash('sha256');
  const buf = Buffer.alloc(4 * 1024 * 1024);
  try {
    let pos = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/**
 * 备份 asar，按**整文件内容哈希**去重：
 * 同一份内容不重复备份（否则每次 DSH 重启都多一份 199MB）。
 * 已有备份里若已存在内容完全相同的一份，直接复用那个路径，不新增文件。
 * @returns {{ path: string, reused: boolean, hash: string }}
 */
export function backupAsar(asarPath, tag) {
  const hash = fileHash(asarPath);
  const short = hash.slice(0, 12);
  const backup = asarPath + '.bak-' + tag + '-' + short;
  if (fs.existsSync(backup)) return { path: backup, reused: true, hash };
  // 老备份是用别的命名规则建的（条目哈希/时间戳），按内容找一份同内容的复用，避免白多 199MB
  for (const b of listAsarBackups(asarPath)) {
    if (b.hash === hash) return { path: path.join(path.dirname(asarPath), b.name), reused: true, hash };
  }
  fs.copyFileSync(asarPath, backup);
  return { path: backup, reused: false, hash };
}

/**
 * 列出 asar 旁边的备份，并按**文件内容哈希**标出重复。
 * 只读报告，不删除 —— 删除要走 mavis-trash（本地安全策略拦截永久删除）。
 * @returns {Array<{ name, mb, hash, dupOf }>}
 */
export function listAsarBackups(asarPath) {
  const dir = path.dirname(asarPath);
  const base = path.basename(asarPath);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  const seen = new Map();
  for (const name of names.filter((n) => n.startsWith(base + '.bak'))) {
    const p = path.join(dir, name);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (!st.isFile()) continue;
    // 整文件哈希（流式）：头尾采样会把「官方原样」和「已打补丁」误判成同一份，
    // 那会让清理决策删错备份。199MB×5 份，几秒钟，值这个准确度。
    let h;
    try {
      h = fileHash(p);
    } catch { continue; }
    const dupOf = seen.get(h) || null;
    if (!dupOf) seen.set(h, name);
    // hash 保留完整值：backupAsar 靠它做「同内容复用」，截断会导致永远匹配不上、反复多备一份。
    out.push({ name, mb: Math.round(st.size / 1048576 * 10) / 10, hash: h, short: h.slice(0, 12), dupOf });
  }
  return out;
}

/** 原地等长写回一个条目。 */
export function writeEntry(asarPath, abs, text) {
  const fd = fs.openSync(asarPath, 'r+');
  try {
    const b = Buffer.from(text, 'utf8');
    fs.writeSync(fd, b, 0, b.length, abs);
  } finally {
    fs.closeSync(fd);
  }
}

/** 语法自检：把打完补丁的整份源码丢给 node --check（只证明能解析，不证明行为对）。 */
export function syntaxOk(source) {
  const tmp = path.join(os.tmpdir(), 'asar-verify-' + process.pid + '.mjs');
  fs.writeFileSync(tmp, source);
  const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
  fs.unlinkSync(tmp);
  return { ok: r.status === 0, err: String(r.stderr || '').split('\n').slice(0, 4).join(' ') };
}
