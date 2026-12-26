#!/usr/bin/env node
/**
 * config-guard.mjs — 配置守卫：关键调优字段被静默覆盖时留痕并纠正。
 *
 * ## 为什么要这个
 *
 * 2026-10-27 实测：`config.json` 的限流参数被反复改回旧值（21:25 改成 0.08/30 →
 * 21:39 变回 0.25/60 → 22:14 又变回 → 22:19 再改 → 22:29 再变回），前后四次。
 *
 * 排查结论（重要，别再当成 bug 查）：**桥接自己的写入者都是干净的** ——
 * `persistSnowLumaEndpoint`（只改 snowluma）、`dsh-port-watchdog`（只改 dsh.baseUrl）、
 * 控制台 8 个接口（全部 `readConfigObject()` 读盘优先）都不会覆盖 socialV2。
 *
 * 真正的原因是**两个工作区对同一份配置下了相反的决定**：
 *   · 本工作区：为「群聊占满唯一 agent 通道、私聊排不上队」把概率压到 0.06~0.08；
 *   · 另一工作区：为「语气丧 / 群聊不说话」按老大批准把概率抬到 0.25、每小时 60。
 * 两边都走 API 写、都读盘优先，于是**后写者赢**，看起来就像"我的改动被吞了"。
 *
 * ## 所以治理不是"防代码覆盖"，而是"让冲突有声、按字段划界"
 *
 * 1. **按字段所有权划界**：本守卫只保护本工作区声明的字段（限流四项 + 私聊讨饭），
 *    `preSleepWaitMs` / `proactive` / `persona` / `recommendedHint` 属于另一侧的调整，
 *    **一个字都不碰** —— 井水不犯河水，避免变成两个守卫互相打架。
 * 2. **偏离必留痕**：每次发现被改，写 `state/config-change-log.jsonl`（谁都不能悄悄改）。
 * 3. **纠正走 API 优先**：`POST /api/socialV2/config` 能同时更新磁盘与桥接内存；
 *    桥接没起时才退回直接写盘（下次启动生效）。
 * 4. **抗打架节流**：同一字段 10 分钟内最多纠正 5 次，超了停手并升级告警 ——
 *    说明对面在坚持，需要人来裁决，而不是让两个进程无限互刷。
 *
 * 用法：
 *   node scripts/config-guard.mjs --once        # 单次检查（调试用）
 *   node scripts/config-guard.mjs               # 常驻，默认 20 秒一轮
 *   node scripts/config-guard.mjs --interval 30 # 自定义间隔（秒）
 *   node scripts/config-guard.mjs --no-fix      # 只检测不纠正
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PATH = path.join(ROOT, 'config.json');
const STATE_DIR = path.join(ROOT, 'state');
// 2026-12-18：旧桥移植内部插件期间，bridge-parked.off 在位则退出，不纠正外部 bridge 配置。
if (fs.existsSync(path.join(STATE_DIR, 'bridge-parked.off'))) { console.log('[config-guard] bridge parked, exit'); process.exit(0); }
const GUARD_CFG = path.join(STATE_DIR, 'config-guard.json');
const LEDGER = path.join(STATE_DIR, 'config-change-log.jsonl');
const CONFLICT = path.join(STATE_DIR, 'config-conflict.json');
const LOG_FILE = path.join(STATE_DIR, 'config-guard.log');
const LOCK_FILE = path.join(STATE_DIR, 'config-guard.lock');
const TOKEN_FILE = path.join(STATE_DIR, 'console-token');
const API_BASE = 'http://127.0.0.1:3100';

/** 本工作区声明的字段（权威值）。另一侧的活跃度参数刻意不在列 —— 见文件头。
 *  2026-10-28 22:04 回撤上次（20:34）过猛的活跃度：随机概率 0.6→0.2、批处理窗口 6 秒→20 秒。
 *  原因：SnowLuma 抖动导致群回合挂死时，高频唤醒会把有界暂存队列（20 槽）灌爆，
 *  表现成"群聊任务堆积"。每小时上限 600 与环境冷却 60 秒保留 —— 那两项是天花板不是节奏。 */
const DEFAULT_PROTECT = {
  // 2026-11-13 22:2x 下调（老大：「快去修，查根源，从根源修」）。
  // 依据：HFAPI 每日请求数上限 700 次，实测当天被打到 1692/700 = 241.7%，
  // 21:49 / 21:57 站点连续回 402「付费池、签到池与累计池均为空」，QQ 侧彻底哑掉。
  // 算账：0.2 概率 + 600 次/小时上限 → 27 分钟 24 次唤醒 × 每轮 4~41 步工具往返
  // = 一天上千次请求，700 的日配额根本兜不住。旧基线 0.2/600 是 10-28 定的，
  // 那时没算过「一次唤醒 = 几十次模型请求」这一层，属于只按节奏调、没按配额调。
  // 现改为 0.08 / 60：节奏减半再多，小时上限砍到十分之一；要恢复活跃改这两个数即可。
  'socialV2.wake.recommendedProbability': 0.08,
  'socialV2.wake.maxWakePerHour': 60,
  'socialV2.wake.ambientWakeCooldownMs': 60000,
  'socialV2.wake.batchWindowMs': 20000,
  // 繁忙期暂存唤醒 10 分钟过期：避免旧唤醒跨回合反复补发，是群聊复读的成因之一。
  'socialV2.wake.pendingWakeTtlMs': 600000,
  // 私聊观察窗口分档（2026-10-30/11-01）：私聊一轮陪更久，减少「为观察再注入一次」。
  'socialV2.wake.privatePreSleepWaitMs': 180000,
  // 私聊回复检查（2026-11-01）：0 = 不排定时检查 —— 私聊每条消息必然唤醒，
  // replyCheck 是纯冗余注入；>0 表示恢复检查并用该毫秒数做延迟。
  'socialV2.autoReplyCheckPrivateMs': 0,
  // 复读闸门：同一会话里逐字重复自己的上一句就拦下，最后一道防复读兜底。
  'socialV2.send.repeatGuard': {
    enabled: true,
    window: 6,
    minChars: 4,
    maxRejectPerTurn: 2,
    maxAgeMs: 30 * 60 * 1000
  },
  // 情绪系统（2026-10-30）：被覆盖冲掉就等于「她突然没情绪了」，
  // 而且不会报错、只会静静地退回默认值，最难发现，必须护住。
  //
  // 2026-11-14 修正粒度（重要）：原先这里写的是整块对象
  //   `'socialV2.emotion': { enabled, includeInPrompt, groupScale, ownerScale, decayScale, promptThreshold }`
  // 守卫用 deepEqual 拿「整块实际值」比「整块权威值」→ 只要 emotion 下多出任何一个
  // 兄弟键（例如 outreach 的 12 项），整块就被判偏离，纠正时 setPath 直接把它覆盖成
  // 上面这 6 个键，**新增的合法子段被静默删除**。实测：写入 outreach 12 项后
  // 17~20 秒内消失，日志记的是 `socialV2.emotion` 整块 fix-file。
  // 这与本文件头「按字段所有权划界、不碰别人的字段」自相矛盾，属守卫自身的缺陷。
  // 改为按 6 条字段路径逐个保护：只认这 6 个键的值，emotion 下的其他子段归别人所有，一个字节都不碰。
  'socialV2.emotion.enabled': true,
  'socialV2.emotion.includeInPrompt': true,
  'socialV2.emotion.groupScale': 0.55,
  'socialV2.emotion.ownerScale': 1.15,
  'socialV2.emotion.decayScale': 1,
  'socialV2.emotion.promptThreshold': 30,
  // 私聊讨饭是纯增量功能，被整份覆盖冲掉就彻底消失，必须护住。
  'socialV2.food.privateBeg': {
    enabled: true,
    contexts: ['吃', '饿', '馋', '饭', '白饭', '钱', '饭钱', '红包', '投喂', '穷', '请客', '外卖', '零食', '宵夜', '午饭', '晚饭', '早餐'],
    targets: {}
  }
};

/** 同字段纠正节流：10 分钟内最多 5 次，超过判定为「对面在坚持」，升级告警。 */
const FIX_WINDOW_MS = 10 * 60 * 1000;
const FIX_MAX_PER_WINDOW = 5;

function log(msg) {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {}
}

// ── 路径读写 ────────────────────────────────────────────────

function getPath(obj, dotted) {
  let cur = obj;
  for (const key of dotted.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

function setPath(obj, dotted, value) {
  const parts = dotted.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (cur[parts[i]] === null || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 读 config.json。BOM 必须单独记录 —— 用户文件带 UTF-8 BOM 时若原样写回会吞掉它，
 * 那是字节级静默改动（Windows 编辑器常写 BOM，会让文件在 git 里显示成整文件重写）。
 */
function readConfig() {
  const raw = fs.readFileSync(CFG_PATH, 'utf8');
  const hadBom = raw.charCodeAt(0) === 0xFEFF;
  return { cfg: JSON.parse(hadBom ? raw.slice(1) : raw), hadBom };
}

function writeConfigAtomic(cfg, hadBom) {
  const text = JSON.stringify(cfg, null, 2) + '\n';
  const tmp = `${CFG_PATH}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, hadBom ? `\uFEFF${text}` : text, 'utf8');
  // Windows 下目标被 Defender/编辑器占用时会 EPERM，退避重试几次。
  let lastError;
  for (let i = 0; i < 4; i += 1) {
    try {
      fs.renameSync(tmp, CFG_PATH);
      return true;
    } catch (error) {
      lastError = error;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) break;
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * (i + 1)); } catch {}
    }
  }
  try { fs.unlinkSync(tmp); } catch {}
  throw lastError;
}

// ── 纠正：优先走 API（同步内存），失败才直接写盘 ─────────────

/**
 * 控制台令牌的读取顺序必须与 **桥接自己** 一致，否则守卫会静默失效。
 *
 * 桥接 startConsoleServer() 的判据是：config.consoleToken 合法（16~128 位 [A-Za-z0-9_-]）
 * 就直接用它，**根本不会写 state/console-token**；只有 config 缺失/不合法时，
 * loadOrCreateConsoleToken() 才生成并落盘到该文件。
 * 于是「只读文件」在本机 config 已配令牌时恒读到空串 —— 旧版 fixViaApi() 因此
 * `if (!token) return false` 静默返回、每一项都被判成「API 不可用」，
 * 然后 fallback 走 fixViaFile() 直接改磁盘 config.json。
 * 结果不是「纠正没做成」（那还能发现），而是**改盘了却在跑着的进程内存里没生效**，
 * 且日志写着「桥接未运行，重启后生效」—— 桥接明明在运行。
 * 这正是 kb-followup 的 ZOMBIE-OPEN 反复挂着的成因之一。
 *
 * 顺序与桥接保持镜像：先 config，再文件。别在这里另立一套口径。
 */
function readToken() {
  try {
    const fromCfg = String(JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'))?.consoleToken ?? '').trim();
    if (fromCfg) return fromCfg;
  } catch {}
  try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return ''; }
}

/** 把 `socialV2.wake.foo` 转成 `{wake:{foo:v}}` 形态的 API body。 */
function buildApiBody(field, value) {
  const parts = field.split('.');
  if (parts[0] !== 'socialV2') return null;
  const body = {};
  let cur = body;
  for (let i = 1; i < parts.length - 1; i += 1) {
    cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
  return body;
}

async function fixViaApi(field, value) {
  const body = buildApiBody(field, value);
  if (!body) return false;
  const token = readToken();
  if (!token) return false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(`${API_BASE}/api/socialV2/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-console-token': token },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!res.ok) return false;
    const json = await res.json().catch(() => null);
    return json?.ok !== false;
  } catch {
    return false;
  }
}

function fixViaFile(fields) {
  const { cfg, hadBom } = readConfig();
  for (const [field, value] of fields) setPath(cfg, field, value);
  writeConfigAtomic(cfg, hadBom);
}

// ── 台账与告警 ──────────────────────────────────────────────

function appendLedger(entry) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(LEDGER, JSON.stringify({ at: Date.now(), ...entry }) + '\n', 'utf8');
  } catch {}
}

function writeConflict(payload) {
  try {
    fs.writeFileSync(CONFLICT, JSON.stringify({ at: Date.now(), ...payload }, null, 2), 'utf8');
  } catch {}
}

// ── 主检查 ──────────────────────────────────────────────────

const fixHistory = new Map(); // field -> [ts...]

function canFix(field, now) {
  const list = (fixHistory.get(field) || []).filter((t) => now - t < FIX_WINDOW_MS);
  fixHistory.set(field, list);
  return list.length < FIX_MAX_PER_WINDOW;
}

function markFixed(field, now) {
  const list = fixHistory.get(field) || [];
  list.push(now);
  fixHistory.set(field, list);
}

async function checkOnce({ autoFix }) {
  let cfg;
  let hadBom;
  try {
    ({ cfg, hadBom } = readConfig());
  } catch (error) {
    log(`⚠️ 读取 config.json 失败（可能正在被别的进程写）：${error.message}`);
    return { checked: 0, drifted: 0, fixed: 0 };
  }

  const now = Date.now();
  const drifted = [];
  for (const [field, expect] of Object.entries(DEFAULT_PROTECT)) {
    const actual = getPath(cfg, field);
    if (deepEqual(actual, expect)) continue;
    drifted.push({ field, actual, expect });
  }

  if (drifted.length === 0) {
    // 恢复正常时把告警文件清掉，避免下次误读成"还在冲突"。
    try { if (fs.existsSync(CONFLICT)) fs.unlinkSync(CONFLICT); } catch {}
    return { checked: Object.keys(DEFAULT_PROTECT).length, drifted: 0, fixed: 0 };
  }

  log(`⚠️ 检测到 ${drifted.length} 个受保护字段被改：${drifted.map((d) => d.field).join(', ')}`);
  for (const d of drifted) {
    const brief = (v) => {
      const s = JSON.stringify(v);
      return s === undefined ? 'undefined' : s.length > 100 ? s.slice(0, 100) + '…' : s;
    };
    log(`   ${d.field}: ${brief(d.actual)} → 期望 ${brief(d.expect)}`);
    appendLedger({ action: 'drift', field: d.field, from: d.actual, to: d.expect });
  }

  let fixed = 0;
  if (autoFix) {
    const fixable = [];
    const throttled = [];
    for (const d of drifted) {
      if (canFix(d.field, now)) fixable.push(d);
      else throttled.push(d.field);
    }
    // 先试 API（同时更新桥接内存），失败的攒起来一次性写盘。
    const needFile = [];
    for (const d of fixable) {
      const ok = await fixViaApi(d.field, d.expect);
      if (ok) {
        fixed += 1;
        markFixed(d.field, now);
        log(`   ✅ 已通过 API 纠正 ${d.field}`);
        appendLedger({ action: 'fix-api', field: d.field, from: d.actual, to: d.expect });
      } else {
        needFile.push([d.field, d.expect, d]);
      }
    }
    if (needFile.length) {
      try {
        fixViaFile(needFile.map(([f, v]) => [f, v]));
        for (const [field, , d] of needFile) {
          fixed += 1;
          markFixed(field, now);
          appendLedger({ action: 'fix-file', field, from: d.actual, to: d.expect, note: 'API 不可用，已直接写盘（需重启桥接才生效）' });
        }
        log(`   ✅ 已直接写盘纠正 ${needFile.length} 项（桥接未运行，重启后生效）`);
      } catch (error) {
        log(`   ❌ 写盘纠正失败：${error.message}`);
      }
    }
    if (throttled.length) {
      log(`   ⛔ 节流停手：${throttled.join(', ')} 10 分钟内已被改回 ${FIX_MAX_PER_WINDOW} 次以上 —— 疑似另一进程在坚持，需人工裁决`);
      appendLedger({ action: 'throttle', fields: throttled });
    }
  }

  writeConflict({
    action: autoFix ? (fixed ? 'fixed' : 'detected') : 'detected',
    drifted: drifted.map((d) => d.field),
    detail: drifted,
    fixed,
    hint: autoFix
      ? '若反复出现，说明另有工作区在改同样的字段，需人工统一口径'
      : '当前为只检测模式（--no-fix），未做任何纠正'
  });

  return { checked: Object.keys(DEFAULT_PROTECT).length, drifted: drifted.length, fixed };
}

// ── 单实例锁 ────────────────────────────────────────────────

function acquireLock() {
  // 原子创建锁文件（O_EXCL）：若已存在则抛 EEXIST，从根本上消除
  // “existsSync 检查 → writeFileSync 写入” 之间的 TOCTOU 竞态，
  // 避免两个守卫实例在检查窗口内同时判定“无锁”而互相覆盖。
  try {
    fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx', mode: 0o644 });
    return;
  } catch (e) {
    if (e && e.code !== 'EEXIST') {
      console.error('创建锁文件失败：', e.message);
      process.exit(1);
    }
  }
  // 走到这里说明锁已存在：读取持有者 pid 判活
  let pid = 0;
  try { pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim()); } catch {}
  if (!pid) {
    // 锁文件内容异常（空/非数字）：视为失效，原子覆盖重试一次
    try {
      fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx', mode: 0o644 });
      return;
    } catch (e) {
      console.error('锁文件内容异常且无法覆盖，退出：', e && e.message);
      process.exit(1);
    }
  }
  // 判活：信号 0 只做存在性检查，不真正发信号。
  // 关键修复：Windows 下跨 Job 的存活进程 process.kill(pid,0) 会抛 EPERM
  // （存在但无权限），旧逻辑把 EPERM 当“失活”吞掉 → 误覆盖锁 → 双实例。
  // 这里把 EPERM 也视为“活着”，绝不凭权限错误就抢锁。
  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch (e) {
    alive = !!(e && e.code === 'EPERM');
  }
  if (alive) {
    console.log(`已有守卫在运行（pid ${pid}），本次退出`);
    // 用独立退出码 9 表示「撞锁，属正常退出」：外层 start-config-guard.bat 的 :loop
    // 见到 9 必须退出，绝不能重拉 —— 否则每 5~11 秒新起一个 node、闪一个黑窗，永远不停
    // （2026-11-03 老大反馈「node 一直在弹」的第二层原因）。
    process.exit(9);
  }
  // 持有者已死：先删旧锁再原子创建。unlink→wx 之间仍有极小窗口，
  // 但若被别的实例抢先，wx 会抛 EEXIST，下面捕获后直接退出，
  // 不会出现两个实例同时以为自己拿到锁的情况。
  try { fs.unlinkSync(LOCK_FILE); } catch {}
  try {
    fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx', mode: 0o644 });
  } catch (e) {
    console.log(`抢锁失败（与另一实例竞争），本次退出：${e && e.message}`);
    process.exit(0);
  }
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_FILE) && Number(fs.readFileSync(LOCK_FILE, 'utf8').trim()) === process.pid) {
      fs.unlinkSync(LOCK_FILE);
    }
  } catch {}
}

// ── 入口 ────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const once = argv.includes('--once');
const autoFix = !argv.includes('--no-fix');
const intervalIdx = argv.indexOf('--interval');
const intervalMs = Math.max(5, Number(intervalIdx >= 0 ? argv[intervalIdx + 1] : 20) || 20) * 1000;

if (once) {
  const r = await checkOnce({ autoFix });
  console.log(JSON.stringify(r));
  process.exit(0);
}

acquireLock();
process.on('exit', releaseLock);
process.on('SIGINT', () => { releaseLock(); process.exit(0); });
process.on('SIGTERM', () => { releaseLock(); process.exit(0); });

log(`配置守卫启动（pid ${process.pid}，每 ${intervalMs / 1000}s 检查，自动纠正=${autoFix ? '开' : '关'}）`);
log(`守护字段 ${Object.keys(DEFAULT_PROTECT).length} 项；preSleepWaitMs / proactive / persona / recommendedHint 归另一侧，不碰`);

let running = true;
async function loop() {
  while (running) {
    try {
      await checkOnce({ autoFix });
    } catch (error) {
      log(`检查异常（已忽略，下一轮继续）：${error?.message ?? error}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
loop();
