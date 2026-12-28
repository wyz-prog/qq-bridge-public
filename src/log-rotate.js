// 日志轮转（2026-11-27）：写日志的进程在启动时检查一次，超过阈值就改名成 .1（只留一代）。
//
// 为什么只能在启动时做：Windows 上运行中的句柄 rename 会 EBUSY；日志句柄由写入进程自己
// 持有，只有它还没打开文件的那一刻能安全换名。bridge-daemon 对 bridge-stdout.log 用的
// 就是同一思路（启动前轮转），这里抽出来给其它长期只追加的日志复用。
//
// 社区同类做法一致：按大小滚动 + 限制保留代数（rotating-file-stream / logroller /
// bunyan-rotating-file-stream 都是 maxSize + maxFiles）。不引第三方包，保持零依赖。
import fs from 'node:fs';

/**
 * 文件超过 maxBytes 时改名为 "<file>.1"（覆盖旧的 .1）。
 * 返回 { bytes, renamed } 便于调用方留痕；文件不存在或被占用都返回 null，不影响主流程。
 */
export function rotateLogIfLarge(file, maxBytes = 8 * 1024 * 1024) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size < maxBytes) return null;
    const old = file + '.1';
    try { fs.rmSync(old, { force: true }); } catch {}
    fs.renameSync(file, old);
    return { bytes: st.size, renamed: old };
  } catch {
    return null;
  }
}
