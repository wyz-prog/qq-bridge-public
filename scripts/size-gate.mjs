#!/usr/bin/env node
// 函数体量棘轮（2026-12-12 建，2026-12-19 改指纹制）
//
// 为什么加：`arch-gate` 只量**文件**行数，于是"把大函数拆成小函数"和"搬代码"在它眼里都叫 +0。
// 社区口径判的是**函数**：ESLint max-lines-per-function 默认 50、godlint 30 有效行、
// Sonar S3776 认知复杂度 15。我们一次拆不到那儿，但至少要保证**不再变多**。
//
// 口径：有效行 = 去空行、去纯注释行。三档阈值 100 / 300 / 800，只做"数量不许涨"。
//
// ── 为什么从「只记三个数」改成「记跨线函数名单」（2026-12-19）─────────────────
// 只记数的时候，基线和现实一旦脱节就再也分不清两件事：
//   · 老函数又长了几行、跨过 100；
//   · 基线文件本身落后于代码（本地 --update 过但没提交）。
// 后者在 12-19 被查实：仓库里 size-baseline 停在 70，实测 163，远端 CI 因此连红三次，
// 而本地因为工作树里那份"更新过但没提交"的基线一直是绿的 —— 计数型基线给不了这个判断。
// 记名单之后判定变成集合差：名单里有的还在 = 不动；名单外多出来的 = 红（点名到函数）；
// 名单里少了的 = 变好，可收紧。基线落后在名单制下等于"名单缺项"，当场点名报出来。
//
// 用法：
//   node scripts/size-gate.mjs                       按基线判（涨了就红）
//   node scripts/size-gate.mjs --json                给 verify 用
//   node scripts/size-gate.mjs --committed           只量 HEAD 版本的文件
//   node scripts/size-gate.mjs --update --accept-new "为什么这批先不拆"
//                                                    把当前名单立成新基线；新增项必须给理由
//   node scripts/size-gate.mjs --update              名单没有新增时可直接收紧
//
// --update 不再能悄悄放宽：名单里出现基线没有的函数时，不带 --accept-new 直接拒绝写入，
// 并把新增的函数按文件点名列出来。理由写进基线 acceptLog，随 diff 一起被审。

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TIERS, keysOf, compare } from './size-ratchet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts', 'size-baseline.json');
const ARGV = process.argv.slice(2);
const UPDATE = ARGV.includes('--update');
const JSONOUT = ARGV.includes('--json');
const COMMITTED = ARGV.includes('--committed');
const ACCEPT_AT = ARGV.indexOf('--accept-new');
const ACCEPT_REASON = ACCEPT_AT >= 0 ? String(ARGV[ACCEPT_AT + 1] || '').trim() : '';

const { profile } = await import('./size-profile.mjs');

function headVersion(rel) {
  const r = spawnSync(GIT_BIN, ['show', `HEAD:${rel}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
}

function dirtyFiles() {
  const r = spawnSync(GIT_BIN, ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return new Set();
  return new Set((r.stdout || '').split(/\r?\n/).filter(Boolean)
    .map((l) => l.slice(3).trim().replace(/^"|"$/g, '').replace(/\\/g, '/')));
}

// profile() 读的是工作树。--committed 时把"已改动的 src 文件"临时换成 HEAD 内容再量：
// 这样别人没提交的改动不会把我们的读数带偏（和 arch-gate 的 --committed 同义）。
let p;
if (COMMITTED) {
  const dirty = dirtyFiles();
  const touched = [...dirty].filter((f) => f.startsWith('src/'));
  const backup = new Map();
  for (const rel of touched) {
    const abs = path.join(ROOT, rel);
    const head = headVersion(rel);
    if (head == null || !fs.existsSync(abs)) continue;
    backup.set(abs, fs.readFileSync(abs, 'utf8'));
    fs.writeFileSync(abs, head, 'utf8');
  }
  try {
    p = profile();
  } finally {
    for (const [abs, text] of backup) fs.writeFileSync(abs, text, 'utf8');
  }
} else {
  p = profile();
}

const curFns = Object.fromEntries(TIERS.map((t) => [t, keysOf(p, t)]));
const curCounts = Object.fromEntries(TIERS.map((t) => [t, curFns[t].length]));

const base = fs.existsSync(BASELINE)
  ? JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  : { counts: curCounts };

const cmp = compare(base, curFns, curCounts);
const newKeys = TIERS.flatMap((t) => cmp.added[t] || []);

if (UPDATE && !COMMITTED) {
  // 首次落账（计数制 → 名单制）本身就是一次性认下当前全部跨线函数，必须留理由；
  // 否则「一次性认账 163 个」会无声无息地进仓库，后来人只看到名单变长。
  if (!cmp.hasSet && !ACCEPT_REASON) {
    console.log('\n【函数体量棘轮】--update 被拒：基线还是计数制，这次会把当前全部跨线函数一次性登记为水位。');
    console.log(`  将登记：≥100 ${curCounts[100]} 个 / ≥300 ${curCounts[300]} 个 / ≥800 ${curCounts[800]} 个`);
    console.log('  首次落账必须写理由：node scripts/size-gate.mjs --update --accept-new "<为什么这批先不拆、后续怎么还>"');
    process.exit(1);
  }
  if (newKeys.length && !ACCEPT_REASON) {
    console.log('\n【函数体量棘轮】--update 被拒：当前有基线名单里没有的跨线函数，先拆或显式认账。');
    for (const t of TIERS) {
      const list = cmp.added[t] || [];
      if (!list.length) continue;
      console.log(`  阈值 ${t}：${list.length} 个`);
      for (const k of list.slice(0, 20)) console.log(`    + ${k}`);
      if (list.length > 20) console.log(`    … 另有 ${list.length - 20} 个`);
    }
    console.log('  确实要认账：node scripts/size-gate.mjs --update --accept-new "<为什么这批先不拆>"');
    process.exit(1);
  }
  const acceptLog = Array.isArray(base.acceptLog) ? base.acceptLog.slice(-19) : [];
  if (!cmp.hasSet) {
    acceptLog.push({
      at: new Date().toISOString(),
      kind: 'migrate',
      added: curCounts[100],
      sample: curFns[100].slice(0, 8),
      reason: ACCEPT_REASON
    });
  } else if (newKeys.length) {
    acceptLog.push({
      at: new Date().toISOString(),
      kind: 'accept-new',
      added: newKeys.length,
      sample: newKeys.slice(0, 8),
      reason: ACCEPT_REASON
    });
  }
  const next = {
    note: '函数体量棘轮：三档阈值下跨线函数的名单（file::name）。名单里的函数可以变短、可以出线，名单外不许新增；新增必须 --accept-new 写理由。',
    updatedAt: new Date().toISOString(),
    counts: curCounts,
    functions: curFns,
    acceptLog
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(`  ✓ 基线已更新（≥100 ${curCounts[100]} / ≥300 ${curCounts[300]} / ≥800 ${curCounts[800]}${newKeys.length ? `，认账新增 ${newKeys.length} 个` : ''}）`);
}

// 「这条涨是谁弄的」：跌/涨项点名到 file::name 时，顺手把该文件最近一笔提交印出来。
// 2026-12-20 加：之前只报「167 比 166 多了 1 个」，还得人手翻 git log 找是哪个文件、哪一笔，
// 常常翻半天发现是并行会话刚动的。一次 git log -1 很便宜，拿不到就留空、不影响判定。
function lastTouchLine(text) {
  const m = /：(\S+?)::/.exec(text || '');
  const rel = m && m[1];
  if (!rel) return '';
  try {
    const r = spawnSync(GIT_BIN, ['log', '-1', '--format=%h %ad %s', '--date=short', '--', rel], { cwd: ROOT, encoding: 'utf8', timeout: 15000, windowsHide: true });
    const line = String(r.stdout || '').split(/\r?\n/).filter(Boolean)[0];
    return line ? `　[最近动过：${line}]` : '';
  } catch { return ''; }
}

const result = { ok: cmp.worse.length === 0, counts: curCounts, worse: cmp.worse, better: cmp.better, total: p.total, hasSet: cmp.hasSet, baselineStale: cmp.stale };

if (JSONOUT) {
  console.log(JSON.stringify(result));
} else {
  console.log('\n【函数体量棘轮】');
  console.log(`  ${p.files} 个文件、${p.total} 个函数：≥100 行 ${curCounts[100]} 个 / ≥300 行 ${curCounts[300]} 个 / ≥800 行 ${curCounts[800]} 个`);
  console.log(`  基线形态：${cmp.hasSet ? '名单制' : '计数制（跑 --update --accept-new "<理由>" 迁移成名单制）'}`);
  if (cmp.better.length) { console.log('  ── 变好了 ──'); cmp.better.forEach((b) => console.log(`  ↓ ${b}`)); }
  if (cmp.worse.length) { console.log('  ── 变差了 ──'); cmp.worse.forEach((w) => console.log(`  ↑ ${w}${lastTouchLine(w)}`)); }
  if (!cmp.worse.length && !cmp.better.length) console.log('  和基线一致');
  if (cmp.stale) console.log('  ⚠ 计数制基线已落后于代码：名单制下这类"落后"会直接点名到函数，不再靠人比对。');
  console.log(cmp.worse.length ? '\n✗ 函数体量涨回去了' : '\n✓ 没涨');
}

process.exit(result.ok ? 0 : 1);