// 零依赖 zip 读写（2026-11-17）
//
// ── 为什么自己写 ────────────────────────────────────────────────────────────
// 试过两个系统工具，中文文件名都是坏的：
//   · bsdtar（Windows 自带 tar.exe -a -c -f）：写进去的是本机 ANSI 码页（GBK），
//     且**不带** UTF-8 标志位。换台非中文码页的电脑解压出来就是一串问号。
//   · PowerShell Compress-Archive：实测同样写 GBK（`子目录` → d7d3 c4bf c2bc）。
// 两个都是"在本机能用、换机出事"的坑，正好违背备份的唯一目的。
//
// ZIP 规范里本来就有解：通用标志位第 11 位（0x0800）= "文件名字段是 UTF-8"，
// 置上之后任何合规解压器都按 UTF-8 读名字，与系统码页无关。所以这里手写读写，
// 只实现备份需要的那一小块：deflate/store、无加密、无 zip64、无分卷。
//
// 不引第三方包的理由：项目是 node 裸跑（没有构建步骤），为了备份去 npm i 一个
// zip 库，等真出事那天反而多一个"依赖没装"的失败点。

import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const SIG_LFH = 0x04034b50; // local file header
const SIG_CDH = 0x02014b50; // central directory header
const SIG_EOCD = 0x06054b50; // end of central directory
const FLAG_UTF8 = 0x0800; // 通用标志位 bit 11：文件名是 UTF-8
const MAX32 = 0xffffffff;

// ── CRC32（zip 用的多项式 0xEDB88320，反射版）───────────────────────────────
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// DOS 时间：1980 起算，秒数只有 5 位（2 秒精度）。年份 < 1980 时钳到 1980。
function dosDateTime(d) {
  const y = Math.max(1980, d.getFullYear());
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
  const date = (((y - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

// 目录遍历：返回 [{ name(相对路径，/ 分隔), abs, mode }]。符号链接按文件读内容，
// 避免包里出现指向本机的绝对路径链接。
export function walkFiles(root, filter) {
  const out = [];
  const rootAbs = path.resolve(root);
  (function walk(dir) {
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // 读不动的目录直接跳，不让整个备份失败
    }
    for (const ent of ents) {
      const abs = path.join(dir, ent.name);
      let st;
      try {
        st = ent.isSymbolicLink() ? fs.statSync(abs) : null;
      } catch {
        continue; // 悬空链接
      }
      const isDir = ent.isDirectory() || (st && st.isDirectory());
      if (filter && !filter(abs, isDir, ent.name)) continue;
      if (isDir) {
        walk(abs);
      } else {
        out.push({ name: path.relative(rootAbs, abs).split(path.sep).join('/'), abs });
      }
    }
  })(rootAbs);
  return out;
}

// writeZip(outPath, [{ name, data | abs, mtime }])
// name 用 / 分隔；调用方负责排序（排好序的包在重复打包时体积更稳定）。
// 逐条写入 fd，不把所有文件读进内存——素材模式一次几百兆，攒在内存里会炸。
export function writeZip(outPath, entries) {
  if (entries.length > 0xfffe) throw new Error(`条目过多（${entries.length}），本实现不支持 zip64`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const fd = fs.openSync(outPath, 'w');
  const cdParts = [];
  let offset = 0;
  let rawBytes = 0;

  try {
    for (const e of entries) {
      const nameBuf = Buffer.from(String(e.name).replace(/\\/g, '/'), 'utf8');
      let raw;
      let mtime = e.mtime;
      if (e.data !== undefined) {
        raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
      } else {
        raw = fs.readFileSync(e.abs);
        if (!mtime) {
          try { mtime = fs.statSync(e.abs).mtime; } catch { /* 用当前时间兜底 */ }
        }
      }
      const crc = crc32(raw);

      // 小文件 / 已压缩过的内容 deflate 反而变大，那就原样存。
      let method = 8;
      let body = zlib.deflateRawSync(raw, { level: 9 });
      if (body.length >= raw.length) {
        method = 0;
        body = raw;
      }

      const { time, date } = dosDateTime(mtime instanceof Date ? mtime : new Date());

      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(SIG_LFH, 0);
      lfh.writeUInt16LE(method === 0 ? 10 : 20, 4); // 解开所需版本：store 只要 1.0
      lfh.writeUInt16LE(FLAG_UTF8, 6);
      lfh.writeUInt16LE(method, 8);
      lfh.writeUInt16LE(time, 10);
      lfh.writeUInt16LE(date, 12);
      lfh.writeUInt32LE(crc, 14);
      lfh.writeUInt32LE(body.length, 18);
      lfh.writeUInt32LE(raw.length, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(0, 28); // extra 长度

      if (offset > MAX32) throw new Error('包体超过 4GB，本实现不支持 zip64');
      fs.writeSync(fd, lfh);
      fs.writeSync(fd, nameBuf);
      if (body.length) fs.writeSync(fd, body);

      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(SIG_CDH, 0);
      cdh.writeUInt16LE(0x031e, 4); // made by: UNIX / 3.0
      cdh.writeUInt16LE(method === 0 ? 10 : 20, 6);
      cdh.writeUInt16LE(FLAG_UTF8, 8);
      cdh.writeUInt16LE(method, 10);
      cdh.writeUInt16LE(time, 12);
      cdh.writeUInt16LE(date, 14);
      cdh.writeUInt32LE(crc, 16);
      cdh.writeUInt32LE(body.length, 20);
      cdh.writeUInt32LE(raw.length, 24);
      cdh.writeUInt16LE(nameBuf.length, 28);
      cdh.writeUInt16LE(0, 30); // extra
      cdh.writeUInt16LE(0, 32); // comment
      cdh.writeUInt16LE(0, 34); // 起始分卷
      cdh.writeUInt16LE(0, 36); // 内部属性
      cdh.writeUInt32LE(((0o100644 << 16) >>> 0), 38); // 外部属性：普通文件 rw-r--r--
      cdh.writeUInt32LE(offset, 42);
      cdParts.push(cdh, nameBuf);

      offset += 30 + nameBuf.length + body.length;
      rawBytes += raw.length;
    }

    const cd = Buffer.concat(cdParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(0, 4); // 本分卷号
    eocd.writeUInt16LE(0, 6); // 目录所在分卷
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20); // 注释长度
    fs.writeSync(fd, cd);
    fs.writeSync(fd, eocd);

    const bytes = offset + cd.length + 22;
    return { bytes, count: entries.length, sourceBytes: rawBytes, cdOffset: offset };
  } finally {
    fs.closeSync(fd);
  }
}

// readZipIndex(zipPath) → { entries: [{ name, method, crc, csize, usize, offset, isUtf8 }], count }
export function readZipIndex(zipPath) {
  const buf = fs.readFileSync(zipPath);
  // EOCD 在结尾，最多带 64KB 注释；从后往前找签名。
  let eocd = -1;
  const floor = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到目录结尾 EOCD）');

  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === MAX32) throw new Error('这个 zip 用了 zip64，本实现不支持');
  if (cdOffset + cdSize > buf.length) throw new Error('zip 目录偏移越界，文件可能被截断');

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(p) !== SIG_CDH) throw new Error(`第 ${i + 1} 条目录记录损坏`);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const lfhOffset = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen);
    const isUtf8 = (flags & FLAG_UTF8) !== 0;
    // 没置 UTF-8 标志的老包：先按 UTF-8 试，非法就退回 latin1（总比抛错强）。
    const name = isUtf8 ? rawName.toString('utf8') : tryUtf8(rawName);
    entries.push({ name, method, crc, csize, usize, offset: lfhOffset, isUtf8 });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, count, buf };
}

function tryUtf8(raw) {
  try {
    const s = raw.toString('utf8');
    return Buffer.from(s, 'utf8').equals(raw) ? s : raw.toString('latin1');
  } catch {
    return raw.toString('latin1');
  }
}

// 防 zip slip：拒绝绝对路径与任何 `..` 段。
export function isSafeEntryName(name) {
  if (!name) return false;
  if (name.startsWith('/') || name.startsWith('\\')) return false;
  if (/^[a-zA-Z]:/.test(name)) return false;
  return !name.split(/[\\/]/).some((seg) => seg === '..');
}

export function extractEntry(buf, entry) {
  const sig = buf.readUInt32LE(entry.offset);
  if (sig !== SIG_LFH) throw new Error(`条目 ${entry.name} 的本地头损坏`);
  const nameLen = buf.readUInt16LE(entry.offset + 26);
  const extraLen = buf.readUInt16LE(entry.offset + 28);
  const start = entry.offset + 30 + nameLen + extraLen;
  const body = buf.subarray(start, start + entry.csize);
  if (entry.method === 0) return Buffer.from(body);
  if (entry.method === 8) return zlib.inflateRawSync(body);
  throw new Error(`条目 ${entry.name} 用了不支持的压缩方式 ${entry.method}`);
}

export function listZip(zipPath) {
  const { entries } = readZipIndex(zipPath);
  return entries.map((e) => e.name);
}
