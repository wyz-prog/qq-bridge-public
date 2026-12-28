// Electron asar 只读访问（0 依赖，按需读单个文件，不解包整包）
//
// 为什么需要它（2026-12-16）：
//   DSH 0.3 的桌面版把内置包全部打进 `<安装目录>/resources/app.asar`，profiles 的
//   `node_modules/@deepseek-ai` 只剩 21 个零碎小包。于是 `dsh-tool-names.mjs` 只抽到
//   20 个工具名，把守卫名单里 90 多个**真实存在**的工具判成「拼写假名」——误判方向正好
//   是「逼人删守卫名单 = 自己拆安全边界」。
//   社区同款做法是 @electron/asar 的 `listPackage` + `extractFile`；这里只要读索引和
//   少量 js/yml，就直接按 asar 的 header pickle + 文件偏移读，省掉一个构建依赖。
//
// 实测格式（Electron 30+，2026-12-16 在 /srv/DSH-Desktop\resources\app.asar 上验过）：
//   [0..4)   uint32 = 4                       （pickle 头长度字段）
//   [4..8)   uint32 = payloadSize             （整个 header pickle 大小）
//   [8..12)  uint32 = jsonLen                 （header JSON 字符串长度）
//   [12..16) 对齐填充
//   [16..16+jsonLen) header JSON
//   文件数据区起点 = 8 + payloadSize
import fs from 'node:fs';
import path from 'node:path';

/**
 * 打开 asar 并返回索引。失败返回 null（调用方应当静默降级，不能把「读不到 asar」当红）。
 * @returns {{ fd: number, files: Array<{path: string, size: number, offset: number}>, dataOffset: number }|null}
 */
export function openAsar(asarPath) {
  let fd;
  try {
    if (!asarPath || !fs.existsSync(asarPath)) return null;
    fd = fs.openSync(asarPath, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const payload = head.readUInt32LE(4);
    const jsonLen = head.readUInt32LE(8);
    if (!payload || !jsonLen || jsonLen > 64 * 1024 * 1024) { fs.closeSync(fd); return null; }
    const buf = Buffer.alloc(jsonLen);
    fs.readSync(fd, buf, 0, jsonLen, 16);
    const txt = buf.toString('utf8');
    // 尾部可能有对齐垃圾，截到最后一个右花括号
    const header = JSON.parse(txt.slice(0, txt.lastIndexOf('}') + 1));
    const files = [];
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files || {})) {
        const full = prefix + '/' + name;
        if (child.files) walk(child, full);
        else files.push({ path: full, size: Number(child.size) || 0, offset: Number(child.offset) || 0 });
      }
    };
    walk(header, '');
    return { fd, files, dataOffset: 8 + payload };
  } catch {
    try { if (fd !== undefined) fs.closeSync(fd); } catch { /* ignore */ }
    return null;
  }
}

/** 按索引读单个文件的文本；超限或读失败返回 ''。 */
export function readAsarText(index, entry, maxBytes = 400_000) {
  if (!index || !entry || !entry.size || entry.size > maxBytes) return '';
  try {
    const b = Buffer.alloc(entry.size);
    fs.readSync(index.fd, b, 0, entry.size, index.dataOffset + entry.offset);
    return b.toString('utf8');
  } catch { return ''; }
}

export function closeAsar(index) {
  try { if (index && index.fd !== undefined) fs.closeSync(index.fd); } catch { /* ignore */ }
}

/**
 * 定位桌面版 app.asar。顺序：环境变量 → 已知安装位置。
 * 找不到返回 null（CLI/无桌面版安装的环境本来就没有 asar，属正常）。
 */
export function findDshAsar() {
  const cands = [
    process.env.DSH_ASAR,
    'D:/DSH-Desktop/resources/app.asar',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DeepSeek Harness', 'resources', 'app.asar'),
    path.join(process.env.ProgramFiles || '', 'DeepSeek Harness', 'resources', 'app.asar'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'DeepSeek Harness', 'resources', 'app.asar'),
  ].filter(Boolean);
  for (const c of cands) {
    try { if (fs.existsSync(c) && fs.statSync(c).size > 1024 * 1024) return c; } catch { /* ignore */ }
  }
  return null;
}
