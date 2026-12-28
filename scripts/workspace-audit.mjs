#!/usr/bin/env node
/**
 * workspace-audit.mjs — 工作区清账体检（2026-12-12）
 *
 * 为什么要有：共用一个工作区时，没人主动看 `git status`，欠账就会从几行涨到几百个文件，
 * 最后连"这坨是谁的"都说不清。这个工具只做一件事：把欠账按顶层目录和年龄摊开，
 * 让清账从"感觉很多"变成"这周该清这 3 个目录"。
 *
 * 用法：
 *   node scripts/workspace-audit.mjs
 *   node scripts/workspace-audit.mjs --top 20 --json
 * 退出码恒为 0（体检不判红；要判红请用 commit-scope-check）。
 */
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const TOP = Number(argOf('--top', '15')) || 15;
const AS_JSON = argv.includes('--json');

const r = spawnSync(GIT_BIN, ['status', '--porcelain', '-uall'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
if (r.status !== 0) { console.error(`git status 失败：${r.stderr}`); process.exit(0); }
const rows = r.stdout.split('\n').filter(Boolean).map((line) => {
  const code = line.slice(0, 2);
  const p = line.slice(3);
  return { code, path: p, domain: p.includes('/') ? p.split('/')[0] : '(root)' };
});

const now = Date.now();
const ageOf = (p) => {
  try { return now - fs.statSync(path.join(ROOT, p)).mtimeMs; } catch { return 0; }
};
const bucket = (ms) => (ms < 86400000 ? '今天' : ms < 7 * 86400000 ? '7 天内' : ms < 30 * 86400000 ? '30 天内' : '超过 30 天');

const byDomain = new Map();
const byAge = new Map();
for (const row of rows) {
  const d = byDomain.get(row.domain) || { domain: row.domain, M: 0, D: 0, U: 0, total: 0 };
  if (row.code.includes('D')) d.D += 1;
  else if (row.code === '??') d.U += 1;
  else d.M += 1;
  d.total += 1;
  byDomain.set(row.domain, d);
  const b = bucket(ageOf(row.path));
  byAge.set(b, (byAge.get(b) || 0) + 1);
}
const domains = [...byDomain.values()].sort((a, b) => b.total - a.total).slice(0, TOP);
const out = { total: rows.length, byStatus: {
  modified: rows.filter((x) => x.code !== '??' && !x.code.includes('D')).length,
  deleted: rows.filter((x) => x.code.includes('D')).length,
  untracked: rows.filter((x) => x.code === '??').length,
}, byAge: Object.fromEntries(byAge), domains };

if (AS_JSON) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}
console.log(`工作区体检 — 共 ${out.total} 项：改 ${out.byStatus.modified} / 删 ${out.byStatus.deleted} / 未跟踪 ${out.byStatus.untracked}`);
console.log(`  年龄：${Object.entries(out.byAge).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
console.log(`  ${'目录'.padEnd(18)} 改    删    新`);
for (const d of domains) console.log(`  ${d.domain.padEnd(18)} ${String(d.M).padEnd(5)} ${String(d.D).padEnd(5)} ${d.U}`);
console.log('  清账建议：先处理「超过 30 天」的目录；知识库单独一单并重建 index；噪音目录进 .gitignore。');
process.exit(0);
