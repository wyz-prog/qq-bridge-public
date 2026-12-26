// 管家触发点的唯一实现（事件驱动，绝不建定时任务 / 不常驻）。
//
// 2026-11-11：原先「桥启动跑一次 --auto」的 spawn 代码直接写在 bridge.js 里。
// 现在新增了「DSH 端口对齐成功后也触发一次」，若两处各写一份 execFile 就会变成
// 「同一个东西两份」（本项目踩过的老坑），所以统一收口到本模块：
//   - 桥启动           → spawnButlerAuto({ reason: '启动巡检', trigger: 'startup' })
//   - DSH 端口对齐成功  → spawnButlerAuto({ reason: 'DSH 端口对齐', trigger: 'portalign' })
// 两者共享同一个 60s 节流：DSH 频繁换端口时不会连着 spawn 一串管家进程。
//
// trigger 透传给 butler.mjs：端口对齐这条没法现场测，靠计数才能发现它其实一次都没生效
// （见 scripts/test-butler-trigger.mjs 与案例 20261111-butler-misc-autopilot 的「建议落地」段）。
//
// 本模块**不依赖 bridge.js 的任何内部状态**，可以独立单测（见 scripts/test-butler-trigger.mjs）。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const BUTLER_THROTTLE_MS = 60_000;

let lastKickAt = 0;
let lastReason = '';

/**
 * 异步拉起一次 `butler.mjs --auto`（轻量巡检，跳过主回归与桥自身探活）。
 * 不阻塞调用方；失败只留一行日志。返回对象里带 child 便于单测等待完成。
 *
 * @returns {{spawned:boolean, reason:string, nextAllowedInMs?:number, child?:import('node:child_process').ChildProcess, lastReason?:string}}
 */
export function spawnButlerAuto({
  root,
  reason = '未标注触发点',
  trigger = 'startup',
  throttleMs = BUTLER_THROTTLE_MS,
  force = false,
  log = () => {},
  onDone = () => {},
  enabled = true,
}) {
  const script = path.join(root, 'scripts', 'butler.mjs');
  if (!enabled) return { spawned: false, reason: 'disabled' };
  if (!fs.existsSync(script)) return { spawned: false, reason: 'script-missing' };

  const now = Date.now();
  if (!force && now - lastKickAt < throttleMs) {
    return {
      spawned: false,
      reason: 'throttled',
      nextAllowedInMs: throttleMs - (now - lastKickAt),
      lastReason,
    };
  }
  lastKickAt = now;
  lastReason = reason;

  // trigger 透传给 butler.mjs，只作为「计数标签」用途；非法值由 butler 端回落到 manual。
  const child = execFile(process.execPath, [script, '--auto', '--trigger', trigger],
    { timeout: 90_000, windowsHide: true, cwd: root, maxBuffer: 4 * 1024 * 1024 },
    (err, stdout) => {
      const line = String(stdout || '').trim().split(/\r?\n/)[0]
        || (err ? `管家巡检失败：${String(err?.message ?? err).slice(0, 120)}` : '无输出');
      try { log(`[butler] ${reason} → ${line}`); } catch {}
      // 巡检可能刚写出 P0 待发标记；桥完全在线后由调用方补发，避免消息发丢。
      try { onDone(); } catch {}
    });
  return { spawned: true, reason, trigger, child };
}

/** 仅供单测：查看当前节流状态，不产生副作用。 */
export function butlerTriggerState() {
  return { lastKickAt, lastReason, throttleMs: BUTLER_THROTTLE_MS };
}
