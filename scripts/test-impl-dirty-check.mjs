#!/usr/bin/env node
// ⑯ 被测实现未入库闸（2026-12-21）
//
// 现场根因：scripts/test-tool-loop-breaker.mjs 入库了，但它测的
// src/mux/mux-handle-tool-events.js 里的熔断实现还躺在工作树（M 未暂存）。
// 本机全绿（跑的是工作树版本），CI 检出的是索引/HEAD 版本 —— 没有熔断代码，
// 2~6 号用例全红。这一类「本机绿、CI 红」不是代码错，是**提交面与验证面不是同一份文件**。
//
// 判定：staged 的测试脚本，逐条解析它的相对 import / require / 动态 import：
//   ① 依赖在索引里根本不存在 → 一定红（CI 拿不到这个文件）
//   ② 依赖在索引里存在，但工作树比索引新（unstaged 改动）→ 验证面≠提交面
// 两种情况都拦。依赖同时也在本笔暂存里则放行（索引版本就是新版本）。
//
// 逃逸：ALLOW_IMPL_DRIFT=1（只在你确认「这份脏改动与测试无关」时用，会打在钩子日志里）

import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const SPEC_RE = /(?:^|[^\w$])(?:import|export)\s[^'"()]*?from\s*['"]([^'"]+)['"]|(?:^|[^\w$])import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^\w$])require\s*\(\s*['"]([^'"]+)['"]\s*\)/gm;

// 只留代码：注释、模板字符串里的夹具代码（import … 文本）不算依赖。
function stripNonCode(text) {
  const s = String(text ?? '');
  let out = '';
  let i = 0;
  const skipTemplate = () => {
    i += 1;
    let depth = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`' && depth === 0) { i += 1; return; }
      if (ch === '`') { skipTemplate(); continue; }
      if (ch === '$' && s[i + 1] === '{') { depth += 1; i += 2; continue; }
      if (depth > 0 && ch === '}') { depth -= 1; i += 1; continue; }
      i += 1;
    }
  };
  while (i < s.length) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i += 1; continue; }
    if (c === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i += 1; i += 2; continue; }
    if (c === '`') { skipTemplate(); out += ' '; continue; }
    out += c;
    i += 1;
  }
  return out;
}

export function extractRelativeSpecs(text) {
  const code = stripNonCode(text);
  const out = [];
  SPEC_RE.lastIndex = 0;
  let m;
  while ((m = SPEC_RE.exec(code)) !== null) {
    const spec = m[1] ?? m[2] ?? m[3] ?? '';
    if (spec.startsWith('.')) out.push(spec);
  }
  return [...new Set(out)];
}

function resolveDep(testPath, spec, indexPaths) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(testPath), spec));
  const tries = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, `${base}/index.js`, `${base}/index.mjs`];
  for (const t of tries) if (indexPaths.has(t)) return t;
  return base;
}

// 纯函数：把 git 侧的事实喂进来，便于单测。
export function analyze({ stagedTests = [], stagedPaths = [], indexPaths = new Set(), dirtyPaths = new Set(), readIndex = () => '' }) {
  const staged = new Set(stagedPaths);
  const problems = [];
  for (const test of stagedTests) {
    const specs = extractRelativeSpecs(readIndex(test));
    for (const spec of specs) {
      const dep = resolveDep(test, spec, indexPaths);
      if (!indexPaths.has(dep)) {
        problems.push({ test, dep, kind: 'missing', detail: `${dep} 不在索引里（CI 检不到，必然红）` });
        continue;
      }
      if (staged.has(dep)) continue;
      if (dirtyPaths.has(dep)) {
        problems.push({ test, dep, kind: 'drift', detail: `${dep} 工作树比索引新（本机验证的是工作树版本）` });
      }
    }
  }
  return problems;
}

function git(args) {
  const r = spawnSync(GIT_BIN, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${(r.stderr || '').trim()}`);
  return r.stdout;
}

function main() {
  const stagedPaths = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
    .split('\n').map((s) => s.trim()).filter(Boolean);
  const stagedTests = stagedPaths.filter((p) => /^scripts\/test-[^/]+\.mjs$/.test(p));
  if (!stagedTests.length) {
    console.log('[impl-dirty] 本笔没有测试脚本，跳过');
    return 0;
  }
  const indexPaths = new Set(
    git(['ls-files']).split('\n').map((s) => s.trim()).filter(Boolean),
  );
  const dirtyPaths = new Set(
    git(['diff', '--name-only']).split('\n').map((s) => s.trim()).filter(Boolean),
  );
  const readIndex = (p) => {
    const r = spawnSync(GIT_BIN, ['show', `:${p}`], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    return r.status === 0 ? r.stdout : '';
  };
  // 自测夹具：本闸自己的回归文件里必然写满 '../src/x.js' 这种假依赖，按标记跳过（只在代码位置检查）。
  // 2026-12-21：标记统一成「任意行注释里出现 self-fixtures」—— 各道闸的自测文件本来就各写各的前缀
  // （impl-dirty-gate: / import-exports-gate: …），只认单一前缀会把同类自测文件挡在提交外。
  const selfFixtures = stagedTests.filter((t) => /^\s*\/\/.*\bself-fixtures\b/m.test(readIndex(t)));
  if (selfFixtures.length) console.log(`[impl-dirty] 跳过自测夹具：${selfFixtures.join(', ')}`);
  const targets = stagedTests.filter((t) => !selfFixtures.includes(t));
  if (!targets.length) {
    console.log('[impl-dirty] 本笔只有自测夹具，跳过');
    return 0;
  }

  const problems = analyze({ stagedTests: targets, stagedPaths, indexPaths, dirtyPaths, readIndex });
  if (!problems.length) {
    console.log(`[impl-dirty] ✓ ${targets.length} 个测试脚本的依赖都在索引里且无未暂存改动`);
    return 0;
  }
  if (process.env.ALLOW_IMPL_DRIFT === '1') {
    console.log(`[impl-dirty] ⚠ 放行（ALLOW_IMPL_DRIFT=1）：${problems.length} 处未入库/未暂存依赖`);
    return 0;
  }
  console.log('[impl-dirty] ✗ 测试被测的实现没进这一笔，CI 会是红的（本机绿≠CI 绿）：');
  for (const p of problems) console.log(`  - ${p.test} → ${p.detail}`);
  console.log('  修法：把这几个依赖一起 git add 进本笔；确认无关就带 ALLOW_IMPL_DRIFT=1 显式放行。');
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main());
  } catch (error) {
    console.log(`[impl-dirty] ✗ 自身出错：${error?.message ?? error}`);
    process.exit(1);
  }
}
