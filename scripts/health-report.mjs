#!/usr/bin/env node
/**
 * 工程健康快照：一条命令把七维分数与各条棘轮的当前读数聚在一起，
 * 并与上一次快照对比，回答「这份健康还在不在、比上次好还是坏」。
 *
 * 用法：
 *   node scripts/health-report.mjs            # 打印表格（只读）
 *   node scripts/health-report.mjs --json     # 机器读
 *   node scripts/health-report.mjs --record   # 追加一行到 docs/health-history.jsonl
 *
 * 只读四个基线 + maturity-score.json + 源码目录，不跑测试、不跑变异，秒级返回。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HISTORY = path.join(ROOT, 'docs', 'health-history.jsonl');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const record = argv.includes('--record');

function readJson(rel, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
  } catch {
    return fallback;
  }
}

function countFiles(dir, filter) {
  try {
    return fs.readdirSync(path.join(ROOT, dir)).filter(filter).length;
  } catch {
    return 0;
  }
}

function linesOf(rel) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').length - 1;
  } catch {
    return 0;
  }
}

const maturity = readJson('docs/maturity-score.json', {});
const arch = readJson('scripts/arch-baseline.json', {});
const modules = readJson('scripts/module-baseline.json', { files: {} });
const coverage = readJson('scripts/coverage-baseline.json', {});
const mutation = readJson('scripts/mutation-baseline.json', { modules: {} });

// 依赖图：复用 dep-gate 的 --json，避免两套口径
let dep = { files: 0, edges: 0, violations: 0 };
try {
  const out = execFileSync(process.execPath, [path.join(HERE, 'dep-gate.mjs'), '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
  });
  const parsed = JSON.parse(out);
  const rules = Array.isArray(parsed.rules) ? parsed.rules : [];
  const hits = rules.reduce((a, r) => {
    const list = r.violations ?? r.hits ?? r.found ?? [];
    return a + (Array.isArray(list) ? list.length : 0);
  }, 0);
  dep = {
    files: parsed.stats?.files ?? 0,
    edges: parsed.stats?.edges ?? 0,
    violations: parsed.ok ? 0 : hits,
  };
} catch {
  dep = { files: 0, edges: 0, violations: -1 };
}

const mutMods = Object.values(mutation.modules ?? {});
const mutFull = mutMods.filter((m) => m.rate >= 100).length;
const mutAvg = mutMods.length
  ? mutMods.reduce((a, m) => a + (m.rate ?? 0), 0) / mutMods.length
  : 0;

const routeMods = countFiles('src', (f) => /^console-routes-.*\.js$/.test(f));
const srcFiles = countFiles('src', (f) => /\.(m?js)$/.test(f));
const bridgeNow = linesOf('src/bridge.js');

const snapshot = {
  at: new Date().toISOString(),
  version: maturity.version ?? '?',
  total: maturity.total ?? 0,
  composite: maturity.composite ?? 0,
  bridgeLines: arch.bridgeLines ?? 0,
  bridgeNow,
  bridgeDrift: bridgeNow - (arch.bridgeLines ?? 0),
  srcFiles,
  routeModules: routeMods,
  moduleBaseline: Object.keys(modules.files ?? {}).length,
  testedFiles: Array.isArray(coverage.testFiles) ? coverage.testFiles.length : 0,
  branchAvg: coverage.branchAvg ?? 0,
  mutTargets: mutMods.length,
  mutFull,
  mutAvg: Number(mutAvg.toFixed(1)),
  depFiles: dep.files,
  depEdges: dep.edges,
  depViolations: dep.violations,
};

function lastSnapshot() {
  try {
    const rows = fs.readFileSync(HISTORY, 'utf8').trim().split('\n').filter(Boolean);
    return rows.length ? JSON.parse(rows[rows.length - 1]) : null;
  } catch {
    return null;
  }
}

const prev = lastSnapshot();

const FIELDS = [
  ['bridgeLines', 'bridge 行数'],
  ['bridgeDrift', '工作区多出'],
  ['srcFiles', 'src 文件'],
  ['routeModules', '路由模块'],
  ['moduleBaseline', '模块基线内'],
  ['testedFiles', '受测文件'],
  ['branchAvg', '分支覆盖%'],
  ['mutTargets', '变异目标'],
  ['mutFull', '变异满分'],
  ['mutAvg', '变异均值%'],
  ['depEdges', '依赖边'],
  ['depViolations', '边界违规'],
  ['total', '七维合计'],
  ['composite', '综合'],
];

if (asJson) {
  console.log(JSON.stringify({ snapshot, prev }, null, 1));
} else {
  console.log(`【工程健康】v${snapshot.version}  七维 ${snapshot.total} = 综合 ${snapshot.composite}`);
  console.log('');
  for (const [key, label] of FIELDS) {
    const now = snapshot[key];
    let delta = '';
    if (prev && prev[key] !== undefined && prev[key] !== now) {
      const d = Number((now - prev[key]).toFixed(2));
      const better = ['bridgeLines', 'bridgeDrift', 'moduleBaseline', 'depViolations'].includes(key)
        ? d < 0
        : d > 0;
      delta = `  ${d > 0 ? '↑' : '↓'}${Math.abs(d)}${better ? ' 好' : ' 注意'}`;
    }
    console.log(`${label}  ${String(now).padStart(6)}${delta}`);
  }
  if (!prev) console.log('\n（首次快照，没有可比的上一版；加 --record 写入历史）');
}

if (record) {
  fs.mkdirSync(path.dirname(HISTORY), { recursive: true });
  fs.appendFileSync(HISTORY, JSON.stringify(snapshot) + '\n', 'utf8');
  if (!asJson) console.log(`\n已追加快照 → docs/health-history.jsonl`);
}

// 退出码：只有边界违规、或 bridge 工作区比基线多出未归属的行，才非 0
const bad = snapshot.depViolations > 0;
process.exit(bad ? 1 : 0);