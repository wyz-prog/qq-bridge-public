// A2 OS 级隔离：把真实执行动作交给独立 Windows 账户（DSH-Away）跑，不再用当前用户权限。
//
// 为什么需要这一层：sandbox.mode=dedicated-account 原来只是**策略层**承诺——执行器仍在
// 桥接/调度器进程里，以当前用户权限写盘。账户建了，但没被用于执行路径。
//
// 本模块只负责"把一次动作安全地送进另一个账户"：
//   · spec/结果落在系统临时目录（当前用户可读写，DSH-Away 被用户目录 ACL 挡住）；
//   · 子脚本经 stdin 传入，不落可执行文件；
//   · 凭据在仓库外（默认 ~/.qq-bridge-secrets/a2-credential.json）；
//   · 不支持的 action 一律失败，不静默回退到当前用户。
//
// 失败语义是 fail-closed：隔离执行不可用时抛错，调用方按 denied 处理，绝不偷偷用当前用户补跑。
import { EXE } from '../lib-exe.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-20 修：本文件在 src/autonomous/ 子目录，ROOT 必须上跳两级到仓库根；
// 原先单跳一级落到 src/，helperScript 拼成不存在的 src/scripts/a2-run-as.ps1。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const A2_ISO_DEFAULTS = Object.freeze({
  helperScript: path.join(ROOT, 'scripts', 'a2-run-as.ps1'),
  credentialFile: path.join(os.homedir(), '.qq-bridge-secrets', 'a2-credential.json'),
  timeoutMs: 30000
});

export function resolveA2IsolationConfig(cfg = {}) {
  const s = cfg?.autonomous?.sandbox ?? {};
  return {
    enabled: s.osIsolation === true,
    account: String(s.account ?? 'DSH-Away'),
    credentialFile: typeof s.credentialFile === 'string' && s.credentialFile.trim()
      ? s.credentialFile
      : A2_ISO_DEFAULTS.credentialFile,
    helperScript: A2_ISO_DEFAULTS.helperScript,
    timeoutMs: A2_ISO_DEFAULTS.timeoutMs
  };
}

function lastJsonLine(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith('{')) {
      try { return JSON.parse(lines[i]); } catch { /* continue */ }
    }
  }
  return null;
}

/**
 * 以 A2 账户执行一个动作。
 * @returns {object} 子进程返回的 JSON（含 ok/target/bytes/bodyB64/windows 等）
 * @throws 隔离不可用、账户/凭据错误、动作失败
 */
export function runIsolatedAction({
  action, target = '', content = '', contentBuffer = null, app = '', playground = '',
  account = 'DSH-Away', credentialFile = A2_ISO_DEFAULTS.credentialFile,
  helperScript = A2_ISO_DEFAULTS.helperScript, timeoutMs = A2_ISO_DEFAULTS.timeoutMs,
  dryRun = false
} = {}) {
  const allowed = new Set(['write_playground', 'read_file', 'list_windows', 'screenshot', 'open_app', 'ping']);
  if (!allowed.has(action)) throw new Error(`隔离执行不支持的动作（fail-closed）：${action}`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-iso-'));
  const specPath = path.join(dir, 'spec.json');
  const outPath = path.join(dir, 'out.json');
  const spec = {
    action,
    target: String(target),
    // 2026-12-14：创作产物（图片/音频）是二进制，必须按字节原样过 base64；
    // 走 utf8 会把 0x89 0x50 这类字节改写成多字节序列，落盘成坏图。
    contentB64: contentBuffer
      ? Buffer.from(contentBuffer).toString('base64')
      : Buffer.from(String(content), 'utf8').toString('base64'),
    appB64: Buffer.from(String(app), 'utf8').toString('base64'),
    account,
    credentialFile,
    workdir: playground || ''
  };
  fs.writeFileSync(specPath, JSON.stringify(spec), 'utf8');
  try {
    if (dryRun) return { ok: true, dryRun: true, spec };
    execFileSync(EXE('powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', helperScript,
      '-SpecPath', specPath,
      '-OutPath', outPath,
      '-CredentialPath', credentialFile
    ], {
      timeout: timeoutMs,
      windowsHide: true,
      encoding: 'utf8',
      // 2026-12-14：从 PowerShell 7 会话里起 helper 时，PSModulePath 会带进 7 的模块目录，
      // Windows PowerShell 5.1 加载后直接崩在 “TypeData 成员 AuditToString 已存在”，
      // 落盘静默失败。固定成 5.1 自己的模块目录，任何父进程环境都能跑。
      env: {
        ...process.env,
        PSModulePath: path.join(process.env.SystemRoot || 'C:\\Windows', 'system32', 'WindowsPowerShell', 'v1.0', 'Modules')
      }
    });
    const raw = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
    const outer = lastJsonLine(raw) ?? { ok: false, error: '隔离执行没有产出结果' };
    if (!outer.ok) throw new Error(outer.error || outer.stderr || '隔离执行失败');
    const inner = lastJsonLine(outer.stdout);
    if (!inner || inner.ok !== true) {
      throw new Error(inner?.error || outer.stderr || '隔离动作未返回 ok');
    }
    return { ...inner, account: outer.account };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结果 */ }
  }
}
