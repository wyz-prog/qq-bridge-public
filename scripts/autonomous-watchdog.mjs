// 自主调度器守护（2026-12-07）：开机随系统起；scheduler 一退出就重拉。
// 为什么不用计划任务：要的是「进程死了立刻拉回」，不是按周期轮询。
// 自身单实例：撞锁退出码 9，外层 start-autonomous-watchdog.bat 见到 9 就一起退出
// （同 start-watchdog.bat 约定，避免 :loop 每 5 秒重拉一个 node、闪一个黑窗）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 2026-12-07：Qoder 双号设备指纹补丁的自动守护。
// DSH 升级会重写 node_modules 里的 host-heartbeat-*.js，冲掉手工 patch；
// 用户不会每次都记着手动跑 reapply。这里挂在已开机自启、30s 一轮的 watchdog 上：
// 每轮先查补丁标记，丢了就自动重放，再等空闲重启 DSH 让新代码生效。
// 不新建进程、不建定时任务——避免「电脑没开空过」的坑。
const QODER_LIB = '/home/user/.dsh/profiles/desktop/node_modules/@dmh2002/dsh-connect-qoder/lib';
const QODER_MARK = 'this.credentialSalt(credential)';
const QODER_REAPPLY = path.join(ROOT, 'scripts', 'reapply-qoder-salt-patch.mjs');
const QODER_RESTART = path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs');
const QODER_LOG = path.join(ROOT, 'logs', 'qoder-salt-autopatch.log');
const QODER_COOLDOWN_MS = 5 * 60 * 1000;
let qoderCooldownUntil = 0;

// 2026-12-11：小浣熊(raccoon) 200109 四类防风补丁的自动守护。
// 11-30 那次防风改在探针副本，实际运行插件四类防护全丢 → 12-11 又撞 200109。
// 这里挂在同一个开机自启、30s 一轮的 watchdog：每轮查补丁标记，丢了自动重放+空闲重启。
// reapply 脚本自身幂等、锚点大改会报错退出（配合冷却防爆试）。不新建进程、不建定时任务。
const _RACCOON_MARK = 'RACCOON_GUARD_V1'; // 保留给判据/日志；路径发现交给 reapply --check（不写死版本）
const RACCOON_REAPPLY = path.join(ROOT, 'scripts', 'reapply-raccoon-guard.mjs');
const RACCOON_RESTART = path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs');
const RACCOON_COOLDOWN_MS = 5 * 60 * 1000;
let raccoonCooldownUntil = 0;

const STATE = path.join(ROOT, 'state');
const LOCK = path.join(STATE, 'autonomous-watchdog.json');
const PID = path.join(STATE, 'scheduler-loop.pid');
const LOG = path.join(ROOT, 'logs', 'autonomous-watchdog.log');
// 2026-12-18：旧桥移植内部插件期间，bridge-parked.off 在位则退出，不拉自主调度链。
if (fs.existsSync(path.join(STATE, 'bridge-parked.off'))) { console.log('[autonomous-watchdog] bridge parked, exit'); process.exit(0); }
const CHECK_MS = 30_000;
const RESTART_DELAY_MS = 30_000;

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  try { fs.appendFileSync(LOG, line + '\n', 'utf8'); } catch { /* 日志失败不影响守护 */ }
  console.log(line);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function qlog(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  try { fs.appendFileSync(QODER_LOG, line + '\n', 'utf8'); } catch { /* 日志失败不影响守护 */ }
}

// 只读检测：扫插件 lib 目录里的 host-heartbeat-*.js，看补丁标记还在不在。
// 目录读不到（升级中途/未安装）时不误报，交给下一轮。
function qoderPatchMissing() {
  try {
    const host = fs.readdirSync(QODER_LIB).find((f) => /^host-heartbeat-.*\.js$/.test(f));
    if (!host) return false;
    return !fs.readFileSync(path.join(QODER_LIB, host), 'utf8').includes(QODER_MARK);
  } catch { return false }
}

// raccoon 防风补丁丢失检测：交给 reapply --check 动态发现版本（升级到 2.9.x 也不会写死路径失效）
function raccoonGuardMissing() {
  try {
    const r = spawnSync(process.execPath, [RACCOON_REAPPLY, '--check'], {
      cwd: ROOT, encoding: 'utf8', timeout: 10_000, windowsHide: true
    });
    const result = (r.stdout || '').trim();
    return result === 'MISSING'; // PRESENT / 读不到(插件没装) 都不触发重放
  } catch { return false }
}

// raccoon 防风补丁丢了就重放 + 空闲重启，逻辑与 qoder 同构。
async function ensureRaccoonGuardPatch() {
  if (!raccoonGuardMissing()) return;
  const now = Date.now();
  if (now < raccoonCooldownUntil) return;
  log('[raccoon] 检测到 200109 防风补丁缺失（升级覆盖？）→ 自动重放');
  let out = '';
  try {
    const r = spawnSync(process.execPath, [RACCOON_REAPPLY], {
      cwd: ROOT, encoding: 'utf8', timeout: 20_000, windowsHide: true
    });
    out = (r.stdout || '') + (r.stderr || '');
  } catch (e) { out = 'spawn-error ' + e.message; }
  if (out.includes('补丁已重新打到')) {
    log('[raccoon] 防风补丁已重放 → 挂空闲重启让新代码生效');
    const child = spawn(process.execPath, [RACCOON_RESTART, '--idle-minutes', '2'], {
      cwd: ROOT, windowsHide: true, stdio: 'ignore', detached: true
    });
    child.unref();
    log('[raccoon] 已挂空闲重启请求 pid=' + child.pid);
    raccoonCooldownUntil = 0;
  } else {
    raccoonCooldownUntil = now + RACCOON_COOLDOWN_MS;
    log('[raccoon] 重放失败，5 分钟内不再尝试：' + out.slice(0, 180).replace(/\s+/g, ' '));
  }
}

// 补丁丢了就重放，成功后等空闲重启 DSH 让新代码真正加载。
// 失败进冷却，避免插件版本大改找不到 patch 点时每 30s 狂试。
async function ensureQoderSaltPatch() {
  if (!qoderPatchMissing()) return;
  const now = Date.now();
  if (now < qoderCooldownUntil) return;
  qlog('检测到补丁丢失（DSH 升级覆盖？）→ 自动重放');
  let out = '';
  try {
    const r = spawnSync(process.execPath, [QODER_REAPPLY], {
      cwd: ROOT, encoding: 'utf8', timeout: 15_000, windowsHide: true
    });
    out = (r.stdout || '') + (r.stderr || '');
  } catch (e) { out = 'spawn-error ' + e.message; }
  if (out.includes('补丁已重新打到')) {
    qlog('补丁已重新打到 → 等空闲重启 DSH 让新代码生效');
    const child = spawn(process.execPath, [QODER_RESTART, '--idle-minutes', '2'], {
      cwd: ROOT, windowsHide: true, stdio: 'ignore', detached: true
    });
    child.unref();
    qlog('已挂起空闲重启请求 pid=' + child.pid);
    qoderCooldownUntil = 0;
  } else {
    qoderCooldownUntil = now + QODER_COOLDOWN_MS;
    qlog('重放失败，5 分钟内不再尝试：' + out.slice(0, 200).replace(/\s+/g, ' '));
  }
}

fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.dirname(LOG), { recursive: true });

let held = null;
try { held = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { held = null; }
if (held && held.pid !== process.pid && alive(held.pid)) {
  log(`已有守护在跑 pid=${held.pid}，本实例退出`);
  process.exit(9);
}
fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
process.on('exit', () => {
  try {
    const j = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    if (j.pid === process.pid) fs.unlinkSync(LOCK);
  } catch { /* 忽略 */ }
});

function schedulerPid() {
  try {
    const pid = Number(fs.readFileSync(PID, 'utf8').trim());
    return alive(pid) ? pid : 0;
  } catch { return 0; }
}

log(`守护启动 pid=${process.pid}`);
for (;;) {
  await ensureQoderSaltPatch();
  await ensureRaccoonGuardPatch();
  if (schedulerPid()) {
    await sleep(CHECK_MS);
    continue;
  }
  log('调度器不在，拉起 --loop');
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'autonomous-scheduler.mjs'), '--loop'], {
    cwd: ROOT, windowsHide: true, stdio: 'ignore'
  });
  const code = await new Promise((res) => {
    child.on('exit', (c, s) => res(c ?? s));
    child.on('error', () => res('spawn-error'));
  });
  log(`调度器退出 code=${code}，${RESTART_DELAY_MS / 1000}s 后重拉`);
  await sleep(RESTART_DELAY_MS);
}
