#!/usr/bin/env node
/**
 * net-zero-gate.mjs — 加新东西必须说清减掉了什么（2026-12-23）
 *
 * 用户原话：「每当加新机制的时候，不止会加，而且还要学会做减负，把淘汰掉的旧机制、旧代码清理掉。」
 * 这条规则以前只写在提示词里（memory: 每次新增/替换功能必须在同一轮写明「它替代了谁、删了哪个文件」），
 * 提示词不强制，实际结果是：加了 20 个脚本、删了 3 个，仓库越长越像屎山。
 *
 * 判据（确定性、可机器验收）：
 *   · 本笔暂存区里**新增**（A 态）代码文件（src/ scripts/ .githooks/），排除 test-* 与 handoff/
 *   · 若存在这类新增，批次清单里必须有非空的 `replaces` 或 `removes`，或 `netAdd`（写明为什么净增）
 *   · 三者都空 → 拦，并在提示里说清三条路怎么走
 *
 * 为什么只拦"新增"不拦"修改"：改一个已有文件天然不增加概念数量；净增的代价集中在"又多一个东西"。
 *
 * CLI：node scripts/net-zero-gate.mjs [--staged] [--batch=<清单>] [--list]
 *   退出码 0 = 过 / 1 = 净增没交代
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBin, repoRootOf } from './lib/git-bin.mjs';

// 仓根：先问 git，问不到才退回脚本相对位置（装成 npm 包时脚本上一级是 node_modules/<包名>）
const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = repoRootOf() || SCRIPT_ROOT;
const LIST_ONLY = process.argv.includes('--list');

function git(args) {
  const r = spawnSync(gitBin(), args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return { out: (r.stdout || '').trim(), status: r.status };
}

const batchArg = (process.argv.find((a) => a.startsWith('--batch=')) || '').slice(8);
const batchPath = batchArg || process.env.COMMIT_BATCH || '';

const CODE = /^(src|scripts|\.githooks)\//;
const EXEMPT = /(^|\/)test-|(^|\/)handoff\//;

// 新增文件：只认 A 态。
// 两个坑（2026-12-23 审查器 f7f5355 实测踩到）：
//   · 不能用 --no-renames：那样 git mv 会输出 D + A，纯改名被当成净增，逼人给改名编造 replaces。
//     默认的重命名检测会输出 R100<TAB>old<TAB>new，c[0]==='R' 自然不算净增。
//   · 必须 -c core.quotePath=false：默认 true 时非 ASCII 路径会被转义成 "src/\346\226\260..."，
//     c[1] 以引号开头、CODE 正则匹配不上 → 净增静默失效、闸形同虚设。
const st = git(['-c', 'core.quotePath=false', 'diff', '--cached', '--name-status']);
const added = st.out.split('\n').filter(Boolean)
  .map((l) => l.split('\t'))
  .filter((c) => c[0] === 'A' && CODE.test(c[1] || '') && !EXEMPT.test(c[1] || ''))
  .map((c) => c[1]);

if (!added.length) {
  console.log('✓ 本笔没有净增代码文件（改/删/搬都不算净增）');
  process.exit(0);
}

let batch = null;
if (batchPath) {
  try { batch = JSON.parse(fs.readFileSync(path.join(ROOT, batchPath.replace(/\\/g, '/')), 'utf8')); } catch { batch = null; }
}
const norm = (v) => (Array.isArray(v) ? v.filter(Boolean) : (typeof v === 'string' && v.trim() ? [v.trim()] : []));
const replaces = batch ? norm(batch.replaces) : [];
const removes = batch ? norm(batch.removes) : [];
const netAdd = batch ? String(batch.netAdd || '').trim() : '';

if (replaces.length || removes.length || netAdd) {
  console.log(`✓ 净增 ${added.length} 个代码文件，已交代：`
    + [replaces.length ? `替代 ${replaces.length} 项` : '', removes.length ? `删 ${removes.length} 项` : '', netAdd ? '净增理由' : ''].filter(Boolean).join(' / '));
  process.exit(0);
}

console.error(`✘ 本笔净增 ${added.length} 个代码文件，但没说清减掉了什么：`);
for (const f of added) console.error(`    + ${f}`);
console.error('');
console.error('三条路，选一条写进批次清单（handoff/batches/<本单>.json）：');
console.error('  1) "replaces": ["被这个新东西替代的旧脚本或旧机制"]');
console.error('  2) "removes":  ["本笔或同批删掉的旧文件"]');
console.error('  3) "netAdd":   "为什么必须净增（现有件确实做不到），一句话"');
console.error('');
console.error('依据：加新机制必须同时做减负——旧机制、旧代码要跟着清。只加不减，仓库会越来越像屎山。');
if (LIST_ONLY) process.exit(0);
process.exit(1);
