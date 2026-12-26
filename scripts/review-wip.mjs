#!/usr/bin/env node
/**
 * review-wip.mjs —— 把「还没提交的工作」送进审查器（2026-12-22）
 *
 * 要补的缺口（用户原话）：「不提交，审查器就不帮你本轮工作，这个缺口填一下」。
 * 现状：审查器只认提交号（queue.mjs add <sha>），改了半天没提交 → 一个字都没被审过，
 * 而这类"改了但没落地"的活恰恰最容易带着错误留在工作区里越滚越大。
 *
 * 社区做法（查证过，不是自创）：
 *   · pre-commit review 有三种 scope：staged（git diff --cached）/ worktree（含未跟踪）/ branch（pre-merge）。
 *     参考 ahgraber/code-review skill 的 scope 划分、ichuan/pre-commit-review。
 *   · pre-commit 钩子必须快（<10 秒，QAPractices shift-left），慢了开发者就 --no-verify 绕过；
 *     所以 **LLM 审查不能塞进 pre-commit**，只能由人或 agent 显式触发 —— 本脚本就是那个显式入口。
 *   · 不变的实现技巧：把未提交内容打成一个**游离提交对象**（git stash create / write-tree + commit-tree），
 *     拿到真 sha 后走和正式提交完全相同的审查链路，不需要第二套 prompt、第二份账本。
 *
 * 为什么不用新写一套 prompt：账本、去重、证伪、回执全都是按 sha 认的，造个假 id 就要复制一遍
 * 拦截/记账逻辑 —— 那正是此前"两份门禁行为不一致"的老坑。
 *
 * 用法：
 *   node scripts/review-wip.mjs                 # 审工作区里已跟踪文件的改动（默认）
 *   node scripts/review-wip.mjs --staged        # 只审已 git add 的
 *   node scripts/review-wip.mjs --wait-ms=300000
 *   node scripts/review-wip.mjs --print-diff    # 只看要审什么，不送审（零成本自查）
 *
 * 退出码：0 干净 / 1 有发现 / 2 排队中 / 3 没东西可审 / 4 要人看
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true }).trim();
const REVIEW_HOME = process.env.REVIEW_HOME || 'D:/agent-data/mcp-review';
const QUEUE = path.join(REVIEW_HOME, 'queue.mjs');
// 必须传绝对路径：queue.mjs 拿它当 worker 的 cwd，相对名会 ENOENT，
// 而 spawnSync 失败只表现为「exit null」，看起来像审查器挂了（2026-12-22 实测踩了 3 次）。
const REPO = ROOT.replace(/\\/g, '/');
const argv = process.argv.slice(2);
const STAGED = argv.includes('--staged');
const PRINT_ONLY = argv.includes('--print-diff');
const waitArg = argv.find((a) => a.startsWith('--wait-ms='));
// `--wait-ms=`（空值）会被 Number('') 变成 0，`--wait-ms=abc` 变 NaN，两种都会让下面的
// 等待循环一次都不跑、恒定以「排队中」exit 2（审查器 2026-12-22 报出的第 2 条）。
// 现在：没给就默认 5 分钟；给了必须是合法非负数，否则直接拒绝。
let WAIT_MS = 300000;
if (waitArg !== undefined) {
  const n = Number(waitArg.slice('--wait-ms='.length));
  if (!Number.isFinite(n) || n < 0) {
    console.error('✗ --wait-ms 要是非负数字（毫秒），例如 --wait-ms=300000');
    process.exit(3);
  }
  WAIT_MS = n;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
}
function gitRaw(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
}

if (!fs.existsSync(QUEUE)) {
  console.error(`✗ 找不到审查器：${QUEUE}（设 REVIEW_HOME 指过去）`);
  process.exit(1);
}

// --gate=<sha>：只复查某条快照的既有结论，不重新抓工作区。
// 需要它是因为"排队中"之后必须能只查这一条，不能被逼着重跑一次全量抓取。
const gateArg = argv.find((a) => a.startsWith('--gate='));
if (gateArg !== undefined) {
  const s = gateArg.slice('--gate='.length).trim();
  if (!/^[0-9a-f]{7,40}$/.test(s)) {
    console.error('✗ --gate 要一个提交号（7~40 位小写 hex）');
    process.exit(3);
  }
  try {
    execFileSync('node', [QUEUE, 'gate', s, `--repo=${REPO}`], { stdio: 'inherit', cwd: ROOT });
    process.exit(0);
  } catch (e) {
    process.exit(e.status ?? 1);
  }
}

// ① 造一个承载本次改动的提交对象。两种 scope 各自的取法：
//    --staged  → write-tree（把**索引**写成 tree，不动索引、不加提交进任何 ref）
//    默认      → stash create（工作区+索引的快照，同样不入 refs、不进 stash 栈）
let sha = '';
// --paths=a.mjs,b/ 只审这些路径。
// 为什么必须有：本仓常年有 4 个会话并行，工作区往往躺着 140+ 个别人改到一半的文件；
// 整包送审等于让别人未完成的活混进我的审查结论（也白烧一倍 token）。
const pathsRaw = argv.find((a) => a.startsWith('--paths='));
const pathsArg = pathsRaw !== undefined ? pathsRaw.slice('--paths='.length) : '';
const onlyPaths = pathsArg.split(',').map((s) => s.trim()).filter(Boolean);
// 传了 `--paths=` 但值是空的（或只有逗号/空白）时，绝不能当"没传"处理：
// 那样会静默落回"打包整个工作区"，把并行会话的 140+ 个未提交文件一起送审
// （审查器 2026-12-22 报出；同一份文件在 --staged+--paths 那里已经拒绝过一次，口径要一致）。
if (pathsRaw !== undefined && !onlyPaths.length) {
  console.error('✗ --paths= 是空的：写具体路径（--paths=a.mjs,b/），或干脆不传这个参数（= 审整个工作区）');
  process.exit(3);
}
// --staged 与 --paths 不能同时用（审查器 2026-12-22 实测报出的第 2 条）：
// --paths 走的是「临时索引 + git add -A」，那取的是**工作区内容**；而 --staged 要的是**索引内容**。
// 两者一起给，--staged 会被静默忽略（只影响打印标签），送审的就不是"即将提交的那份"。
// 与其猜，不如直接拒绝，让人明确选一个口径。
if (STAGED && onlyPaths.length) {
  console.error('✗ --staged 与 --paths 不能同时用：一个要索引内容、一个从工作区取。');
  console.error('  只想审已暂存的：node scripts/review-wip.mjs --staged（全索引）');
  console.error('  只想审某几个文件：node scripts/review-wip.mjs --paths=a.mjs,b.mjs（工作区口径）');
  process.exit(3);
}
const HEAD_TREE = git(['rev-parse', 'HEAD^{tree}']);
if (onlyPaths.length) {
  // 临时索引：read-tree HEAD 拿基线 → 只 add 指定路径 → write-tree。
  // 用独立索引文件，共享 .git/index 一个字节都不碰（这台机器上别人正在同一秒提交）。
  const idx = path.join(ROOT, '.git', `tmp-wip-${process.pid}.index`);
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  try {
    execFileSync('git', ['read-tree', 'HEAD'], { cwd: ROOT, env, encoding: 'utf8', windowsHide: true });
    execFileSync('git', ['add', '-A', '--', ...onlyPaths], { cwd: ROOT, env, encoding: 'utf8', windowsHide: true });
    const tree = execFileSync('git', ['write-tree'], { cwd: ROOT, env, encoding: 'utf8', windowsHide: true }).trim();
    // 判空不能只看 `!tree`（审查器 2026-12-22 报出的第 1 条）：write-tree 对"没改动"返回的是
    // HEAD 那个 tree 的哈希，是个非空字符串，于是退出码 3 永远走不到，零 diff 快照照样被送审记账。
    // 真正的判据是「树与 HEAD 的树是否相同」。
    if (!tree || tree === HEAD_TREE) {
      // process.exit 不走 finally（审查器 2026-12-22 报出的第 1 条）：
      // 每次空跑都会在 .git 里留下一个 tmp-wip-<pid>.index，所以这里先自己收干净再退出。
      try { fs.rmSync(idx, { force: true }); } catch { /* 不存在 */ }
      console.error('✗ --paths 里没有可审的改动（或改动与 HEAD 一致）');
      process.exit(3);
    }
    sha = execFileSync('git', ['commit-tree', tree, '-p', 'HEAD', '-m', `wip(paths): ${onlyPaths.join(' ')}`], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
  } finally {
    try { fs.rmSync(idx, { force: true }); } catch { /* 不存在 */ }
  }
} else if (STAGED) {
  const tree = git(['write-tree']);
  // 同 --paths 分支：没改动时 write-tree 返回 HEAD 的树（非空），必须比树才算判空。
  if (!tree || tree === HEAD_TREE) {
    console.error('✗ 暂存区与 HEAD 一致（没有已暂存改动）：先 git add，或改用默认（工作区）模式');
    process.exit(3);
  }
  sha = git(['commit-tree', tree, '-p', 'HEAD', '-m', 'wip(staged): review before commit']);
} else {
  // stash create 的 stdout 会混进 CRLF 之类的 warning，只取最后那行 40 位 hex
  const out = gitRaw(['stash', 'create']);
  const m = out.match(/[0-9a-f]{40}/g);
  sha = m ? m[m.length - 1] : '';
  if (!sha) {
    console.error('✗ 工作区没有已跟踪文件的改动（未跟踪文件不计入，先 git add -N）。');
    process.exit(3);
  }
}

const stat = git(['show', '--stat', '--oneline', sha]);
const nameOnly = git(['diff', '--name-only', `${sha}^`, sha]).split('\n').filter(Boolean);
console.log(`工作快照 ${sha.slice(0, 7)}（${STAGED ? 'staged' : 'worktree'}）：${nameOnly.length} 个文件`);
if (!nameOnly.length) {
  // 审查器 2026-12-22 报出的第 1 条后半：--print-diff 打印「0 个文件」却 exit 0，
  // 和文件头声明的退出码（3 = 没东西可审）自相矛盾，脚本调用方会误以为审过了。
  console.error('✗ 这个快照没有任何改动（0 个文件）：没东西可审');
  process.exit(3);
}
if (PRINT_ONLY) {
  console.log(stat);
  console.log('\n（--print-diff：只列清单，没有送审、没有消耗）');
  process.exit(0);
}

// ② 走和正式提交同一条审查链路
execFileSync('node', [QUEUE, 'add', sha, `--repo=${REPO}`], { stdio: 'inherit', cwd: ROOT });
try {
  execFileSync('node', [path.join(REVIEW_HOME, 'queue.mjs'), 'work'], { stdio: 'ignore', cwd: ROOT });
} catch { /* 工人已经在自己跑，忽略 */ }

// ③ 等结论（和 commit-own 同一口径：等不到就说等不到，不许装作审过了）
const gateOnce = () => {
  try {
    execFileSync('node', [QUEUE, 'gate', sha, `--repo=${REPO}`], { stdio: 'inherit', cwd: ROOT });
    return 0;
  } catch (e) {
    return e.status ?? 1;
  }
};
// --wait-ms=0 时也要查一次再下结论，否则「不等待」会被误报成「一直排队中」。
const t0 = Date.now();
let code = gateOnce();
while (code === 2 && Date.now() - t0 < WAIT_MS) {
  execFileSync('node', ['-e', 'setTimeout(()=>{}, 8000)']);
  code = gateOnce();
}
if (code === 2) {
  // 提示必须能复现同一条快照（审查器 2026-12-22 报出的第 3 条）：
  // 让人重跑默认模式，会把本仓并行会话的 140+ 个未提交改动一起送审，scope 隔离被提示自己破坏。
  console.log(`  仍排队中：复查这一条用 node scripts/review-wip.mjs --gate=${sha}`);
  console.log('  （别重跑默认模式：那会重新抓一次全工作区，把别的会话的改动也带进来）');
}
console.log(`  快照 ${sha} 留在对象库里（无引用，git gc 会自然回收），不影响工作区和 stash 列表。`);
process.exit(code);
// 入参速查：--paths / --staged / --gate / --print-diff / --wait-ms（回执里的自动审也调这个脚本）
