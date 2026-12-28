#!/usr/bin/env node
/**
 * commit-scope-check.mjs — 提交分账守卫（2026-12-12）
 *
 * 解决什么：多个 agent 共用一个工作区，随手 `git add -A` 会把知识库、别的功能线、
 * 调试截图和半成品一起打包，事后没人说得清一单里混了什么。
 *
 * 判据（任何一条 fail → exit 1）：
 *   ① 禁止路径：调试截图、logs/、_ref/、files/、verify-out.txt、*.bak-* 不许入库
 *   ② 知识库与代码混装：knowledge-base/ 不得与 src/ scripts/ config/ 同单
 *   ③ 单笔过大：>120 个文件或 >6000 行直接判红；>50 个文件或 >2000 行只警告
 *      纯语料批次（knowledge-base/ 或 data/）另设上限：>500 / >40000 判红，>400 / >30000 警告
 *   ④ 提交信息：传了 --message 时必须符合 Conventional Commits
 * 警告（exit 仍 0）：单笔跨 ≥4 个顶层目录（提示可能混线）
 *
 * 用法：
 *   node scripts/commit-scope-check.mjs                  # 检查暂存区
 *   node scripts/commit-scope-check.mjs --message "feat(coop): ..."
 *   node scripts/commit-scope-check.mjs --files "a.js,b.md"   # 测试用，不再读暂存区
 *   node scripts/commit-scope-check.mjs --json
 */
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const AS_JSON = argv.includes('--json');
const MESSAGE = argOf('--message', '');

function git(args) {
  const r = spawnSync(GIT_BIN, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout : '';
}

let files;
if (argOf('--files', '')) {
  files = argOf('--files', '').split(',').map((s) => s.trim()).filter(Boolean);
} else {
  files = git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
}
const numstat = argOf('--files', '') ? [] : git(['diff', '--cached', '--numstat']).split('\n').filter(Boolean);
const lines = numstat.reduce((a, l) => {
  const p = l.split('\t');
  return a + (Number(p[0]) || 0) + (Number(p[1]) || 0);
}, 0);

if (!files.length && !AS_JSON) {
  console.log('没有暂存的改动（空单不拦）');
  process.exit(0);
}

const FORBIDDEN = [
  { re: /^scripts\/data\/shots\//, why: '调试截图目录' },
  { re: /^logs\//, why: '运行日志' },
  { re: /^_ref\//, why: '参考材料目录' },
  { re: /^files\//, why: '临时文件目录' },
  { re: /^node_modules\//, why: '依赖目录' },
  { re: /^verify-out\.txt$/, why: '一次性输出' },
  { re: /\.bak-[^/]*$/, why: '备份文件' },
  { re: /\.(png|jpe?g)$/i, why: '截图/图片' },
];
const CODE_PREFIX = ['src/', 'scripts/', 'config/'];
const domainOf = (f) => {
  const p = f.split('/');
  return p.length > 1 ? p[0] : '(root)';
};

const fails = [];
const warns = [];

for (const f of files) {
  for (const rule of FORBIDDEN) {
    if (rule.re.test(f)) fails.push(`禁止路径：${f}（${rule.why}）`);
  }
}

const hasKb = files.some((f) => f.startsWith('knowledge-base/'));
const hasCode = files.some((f) => CODE_PREFIX.some((p) => f.startsWith(p)));
// 同上：merge 的暂存区是两侧历史的并集，「知识库和代码同一单」在这里是合并的必然结果。
const IS_MERGE = git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).trim().length > 0;
if (hasKb && hasCode && !IS_MERGE) fails.push('知识库与代码混装：knowledge-base/ 不能和 src/ scripts/ config/ 同一单，请拆两单');

// 纯语料批次：案例沉淀（knowledge-base/）与数据字典（data/）一次几十上百个文件是常态，
// 用代码的 120/6000 会逼人拆碎历史。但仍然设上限，避免把整库重导当一单
// （2026-12-12：244 条案例 250 文件 / 20517 行；黑话字典 2 文件 / 11943 行）。
const isBulk = (p) => p.startsWith('knowledge-base/') || p.startsWith('data/');
const kbOnly = files.length > 0 && files.every(isBulk);
// 2026-12-16：merge 提交天然带两侧全部历史（本次 629 文件 / 2.5 万行，其中 95% 是主仓
// 既有提交，不是这一单手写的）。用「人写一单」的 120/6000 会把「两个分支会师」判成
// 混装大单。merge 时跳过体量判据，安全类判据（禁止路径 / 知识库混装 / 提交信息）照旧。
const HARD = kbOnly ? { files: 500, lines: 40000 } : { files: 120, lines: 6000 };
const SOFT = kbOnly ? { files: 400, lines: 30000 } : { files: 50, lines: 2000 };
if (IS_MERGE) warns.push(`merge 提交（${files.length} 个文件 / ${lines} 行）：体量判据按合并场景跳过`);
else if (files.length > HARD.files || lines > HARD.lines) fails.push(`单笔过大：${files.length} 个文件 / ${lines} 行（硬上限 ${HARD.files} / ${HARD.lines}${kbOnly ? '，纯语料批次' : ''}）`);
else if (files.length > SOFT.files || lines > SOFT.lines) warns.push(`单笔偏大：${files.length} 个文件 / ${lines} 行（建议拆到 ${SOFT.files} / ${SOFT.lines} 以内）`);

const domains = [...new Set(files.map(domainOf))];
if (domains.length >= 4) warns.push(`跨 ${domains.length} 个顶层目录（${domains.join(' / ')}），确认不是混线打包`);

// 允许的 commit type 只写一份：正则与报错提示语共用，避免两处各抄一遍后漂移。
const CC_TYPES = 'feat|fix|test|docs|refactor|chore|perf|build|ci|style';

if (MESSAGE) {
  const ok = new RegExp(`^(${CC_TYPES})(\\([a-z0-9._-]+\\))?: .+`).test(MESSAGE);
  // 2026-12-25：同一个坑一晚上拦了两次（refactor(receipt, send)、fix(media, guard)）—— 原来的报错
  // 只说「不符合 Conventional Commits」，看不出是哪里错，人得去翻正则。直接把可抄的形和 scope
  // 的限制写出来：scope 只许一个词、不许逗号/空格/中文。
  if (!ok) fails.push(`提交信息不符合 Conventional Commits：${MESSAGE.slice(0, 60)}\n    可抄的形：type(scope): 一句话（type 限 ${CC_TYPES.split('|').join('/')}；scope 只许一个词，只认 [a-z0-9._-]，不能带逗号、空格或中文）`);
}

const out = { files: files.length, lines, domains, fails, warns, pass: fails.length === 0 };
if (AS_JSON) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`提交分账检查 — ${files.length} 个文件 / ${lines} 行 / ${domains.length} 个顶层目录`);
  for (const w of warns) console.log(`  ! ${w}`);
  for (const f of fails.slice(0, 20)) console.log(`  ✗ ${f}`);
  console.log(`  ${out.pass ? '✓ PASS' : '✗ FAIL'}`);
}
process.exit(out.pass ? 0 : 1);
// 见 ADR-0006：提交按目录分批，仓库只收「源码+判据+文档」，不收备份与个人内容。