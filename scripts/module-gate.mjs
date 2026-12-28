#!/usr/bin/env node
// 新模块准入：把「以后加功能要怎么加才健康」变成可执行的判据。
//
// 为什么需要它：docs/加功能规范.md 写了很多"应该"，但没人能保证后来的人（或 agent）读过、
// 更没人能保证读懂了。规范只有变成退出码，才算真的存在。
//
// 三条规则，都针对"加了新东西以后结构会不会更烂"：
//   R1 不许反向依赖   —— src/ 下的模块不许 import src/bridge.js（主文件是个四万行的汇，
//                        反过来依赖它就成环，拆分的路会彻底堵死）
//   R2 不许长成巨石   —— 单个文件 ≤ 800 行；超了就说明这段该拆了，别等它变第二个 bridge.js
//   R3 不许裸奔       —— 新模块必须有测试锚点：scripts/test-*.mjs 里出现它的文件名，
//                        或者被 scripts/coverage-baseline.json 收录。没有测试的模块等于没人知道的模块
//
// 存量用 scripts/module-baseline.json 兜住：已登记的违规不红，只拦新增。
// 基线只能变好：某条违规已经不成立时，脚本会提示"可以删掉"，但不替你删。
//
// 用法：
//   node scripts/module-gate.mjs                 # 检查（有基线外违规就 exit 1）
//   node scripts/module-gate.mjs --json          # 给 verify 用
//   node scripts/module-gate.mjs --update        # 把当前违规写回基线（会打印新增项，新增要人看过）
//   node scripts/module-gate.mjs --committed     # 只看已提交的 src/ 文件（同 arch-gate 口径）
import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
import { importsBridgeMain } from './lib/bridge-source.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts', 'module-baseline.json');
const COVERAGE_BASELINE = path.join(ROOT, 'scripts', 'coverage-baseline.json');
const MAX_LINES = 800;

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const doUpdate = argv.includes('--update');
const committedOnly = argv.includes('--committed');

function git(args) {
  const r = spawnSync(GIT_BIN, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  return r.status === 0 ? (r.stdout || '').trim() : '';
}

// 待检文件：src/ 下的 .js/.mjs。--committed 时以 git 为准，别处会话的未跟踪草稿不参与评判。
function listFiles() {
  if (committedOnly) {
    return git(['ls-files', '-z', '--', 'src/*.js', 'src/*.mjs', 'src/**/*.js', 'src/**/*.mjs'])
      .split('\0')
      .map((s) => s.trim())
      .filter((p) => p && fs.existsSync(path.join(ROOT, p)));
  }
  const out = [];
  const walk = (dir) => {
    let ents = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(js|mjs)$/.test(e.name)) out.push(path.relative(ROOT, full).replace(/\\/g, '/'));
    }
  };
  walk(path.join(ROOT, 'src'));
  return out;
}

function testAnchors() {
  const dir = path.join(ROOT, 'scripts');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => /^test-.*\.mjs$/.test(f));
  } catch {
    return '';
  }
  return names.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
}

function coverageFiles() {
  try {
    const j = JSON.parse(fs.readFileSync(COVERAGE_BASELINE, 'utf8'));
    return Object.keys(j.files || j.byFile || j || {}).map((p) => p.replace(/\\/g, '/'));
  } catch {
    return [];
  }
}

const files = listFiles();
const anchors = testAnchors();
const covered = coverageFiles();

/**
 * 拆分产物的来源：模块头注释里写明「从 src/xxx.js 搬出/拆出/抽出/切出」，且那句出现在前 40 行。
 * 允许来源带 src/ 或 scripts/ 前缀，也允许中间夹一句括号说明（"从 self-lib.js（874 行）切出"
 * 是真实写法）。只认这一族措辞，是因为工厂切刀与历史拆分都这么写来源，不是让人现补。
 */
function inheritedSource(text) {
  const head = text.split('\n').slice(0, 40).join('\n');
  const m = head.match(/从\s*(?:(?:src|scripts)\/)?([\w.\-]+\.m?js)[^。\n]{0,60}?(?:搬出|拆出|抽出|切出|分出)/);
  return m ? m[1] : '';
}

const violations = {}; // file -> [ruleId]

for (const rel of files) {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const rules = new Set();

  // R1 反向依赖：出现了对 bridge.js 的静态/动态引用就算。
  // 2026-12-27：原来这里自带一条 `/from|require|import\(/ … bridge\.js/` 宽前缀正则，
  // 与 arch-gate 那份同病（`./reply/her-inject-bridge.js` 会被当成主文件，报假的 R1），
  // 而且漏裸 import。判据收在 lib/bridge-source 一处，两道闸共用，免得再各写一份。
  if (importsBridgeMain(text)) rules.add('R1');

  // R2 体积
  const lines = text.split('\n').length;
  if (lines > MAX_LINES) rules.add('R2');

  // R3 测试锚点：测试里出现文件名（去扩展名），或覆盖率基线收录，或从已受测模块拆出
  // 测试文件本身不算"裸奔"——它就是锚点
  if (!/\.test\.(js|mjs)$/.test(rel)) {
    const base = path.basename(rel).replace(/\.(js|mjs)$/, '');
    const inTests = anchors.includes(base);
    const inCoverage = covered.some((p) => p.endsWith(rel) || p.endsWith(path.basename(rel)));
    // 拆分产物继承母模块的覆盖归属（2026-12-19）：巨石化拆一刀就多一个模块，
    // 每个新模块单独补测试不现实，原来只能靠人跑 --update 登记，于是每拆一刀红一次。
    // 判定要求来源模块自己真有测试锚点或在覆盖率基线里，光写一行注释绕不过去。
    const from = inheritedSource(text);
    const fromBase = from.replace(/\.m?js$/, '');
    const inherited = Boolean(from)
      && (covered.some((p) => p.endsWith(`/${from}`) || p.endsWith(from)) || anchors.includes(fromBase));
    if (!inTests && !inCoverage && !inherited) rules.add('R3');
  }

  if (rules.size) violations[rel] = [...rules].sort();
}

let baseline = { note: '', updatedAt: null, files: {} };
try {
  baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
} catch {
  /* 没有基线文件＝全部违规都算新增，下面会提示 --update */
}
const known = baseline.files || {};

const fresh = [];
for (const [f, rules] of Object.entries(violations)) {
  const allowed = new Set(known[f] || []);
  const extra = rules.filter((r) => !allowed.has(r));
  if (extra.length) fresh.push({ file: f, rules: extra });
}
const healed = Object.keys(known).filter((f) => !violations[f]);

if (doUpdate) {
  const next = { note: 'module-gate 基线：只许变好不许变坏。修好了就 --update 让它退出去。', updatedAt: new Date().toISOString(), files: violations };
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  const added = fresh.length ? `\n  新增 ${fresh.length} 条（请人工确认是存量还是新债）：\n${fresh.map((x) => `    ${x.file} ${x.rules.join(',')}`).join('\n')}` : '\n  没有新增违规';
  const gone = healed.length ? `\n  已修好、从基线移除 ${healed.length} 条：${healed.slice(0, 5).join(' ')}` : '';
  console.log(`[module-gate] 基线已更新：${Object.keys(violations).length} 个文件有登记${added}${gone}`);
  process.exit(0);
}

const summary = {
  files: files.length,
  violations: Object.keys(violations).length,
  fresh: fresh.length,
  healed: healed.length,
};

if (asJson) {
  console.log(JSON.stringify({ ...summary, fresh, healed }, null, 2));
  process.exit(fresh.length ? 1 : 0);
}

console.log(`[module-gate] 检查 ${files.length} 个 src/ 文件；基线内 ${Object.keys(known).length}，当前违规 ${Object.keys(violations).length}`);
if (healed.length) {
  console.log(`  ✓ 有 ${healed.length} 条已经不违规了，跑 --update 把它们从基线删掉（基线只该变小）：${healed.slice(0, 6).join(' ')}`);
}
if (!fresh.length) {
  console.log('  ✓ 没有基线外的新违规');
  process.exit(0);
}
console.log(`  ✗ ${fresh.length} 个文件出现基线外违规：`);
for (const x of fresh.slice(0, 12)) console.log(`    ${x.file}  ${x.rules.join(',')}`);
if (fresh.length > 12) console.log(`    …还有 ${fresh.length - 12} 个`);
console.log('  规则：R1 不许 import src/bridge.js；R2 单文件 ≤800 行；R3 必须有测试或进覆盖率基线');
console.log('  确认是存量债就跑 --update 登记，别用改规则绕过。');
process.exit(1);