#!/usr/bin/env node
// 全历史密钥扫描 · 周巡检入口（2026-11-24）。
//
// 为什么不是直接 `secret-scan.mjs --history` 挂计划任务：
// 历史里已知有 2 条真泄露（config.json.after-20261030-membudget 的 accessToken /
// consoleToken，案例 20261120-secret-history-leak），在轮换或清史之前，直接扫
// **每周都会红**。长期红的检查等于没有检查。
//
// 已知项用 gitleaks 官方 `--baseline-path` 忽略（8.19+，实测 8.30.1 支持，
// 且 `--redact` 生成的基线里 Secret/Match 都是 REDACTED，不含明文）：
//   scripts/secret-history-baseline.json
// 只有**新增**才 exit 1。基线不是消音器：加条目前必须先确认真泄露、已登记
// owner-todo，并在 knowledge-base 留档。
//
// 用法：
//   node scripts/secret-history-scan.mjs
//   SECRET_HISTORY_BASELINE=<空基线> node scripts/secret-history-scan.mjs   # 自测"有新增"路径
// 退出码：0 = 无新增（允许已知项）｜1 = 有新增｜2 = 环境错误（gitleaks 缺失/报告解析失败）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = process.env.SECRET_HISTORY_BASELINE
  || path.join(REPO, 'scripts', 'secret-history-baseline.json');
const LAST_FILE = path.join(REPO, 'state', 'secret-history-last.json');
const REPORT_FILE = path.join(REPO, 'state', 'secret-history-report.json');

/** 与 secret-scan.mjs 同一套查找顺序（优先本机约定目录，其次 PATH）。 */
function findGitleaks() {
  const cands = [
    process.env.GITLEAKS_BIN,
    path.join(os.homedir(), '.workbuddy', 'bin', 'gitleaks', 'gitleaks.exe'),
    path.join(os.homedir(), '.workbuddy', 'bin', 'gitleaks.exe'),
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  const probe = spawnSync('gitleaks', ['version'], { encoding: 'utf8', windowsHide: true });
  return probe.status === 0 ? 'gitleaks' : null;
}

const bin = findGitleaks();
if (!bin) {
  console.error('[secret-history] WARN 未找到 gitleaks，本次未扫历史（不是"干净"，是"没跑"）');
  process.exit(2);
}

let knownCount = 0;
if (fs.existsSync(BASELINE)) {
  try {
    const b = JSON.parse(fs.readFileSync(BASELINE, 'utf8').replace(/^\uFEFF/, ''));
    knownCount = Array.isArray(b) ? b.length : 0;
  } catch {
    console.error(`[secret-history] 基线文件解析失败：${BASELINE}`);
    process.exit(2);
  }
} else {
  console.error(`[secret-history] WARN 基线缺失（${BASELINE}），本次把所有历史命中都算新增`);
}

const args = [
  'git', REPO,
  '--redact', '--no-banner',
  '--report-format', 'json',
  '--report-path', REPORT_FILE,
  '--exit-code', '0', // 由本脚本决定退出码
];
const cfg = path.join(REPO, '.gitleaks.toml');
if (fs.existsSync(cfg)) args.push('--config', cfg);
if (fs.existsSync(BASELINE)) args.push('--baseline-path', BASELINE);

const run = spawnSync(bin, args, { cwd: REPO, encoding: 'utf8', timeout: 300000 });
if (run.error) {
  console.error(`[secret-history] gitleaks 运行失败：${run.error.message}`);
  process.exit(2);
}

let fresh = [];
try {
  const raw = fs.readFileSync(REPORT_FILE, 'utf8');
  fresh = raw.trim() ? JSON.parse(raw) : [];
} catch (e) {
  console.error(`[secret-history] 报告解析失败：${e.message}`);
  process.exit(2);
} finally {
  try { fs.unlinkSync(REPORT_FILE); } catch {}
}
if (!Array.isArray(fresh)) {
  console.error('[secret-history] 报告格式异常（不是数组）');
  process.exit(2);
}

const rows = fresh.map((f) => ({
  rule: f.RuleID,
  file: f.File,
  line: f.StartLine,
  commit: String(f.Commit ?? '').slice(0, 8),
}));

console.log(`[secret-history] ${new Date().toISOString()} 新增 ${rows.length} 条｜基线已忽略 ${knownCount} 条`);
for (const r of rows) {
  console.log(`  [新增] ${r.rule}｜${r.file}:${r.line}｜commit ${r.commit || '?'}`);
}
if (rows.length) {
  console.error('[secret-history] 有新增泄露：先确认是不是真凭据；是真的先轮换再改代码，不要只加基线。');
}

try {
  fs.mkdirSync(path.dirname(LAST_FILE), { recursive: true });
  fs.writeFileSync(LAST_FILE, JSON.stringify({
    ts: new Date().toISOString(),
    known: knownCount,
    fresh: rows.length,
    rows,
  }, null, 2) + '\n', 'utf8');
} catch {}

process.exit(rows.length ? 1 : 0);
