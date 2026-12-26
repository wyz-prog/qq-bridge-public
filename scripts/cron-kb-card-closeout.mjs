// cron-kb-card-closeout.mjs —— 原豆包定时任务「项目卡兜底（QQ微信桥接）」的本地替代（2026-12-22）
//
// 为什么搬走：豆包定时任务每跑一次，就在客户端会话里留一条汇报，20 多个会话长期堆成几十条未读
// （用户 2026-12-22 反馈「显示我有 40 条未读」）。这条任务本来就是「跑一条脚本、看输出」的纯脚本活，
// 不需要模型判断，所以改由 Windows 计划任务 + scripts/hidden-run.vbs 跑：结果只写日志，
// 失败才在 logs/cron-failures.log 留一行标记，客户端不再为此新开会话。
//
// 计划任务名：QQBridge-KbCardCloseout（每天 23:40，与原 cron 40 23 * * * 对齐）
// 手工验：node /srv/qq-bridge\scripts\cron-kb-card-closeout.mjs
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const ROOT = 'D:/qq-bridge';
const LOG = `${ROOT}/logs/kb-card-closeout.log`;
const FAIL = `${ROOT}/logs/cron-failures.log`;
mkdirSync(dirname(LOG), { recursive: true });

const args = [
  '/home/user/.workbuddy/kb/kb-closeout.mjs',
  '--only=card',
  '--card=QQ微信桥接',
  '--repo=D:/qq-bridge',
  '--auto-all',
];
const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
const stamp = new Date().toISOString();
appendFileSync(LOG, `[${stamp}] exit=${r.status}\n${r.stdout || ''}${r.stderr || ''}\n`, 'utf8');
if (r.status !== 0) {
  const why = String(r.stderr || r.error?.message || '').trim().slice(0, 300).replace(/\s+/g, ' ');
  appendFileSync(FAIL, `[${stamp}] kb-card-closeout exit=${r.status} ${why}\n`, 'utf8');
}
process.exit(r.status ?? 1);
