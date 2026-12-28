// 从 bridge.js 搬出来的模块级函数（第 171 刀起：按依赖簇下沉）。
// 只做「整段搬 + 补 import」，函数体一行没动；bridge.js 侧改用 import 引用。
import crypto from 'node:crypto';
import { S } from './bridge-state.js';
import { localClock, log } from './bridge-log.js';
import { selfHealConfig } from './config-selfheal.mjs';
import { isHardened, hardenDirInBackground, manualDirCommand } from './state-acl.mjs';
import * as stateTx from './state-tx.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXE } from './lib-exe.mjs';
import { createPhotoGrant } from './photo-grant.js';

// 懒建：S.STATE_DIR 在模块加载时还不一定定下来（bridge-state 先于本模块初始化状态）。
let photoGrant = null;

/** PID 是否在册存活（Windows 复核 tasklist，防 kill(0) 对已退 PID 静默成功）。 */
function pidAliveWin(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform !== 'win32') return true;
  try {
    const out = execFileSync(EXE('tasklist'), ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return new RegExp(`\\b${pid}\\b`).test(out);
  } catch { return false; }
}

/** 取 PID 的命令行与启动时间（一条 CIM）。查不到返回空身份。 */
function procIdentity(pid) {
  const empty = { cmd: '', startedAt: 0 };
  if (process.platform !== 'win32') return empty;
  try {
    const out = execFileSync(EXE('powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command',
      `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if($p){ "CMD=" + $p.CommandLine; "START=" + $p.CreationDate }`,
    ], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const cmd = (out.match(/CMD=(.*)/)?.[1] || '').trim();
    const startRaw = (out.match(/START=(.*)/)?.[1] || '').trim();
    const startedAt = startRaw ? new Date(startRaw).getTime() : 0;
    return { cmd, startedAt: Number.isNaN(startedAt) ? 0 : startedAt };
  } catch { return empty; }
}

/** 命令行是否确为本桥接本体（bridge.js），排除守护 bridge-daemon.mjs 与 PID 复用进来的别的程序。 */
function isBridgeOwnCmd(cmd) {
  return typeof cmd === 'string' && cmd.includes('bridge.js') && !cmd.includes('bridge-daemon');
}

function acquireLock() {
  fs.mkdirSync(S.STATE_DIR, { recursive: true });
  // 原子创建锁文件：把 PID 一次性写入（flag 'wx'），避免“先建空文件再写 PID”的窗口被第二个进程当作过期锁偷走。
  const tryCreate = () => {
    try {
      fs.writeFileSync(S.LOCK_FILE, String(process.pid), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      throw error;
    }
  };
  if (tryCreate()) return;
  // 锁文件已存在：检查 PID 是否仍存活；内容为空视为过期锁（仅兼容旧版本遗留），删除后重试一次。
  let stale = false;          // 死 PID / 空内容：直接删锁让位
  let zombiePid = 0;          // 活、端口不通、且身份吻合的旧僵桥：杀旧后再抢锁
  try {
    const content = fs.readFileSync(S.LOCK_FILE, 'utf8').trim();
    if (!content) {
      stale = true;
    } else {
      const pid = Number(content);
      if (!Number.isInteger(pid) || pid <= 0) {
        stale = true;
      } else if (pid === process.pid) {
        // 锁里是本实例自己（自指/残留自指）：清锁重建，绝不能把自己当旧桥终结。
        stale = true;
      } else {
        let killErr = null;
        try { process.kill(pid, 0); } catch (e) { killErr = e; }
        if (killErr?.code === 'EPERM') {
          // EPERM = 受保护/系统进程，无权限发信号：不能证明桥接在跑。端口占用才保守让位，
          // 端口空闲按疑似过期锁处理。
          if (consolePortInUse()) {
            console.error(`[bridge] 控制台端口已被占用，判定已有实例在运行（锁文件 PID ${pid} 无权限探测）。`);
            process.exit(2);
          }
          console.error(`[bridge] 锁文件 PID ${pid} 无权限探测（EPERM）且控制台端口空闲，按过期锁处理。`);
          stale = true;
        } else if (!pidAliveWin(pid)) {
          // ESRCH 或 tasklist 复核查无：确已退出（kill(0) 在 Windows 对已退 PID 可能静默成功），按过期锁清掉。
          stale = true;
        } else if (!consolePortInUse()) {
        // 活进程但控制台不通：先核命令行身份 + 启动时间分代，再决定杀旧还是让位。
        const { cmd, startedAt } = procIdentity(pid);
        const olderGen = startedAt > 0 && Date.now() - startedAt > 5_000;
        if (isBridgeOwnCmd(cmd) && olderGen) {
          zombiePid = pid; // 上一代僵桥，删锁前终结它
        } else {
          // 身份不符 / 查不到身份 / 是刚起来的新实例：保守让位，绝不误杀 PID 复用进来的别的程序。
          console.error(`[bridge] 锁文件 PID ${pid} 身份不符或属新实例（cmd=${cmd.trim() || '查不到'}），让位不杀。`);
          process.exit(2);
        }
        }
      }
    }
  } catch (readError) {
    console.error(`[bridge] 无法读取锁文件 ${S.LOCK_FILE}：${readError?.message ?? readError}`);
    process.exit(1);
  }
  if (zombiePid) {
    console.error(`[bridge] 检测到僵留旧桥 PID ${zombiePid}（活但控制台不通），身份核对吻合，终结后再抢锁…`);
    try { process.kill(zombiePid, 'SIGKILL'); } catch (e) { console.error(`[bridge] 终结旧桥 ${zombiePid} 失败：${e?.message ?? e}`); }
    const until = Date.now() + 2_000;
    while (Date.now() < until && pidAliveWin(zombiePid)) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    }
  }
  if (stale || zombiePid) {
    console.error(`[bridge] 检测到过期锁文件，删除后重试…`);
    try { fs.unlinkSync(S.LOCK_FILE); } catch {}
    if (tryCreate()) return;
  }
  console.error(`[bridge] 已有实例在运行（锁文件 ${S.LOCK_FILE}）。若确认其已死，删除该文件后重试。`);
  process.exit(2);
}

function appendActivity(line) {
  // 本地时间：此前用 toISOString() 写的是 UTC，日志时间与本地时间差 8 小时，排查时对不上。
  S.appendActivityLog(`[${localClock()}] ${S.redactSensitiveText(String(line).replace(/[\r\n]+/g, ' '))}\n`);
}

function applyStickySessions() {
  let cfgAll = {};
  try { cfgAll = readJsonSafe(path.join(S.ROOT, 'config.json'), {}); } catch { return; }
  const sticky = cfgAll?.socialV2?.stickySessions;
  if (!sticky || typeof sticky !== 'object' || Array.isArray(sticky)) return;
  const sessionsRoot = path.join(os.homedir(), '.dsh', 'sessions');
  let dirs = [];
  try { dirs = fs.readdirSync(sessionsRoot); } catch { return; }
  const archived = readArchivedSessionIds();
  let changed = false;
  for (const [key, value] of Object.entries(sticky)) {
    const sessionId = typeof value === 'string' ? value : value?.sessionId;
    const policy = value && typeof value === 'object' ? value.policy : null;
    if (!key || !sessionId) continue;
    if (S.state.sessions[key] === sessionId) continue; // 映射健在，不动
    if (archived.has(sessionId)) {
      log(`粘性映射跳过 ${key}：会话 ${sessionId} 已被归档，不再找回`);
      continue;
    }
    const exists = dirs.some((ws) => {
      try { return fs.existsSync(path.join(sessionsRoot, ws, sessionId)); } catch { return false; }
    });
    if (!exists) {
      log(`粘性映射跳过 ${key}：会话 ${sessionId} 在磁盘上不存在`);
      continue;
    }
    S.state.sessions[key] = sessionId;
    if (policy && !S.state.sessionPolicies[key]) S.state.sessionPolicies[key] = policy;
    changed = true;
    log(`粘性映射生效：${key} -> ${sessionId}（原映射缺失，已自动找回）`);
  }
  // 补回后立刻落盘：否则内存里有映射、文件里没有，下次被外部脚本读到又会当成缺失。
  if (changed) {
    try { saveState(); } catch (error) { log(`粘性映射写盘失败：${error?.message ?? error}`); }
  }
}

function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameWithRetry(tmp, file);
  } catch (error) {
    // 失败时别把随机名临时文件留在 S.state/ 里当垃圾。
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}

function atomicWriteText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    renameWithRetry(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}

function canonicalV2Key(key) {
  const m = /^(group|private):(\d+)$/.exec(String(key ?? '').trim());
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return `${m[1]}:${id}`;
}

function consolePortInUse() {
  try {
    const cfg = readJsonSafe(path.join(S.ROOT, 'config.json'), {});
    const port = Number(cfg?.consolePort) || 3100;
    if (process.platform === 'win32') {
      // windowsHide 必加：否则每次桥接启动都会闪一个 netstat 黑窗
      // （2026-11-03 修「node 一直在弹」时统一收口：不经过 shell 的 exe + windowsHide 才不闪）。
      const out = execFileSync(EXE('netstat'), ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      return new RegExp(`[:.]${port}\\s+\\S+\\s+LISTENING`, 'i').test(out);
    }
    // 2026-12-22：这条是 Linux 分支（sh -c ss/netstat），windowsHide 在 Linux 上被忽略、无副作用；
    // 加它是为了让 check-spawn-usage 不再把它算成「基线外新增」——那条闸判的是「所有 subprocess 都
    // 显式声明不闪窗」，不分平台。之前它一直是唯一卡着 check-all 全绿、进而卡着远端 CI 的一处。
    const out = execFileSync('sh', ['-c', 'ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null || true'], { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return new RegExp(`[:.]${port}\\s`).test(out);
  } catch {
    // 探测不出来时保守认为「有人在跑」，宁可让用户手动删锁，也不要冒双实例的风险。
    return true;
  }
}

// 2026-12-23 根因修复：启动路径上绝不做递归 ACL。
// 现场：state/ 下 13977 个文件，旧实现 spawnSync 跑 4 条 icacls（两条带 /T），
// 负载高时 ETIMEDOUT(30s) 同步阻塞 → 整个启动被钉死 8 分钟不监听，
// 守护每次拉起都"卡住"，手动起的偶尔侥幸成功。现在分两步：
//   1) 先做一次便宜的检查（单次 icacls，不递归）；
//   2) 没收紧就扔后台异步补，启动立刻继续，失败只告警。
function hardenStateDirAcl() {
  // 测试沙箱跳过 ACL 硬化（同款口径见 QQ_BRIDGE_NO_CHECKIN_SPAWN）：harness 把 STATE_DIR
  // 指到 os.tmpdir 临时目录，硬化去掉继承后测试进程列举临时目录会 EPERM，断言读不到夹具文件。
  // 生产不设该变量，行为不变；state-acl 直测直接调 harden*，不经此入口，不受影响。
  if (process.env.QQ_BRIDGE_NO_ACL_HARDEN === '1') return;
  if (process.platform === 'win32') {
    try {
      if (isHardened(S.STATE_DIR)) {
        S.stateDirHardened = true;
        return;
      }
    }
    catch { /* 检查本身失败也走后台补 */ }
  }
  S.stateDirHardened = false;
  hardenDirInBackground(S.STATE_DIR, (result) => {
    if (result.ok) {
      S.stateDirHardened = true;
      log('[state-acl] 后台收紧 S.state/ 权限完成');
      return;
    }
    if (process.platform !== 'win32') {
      log(`⚠️ 收紧 S.state/ 权限失败（chmod 700）：${result.detail}`);
      return;
    }
    log('⚠️ 未能收紧 S.state/ 目录权限：本机任何已登录用户都可能读到控制台令牌与 QQ 聊天记录。');
    log(`   原因：${String(result.detail).slice(0, 300)}`);
    log('   改 ACL 需要管理员权限。请用**管理员身份**打开终端后执行下面这几条命令（或在控制台「访问与安全」页点按钮）：');
    log(`   ${manualDirCommand(S.STATE_DIR)}`);
  });
}

function loadOrCreateConsoleToken() {
  const tokenFile = path.join(S.STATE_DIR, 'console-token');
  try {
    const existing = fs.readFileSync(tokenFile, 'utf8').trim();
    if (existing) return existing;
  } catch {}
  const token = crypto.randomBytes(24).toString('hex');
  atomicWriteText(tokenFile, token);
  return token;
}

function loadState() {
  let raw;
  try {
    raw = fs.readFileSync(S.STATE_FILE, 'utf8');
  } catch (error) {
    S.state = { sessions: {}, sessionPolicies: {} };
    if (error?.code !== 'ENOENT') {
      S.stateWritable = false;
      log(`⚠️ sessions.json 读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
    }
    return;
  }
  let loaded = null;
  if (raw.trim() !== '') {
    try {
      const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
      loaded = JSON.parse(text);
    } catch (error) {
      S.state = { sessions: {}, sessionPolicies: {} };
      S.stateWritable = false;
      log(`⚠️ sessions.json 内容损坏，已降级为「只读不写」（不会覆盖原文件，请先备份再修复）：${error?.message ?? error}`);
      return;
    }
  }
  if (loaded && loaded.sessions && typeof loaded.sessions === 'object') S.state = loaded;
  else S.state = { sessions: {} };
  if (!S.state.sessionPolicies || typeof S.state.sessionPolicies !== 'object' || Array.isArray(S.state.sessionPolicies)) S.state.sessionPolicies = {};
  applyStickySessions();
}

function readActivityTail(n) {
  try {
    const raw = fs.readFileSync(S.ACTIVITY_LOG, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    return lines.slice(-n).join('\n');
  } catch {
    return '';
  }
}

function readArchivedSessionIds() {
  const set = new Set();
  try {
    const file = path.join(os.homedir(), '.dsh', 'storages', 'workspace.json');
    const raw = readJsonSafe(file, {});
    const ids = raw?.global?.archivedSessionIds;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') set.add(id);
  } catch { /* 读不到就当作没有归档记录 */ }
  return set;
}

function readConfigObject(file) {
  // 读取前先自愈：覆盖控制台保存类端点（读 → 改 → 写回），文件坏则就地修复，好则 no-op（开销极小）。
  selfHealConfig(file);
  const parsed = readJsonSafe(file, null, true);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? '数组' : typeof parsed;
    throw new Error(`config.json 顶层不是对象（实际是 ${kind}），已拒绝改写以免覆盖整份配置：${file}`);
  }
  return parsed;
}

function readJsonSafe(file, fallback, required = false) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch (error) {
    if (required) throw new Error(`配置文件读取/解析失败：${file}（${error?.message ?? error}）`);
    return fallback;
  }
}

function releaseLock() {
  try {
    if (fs.existsSync(S.LOCK_FILE) && Number(fs.readFileSync(S.LOCK_FILE, 'utf8').trim()) === process.pid) {
      fs.unlinkSync(S.LOCK_FILE);
    }
  } catch {}
}

function renameWithRetry(from, to, attempts = 4) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (error?.code !== 'EPERM' && error?.code !== 'EBUSY' && error?.code !== 'EACCES') throw error;
      // 同步忙等一小会儿：调用点大多在启动/收尾路径，不值得为它改成异步。
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (i + 1)); } catch {}
    }
  }
  throw lastError;
}

function saveState() {
  // 统一走原子写：固定 `.tmp` 名 + 无 mode 的手写版本会在外部进程（杀软/备份）
  // 占住 sessions.json.tmp 时抛 EPERM，且写出的文件权限与其它 S.state 文件不一致。
  if (!S.stateWritable) return; // 见 loadState：读失败/损坏时绝不回写，避免把丢失变成永久
  atomicWriteJson(S.STATE_FILE, S.state);
  // 2026-12-28 接线（M3.2 双向协议此前只落了消费侧）：her-world/lib/life/runtime.js:50-68
  // 每 2 秒读 state/photo-sessions.json 判相册授权，而生产侧 createPhotoGrant 全仓零调用，
  // 那份文件停在 2026-12-14 02:02 —— 功能一直是断的。挂统一落盘点而不是逐个写点：
  // state.sessions 的写入分散在粘性映射/owner 命令/会话路由几处，逐个挂必漏；这里覆盖全部，
  // 且 sync 内部按内容去重（没变化直接 return false，不碰磁盘）。
  try {
    photoGrant ??= createPhotoGrant(S.STATE_DIR, { log });
    photoGrant.sync(S.state.sessions);
  } catch (error) { log('相册名单同步失败:', error?.message ?? error); }
}

function writeExitAudit(signal) {
  try {
    stateTx.openStateTx(path.join(S.STATE_DIR, 'state-tx.sqlite'));
    stateTx.transaction((tx) => {
      tx.set('lastExitAt', String(Date.now()));
      tx.set('lastExitSignal', signal);
    });
    stateTx.closeStateTx();
  } catch (error) { log('退出审计事务落盘异常:', error?.message ?? error); }
}

export { acquireLock, appendActivity, applyStickySessions, atomicWriteJson, atomicWriteText, canonicalV2Key, consolePortInUse, hardenStateDirAcl, isBridgeOwnCmd, loadOrCreateConsoleToken, loadState, readActivityTail, readArchivedSessionIds, readConfigObject, readJsonSafe, releaseLock, renameWithRetry, saveState, writeExitAudit };
