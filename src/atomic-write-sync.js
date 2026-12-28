// 同步原子写共享服务（从 bridge.js 抽出的成熟实现，2026-12-10）
// 用途：同步落盘点（尤其 SIGTERM 退出收尾、写完立刻读回的状态文件）。
// 为什么不用 src/atomic-write.js：那份是 async（dsh-world 血统），退出前 fire-and-forget
// 会丢数据；同步路径必须用这里的 fs.writeFileSync + renameWithRetry。
// 三个防坑点（bridge.js:730-768 原注释）：
//   ① 随机 tmp 名——固定 `.tmp` 名在杀软/备份进程占用时抛 EPERM；
//   ② mode 0o600——与其它 state 文件权限一致，避免权限漂移；
//   ③ renameWithRetry——Windows 上 EPERM/EBUSY/EACCES 是瞬时的，指数退避重试 10 次。
// 2026-12-10 升级：照 dsh-world lib/life/lifeStore.js:15 durableWrite 补三件硬机制——
//   fsyncSync（落盘刷盘，不只是写进页缓存）、randomUUID 临时名、10 次指数退避 + Windows ACL。

import { EXE } from './lib-exe.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {}
}

/**
 * Windows ACL：新文件还是空的时候把权限收成「仅当前用户 FullControl」。
 * 与 dsh-world applyAcl 同构——用环境变量传目标路径，避免命令注入。
 * 只在 writePrivateFileSync 显式启用；默认写入不 spawn powershell（每次约百毫秒）。
 */
function applyAclSync(temporary) {
  if (process.platform !== 'win32') return;
  execFileSync(EXE('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    '$target = $env:QQBRIDGE_ACL_TARGET',
    '$acl = [Security.AccessControl.FileSecurity]::new()',
    '$acl.SetAccessRuleProtection($true, $false)',
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User',
    "$rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow')",
    '$acl.AddAccessRule($rule)',
    '[IO.File]::SetAccessControl($target, $acl)',
  ].join('\n')], {
    env: { ...process.env, QQBRIDGE_ACL_TARGET: temporary },
    windowsHide: true,
  });
}

/**
 * rename 的 Windows 瞬时错误退避重试。
 * 同步忙等：调用点大多在启动/收尾路径，不值得为它改成异步。
 */
export function renameWithRetry(from, to, attempts = 10) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (error?.code !== 'EPERM' && error?.code !== 'EBUSY' && error?.code !== 'EACCES') throw error;
      // 10,20,40,80,100,100…ms：比原来的线性 40*(i+1) 更贴合「瞬时占用」的分布。
      sleepSync(Math.min(100, 10 * 2 ** i));
    }
  }
  throw lastError;
}

/**
 * 内部：接受注入 fs 的原子写（供 autonomous 这类 fsImpl 注入场景使用）。
 * fsImpl 必须实现 mkdirSync/writeFileSync/renameSync/unlinkSync；
 * 若注入的是简化假 fs（缺 renameSync），调用方需自行降级——见 writeBody。
 */
function atomicWriteTextSyncImpl(file, text, impl, privateFile = false) {
  impl.mkdirSync(path.dirname(file), { recursive: true });
  // randomUUID 比随机 6 字节更不容易与杀软/备份的临时名撞车。
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    if (impl === fs) {
      // 真实 fs：open 'wx' + fsync + close，再 rename——durableWrite 同款语义，
      // 保证断电时不是「写进页缓存但没落盘」。
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try {
        if (privateFile) applyAclSync(tmp);
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      renameWithRetry(tmp, file);
    } else {
      // 注入的简化 fs：保留 mode 0o600 参数并降级直写（autonomous fsImpl 兼容）。
      impl.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
      impl.renameSync(tmp, file);
    }
  } catch (error) {
    try { impl.unlinkSync(tmp); } catch {}
    throw error;
  }
}

/** 原子写 JSON：唯一临时文件 + mode 0o600 + rename 重试，失败清临时文件。 */
export function atomicWriteJsonSync(file, obj) {
  atomicWriteTextSyncImpl(file, JSON.stringify(obj, null, 2) + '\n', fs);
}

/**
 * 原子写文本：与 atomicWriteJsonSync 同构，内容不做 JSON 序列化。
 * @param {string} file 目标路径
 * @param {string} text 内容
 * @param {object} [impl=fs] 可选 fs 实现（autonomous 的 fsImpl 注入）。默认真实 fs，向后兼容。
 */
export function atomicWriteTextSync(file, text, impl = fs) {
  atomicWriteTextSyncImpl(file, text, impl);
}

/**
 * 私有文件原子写：在 fsync 前把 ACL 收成「仅当前用户 FullControl」。
 * 与 dsh-world writePrivateFile 同构；会额外 spawn 一次 powershell，只在确实需要时使用。
 */
export function writePrivateFileSync(file, text) {
  atomicWriteTextSyncImpl(file, text, fs, true);
}
