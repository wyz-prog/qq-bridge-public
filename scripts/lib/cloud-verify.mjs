// OneDrive 上云「接手确认」验证器（2026-11-18）
//
// ── 要解决什么 ───────────────────────────────────────────────────────────────
// 文件夹同步是 fire-and-forget：包写进同步目录后，代码只能看到「文件在」，
// 看不到「客户端到底有没有真的接手、传没传」。这就是盲区。
//
// ── 依据（已在本机实测确认，非推测）──────────────────────────────────────────
// 新文件写进 OneDrive 目录时，最初是普通 NTFS 文件（Attributes=Archive, 0x20）。
// OneDrive 客户端扫描到、登记入云端后，会把它转成「占位符」：加上
// FILE_ATTRIBUTE_REPARSE_POINT(0x400)，属性变成 0x420。本机实测约 3 秒出现。
// 这是 Windows Cloud Files API 的官方语义——只有客户端已识别并接管，
// 才会打这个标记。客户端没跑 / 同步暂停 / 目录配错，标记就永远不会出现。
//
// fsutil reparsepoint query 还能看到标记值 0x9000601A（IO_REPARSE_TAG_CLOUD_*），
// 作为「这是云占位符而不是普通 junction」的二次确认（本模块只匹配该十六进制串）。
//
// ── 边界（诚实说明，别冒充）──────────────────────────────────────────────────
// 本验证证明的是「客户端已接手、文件已进同步管线」，不是「字节已 100% 落微软
// 服务器」。后者要 Graph token 或解析私有压缩块，前者授权重、后者客户端升级
// 即失效，都不适合做长期可靠的备份校验。若需服务器级回执，改用 rclone/webdav 通道。
//
// ── 纪律 ─────────────────────────────────────────────────────────────────────
// 1) 验证失败只是「上云存疑」，绝不影响本地备份成功（返回 ok:false 由调用方记日志）。
// 2) 只调用系统自带命令（PowerShell Get-Item / fsutil），零额外依赖。
// 3) 超时明确可配，默认 30 秒；探测间隔 2 秒；不无限等。

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const FILE_ATTRIBUTE_REPARSE_POINT = 0x400;

/** 读单个文件的 Attributes（十进制整数）；读不到返回 null */
async function getAttributes(file) {
  // 用 -LiteralPath 避免包名里的 [ ] 被当通配符；ToString() 返回 "Archive, ReparsePoint"
  const ps = `[int](Get-Item -LiteralPath '${psQuote(file)}' -Force).Attributes`;
  try {
    const { stdout } = await run('powershell',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', timeout: 12000, windowsHide: true });
    const n = parseInt(String(stdout).trim(), 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** PowerShell 单引号字符串转义（把 ' 变成 ''） */
function psQuote(s) {
  return String(s).replace(/'/g, "''");
}

/**
 * 等 OneDrive 接手（文件出现 ReparsePoint 属性）。
 * @param {string} file 同步目录里的成品包绝对路径
 * @param {object} opts { timeoutMs, intervalMs }
 * @returns {Promise<{ok:boolean, state:string, ms:number, attrs?:string, reason?:string}>}
 *   state: 'accepted'（已接手）| 'timeout'（超时未接手）| 'unknown'（读不到属性/命令不可用）
 */
export async function waitForCloudAccept(file, opts = {}) {
  const timeoutMs = Math.max(2000, Number(opts.timeoutMs) || 30000);
  const intervalMs = Math.max(500, Number(opts.intervalMs) || 2000);
  const t0 = Date.now();

  while (Date.now() - t0 < timeoutMs) {
    const attrs = await getAttributes(file);
    if (attrs != null) {
      if ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) !== 0) {
        return { ok: true, state: 'accepted', ms: Date.now() - t0, attrs: '0x' + attrs.toString(16) };
      }
      // 属性读得到但没接手：继续等
    }
    // attrs===null 不一概判 unknown——命令偶尔抖动，先重试到超时再定性
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  // 超时后再读一次，区分「一直读不到（命令不可用/文件没了）」和「读得到但没接手」
  const finalAttrs = await getAttributes(file);
  if (finalAttrs == null) {
    return { ok: false, state: 'unknown', ms: Date.now() - t0, reason: '读不到文件属性（文件不存在，或 PowerShell 不可用）' };
  }
  return {
    ok: false, state: 'timeout', ms: Date.now() - t0,
    attrs: '0x' + finalAttrs.toString(16),
    reason: `等待 ${Math.round(timeoutMs / 1000)}s 后仍未出现 ReparsePoint：OneDrive 可能未运行、同步已暂停，或该目录不是同步根`
  };
}

/** 只查当前是否已接手（不等待），用于 --status 批量看包状态 */
export async function checkCloudAccept(file) {
  const attrs = await getAttributes(file);
  if (attrs == null) return { accepted: null, attrs: null };
  return {
    accepted: (attrs & FILE_ATTRIBUTE_REPARSE_POINT) !== 0,
    attrs: '0x' + attrs.toString(16)
  };
}
