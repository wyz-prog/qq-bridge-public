#!/usr/bin/env node
// 自动维护：把"每次都要人记得做"的收尾动作变成一条命令（2026-12-12）
//
// 背景：这段时间每拆一刀，我都要手动跑一遍
//   coverage-gate --update / arch-gate --update / size-gate --update / module-gate --update
// 再手改文档里的数字（bridge.js 多少行、最大的函数多少行）。忘一次，棘轮就松一格，
// 文档就开始骗人——这类"靠人记得"的活儿，正是该自动化的部分。
//
// 用法：
//   node scripts/maint.mjs          本地：跑四道门禁的 --update（只会往紧的方向改）+ 刷新文档数字块
//   node scripts/maint.mjs --check  只看"基线是不是已经最紧"，不写盘；给 CI / 定时任务用
//   node scripts/maint.mjs --doc    只刷新文档数字块
//
// --check 为什么排除覆盖率：覆盖率地板跨平台会抖（Windows/Linux 同一文件不同行覆盖，
// 见 2026-12-12 那条"地板踩在尺上"的经验）。拿它做 CI 的"必须最紧"判据，会变成每天都红。
// 行数类基线（arch / size / module）是确定性的，才适合自动判"是不是该收紧了"。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGV = process.argv.slice(2);
const CHECK = ARGV.includes('--check');
const DOC_ONLY = ARGV.includes('--doc');

const BASELINES = [
  ['arch', 'scripts/arch-baseline.json'],
  ['size', 'scripts/size-baseline.json'],
  ['module', 'scripts/module-baseline.json'],
];
// 覆盖率只在本地跑，且不参与 --check（理由见文件头）
const COVERAGE = ['scripts/coverage-baseline.json'];

const snap = (rel) => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : null);

// 基线文件里有几个"每次都变"的字段（updatedAt / bridgeMtime / bridgeSha）。
// 直接比字节会把它们当改善，于是 --check 永远红——那是把时间戳当成绩。
const VOLATILE = new Set(['updatedAt', 'createdAt', 'bridgeMtime', 'bridgeSha', 'note']);
function stable(text) {
  if (text == null) return null;
  try {
    const strip = (v) => {
      if (Array.isArray(v)) return v.map(strip);
      if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) if (!VOLATILE.has(k)) out[k] = strip(v[k]);
        return out;
      }
      return v;
    };
    return JSON.stringify(strip(JSON.parse(text)));
  } catch {
    return text;
  }
}
const run = (args) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });

function runGate(id) {
  // 2026-12-27 修：coverage 这道不能用 --update。
  // --update 是 saveBaseline() 全量重写，会把当前所有「容差内跌幅」一并认可成新地板
  // （12-27 实测里就有 8 处，如 bridge-mode-preset 75→73.33）。日常收紧改走 --tighten（只上不下），
  // --update 只留给首次建基线 / 显式接受新文件。这条与下面那句"只往紧的方向改"的文案对齐。
  const flag = id === 'coverage' ? '--tighten' : '--update';
  return spawnSync(process.execPath, [`scripts/${id}-gate.mjs`, flag], { cwd: ROOT, encoding: 'utf8' });
}

/** 文档数字块：把实测值写进 docs/bridge-拆分地图-*.md 的标记区，避免手改漂移。 */
function docTarget() {
  const docs = path.join(ROOT, 'docs');
  const f = fs.readdirSync(docs).find((n) => n.startsWith('bridge-拆分地图-') && n.endsWith('.md'));
  return f ? path.join(docs, f) : null;
}

const BEGIN = '<!-- auto:numbers:begin -->';
const END = '<!-- auto:numbers:end -->';

function numbersBlock() {
  const map = run(['scripts/bridge-map.mjs']);
  const size = run(['scripts/size-profile.mjs', '--top=5']);
  const archPath = path.join(ROOT, 'scripts', 'arch-baseline.json');
  const arch = fs.existsSync(archPath) ? JSON.parse(fs.readFileSync(archPath, 'utf8')) : {};
  const first = (s, re, fallback) => (s.match(re) || [null, fallback])[1];
  const bridgeLines = first(map.stdout, /bridge\.js (\d+) 行/, '?');
  const mainPct = first(map.stdout, /占 ([\d.]+)%/, '?');
  const counts = size.stdout.match(/≥100 行 (\d+) 个 \/ ≥300 行 (\d+) 个 \/ ≥800 行 (\d+) 个/);
  const top = (size.stdout.match(/^\s+(\d+) \/ +\d+ +(\S+)（(src\/[^）]+)）/m) || []);
  return [
    BEGIN,
    `| 指标 | 实测（${new Date().toISOString().slice(0, 10)}） |`,
    '| --- | --- |',
    `| \`bridge.js\` 总行数 | **${bridgeLines}**（arch 上限 ${arch.bridgeMaxLines ?? '?'}） |`,
    `| \`main()\` 占比 | ${mainPct}% |`,
    `| 函数有效行 ≥100 / ≥300 / ≥800 | ${counts ? `${counts[1]} / ${counts[2]} / ${counts[3]}` : '?'} |`,
    `| 当前最大函数 | ${top[2] ? `\`${top[2]}\`（${top[3]}，${top[1]} 有效行）` : '?'} |`,
    '',
    '> 这一段由 `node scripts/maint.mjs --doc` 生成，不要手改。',
    END,
  ].join('\n');
}

function refreshDoc(checkOnly = false) {
  const file = docTarget();
  if (!file) return { ok: false, note: '没找到 docs/bridge-拆分地图-*.md' };
  const text = fs.readFileSync(file, 'utf8');
  const block = numbersBlock();
  let next;
  if (text.includes(BEGIN) && text.includes(END)) {
    next = text.replace(new RegExp(`${BEGIN}[\\s\\S]*?${END}`), block);
  } else {
    // 第一次：插在标题后的第一段之后
    const idx = text.indexOf('\n## ');
    const at = idx === -1 ? text.length : idx;
    next = `${text.slice(0, at)}\n\n${block}\n${text.slice(at)}`;
  }
  const changed = next !== text;
  if (changed && !checkOnly) fs.writeFileSync(file, next, 'utf8');
  return { ok: true, changed, file: path.relative(ROOT, file).replace(/\\/g, '/') };
}

// ── 主流程 ─────────────────────────────────────────────

if (DOC_ONLY) {
  const d = refreshDoc(false);
  console.log(`[maint] 文档数字块：${d.changed ? '已刷新' : '无需改动'}（${d.file || d.note}）`);
  process.exit(d.ok ? 0 : 1);
}

const before = new Map();
for (const [, rel] of BASELINES) before.set(rel, snap(rel));
if (!CHECK) before.set(COVERAGE[0], snap(COVERAGE[0]));

const runs = CHECK ? BASELINES.map(([id]) => id) : [...BASELINES.map(([id]) => id), 'coverage'];
for (const id of runs) {
  const r = runGate(id);
  if (r.status !== 0 && id !== 'coverage') {
    console.log(`[maint] ✗ ${id}-gate --update 失败：${(r.stderr || r.stdout || '').slice(-300)}`);
    process.exit(1);
  }
}

const changed = [];
for (const [, rel] of BASELINES) {
  const now = snap(rel);
  // --check 只认 size：arch-gate --update 是非幂等的（连跑两次文件数/dup 顺序会变），
  // 拿它做「必须最紧」判据等于判定随机数；coverage 则跨平台会抖。
  if (CHECK && rel !== 'scripts/size-baseline.json') continue;
  if (stable(before.get(rel)) !== stable(now)) changed.push(rel);
}
if (!CHECK && stable(before.get(COVERAGE[0])) !== stable(snap(COVERAGE[0]))) changed.push(COVERAGE[0]);

// ADR 索引也一并刷：它是"人写了 ADR 但忘了登记"的典型漏点，
// 而且生成是幂等的，改坏了也能一眼看出来（adr-index 自己有判据）。
const ADR_INDEX = 'docs/adr/README.md';
const adrBefore = snap(ADR_INDEX);
if (!CHECK) run(['scripts/adr-index.mjs', '--write']);
if (!CHECK && adrBefore !== snap(ADR_INDEX)) changed.push(ADR_INDEX);

// ADR 索引也一并刷：它是"人写了 ADR 但忘了登记"的典型漏点，
// 而且生成是幂等的，改坏了也能一眼看出来（adr-index 自己有判据）。
const doc = refreshDoc(CHECK);

// 成熟度分账：分项加总必须等于合计（v5.25~v5.31 连续七版虚高 0.5，靠人算一定会错）。
const maturity = spawnSync(process.execPath, ['scripts/maturity-check.mjs'], { cwd: ROOT, encoding: 'utf8' });
if (maturity.status !== 0) {
  console.log(`[maint] ✗ 成熟度分账不对：\n${(maturity.stdout || maturity.stderr || '').trim()}`);
  process.exit(1);
}
const maturityLine = (maturity.stdout || '').trim();

// --check 不该改盘：上面为了让门禁吐"最紧值"跑了 --update，这里原样写回。
// 否则一次"只看不改"的审计会把基线偷偷改掉——那就成了"检查动作本身在改代码"。
if (CHECK) {
  for (const [rel, text] of before) {
    if (text != null) fs.writeFileSync(path.join(ROOT, rel), text, 'utf8');
  }
}

if (CHECK) {
  if (changed.length || doc.changed) {
    console.log('\n【维护审计】基线/文档没跟上当前代码，说明有改善没被锁住：');
    for (const f of changed) console.log(`  · ${f} 可以更紧`);
    if (doc.changed) console.log(`  · ${doc.file} 的数字块过期`);
    console.log('\n修法：node scripts/maint.mjs，然后一起提交');
    process.exit(1);
  }
  console.log('[maint] ✓ 基线已是最紧，文档数字一致');
  console.log(maturityLine);
  process.exit(0);
}

console.log('\n【自动维护】');
if (!changed.length) console.log('  · 基线无需收紧');
else for (const f of changed) console.log(`  · 已收紧 ${f}`);
console.log(`  · 文档数字块：${doc.changed ? '已刷新' : '无需改动'}（${doc.file}）`);
console.log(`  · ${maturityLine}`);
console.log('\n下一步：git diff 看一眼，和改动一起提交。基线只往紧的方向改：coverage 这道走 --tighten（只上不下，不会把容差内跌幅固化成新地板）。');