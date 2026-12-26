#!/usr/bin/env node
// 变更治理：单次提交的改动量上限。
// 社区口径（Google 小 CL）：一次改动 100~250 行、只做一件事；超过几百行就开始"审的人看不懂、
// 回滚的人不敢回"。我们这里只做两件事：
//   1) 提醒：>250 行改动就念一句"这不是小 CL 了，说明它是几件事拼起来的"；
//   2) 判红：>800 行且不是纯文档/纯基线，就红——这种提交出问题时没法回滚一半。
// 白名单存在的理由：生成物和大文档天然大（ADR 汇编、基线重写），不该逼人拆。
// 用法：node scripts/commit-size.mjs [--json] [--at=<sha>] [--allow-warn]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WARN_LINES = 250;
const FAIL_LINES = 800;

// ---------------------------------------------------------------- 纯函数（自测用）

/** 极简 glob：** 跨目录，* 不跨 /，其余按字面量转义。 */
export function matchGlob(file, pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('^' + escaped.replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
  return re.test(file);
}

/** 这次提交算不算"纯生成物"。全部路径命中白名单才算。 */
export function isAllAllowlisted(files, globs) {
  if (!files.length) return false;
  return files.every((f) => globs.some((g) => matchGlob(f, g)));
}

/**
 * 判定一次提交。
 * @param {{added:number, deleted:number, files:string[]}} diff
 * @param {string[]} globs 白名单 glob
 * @returns {{level:'ok'|'warn'|'fail', lines:number, why:string}}
 */
export function judge(diff, globs) {
  const lines = (diff.added || 0) + (diff.deleted || 0);
  const allowed = isAllAllowlisted(diff.files || [], globs);
  if (lines > FAIL_LINES && !allowed) {
    return {
      level: 'fail',
      lines,
      why: `改动 ${lines} 行超过 ${FAIL_LINES} 行硬上限，且不是纯文档/基线——这种提交出问题时没法只回滚一半，请拆成几次小提交`,
    };
  }
  if (lines > FAIL_LINES && allowed) {
    return { level: 'ok', lines, why: `改动 ${lines} 行，全部命中白名单（文档/生成物），放行` };
  }
  if (lines > WARN_LINES) {
    return {
      level: 'warn',
      lines,
      why: `改动 ${lines} 行超过小 CL 建议值 ${WARN_LINES} 行：如果它其实是几件事拼起来的，下次拆开`,
    };
  }
  return { level: 'ok', lines, why: `改动 ${lines} 行，属于小 CL` };
}

/** 镜像仓的 sync 提交：整棵树 squash 出来的，一次 diff 混着多个人的提交。 */
export function isMirrorSyncCommit(subject) {
  return /^sync: qq-bridge@[0-9a-f]{7,}/.test(subject || '');
}

// ---------------------------------------------------------------- git

function git(args) {
  return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', windowsHide: true }).trim();
}

function readDiff(at) {
  const sha = at || git(['rev-parse', 'HEAD']);
  const hasParent = (() => {
    try {
      git(['rev-parse', '--verify', `${sha}~1`]);
      return true;
    } catch {
      return false;
    }
  })();
  const range = hasParent ? [`${sha}~1`, sha] : ['--root', sha];
  const out = git(['diff', '--numstat', ...range]);
  let added = 0;
  let deleted = 0;
  const files = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [a, d, ...rest] = line.split('\t');
    const name = rest.join('\t');
    if (!name) continue;
    added += Number(a) || 0;
    deleted += Number(d) || 0;
    files.push(name);
  }
  const subject = git(['log', '-1', '--format=%s', sha]);
  return { sha: sha.slice(0, 7), subject, added, deleted, files };
}

function loadGlobs() {
  const file = path.join(ROOT, 'scripts', 'commit-size-allow.json');
  if (!fs.existsSync(file)) return [];
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(j.globs) ? j.globs : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- main

function main() {
  const args = process.argv.slice(2);
  const at = (args.find((a) => a.startsWith('--at=')) || '').slice('--at='.length) || '';
  const diff = readDiff(at);
  const globs = loadGlobs();

  // 镜像仓的提交是「整棵树 squash 出来的一条 sync 提交」，一次 diff 里混着好几个人的提交。
  // 在这种提交上量体量，红的是「这一段时间所有人加起来的量」，不是哪个提交太大——
  // 2026-12-14 实测：本单 387 行 / 9 文件，镜像上却报 842 行 / 16 文件（含并行线两个 memory 提交）。
  // 所以这条判据的执行点挪到 scripts/commit-own.mjs（本地提交时就拦），这里只把事实说出来。
  const isMirrorSync = isMirrorSyncCommit(diff.subject);
  const v = isMirrorSync
    ? {
      level: 'ok',
      lines: (diff.added || 0) + (diff.deleted || 0),
      why: '镜像 squash 提交，单提交体量不可量（含多个人的提交）；该判据在 commit-own 提交时执行',
    }
    : judge(diff, globs);

  if (args.includes('--json')) {
    console.log(JSON.stringify({ ...diff, ...v, mirrorSync: isMirrorSync }, null, 2));
    process.exit(v.level === 'fail' ? 1 : 0);
  }

  const icon = v.level === 'ok' ? '✅' : v.level === 'warn' ? '⚠' : '✗';
  console.log(`【提交体量】${diff.sha} ${diff.subject}`);
  console.log(`  ${icon} +${diff.added}/-${diff.deleted} = ${v.lines} 行，${diff.files.length} 个文件`);
  console.log(`  ${v.why}`);
  if (v.level === 'warn' && diff.files.length) {
    console.log(`  最大 5 个：${diff.files.slice(0, 5).join('、')}`);
  }
  // warn 默认不判红：老仓库历史提交本来就大，拿它卡 CI 只会被 --allow-warn 一路绕过。
  process.exit(v.level === 'fail' ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();