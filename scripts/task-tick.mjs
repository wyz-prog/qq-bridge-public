// 定时任务 tick CLI：node scripts/task-tick.mjs [--allow-run]
//
// 做什么：读台账 → 按策略判谁到点了 → 记进 .task-state/runs.jsonl（执行记录）。
// 不做什么：不执行 AI 任务。"跑"的是 agent 回合，必须由会花 token 的一方显式接管。
//
// 为什么先只排队：没有白名单和上限的自动执行，会在一夜之间花掉几份完整复盘。
//   --allow-run  才真把 state 标成 run（仍需台账里 trigger.auto_run=true + 当日 ≤3 次）
//
// 2026-12-14 起：逻辑搬进 src/task-tick-core.mjs，由常驻的 unified-watchdog-supervisor
//   直接 import 调用（不再每 5 分钟被 Task Scheduler 拉起，屏幕不再闪黑窗）。
//   本文件只保留 CLI 入口，手工跑/排查依然可用。
import { runTick } from '../src/task/task-tick-core.mjs';

const allowRun = process.argv.includes('--allow-run');
await runTick({ allowRun, log: (m) => console.log(m) });
