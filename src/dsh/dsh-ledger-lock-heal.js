// DSH 掉线时顺手清一次账本锁（2026-12-13）。
//
// 为什么必须在「掉线那一刻」清：dsh-cost-meter 的 ledger.json.lock 在宿主被强杀后
// 会留下 owner 文件；下一次启动时插件拿不到锁 → rmdir 抛 ENOTEMPTY →
// 整个 cost-meter 条目挂载失败（boot 日志 `2 entries did not activate`），
// 侧栏费用卡片消失，且失败条目不会因配置变化重试（官方 issue #237 / PR #238）。
//
// 启动前清是唯一根治点，但 DSH 由桌面快捷方式拉起，挂不上钩子；桥接每 5 秒探一次
// DSH，掉线这一刻正好是「进程已不在、下次启动还没发生」的窗口。
//
// 判定规则不在这里重复实现：直接调 scripts/heal-ledger-lock.mjs，它 import 插件自己的
// lib/ledger-lock-owner.js 的 staleLedgerLockOwner，与 dsh-cost-meter 判断完全一致
// （只清死 PID / PID 复用 / 旧版空 owner；活锁、跨主机、身份不明一律保留）。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function makeLedgerLockHealer({ root, nodePath = process.execPath, log = () => {} }) {
  const script = path.join(root, 'scripts', 'heal-ledger-lock.mjs');
  let running = false;
  let lastAt = 0;

  return function healLedgerLock(reason = '') {
    const now = Date.now();
    // 掉线抖动（5s 一轮，可能连续几轮失败）时只跑一次；30s 内不重复。
    if (running || now - lastAt < 30_000) return;
    running = true;
    lastAt = now;
    if (!fs.existsSync(script)) { log('[自愈] 跳过：根目录下没有 scripts/heal-ledger-lock.mjs'); return; }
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
        log(`[ledger-lock-heal] ${reason} exit=${code} ${line}`.trim());
      });
      child.on('error', (error) => {
        running = false;
        log('[ledger-lock-heal] 启动失败:', error?.message ?? error);
      });
      child.unref();
    } catch (error) {
      running = false;
      log('[ledger-lock-heal] 异常:', error?.message ?? error);
    }
  };
}

// 默认单例：调用方（src/dsh-snapshot.js，DSH 掉线那一刻）不需要知道路径与日志实现。
// 2026-12-20 修：本文件在 src/dsh/ 子目录，defaultRoot 须上跳两级到仓库根（原先单跳落到 src/，脚本拼成 src/scripts 不存在）。
const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const healLedgerLock = makeLedgerLockHealer({
  root: defaultRoot,
  log: (...args) => console.log(...args),
});