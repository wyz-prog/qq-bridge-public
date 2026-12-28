#!/usr/bin/env node
/**
 * verify-head.mjs —— 用「只有 HEAD 内容」的干净工作树跑测试（2026-12-20）
 *
 * 为什么需要（今天这一类的第四次）：
 *   工作树里躺着一半没入库的改动时，本机跑测试是拿「新 src + 新断言」跑（全绿），
 *   而 CI 检出的是「新 src + 旧断言」或者「旧 src + 新断言」（必红）。
 *   于是每次都要等 4~7 分钟 CI、再回头查一遍「本机明明绿」。
 *   （实证：d349329 换代那次 CI 红在 test-chain-advance / batch33 / slim-layer1，
 *    原因全是测试侧改动没入库；再往前 96be7f1 那次红是 src 侧没入库。）
 *
 * 它做的事：
 *   在临时目录里 `git worktree add --detach <tmp> HEAD`，把 node_modules 链过去，
 *   在那一份「干净检出」里跑指定测试。测试红了就是「推上去也会红」，与本地缓存无关。
 *
 * 用法：
 *   node scripts/verify-head.mjs scripts/test-a.mjs scripts/test-b.mjs
 *   node scripts/verify-head.mjs --changed           # 自动挑工作树里改过的测试
 *   node scripts/verify-head.mjs --changed --keep    # 跑完留下临时检出，方便进去查
 *
 * 退出码：全绿 0；有红 1；环境建不起来 2。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBin } from './lib/git-bin.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

// 2026-12-21：钩子链（commit-own → pre-commit → post-commit → ci-sync）里跑本脚本时，
// 环境里带着 GIT_INDEX_FILE 等指向「事务临时索引」的变量。git 会拿它当自己的索引去建
// 新工作树，于是出现 `Unable to create '<tmp>/wt/.git/index.lock': No such file or directory`
// 这类只在自动推送链里出现、手工跑永远复现不了的失败（实测带 GIT_INDEX_FILE 会卡住）。
// 干净检出用的是 HEAD 的树，与调用方的索引无关 —— 这几个变量一律剥掉再喂给 git。
const GITENV_CLEAN = { ...process.env };
for (const k of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
  delete GITENV_CLEAN[k];
}
const KEEP = argv.includes('--keep');
const CHANGED = argv.includes('--changed');
const GIT = gitBin();

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: ROOT, env: GITENV_CLEAN, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...opts });

function headSha() {
  const r = run(GIT, ['rev-parse', 'HEAD']);
  if (r.status !== 0) return '';
  return (r.stdout || '').trim();
}

function changedTests() {
  const r = run(GIT, ['status', '--porcelain', '--untracked-files=all', '--', 'scripts']);
  if (r.status !== 0) return [];
  return (r.stdout || '')
    .split(/\r?\n/)
    .map((l) => l.slice(3).trim())
    .filter((f) => /^scripts\/test-.*\.mjs$/.test(f) && fs.existsSync(path.join(ROOT, f)));
}

let files = argv.filter((a) => !a.startsWith('--'));
// 2026-12-20：`--checks` 把「仓库体检13项」也放进干净检出里跑。
// 事由：这一轮 CI 上四项红，其中两项（工具白名单覆盖率、工具名一致性）是**体检脚本 import 的
// 导出只存在于未入库的工作副本**里——测试侧没问题，是判据自己也依赖未入库的代码。
// `--changed` 只挑 test-*.mjs，看不到这类；所以给一个「整套体检跑在 HEAD 上」的入口。
const CHECKS = argv.includes('--checks');
if (CHECKS) files = ['__check_all__'];
if (CHANGED) files = [...new Set([...files.filter((f) => f !== '__check_all__'), ...changedTests()])];
if (!files.length) {
  console.log('用法：node scripts/verify-head.mjs <scripts/test-*.mjs...> 或 --changed 或 --checks');
  process.exit(2);
}

const sha = headSha();
if (!sha) {
  console.log('✗ 取不到 HEAD（新仓库或没装 git？）');
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-head-'));
const wt = path.join(tmp, 'wt');
// 孤儿回收（2026-12-23 加）：被强杀（超时 / 关窗口 / IDE 停进程）时下面的 cleanup() 根本不会执行，
// 残下的 <tmp>/verify-head-xxxx/wt 会一直躺在 git worktree list 里；这些登记常是 locked，
// `worktree prune` 清不掉（目录还在）。2026-12-23 现场一次清出 17 个空壳目录。
// 判据只用「wt 超过 2 小时没动」，不看 pid —— pid 会被复用，按 pid 判死活可能误删别人的活树。
function sweepOrphanWorktrees() {
  let names = [];
  try { names = fs.readdirSync(os.tmpdir()); } catch { return; }
  const now = Date.now();
  for (const n of names) {
    if (!n.startsWith('verify-head-')) continue;
    const dir = path.join(os.tmpdir(), n);
    if (dir === tmp) continue;
    const w = path.join(dir, 'wt');
    let age;
    try { age = now - fs.statSync(w).mtimeMs; } catch { continue; }
    if (age < 2 * 60 * 60 * 1000) continue;
    // 清理单个孤儿失败不许拖垮整轮校验：sweepOrphanWorktrees 的调用点（104 行）没有外层 try，
    // 这里不接住就会让 verify-head 直接崩（一个坏 worktree 换掉整次校验）。与下一行 rmSync 的处理对称。
    try { run(GIT, ['worktree', 'remove', '--force', '--force', w]); } catch { /* 清不掉就交给下面的 prune / 下次再来 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉就下次再来 */ }
  }
}
sweepOrphanWorktrees();
// 残留登记（上一轮被强杀、目录已删）会让 add 直接失败：先 prune 一次。
// prune 只清「工作树目录已经不在了」的登记，不动任何活的 worktree。
run(GIT, ['worktree', 'prune']);
const sleepMs = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 退化：不睡 */ } };
let add = null;
for (let attempt = 1; attempt <= 3; attempt += 1) {
  try { fs.rmSync(wt, { recursive: true, force: true }); } catch { /* 上一轮半成品 */ }
  add = run(GIT, ['worktree', 'add', '--detach', wt, sha]);
  if (add.status === 0) break;
  // 文件系统层面的瞬时竞争（半成品目录、登记未落盘）：prune 后重试，最多三次。
  run(GIT, ['worktree', 'prune']);
  sleepMs(400 * attempt);
}
if (add.status !== 0) {
  console.log(`✗ 建不出干净检出：${(add.stderr || add.stdout || '').trim().split('\n').slice(-2).join(' ')}`);
  process.exit(2);
}

// node_modules 不必复制（那可是几百 MB）：能链就链，链不上就靠 package.json 里的本机既有依赖。
const nmSrc = path.join(ROOT, 'node_modules');
const nmDst = path.join(wt, 'node_modules');
if (fs.existsSync(nmSrc) && !fs.existsSync(nmDst)) {
  if (process.platform === 'win32') {
    spawnSync('cmd', ['/c', 'mklink', '/J', nmDst, nmSrc], { encoding: 'utf8' });
  } else {
    try {
      fs.symlinkSync(nmSrc, nmDst, 'dir');
    } catch { /* 链不上就算了，测试自己会报缺包 */ }
  }
}

let failed = 0;
const reds = [];
const runOne = (label, args) => {
  // 2026-12-28 修（干净检出长期红、镜像推不上去的真根因）：这里原来只传 cwd，没传 env，
  // 于是 check-all 及其孙子进程（hooks-exec-check 里的 `git ls-files -s .githooks/`）**继承父进程
  // 的 GIT_INDEX_FILE**。从 commit-own（隔离事务索引）/ ci-sync 这类调用链进来时，那个索引里只有
  // 本笔几个文件，查 `.githooks/` 一片空白 → 报「读不到 .githooks/ 的索引（不在仓库根目录？）」
  // → 每笔提交都被判「干净检出有 1 份测试红」。手工跑永远绿的，所以一直没人找到它。
  // 判据：干净检出的复核必须与被调用方的索引环境无关 —— 用上面已经剥过 GIT_* 的 GITENV_CLEAN。
  const r = spawnSync(process.execPath, args, { cwd: wt, env: GITENV_CLEAN, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    failed += 1;
    reds.push(label);
    const lines = `${r.stdout || ''}${r.stderr || ''}`.trim().split(/\r?\n/).filter(Boolean);
    const tail = lines.slice(-8).join('\n    ');
    console.log(`✗ ${label}\n    ${tail}`);
  } else {
    console.log(`✓ ${label}`);
  }
};
for (const f of files) {
  if (f === '__check_all__') {
    if (!fs.existsSync(path.join(wt, 'scripts/check-all.mjs'))) {
      console.log('· 跳过 check-all（HEAD 里还没有这个文件）');
      continue;
    }
    runOne('scripts/check-all.mjs（13 项体检，干净检出）', ['scripts/check-all.mjs']);
    continue;
  }
  if (!fs.existsSync(path.join(wt, f))) {
    console.log(`· 跳过 ${f}（HEAD 里还没有这个文件）`);
    continue;
  }
  runOne(f, [f]);
}

const cleanup = () => {
  if (KEEP) {
    console.log(`· 干净检出留在 ${wt}（--keep）`);
    return;
  }
  run(GIT, ['worktree', 'remove', '--force', wt]);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清不掉不影响结论 */ }
};
cleanup();

if (failed) {
  console.log(`\n✗ HEAD ${sha.slice(0, 7)} 上有 ${failed} 份测试红（推上去 CI 也会红）：${reds.join('、')}`);
  console.log('  这通常是「改动只落了一半」：src 改了但测试没入库，或测试改了但 src 没入库。');
  process.exit(1);
}
console.log(`\n✓ HEAD ${sha.slice(0, 7)} 上 ${files.length} 份测试全绿（干净检出，与本地缓存无关）`);
process.exit(0);
