#!/usr/bin/env node
// apply-affinity-recompute.mjs — 等空闲 → 停桥接 → 写新账本 → 起桥接（2026-11-26）
//
// 为什么要有这个编排：账本 state/affinity.json 是桥接**内存里缓存**的，
// 桥接一有机会就整份覆写回去（settle/display/record 都会 save）。
// 所以「先写盘再重启」有竞态——很可能写完立刻被旧内存覆盖。
// 唯一稳的顺序是：停 → 写 → 起。
//
// 为什么要等空闲：停桥接会断掉正在进行的对话（ops 的在途闸会拒绝，exit 6）。
// 这里循环等待，直到拿到空闲窗口为止；中途任何失败都要把桥接拉回来（finally）。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REASON = '按新规则重算历史账 + 控制台具现化判定维度';
const MAX_WAIT_MIN = 30;
const DEADLINE = Date.now() + MAX_WAIT_MIN * 60_000;

function run(cmd, args) {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

let stopped = false;
try {
  for (;;) {
    if (Date.now() > DEADLINE) {
      console.log('[应用] 等待空闲超时，未动账本（桥接保持运行）');
      process.exit(6);
    }
    const stop = run('node', [path.join(ROOT, 'scripts', 'ops.mjs'), 'stop', '--reason=' + REASON]);
    console.log('[应用] ops stop →', stop.code);
    console.log(stop.out.trim().split('\n').slice(-6).join('\n'));
    if (stop.code === 0) { stopped = true; break; }
    if (stop.code !== 6) {
      console.log('[应用] stop 失败（非在途原因），放弃写盘');
      process.exit(stop.code || 1);
    }
    console.log('[应用] 还在途，等 30s 再试');
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { stdio: 'ignore' });
  }

  // 停稳后写盘（脚本内部会先备份 affinity.json 与 affinity-history.jsonl）
  const w = run('node', [path.join(ROOT, 'scripts', 'recompute-affinity-history.mjs'), '--write']);
  console.log('[应用] recompute --write →', w.code);
  console.log(w.out.trim().split('\n').slice(-30).join('\n'));
  if (w.code !== 0) {
    console.log('[应用] 写盘失败，保持账本原样');
    process.exit(w.code || 1);
  }
} finally {
  if (stopped) {
    const s = run('node', [path.join(ROOT, 'scripts', 'ops.mjs'), 'start', '--agent=minimax', '--reason=' + REASON]);
    console.log('[应用] ops start →', s.code);
    console.log(s.out.trim().split('\n').slice(-8).join('\n'));
  }
}
console.log('[应用] 完成');
