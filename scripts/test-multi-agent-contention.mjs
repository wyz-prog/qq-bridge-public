#!/usr/bin/env node
/**
 * test-multi-agent-contention.mjs — 两个会话同时抢同一个文件，必须只有一个拿到（2026-12-12，N2）
 *
 * 为什么需要它：
 *   现有 `test-task-lease.mjs` 是**串行**验证：A 先占，B 再占被拒。
 *   但真实踩踏是**同时**发生的（12-11 两个会话交替改 bridge.js、12-12 两个会话同时推镜像）。
 *   串行测过关，不代表并发时也守得住——`guard` 内部是 check → acquire 两步，
 *   如果这两步之间没有互斥，两个会话可以同时 check 通过、再同时 acquire，双双"占成功"。
 *   这是分布式锁最经典的 TOCTOU 竞态，必须真并发才能测出来。
 *
 * 判据：每轮同时起两个 guard，**成功必须恰好 1 个**（退出 0），另一个退出 2。
 *   若出现 2 个成功 → 锁在并发下失效，本脚本红。
 *
 * 安全边界：只抢一个临时探针文件（`state/__contention_probe__`），跑完全部释放；
 *   绝不碰真实业务文件；每个会话用独立 COORD_WS，避免互相覆盖心跳文件。
 * 用法：node scripts/test-multi-agent-contention.mjs [轮数=3]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 测试隔离（2026-12-21）：台账指到 tmpdir，绝不碰真台账。
// 不隔离时每轮会往真台账写 contention-a-1/2/3 三个假会话，还会覆盖 doubao 的 task/pid。
process.env.COORD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-contention-'));

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEASE = path.join(ROOT, 'scripts', 'task-lease.mjs');
const PROBE = path.join(ROOT, 'state', '__contention_probe__');
const ROUNDS = Math.max(1, Number(process.argv[2]) || 3);

function runGuard(ws) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [LEASE, 'guard', PROBE, '-d', `contention:${ws}`, '--ttl', '2'], {
      cwd: ROOT, windowsHide: true,
      env: { ...process.env, COORD_WS: ws, COORD_EVENTS: path.join(ROOT, 'state', '__contention_events.log') },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { out += String(d); });
    child.on('close', (code) => resolve({ ws, code, out }));
  });
}

function release(ws) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [LEASE, 'release', PROBE], {
      cwd: ROOT, windowsHide: true,
      env: { ...process.env, COORD_WS: ws, COORD_EVENTS: path.join(ROOT, 'state', '__contention_events.log') },
    });
    child.on('close', () => resolve());
  });
}

const results = [];
let pass = 0, fail = 0;
function t(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? ' → ' + detail : ''}`); }
}

console.log('多 agent 并发争抢判据');
console.log('='.repeat(64));

for (let r = 1; r <= ROUNDS; r++) {
  const wsA = `contention-a-${r}`;
  const wsB = `contention-b-${r}`;
  // 同一 tick 起两个进程，尽量让它们的 check 撞在一起
  const [a, b] = await Promise.all([runGuard(wsA), runGuard(wsB)]);
  const winners = [a, b].filter((x) => x.code === 0);
  const losers = [a, b].filter((x) => x.code === 2);
  t(`第 ${r} 轮：恰好一个占到（成功 ${winners.length} / 冲突 ${losers.length}）`,
    winners.length === 1 && losers.length === 1,
    `A=${a.code} B=${b.code}`);
  results.push({ round: r, a: a.code, b: b.code });
  await release(wsA);
  await release(wsB);
}

t('心跳文件不残留', !fs.readdirSync(path.join(ROOT, 'state')).some((f) => /^task-lease-hb-contention-/.test(f)));

// 清理探针与临时事件流（只删自己造的两样）
try { fs.unlinkSync(PROBE); } catch { /* 探针可能本就不存在 */ }
try { fs.unlinkSync(path.join(ROOT, 'state', '__contention_events.log')); } catch { /* 可选 */ }

console.log('='.repeat(64));
console.log(`结果：${pass} PASS / ${fail} FAIL　（${ROUNDS} 轮并发）`);
process.exit(fail ? 1 : 0);
