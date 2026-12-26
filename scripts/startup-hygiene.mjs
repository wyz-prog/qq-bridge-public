#!/usr/bin/env node
/**
 * startup-hygiene.mjs —— 启动文件夹卫生员
 *
 * 根因（2026-11-22 实测确认）：
 *   Windows 登录时 Explorer 会对 Startup 目录里**每一个**文件做一次 ShellExecute("open")。
 *   只要该文件的扩展名在注册表里没有默认 ProgId —— 也就是 `x.vbs.bak-20261119`、
 *   `x.bat.disabled-20261028`、`x.lnk.disabled-by-bridge` 这种我们「原地备份/原地停用」留下的
 *   后缀 —— ShellExecute 就会退回「选取应用」对话框。能被记事本接手的（.vbs.bak / .bat.bak /
 *   .ps1）则直接弹出记事本窗口，还会顺手把 TabState 里的旧标签页一起恢复出来。
 *
 *   2026-11-22 22:08~22:09 开机：Startup 里 5 个 .bak + 5 个 .disabled 残留
 *   → 5 次「选取应用」+ 1 个带 4 个旧标签页的记事本窗口。证据：
 *     - OpenWith.exe 父进程恒为 svchost.exe(1720) -Embedding（Shell COM 激活）
 *     - TabState\*.bin 里记录的路径全部落在 ...\Start Menu\Programs\Startup\ 下
 *     - HKCR\.bak / .bak-20261119 / .disabled-* 的默认 ProgId 均为空
 *
 * 结论：**停用启动项不能原地改后缀**。必须搬出 Startup 目录。
 *
 * 本脚本：扫 Startup，白名单以外的文件一律搬到归档目录（不删除），记日志，幂等。
 *   node startup-hygiene.mjs            # 执行
 *   node startup-hygiene.mjs --dry-run  # 只报告不动手
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { EXE } from '../src/lib-exe.mjs';

const STARTUP = path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows',
  'Start Menu', 'Programs', 'Startup');
const ARCHIVE_ROOT = '/srv/\agent-data\\_archive';
const LOG = '/srv/\qq-bridge\\state\\startup-hygiene.log';

// 登录时 Explorer 能正常「跑起来」的扩展名。其余一律视为地雷。
// 注意 .ps1 不在白名单：本机 HKCR\.ps1 默认 ProgId 为空，放进 Startup 会弹记事本/选取应用。
const RUNNABLE = new Set(['.vbs', '.vbe', '.js', '.jse', '.ws', '.wsf', '.wsc',
  '.bat', '.cmd', '.exe', '.com', '.lnk', '.url', '.pif']);

// 系统自己维护的文件，绝不碰
const SYSTEM_FILES = new Set(['desktop.ini', 'thumbs.db']);

const DRY = process.argv.includes('--dry-run');

function log(line) {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const s = `[${ts}] ${line}`;
  console.log(s);
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, s + '\r\n', 'utf8');
  } catch { /* 日志写不进去不该让整件事失败 */ }
}

/** 注册表里该扩展名有没有默认 ProgId。reg 不可用（沙箱黑名单）时返回 null，只影响日志措辞。 */
function hasProgId(ext) {
  try {
    const out = execFileSync(EXE('reg'), ['query', `HKCR\\${ext}`, '/ve'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
    const m = out.match(/REG_SZ\s+(\S.*)$/m);
    return !!(m && m[1].trim());
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'EPERM' || err.code === 'EACCES')) return null;
    return false; // reg 查询失败（键不存在 = 无 ProgId）
  }
}

function progIdNote(ok) {
  if (ok === true) return '有 ProgId，会被打开成窗口';
  if (ok === false) return '无 ProgId，弹「选取应用」';
  return 'ProgId 未知（reg 不可用），保守搬走';
}

function isLandmine(name) {
  const lower = name.toLowerCase();
  if (SYSTEM_FILES.has(lower)) return { mine: false };
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return { mine: true, why: '无扩展名，ShellExecute 无法确定打开方式' };

  const ext = lower.slice(dot);
  if (RUNNABLE.has(ext)) return { mine: false };

  // 非可执行扩展名一律搬走：有 ProgId 的会被「打开成窗口」（.txt→记事本、.ps1→记事本），
  // 没 ProgId 的直接弹「选取应用」。两种都是登录骚扰，唯一正确做法是让它不在 Startup 里。
  const ok = hasProgId(ext);
  const isBackupSuffix = /\.(bak|old|orig|disabled)(-\S*)?$/.test(lower) || /\.bak-\S+$/.test(lower);
  return {
    mine: true,
    why: isBackupSuffix
      ? `原地备份后缀 ${ext}（${progIdNote(ok)}）`
      : `非可执行扩展名 ${ext}（${progIdNote(ok)}）`,
  };
}

function main() {
  if (!fs.existsSync(STARTUP)) {
    log(`SKIP 启动文件夹不存在: ${STARTUP}`);
    return;
  }
  const entries = fs.readdirSync(STARTUP, { withFileTypes: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const dest = path.join(ARCHIVE_ROOT, `startup-hygiene-${stamp}`);

  let moved = 0, kept = 0;
  for (const e of entries) {
    if (!e.isFile()) { kept++; continue; }
    const verdict = isLandmine(e.name);
    if (!verdict.mine) { kept++; continue; }

    const src = path.join(STARTUP, e.name);
    if (DRY) {
      log(`[dry-run] 应搬走 ${e.name}  ← ${verdict.why}`);
      moved++;
      continue;
    }
    try {
      fs.mkdirSync(dest, { recursive: true });
      // 先复制成功再删原件，避免半途失败把文件弄丢
      fs.copyFileSync(src, path.join(dest, e.name));
      if (fs.statSync(path.join(dest, e.name)).size !== fs.statSync(src).size) {
        throw new Error('复制后大小不一致，放弃删除原件');
      }
      fs.unlinkSync(src);
      log(`MOVED ${e.name} → ${dest}  ← ${verdict.why}`);
      moved++;
    } catch (err) {
      log(`FAIL  ${e.name}: ${err.message}`);
    }
  }

  if (moved === 0) {
    log(`OK 启动文件夹干净（${kept} 个正常条目，0 个地雷）`);
  } else {
    log(`DONE 搬走 ${moved} 个地雷，保留 ${kept} 个正常条目 → ${dest}`);
  }
}

main();
