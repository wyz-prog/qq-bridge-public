#!/usr/bin/env node
/**
 * commit-own.mjs — 按清单提交，且提交本身是一个"临界区事务"（2026-12-12 v2，真正的根治版）
 *
 * v1 的问题（当晚实测）：`git commit -- <files>` 确实只提交匹配路径，但
 *   ① 关不掉"别人裸 commit 整索引"这条路（钩子只能看到暂存区，看不到"谁交的"）；
 *   ② 路径提交的临时索引是从**当时的共享索引**派生的，别人已暂存的改动仍可能被卷进来；
 *   ③ 提交与 HEAD 之间没有互斥：两个会话同时提交时，ref 的 CAS 更新会让其中一单**静默丢失**
 *      （2026-12-12 实验：两个独立 index 并发提交，退出码都是 0，但 git log 只多了一单）。
 *
 * v2 的做法（三层，全部机械判据）：
 *   ① 独立索引：GIT_INDEX_FILE=.git/idx/txn-<pid>.index，从不读写共享的 .git/index
 *      （git 文档：GIT_INDEX_FILE 指定"备用索引文件"，默认才是 $GIT_DIR/index）。
 *   ② 提交互斥：.git/coord-commit.lock 目录锁（mkdir 原子性），同一时刻只有一个提交事务；
 *      锁内先 `git read-tree HEAD` 拿**最新基线**再暂存——过期基线会把别人已提交的改动"回退"掉
 *      （2026-12-12 实验：用旧基线提交，a.txt 被整整删掉 42 行、b.txt 回退到旧内容）。
 *   ③ 失败重试：别人抢在锁外提交导致 ref CAS 失败（cannot lock ref / expected …）时，
 *      重新 read-tree HEAD → 重新暂存 → 再提交，最多 5 次；不会丢单，也不会回退。
 *
 * 钩子侧（scripts/lease-commit-gate.mjs）按 GIT_INDEX_FILE 判形态：
 *   `.git/idx/*` 或 `next-index-*.lock` = 隔离提交，放行；`.git/index` / `index.lock` = 整索引提交，
 *   代码文件必须带 COMMIT_BATCH 清单声明，否则拒收。这样"裸 git commit 把别人暂存提走"被机械封死。
 *
 * 用法：
 *   node scripts/commit-own.mjs --batch handoff/batches/<清单>.json -m "type(scope): ..."
 *   node scripts/commit-own.mjs --batch ... -m "..." --dry-run
 */
import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { judge, isAllAllowlisted } from './commit-size.mjs';
import { checkRecon } from './recon-gate.mjs';
import { sweepStaleTxnIndexes } from './txn-index-sweep.mjs';
import { sessionIdSync } from './lib-session-id.mjs';
import { machineRuleSet } from './lib/machine-rules.mjs';
import { fileURLToPath } from 'node:url';

// COMMIT_ROOT 只给测试用（在临时仓库里跑同一套事务逻辑），正常调用不设。
const ROOT = process.env.COMMIT_ROOT
  ? path.resolve(process.env.COMMIT_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argOf = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const BATCH = argOf('--batch');
const MESSAGE = argOf('-m', argOf('--message'));
const DRY = argv.includes('--dry-run');
const RETRIES = 5;

// --lock-probe 只验抢锁/清锁这一小段，既不读清单也不提交，所以不要求 --batch / -m
const LOCK_PROBE = argv.includes('--lock-probe');
// --selftest-redline-delete 只验「删除红线」那条判据（不下单、不抢锁、不读清单），所以同样不要求 --batch / -m。
// 放在参数校验之前：判据的自检必须能随时单独跑，不该被"缺清单"挡掉。
// 「迁移/备份 类目录 = 活程序，禁删」判据（规则第 104 条，2026-10-23 事故红线）。
// 只认**目录段**：scripts/backup.mjs 这种文件名里带 backup 的脚本不算（它不是活程序目录）。
const REDLINE_LIVE_DIR = /迁移|搬家|Move|Migrated|Relocated|备份|backup/i;
function redlineDeleteHits(deleted) {
  return deleted.filter((f) => f.split('/').slice(0, -1).some((seg) => REDLINE_LIVE_DIR.test(seg)));
}
if (argv.includes('--selftest-redline-delete')) {
  // 判据自己也要有人钉：闸判错时没人看得见（"在跑"但判错=假绿）。样本跑得飞快，可随任何一批体检跑。
  const cases = [
    ['archive/迁移-2025/old/x.js', true],
    ['data/backup/snapshot.ndjson', true],
    ['ops/Migrated/runner.mjs', true],
    ['scripts/backup.mjs', false],
    ['src/lib/credentials.js', false],
    ['docs/备份说明.md', false],
  ];
  let bad = 0;
  for (const [p, want] of cases) {
    const got = redlineDeleteHits([p]).length > 0;
    if (got !== want) { bad++; console.error(`  ✗ ${p}：期望 ${want}，实际 ${got}`); }
  }
  if (bad) { console.error(`✗ 删除红线夹具判据 ${cases.length - bad}/${cases.length}，${bad} 条判错`); process.exit(1); }
  console.log(`✓ 删除红线夹具判据 ${cases.length}/${cases.length} 全过`);
  process.exit(0);
}
if (!LOCK_PROBE && !BATCH) { console.error('缺 --batch handoff/batches/<清单>.json'); process.exit(2); }
if (!LOCK_PROBE && !MESSAGE) { console.error('缺 -m "type(scope): 说明"'); process.exit(2); }

const gitDir = (() => {
  const r = spawnSync(GIT_BIN, ['rev-parse', '--absolute-git-dir'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : path.join(ROOT, '.git');
})();
const LOCK_DIR = process.env.COMMIT_LOCK_DIR || path.join(gitDir, 'coord-commit.lock');
const IDX_DIR = path.join(gitDir, 'idx');
const IDX_FILE = path.join(IDX_DIR, `txn-${process.pid}-${Date.now()}.index`);
// 锁归属兜底：COORD_WS 会话标识没传时，至少留 user@host，撞锁报错能看出是谁占的。
const whoTag = (() => { let u = ''; try { u = os.userInfo().username; } catch { /* 无 userInfo 可读 */ } return u ? `${u}@${os.hostname()}` : os.hostname(); })();
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 2026-12-23：抢锁/清锁这段以前只能靠「真提交」才走得到，验不了也不敢验。
// 加个只跑锁的探针：配合 COMMIT_LOCK_DIR 指到临时目录 + COMMIT_LOCK_TIMEOUT_MS 缩短等待，
// 就能安全复现「残留锁清不掉」而不碰真提交（真提交路径只是多了一个早退分支）。
if (LOCK_PROBE) {
  const t0 = Date.now();
  acquireLock(Number(process.env.COMMIT_LOCK_TIMEOUT_MS) || 5000);
  console.log(`✓ 抢到锁（${Date.now() - t0}ms）：${LOCK_DIR}`);
  releaseLock();
  console.log('✓ 已释放');
  process.exit(0);
}

function git(args, env = {}) {
  return spawnSync(GIT_BIN, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
}

/** 目录锁：mkdir 原子；持有者进程已死或锁龄 >120s 视为残留，自愈后重试。 */
// 2026-12-22：默认等待从 20s 提到 180s。20s 在多会话并发下必然撞死——一笔事务里含
// post-commit 的审查入队 + ci-sync，别人持有常常就是几分钟，20s 等不到只会白失败一轮。
// 撞锁不是错误，是排队；真正的死锁由上面「pid 判活 + 120s 锁龄」兜住。
function acquireLock(timeoutMs = Number(process.env.COMMIT_LOCK_TIMEOUT_MS) || 180_000) {
  const started = Date.now();
  let reclaimFails = 0;   // 残留锁「该清却清不掉」的连续次数（见下方注释）
  for (;;) {
    try {
      fs.mkdirSync(LOCK_DIR);
      fs.writeFileSync(path.join(LOCK_DIR, 'holder.json'), JSON.stringify({
        pid: process.pid, at: new Date().toISOString(), batch: BATCH,
        session: process.env.COORD_WS || whoTag, who: whoTag,
      }, null, 2));
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let holder = {};
      try { holder = JSON.parse(fs.readFileSync(path.join(LOCK_DIR, 'holder.json'), 'utf8')); } catch { /* 锁目录刚建好还没写 holder */ }
      let alive = false;
      if (holder.pid) { try { process.kill(holder.pid, 0); alive = true; } catch { alive = false; } }
      const age = Date.now() - (Date.parse(holder.at) || 0);
      if (!alive || age > 120_000) {
        // 2026-12-23 修（死循环，不是「少一条日志」）：原来 rmSync 失败被 catch 静默吞掉后直接 continue，
        // 于是锁明明清不掉也既不报错、又跳过了下面的超时判断 —— 循环以 100% CPU 空转，
        // 现场表现是「提交卡住、一个字的输出都没有，后面所有提交排队」。现在：
        // 第一次失败就大声报（错误码 + 锁路径 + 持有者是否还活着），退避 300ms 再试；
        // 连续 3 次或超过 timeout 就 exit 3，并把「该删哪个目录」写进报错。
        try {
          fs.rmSync(LOCK_DIR, { recursive: true, force: true });
          reclaimFails = 0;
        } catch (rmErr) {
          reclaimFails += 1;
          const code = (rmErr && rmErr.code) || 'unknown';
          if (reclaimFails === 1) {
            console.error(`✗ 清不掉残留提交锁：${code} ${(rmErr && rmErr.message) || ''}`.trim());
            console.error(`  锁目录：${LOCK_DIR}`);
            console.error(`  持有者${alive ? '进程仍活着' : '进程已不在'}：pid=${holder.pid || '?'} 锁龄=${Math.round(age / 1000)}s batch=${holder.batch || '-'}${holder.who ? ` who=${holder.who}` : ''}`);
            console.error('  确认该进程已结束后手动删掉上面这个目录即可；这里不替你删，因为可能有进程正往里面写。');
          }
          if (reclaimFails >= 3 || Date.now() - started > timeoutMs) {
            console.error(`✗ 连续 ${reclaimFails} 次清不掉提交锁（${code}），放弃本轮提交；锁目录仍在：${LOCK_DIR}`);
            process.exit(3);
          }
          sleep(300);
        }
        continue;
      }
      if (Date.now() - started > timeoutMs) {
        console.error(`✗ 提交锁被占用超过 ${Math.round(timeoutMs / 1000)}s：pid=${holder.pid} batch=${holder.batch}${holder.who ? ` who=${holder.who}` : ''}`);
        console.error('  同一时刻只允许一个提交事务（这正是防丢单的机制）。确认对方进程卡死后可删 .git/coord-commit.lock。');
        process.exit(3);
      }
      sleep(100);
    }
  }
}
function releaseLock() {
  try { fs.rmSync(LOCK_DIR, { recursive: true, force: true }); } catch { /* fail-open：残留锁有 pid 判活兜底 */ }
}

const batchPath = path.resolve(ROOT, BATCH);
let manifest;
try { manifest = JSON.parse(fs.readFileSync(batchPath, 'utf8')); } catch (e) {
  console.error(`清单读不了：${BATCH}（${e.message}）`); process.exit(2);
}

function walk(dir) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const files = [];
for (const raw of manifest.files || []) {
  const p = String(raw).replace(/\\/g, '/');
  if (p.endsWith('/**')) {
    const dir = path.join(ROOT, p.slice(0, -3));
    if (fs.existsSync(dir)) files.push(...walk(dir).map((f) => path.relative(ROOT, f).replace(/\\/g, '/')));
  } else if (p.endsWith('/')) {
    const dir = path.join(ROOT, p);
    if (fs.existsSync(dir)) files.push(...walk(dir).map((f) => path.relative(ROOT, f).replace(/\\/g, '/')));
  } else {
    files.push(p);
  }
}
const uniq = [...new Set(files)];
if (!uniq.length) { console.error('清单 files 为空（或目录不存在）'); process.exit(2); }

// 只保留真有改动/未跟踪的路径，避免把"清单里写了但没动"的文件塞进提交
const changed = new Set(
  spawnSync(GIT_BIN, ['status', '--porcelain', '-uall', '--', ...uniq], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
    .stdout.split('\n').map((l) => l.slice(3).trim()).filter(Boolean)
    .map((l) => (l.includes(' -> ') ? l.split(' -> ')[1] : l)),
);
// 钩子路径无条件算本单：core.fileMode=false（Windows 默认）下 git status 根本不报「只改了
// 执行位」这种变化，钩子的 644→755 会一直落在 changed 之外，被当成"没改动"过滤掉。
const hookAlways = uniq.filter((f) => f.startsWith('.githooks/') && fs.existsSync(path.join(ROOT, f)));
// 2026-12-24 根因修（今天被拦了七八次）：清单里写着、但磁盘上早已不存在、HEAD 里也没有的路径，
// 是「幽灵路径」——`git add -A -- <它>` 会直接 `fatal: pathspec ... did not match any files` 中止全单，
// 或者被记成一条删除、再被删除/批量闸要求「说明里必须写删」。这类路径只该被静默跳过：
// 它既没内容可提交，也不是「本单要删的东西」（要删的东西 HEAD 里一定存在）。
// 判据严格取「磁盘也没有 + HEAD 也没有」，真删除（HEAD 有、磁盘没）照旧保留，删除能力不受影响。
// 2026-12-24 二改（审查建议 536a863）：改 `-z` 取全量 HEAD 文件表（NUL 分隔）。原来把整张清单
// 当 `-- <paths>` 参数传进去，路径里只要有前导 `-`、空格或清单很长，ls-tree 的 pathspec 解析就
// 会误判或超命令行长度；全量 3787 个路径的输出只有几十 KB，一次取回更稳。
const inHead = new Set(
  spawnSync(GIT_BIN, ['ls-tree', '-r', '--name-only', '-z', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
    .stdout.split('\0').map((l) => l.trim()).filter(Boolean),
);
const todo = [...new Set([
  ...uniq.filter((f) => changed.has(f) && (fs.existsSync(path.join(ROOT, f)) || inHead.has(f))),
  ...hookAlways,
])];
if (!todo.length) { console.log('清单里的文件都没有改动，无需提交'); process.exit(0); }

// 2026-12-23 根因修（「未提交 400+ 文件」的来源之一，实测 285 个都是批次 json）：
// 批次清单原来是在**提交之后**才回填 commit/status，所以它自己永远晚一笔入库；
// 老代码的处置是印一句「随下一单补录提交」，但没有任何代码真去补录（近 20 笔提交里只有 f6af5cbe 一次人工补）。
// 后果：每提交一次就多一个 ?? 或 M 的批次 json，堆到 285 个，把「未提交 N 文件」彻底变成噪音，
// 也让「本轮有哪些未提交改动」失真（审查器看得见这堆档案，看不见真在途改动）。
// 现在两件事一起做：
//   ① 清单随本笔一起入库——把它写进 manifest.files 并加入 todo（内容自指但每次稳定，不会自激）；
//   ② 提交后不再回写 commit/status——真 sha 只记 state/own-commits.jsonl（那里本来就记 sha↔batch）。
// ② 能成立是因为全仓没有任何脚本读批次 json 的 commit 字段（已 grep scripts/ 与 .githooks/）。
const batchRel = path.relative(ROOT, batchPath).replace(/\\/g, '/');
if (!(manifest.files || []).includes(batchRel)) {
  manifest.files = [...(manifest.files || []), batchRel];
  fs.writeFileSync(batchPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}
if (!todo.includes(batchRel)) todo.push(batchRel);

// 2026-12-24：批次档案里的本机家目录，提交前就地脱敏（不拦人，只改字）。
// 事由：handoff/batches/ 下的档案是从历史提交里补录的，verify 文案里常带
// `/home/user/…`。出口闸（privacy-scan）要到**镜像推送**那一刻才拦，
// 那时已经晚 20 分钟，而且一拦就是所有会话都推不上去（当天的现场：一句「扫 /home/user 零命中」
// 的校验说明把整条推送链挡住）。拦人只会逼人用 MIRROR_SKIP_PRIVACY 绕过，
// 所以在唯一的入库口就地把家目录换成占位符——语义不变（仍然是"本机家目录"），隐私不留痕。
{
  // 判据不再手抄：直接用出口闸同一份 scripts/lib/machine-rules.mjs（审查建议 commit-own.mjs:211-219
  // 挑出的「两处各写一遍」，2026-12-24 抽成 lib，两边 import 同一份）。
  //   ① 本机用户目录（正/反斜杠都认）→ <用户目录>
  //   ② 裸用户名（前后不接字母数字下划线）→ <本机用户名>；档案里写「扫 <名> 零命中」靠 ① 抓不到。
  const { dirRule, userRule } = machineRuleSet();
  // 用户名推算不出时（短于 3 位 / 取不到），库那边不推规则；脱敏比拦截宽一档，这里保留兜底把任意 /home/user 抹掉。
  const PATH_RE_G = dirRule
    ? new RegExp(dirRule.pattern, `${dirRule.flags || ''}g`)
    : /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+/gi;
  const USER_RE_G = userRule ? new RegExp(userRule.pattern, `${userRule.flags || ''}g`) : null;
  const touched = [];
  // 2026-12-24 扩到 docs/：镜像出口闸会扫整棵树，docs/archive 里那篇 IMPROVEMENT_REPORT 就带着旧的
  // `/c/Users/<名>` 把推送挡过一次（先改 handoff 再改 docs 才通）。`*.patch` 故意不在范围里——
  // 那里面是本机路径的 diff 头，改了字就不能 `git apply`，宁可让出口闸拦一次人。
  const REDACT_RE = /^(?:handoff|docs)\/.+\.(?:json|md|mdx|txt)$/i;
  for (const rel of todo) {
    if (!REDACT_RE.test(rel)) continue;
    const abs = path.join(ROOT, rel);
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; } // 目录/二进制/已删文件：跳过
    let next = text.replace(PATH_RE_G, '<用户目录>');
    if (USER_RE_G) next = next.replace(USER_RE_G, '<本机用户名>');
    if (next === text) continue;
    const n = ((text.match(PATH_RE_G) || []).length) + (USER_RE_G ? ((text.match(USER_RE_G) || []).length) : 0);
    fs.writeFileSync(abs, next, 'utf8');
    touched.push(`${rel}（${n} 处）`);
  }
  if (touched.length) console.log(`[privacy] 批次档案/文档里的本机家目录、用户名已换成占位符：${touched.join('、')}`);
}

console.log(`批次 ${manifest.batch || BATCH}：${todo.length} 个文件待提交`);
todo.slice(0, 8).forEach((f) => console.log(`  ${f}`));
if (todo.length > 8) console.log(`  … 共 ${todo.length} 个`);
if (DRY) process.exit(0);

const scopeScript = path.join(ROOT, 'scripts', 'commit-scope-check.mjs');
if (fs.existsSync(scopeScript)) {
  const scope = spawnSync(process.execPath, [scopeScript, '--files', todo.join(','), '--message', MESSAGE], { cwd: ROOT, encoding: 'utf8' });
  process.stdout.write(scope.stdout || '');
  if (scope.status !== 0) { console.error('分账检查未通过，已中止'); process.exit(1); }
}

// 体量硬闸（2026-12-14 挪到这里）：镜像仓的每条提交是把整棵树 squash 出来的 sync 提交，
// CI 上量到的体量混了好几个人的提交（实测本单 387 行被报成 842 行），所以在镜像上这条判据
// 只会红在"这段时间谁都在改"上。真正的执行点是提交这一刻：本单自己的 diff 超 800 行就拦。
{
  // 量「这一笔到底多少行」先看暂存区：`git diff HEAD -- <新增文件>` 会当场
  // fatal: path '…' exists on disk, but not in 'HEAD'（HEAD 里没有这个路径），
  // 一笔里只要有新文件，这一行就变成 4 条 fatal（2026-12-21 抓到）。
  // 注意：本流程把批次 add 进临时索引（IDX_FILE），真空仓时 --cached 为空，
  // 那就退回 HEAD 口径；此时新文件由下面的 ls-files --others 兜住行数，不会漏。
  let numstat = spawnSync(GIT_BIN, ['diff', '--cached', '--numstat', '--', ...todo], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (!(numstat.stdout || '').trim()) numstat = spawnSync(GIT_BIN, ['diff', '--numstat', 'HEAD', '--', ...todo], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  let added = 0; let deleted = 0; const touched = [];
  for (const line of (numstat.stdout || '').split('\n')) {
    if (!line.trim()) continue;
    const [a, d, ...rest] = line.split('\t');
    const name = rest.join('\t');
    if (!name || a === '-') continue;
    added += Number(a) || 0; deleted += Number(d) || 0; touched.push(name);
  }
  const untracked = spawnSync(GIT_BIN, ['ls-files', '--others', '--exclude-standard', '--', ...todo], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  for (const f of (untracked.stdout || '').split('\n').map((x) => x.trim()).filter(Boolean)) {
    try {
      const body = fs.readFileSync(path.join(ROOT, f), 'utf8');
      added += body.split('\n').length; touched.push(f);
    } catch { /* 读不到就当 0 行 */ }
  }
  const lines = added + deleted;
  let globs = [];
  try { globs = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'commit-size-allow.json'), 'utf8')).globs || []; } catch { /* 没白名单 */ }
  const allowed = isAllAllowlisted(touched, globs);
  const v = judge({ added, deleted, files: touched }, globs);
  console.log(`  [体量闸] 本单 +${added}/-${deleted} = ${lines} 行，${touched.length} 个文件${allowed ? '（全白名单）' : ''}`);
  if (v.level === 'fail') {
    // 2026-12-23 修（踩过）：体量闸一失败就 exit，会让「整篇行尾被改写」被误诊成「提交太大，拆成几次」。
    // 实测：PowerShell 的 Set-Content 把 1149 行文件写成 CRLF，diff 变成 +1149/-1196，
    // 这里先报「超过 800 行硬上限」并 exit —— 钩子里的行尾闸（eol-guard）根本没机会跑，
    // 人看到的是「拆提交」这种完全指错方向的建议。
    // 现在失败前先自己判一次：工作区有 CRLF 而 HEAD 是纯 LF → 直接点名是行尾问题。
    const eolSuspects = [];
    for (const f of touched.slice(0, 20)) {
      try {
        if (!fs.readFileSync(path.join(ROOT, f), 'utf8').includes('\r\n')) continue;
        const head = spawnSync(GIT_BIN, ['show', `HEAD:${f}`], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
        if (head.status === 0 && !String(head.stdout || '').includes('\r\n')) eolSuspects.push(f);
      } catch { /* 新文件/读不到就不判 */ }
    }
    if (eolSuspects.length) {
      console.error('体量闸未通过，但先看这条：这些文件是整篇行尾被改写（HEAD 是 LF，现在是 CRLF）——');
      for (const f of eolSuspects) console.error(`  - ${f}`);
      console.error('真实改动可能只有几行。修：node scripts/eol-fix.mjs <文件...>，再重新提交。');
      process.exit(1);
    }
    console.error(`体量闸未通过：${v.why}`);
    process.exit(1);
  }
  if (v.level === 'warn') console.log(`  ⚠ ${v.why}`);
}

// 「修 bug 类提交要带测试」审计（2026-12-28 加，首周只告警不拦 —— 社区口径先 Audit 一周再 Enforce）。
// 为什么落在这里而不新开脚本：本文件已是全仓唯一合法提交通道，规则第 12 条判的是"提交有没有带复验证据"，
// 提交此刻是机器唯一看得见的位置；顺带满足"不新增文件"。
// 判据刻意粗：改了 src/ 下的代码 + 提交信息像修 bug + 本单没有测试文件 → 记一条，绝不改退出码。
{
  const srcLike = todo.filter((f) => /^src\/.*\.(js|mjs|cjs)$/.test(f));
  const testLike = todo.filter((f) => /(^|\/)test-[^/]*\.(js|mjs|cjs)$|\.test\.(js|mjs|cjs)$/.test(f));
  const looksFix = /(^|\s)(fix|bugfix|hotfix)\b/i.test(MESSAGE) || /修|修复|纠|根修|报错/.test(MESSAGE);
  if (srcLike.length && looksFix && !testLike.length) {
    const line = JSON.stringify({
      at: new Date().toISOString(),
      who: whoTag,
      message: MESSAGE.slice(0, 120),
      src: srcLike.slice(0, 20),
      files: todo.length,
    });
    try {
      fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true });
      fs.appendFileSync(path.join(ROOT, 'state', 'fix-test-pairing.jsonl'), line + '\n');
    } catch { /* 账写不进去不影响提交 */ }
    console.log('  ⚠ [修 bug 配对] 本单改了 src/ 且信息像修 bug，但没有测试文件 —— 记一条，首周只告警');
  }
}

// 「迁移/备份 类目录 = 活程序，禁删」审计（规则第 104 条，2026-10-23 事故红线；2026-12-28 加，首周只告警）。
// 为什么落在这里：本文件是全仓唯一合法提交通道，删除在这一刻对机器才是可见的（磁盘上没了 + HEAD 里有）。
// 为什么只告警：删一条活程序目录不可逆，机器分不清「用户在清理已停用的旧目录」和「手滑删了在跑的迁移目录」，
// 首周先把每次命中记成一行账，由人看账再决定要不要 Enforce（Kyverno 式 Audit → Enforce）。
// 判据本体（REDLINE_LIVE_DIR / redlineDeleteHits）在文件顶部参数区，因为 --selftest 要能单独跑。
{
  const deletions = todo.filter((f) => inHead.has(f) && !fs.existsSync(path.join(ROOT, f)));
  const hits = redlineDeleteHits(deletions);
  if (hits.length) {
    const line = JSON.stringify({
      at: new Date().toISOString(),
      who: whoTag,
      message: MESSAGE.slice(0, 120),
      deleted: deletions.slice(0, 20),
      hits: hits.slice(0, 20),
    });
    try {
      fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true });
      fs.appendFileSync(path.join(ROOT, 'state', 'redline-delete-audit.jsonl'), line + '\n');
    } catch { /* 账写不进去不影响提交 */ }
    console.log(`  ⚠ [删除红线] 本单删了 ${hits.length} 个「迁移/搬家/备份」类目录下的文件（规则第 104 条：这类目录是活程序）——记一条，首周只告警`);
    for (const f of hits.slice(0, 5)) console.log(`      - ${f}`);
  }
}

fs.mkdirSync(IDX_DIR, { recursive: true });
// 启动期清扫崩溃残留的陈旧孤儿临时索引（超 10 分钟）；本进程自己的索引在事务收尾 finally 删除。
sweepStaleTxnIndexes({ dir: IDX_DIR, selfFile: IDX_FILE });
const todoSet = new Set(todo);
const GITENV = { GIT_INDEX_FILE: IDX_FILE };

/** 提交后自审：本笔提交相对父提交只许碰 todo 里的路径（钩子改索引也能被这一条抓住）。
 *  2026-12-21 修：原来这里自己再读一次 HEAD，可并发会话可能在“我提交完”到“我自审”之间又落了一笔，
 *  于是被比对的其实是别人的提交，撤回时 reset --soft HEAD^ 撤掉的也是别人的提交（审查器在 9491da2 上实测报出）。
 *  现在只认调用方传进来的那笔 sha。 */
function verifyCommitScope(sha) {
  const parentRev = git(['rev-parse', `${sha}^`]);
  if (parentRev.status !== 0) return { ok: true, sha, stray: [] }; // 仓库第一个提交，没有父可比
  const parent = parentRev.stdout.trim();
  const changed = git(['diff', '--name-only', '--no-renames', parent, sha])
    .stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  const stray = changed.filter((f) => !todoSet.has(f));
  // 空提交：本笔树与父树 hash 完全相同 = 改动根本没进树。diff 为空时上面的 stray 抓不到，
  // 现场 de7cc57（2026-12-22）就是这样：落票 0 文件 0 行，仍生成了一棵等于父树的提交。
  const myTree = git(['rev-parse', `${sha}^{tree}`]).stdout.trim();
  const parentTree = git(['rev-parse', `${parent}^{tree}`]).stdout.trim();
  const emptyTree = Boolean(myTree) && myTree === parentTree;
  return { ok: stray.length === 0 && !emptyTree, sha, stray, emptyTree };
}

// 2026-12-22 补：提交一旦成立，立刻确认「这笔进没进审查账」。
// 现场：b43f4f1（27 文件）、8106b12、438eda6、80bc460 都是钩子没触发（或进程被中断在 ci-sync 阶段），
// 提交成功了但账本里没有，只能事后靠人想起来补。所以这件事必须紧贴提交那一刻做，
// 不能放在脚本最后——最后那段随时可能被人掐掉、被中断，等于没写。
const REVIEW_HOME = process.env.REVIEW_HOME || 'D:/agent-data/mcp-review';
// 2026-12-22 修：只有「本脚本所在的仓库」才走审查登记 + 等结论。
// 现场：test-commit-own.mjs / test-commit-own-tree-guard.mjs 用 COMMIT_ROOT 在临时仓库里跑同一套事务，
// 结果提交后去问 gate：临时仓库的号当然不在账本里 → 退出码 12 → 用例里「本单提交成功」直接判红。
// 顺带把「临时仓库的号被塞进真队列」这条路也堵掉。别的仓库要审，显式 COMMIT_REVIEW=1；要关，COMMIT_REVIEW=0。
const SELF_REPO = path.resolve(path.dirname(process.argv[1] || ''), '..');
const REVIEW_ON = process.env.COMMIT_REVIEW === '1'
  || (process.env.COMMIT_REVIEW !== '0' && ROOT.toLowerCase() === SELF_REPO.toLowerCase());

// 开工调研闸：代码/脚本改动必须有新鲜调研记录（本地现状 + 社区口径 + 来源），缺则拒交。
// 临时仓/别仓随 REVIEW_ON 豁免；RECON_GATE=0 应急关闭。纯文档/配置由 recon-gate 内部豁免。
if (REVIEW_ON && process.env.RECON_GATE !== '0') {
  const recon = checkRecon({ root: ROOT, todo, message: MESSAGE });
  if (!recon.ok) { console.error('✗ ' + recon.reason); process.exit(1); }
  console.log('  [调研闸] ' + (recon.skip || '已有新鲜开工调研记录'));
}

const ensureReviewQueued = (fullSha) => {
  if (!fullSha) return;                            // 拿不到自己的号就别瞎补
  if (!REVIEW_ON) return;                          // 临时仓库/别的仓库：不登记、不审
  // 账本/队列里存的位数不统一：钩子交上来的是 7 位，手工 add 过的也有全 40 位。
  // 只比 8 位会两头都不命中（审查 a4550b0 第 2 条）→ 一律按 7/8/10/40 位全试。
  const keys = [fullSha.slice(0, 7), fullSha.slice(0, 8), fullSha.slice(0, 10), fullSha].filter(Boolean);
  for (const f of ['reviews-handoff.jsonl', 'queue.jsonl']) {
    let txt = '';
    try { txt = fs.readFileSync(path.join(REVIEW_HOME, f), 'utf8'); } catch { continue; }
    if (txt.split('\n').some((l) => keys.some((k) => l.includes(k)))) return;   // 已在账或已在队
  }
  const add = spawnSync(process.execPath,
    [path.join(REVIEW_HOME, 'queue.mjs'), 'add', fullSha, `--repo=${ROOT.replace(/\\/g, '/')}`],
    { encoding: 'utf8', windowsHide: true });
  if (add.status === 0) console.log('  [审查] 钩子没把这笔送进账，已补入队（queue.mjs add）');
  else console.log(`  [审查] 钩子没送进账、补入队也失败：${(add.stderr || add.stdout || '').trim().split('\n')[0]}`);
};

/** 返回 { ok, err }：ok=真的提交成功（退出码 0 且 HEAD 前进）。 */
function transact() {
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try { fs.rmSync(IDX_FILE, { force: true }); } catch { /* 不存在 */ }
    // ① 锁内取最新基线：这一步是"不回退别人改动"的关键
    const rt = git(['read-tree', 'HEAD'], GITENV);
    if (rt.status !== 0) return { ok: false, err: rt.stderr || 'read-tree 失败' };
    // ② 只暂存本单路径（-A 让删除也被记录）
    // ②b 钩子必须无条件进本单（2026-12-22，实测两轮才挖到底）：
    //   core.fileMode=false（Windows 默认，本机就是）下 git 既看不到也不记录文件执行位，
    //   所以「把钩子从 644 改成 755」这件事在 git status/diff 里根本不显示 —— 它进不了上面
    //   的 changed 集合，会被当成「本单没改动」直接过滤掉，最后提交成空提交（实测发生了）。
    //   而 644 的钩子在 Linux/macOS/CI/任何人 clone 的库上会被 git 直接忽略，只打一行
    //   "hook was ignored because it's not set as executable" —— 闸装好了，永远不执行。
    //   本机因为钩子照样跑（git 不看位），这个问题彻底隐身，post-commit 就这样一直是 644
    //   跑了两个多月。手工 update-index --chmod=+x 只能撑到下一次 git add（下面这行就抹了），
    //   所以必须每次提交都补，且钩子路径要无条件纳入 add。
    const hookPaths = [...new Set([...uniq, ...todo])]
      .filter((f) => f.startsWith('.githooks/') && fs.existsSync(path.join(ROOT, f)));
    const addPaths = [...new Set([...todo, ...hookPaths])];
    const add = git(['add', '-A', '--', ...addPaths], GITENV);
    if (add.status !== 0) return { ok: false, err: add.stderr || '暂存失败' };
    if (hookPaths.length) {
      const chmod = git(['update-index', '--chmod=+x', '--', ...hookPaths], GITENV);
      if (chmod.status !== 0) return { ok: false, err: chmod.stderr || '补钩子执行位失败' };
    }
    // ③ 自检：隔离索引里除本单路径外不许有任何东西
    const staged = git(['diff', '--cached', '--name-only', '--no-renames'], GITENV)
      .stdout.split('\n').map((s) => s.trim()).filter(Boolean);
    const extra = staged.filter((f) => !todoSet.has(f));
    if (extra.length) {
      console.error('✗ 隔离索引里混入了不属于本单的路径（事务已中止）：');
      extra.slice(0, 10).forEach((f) => console.error(`    ${f}`));
      return { ok: false, err: '隔离索引自检失败' };
    }
    // ④ 提交：不带 pathspec，提交的就是这个隔离索引（tree = 最新 HEAD + 本单路径）
    // 提交前记下父 sha：并发会话可能在我 commit 期间/之后又落一笔，之后单靠 HEAD 认不出哪笔是我的。
    const baseHead = git(['rev-parse', 'HEAD']).stdout.trim();
    // 2026-12-22：消息尾部挂 Bridge-Batch trailer，归属反查用。
    // 现场：我这轮 3 个文件被别人的提交捎走（37163c98 标题是 janitor 的、aae9738 是 selftest 的），
    // 标题记不到我头上，但那几笔的批次名是我的 → 有 trailer 就能 `git log --grep="Bridge-Batch: <单>"` 反查。
    const msgWithTrailer = `${MESSAGE}\n\nBridge-Batch: ${path.relative(ROOT, batchPath).replace(/\\/g, '/')}`;
    // 2026-12-24：把自己的 sid 注入这次的 commit 环境，钩子里的闸（suggestion-gate 等）直接读它。
    // 不注入的话，钩子那层进程链是 node ← bash ← git ← node，靠沿父进程链「第一个非通道进程」推断
    // 会落到宿主不同层的 pid 上，实测钩子里认出的 sid 与本会话不一致 → 闸当成「名下没有建议」放行（假绿）。
    const commitEnv = { ...GITENV, COMMIT_BATCH: path.relative(ROOT, batchPath).replace(/\\/g, '/') };
    if (!commitEnv.QQ_BRIDGE_SID) {
      const sidNow = sessionIdSync();
      if (sidNow.sid) commitEnv.QQ_BRIDGE_SID = String(sidNow.sid);
    }
    const r = git(['commit', '-m', msgWithTrailer], commitEnv);
    process.stdout.write(r.stdout || '');
    process.stderr.write(r.stderr || '');
    if (r.status === 0) {
      // ⑤ 提交后自审（2026-12-21）：pre-commit 钩子跑在同一个索引上，任何一处误写索引都会让
      // 这次提交带上不属于本单的改动——现场 adc8bcb / 07de1cf 就是这样把 351 个文件记成删除的
      // （③ 的自检在钩子之前跑，拦不到）。这里比对「提交 vs 父」的路径，超范围就立刻撤回这次提交，
      // 宁可失败也不能让主干带上莫名的删除。
      // 只认「git commit 自己回报的那笔 sha」= 我自己这笔。
      // 原来用 `rev-list --reverse --ancestry-path baseHead..HEAD` 取第一条：并发会话在我提交前落了 B 时
      // （我的提交的父就是 B），列表是 [B, M]，取到 B → 审错对象、还会给出「reset --soft B^」这种撤掉别人
      // 提交的错误建议（审查器 2026-12-21 在 6db50f0 上实测报出）。提交输出里的短 sha 是 git 自己给的，
      // 并发再多也只指向这一笔。
      const commitOut = `${r.stdout || ''}\n${r.stderr || ''}`;
      const shaHit = commitOut.match(/\[[^\]\n]*?([0-9a-f]{7,40})\]/);
      let mine = '';
      if (shaHit) {
        const rp = git(['rev-parse', '--verify', `${shaHit[1]}^{commit}`]);
        if (rp.status === 0) mine = rp.stdout.trim();
      }
      if (!mine) {
        // 输出被本地化/改版导致解析不到时，退回 HEAD——但必须先确认 HEAD 的提交说明就是本次这条，
        // 否则等于把别人的提交当自己的审、甚至 reset 掉别人的活。
        const headSha = git(['rev-parse', 'HEAD']).stdout.trim();
        const headBody = headSha ? git(['log', '-1', '--format=%B', headSha]).stdout.trim() : '';
        if (headSha && headBody === MESSAGE.trim()) mine = headSha;
        else console.error('  ! 认不出本次提交的 sha（提交输出里没有可解析的短 sha，且 HEAD 说明对不上），跳过提交后自审。');
      }
      // 认出的这笔必须落在本次基线之后：不是的话说明认错了对象，宁可不自审也不拿别人的提交开刀。
      if (mine && baseHead && git(['merge-base', '--is-ancestor', baseHead, mine]).status !== 0) {
        console.error(`  ! 认出的提交 ${mine.slice(0, 7)} 不在本次基线 ${baseHead.slice(0, 7)} 之后，跳过提交后自审。`);
        mine = '';
      }
      const treeOk = mine ? verifyCommitScope(mine) : { ok: true, sha: '', stray: [] };
      if (!treeOk.ok) {
        const now = git(['rev-parse', 'HEAD']).stdout.trim();
        if (treeOk.emptyTree) {
          const label = `提交 ${mine.slice(0, 7)} 是空提交（树与父提交相同，改动没进树）`;
          if (now !== mine) {
            console.error(`✗ ${label}，且它已不是 HEAD（并发会话在我之后又提交了 ${now.slice(0, 7)}），不自动撤回。`);
            return { ok: false, err: '空提交（改动未进树），已被后续提交压住，需人工处置' };
          }
          console.error(`✗ ${label}，已撤回这次提交（HEAD 回到父提交）。`);
          const undo = git(['reset', '--soft', `${mine}^`]);
          if (undo.status !== 0) console.error(`  ! 撤回失败，请手动 git reset --soft ${mine}^：${(undo.stderr || '').trim()}`);
          return { ok: false, err: '空提交（改动未进树），已撤回' };
        }
        treeOk.stray.slice(0, 10).forEach((f) => console.error(`     ${f}`));
        if (now !== mine) {
          // 别人的提交压在这笔上面了：撤 HEAD^ 会撤掉别人的活，绝不自动做，留给人看。
          console.error(`✗ 提交 ${mine.slice(0, 7)} 混进了本单之外的 ${treeOk.stray.length} 个路径，但它已不是 HEAD（并发会话在我之后又提交了 ${now.slice(0, 7)}），不自动撤回。`);
          console.error(`  → 请人工处理：git reset --soft ${mine}^  会把 ${now.slice(0, 7)} 一起撤掉；要只回退这一笔用 git revert ${mine}。`);
          return { ok: false, err: `提交树被污染（${treeOk.stray.length} 个越界路径），已被后续提交压住，需人工处置` };
        }
        console.error(`✗ 提交 ${mine.slice(0, 7)} 混进了本单之外的 ${treeOk.stray.length} 个路径，已撤回这次提交（HEAD 回到父提交）：`);
        const undo = git(['reset', '--soft', `${mine}^`]);
        if (undo.status !== 0) console.error(`  ! 撤回失败，请手动 git reset --soft ${mine}^：${(undo.stderr || '').trim()}`);
        return { ok: false, err: `提交树被污染（${treeOk.stray.length} 个越界路径），已撤回` };
      }
      ensureReviewQueued(mine);        // 紧贴提交：钩子没送进账就当场补，别等到脚本收尾
      return { ok: true, err: '', sha: mine };
    }
    const err = (r.stderr || '') + (r.stdout || '');
    const racy = /cannot lock ref|failed to lock|index\.lock|another git process|but expected/i.test(err);
    if (!racy || attempt === RETRIES) return { ok: false, err };   // 钩子拦下：原样报错，不重试
    console.log(`  ↻ 与其它提交撞在 ref/index 锁上，取最新 HEAD 后重试（${attempt}/${RETRIES}）…`);
    sleep(300 * attempt + Math.floor(Math.random() * 600));   // 加抖动：4 个会话同时退避会整齐地再撞一次
  }
  return { ok: false, err: '重试次数用尽' };
}

acquireLock();
let result;
try {
  result = transact();
} finally {
  try { fs.rmSync(IDX_FILE, { force: true }); } catch { /* 不存在 */ }
  releaseLock();
}

if (!result.ok) {
  console.error('提交失败（钩子拦下或冲突），清单未回填。');
  if (result.err) console.error(String(result.err).trim().split('\n').slice(0, 6).join('\n'));
  process.exit(1);
}

// 2026-12-21 修：这里原来收尾再读一次 HEAD，结果报出来的不是我这笔。
// 现场：我提交 6dce350，post-commit 里的 ci-sync 重试了 7 次（约 3.5 分钟），期间别的会话
// 又提交了 8428ebc，等这里读 HEAD 时 HEAD 已经是 8428ebc —— 于是脚本报「✅ 8428ebc 已提交」，
// 清单里 commit 也记成别人的号，人和审查都会对错对象。
// 现在只用提交那一刻认出来的自己那笔（transact 里从 git commit 输出解析、并核过基线祖先关系）。
const sha = result.sha
  ? git(['rev-parse', '--short', result.sha]).stdout.trim()
  : git(['rev-parse', '--short', 'HEAD']).stdout.trim();
if (!result.sha) console.log('  ! 没拿到本次提交自己的 sha，下面的号是收尾时的 HEAD，可能已被别的会话顶掉。');
// 收尾：把共享索引里**本单这些路径**回正到新 HEAD（只动本单路径，别人的暂存一个字节不碰）。
// 为什么必须做：隔离索引提交会让共享 .git/index 相对新 HEAD "变旧"，`git status` 会把已提交文件
// 显示成暂存（旧内容）——下一个人裸提交就会把它回退。2026-12-12 实测复现。
const reset = git(['reset', '-q', '--', ...todo]);
if (reset.status !== 0) console.log(`  ! 共享索引回正失败（不影响本次提交，但 git status 会显示陈旧暂存）：${(reset.stderr || '').trim()}`);
// 2026-12-22 深修（这是「钩子执行位修了又坏」的最终根因）：
// `git reset -- <path>` 在 core.fileMode=false 下是按**工作区的实际 mode** 回写索引的，
// 而 Windows 检出里文件就是 644 —— 于是上面刚 update-index --chmod=+x 设好的 100755，
// 被这一行 reset 当场抹回 644；下一笔 add 再写 644，提交树也就变回 644，无限复发。
// 实证：01aa769d 提交后立即 `git ls-files -s .githooks/` → post-commit/reference-transaction 又是 100644。
// 所以 reset 之后必须对钩子路径补一次 chmod，让索引与 HEAD 保持一致。
const hookPathsAfter = todo.filter((f) => f.startsWith('.githooks/') && fs.existsSync(path.join(ROOT, f)));
if (hookPathsAfter.length) {
  const chmodAfter = git(['update-index', '--chmod=+x', '--', ...hookPathsAfter]);
  if (chmodAfter.status !== 0) console.log(`  ! 钩子执行位回正失败（索引会退回 644）：${(chmodAfter.stderr || '').trim()}`);
}
// 2026-12-23：这里原来把 commit/status 回写进批次 json——那正是「每单留一个 M」的源头（见上面 batchRel 段）。
// 现在只把它打到屏上，磁盘上的清单保持提交时的样子（它已随本笔入库）。要查「哪笔对应哪个清单」看 state/own-commits.jsonl。
console.log(`\n✅ ${sha} 已提交（隔离索引 + 锁内最新基线）；清单 ${path.relative(ROOT, batchPath).replace(/\\/g, '/')} 随本笔入库，sha 记在 state/own-commits.jsonl`);

// 2026-12-22 补：把「我这一笔」记到 state/own-commits.jsonl。
// 为什么必须有这个文件：回执以前拿 `git rev-parse HEAD` 去账本里认领结论，而 HEAD 会被并行会话推着走——
// 别人提交并过审后 HEAD 停在他那笔上，回执就把他的 PASS 当成我这轮的（用户原话：「拿着别人的回执来回复」）。
// 回执现在只认这里记下的号（或显式 --sha=）；不记就等于回执永远说不出「我这笔审了个啥」。
// 2026-12-22 修（两处）：
// ① 原来写成 `if (REVIEW_ON && result.sha)`——审查由 post-commit 钩子送单时 REVIEW_ON 是关的，
//    于是正常提交根本没记，回执永远查不到我这笔（实测：提交 9db7796a 过审 PASS 后 state/own-commits.jsonl 仍不存在）。
//    现在只要拿到自己那笔就记，跟审查开关无关。
// ② 原来是「读全文件 → push → 整份覆盖写」，两个会话同时提交时后写者会覆盖先写者的记录。
//    改成追加写（appendFileSync），只在行数过多时剪枝。
if (result.sha) {
  try {
    fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true });
    const f = process.env.OWN_COMMITS_FILE || path.join(ROOT, 'state', 'own-commits.jsonl');   // 可覆盖：为了能拿临时文件验剪枝，不拿真台账试刀
    // 2026-12-23 补 sid：账本是全仓共用的，多会话都往里写；只有时间戳的话，
    // 回执读「窗口内最新一条」会把别人的提交认成我这一笔（实测把 553a35aa 报成我的）。
    const sidInfo = sessionIdSync();
    const row = {
      at: new Date().toISOString(),
      sha: result.sha,
      short: sha,
      repo: ROOT.replace(/\\/g, '/'),
      batch: path.relative(ROOT, batchPath).replace(/\\/g, '/'),
      msg: MESSAGE,
      sid: sidInfo.sid || '',
      host: sidInfo.host || '',
    };
    fs.appendFileSync(f, JSON.stringify(row) + '\n', 'utf8');
    // 剪枝：超过 400 行就只留最后 200 行（剪枝失败不影响回执，最多文件长一点）
    // 2026-12-22 再修（审查挑出的「后写覆盖先写」残留点）：上面已经改成 append 了，但剪枝这一段
    // 还是「读全量 → 整份覆盖写」；两个会话同时剪枝时，后写者拿的是自己那份旧快照，会把先写者
    // 刚追加的行一起盖掉，那笔提交的记录就从 stat 里消失（回执又认不出「我这一笔」）。
    // 改成写临时文件再 rename：落盘要么整份换新，要么根本没换，中间不存在半份快照。
    try {
      const lines = fs.readFileSync(f, 'utf8').split('\n').filter((s) => s.trim());
      if (lines.length > 400) {
        // 2026-12-22 再补一层（审查器报的残留点）：tmp+rename 只保证"半份文件不会出现"，
        // 但**读**这里到**rename** 之间别人 append 的行，会被 rename 整份换掉而静默丢失。
        // 加独占锁 diet.lock：抢不到就放弃本次剪枝（文件长一行无所谓，丢记录才要命）；
        // 抢到后在锁内**重读**一次，避免拿着旧快照覆盖。
        const dietLock = `${f}.diet.lock`;
        let fd = null;
        const grab = () => { try { return fs.openSync(dietLock, 'wx'); } catch { return null; } };
        fd = grab();
        if (fd === null) {
          // 2026-12-23：这把锁是 wx 建的，谁要是死在 close/rm 之间，锁会永久留着 ——
          // 之后每次提交都「抢不到锁 → 跳过剪枝」，文件无限长、回执每次整份读。超过 60s 视为残留并接管。
          let stale = false;
          try { stale = Date.now() - fs.statSync(dietLock).mtimeMs > 60_000; } catch { stale = false; }
          if (stale) {
            try { fs.rmSync(dietLock, { force: true }); } catch { /* 抢不到就下次再说了 */ }
            fd = grab();
          }
        }
        if (fd !== null) {
          try {
            const cur = fs.readFileSync(f, 'utf8').split('\n').filter((s) => s.trim());
            if (cur.length > 400) {
              const tmp = `${f}.${process.pid}.tmp`;
              fs.writeFileSync(tmp, cur.slice(-200).join('\n') + '\n', 'utf8');
              fs.renameSync(tmp, f);
            }
          } finally {
            try { fs.closeSync(fd); } catch { /* 已关 */ }
            try { fs.rmSync(dietLock, { force: true }); } catch { /* 已没了 */ }
          }
        }
      }
    } catch { /* 剪枝失败无所谓，下一次提交再试 */ }
  } catch (e) {
    console.log(`  ! 记 own-commits 失败（回执将认不出我这一笔）：${String(e && e.message || e).slice(0, 120)}`);
  }
}

// 收尾再确认一次（幂等）：万一上面那次因为并发/文件锁没写进去。
ensureReviewQueued(result.sha || '');
// 回执与完成判据写在这里，人不用记：把下面第一行的输出原样贴到回复最后一行。
// 带 --sha= 是我这笔的号：回执只认它，不去猜 HEAD（HEAD 可能是别人的，2026-12-22 修）。
console.log(`  回执：node scripts\\review-receipt.mjs --sha=${sha}`);

// 2026-12-24 补：绕闸账本一直在记，却没人念。现场 a76e4b10：pre-commit 报了 ✘ 最终的票却没落，
// post-commit 的 gate-receipt --verify 把这一笔老老实实写进了 state/gate-bypass.jsonl，
// 可当场谁也不知道，事后只能靠翻账本才看见。账记了不念＝没记。收尾念一次，只念上次之后新增的，
// 免得同一笔天天刷屏（已念过的写进 state/.gate-bypass-notified）。
try {
  const byF = path.join(ROOT, 'state', 'gate-bypass.jsonl');
  const markF = path.join(ROOT, 'state', '.gate-bypass-notified');
  if (fs.existsSync(byF)) {
    const rows = fs.readFileSync(byF, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    // 水位文件坏掉（空/被写垃圾）时 Number() 得 NaN，而 `at > NaN` 恒假 —— 念账会彻底哑掉，
    // 又回到「账记了没人看」。非有限数一律当 0，宁可重念一遍也不静默。
    // 游标改行数（2026-12-26 收口 a1124a8）：以前存「已念过的最大 at」，同一秒里再落一笔
    // （`at > seen` 为假）就永远念不出来；而且 Math.max(...rows) 在账本上万行时会爆栈。
    // 这份账本只追加、不重写，所以「已念到第几行」才是稳的游标，存成 {"n": 行数}。
    // 旧格式（纯数字 at）照旧读一次：升级后第一笔仍按时间过滤，下次自动变成行数。
    const seenRaw = fs.existsSync(markF) ? fs.readFileSync(markF, 'utf8').trim() : '';
    let cursorN = null;
    let legacyAt = 0;
    if (seenRaw.startsWith('{')) {
      try {
        const p = JSON.parse(seenRaw);
        if (p && Number.isFinite(Number(p.n))) cursorN = Math.max(0, Math.min(Number(p.n), rows.length));
      } catch { /* 坏文件：从头念一遍，不静默 */ }
    } else {
      const n = Number(seenRaw);
      legacyAt = Number.isFinite(n) ? n : 0;
    }
    const fresh = cursorN === null ? rows.filter((r) => Number(r.at) > legacyAt) : rows.slice(cursorN);
    if (fresh.length) {
      console.log(`  ⚠ 绕闸账本新增 ${fresh.length} 笔（pre-commit 没落票就提交了）：`);
      fresh.slice(-5).forEach((r) => console.log(`     · ${String(r.head || '').slice(0, 8)} ${String(r.subject || '').slice(0, 40)}`));
      console.log('     查：node scripts/gate-receipt.mjs --check --days 7');
      fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true });
      fs.writeFileSync(markF, JSON.stringify({ n: rows.length }));
    }
  }
} catch { /* 念不出来不影响提交结果 */ }

// 2026-12-22 补：提交命令自己等审查出结论，别把「排队中」留给会话去操心。
// 现场：有会话提交完看到 gate=2（排队中）就收尾了，用户看到的是「没审查完就结束任务」。
// 排队是串行的，等一会儿就有结论；等不到就大声说出来，别让「还没审」看起来像「审过了」。
const waitArg = process.argv.find((a) => a.startsWith('--wait-review-ms='));
const WAIT_REVIEW_MS = Number(waitArg ? waitArg.split('=')[1] : (process.env.COMMIT_WAIT_REVIEW_MS || 300000));
if (result.sha && WAIT_REVIEW_MS > 0 && REVIEW_ON) {
  // 一律用自己那笔的**完整提交号**去问（审查 a/b 两条发现：别拿另一个变量、也别拿 7 位对不上账）。
  const mine = result.sha;
  const t0 = Date.now();
  let last = '';
  let code = 2;
  while (Date.now() - t0 < WAIT_REVIEW_MS) {
    const g = spawnSync(process.execPath,
      [path.join(REVIEW_HOME, 'queue.mjs'), 'gate', mine, `--repo=${ROOT.replace(/\\/g, '/')}`],
      { encoding: 'utf8', windowsHide: true });
    last = String(g.stdout || '').trim().split('\n').filter(Boolean).join(' ');
    code = g.status;
    // 只把 0/1/2/3/4 当审查结论（queue.mjs gate 的约定）；null / 其它 = 工具自己出错，
    // 不能当终局（审查第 2 条发现：崩溃会被误报成 FAIL 或“待确认”）。
    if ([0, 1, 2, 3, 4].includes(code) && code !== 2) break;
    if (![0, 1, 2, 3, 4].includes(code)) {
      console.log(`  [审查] gate 自己出错了（status=${code}）：${last.slice(0, 120)} — 继续等`);
    }
    sleep(8000);
  }
  const waited = Math.round((Date.now() - t0) / 1000);
  // 审查第 3 条发现：以前这里只打印、不设退出码，调用方一律看到 0 → 「没审完算成功」。
  // 现在用 10/11/12 明确表示「提交成功但审查没通过」，和提交失败（1）区分开。
  if (code === 0) {
    console.log(`  [审查] ${waited}s 后出结论：${last}`);
    console.log(`  ✓ 这一笔审过了，可以算完成`);
  } else if (code === 1) {
    console.log(`  [审查] ${waited}s 后出结论：${last}`);
    console.log(`  ✗ 审查挑出缺陷（FAIL）：改完重新提交再审，这轮不能算完成`);
    process.exitCode = 10;
  } else if (code === 2) {
    console.log(`  [审查] 等了 ${waited}s 还在排队（${last}）——提交已完成，但审查没过，这轮不算完成；`);
    console.log(`         收工前再跑：node /srv/\agent-data\\mcp-review\\queue.mjs gate ${mine} --repo=D:/qq-bridge`);
    process.exitCode = 11;
  } else if (code === 4 || code === 3) {
    console.log(`  [审查] ${waited}s 后要人看（退出码 ${code}）：${last}`);
    console.log(`         有具体发现就按发现改；零发现按通过记（gate 会自己给 0）`);
    process.exitCode = 12;
  } else {
    console.log(`  [审查] ${waited}s 后仍没拿到结论（status=${code}）：${last.slice(0, 160)}`);
    process.exitCode = 11;
  }
}
