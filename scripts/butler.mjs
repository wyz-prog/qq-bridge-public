#!/usr/bin/env node
/**
 * 杂项管家（butler）—— 编排层，不重写任何检查逻辑。
 *
 * 设计原则（2026-11-11 老大拍板的 A 方案）：
 *   L1 巡检：只调现有零件（doctor / kb-regression-audit / regression-check），只读。
 *   L2 自愈：白名单内的零风险动作，改前备份、改后复审、失败自动回滚。
 *   L3 待拍板：只写报告，绝不动模型链、人设、角色卡、.archives、外部下载。
 *
 * 三条刻意的「不自动」，都是勘察后改掉的初版设想：
 *   1. 不重建 kb 索引 —— scripts/rebuild-kb-index.mjs --apply 只从 frontmatter 生成，
 *      会抹掉 index.json 里手工维护的 symptom / anchors / regression（检索与回归全靠它们）。
 *   2. 不删 tmp/ 下任何东西 —— tmp 里有老大的 GPT-SoVITS 唱歌训练脚本、wav、报告。
 *      只报告体积；自动清理仅限管家自己生成的 state/butler/runs/*.json。
 *   3. 不重启桥 / DSH —— scripts/bridge-daemon.mjs 的存活由 check-daemon-host.mjs（watchdog 每 5 分钟）确保，
 *      管家再拉一次会变成两套拉起源抢 3100 端口（历史上真出过）。只报告并给可复制命令。
 *
 * 触发方式：事件驱动 + 手动，绝不建固定定时任务（电脑没开会漏跑）。
 *   node scripts/butler.mjs             手动全量（含主回归）
 *   node scripts/butler.mjs --auto      桥启动时异步跑（轻量：跳过回归与桥自身探测）
 *   node scripts/butler.mjs --dry-run   只巡检，L2 也不执行
 *   node scripts/butler.mjs --json      stdout 输出完整 JSON
 *
 * 产出：state/butler/latest.md（人读）、latest.json（机读）、runs/<ts>.json（留痕）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditHeartbeats, describeHeartbeat } from '../src/heartbeat-lib.js';
import { makeWatchlist } from './butler-watchlist.mjs';
import { createButlerNotify } from './butler-notify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const DIR = path.join(STATE, 'butler');
const RUNS = path.join(DIR, 'runs');
const BACKUPS = path.join(DIR, 'backups');
const CONFIG = path.join(ROOT, 'config.json');
const KB_INDEX = path.join(ROOT, 'knowledge-base', 'index.json');
const REPORT_FU = path.join(ROOT, 'state', 'kb-followup-report.json');
const LATEST_JSON = path.join(DIR, 'latest.json');
const LATEST_MD = path.join(DIR, 'latest.md');
const BASELINE = path.join(DIR, 'baseline.json');
const NOTIFY_PENDING = path.join(DIR, 'notify-pending.json');
const NOTIFY_SENT = path.join(DIR, 'notify-sent.json');
const NOTIFY_DESKTOP_SENT = path.join(DIR, 'notify-desktop-sent.json');
const TOAST_SCRIPT = path.join(ROOT, 'scripts', 'remind-toast.ps1');
const TRIGGERS = path.join(DIR, 'triggers.json');
const LOCK = path.join(DIR, 'lock.json');
const LOCK_STALE_MS = 5 * 60_000;

const ARGS = new Set(process.argv.slice(2));
const AUTO = ARGS.has('--auto');
const DRY = ARGS.has('--dry-run');
const AS_JSON = ARGS.has('--json');
const START = Date.now();

// 触发点标签（给端口对齐那条计数用，没法现场测就只能靠它看是否生效过）。
// 非法值回落到 manual，避免脏数据污染计数。
const TRIGGER_ARG = (() => {
  const i = process.argv.indexOf('--trigger');
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
})();
const TRIGGER = ['startup', 'portalign', 'manual'].includes(TRIGGER_ARG) ? TRIGGER_ARG : 'manual';

const DEFAULTS = {
  runsKeep: 30,
  tmpWarnMB: 1024,
  stateWarnMB: 512,
  deliveryWindowHours: 24,
  redundancyStaleHours: 48,
  allowedMissingKeys: [],
  qqNotifyP0: false,
  desktopNotifyP0: false,
  knownL3Ids: [],
};

// ── 小工具 ────────────────────────────────────────────────────────────────
const iso = () => new Date().toISOString();
const stamp = () => iso().replace(/[:.]/g, '-');
const human = () => new Date().toLocaleString('zh-CN', { hour12: false });

function readJson(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}
// ── 并发互斥 ──────────────────────────────────────────────────────────────
// 现在管家有三个触发点（桥启动 / DSH 端口对齐 / 控制台手动），加上 CLI 手动跑，
// 完全可能两个进程同时写 config.json、knowledge-base/index.json、latest.*。
// 自愈流程是「备份 → 试写 → 复审 → 保留或回滚」，两个实例并发会互相踩回滚。
// 用 'wx' 独占创建做原子锁；进程被 kill -9 留下的陈旧锁按「PID 已死或超 5 分钟」回收。
function acquireLock() {
  fs.mkdirSync(DIR, { recursive: true });
  if (fs.existsSync(LOCK)) {
    const old = readJson(LOCK, null);
    let age = LOCK_STALE_MS;
    try { age = Date.now() - fs.statSync(LOCK).mtimeMs; } catch {}
    let alive = false;
    if (Number.isInteger(old?.pid) && old.pid > 0) {
      try { process.kill(old.pid, 0); alive = true; } catch { alive = false; }
    }
    if (age < LOCK_STALE_MS && alive) return false;
    try { fs.unlinkSync(LOCK); } catch { return false; }
  }
  try {
    const fd = fs.openSync(LOCK, 'wx'); // 原子：两个进程同时抢，只有一个拿得到
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), mode: AUTO ? 'auto' : 'full' }), 'utf8'); }
    finally { fs.closeSync(fd); }
    return true;
  } catch { return false; }
}
function releaseLock() {
  try {
    if (readJson(LOCK, null)?.pid === process.pid) fs.unlinkSync(LOCK);
  } catch {}
}

// ── 触发点计数 ──────────────────────────────────────────────────────────────
// 三个触发点（startup / portalign / manual）各自跑过几次。端口对齐这条没法现场测，
// 靠计数才能发现它其实一次都没生效。计数器在拿锁之后才写，和自检写盘共用同一把锁，
// 不会被并发进程写丢。state/butler/triggers.json，不入库、可删（删了重新从 0 计）。
function bumpTrigger(name) {
  const cur = readJson(TRIGGERS, { counts: {}, updatedAt: null }) || { counts: {}, updatedAt: null };
  cur.counts[name] = (Number(cur.counts[name]) || 0) + 1;
  cur.updatedAt = iso();
  if (!DRY) writeJson(TRIGGERS, cur);
  return cur.counts;
}

function backupFile(p, tag) {
  if (!fs.existsSync(p)) return null;
  const dest = path.join(BACKUPS, `${path.basename(p)}.${tag}.${stamp()}`);
  fs.mkdirSync(BACKUPS, { recursive: true });
  fs.copyFileSync(p, dest);
  return path.relative(ROOT, dest).replace(/\\/g, '/');
}
function run(script, args = [], timeout = 60_000) {
  const t = Date.now();
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], {
      cwd: ROOT, encoding: 'utf8', timeout, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: String(stdout || ''), code: 0, ms: Date.now() - t };
  } catch (e) {
    return {
      ok: false, stdout: String(e.stdout || ''), stderr: String(e.stderr || e.message || e),
      code: e.status ?? -1, ms: Date.now() - t,
    };
  }
}
function dirSize(p, depth = 0) {
  if (depth > 6 || !fs.existsSync(p)) return 0;
  let n = 0;
  try {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) n += dirSize(f, depth + 1);
      else if (e.isFile()) { try { n += fs.statSync(f).size; } catch {} }
    }
  } catch {}
  return n;
}
const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1) + ' MB';
function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// ── 结果收集器 ────────────────────────────────────────────────────────────
const ctx = {
  at: iso(), mode: AUTO ? 'auto' : 'full', trigger: TRIGGER, dryRun: DRY,
  checks: [], healed: [], l3: [], notes: [], raw: {},
};
function check(id, title, state, detail) {
  ctx.checks.push({ id, title, state, detail: String(detail || '').slice(0, 500) });
}
function heal(action, detail, extra = {}) {
  ctx.healed.push({ action, detail, ...extra });
  ctx.notes.push(`自愈：${action} — ${detail}`);
}
function need(id, title, impact, suggestion, command = '', severity = 'P1', extra = {}) {
  // knownL3Ids：老大已经拍过板「暂缓」的事项仍列出，但标成已知，不当成新问题反复催。
  ctx.l3.push({ id, title, impact, suggestion, command, severity,
    known: (ctx.knownL3Ids || new Set()).has(id), ...extra });
}

// 观测清单段（原 663-913 行）已搬到 scripts/butler-watchlist.mjs。它要 check/need/heal/ctx，
// 只能在收集器与 need 定义之后装配，所以工厂放在这儿装。
const { inspectWatchlist, watchCli } = makeWatchlist({
  DIR, ROOT, CONFIG, readJson, writeJson, iso, check, need, heal, isDry: () => DRY,
});

// ── L1：消息投递失败（桥写台账、管家读）────────────────────────────────────
// 2026-11-16 老大要求：「消息没送到的报错我要在杂项管家看到」。桥侧已改成第三方会话
// 静默、只记 state/butler/delivery-failures.json；这里把它变成一个可见的巡检项。
const DELIVERY_FAIL = path.join(DIR, 'delivery-failures.json');
function inspectDelivery() {
  const list = readJson(DELIVERY_FAIL, []);
  const now = Date.now();
  const recent = (Array.isArray(list) ? list : []).filter(x => x && now - Number(x.at || 0) < DEFAULTS.deliveryWindowHours * 3600 * 1000);
  if (!recent.length) {
    check('delivery', '消息投递', 'OK', '近 24h 无投递失败');
    return;
  }
  const last = recent[recent.length - 1];
  const at = new Date(Number(last.at) || now);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const where = String(last.key || '').startsWith('private:') ? '私聊' : '群';
  // 投递失败是「发生过就留痕」的台账，不是活跃告警：24h 窗口里可能全是几小时前的一次性故障。
  // 只报条数会让人以为还在持续丢消息（2026-11-23 老大要求「我要看到真问题」——
  // 真问题要留，但得看得出它是不是还在发生）。这里只补时间事实，判定与阈值一个字不动。
  const firstAt = new Date(Number(recent[0].at) || now);
  const fhhmm = `${String(firstAt.getHours()).padStart(2, '0')}:${String(firstAt.getMinutes()).padStart(2, '0')}`;
  const spanTxt = fhhmm === hhmm ? hhmm : `${fhhmm}–${hhmm}`;
  const quietH = (now - (Number(last.at) || now)) / 3_600_000;
  const quietTxt = quietH >= 1 ? `，已 ${quietH.toFixed(1)}h 无新增` : '';
  check('delivery', '消息投递', 'WARN', `近 24h ${recent.length} 次失败（${spanTxt}${quietTxt}）；最近 ${hhmm} ${where}：${String(last.error || '').slice(0, 120)}`);
  need('delivery-failed', `有 ${recent.length} 条消息没送到（${spanTxt} 集中发生${quietTxt}）`, '对方根本没看到那句话，通常是 DSH / gateway 侧故障',
    '看 state/butler/delivery-failures.json 里的报错原文；出现 resume failed 一类就重启 DSH',
    `node -e "console.log(require('./state/butler/delivery-failures.json').slice(-3))"`, 'P1');
}

// ── L1：doctor ────────────────────────────────────────────────────────────
function inspectDoctor() {
  const r = run('scripts/doctor.mjs', ['--json'], 60_000);
  const j = r.ok ? readJsonFrom(r.stdout) : null;
  ctx.raw.doctor = j;
  if (!j) {
    check('doctor', 'DSH/桥 一键体检', 'ERROR', `脚本失败：${(r.stderr || '无输出').slice(0, 160)}`);
    need('doctor-failed', '体检脚本跑不起来', '后续所有巡检项都失去数据源', '手工跑 node scripts/doctor.mjs 看报错', 'node scripts/doctor.mjs', 'P0');
    return;
  }
  const issues = Array.isArray(j.issues) ? j.issues : [];
  const video = j.video || {};
  if (!video.ok) {
    need('video-unavailable', 'ffmpeg / 视频抽帧不可用', '收到视频会降级成「[视频]」占位，DSH 看不了视频内容',
      '重装 .bin/ffmpeg.exe（外部二进制属需拍板动作）', 'node scripts/doctor.mjs --json', 'P1');
  }
  for (const line of issues) {
    // 实时探针 429 是瞬时抖动，探针下一轮自己会恢复，不需要老大拍板 —— 只留备注，
    // 否则每次巡检都可能多出一条「待拍板」，报告就变成噪音了。
    if (/实时探针不可用|HTTP 429|探针.*(不可用|超时)/i.test(String(line))) {
      ctx.notes.push(`瞬时探针抖动（不计入待拍板）：${String(line).slice(0, 120)}`);
      continue;
    }
    // 2026-11-11：群聊整链探针全灭 / 杂活链头档挂 都属模型链决定范围，不能降级成 P2 普通提示
    const modelRelated = /模型链|付费|默认模型|私聊链|限免|摘要通道|quarantine|杂活链|群聊整链/i.test(String(line));
    need(`doctor-${crypto.createHash('md5').update(String(line)).digest('hex').slice(0, 8)}`,
      `体检项：${String(line).slice(0, 90)}`,
      modelRelated ? '属模型链/策略决定范围，管家不擅改' : '体检报告判定为需关注',
      modelRelated ? '等老大拍板后改 config.json 对应项' : '按 doctor 报告逐项核对',
      'node scripts/doctor.mjs', modelRelated ? 'P1' : 'P2');
  }
  const days = Number(j.limitedFree?.daysLeft);
  if (Number.isFinite(days) && days <= 14) {
    ctx.notes.push(`限免档剩余 ${days} 天，接近到期`);
  }
  check('doctor', 'DSH/桥 一键体检', issues.length || !video.ok ? 'WARN' : 'OK',
    `${issues.length} 项待关注 · ffmpeg ${video.ok ? `${video.version}（${video.source}）` : '不可用'} · 限免剩余 ${days ?? '?'} 天`);
}
function readJsonFrom(s) { try { return JSON.parse(s); } catch { return null; } }

// ── L1：主回归（仅手动全量）────────────────────────────────────────────────
function inspectRegression() {
  if (AUTO) { check('regression', '主回归', 'SKIP', '启动轻量模式跳过（手动/控制台才跑）'); return; }
  const r = run('scripts/regression-check.mjs', [], 480_000);
  const out = r.stdout || '';
  const m = /结论：\s*(\d+)\s*PASS\s*\/\s*(\d+)\s*FAIL\s*\/\s*(\d+)\s*WARN/.exec(out);
  ctx.raw.regression = { pass: m ? +m[1] : null, fail: m ? +m[2] : null, warn: m ? +m[3] : null, ms: r.ms, ok: r.ok };
  if (!m) {
    check('regression', '主回归', 'ERROR', `没解析到结论（退出码 ${r.code}）`);
    need('regression-unparsed', '主回归结论解析失败', '无法确认改动是否引入回归',
      '手工跑一次看输出尾部', 'node scripts/regression-check.mjs');
    return;
  }
  const failLines = out.split(/\r?\n/).filter(x => /\[FAIL\]/.test(x)).slice(0, 6);
  if (+m[2] > 0) {
    need('regression-fail', `主回归 ${m[2]} 项失败`, '改动可能已破坏既有契约',
      failLines.length ? failLines.join(' ｜ ').slice(0, 300) : '看回归输出里的 [FAIL] 行',
      'node scripts/regression-check.mjs', 'P1');
  }
  check('regression', '主回归', +m[2] > 0 ? 'WARN' : 'OK', `${m[1]} PASS / ${m[2]} FAIL / ${m[3]} WARN · 耗时 ${(r.ms / 1000).toFixed(1)}s`);
}

// ── L1：散装慢层体检（2026-11-19）────────────────────────────────────────
// 为什么单独一层：门禁每次回归只跑「快层」（实测 <=1s 的 147 份），剩下 26 份慢脚本
//（>1s，多半在等 DSH / 抽帧 / 等回复）每次回归等一遍是纯浪费 —— 它们守的东西一样重要，
// 只是慢。放到管家巡检里跑：事件驱动（启动 / 端口对齐 / 手动），不建固定定时任务，
// 电脑没开也不漏；真红会进「待拍板」，不会静默。
function inspectSlowTests() {
  if (AUTO) { check('slowtests', '散装慢层体检', 'SKIP', '启动轻量模式跳过（手动/控制台才跑）'); return; }
  const r = run('scripts/sweep-tests.mjs', ['--layer=slow', '--json'], 300_000);
  // 退出码非 0 = 有真红，但 stdout 里仍是完整 JSON —— 照样解析（跟 inspectRegression 同一手法）。
  const j = readJsonFrom(r.stdout || '');
  if (!j) {
    check('slowtests', '散装慢层体检', 'ERROR', `脚本失败：${(r.stderr || '无输出').slice(0, 160)}`);
    need('slow-tests-failed', '散装慢层体检跑不起来', '这 26 份慢脚本失去自动覆盖',
      '手工跑 node scripts/sweep-tests.mjs --layer=slow 看报错', 'node scripts/sweep-tests.mjs --layer=slow', 'P1');
    return;
  }
  const s = j.summary || {};
  const reds = (j.results || []).filter(x => x.status === 'FAIL' || x.status === 'TIMEOUT');
  const flaky = (j.results || []).filter(x => x.status === 'FLAKY');
  if (reds.length) {
    need('slow-tests-fail', `散装慢层 ${reds.length} 项失败`, '慢层脚本可能已过期、断言没跟上，或有真回归',
      reds.slice(0, 3).map(x => x.file + ': ' + String(x.detail || '').slice(0, 80)).join(' ｜ ').slice(0, 300),
      'node scripts/sweep-tests.mjs --layer=slow', 'P1');
  }
  if (flaky.length) ctx.notes.push(`慢层 ${flaky.length} 项并发偶发失败（串行重跑已通过，不算红）：${flaky.map(x => x.file).join(', ').slice(0, 160)}`);
  check('slowtests', '散装慢层体检', reds.length ? 'WARN' : 'OK',
    `${s.PASS} 绿 / ${reds.length} 红 / ${flaky.length} 偶发 · 耗时 ${(r.ms / 1000).toFixed(1)}s`);
}
// ── L1 + L2：kb 锚点审计 ──────────────────────────────────────────────────
function runAudit() {
  const r = run('scripts/kb-regression-audit.mjs', ['--lib', 'qq-bridge', '--json'], 90_000);
  const j = r.ok ? readJsonFrom(r.stdout) : null;
  return { r, j, lib: j?.libraries?.[0] || null };
}
function badAnchors(lib) {
  const rows = lib?.rows || [];
  const out = [];
  for (const row of rows) {
    for (const a of (row.anchors || [])) {
      if (a && a.state && a.state !== 'OK') out.push({ id: row.id, anchor: String(a.anchor || ''), state: a.state });
    }
  }
  return out;
}

/**
 * 路径重定位候选：案例里常把 DSH 的配置文件写成 `cordis.patch.yml`（项目里没有，
 * 真身在 ~/.dsh/profiles/<profile>/）。只在 HOME 下**恰好一个**非备份同名文件时给候选，
 * 且同样要过审计复审才算成功——不猜路径、不硬编码 cordis，也不会把备份目录里的旧文件当目标。
 */
function relocateCandidates(bad) {
  const home = os.homedir();
  const searchRoot = path.join(home, '.dsh');
  const cache = new Map();
  const findByBasename = (name) => {
    if (cache.has(name)) return cache.get(name);
    const hits = [];
    const walk = (dir, depth) => {
      if (depth > 4 || hits.length > 4) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (/^(_?backup|node_modules|\.git)/i.test(e.name)) continue;
          walk(p, depth + 1);
        } else if (e.name === name) hits.push(p);
      }
    };
    if (fs.existsSync(searchRoot)) walk(searchRoot, 0);
    cache.set(name, hits);
    return hits;
  };
  const out = [];
  for (const b of bad) {
    if (b.state !== 'FILE_GONE') continue;
    let rel, sym;
    if (b.anchor.includes('::')) [rel, sym] = b.anchor.split('::');
    else {
      const m = /^(\S+)\s+(.+)$/.exec(b.anchor.trim());
      if (m) [rel, sym] = [m[1], m[2].replace(/\s+/g, '')];
    }
    if (!rel || !sym) continue;
    const hits = findByBasename(path.basename(rel)).filter(p => !/backup/i.test(p));
    if (!hits.length) continue;
    // 多个 profile 各有同名文件（desktop / web / headless）时，按「实际在跑的桌面版优先」
    // 排序；这只是候选顺序，最终仍以审计复审为准，复审不过就原样回滚并报 L3。
    const rank = (p) => {
      const n = p.replace(/\\/g, '/');
      if (/\/profiles\/desktop\//.test(n)) return 0;
      if (/\/profiles\/web\//.test(n)) return 1;
      if (/\/profiles\/headless\//.test(n)) return 2;
      return 3;
    };
    hits.sort((a, b) => rank(a) - rank(b));
    const relHome = path.relative(home, hits[0]).replace(/\\/g, '/');
    out.push({ ...b, next: `${relHome}::${sym.trim()}` });
  }
  return out;
}
function inspectKb() {
  const { r, j, lib } = runAudit();
  if (!lib) {
    check('kb-anchors', '案例锚点审计', 'ERROR', `审计脚本失败：${(r.stderr || '').slice(0, 160)}`);
    return;
  }
  ctx.raw.audit = { totals: j.totals, summary: lib.summary };
  let bad = badAnchors(lib);

  // L2 候选：旧写法「路径 符号」（空格分隔、没有 ::）→ 规范成「路径::符号」。
  // 不自己判对错：先试写、重跑同一个审计脚本复审，只有变 OK 的才保留，其余原样回滚。
  // 这样完全复用审计判定，不复制一份 checkAnchor 逻辑（避免「同一个东西两份」）。
  // 语法规范化只负责「路径本身是对的、只是把 :: 写成了空格」这种情况。
  // 路径在项目里都不存在时别抢候选位——那类要交给下面的路径重定位，否则
  // 复审不过的候选会把真正能修的候选挤掉（cordis.patch.yml 就踩过这个坑）。
  const syntaxFixes = bad
    .filter(x => !x.anchor.includes('::') && /^(\S+)\s+(.+)$/.test(x.anchor.trim()))
    .map(x => {
      const m = /^(\S+)\s+(.+)$/.exec(x.anchor.trim());
      return { ...x, next: `${m[1]}::${m[2].replace(/\s+/g, '')}` };
    })
    .filter(x => fs.existsSync(path.resolve(ROOT, x.next.split('::')[0])));
  const seen = new Set(syntaxFixes.map(x => x.id + '||' + x.anchor));
  const candidates = [
    ...syntaxFixes,
    ...relocateCandidates(bad).filter(x => !seen.has(x.id + '||' + x.anchor)),
  ];
  if (candidates.length && !DRY) {
    const original = readJson(KB_INDEX);
    if (original && Array.isArray(original.cases)) {
      const trial = structuredClone(original);
      const byId = new Map(trial.cases.map(c => [c.id, c]));
      for (const c of candidates) {
        const row = byId.get(c.id);
        if (row && Array.isArray(row.anchors)) row.anchors = row.anchors.map(a => a === c.anchor ? c.next : a);
      }
      const backup = backupFile(KB_INDEX, 'anchors');
      try {
        writeJson(KB_INDEX, trial);
        const again = runAudit();
        // 复审里「真的 OK」的锚点才算修成功；仍异常的候选一律还原成原文，留给 L3。
        const allOk = new Set();
        for (const row of (again.lib?.rows || [])) {
          for (const a of (row.anchors || [])) if (a && a.state === 'OK') allOk.add(`${row.id}||${a.anchor}`);
        }
        const kept = candidates.filter(c => allOk.has(`${c.id}||${c.next}`));
        const final = structuredClone(original);
        const finalById = new Map(final.cases.map(c => [c.id, c]));
        for (const c of kept) {
          const row = finalById.get(c.id);
          if (row && Array.isArray(row.anchors)) row.anchors = row.anchors.map(a => a === c.anchor ? c.next : a);
        }
        if (kept.length) {
          writeJson(KB_INDEX, final);
          heal('修案例锚点', `${kept.length} 处（写法规范化 / 路径重定位，复审通过才保留）`,
            { backup, items: kept.map(c => `${c.id}: ${c.anchor} → ${c.next}`) });
        } else {
          fs.writeFileSync(KB_INDEX, JSON.stringify(original, null, 2) + '\n', 'utf8');
        }
        bad = badAnchors(runAudit().lib);
      } catch (e) {
        try { fs.writeFileSync(KB_INDEX, JSON.stringify(original, null, 2) + '\n', 'utf8'); } catch {}
        check('kb-anchors', '案例锚点自愈', 'ERROR', `试写失败已回滚：${e.message}`);
      }
    }
  } else if (candidates.length && DRY) {
    ctx.notes.push(`[dry-run] 有 ${candidates.length} 处锚点可规范化，未执行`);
  }

  for (const b of bad.slice(0, 12)) {
    need(`anchor-${crypto.createHash('md5').update(b.id + b.anchor).digest('hex').slice(0, 8)}`,
      `锚点 ${b.state}：${b.anchor}`, `案例 ${b.id} 的定位信息失效，检索会指向错地方`,
      '核对文件真实路径/符号后改 knowledge-base/index.json 的 anchors（只放路径或 路径::符号）',
      'node scripts/kb-regression-audit.mjs --lib qq-bridge', 'P2',
      { anchorKey: `${b.id}||${b.anchor}` });
  }
  if (bad.length > 12) ctx.notes.push(`另有 ${bad.length - 12} 处锚点异常，详见 kb 审计输出`);
  check('kb-anchors', '案例锚点审计', bad.length ? 'WARN' : 'OK',
    `${lib.rows.length} 案例 · ${bad.length} 处异常锚点 · ${(j.totals?.anchorBad ?? 0)} 例受影响`);

  // 索引一致性：只读检查，绝不自动 rebuild（会丢 symptom/anchors/regression）
  const idx = readJson(KB_INDEX);
  const files = fs.existsSync(path.dirname(KB_INDEX))
    ? fs.readdirSync(path.join(ROOT, 'knowledge-base', 'cases')).filter(f => f.endsWith('.md')).length : -1;
  const count = idx?.count ?? -1;
  ctx.raw.kbIndex = { count, files };
  if (idx && count !== files) {
    need('kb-index-mismatch', `kb 索引 ${count} 条 / 案例文件 ${files} 个`,
      '新案例检索不到', '补 frontmatter 后手工重建，并回填 symptom/anchors（脚本 --apply 会抹掉这些手工字段，管家不自动跑）',
      'node scripts/rebuild-kb-index.mjs', 'P2');
  }
  check('kb-index', '案例索引一致性', idx && count === files ? 'OK' : 'WARN',
    idx ? `index ${count} 条 / cases ${files} 个 · 只检查不自动重建` : 'index.json 读取失败');

  // 资料自动跟进：锚点腐化 / 回归断链 / 僵尸未结 / 欠账（kb-followup.mjs，只读）
  // 只把 P0/P1 送进待办，P2/P3 只计数——这批欠账有 100+ 条，全铺开就没人看了。
  const fu = run('scripts/kb-followup.mjs', ['--no-write', '--json'], 120_000);
  if (!fu.ok) {
    check('kb-followup', '资料跟进体检', 'WARN', `体检脚本失败：${(fu.stderr || '').slice(0, 160)}`);
  } else {
    // --no-write 保证管家只读；因此从 stdout 解析，不依赖上次落盘的报告
    const f = readJsonFrom(fu.stdout);
    const t = f?.totals || {};
    ctx.raw.kbFollowup = { totals: t, generatedAt: f?.generatedAt };
    const hot = [];
    for (const lib of (f?.libraries || [])) {
      for (const g of (lib.groups || [])) {
        if (g.level === 'P0' || g.level === 'P1') hot.push({ lib: lib.name, g });
      }
    }
    for (const { lib, g } of hot.slice(0, 8)) {
      need(`kb-fu-${g.type}-${crypto.createHash('md5').update(lib + g.type).digest('hex').slice(0, 6)}`,
        `[${g.level}] ${lib} ${g.type} × ${g.ids.length}`,
        g.type === 'STALE-ANCHOR' ? '案例指向的文件/符号已经不存在，照着它排障会被带歪'
          : '案例绑定的回归脚本缺失或跑红，护栏已经不通电',
        (g.samples || [])[0] || '见 kb-followup 报告',
        'node scripts/kb-followup.mjs', g.level);
    }
    const debts = Number(t.P2 || 0) + Number(t.P3 || 0);
    check('kb-followup', '资料跟进体检',
      Number(t.P0 || 0) ? 'ERROR' : (Number(t.P1 || 0) || hot.length ? 'WARN' : 'OK'),
      `P0 ${t.P0 || 0} / P1 ${t.P1 || 0} / P2 ${t.P2 || 0} / P3 ${t.P3 || 0} · 共 ${debts} 项待跟进`);
  }
}

// ── L1 + L2：config 顶层键快照 ────────────────────────────────────────────
// L1 巡检：oracle 漂移（社区称 stale oracle —— 行为没变、测试/基线断言停在旧状态）。
// 2026-11-23 一晚手工修的两条红都属此类（退役档仍被默认期望校验 / config 声明基线旧了）。
// 判据在 scripts/oracle-drift.mjs，纯函数 + 阳性对照自检，这里只做编排，不重写判据。
// 【只报不自动改】：改断言/接受基线属「需谨慎」层，社区要求 loud/logged/reviewed，
// 绝不进 L2 白名单自愈（静默自愈会掩盖真回归）。
function inspectOracleDrift() {
  const r = run('scripts/oracle-drift.mjs', ['--quick', '--json'], 30_000);
  let j;
  try { j = JSON.parse(r.stdout); } catch {
    check('oracle-drift', 'oracle 断言漂移', 'ERROR', `检测器输出无法解析：${(r.stderr || r.stdout || '').slice(0, 120)}`);
    return;
  }
  const warns = (j.checks || []).filter((c) => c.state === 'WARN');
  const skipped = (j.checks || []).filter((c) => c.state === 'SKIP');
  if (!warns.length) {
    check('oracle-drift', 'oracle 断言漂移', 'OK',
      `${(j.checks || []).length} 项无过期断言${skipped.length ? `（${skipped.length} 项轻量跳过）` : ''}`);
    return;
  }
  for (const c of warns) {
    const cmd = c.id === 'config-baseline'
      ? 'node scripts/config-verify.mjs --accept'
      : c.id === 'wanted-default'
        ? 'node scripts/verify-dsh-models.mjs 看在册档，再改默认期望'
        : 'node scripts/kb-case-lint.mjs --fix';
    need(`oracle-${c.id}`, `oracle 过期：${c.id}`, c.detail,
      '测试/基线的断言停在旧状态；确认真实行为是有意变更后，按命令修，勿直接放宽断言', cmd, 'P2');
  }
  check('oracle-drift', 'oracle 断言漂移', 'WARN',
    `${warns.length} 项断言疑似过期：${warns.map((c) => c.id).join(', ')}`);
}

function inspectConfigKeys(cfg, butler) {
  const allowed = new Set([...(butler.allowedMissingKeys || [])]);
  const baseline = readJson(BASELINE, null);
  let keys = Object.keys(cfg);
  if (!baseline || !Array.isArray(baseline.configKeys)) {
    ctx.raw.baselineInit = true;
    check('config-keys', 'config 顶层键快照', 'OK', `首次建立基线（${keys.length} 键）`);
  } else {
    const missing = baseline.configKeys.filter(k => !(k in cfg) && !allowed.has(k));
    let restored = false;
    if (missing.length) {
      if (!DRY) {
        // 从最近一份合法备份里只补缺失键；读全量→改局部→整体写回，绝不按 schema 重建
        const baks = fs.readdirSync(ROOT)
          .filter(f => /^config\.json\.bak-/.test(f))
          .map(f => ({ f, m: fs.statSync(path.join(ROOT, f)).mtimeMs }))
          .sort((a, b) => b.m - a.m);
        for (const { f } of baks) {
          const old = readJson(path.join(ROOT, f));
          if (!old || !missing.every(k => k in old) || Object.keys(old).length < keys.length) continue;
          const backup = backupFile(CONFIG, 'configkeys');
          const cur = readJson(CONFIG);
          const out = { ...cur };
          for (const k of missing) out[k] = old[k];
          writeJson(CONFIG, out);
          const back = readJson(CONFIG);
          if (back && missing.every(k => k in back)) {
            heal('补回 config 顶层键', `${missing.join(', ')}（取自 ${f}，只补不覆盖）`, { backup });
            restored = true;
            // ⚠️ 治本（2026-11-11 复现）：补回成功后必须用「补回后的键集合」更新基线。
            // 旧实现沿用函数开头那份缺键快照，第一次自愈成功就把基线写成 27 键（少了
            // onebotProvider / onebot），于是这两个键下次再丢时既不报警也不补回 ——
            // 管家自愈一次之后自废。实测注入可复现，见案例 20261111-butler-misc-autopilot。
            keys = Object.keys(back);
          }
          break;
        }
      }
      if (!restored) {
        need('config-keys-missing', `config 缺顶层键：${missing.join(', ')}`,
          '切换开关/策略的配置面丢失，代码会静默回落到默认值',
          DRY ? 'dry-run 未执行；正式跑一次即自动补' : '没找到含全部缺失键的合法备份，需人工核对备份',
          'ls config.json.bak-*', 'P1');
      }
    }
    // 用最终磁盘状态重算：报告不能一边写「已自动补回」一边写「仍缺失 2」。
    const finalCfg = readJson(CONFIG) || cfg;
    const stillMissing = baseline.configKeys.filter(k => !(k in finalCfg) && !allowed.has(k));
    const added = Object.keys(finalCfg).filter(k => !baseline.configKeys.includes(k));
    if (added.length) ctx.notes.push(`config 新增顶层键 ${added.join(', ')}（正常演进，已并入基线）`);
    check('config-keys', 'config 顶层键快照', stillMissing.length ? 'WARN' : 'OK',
      `${keys.length} 键 · 缺失 ${stillMissing.length}${restored ? '（已自动补回）' : ''} · 新增 ${added.length}`);
  }
  return { baseline, keys };
}

// ── L1：外部资产（ffmpeg / 归档）───────────────────────────────────────────
function inspectAssets() {
  const video = ctx.raw.doctor?.video || {};
  const exe = video.path && fs.existsSync(video.path) ? video.path : path.join(ROOT, '.bin', 'ffmpeg.exe');
  const exists = fs.existsSync(exe);
  let digest = null, size = exists ? fs.statSync(exe).size : 0;
  if (exists) { try { digest = sha256(exe); } catch {} }
  ctx.raw.ffmpeg = { exists, size, sha256: digest, version: video.version || null };

  const archives = fs.existsSync(path.join(ROOT, '.archives'))
    ? fs.readdirSync(path.join(ROOT, '.archives')).filter(f => /^ffmpeg-.*\.zip$/i.test(f)) : [];
  if (!archives.length) {
    need('archive-missing', 'ffmpeg 归档 zip 不在 .archives/',
      'ffmpeg 丢了就没有本地可回滚副本，只能重新外网下载',
      '把 .bin/ffmpeg.exe 重新压一份归档（外部资产，管家不主动造）', 'ls .archives', 'P2');
  }
  check('assets', '外部二进制与归档', exists && archives.length ? 'OK' : 'WARN',
    `ffmpeg ${exists ? `${mb(size)} · sha ${String(digest).slice(0, 12)}…` : '缺失'} · 归档 ${archives.length} 份`);
  return { digest, size, exists, archives };
}

// ── L1：桥与守护（仅手动全量；--auto 时自己就是被桥拉起的，探测必然误报）────
async function inspectBridge(cfg) {
  if (AUTO) { check('bridge', '桥与守护进程', 'SKIP', '启动轻量模式跳过（桥此刻刚拉起管家）'); return; }
  const daemon = run('scripts/bridge-daemon.mjs', ['--status'], 15_000);
  const daemonAlive = /守护运行中/.test(daemon.stdout || '');
  const port = cfg.consolePort || 3100;
  let token = cfg.consoleToken || '';
  if (!token) { try { token = fs.readFileSync(path.join(STATE, 'console-token'), 'utf8').trim(); } catch {} }
  let httpOk = false, httpDetail = '';
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, {
      headers: token ? { 'x-console-token': token } : {},
      signal: AbortSignal.timeout(4000),
    });
    httpOk = res.ok;
    httpDetail = `HTTP ${res.status}`;
  } catch (e) { httpDetail = e.name === 'TimeoutError' ? '超时 4s' : String(e.message).slice(0, 100); }
  ctx.raw.bridge = { daemonAlive, httpOk, httpDetail, daemonOutput: String(daemon.stdout || '').trim().slice(0, 160) };
  if (!httpOk || !daemonAlive) {
    need('bridge-down', '桥或常驻守护不在线', 'QQ 消息收发会中断',
      '先看守护状态；管家刻意不自动重启——bridge-daemon 自带自愈循环，双拉起源会抢 3100 端口',
      'node scripts/bridge-daemon.mjs --status', 'P0');
  }
  check('bridge', '桥与守护进程', httpOk && daemonAlive ? 'OK' : 'WARN',
    `3100 ${httpDetail} · 守护 ${daemonAlive ? '运行中' : '未运行'} · 不自动重启（守护已负责）`);
}

// ── L1：常驻守护心跳（2026-11-20）──────────────────────────────────────────
// 补的盲区：inspectBridge 只看「桥本体在不在」，但 dsh-guard / config-guard /
// wake-guard / watchdog 这些守护「自己死了没人报」。读各自 .lock 的 PID 判活，
// 纯只读、不重启。死守护进 L3 待拍板（管家刻意不自动拉起——避免双拉起源抢端口）。
// 轻量 --auto 也跑：判活只读 PID，桥刚拉起管家不会误报（不像 inspectBridge 探测自己）。
function inspectHeartbeats() {
  const audit = auditHeartbeats();
  ctx.raw.heartbeat = audit;
  const detail = describeHeartbeat(audit);
  check('heartbeat', '守护心跳', audit.allAlive ? 'OK' : 'WARN', detail);
  if (audit.deadIds.length) {
    const deadLabels = audit.items.filter((x) => !x.alive).map((x) => `${x.label}(${x.id})`).join('、');
    need('guard-dead', '常驻守护已死', '对应自愈/补投/端口兜底会静默失效（无人拉起）',
      `守护各自有自愈循环但自己死了没人管。确认是计划内停止还是崩溃；管家刻意不自动拉起——` +
      `重启要走 ops 统一入口，避免双拉起源抢 3100 端口。心跳明细：${detail}`,
      '先 `node scripts/ops.mjs status` 看全局，再按死掉的守护手工重启', 'P1');
  }
  if (audit.suspects.length) {
    need('guard-pid-reuse', '守护 PID 疑似复用', '命令行与锁文件记录的守护不符，判活可能失真',
      `可疑守护：${audit.suspects.join('、')}。人工核对 ` + '`node src/heartbeat-lib.js`', 'node scripts/ops.mjs status', 'P2');
  }
}


// ── L1：磁盘体量（只报告，绝不删 tmp）──────────────────────────────────────
function inspectDisk(butler) {
  const dirs = { tmp: path.join(ROOT, 'tmp'), state: STATE, archives: path.join(ROOT, '.archives') };
  const sizes = {};
  for (const [k, p] of Object.entries(dirs)) sizes[k] = dirSize(p);
  ctx.raw.disk = sizes;
  const warn = [];
  if (sizes.tmp / 1048576 > butler.tmpWarnMB) warn.push(`tmp ${mb(sizes.tmp)} 超过 ${butler.tmpWarnMB}MB`);
  if (sizes.state / 1048576 > butler.stateWarnMB) warn.push(`state ${mb(sizes.state)} 超过 ${butler.stateWarnMB}MB`);
  for (const w of warn) ctx.notes.push(`体量提醒：${w}（管家不删 tmp，里面有用户资料）`);
  check('disk', '目录体量', warn.length ? 'WARN' : 'OK',
    `tmp ${mb(sizes.tmp)} · state ${mb(sizes.state)} · .archives ${mb(sizes.archives)} · 只报告不清理`);
}

// ── L1：冗余待查（只读清单；按天补扫一次）─────────────────────────────────
// 「造出来用得少的东西」不靠人记：扫描器把证据（引用/日志/命中次数）写进清单，
// 管家只读结论并提示。管家不删任何被扫文件，删除永远由人在控制台决定。
function inspectRedundancy() {
  const file = path.join(STATE, 'redundancy-queue.json');
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'redundancy-scan.mjs'), '--if-due'], {
      cwd: ROOT, timeout: 120000, stdio: 'ignore', windowsHide: true,
    });
  } catch { /* 扫不动不影响其它巡检 */ }
  const q = readJson(file);
  if (!q || !q.summary) {
    check('redundancy', '冗余待查', 'WARN', '还没生成清单（node scripts/redundancy-scan.mjs）');
    return;
  }
  const s = q.summary;
  const ageH = q.generatedAt ? (Date.now() - Date.parse(q.generatedAt)) / 3600000 : null;
  const stale = ageH !== null && ageH > DEFAULTS.redundancyStaleHours;
  const mbUsed = Math.round(((s.bytes || 0) / 1048576) * 10) / 10;
  check('redundancy', '冗余待查', stale || s.candidate > 0 ? 'WARN' : 'OK',
    `待查 ${s.candidate || 0} 项 / ${mbUsed}MB${stale ? `（清单已 ${Math.round(ageH)} 小时未更新）` : ''} · 只列清单不删文件`);
  if (s.candidate > 0) ctx.notes.push(`冗余待查 ${s.candidate} 项（${mbUsed}MB）：控制台「冗余待查」页签可逐条保留/忽略`);
}

// ── L2：只清理管家自己生成的运行留痕 ──────────────────────────────────────
function pruneRuns(keep) {
  if (!fs.existsSync(RUNS)) return;
  const files = fs.readdirSync(RUNS).filter(f => f.endsWith('.json'))
    .map(f => ({ f, m: fs.statSync(path.join(RUNS, f)).mtimeMs }))
    .sort((a, b) => a.m - b.m);
  const excess = files.slice(0, Math.max(0, files.length - keep));
  if (!excess.length) { check('runs', '管家留痕', 'OK', `${files.length} 份（上限 ${keep}）`); return; }
  if (DRY) { ctx.notes.push(`[dry-run] 有 ${excess.length} 份过期留痕可清理`); return; }
  let n = 0;
  for (const { f } of excess.slice(0, 10)) { // 单批最多 10 个，逐批校验
    try { fs.unlinkSync(path.join(RUNS, f)); n++; } catch {}
  }
  heal('清管家留痕', `删除 ${n} 份过期 runs/*.json（保留最近 ${keep} 份）`);
  check('runs', '管家留痕', 'OK', `${files.length} → ${files.length - n} 份`);
}

// ── 自愈后复审：撤下「巡检时确实有问题、但本轮已被自己修好」的假告警 ────────
// 典型病例：L1 审计先发现 config.json::onebotProvider 符号没了，L2 随后把顶层键补回来；
// 若不做这一步，报告里会同时出现「已自愈」和「仍待拍板」两条自相矛盾的话。
function revalidateL3AfterHeal() {
  const keyed = ctx.l3.filter(x => x.anchorKey);
  if (!keyed.length) return;
  const lib = runAudit().lib;
  if (!lib) return; // 复审失败就保守保留原告警，不擅自撤
  const stillBad = new Set(badAnchors(lib).map(b => `${b.id}||${b.anchor}`));
  const before = ctx.l3.length;
  ctx.l3 = ctx.l3.filter(x => !x.anchorKey || stillBad.has(x.anchorKey));
  const removed = before - ctx.l3.length;
  if (removed) {
    ctx.notes.push(`自愈后复审：${removed} 条锚点告警已恢复，从待拍板中撤下`);
    check('l3-revalidate', '自愈后复审', 'OK', `撤下 ${removed} 条已恢复的告警，报告不再自相矛盾`);
  }
}

// ── L3 → 对外通知：已搬到 scripts/butler-notify.mjs（QQ 兜底 + 桌面弹窗两条通道，各有 24h 账本）

// ── 报告 ──────────────────────────────────────────────────────────────────
function buildMarkdown(result, butler) {
  const { summary, checks, healed, l3 } = result;
  const fresh = l3.filter(x => !x.known);
  const known = l3.filter(x => x.known);
  const lines = [];
  lines.push(`# 管家巡检 · ${human()}`);
  lines.push('');
  const head = fresh.length
    ? `⚠️ **${fresh.length} 项等你拍板**` : '✅ **没有新的待拍板事项**';
  lines.push(`${head} ｜ 已自动处理 ${healed.length} 项 ｜ ${summary.checks} 项巡检 ｜ 耗时 ${(result.durationMs / 1000).toFixed(1)}s ｜ 模式 ${result.mode}${result.dryRun ? '（dry-run）' : ''}`);
  lines.push('');
  const triggerLabel = { startup: '桥启动', portalign: 'DSH 端口对齐', manual: '手动 / 控制台' }[result.trigger] || result.trigger;
  const trig = result.summary.triggerCounts || {};
  lines.push(`> 触发：${triggerLabel}（事件驱动，不建定时任务、不常驻）。本管家三个触发点累计：启动 ${trig.startup || 0} / 端口对齐 ${trig.portalign || 0} / 手动 ${trig.manual || 0}。`);
  lines.push('');
  const renderList = (arr) => arr.forEach((x, i) => {
    lines.push(`${i + 1}. **${x.watch ? '[观测] ' : ''}${x.title}**`);
    lines.push(`   - 影响：${x.impact}`);
    lines.push(`   - 建议：${x.suggestion}`);
    if (x.command) lines.push(`   - 命令：\`${x.command}\``);
  });
  if (fresh.length) {
    lines.push('## 待你拍板（只报告，不动手）');
    lines.push('');
    renderList(fresh);
    lines.push('');
  }
  if (known.length) {
    lines.push('## 已知暂缓（你已拍过板，列出来备查，不重复催）');
    lines.push('');
    renderList(known);
    lines.push('');
  }
  const watchRows = Array.isArray(result.raw?.watch) ? result.raw.watch : [];
  if (watchRows.length) {
    lines.push('## 观测中（每轮自动求值，异常会进上面的待拍板）');
    lines.push('');
    lines.push('| 观测项 | 状态 | 说明 | 期限 |');
    lines.push('|---|---|---|---|');
    for (const w of watchRows) {
      lines.push(`| ${w.title} | ${w.state} | ${String(w.detail || '').replace(/\|/g, '／').slice(0, 160)} | ${w.expireAt || '不自动到期'} |`);
    }
    lines.push('');
    lines.push('> 登记：`node scripts/butler.mjs --watch-add \'{"id":"…","title":"…","check":{…}}\'`｜查看：`--watch-list`｜移除：`--watch-remove <id>`');
    lines.push('');
  }
  if (healed.length) {
    lines.push('## 已自动处理（改前备份、改后复审）');
    lines.push('');
    for (const h of healed) lines.push(`- ${h.action}：${h.detail}${h.backup ? `（备份 ${h.backup}）` : ''}`);
    lines.push('');
  }
  lines.push('## 巡检明细');
  lines.push('');
  lines.push('| 项 | 状态 | 说明 |');
  lines.push('|---|---|---|');
  for (const c of checks) lines.push(`| ${c.title} | ${c.state} | ${String(c.detail).replace(/\|/g, '／').slice(0, 220)} |`);
  lines.push('');
  lines.push('## 管家刻意不自动做的事');
  lines.push('');
  lines.push('- **不重建 kb 索引**：`rebuild-kb-index.mjs --apply` 会抹掉手工维护的 symptom / anchors / regression。');
  lines.push('- **不重启桥 / DSH**：`bridge-daemon.mjs` 的存活由 `check-daemon-host.mjs`（watchdog 每 5 分钟）确保，管家再拉一次会形成双拉起源抢 3100 端口。');
  lines.push('- **不删 tmp 下任何文件**：里面有 GPT-SoVITS 唱歌训练脚本与素材；只报告体量。');
  lines.push('- **不动模型链 / 人设 / 角色卡 / .archives / 外部下载**：一律归入待拍板。');
  lines.push(`- **QQ 兜底**：${butler.qqNotifyP0 ? '已开启，仅 P0 级且 24h 去重后才推一条' : '默认关闭（会话 + 控制台为主，不打扰、不污染小吉记忆）'}。`);
  lines.push('');
  if (ctx.notes.length) {
    lines.push('## 备注');
    lines.push('');
    for (const n of ctx.notes.slice(0, 20)) lines.push(`- ${n}`);
    lines.push('');
  }
  lines.push('---');
  lines.push('');
  lines.push('机读：`state/butler/latest.json` ｜ 历史留痕：`state/butler/runs/` ｜ 控制台：「运行总览 → 管家」。');
  lines.push('');
  return lines.join('\n');
}

// ── 主流程 ────────────────────────────────────────────────────────────────
async function main() {
  // 清单增删查是纯台账操作，不巡检、不抢锁，先于一切跑掉。
  if (watchCli()) return;
  if (!acquireLock()) {
    const skipped = {
      ok: true, skipped: true, at: iso(), mode: AUTO ? 'auto' : 'full',
      reason: '已有管家巡检在跑，本次跳过（避免并发写 config / kb 索引 / 报告）',
      lock: 'state/butler/lock.json',
    };
    if (AS_JSON) console.log(JSON.stringify(skipped));
    else console.log(`[butler] ${skipped.reason}`);
    return; // 刻意不覆盖 latest.*：上一次的完整报告继续有效
  }
  try { await runButler(); } finally { releaseLock(); }
}

async function runButler() {
  fs.mkdirSync(RUNS, { recursive: true });
  // 拿锁之后才自增触发点计数（与写 config / kb 索引 / 报告共用同一把锁，不会被并发写丢）。
  const triggerCounts = bumpTrigger(TRIGGER);
  const cfg = readJson(CONFIG);
  if (!cfg) {
    const fatal = 'config.json 解析失败：管家不做任何写入，先人工修复配置';
    fs.writeFileSync(LATEST_MD, `# 管家巡检 · ${human()}\n\n❌ ${fatal}\n`, 'utf8');
    writeJson(LATEST_JSON, { ok: false, at: iso(), fatal: true, error: fatal, l3: [] });
    console.error(fatal);
    process.exitCode = 1;
    return;
  }
  const butler = { ...DEFAULTS, ...(cfg.butler || {}) };
  ctx.knownL3Ids = new Set(butler.knownL3Ids || []);

  // 每一段独立兜底：单项炸了不影响其它巡检，也不会中断报告落盘。
  const steps = [
    ['doctor', () => inspectDoctor()],
    ['regression', () => inspectRegression()],
    ['kb', () => inspectKb()],
    ['disk', () => inspectDisk(butler)],
    ['redundancy', () => inspectRedundancy()],
    ['bridge', () => inspectBridge(cfg)],
    ['heartbeat', () => inspectHeartbeats()],
    ['delivery', () => inspectDelivery()],
    ['watchlist', () => inspectWatchlist(ctx)],
    ['slowtests', () => inspectSlowTests()],
    ['oracle-drift', () => inspectOracleDrift()],
  ];
  for (const [name, fn] of steps) {
    try { await fn(); } catch (e) {
      check(name, name, 'ERROR', `巡检段异常：${e?.message ?? e}`.slice(0, 200));
      need(`${name}-crash`, `${name} 巡检段抛异常`, '该项结果缺失', '看 state/butler/runs 里的 stack，必要时手工跑对应脚本', 'node scripts/butler.mjs --dry-run', 'P2');
    }
  }

  let keyInfo = { baseline: null, keys: Object.keys(cfg) };
  try { keyInfo = inspectConfigKeys(readJson(CONFIG) || cfg, butler); } catch (e) {
    check('config-keys', 'config 顶层键快照', 'ERROR', String(e?.message ?? e).slice(0, 200));
  }
  let assets = { digest: null, size: 0, exists: false, archives: [] };
  try { assets = inspectAssets(); } catch (e) {
    check('assets', '外部二进制与归档', 'ERROR', String(e?.message ?? e).slice(0, 200));
  }
  try { pruneRuns(butler.runsKeep); } catch (e) { check('runs', '管家留痕', 'ERROR', String(e?.message ?? e).slice(0, 200)); }

  // 基线：config 键集合 + ffmpeg 指纹。首次建立；后续键演进自动并入；指纹变化留备注但自动更新。
  try {
    const prev = keyInfo.baseline || readJson(BASELINE);
    const next = {
      createdAt: prev?.createdAt || iso(),
      updatedAt: iso(),
      configKeys: keyInfo.keys,
      ffmpeg: { sha256: assets.digest, sizeBytes: assets.size, exists: assets.exists },
    };
    if (prev?.ffmpeg?.sha256 && assets.digest && prev.ffmpeg.sha256 !== assets.digest) {
      ctx.notes.push(`ffmpeg 指纹变了：${String(prev.ffmpeg.sha256).slice(0, 12)}… → ${String(assets.digest).slice(0, 12)}…（版本升级或被替换，已更新基线）`);
      check('ffmpeg-fingerprint', 'ffmpeg 指纹', 'WARN', '与上次基线不同，已更新；请确认是有意升级');
    } else if (assets.exists) {
      check('ffmpeg-fingerprint', 'ffmpeg 指纹', 'OK', `与基线一致 ${String(assets.digest).slice(0, 12)}…`);
    }
    if (!DRY) writeJson(BASELINE, next);
  } catch (e) { check('baseline', '基线维护', 'ERROR', String(e?.message ?? e).slice(0, 200)); }

  revalidateL3AfterHeal();
  const notify = createButlerNotify({
    pendingPath: NOTIFY_PENDING, sentPath: NOTIFY_SENT, desktopSentPath: NOTIFY_DESKTOP_SENT,
    toastScript: TOAST_SCRIPT, readJson, writeJson, iso, dryRun: DRY,
  }).prepareNotification(butler, ctx.l3);
  const freshCount = ctx.l3.filter(x => !x.known).length;
  const result = {
    ok: freshCount === 0 && !ctx.checks.some(c => c.state === 'ERROR'),
    at: iso(), mode: ctx.mode, trigger: TRIGGER, dryRun: DRY,
    durationMs: Date.now() - START,
    summary: {
      checks: ctx.checks.length,
      ok: ctx.checks.filter(c => c.state === 'OK').length,
      warn: ctx.checks.filter(c => c.state === 'WARN').length,
      error: ctx.checks.filter(c => c.state === 'ERROR').length,
      healed: ctx.healed.length,
      l3: ctx.l3.length,
      l3Fresh: freshCount,
      l3Known: ctx.l3.length - freshCount,
      triggerCounts,
    },
    checks: ctx.checks, healed: ctx.healed, l3: ctx.l3, notes: ctx.notes,
    notify, raw: ctx.raw,
    artifacts: {
      latestMd: 'state/butler/latest.md',
      latestJson: 'state/butler/latest.json',
      runsDir: 'state/butler/runs/',
    },
  };

  try {
    writeJson(LATEST_JSON, result);
    fs.writeFileSync(LATEST_MD, buildMarkdown(result, butler), 'utf8');
    writeJson(path.join(RUNS, `${stamp()}.json`), result);
  } catch (e) {
    console.error('报告落盘失败：', e?.message ?? e);
    process.exitCode = 1;
  }

  if (AS_JSON) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[butler] ${result.ok ? '✅ 无新待办' : `⚠️ ${result.summary.l3Fresh} 项待拍板`} · ${result.summary.checks} 项巡检 · 自愈 ${result.summary.healed} 项 · 已知暂缓 ${result.summary.l3Known} 项 · ${(result.durationMs / 1000).toFixed(1)}s`);
    for (const x of result.l3.filter(y => !y.known).slice(0, 5)) console.log(`  [L3] ${x.title} → ${x.impact}`);
    for (const h of result.healed) console.log(`  [自愈] ${h.action}：${h.detail}`);
    console.log(`  明细：state/butler/latest.md`);
  }
}

main().catch(e => { console.error('[butler] 致命错误：', e); process.exitCode = 1; });
