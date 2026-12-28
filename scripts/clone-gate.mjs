#!/usr/bin/env node
// 复制粘贴棘轮（2026-12-14）
//
// 为什么加：`size-gate` 管「单个函数太长」，`arch-gate` 管「单个文件太大」，但**同一段逻辑被复制到第二个文件**
// 在两者眼里都是 +0。12-14 在 `message-detail` 上真实踩到：一段兜底表达式同时出现在 241 行与 251 行，
// 只测一处时另一处的变异体必然存活 —— 手工发现的，没有机器判据兜着。
//
// 社区标准做法：jscpd（kucherenko/jscpd，MIT）。它是「复制粘贴检测器」事实上的默认工具，
// 关键旋钮是 `--min-tokens`（灵敏度，默认 50）与 `--min-lines`（默认 5），`--ignore-identifiers`
// 还能抓「改名粘贴」的 Type-2 克隆。我们只取「不许变多」的棘轮语义，不追求一次性清零：
// 现在 173 处 / 1.73% 重复行，一上来 threshold 0 全红只会让人把门禁关掉。
//
// 口径：扫 `src/`（只扫 JavaScript）。基数 = 克隆数 + 重复行数，只许降不许升。
//
// 用法：
//   node scripts/clone-gate.mjs             按基线判（涨了就红）
//   node scripts/clone-gate.mjs --update    把当前值立成新基线（只许往下降）
//   node scripts/clone-gate.mjs --json      给 verify 用
//   node scripts/clone-gate.mjs --strict    离线/工具缺失也算失败（CI 用）
//
// 离线口径：jscpd 要靠 npx 下载，断网时不能假装通过 —— 输出 `skip` 并打印原因，
// 退出码 0 但 verify 会把它显示成「跳过」而不是「通过」；`--strict` 下变红。

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts', 'clone-baseline.json');
const ARGV = process.argv.slice(2);
const UPDATE = ARGV.includes('--update');
const JSONOUT = ARGV.includes('--json');
const STRICT = ARGV.includes('--strict');

const MIN_TOKENS = 50;
const MIN_LINES = 5;

function runJscpd(dir = 'src', cwd = ROOT) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jscpd-'));
  const args = [
    '--yes', 'jscpd@4', dir,
    '--min-tokens', String(MIN_TOKENS),
    '--min-lines', String(MIN_LINES),
    '--format', 'javascript',
    '--ignore', '**/node_modules/**,**/*.test.js',
    '--reporters', 'json',
    '--output', outDir,
    '--silent',
  ];
  const r = spawnSync('npx', args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 240000,
  });
  const report = path.join(outDir, 'jscpd-report.json');
  let data = null;
  if (fs.existsSync(report)) {
    try { data = JSON.parse(fs.readFileSync(report, 'utf8')); } catch { /* 报告半截就当作没跑成 */ }
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  if (!data) return { error: (r.stderr || r.stdout || `npx 退出码 ${r.status}`).trim().split(/\r?\n/).slice(-2).join(' / ') };
  const t = data.statistics?.total || {};
  const dupes = Array.isArray(data.duplicates) ? data.duplicates : [];
  return {
    sources: t.sources ?? 0,
    lines: t.lines ?? 0,
    clones: t.clones ?? 0,
    duplicatedLines: t.duplicatedLines ?? 0,
    percentage: Number(t.percentage ?? 0),
    dupes,
  };
}

const cur = runJscpd();

// ── --against=<ref>：只读对比模式 ────────────────────────────────────────────
// 为什么加：2026-12-14 一天里两次靠人肉 diff 判断「这些重复是谁带进来的」。聚合数只说 173→175，
// 说不出哪两条、在哪个文件。jscpd 官方对这个问题给的是「按克隆指纹比基线」（--baseline/--baseline-from-ref），
// 但那是 jscpd@5 的能力，我们钉在 @4；这里用等价的笨办法：把 ref 的 src 用 git archive 取出来跑同版
// jscpd，两边按「文件对 + 片段内容」的指纹求差集。指纹不用行号，行号一挪就全变。
// 口径：只读，不改基线、不影响 verify；有新增退出码 1，方便单独跑或以后接进 CI。
const AGAINST = (ARGV.find((a) => a.startsWith('--against=')) || '').slice('--against='.length);

function fingerprint(d) {
  const frag = String(d.fragment || '').replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha1').update(`${d.firstFile?.name}|${d.secondFile?.name}|${frag}`).digest('hex').slice(0, 12);
}

if (AGAINST) {
  if (cur.error) { console.log(`✗ 工作树跑不起来：${cur.error}`); process.exit(1); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-ref-'));
  const tarPath = path.join(tmp, 'src.tar');
  const a = spawnSync(GIT_BIN, ['archive', AGAINST, 'src', '-o', tarPath], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (a.status !== 0) { console.log(`✗ git archive ${AGAINST} 失败：${(a.stderr || '').trim().split('\n').slice(-2).join(' / ')}`); process.exit(1); }
  const x = spawnSync('tar', ['-xf', tarPath, '-C', tmp], { cwd: tmp, encoding: 'utf8', shell: process.platform === 'win32' });
  if (x.status !== 0) { console.log(`✗ 解包失败：${(x.stderr || '').trim().split('\n').slice(-2).join(' / ')}`); process.exit(1); }
  const ref = runJscpd('src', tmp);
  fs.rmSync(tmp, { recursive: true, force: true });
  if (ref.error) { console.log(`✗ ${AGAINST} 那棵树跑不起来：${ref.error}`); process.exit(1); }
  const refSet = new Set(ref.dupes.map(fingerprint));
  const curMap = new Map(cur.dupes.map((d) => [fingerprint(d), d]));
  const added = [...curMap.entries()].filter(([k]) => !refSet.has(k)).map(([, d]) => d)
    .sort((p, q) => (q.lines || 0) - (p.lines || 0));
  const curSet = new Set(curMap.keys());
  const removed = ref.dupes.filter((d) => !curSet.has(fingerprint(d)));
  console.log(`\n【复制粘贴 · 对比 ${AGAINST}】`);
  console.log(`  ${AGAINST}: ${ref.clones} 处 / ${ref.duplicatedLines} 行  →  工作树: ${cur.clones} 处 / ${cur.duplicatedLines} 行`);
  if (added.length) {
    console.log(`  ── 新增 ${added.length} 条（指纹不在 ${AGAINST} 里） ──`);
    added.slice(0, 20).forEach((d) => {
      console.log(`  + ${d.firstFile?.name}:${d.firstFile?.start} ↔ ${d.secondFile?.name}:${d.secondFile?.start}（${d.lines} 行 / ${d.tokens} tokens）`);
    });
    if (added.length > 20) console.log(`  …还有 ${added.length - 20} 条`);
  } else {
    console.log('  ✓ 没有新增的克隆对');
  }
  if (removed.length) console.log(`  · 消失了 ${removed.length} 条（工作树里已不存在）`);
  process.exit(added.length ? 1 : 0);
}

if (cur.error) {
  const note = `jscpd 跑不起来（多半是离线）：${cur.error}`.slice(0, 300);
  if (JSONOUT) console.log(JSON.stringify({ ok: !STRICT, skip: note }));
  else {
    console.log('\n【复制粘贴棘轮】');
    console.log(`  ⚠ ${note}`);
    console.log(STRICT ? '\n✗ strict 模式下工具缺失也算失败' : '\n· 本轮跳过（没读数，不算通过）');
  }
  process.exit(STRICT ? 1 : 0);
}

// ── 单对登记（2026-12-15 补）──────────────────────────────────────────────
// 聚合计数只会说「168→170」，说不出是哪两对；而有些对是"骨架像、语义不同"，
// 硬抽公共层反而会把一边的安全约束（固定 IP、SNI、禁跟随重定向）带进另一边。
// 所以给一个显式的、必须写 why 的登记口：scripts/clone-allow.json。
// 键 = 两个文件名排序后用 | 连起来 + #重复行数 —— 带行数是为了"这段改了要重新审"，
// 不带行首是因为行号一挪就全变（和指纹不用行号是同一个理由）。
// 登记不放松总量：剔除 allow 后再和基线比，仍然涨就红。
// ── 惰性 wrapper 样板（2026-12-19）────────────────────────────────────────
// 拆分工厂每把一个函数搬进独立模块，就在宿主 stage 文件里留一个 4 行惰性 wrapper：
//   function x(...args) { if (!scope.xImpl) scope.xImpl = createX({ ...依赖 }); return scope.xImpl(...args); }
//   scope.x = x;
// 现在 src 里有 252 个这样的 wrapper（bridge-stage-06b 53 / 15 52 / 04b 29 …）。它们连排时
// jscpd 会把「60 行重复」报出来，等于每拆一刀就红一次 —— 和 file-cap 当年「拆得越干净
// 总量涨得越凶」同构，是闸在惩罚正确的事。但整文件豁免是真放水（本文件曾有一条
// `src/bridge-stage-*.js|src/bridge-stage-*.js#*` 的通配条目，2026-12-19 已撤）。
// 这里只认：两侧重复块的**每一行**都命中四类模板、形状序列完全相同、且含 LAZY 行。
// 夹带任何业务行（哪怕一行）就不算样板，照旧计入棘轮。
const WRAPPER_SHAPES = [
  [/^function [A-Za-z_$][\w$]*\(\.\.\.args\) \{$/, 'FN'],
  [/^if \(!scope\.[A-Za-z_$][\w$]*Impl\) scope\.[A-Za-z_$][\w$]*Impl = create[A-Za-z_$][\w$]*\(\{.*\}\);$/, 'LAZY'],
  [/^return scope\.[A-Za-z_$][\w$]*Impl\(\.\.\.args\);$/, 'CALL'],
  [/^scope\.[A-Za-z_$][\w$]* = [A-Za-z_$][\w$]*;$/, 'BIND'],
];
const lineCache = new Map();
function linesOf(name) {
  const key = String(name || '').replace(/\\/g, '/');
  if (!lineCache.has(key)) {
    try { lineCache.set(key, fs.readFileSync(path.join(ROOT, key), 'utf8').split(/\r?\n/)); }
    catch { lineCache.set(key, null); }
  }
  return lineCache.get(key);
}
function wrapperShapeOf(name, start, end) {
  const all = linesOf(name);
  if (!all || !start || !end) return null;
  const out = [];
  for (let i = Number(start) - 1; i <= Number(end) - 1; i += 1) {
    const t = String(all[i] ?? '').trim();
    if (!t) continue; // 空行跳过，也不许靠空行凑形状
    const hit = WRAPPER_SHAPES.find(([re]) => re.test(t));
    if (!hit) return null; // 有一行不是模板 → 不是样板
    out.push(hit[1]);
  }
  return out.length >= 2 && out.includes('LAZY') ? out.join(',') : null;
}
const wrapperVerdict = new Map();
function isWrapperBlock(d) {
  const k = fingerprint(d);
  if (!wrapperVerdict.has(k)) {
    const a = wrapperShapeOf(d.firstFile?.name, d.firstFile?.start, d.firstFile?.end);
    const b = wrapperShapeOf(d.secondFile?.name, d.secondFile?.start, d.secondFile?.end);
    wrapperVerdict.set(k, Boolean(a && b && a === b));
  }
  return wrapperVerdict.get(k);
}
const wrapperDupes = cur.dupes.filter(isWrapperBlock);
const wrapperLines = wrapperDupes.reduce((s, d) => s + (d.lines || 0), 0);
if (ARGV.includes('--explain') || ARGV.includes('--explain=all')) {
  const all = ARGV.includes('--explain=all');
  const list = [...cur.dupes].sort((a2, b2) => (b2.lines || 0) - (a2.lines || 0));
  (all ? list : list.slice(0, 8)).forEach((d) => {
    const A = wrapperShapeOf(d.firstFile?.name, d.firstFile?.start, d.firstFile?.end);
    const B = wrapperShapeOf(d.secondFile?.name, d.secondFile?.start, d.secondFile?.end);
    console.error(`[explain] ${d.firstFile?.name}:${d.firstFile?.start}-${d.firstFile?.end} ↔ ${d.secondFile?.name}:${d.secondFile?.start}-${d.secondFile?.end} lines=${d.lines} tokens=${d.tokens} A=${A} B=${B}`);
  });
}

const ALLOW_PATH = path.join(ROOT, 'scripts', 'clone-allow.json');
const allowKey = (d) => {
  // jscpd 在 Windows 上报的是 src\x.js（反斜杠），登记文件里写的是正斜杠 —— 必须归一，否则永远匹配不上。
  const norm = (s) => String(s || '').replace(/\\/g, '/');
  const [x, y] = [norm(d.firstFile?.name), norm(d.secondFile?.name)].sort();
  return `${x}|${y}#${d.lines || 0}`;
};
let allowEntries = [];
try {
  allowEntries = JSON.parse(fs.readFileSync(ALLOW_PATH, 'utf8')).entries || [];
} catch { /* 没有登记文件就是空名单 */ }
const allowMap = new Map(allowEntries.map((e) => [e.key, e]));
const allowMatch = (d) => allowMap.has(allowKey(d));
const droppedByAllow = cur.dupes.filter((d) => allowMatch(d) && !isWrapperBlock(d));
const keptDupes = cur.dupes.filter((d) => !allowMatch(d) && !isWrapperBlock(d));
// 行数不能自己 sum(dupes.lines)：jscpd 的 duplicatedLines 是"去重后的重复行总数"，
// 同一条样板会被拆成多条重叠克隆（12 行 + 10 行可能压在同一段上），直接加会虚高（实测 1282 → 1455）。
// 所以只从 jscpd 的原始读数里扣掉被登记那几对的行数，口径才和基线一致。
const allowLines = droppedByAllow.reduce((s, d) => s + (d.lines || 0), 0);
const clones = Math.max(0, cur.clones - droppedByAllow.length - wrapperDupes.length);
const dupLines = Math.max(0, cur.duplicatedLines - allowLines - wrapperLines);
const pct = Number(((dupLines / Math.max(1, cur.lines)) * 100).toFixed(2));

const base = fs.existsSync(BASELINE)
  ? JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  : { clones, duplicatedLines: dupLines, percentage: pct };

const worse = [];
const better = [];
if (clones > (base.clones ?? clones)) {
  worse.push(`克隆对 ${base.clones} → ${clones}（多了 ${clones - base.clones} 处）`);
}
if (dupLines > (base.duplicatedLines ?? dupLines)) {
  worse.push(`重复行 ${base.duplicatedLines} → ${dupLines}（多了 ${dupLines - base.duplicatedLines} 行）`);
}
if (clones < (base.clones ?? clones) || dupLines < (base.duplicatedLines ?? dupLines)) {
  better.push(`克隆对 ${base.clones} → ${clones}、重复行 ${base.duplicatedLines} → ${dupLines}（可 --update 收紧）`);
}

// 涨了的时候把最长的几处重复对点名，省得回头再翻报告。
const hot = worse.length
  ? [...keptDupes].sort((a, b) => (b.lines || 0) - (a.lines || 0)).slice(0, 5)
    .map((d) => `${d.firstFile?.name}:${d.firstFile?.start} ↔ ${d.secondFile?.name}:${d.secondFile?.start}（${d.lines} 行）`)
  : [];

if (UPDATE) {
  // 2026-12-19 加硬约束：--update 只许降（降值直接写）；要涨必须带 --reason 且入 acceptLog。
  // 之前 clone 基线停在 12-14 的 168 没人 --update，代码长到 278，CI 从第一笔就红到底 ——
  // 「静默放宽」的反面是「静默失修」，两头都要堵：涨必须留痕，落痕要能被人翻出来。
  const reason = (ARGV.find((x) => x.startsWith('--reason=')) || '').replace(/^--reason=/, '').trim();
  const prevBase = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null;
  const raising = Boolean(prevBase) && (clones > (prevBase.clones ?? -1) || dupLines > (prevBase.duplicatedLines ?? -1));
  if (raising && !reason) {
    console.error('[clone-gate] ✗ 基线要往上调就必须带理由：--update --reason="<为什么这几处重复必须存在>"');
    process.exit(1);
  }
  const acceptLog = [...(prevBase?.acceptLog || [])];
  if (raising) {
    acceptLog.push({
      at: new Date().toISOString(),
      from: { clones: prevBase.clones ?? null, duplicatedLines: prevBase.duplicatedLines ?? null },
      to: { clones, duplicatedLines: dupLines },
      reason,
      top: [...keptDupes].sort((a, b) => (b.lines || 0) - (a.lines || 0)).slice(0, 5)
        .map((d) => `${d.firstFile?.name}:${d.firstFile?.start} ↔ ${d.secondFile?.name}:${d.secondFile?.start}（${d.lines} 行）`),
    });
  }
  fs.writeFileSync(BASELINE, `${JSON.stringify({
    minTokens: MIN_TOKENS,
    minLines: MIN_LINES,
    clones,
    duplicatedLines: dupLines,
    percentage: pct,
    ...(acceptLog.length ? { acceptLog } : {}),
    updatedAt: new Date().toISOString(),
  }, null, 2)}\n`, 'utf8');
}

const result = {
  ok: worse.length === 0,
  clones,
  duplicatedLines: dupLines,
  percentage: pct,
  sources: cur.sources,
  allowed: droppedByAllow.length,
  templateClones: wrapperDupes.length,
  templateLines: wrapperLines,
  worse,
  better,
  hot,
};

if (JSONOUT) {
  console.log(JSON.stringify(result));
} else {
  console.log('\n【复制粘贴棘轮】');
  console.log(`  ${cur.sources} 个文件、${cur.lines} 行：克隆 ${clones} 处 / 重复行 ${dupLines}（${pct}%）${droppedByAllow.length ? `　· 另有 ${droppedByAllow.length} 对已登记（clone-allow.json）` : ''}`);
  if (wrapperDupes.length) console.log(`  · 惰性 wrapper 样板 ${wrapperDupes.length} 对 / ${wrapperLines} 行（拆分产物，逐行四类模板匹配，不计入棘轮）`);
  if (better.length) { console.log('  ── 变好了 ──'); better.forEach((b) => console.log(`  ↓ ${b}`)); }
  if (worse.length) {
    console.log('  ── 变差了 ──');
    worse.forEach((w) => console.log(`  ↑ ${w}`));
    if (hot.length) { console.log('  ── 最长的重复对（含旧账，新增的排最前） ──'); hot.forEach((h) => console.log(`  · ${h}`)); }
    console.log('  解法：把重复段抽成一个导出函数，两边都 import 它；确属"看着像但语义不同"的，用 --update 之外的办法说明并登记');
  }
  if (!worse.length && !better.length) console.log('  和基线一致');
  if (UPDATE) console.log('  ✓ 基线已更新');
  console.log(worse.length ? '\n✗ 复制粘贴变多了' : '\n✓ 没变多');
}

process.exit(result.ok ? 0 : 1);