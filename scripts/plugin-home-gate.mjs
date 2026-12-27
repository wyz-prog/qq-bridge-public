// 插件归属闸：新增的 scripts/*.mjs 必须落在某个插件里，或者显式声明它是核心。
//
// 为什么要有它（用户 2026-12-23 的原话）：「以后我们提交的时候，尽量把各个功能都细分成
// 一个个小插件，而非一个主体」——但只靠口头约定必然会退回去，所以做成确定性判据：
// 一个新增脚本要进仓，必须回答一个问题——它是哪个插件的？或者它凭什么不是插件？
// 答案写在批次清单的 "core" 字段里（一句话理由），和 net-zero（新增必须同步减负）同一个位置。
//
// 判据（fail-closed，宁可拦错也不放过）：
//   · 只看**新增**的 scripts/*.mjs（顶层），测试（test-*.mjs）、内部依赖（lib/、checks/）不在其列；
//   · 文件被某个 plugins/<name>/manifest.json 的 files 引用 → 放行（它属于那个插件）；
//   · 否则批次清单必须有非空 core → 放行并提示；没有 → 退出 1，告诉人两条修法。
//
// 用法：node scripts/plugin-home-gate.mjs --staged   （pre-commit 里调）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBin } from './lib/git-bin.mjs';

const GIT_BIN = gitBin();
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PLUGINS_DIR = path.join(ROOT, 'plugins');

const git = (args) => spawnSync(GIT_BIN, ['-c', 'core.quotepath=false', ...args], { cwd: ROOT, encoding: 'utf8', windowsHide: true });

function pluginOwnedFiles() {
  const owned = new Map(); // 源路径 → 插件名
  if (!fs.existsSync(PLUGINS_DIR)) return owned;
  for (const d of fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const mf = path.join(PLUGINS_DIR, d.name, 'manifest.json');
    if (!fs.existsSync(mf)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
      for (const from of Object.keys(m.files || {})) owned.set(from.replace(/\\/g, '/'), m.name);
    } catch { /* manifest 坏了由上层的导出器/清单自检报，这里不重复 */ }
  }
  return owned;
}

/** 需要归属的"新增脚本"：scripts 顶层 .mjs，排除测试与内部依赖目录。 */
const needsHome = (rel) => /^scripts\/[^/]+\.mjs$/.test(rel) && !/^scripts\/test-[^/]*\.mjs$/.test(rel);

function coreDeclared() {
  const batch = process.env.COMMIT_BATCH;
  if (!batch) return '';
  try {
    const raw = JSON.parse(fs.readFileSync(batch, 'utf8').replace(/^\uFEFF/, ''));
    const c = raw.core;
    if (typeof c === 'string' && c.trim()) return c.trim();
    if (Array.isArray(c) && c.join('').trim()) return c.join('；');
  } catch { /* 批次清单坏了由 change-risk-gate 报 */ }
  return '';
}

function main() {
  const stagedOnly = process.argv.includes('--staged');
  // 默认分支看「最近一次提交新增了什么」：用 `git show HEAD`，不是 `diff HEAD~1`——
  // 后者比较的是 HEAD~1 和工作区（会把未提交的新脚本算成本次提交、把已提交又删掉的漏掉），
  // 而且在浅克隆/首提交上 HEAD~1 不存在会直接 exit 128 被当成"被拦"。
  // 2026-12-24 改（审查建议 1ea954d，收中）：补 -m --first-parent —— 合并提交默认是空组合差异，
  // 分支带进来的新增插件文件会静默放行；按第一父比对后它们仍以 A 列出，普通提交与根提交行为不变。
  const args = stagedOnly ? ['diff', '--cached', '--name-only', '--diff-filter=A'] : ['show', '-m', '--first-parent', '--name-only', '--diff-filter=A', '--pretty=format:', 'HEAD'];
  const r = git(args);
  if (r.status !== 0) {
    // 拿不到改动集合时不要装作通过：说清拿不到，交给人判断
    console.error(`✘ plugin-home-gate：拿不到新增文件清单（git ${args.join(' ')} 退出 ${r.status}）`);
    process.exit(1);
  }
  const added = (r.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const candidates = added.filter(needsHome);
  if (!candidates.length) {
    console.log('[plugin-home-gate] 本次没有新增顶层的 scripts/*.mjs，跳过');
    return;
  }
  const owned = pluginOwnedFiles();
  const orphans = candidates.filter((f) => !owned.has(f));
  if (!orphans.length) {
    for (const f of candidates) console.log(`[plugin-home-gate] ✅ ${f} 属于插件 ${owned.get(f)}`);
    return;
  }
  const core = coreDeclared();
  if (core) {
    for (const f of orphans) console.log(`[plugin-home-gate] ✅ ${f} 声明为核心：${core}`);
    return;
  }
  console.error('✘ plugin-home-gate：下面这些新增脚本没有插件归属，也没声明是核心');
  for (const f of orphans) console.error(`   - ${f}`);
  console.error('   两条修法，选一条：');
  console.error('   ① 做成插件：在 plugins/<name>/manifest.json 的 files 里登记它（内部结构 = 导出结构，公开仓直接按插件发）；');
  console.error('   ② 确实是核心工具（导出器、闸、协调器这类）：在本笔批次清单里写 "core": "一句话理由"。');
  process.exit(1);
}

main();
