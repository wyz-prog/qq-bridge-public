#!/usr/bin/env node
/**
 * arch-gate.mjs —— 架构体检「棘轮门禁」（只读，不改源码、不接 pre-commit）
 *
 * 作用：把 arch_guard 的体检结果存成基线，之后每次只比「有没有变坏」。
 *      - 分数只许升不许降
 *      - 上帝文件 / 巨型文件不许新增
 *      - 同名重复不许新增或变多
 *      - bridge.js 行数硬上限（默认取首次运行时的行数，只许减不许增）
 *
 * 已知误报口径（重要）：
 *   arch_guard 的「疑似死代码」维度对本项目不可信——它是入口驱动 + 动态 import
 *   + scripts/*.mjs 当入口，静态引用图覆盖不到，34 条几乎全是误报
 *   （实测 task-queue.js 是真没接线，其余多为动态加载/脚本入口）。
 *   所以本门禁把「死代码」只作参考输出，不参与判定。
 *   真查死入口已由 scripts/skeleton-gate.mjs（2026-12-28）接管：入口图 + 孤儿棘轮基线，
 *   不再走 arch_guard 那套启发式死码（它对本项目的误报率实测不可用，见上）。
 *
 * 用法（在 /srv/qq-bridge 下）：
 *   node scripts/arch-gate.mjs             # 日常检查，退出码 0 绿 / 1 红 / 2 工具错
 *   node scripts/arch-gate.mjs --json      # 机器可读
 *   node scripts/arch-gate.mjs --update    # 确认改善后抬高基线（棘轮只往一个方向拨）
 *   node scripts/arch-gate.mjs --bridge-max=42000   # 临时指定 bridge.js 上限（用于自测）
 *   node scripts/arch-gate.mjs --committed          # 只量 HEAD 里的 bridge.js，忽略别人未提交的改动
 *   node scripts/arch-gate.mjs --record             # 顺手把这一条追加进 .task-state/arch-gate.jsonl（utf8，5 分钟内去重）
 *   node scripts/arch-gate.mjs --guard=<path>       # 指定 arch_guard.mjs 路径
 *   node scripts/arch-gate.mjs --no-growth          # 跳过「bridge 相对上一提交不得净增」判据
 *   node scripts/arch-gate.mjs --prev-ref=HEAD~3    # 净增判据的对比基准（默认 HEAD~1，CI 需 fetch-depth≥2）
 *
 * 「净增判据」的由来（2026-12-14）：
 *   上限式门禁只判「≤ 上限」，搬出后腾出的空档内可以随便加行（实测空档 185 行，
 *   并行线 3fc13bb 的 +12 行就从这个缝进来了）。社区成熟做法是 baseline 只能变好
 *   （biome-seatbelt / cqs-audit / ratchet policy：today's baseline cannot get worse），
 *   所以这里再加一条不依赖基线文件的判据：HEAD 的 bridge 行数 ≤ HEAD~1，涨即红。
 *   确实需要净增的提交，在提交信息里写 ARCH-GROWTH-OK: 理由，脚本会只记提示并回显理由。
 *
 * 基线文件：scripts/arch-baseline.json（首次运行自动生成，建议纳入版本库）
 */

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isForwardShim } from './lib/forward-shim.mjs';
import { importsBridgeMain } from './lib/bridge-source.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BASELINE = path.join(HERE, 'arch-baseline.json');
const SRC = path.join(ROOT, 'src');
const BRIDGE = path.join(SRC, 'bridge.js');

const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return dflt;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const OPT = {
  json: !!flag('json', false),
  jsonl: !!flag('jsonl', false), // 单行 JSON，给日志采集/定时任务用（一行一条，可直接 append）
  update: !!flag('update', false),
  bridgeMax: flag('bridge-max', null),
  guard: flag('guard', null),
  // 只量「已提交」的 bridge.js（git show HEAD:src/bridge.js），忽略工作树里别人没提交的改动。
  // 存在的理由见 docs/adr/0008：一个仓库被两个 agent 同时改时，谁的 verify 都不该替对方记账。
  committed: !!flag('committed', false),
  // bridge 相对上一提交不得净增（社区 ratchet 口径，见文件头）。默认开。
  noGrowth: !!flag('no-growth', false),
  prevRef: flag('prev-ref', 'HEAD~1'),
  prevLines: flag('prev-lines', null), // 自测用：直接给对比基准行数，读不到 git 历史时也能验判据
  // 由 node 自己把这一条 JSONL 追加进 .task-state/arch-gate.jsonl（2026-12-27）。
  // 为什么不用批处理重定向：旧写法 scripts\arch-gate-daily.cmd 用 `for /f` 抓 node 的 stdout，
  // cmd 按控制台代码页（简体中文 = 936/GBK）解码 UTF-8，25 条记录里 20 条中文变成 U+FFFD 乱码，
  // 「评分掉了 65→64」读回来是「评分掉�?65�?4」——历史行不可逆，从这里起改成 node 直接写盘。
  record: !!flag('record', false),
};

const RECORD_FILE = '.task-state/arch-gate.jsonl';
const RECORD_DEDUPE_MS = 5 * 60 * 1000;

// 同一 mode 5 分钟内已落过一条就不再写：12-20~12-26 每天两条、间隔 3~13 秒，
// 原因是 Windows 计划任务 qq-bridge-arch-gate 与 unified-watchdog-supervisor 的 arch-gate 条目
// 都在 21:40 点同一条批处理（重复的那条已在 supervisor 里删掉，这里留一道防线防再被双挂）。
function appendRecord(payload) {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', RECORD_FILE);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      // 只读尾部 4KB（审查 a5a82c7 建议）：账本按天增长，整读会把几百 KB 全读进内存只为取最后 3 行。
      const fd = fs.openSync(file, 'r');
      let raw = '';
      try {
        const size = fs.fstatSync(fd).size;
        const len = Math.min(size, 4096);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        raw = buf.toString('utf8');
        // 审查 dbd2c19（低）：size 超过读取窗时，开头那行是被截断的半条，先丢到第一个换行之后，
        // 否则它会被当成一条坏 JSON（现在靠 try/catch continue 兜着，但那是运气不是正确）。
        if (size > len) {
          const nl = raw.indexOf('\n');
          raw = nl >= 0 ? raw.slice(nl + 1) : '';
        }
      } finally { fs.closeSync(fd); }
      const tail = raw.trim().split(/\r?\n/).slice(-3);
      for (const line of tail) {
        let prev = null;
        try { prev = JSON.parse(line); } catch { continue; }
        if (prev?.mode !== payload.mode) continue;
        const gap = Math.abs(Date.parse(prev.at) - Date.parse(payload.at));
        if (Number.isFinite(gap) && gap < RECORD_DEDUPE_MS) {
          console.error(`[arch-gate] 5 分钟内已有 ${prev.mode} 记录（${prev.at}），本次不重复写入`);
          return false;
        }
      }
    }
    fs.appendFileSync(file, `${JSON.stringify(payload)}\n`, 'utf8');
    console.error(`[arch-gate] 已记录 ${RECORD_FILE}（pass=${payload.pass} score=${payload.score}）`);
    return true;
  } catch (e) {
    console.error(`[arch-gate] 记录失败：${e.message}`);
    return false;
  }
}

// 仓库内归档副本优先：门禁必须"换台机器也能跑"。
// 2026-12-11 CI 第一次真跑就红在这里——旧顺序只看本机两个个人目录，ubuntu runner 上一个都不存在。
const VENDORED_GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor', 'arch-guard.mjs');

const GUARD_CANDIDATES = [
  OPT.guard,
  process.env.ARCH_GUARD,
  VENDORED_GUARD,
  '/home/user/.workbuddy/skills/jimu-jiagou/scripts/arch_guard.mjs',
  'D:/agent-data/.workbuddy/skills/jimu-jiagou/scripts/arch_guard.mjs',
].filter(Boolean);

const emit = (obj) => console.log(OPT.jsonl ? JSON.stringify(obj) : JSON.stringify(obj, null, 2));

function die(msg, code = 2) {
  console.error(`[arch-gate] ${msg}`);
  process.exit(code);
}

function findGuard() {
  for (const p of GUARD_CANDIDATES) if (fs.existsSync(p)) return p;
  die(`找不到 arch_guard.mjs，试过：\n  ${GUARD_CANDIDATES.join('\n  ')}\n用 --guard=<path> 指定。`);
}

// --committed 要量的是"这个提交"，但守卫只接受一个目录、永远读工作树。
// 于是别人没提交的几个新文件会把同名重复、巨型文件数量一起顶上去，判据红在跟你无关的活上。
// 2026-12-11 实测：干净 HEAD 检出跑 57 分没变坏，同一份 HEAD 在主工作区却红三行
//（bigrams 8→9、新增 jaccard 组、readLedger 4→5），来源是别处会话未跟踪的 8 个 src 文件。
// 修法：--committed 时把 HEAD 的 src 导到一个临时目录，让守卫去量那份。
function materializeHeadSrc() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-arch-head-'));
  const arch = spawnSync(GIT_BIN, ['archive', '--format=tar', 'HEAD', 'src'], { cwd: ROOT, maxBuffer: 512 * 1024 * 1024, windowsHide: true });
  if (arch.status !== 0) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return null; // 导不出来就退回工作树，并在结论里标明
  }
  const untar = spawnSync('tar', ['-x', '-C', tmp], { input: arch.stdout, maxBuffer: 512 * 1024 * 1024 });
  if (untar.status !== 0) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return null;
  }
  return tmp;
}

function runGuard(guard, target = SRC) {
  const r = spawnSync(process.execPath, [guard, target, '--json'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 180000,
  });
  if (r.error) die(`调用 arch_guard 失败：${r.error.message}`);
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const a = out.indexOf('{');
  const b = out.lastIndexOf('}');
  if (a === -1 || b === -1) die(`arch_guard 输出不是 JSON：${out.slice(0, 300)}`);
  try {
    return JSON.parse(out.slice(a, b + 1));
  } catch (e) {
    die(`arch_guard JSON 解析失败：${e.message}`);
  }
}

const pickKey = (s) => s.split(' ——')[0].split('：').slice(1).join('：').trim();

// 2026-12-20：src 顶层与子域同名不算「重复实现」，得先看是不是转发垫片。
// 起因为插件搬迁：外部插件（dsh-world）写死了旧路径 import，搬进子域后必须在旧路径留一行
// `export * from './子域/同名文件.js'`，否则插件整块不加载。这种文件没有实现、只有一行转发，
// 判成「两份各写各的」会让搬迁被迫放弃兼容层。判据：去掉注释与空行后有效代码 ≤2 行且含转发语句。
const isShimDup = (s) => {
  const m = s.match(/^重复实现（同名文件 [^）]+）：(.+)$/);
  if (!m) return false;
  const paths = m[1].split('｜').map((x) => x.trim()).filter(Boolean);
  // 有一份是纯转发垫片，这一组就不算「两份各写各的」——垫片本身没有实现。
  // 判定复用 scripts/lib/forward-shim.mjs（与 check-placement 同一口径）。
  // arch_guard 报的路径相对它扫的根（SRC=src/），不是仓库根，所以先落到 SRC 上再判。
  return paths.length > 1 && paths.some((p) => isForwardShim(path.isAbsolute(p) ? p : path.resolve(SRC, p)));
};

function measure(raw) {
  let shimDup = [];
  const god = (raw.P0 || []).filter((s) => s.startsWith('上帝文件')).map(pickKey).sort();
  const giant = (raw.P1 || []).filter((s) => s.startsWith('巨型文件')).map(pickKey).sort();
  const otherP0 = (raw.P0 || []).filter((s) => !s.startsWith('上帝文件'));
  const otherP1 = (raw.P1 || []).filter((s) => !s.startsWith('巨型文件') && !isShimDup(s));
  shimDup = (raw.P1 || []).filter((s) => !s.startsWith('巨型文件') && isShimDup(s));

  const dup = {};
  for (const s of raw.P2 || []) {
    const m = s.match(/同名函数\s+(\S+)\s+定义了\s+(\d+)\s+处/);
    if (m) dup[m[1]] = Number(m[2]);
  }

  const dead = [];
  for (const s of raw.P2 || []) {
    const m = s.match(/^疑似死代码：(.+?)（(\d+)\s*行/);
    if (m) dead.push({ name: m[1], lines: Number(m[2]) });
  }

  const wt = fs.readFileSync(BRIDGE, 'utf8');
  const src = (OPT.committed || OPT.update) ? headBridge() : { text: wt, from: 'worktree', fell: false };
  const bridgeLines = src.text.split('\n').length;
  const bridgeSha = crypto.createHash('sha256').update(src.text).digest('hex').slice(0, 12);
  const bridgeMtime = OPT.committed ? null : fs.statSync(BRIDGE).mtime.toISOString();
  // 只做提示，不参与判定：工作树比 HEAD 多出来的行，是别人还没提交的活。
  const worktreeExtra = src.from === 'HEAD' ? wt.split('\n').length - bridgeLines : 0;

  return {
    score: raw.score,
    verdict: raw.verdict,
    files: raw.files,
    totalLines: raw.totalLines,
    god, giant, otherP0, otherP1,
    shimDup,
    dup: Object.fromEntries(Object.entries(dup).sort()),
    dead,
    bridgeLines, bridgeSha, bridgeMtime,
    bridgeFrom: src.from,
    bridgeFallback: src.fell,
    worktreeExtra,
  };
}

/** 取 HEAD 里的 bridge.js。取不到（新仓库/未提交过/无 git）就退回工作树并标记，绝不因此判红。 */
function headBridge() {
  const r = spawnSync(GIT_BIN, ['show', 'HEAD:src/bridge.js'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const text = (r.stdout || '');
  if (r.status !== 0 || !text.trim()) {
    return { text: fs.readFileSync(BRIDGE, 'utf8'), from: 'worktree', fell: true };
  }
  return { text, from: 'HEAD', fell: false };
}

/** 取某提交里 bridge.js 的行数（与 measure 同口径：split('\n').length）。取不到返回 null。 */
function bridgeLinesAt(ref) {
  const r = spawnSync(GIT_BIN, ['show', `${ref}:src/bridge.js`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0 || !(r.stdout || '').trim()) return null;
  return r.stdout.split('\n').length;
}

/** 当前提交信息里的 ARCH-GROWTH-OK 免责声明（只认 HEAD 这一条提交）。 */
function growthAllowNote() {
  const r = spawnSync(GIT_BIN, ['log', '-1', '--format=%B'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  const m = /ARCH-GROWTH-OK[^\n]*/.exec(r.stdout || '');
  return m ? m[0].trim() : null;
}

// 分层单向检查：除 bridge.js 自己，任何 src 模块都不许 import bridge.js。
// 这是「拆出去又被拉回来」的唯一机械防线，绝对判据（0 容忍），不进基线。
function scanLayering() {
  const bad = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(m?js)$/.test(e.name)) continue;
      if (e.name === 'bridge.js' && path.dirname(p) === SRC) continue; // 主文件本身不算
      let txt = '';
      try { txt = fs.readFileSync(p, 'utf8'); } catch { continue; }
      txt.split('\n').forEach((line, i) => {
        // 2026-12-27：判据抽到 scripts/lib/bridge-source.mjs 的 importsBridgeMain()（单源，四处共用）。
        // 原来这条正则有两处毛病：①宽前缀把 `./reply/her-inject-bridge.js` 当成主文件（假红 2 处）；
        // ②只认 from，裸 `import './bridge.js'` 能整条绕过。现在四种写法全覆盖，负向验见同轮工作日志。
        if (importsBridgeMain(line)) {
          bad.push(`${path.relative(ROOT, p)}:${i + 1}`);
        }
      });
    }
  };
  if (fs.existsSync(SRC)) walk(SRC);
  return bad;
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE)) return null;
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch (e) { die(`基线文件读不了：${e.message}`); }
}

function saveBaseline(cur, prev) {
  const limitArg = OPT.bridgeMax !== null ? Number(OPT.bridgeMax) : null;
  // --bridge-max 只允许收紧，不允许借它抬高上限（2026-12-14）：
  // 历史上 3 次上限抬高全靠手改 json，其中一次是我为跟并行线让步抬的 +8。
  // 抬高只能显式手改 json 并在提交信息里写理由，脚本不提供静默抬高的通道。
  let bridgeLimit;
  if (Number.isFinite(limitArg)) {
    bridgeLimit = prev?.limits?.bridgeLines != null ? Math.min(limitArg, prev.limits.bridgeLines) : limitArg;
    if (prev?.limits?.bridgeLines != null && limitArg > prev.limits.bridgeLines) {
      console.warn(`[arch-gate] --bridge-max=${limitArg} 高于现有上限 ${prev.limits.bridgeLines}，已按收紧处理；要抬高请手改 arch-baseline.json 并写理由`);
    }
  } else {
    bridgeLimit = prev?.limits?.bridgeLines != null ? Math.min(prev.limits.bridgeLines, cur.bridgeLines) : cur.bridgeLines;
  }
  const doc = {
    note: 'arch-gate 基线：只许变好不许变坏。确认改善后跑 --update 抬高。',
    createdAt: prev?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    score: cur.score,
    files: cur.files,
    totalLines: cur.totalLines,
    bridgeLines: cur.bridgeLines,
    bridgeSha: cur.bridgeSha,
    bridgeMtime: cur.bridgeMtime,
    limits: { bridgeLines: bridgeLimit },
    god: cur.god,
    giant: cur.giant,
    dup: cur.dup,
    dead: cur.dead.map((d) => d.name),
  };
  fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
  fs.writeFileSync(BASELINE, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return doc;
}

// ── 主流程 ────────────────────────────────────────────────
if (!fs.existsSync(SRC)) die(`没有源码目录：${SRC}（请在 /srv/\qq-bridge 下运行）`);

const guard = findGuard();
let headDir = null;
// 2026-12-11 晚修：以前这里是 `OPT.committed && !OPT.update`，等于 **--update 永远量工作树**，
// 而 --committed 判定量 HEAD。于是别人未提交的文件会连"文件数/总行/同名重复组"一起写进基线，
// 紧接着自己就红（historyPath 4 处被记成"新增"，因为基线里记的是别人改过的工作树）。
// 现在 --update 也走 HEAD，写下的基线与判定口径一致。
// 2026-12-14 补：上面这条注释写了两天，代码一直没改（仍是只认 --committed），
// 于是 `--update` 在脏工作树上把别人的未提交行写成上限——实测一把：工作树 34 386、HEAD 34 277，
// --update 后上限被写成 34 386、score 从 73 掉到 72，紧接着所有人的 verify 一起假红。
// 两个 agent 共用一个仓库时这是必然触发的，不是偶发。--update 的语义是"锁住已提交状态"，必须量 HEAD。
if (OPT.committed || OPT.update) {
  headDir = materializeHeadSrc();
}
let cur;
try {
  cur = measure(runGuard(guard, headDir ? path.join(headDir, 'src') : SRC));
} finally {
  if (headDir) fs.rmSync(headDir, { recursive: true, force: true });
}
cur.graphFrom = headDir ? 'HEAD' : 'worktree';
const layer = scanLayering();
const prev = loadBaseline();

// 0.5) bridge 相对上一提交不得净增（不依赖基线文件，所以不受「上限余量」影响）
let growth = { skipped: '--no-growth 已关闭该判据' };
if (!OPT.noGrowth) {
  const prevLines = OPT.prevLines !== null ? Number(OPT.prevLines) : bridgeLinesAt(OPT.prevRef);
  const headLines = bridgeLinesAt('HEAD');
  if (prevLines == null || headLines == null) {
    growth = { skipped: `取不到 ${OPT.prevRef} 或 HEAD 的 bridge.js（浅克隆/首次提交？），跳过净增判据` };
  } else {
    growth = { ref: OPT.prevRef, prevLines, headLines, delta: headLines - prevLines, allow: growthAllowNote() };
  }
}
const growthFail = growth.delta > 0 && !growth.allow
  ? `bridge.js 相对 ${growth.ref} 净增 ${growth.delta} 行（${growth.prevLines}→${growth.headLines}）；新功能请写模块，或在本提交里从 bridge 搬出等量行数；确需净增请在提交信息写「ARCH-GROWTH-OK: 理由」`
  : null;

if (!prev) {
  const doc = saveBaseline(cur, null);
  const payload = { mode: 'bootstrap', pass: true, layering: layer.length, baseline: doc, current: cur };
  if (OPT.json || OPT.jsonl) { emit(payload); process.exit(0); }
  console.log('【arch-gate】首次运行，已生成基线 scripts/arch-baseline.json');
  console.log(`  评分 ${cur.score}/100 ｜ 文件 ${cur.files} ｜ 总行 ${cur.totalLines} ｜ bridge.js ${cur.bridgeLines} 行（硬上限锁在这里）`);
  console.log(`  上帝文件 ${cur.god.length} ｜ 巨型文件 ${cur.giant.length} ｜ 同名重复 ${Object.keys(cur.dup).length} 组`);
  console.log(`  分层反向依赖 ${layer.length} 处${layer.length ? `：${layer.slice(0, 3).join('、')}` : '（模块都不 import bridge.js，单向干净）'}`);
  console.log(`  参考（不判定）：疑似死代码 ${cur.dead.length} 条 —— 该维度对入口驱动项目不可信，见文件头注释`);
  process.exit(0);
}

if (OPT.update) {
  // 记账前也过净增判据：否则「先 --update 再提交」就是绕过通道。
  if (growthFail) { console.error(`[arch-gate] ${growthFail}`); process.exit(1); }
  const doc = saveBaseline(cur, prev);
  if (OPT.json || OPT.jsonl) { emit({ mode: 'update', baseline: doc, current: cur }); process.exit(0); }
  console.log(`【arch-gate】基线已更新：评分 ${prev.score}→${cur.score}，bridge.js 上限 ${prev.limits.bridgeLines}→${doc.limits.bridgeLines} 行`);
  process.exit(0);
}

const fails = [];
const wins = [];
const infos = [];

// 0) 分层单向（绝对判据，0 容忍）：模块不许 import bridge.js
if (layer.length) {
  fails.push(`反向依赖 ${layer.length} 处：模块不许 import bridge.js（${layer.slice(0, 3).join('、')}${layer.length > 3 ? ' 等' : ''}）——新能力请写成独立模块，由 bridge 单向调用`);
}

// 0.6) bridge 净增判据（见文件头；绝对判据，豁免需在提交信息声明）
if (growthFail) fails.push(growthFail);
else if (growth.delta < 0) wins.push(`bridge.js 相对 ${growth.ref} 净减 ${-growth.delta} 行（${growth.prevLines}→${growth.headLines}）`);
if (growth.allow) infos.push(`净增已声明免责：${growth.allow}`);
if (growth.skipped) infos.push(growth.skipped);

// 1) bridge.js 硬上限
if (cur.bridgeLines > prev.limits.bridgeLines) {
  fails.push(`bridge.js 涨了 ${cur.bridgeLines - prev.limits.bridgeLines} 行（${prev.limits.bridgeLines}→${cur.bridgeLines}）；新功能请写新模块，bridge 只留接线`
    + (cur.bridgeFrom === 'worktree' ? '；若这些行来自别的会话的未提交改动，用 --committed 只量 HEAD（ADR-0008）' : ''));
} else if (cur.bridgeLines < prev.limits.bridgeLines && cur.worktreeExtra <= 0) {
  // 工作树里还压着别人未提交的行时不建议收紧：收紧了，等对方提交就会误判成"涨了"。
  wins.push(`bridge.js 减了 ${prev.limits.bridgeLines - cur.bridgeLines} 行，可 --update 收紧上限`);
}

// 2) 评分
if (cur.score < prev.score) fails.push(`评分掉了 ${prev.score}→${cur.score}`);
else if (cur.score > prev.score) wins.push(`评分涨了 ${prev.score}→${cur.score}，可 --update 抬高`);

// 3) 上帝 / 巨型文件
const newGod = cur.god.filter((x) => !prev.god.includes(x));
const newGiant = cur.giant.filter((x) => !prev.giant.includes(x));
if (newGod.length) fails.push(`新生上帝文件：${newGod.join('、')}`);
if (newGiant.length) fails.push(`新生巨型文件：${newGiant.join('、')}`);
const goneGod = prev.god.filter((x) => !cur.god.includes(x));
if (goneGod.length) wins.push(`上帝文件减少：${goneGod.join('、')}（已降到阈值下或已拆分）`);

// 4) 同名重复
// 2026-12-11 晚修：守卫只输出前 10 组（arch_guard.mjs 里 dupFuncs.slice(0,10)），
// 于是"修掉一个组"会让原本被挤在第 11 位的组冒出来，被这里判成"新增重复组"——
// 修好反而变红。判据改成看**组数总量**：总量没涨时，冒出来的组只记提示，不判红。
const dupTotalPrev = Object.keys(prev.dup).length;
const dupTotalCur = Object.keys(cur.dup).length;
const appeared = [];
for (const [fn, n] of Object.entries(cur.dup)) {
  const before = prev.dup[fn];
  if (before == null) {
    if (dupTotalCur > dupTotalPrev) fails.push(`新增重复组：${fn}（${n} 处）`);
    else appeared.push(`${fn}（${n} 处）`);
  } else if (n > before) fails.push(`重复变多：${fn}（${before}→${n} 处）`);
  else if (n < before) wins.push(`重复收敛：${fn}（${before}→${n} 处）`);
}
if (appeared.length) {
  infos.push(`重复组换代（总数 ${dupTotalPrev}→${dupTotalCur}，守卫只报前 10 组，可能是截断效应）：${appeared.join('、')}`);
}
for (const fn of Object.keys(prev.dup)) {
  if (!(fn in cur.dup)) wins.push(`重复组消失：${fn}`);
}

// 5) 其他 P0/P1（环依赖等），按原文比对
for (const s of cur.otherP0) if (!prev.otherP0?.includes(s)) fails.push(`新增 P0：${s}`);
for (const s of cur.otherP1) if (!prev.otherP1?.includes(s)) fails.push(`新增 P1：${s}`);

// 6) 死代码：只报不动
const prevDead = new Set(prev.dead || []);
const newDead = cur.dead.filter((d) => !prevDead.has(d.name));
if (newDead.length) infos.push(`新增疑似死代码 ${newDead.length} 条（参考，不判定）：${newDead.map((d) => d.name).join('、')}`);

if (cur.files !== prev.files) infos.push(`文件数 ${prev.files}→${cur.files}，总行 ${prev.totalLines}→${cur.totalLines}`);

// 转发垫片：旧路径留一行 export * from，给写死旧路径的外部插件用，不计重复实现
if (cur.shimDup?.length) infos.push(`转发垫片（不计重复实现）：${cur.shimDup.map((s) => s.replace(/^重复实现（同名文件 ([^）]+)）：.*$/, '$1')).join('、')}`);

if (cur.bridgeFrom === 'HEAD') {
  infos.push(`bridge.js 取的是 HEAD 版本（--committed），工作树另有 ${cur.worktreeExtra >= 0 ? '+' : ''}${cur.worktreeExtra} 行未提交改动不计入`);
  if (cur.bridgeFallback) infos.push('git 取不到 HEAD:src/bridge.js，已退回工作树版本');
}

const pass = fails.length === 0;
const payload = {
  at: new Date().toISOString(),
  mode: 'check', pass, score: cur.score, baselineScore: prev.score,
  bridgeLines: cur.bridgeLines, bridgeLimit: prev.limits.bridgeLines,
  bridgeFrom: cur.bridgeFrom,
  worktreeExtra: cur.worktreeExtra,
  growth,
  bridgeSha: cur.bridgeSha, bridgeMtime: cur.bridgeMtime,
  god: cur.god.length, giant: cur.giant.length, dup: Object.keys(cur.dup).length,
  dead: cur.dead.length, layering: layer.length, fails, wins, infos,
};
if (OPT.record) appendRecord(payload);
if (OPT.json || OPT.jsonl) { emit(payload); process.exit(pass ? 0 : 1); }

console.log(`【arch-gate】${pass ? '✅ 没变坏' : '❌ 变坏了'}　评分 ${cur.score}/100（基线 ${prev.score}）｜ bridge.js ${cur.bridgeLines} 行（上限 ${prev.limits.bridgeLines}${cur.bridgeFrom === 'HEAD' ? '，取自 HEAD' : ''}）`);
console.log(`  净增判据 ${growth.delta == null ? '跳过' : `${growth.delta > 0 ? '+' : ''}${growth.delta} 行（对比 ${growth.ref} ${growth.prevLines}→${growth.headLines}${growth.allow ? '，已声明免责' : ''}）`}`);
console.log(`  上帝文件 ${cur.god.length} ｜ 巨型文件 ${cur.giant.length} ｜ 同名重复 ${Object.keys(cur.dup).length} 组 ｜ 反向依赖 ${layer.length} 处 ｜ 参考死码 ${cur.dead.length} 条`);
if (fails.length) { console.log('  ── 必须处理 ──'); fails.forEach((s) => console.log(`  ✗ ${s}`)); }
if (wins.length) { console.log('  ── 变好了（确认后跑 --update 收紧基线）──'); wins.forEach((s) => console.log(`  ↑ ${s}`)); }
if (infos.length) { console.log('  ── 参考 ──'); infos.forEach((s) => console.log(`  · ${s}`)); }
process.exit(pass ? 0 : 1);
// 见 ADR-0010：新模块准入三条规则 + 脚手架（让正确的写法成为阻力最小的写法）。
