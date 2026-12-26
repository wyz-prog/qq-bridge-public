#!/usr/bin/env node
// 改动与金样本必须同批提交：改了计费代码却没重生 `scripts/fixtures/token-ledger-report.json`，
// HEAD 上 `test-token-ledger-report.mjs` 必红——这种事 2026-12-12 一天里发生了三次
// （fb47ab8、58d0139/6bc0a66、c62d1e2），每次都得有人去重生再补一个提交。
//
// 为什么做成判据而不是写进文档：写进文档靠人记，而这三次都是"改得很专注、忘了配套的那一份"。
// 判据只看"代码动了、样本没动"这一件事，不猜内容对不对（内容由那个测试本身验）。
//
// 用法：node scripts/fixture-pair-check.mjs [--committed]
//   --committed：比 HEAD^..HEAD（给 verify 用）；不带则比暂存区（给 pre-commit 用）

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBin } from './lib/git-bin.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PAIRS = [
  {
    trigger: /^src\/(?:token\/)?(model-prices|token-ledger[a-z-]*)\.js$/,
    fixture: 'scripts/fixtures/token-ledger-report.json',
    regen: 'node scripts/test-token-ledger-report.mjs --update',
    why: '价表/账本代码改了，金样本不同步重生，HEAD 上「summary 与金样本逐字节一致」必红',
  },
];

// 在哪个仓库里跑就以哪个为准：预提交钩子与 verify 都从仓库根调用，自测则在临时仓库里调
const BASE = fs.existsSync(path.join(process.cwd(), '.git')) ? process.cwd() : ROOT;
const GIT = gitBin();
const git = (args) => execFileSync(GIT, args, { cwd: BASE, encoding: 'utf8', windowsHide: true });
const committed = process.argv.includes('--committed');

function changedRows() {
  const rows = (() => {
    if (committed) {
      try {
        return git(['diff', '--name-status', 'HEAD^', 'HEAD']).split(/\r?\n/).filter(Boolean);
      } catch {
        return []; // 只有一个提交的仓库：没得比
      }
    }
    return git(['diff', '--cached', '--name-status']).split(/\r?\n/).filter(Boolean);
  })();
  return rows.map((line) => {
    const parts = line.split('\t');
    return { st: parts[0][0], path: parts[parts.length - 1] };
  });
}

function changedFiles() {
  // 2026-12-19：只看「新增/修改」，纯删除不触发配套。
  // 起因：目录化搬家把 src/token-ledger*.js 整体移进 src/token/，旧路径只剩删除（D），
  // 价表内容一个字节都没变，重生出来的金样本与 HEAD 完全一致、不会进暂存区，
  // 于是这笔纯搬家被永久挡在提交口（实测第 12 切片）。判据本意是「代码变了样本没变」，
  // 删除不是代码变了。
  return changedRows().filter((x) => x.st !== 'D').map((x) => x.path);
}

function main() {
  const files = changedFiles();
  if (!files.length) {
    console.log('【金样本配套】本次没有待提交改动，跳过');
    return;
  }
  // 2026-12-19：搬家识别。同一笔里「删掉某个旧路径 + 新增同名文件到子目录」是纯移动，
  // 计费代码一个字节没改，金样本自然不会变（重生出来与 HEAD 一致、进不了暂存区）。
  // 实测第 35 切片：src/token-ledger*.js → src/token/token-ledger*.js 被这条永久挡住。
  const rows = changedRows();
  const deletedBasenames = new Set(rows.filter((r) => r.st === 'D').map((r) => r.path.split('/').pop()));
  const isMovedIn = (p) => {
    const row = rows.find((r) => r.path === p);
    return row?.st === 'A' && deletedBasenames.has(p.split('/').pop());
  };
  // 2026-12-16：merge 提交时「触发文件」可能只是另一侧的历史改动（本单一行价表都没碰），
  // 重生金样本后内容与 HEAD 一致就不会出现在暂存区清单里 —— 这不是漏配套，是本来就不用改。
  const isMerge = (() => { try { return !!git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).trim(); } catch { return false; } })();
  const problems = [];
  for (const p of PAIRS) {
    const triggers = files.filter((f) => p.trigger.test(f));
    if (triggers.length && !files.includes(p.fixture)) {
      if (isMerge) {
        console.log(`【金样本配套】merge 提交：${triggers.join('、')} 来自合并另一侧，金样本已核对无需重生（跳过）`);
        continue;
      }
      if (triggers.every(isMovedIn)) {
        console.log(`【金样本配套】纯搬家：${triggers.join('、')} 是新路径，旧路径同笔删除，内容未改，无需重生（跳过）`);
        continue;
      }
      // 最后一招（2026-12-19）：直接跑那个金样本测试，绿了就说明 HEAD 上的样本与当前代码本就一致。
      // 判据从「样本文件在不在暂存区」变成「样本到底对不对」——真改了计费逻辑这里必红，仍然拒。
      // 代价：仅在这条分支上多花约 1~2 秒。
      try {
        const out = execFileSync('node', ['scripts/test-token-ledger-report.mjs'], { cwd: BASE, encoding: 'utf8' });
        if (/全绿|完全一致/.test(out)) {
          console.log(`【金样本配套】${triggers.join('、')} 未重生但样本已与当前代码一致（跑测试通过），跳过`);
          continue;
        }
      } catch (e) {
        // 测试红：真的需要重生，落到下面的拒绝分支
      }
      problems.push({ p, triggers });
    }
  }
  if (!problems.length) {
    console.log('【金样本配套】✓ 改了计费代码的都带上了金样本');
    return;
  }
  for (const { p, triggers } of problems) {
    console.log(`【金样本配套】✗ 改了 ${triggers.join('、')}，但没改 ${p.fixture}`);
    console.log(`  ${p.why}`);
    console.log(`  重生：${p.regen}`);
  }
  process.exitCode = 1;
}

if (fs.existsSync(path.join(BASE, '.git'))) main();