// DSH 掉线时清一次 credentials 锁（2026-12-16）。
//
// 为什么在「掉线那一刻」清：`.credentials.yaml.lock` 是 dsh-atomic-write 的写锁，
// 只等 2 秒。上一次启动留下的残锁会让下一次启动的 `connection`（required）插件
// 等锁超时 → `startup failed: 1 required plugin did not activate` → 黑窗口。
// 那一刻正是「进程已死、下次启动还没发生」的唯一窗口，判定交给
// scripts/heal-credentials-lock.mjs（与 dsh-atomic-write 的 reclaimVerdict 同语义）。
//
// 与 ledger 锁自愈同一套节流：5 秒一轮的探测可能连续失败，30 秒内只跑一次。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function makeCredentialsLockHealer({ root, nodePath = process.execPath, log = () => {} }) {
  const script = path.join(root, 'scripts', 'heal-credentials-lock.mjs');
  let running = false;
  let lastAt = 0;

  return function healCredentialsLock(reason = '') {
    const now = Date.now();
    if (running || now - lastAt < 30_000) return;
    running = true;
    lastAt = now;
    if (!fs.existsSync(script)) { log('[自愈] 跳过：根目录下没有 scripts/heal-credentials-lock.mjs'); return; }
    try {
      const child = spawn(nodePath, [script, '--apply'], {
        cwd: root,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let out = '';
      child.stdout?.on('data', (buf) => {
        out += buf;
        if (out.length > 4000) out = out.slice(-4000);
      });
      child.on('close', (code) => {
        running = false;
        const line = out.trim().split('\n').filter(Boolean).pop() || '';
        log(`[credentials-lock-heal] ${reason} exit=${code} ${line}`.trim());
      });
      child.on('error', (error) => {
        running = false;
        log('[credentials-lock-heal] 启动失败:', error?.message ?? error);
      });
      child.unref();
    } catch (error) {
      running = false;
      log('[credentials-lock-heal] 异常:', error?.message ?? error);
    }
  };
}

// 2026-12-20 修：本文件在 src/dsh/ 子目录，defaultRoot 须上跳两级到仓库根（原先单跳落到 src/，脚本拼成 src/scripts 不存在）。
const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const healCredentialsLock = makeCredentialsLockHealer({
  root: defaultRoot,
  log: (...args) => console.log(...args),
});
