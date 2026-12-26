// 小吉的日常杂活（2026-12-14）：一个常驻进程，替她攒"这台电脑的作息"和"她攒着要提的小毛病"。
//
// 为什么不用 Windows 计划任务：实测这台机器上 schtasks / Register-ScheduledTask 建出来的任务
// 一律卡在 LastTaskResult=267009（running），连 `node -e` 写个文件都跑不起来——
// 环境不允许任务计划程序拉进程。所以改成"一个常驻循环 + 开机自启"的老办法（仓库里
// autonomous-watchdog 也是这个路子），少一层依赖，出问题只看一个日志文件。
//
// 做的事（都是只读采集/只写 state/ 下自己的文件，不碰桥接、不发消息）：
//   每 5 分钟：node scripts/pc-usage-sample.mjs            → state/pc-usage.jsonl 多一行
//   每天 23:50：node scripts/pc-usage-sample.mjs --write-summary → state/pc-usage-summary.json
//   每天 20:30：node scripts/handy-scan.mjs --offer         → state/autonomous/handy-offer.json
//
// 用法：node scripts/xiaoji-upkeep.mjs [--interval=300] [--once]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STATE = path.join(ROOT, 'state');
const LOG = path.join(ROOT, 'logs', 'xiaoji-upkeep.log');
const MEM = path.join(STATE, 'xiaoji-upkeep.json');
const LOCK = path.join(STATE, 'xiaoji-upkeep.lock');
const STARTUP_VBS_DAY = 'startupVbsDay';
const STARTUP_VBS_KEY = 'startupVbsLast';

const argv = process.argv.slice(2);
const once = argv.includes('--once');
const intervalArg = (argv.find((a) => a.startsWith('--interval=')) || '').split('=')[1];
const intervalMs = Math.max(60_000, (Number(intervalArg) || 300) * 1000);

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, line, 'utf8');
  } catch { /* 日志写不出来也不能让循环死掉 */ }
}

function readMem() {
  try { return JSON.parse(fs.readFileSync(MEM, 'utf8')) || {}; } catch { return {}; }
}

function writeMem(mem) {
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(MEM, JSON.stringify(mem, null, 2), 'utf8');
  } catch { /* 记住做过什么只是省重复，失败不算致命 */ }
}

// 单实例：上一个进程没退干净时不许再起一个，否则两份采样互相踩。
function takeLock() {
  try {
    const pid = Number(fs.readFileSync(LOCK, 'utf8'));
    if (pid) {
      try { process.kill(pid, 0); log(`已有实例在跑（pid ${pid}），本进程退出`); return false; }
      catch { log(`发现陈旧锁（pid ${pid} 已不在），接管`); }
    }
  } catch { /* 没锁文件，正常首次启动 */ }
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(LOCK, String(process.pid), 'utf8');
    return true;
  } catch { return true; }
}

function releaseLock() {
  try {
    if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.unlinkSync(LOCK);
  } catch { /* 锁文件没了就算了 */ }
}

function run(script, args = [], timeout = 120_000) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    windowsHide: true
  });
  if (r.error) log(`${script} ${args.join(' ')} 失败：${String(r.error.message || r.error)}`);
  else if (r.status !== 0) log(`${script} ${args.join(' ')} 退出码 ${r.status}：${String(r.stderr || '').slice(0, 200)}`);
  return r;
}

function hhmm(d) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function tick() {
  const now = new Date();
  const mem = readMem();

  run('pc-usage-sample.mjs');

  // 摘要：过点就跑一次，一天只跑一次（重启也不重复刷）。
  if (hhmm(now) >= '23:50' && mem.summaryDay !== dayKey(now)) {
    const r = run('pc-usage-sample.mjs', ['--write-summary']);
    if (r.status === 0) { mem.summaryDay = dayKey(now); writeMem(mem); log('今日用量摘要已更新'); }
  }

  // 她攒着的那句话：到点放行一次，剩下的交给桥接决定什么时候提（提过就不再提）。
  if (hhmm(now) >= '20:30' && mem.handyDay !== dayKey(now)) {
    const r = run('handy-scan.mjs', ['--offer']);
    if (r.status === 0) { mem.handyDay = dayKey(now); writeMem(mem); log('小修小补扫描已跑（是否开口由节流决定）'); }
  }

  // 启动项 VBS 编码：每天一轮只读巡检；发现风险只记日志，不在后台静默 --fix 改启动项。
  if (mem[STARTUP_VBS_DAY] !== dayKey(now)) {
    const r = run('startup-vbs-encoding-check.mjs', [], 30_000);
    mem[STARTUP_VBS_DAY] = dayKey(now);
    mem[STARTUP_VBS_KEY] = { at: now.toISOString(), status: r.status ?? null, tail: String((r.stdout || r.stderr || '').trim().split(/\r?\n/).pop() || '').slice(0, 160) };
    writeMem(mem);
  }

  mem.lastTickAt = now.getTime();
  writeMem(mem);
}

if (!takeLock()) process.exit(0);

log(`upkeep 启动 pid=${process.pid} 间隔 ${Math.round(intervalMs / 1000)}s`);
tick();
if (once) { releaseLock(); log('--once 跑完退出'); process.exit(0); }

const timer = setInterval(() => {
  try { tick(); } catch (e) { log('tick 异常（下一轮继续）：' + String(e?.message || e)); }
}, intervalMs);

const stop = () => { clearInterval(timer); releaseLock(); log('upkeep 停止'); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);