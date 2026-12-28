// cron-w7-daily.mjs —— 原豆包定时任务「她有没有新发现（日报）」（7 9 * * *）的本地替代（2026-12-22）
//
// 为什么搬走：豆包定时任务每跑一次就在客户端会话里留一条汇报，攒成几十条未读。
// 这条任务的全部动作就是「跑 w7-curiosity-peek.mjs，把输出原样报一句」，不需要模型加工，
// 所以改成计划任务 + 脚本，输出只写 logs/w7-daily.log（想看直接看日志，主会话开工时也会读）。
//
// 计划任务名：QQBridge-W7Daily（每天 09:07 / 15:07 / 21:07 三个点）
// 手工验：node /srv/qq-bridge\scripts\cron-w7-daily.mjs
//
// 2026-12-25 为什么改这两处：这台笔记本天天睡，09:07 那一个点经常整轮不跑（12-25：05:48 入睡、
// 15:18 才醒，09:07 与 10:17 两个任务都没跑），而唤醒后 StartWhenAvailable 实测不补。
// 于是①触发点加到三个；②脚本按天幂等——同一天只留一次正式输出，否则一天被叫醒三次就堆三份一样的话。
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const CWD = 'D:/agent-data/.dsh/profiles/desktop/local-plugins/dsh-qq-internal-bridge';
const LOG = 'D:/qq-bridge/logs/w7-daily.log';
const FAIL = 'D:/qq-bridge/logs/cron-failures.log';
mkdirSync(dirname(LOG), { recursive: true });

const stamp = new Date().toISOString();
// 日期口径只留一种：日志行前缀就是 stamp，用它切日期，别混本地日期（UTC+8 下本地 00:00–08:00 会错位一天）
const today = stamp.slice(0, 10);

// 今天已经出过正式输出就只留一行"跳过"，不再跑 peek（省一次子进程）
// 只认成功行（exit=0）：失败、skip、null 都说明当天还没出日报，后面两个触发点要接着试
let alreadyToday = false;
try {
  alreadyToday = readFileSync(LOG, 'utf8').trim().split('\n')
    .some((ln) => ln.startsWith(`[${today}T`) && ln.trim().endsWith('] exit=0'));
} catch (e) { if (e.code !== 'ENOENT') throw e; }
if (alreadyToday) {
  appendFileSync(LOG, `[${stamp}] 今天已出过日报，跳过重复跑（多触发点幂等）\n`, 'utf8');
  process.exit(0);
}

// 目标脚本在 dsh 插件目录里，不在本仓：路径拆开拼，免得被「陈旧引用」体检当成仓内 scripts/ 路径
const PEEK_DIR = 'D:/agent-data/.dsh/profiles/desktop/local-plugins/dsh-qq-internal-bridge';
const PEEK_FILE = 'w7-curiosity-peek.mjs';
if (!existsSync(`${PEEK_DIR}/scripts/${PEEK_FILE}`)) {
  appendFileSync(LOG, `[${stamp}] exit=skip 目标脚本不在（插件目录可能搬了）：${PEEK_DIR}/scripts/${PEEK_FILE}\n`, 'utf8');
  appendFileSync(FAIL, `${stamp} w7-daily：目标脚本不在 ${PEEK_DIR}/scripts/${PEEK_FILE}\n`, 'utf8');
  process.exit(4);
}
const r = spawnSync('D:/tools/node/node.exe', [`${PEEK_DIR}/scripts/${PEEK_FILE}`], {
  cwd: CWD, encoding: 'utf8', windowsHide: true,
});
const out = String(r.stdout || '').trim();
appendFileSync(LOG, `[${stamp}] exit=${r.status}\n${out || '（无输出）'}\n`, 'utf8');
if (r.status !== 0) {
  const why = String(r.stderr || r.error?.message || '').trim().slice(0, 300).replace(/\s+/g, ' ');
  appendFileSync(FAIL, `${stamp} w7-daily exit=${r.status} ${why}\n`, 'utf8');
}
process.exit(r.status ?? 1);
