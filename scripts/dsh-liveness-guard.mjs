#!/usr/bin/env node
/**
 * dsh-liveness-guard.mjs —— DSH 桌面版「死了拉起来」看门狗（2026-12-27）
 *
 * 为什么要有它：2026-12-27 21:53:46 DSH 无痕退出（WER 无报告、事件日志无 1000），
 * 之后没人把它拉回来——启动文件夹里没有 DSH，计划任务里的 DSH 系列全是采集类
 * （dsh-guard-deadman 只看采集与家指针，不看进程）。小吉要 24 小时常驻，就必须有人盯进程。
 *
 * 只做一件事：发现 `DeepSeek Harness.exe` 一个都没有，就把它拉起来。
 * 不做的事：不判断「进程在但假死」——那需要先确定端口来源，等真出现假死再说，别提前造抽象。
 *
 * 用法：
 *   node scripts/dsh-liveness-guard.mjs            # 人读
 *   node scripts/dsh-liveness-guard.mjs --quiet    # 计划任务用，只在动手时输出
 *   node scripts/dsh-liveness-guard.mjs --dry-run  # 只判断不启动
 *   node scripts/dsh-liveness-guard.mjs --status   # 只打印当前状态
 * 退出码：0 = 在跑（或 dry-run 判定在跑）/ 1 = 已拉起（或 dry-run 判定需要拉）/ 2 = 拉不起来
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE_PATH = process.env.DSH_EXE || '/srv/\DSH-Desktop\\DeepSeek Harness.exe';
const LOG_DIR = path.join(ROOT, 'logs');
const LOG = path.join(LOG_DIR, 'dsh-liveness-guard.log');
const STATE = path.join(ROOT, 'state', 'dsh-liveness-guard.json');

const QUIET = process.argv.includes('--quiet');
const DRY = process.argv.includes('--dry-run');
const STATUS_ONLY = process.argv.includes('--status');

const now = () => new Date().toISOString();
const say = (s) => { if (!QUIET) console.log(s); };
const log = (s) => {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG, `${now()} ${s}\n`, 'utf8');
  } catch { /* 写日志失败不影响判断 */ }
};

// 2026-12-28：不写裸 `tasklist`。走 PATH 在换台机器/换 PATH（服务账户、计划任务的精简环境）时会 ENOENT，
// 于是「进程明明活着」被数成 0 又去拉一份，或者反过来判死。路径解析对齐 src/dsh/dsh-endpoint.js 的写法。
const TASKLIST = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe');

/** 用 tasklist 数进程，避开 PowerShell 子进程开销（5 分钟一跑，越轻越好） */
function countProcesses() {
  try {
    const out = execFileSync(TASKLIST, ['/FI', 'IMAGENAME eq DeepSeek Harness.exe', '/NH', '/FO', 'CSV'], {
      encoding: 'utf8', windowsHide: true, timeout: 15000,
    });
    // 精确比对 CSV 第一列（映像名称）：整段 match 会把提示行/异常行里出现的同名字串也算进去，
    // 那样可能「以为还活着，其实早死了」，漏拉。
    let n = 0;
    for (const line of out.split(/\r?\n/)) {
      const cols = line.match(/"([^"]*)"/g);
      if (!cols || cols.length < 2) continue;
      const image = cols[0].replace(/"/g, '').trim();
      if (image.toLowerCase() === 'deepseek harness.exe') n++;
    }
    return n;
  } catch {
    return -1; // 查不到就当作未知，不误拉
  }
}

/** 进程内同步睡眠：不用起 node 子进程来等，5 分钟一跑时更轻 */
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const before = countProcesses();
say(`DSH 进程数：${before < 0 ? '查询失败' : before}`);

if (STATUS_ONLY) {
  log(`status procs=${before}`);
  process.exit(before > 0 ? 0 : 1);
}

if (before < 0) {
  log('tasklist 查询失败，本轮不动手');
  say('tasklist 查询失败，本轮不动手');
  process.exit(2);
}

if (before > 0) {
  // 只在状态变化时写一行，避免 5 分钟一条把日志涨成流水账
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { /* 首次 */ }
  if (!prev || prev.alive !== true) {
    log(`ok procs=${before}（此前记录为 not-alive 或无记录）`);
    try { fs.writeFileSync(STATE, JSON.stringify({ at: now(), alive: true, procs: before }, null, 2), 'utf8'); } catch { /* ignore */ }
  }
  process.exit(0);
}

// 一个都没有 → 该拉了
if (DRY) {
  log(`dry-run 判定需要拉起（procs=0）`);
  say('dry-run：DSH 没在跑，本应拉起（未动手）');
  process.exit(1);
}

if (!fs.existsSync(EXE_PATH)) {
  log(`拉起失败：找不到 ${EXE_PATH}`);
  say(`拉起失败：找不到 ${EXE_PATH}`);
  process.exit(2);
}

try {
  const p = spawn(EXE_PATH, [], { detached: true, stdio: 'ignore', windowsHide: false });
  p.unref();
} catch (e) {
  log(`拉起抛错：${e?.message || e}`);
  say(`拉起抛错：${e?.message || e}`);
  process.exit(2);
}

// 等 25 秒复核：起不来就是真出事了，别只记「已发起」
const t0 = Date.now();
let after = 0;
while (Date.now() - t0 < 25000) {
  sleepSync(1500);
  after = countProcesses();
  if (after > 0) break;
}

const ok = after > 0;
log(`${ok ? 'respawn-ok' : 'respawn-failed'} after=${after} exe=${EXE_PATH}`);
say(ok ? `已拉起 DSH（进程数 ${after}）` : '发起了启动，但 25 秒内没看到进程，需人工看一眼');
try {
  fs.writeFileSync(STATE, JSON.stringify({ at: now(), alive: ok, procs: after, respawned: true }, null, 2), 'utf8');
} catch { /* ignore */ }
process.exit(ok ? 1 : 2);
