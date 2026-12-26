// cron-usage-backfill.mjs —— 原豆包定时任务「记忆线用量补账（M1 记忆架构）」的本地替代（2026-12-22）
//
// 为什么搬走：这个任务每 4 小时跑一次（每天 6 次），每跑一次就在客户端会话里留一条汇报，
// 是「几十条未读」里贡献最大的一条（用户 2026-12-22 反馈）。它本质是跑一条幂等脚本 + 报四个数字，
// 数字已经写在 state/experience/usage.jsonl 与脚本输出里，不需要模型判断即时转述，
// 所以改由 Windows 计划任务 + scripts/hidden-run.vbs 跑，结果只写 logs/usage-backfill.log。
//
// 计划任务名：QQBridge-UsageBackfill（00:55 / 04:55 / 08:55 / 12:55 / 16:55 / 20:55，与原 55 */4 * * * 对齐）
// 手工验：node /srv/qq-bridge\scripts\cron-usage-backfill.mjs
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const ROOT = 'D:/qq-bridge';
const LOG = `${ROOT}/logs/usage-backfill.log`;
const FAIL = `${ROOT}/logs/cron-failures.log`;
mkdirSync(dirname(LOG), { recursive: true });

const args = ['scripts/usage-backfill.mjs', '--days=2', '--apply'];
const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
const stamp = new Date().toISOString();
appendFileSync(LOG, `[${stamp}] exit=${r.status}\n${r.stdout || ''}${r.stderr || ''}\n`, 'utf8');
// 退出码 2 = embed 不可用（原任务口径：只报一行，不重试、不改判据），这里照样只记一行。
if (r.status !== 0) {
  const why = String(r.stderr || r.error?.message || '').trim().slice(0, 300).replace(/\s+/g, ' ');
  appendFileSync(FAIL, `[${stamp}] usage-backfill exit=${r.status} ${why}\n`, 'utf8');
}
process.exit(r.status ?? 1);
