#!/usr/bin/env node
/**
 * lease-commit-gate.mjs — 提交边界上的租约闸（2026-12-12，N13；同晚第二次踩踏后加"归属"判定）
 *
 * 为什么这道闸才算"机械覆盖所有写入方"：
 *   之前的 task-lease 只挡"愿意走 guard"的会话，豆包没有 hook 接入点，直接 Edit 就绕过去了。
 *   但它们的改动最终都要**提交**——而 .githooks/pre-commit 是三个 agent 共用的关口
 *   （这条结论仓库里 2026-11-18 就写进 hook 注释了，我这次是自己重新推导了一遍才发现它早就在）。
 *   所以把租约检查搬到提交边界，才能盖住"不接 hook 的那一方"。
 *
 * 判据：
 *   ① 租约覆盖：staged 里属于代码/配置的文件，必须被一条**有效租约**覆盖；否则拒绝提交。
 *   ② 归属清晰（2026-12-12 补）：租约只回答"有没有人占"，不回答"占的人是不是你"——
 *      当晚我们刚 guard 了 verify.mjs，另一个会话裸 `git commit` 仍把整个共享 index 提走，
 *      因为闸只做了"文件 ∈ 所有租约的并集"。所以再加一条：staged 的代码文件必须被
 *      **同一份批次清单**（handoff/batches/*.json）完整覆盖；
 *      有清单覆盖 + 有无清单的混在一起 = 踩踏，直接拦。
 *   ③ 整索引封死（2026-12-12 v2）：钩子拿不到 `git commit` 的命令行，但拿得到 GIT_INDEX_FILE。
 *      实测：裸 commit = `.git/index`；`-a` = `.git/index.lock`；`-- <paths>` = `next-index-*.lock`；
 *      commit-own v2 = `.git/idx/txn-*.index`。**整索引提交**（前两种）在共用仓库里等于
 *      "把任何人此刻暂存的东西都提走"，所以代码文件必须带 COMMIT_BATCH 清单声明（且清单要盖住
 *      全部 staged 代码文件）才放行；隔离提交（后两种）只要求"声明的清单盖得住"。
 * 豁免：docs / handoff / state / knowledge-base 等笔记类路径（它们不是互斥对象，
 *       强制排队只会让人习惯性 --no-verify，闸门就废了）。
 *
 * 用法：
 *   node scripts/lease-commit-gate.mjs --staged       （给 pre-commit 用）
 *   node scripts/lease-commit-gate.mjs --files a b    （手工/测试用）
 *   node scripts/lease-commit-gate.mjs --staged --batches-dir <dir>   （测试用）
 *   node scripts/lease-commit-gate.mjs --files a --mode whole|<...>   （测试用：伪造提交形态）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEASES = process.env.COORD_LEASES || path.join(os.homedir(), '.workbuddy', 'coord', 'leases.json');
// 只对这三类强制：会被多会话同时改坏的代码与配置。
const ENFORCED = ['src/', 'scripts/', 'config/', '.githooks/'];
const EXEMPT = ['docs/', 'handoff/', 'state/', 'knowledge-base/', 'identity/', 'constitution/', 'test/'];

const norm = (p) => String(p).replace(/\\/g, '/');

/**
 * 读心跳袋拿「隔壁在跑什么」，只取 pid 还活着的（与 `task-lease.mjs board` 同一口径）。
 * 为什么闸里要这段（2026-12-23）：被挡的人最想知道的是「谁在挡我、它在推什么活」，
 * 而原输出只有「你自己去 guard」。实测一次连续 5 轮提交被挡，每轮都只说「没有租约覆盖」，
 * 完全看不出隔壁同时开了 9 个任务、其中 3 个还占着同一份文件 —— 只能人肉逐个翻 state 目录。
 */
function liveTasks() {
  const dir = path.join(ROOT, 'state');
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^task-lease-hb-.*\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of names) {
    let hb = null;
    try { hb = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    const pid = Number(hb && hb.pid) || 0;
    if (!pid) continue;
    try { process.kill(pid, 0); } catch (e) { if (!(e && e.code === 'EPERM')) continue; }   // ESRCH=死了，跳过；EPERM=别人的进程，算活
    out.push({
      desc: String(hb.desc || '(没写说明)').replace(/\s*#sid=\S+/, '').trim(),
      files: Array.isArray(hb.files) ? hb.files : [],
    });
  }
  return out;
}
const baseName = (p) => String(p).split(/[\\/]/).pop();

/** 清单里的一条路径模式是否覆盖 rel（支持 `dir/**`、`dir/`、精确路径）。 */
export function covers(patterns, rel) {
  for (const raw of patterns || []) {
    const p = norm(raw);
    if (p === rel) return true;
    if (p.endsWith('/**') && rel.startsWith(p.slice(0, -2))) return true;
    if (p.endsWith('/') && rel.startsWith(p)) return true;
    if (p.endsWith('*') && rel.startsWith(p.slice(0, -1))) return true;
  }
  return false;
}

/**
 * 把 staged 代码文件归到"最像的那一份清单"。
 * @param {{name:string, files:string[]}[]} batches
 * @param {string[]} codeFiles 相对仓库根的路径
 * @returns {{best:string|null, covered:string[], uncovered:string[], others:string[]}}
 */
export function attribute(batches, codeFiles) {
  const scored = (batches || [])
    .map((b) => ({ name: b.name, covered: codeFiles.filter((f) => covers(b.files, f)) }))
    .filter((r) => r.covered.length)
    .sort((a, b) => b.covered.length - a.covered.length);
  const best = scored[0] || null;
  const covered = best ? best.covered : [];
  return {
    best: best ? best.name : null,
    covered,
    uncovered: codeFiles.filter((f) => !covered.includes(f)),
    others: scored.slice(1).map((r) => r.name),
  };
}

function stagedFiles(modeFiles) {
  if (modeFiles) return modeFiles;
  try {
    return execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
      .split('\n').map((s) => s.trim()).filter(Boolean);
  } catch { return []; }
}

function loadBatches(dir) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const n of names) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      out.push({ name: j.batch || n.replace(/\.json$/, ''), file: n, files: Array.isArray(j.files) ? j.files : [] });
    } catch { /* 坏清单忽略，不让它撑坏闸门 */ }
  }
  return out;
}

/** 按 COMMIT_BATCH 声明的路径读一份清单（相对路径按仓库根解析）。 */
export function loadBatchFile(batchesDir, declared) {
  const candidates = [path.resolve(ROOT, declared), path.join(batchesDir, path.basename(declared))];
  for (const c of candidates) {
    try {
      const j = JSON.parse(fs.readFileSync(c, 'utf8'));
      return { name: j.batch || path.basename(c, '.json'), files: Array.isArray(j.files) ? j.files : [], expectLines: j.expectLines || null, sessionId: j.sessionId || '' };
    } catch { /* 换下一个候选 */ }
  }
  return null;
}

const GITDIR = (() => {
  try { return execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim(); }
  catch { return path.join(ROOT, '.git'); }
})();

/**
 * 从 GIT_INDEX_FILE 判提交形态（2026-12-12 本机实测）：
 *   裸 git commit  → .git/index              → whole（整索引）
 *   git commit -a  → <gitdir>/index.lock     → whole（整工作树，最危险）
 *   git commit -- <paths> → next-index-*.lock → partial（只含 <paths>）
 *   commit-own v2  → <gitdir>/idx/txn-*.index → isolated
 */
export function indexMode(indexFile, gitDir = GITDIR) {
  const abs = path.isAbsolute(indexFile) ? indexFile : path.resolve(ROOT, indexFile);
  const rel = path.relative(gitDir, abs).replace(/\\/g, '/');
  if (rel === 'index' || rel === 'index.lock') return 'whole';
  if (/^next-index-[^/]*\.lock$/.test(rel)) return 'partial';
  return 'isolated';
}

// --blame（2026-12-12）：拦下时给"最近谁在动这个文件"的线索。
// 为什么需要：这道闸拦的是**提交的人**，改文件的人可能早就走了（豆包这条链路就是这样）。
// 只告诉人"你没租约"会让人以为是他自己的问题；给出时间窗内的 workspace 事件，
// 才能把"拦提交者"变成"指向真凶"，至少能分出「有痕的一方」和「全程无痕的一方」。
const EVENTS = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');
function blameOf(absPath) {
  let mtime = NaN;
  try { mtime = fs.statSync(absPath).mtimeMs; } catch { return '读不到文件时间'; }
  const p2 = (n) => String(n).padStart(2, '0');
  const d0 = new Date(mtime);
  const when = `${d0.getFullYear()}-${p2(d0.getMonth() + 1)}-${p2(d0.getDate())} ${p2(d0.getHours())}:${p2(d0.getMinutes())}:${p2(d0.getSeconds())}`;
  let lines = [];
  try { lines = fs.readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean); } catch { return `改动于 ${when}；事件流读不到，无法归因`; }
  const near = new Set();
  for (const l of lines) {
    const m = l.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
    if (!m) continue;
    const ts = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
    if (Math.abs(ts - mtime) > 15 * 60_000) continue;
    const ws = l.split('|')[1];
    if (ws) near.add(ws.trim());
  }
  const who = near.size ? `该时段有事件：${[...near].join('、')}` : '该时段**无任何事件**——无痕写入（豆包这类不接 hook 的方就是这种形状）';
  return `改动于 ${when}；${who}`;
}

// --numstat（2026-12-12）：清单可以钉住"预计改了几行"，提交时按这项对账。
// 为什么需要：文件级清单盖不住"同一个文件里别人刚写的行"——那次 diff 看过是 +3/−3，
// 提交时实际 +18/−3，多出来的 13 行是并行线在我看完之后写进去的。行数对不上，就说明有人插队。
function numstat(file) {
  try {
    const out = execFileSync('git', ['diff', '--cached', '--numstat', '--', file], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    const line = out.trim().split('\n').find(Boolean);
    if (!line) return null;
    const [a, d] = line.split('\t');
    const add = Number(a);
    const del = Number(d);
    return Number.isFinite(add) && Number.isFinite(del) ? { add, del } : null; // 二进制是 "-"
  } catch {
    return null;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const iFiles = argv.indexOf('--files');
  const files = stagedFiles(iFiles >= 0 ? argv.slice(iFiles + 1).filter((a) => !a.startsWith('--')) : null);
  const iDir = argv.indexOf('--batches-dir');
  const batchesDir = iDir >= 0 && argv[iDir + 1] ? argv[iDir + 1] : path.join(ROOT, 'handoff', 'batches');
  const iMode = argv.indexOf('--mode');
  const mode = iMode >= 0 && argv[iMode + 1]
    ? argv[iMode + 1]
    : indexMode(process.env.GIT_INDEX_FILE || path.join('.git', 'index'), GITDIR);
  const declared = String(process.env.COMMIT_BATCH || '').trim();

  // ① 租约覆盖
  const ABS = new Set();
  // 2026-12-24 补：除了「有没有租约」，还要知道「是谁的租约」。原来只把全部租约的文件并成一个
  // 集合 ABS，等于任何人的租约都能给任何人的提交背书——见下面 ①.1 的现场。
  const OWNERS = new Map();
  try {
    const j = JSON.parse(fs.readFileSync(LEASES, 'utf8'));
    for (const l of j.leases || []) {
      const sid = String(l.sid || l.owner || (String(l.desc || '').match(/#sid=(\S+)/) || [])[1] || '').trim();
      for (const f of l.files || []) {
        const k = norm(f).toLowerCase();
        ABS.add(k);
        if (sid) { if (!OWNERS.has(k)) OWNERS.set(k, new Set()); OWNERS.get(k).add(sid); }
      }
    }
  } catch { /* 没有台账 → 等于没有任何租约，代码文件全拦 */ }

  const need = [];
  const skipped = [];
  const codeFiles = [];

  for (const f of files) {
    const rel = norm(path.relative(ROOT, path.resolve(ROOT, f))).toLowerCase();
    if (EXEMPT.some((p) => rel.startsWith(p)) || !ENFORCED.some((p) => rel.startsWith(p))) { skipped.push(rel); continue; }
    codeFiles.push(rel);
    if (!ABS.has(norm(path.resolve(ROOT, f)).toLowerCase())) need.push(rel);
  }

  if (!files.length) {
    console.log('  [租约闸] 无 staged 文件，放行');
    return 0;
  }

  // ①.4 代码提交必须挂批次清单（2026-12-24 补，堵夹带）
  // 现场：隔壁会话裸 `git add -A` + commit，把本会话未提交的 scripts/suggestion-gate.mjs 一起
  // 带进 d8431d47，审查结论盖错了对象。第 ①.5 条本来就能抓这种形状，但它只在声明 COMMIT_BATCH
  // 时才跑；而按 sid 判「文件是谁的」在钩子环境里不稳定（见 ①.1 的自证）。所以能依赖的只有一件事：
  // 「这一单打算交哪些文件」必须有显式清单 —— 没有清单的代码提交，一律不认。
  // 2026-12-24 补（审查建议 3bc690f）：原文在 ALLOW_UNLISTED 时整段静默放行，事后无从知道
  // 这一笔"没挂清单就进来了"、带的是哪几个文件 —— 留一行痕，但不改判定（仍是放行）。
  if (codeFiles.length && !declared && process.env.ALLOW_UNLISTED) {
    console.error(`  [租约闸] ⚠ ALLOW_UNLISTED=1：${codeFiles.length} 个代码文件没挂清单就放行（${codeFiles.slice(0, 3).join(', ')}${codeFiles.length > 3 ? ' …' : ''}；当天工作日志要写明原因）`);
  }
  if (codeFiles.length && !declared && !process.env.ALLOW_UNLISTED) {
    console.log('  [租约闸] ✗ 这次提交没有挂批次清单（COMMIT_BATCH 为空）：');
    for (const f of codeFiles.slice(0, 8)) console.log(`      ${f}`);
    console.log('  代码/配置提交必须挂清单：否则"这一单要交哪些文件"无从判断，别的会话未提交的改动会被一起带走。');
    console.log('  做法：先写 handoff/batches/<日期>-<主题>.json，再');
    console.log('        node scripts/commit-own.mjs --batch handoff/batches/<那份清单>.json -m "<说明>"');
    console.log('  纯改名/格式确实不该挂清单：ALLOW_UNLISTED=1 git commit …（并在当天工作日志写明原因）');
    return 1;
  }

  // ①.1 别人的租约不算你的租约
  // 现场（2026-12-24）：我改好 scripts/suggestion-gate.mjs 但还没提交，隔壁会话用 `git add -A`
  // 一次性提交时，把这份改动一起带进了 d8431d47。因为 ① 只判「文件 ∈ 所有租约的并集」，
  // 我的租约反而给他的提交背了书——审查对象就此串味（他的审查结论盖了我的改动）。
  // 现在按持有者 sid 判：文件只被别的会话占着 = 「替别人提交」的形状，直接拦。
  // 只有本会话 sid 解析成功时才判（解析不出就退回老行为，不假拦）。
  let curSid = '';
  try {
    const mod = await import('./session-identity.mjs');
    curSid = mod.resolveSession({ root: ROOT, ws: process.env.COORD_WS || 'qq-bridge' }).sid || '';
  } catch { /* 临时仓库/自测环境没有 session-identity，跳过这条 */ }
  const foreign = [];
  if (curSid && !process.env.ALLOW_FOREIGN_LEASE) {
    for (const f of codeFiles) {
      const owners = OWNERS.get(norm(path.resolve(ROOT, f)).toLowerCase());
      if (owners && owners.size && !owners.has(curSid)) foreign.push({ f, owners: [...owners] });
    }
  }
  if (foreign.length) {
    // 2026-12-24 实测：**这条只能警告，不能拦。** 同一份提交，命令行里 sid 是
    // `loc-39252-…`，钩子进程里却解析成 `loc-13720-…`（宿主锚点不同），于是连"我自己占的
    // 文件"都被判成别人的——第一笔就被自己误伤。sid 在本机钩子环境里不是稳定判据。
    // 保留这段是为了把「谁占着这个文件」打进提交日志，便于事后追；真正要堵夹带，
    // 得用不依赖 sid 的判据（staged 代码文件必须被某份批次清单盖住）。
    console.log('  [租约闸] ! 下列代码文件正被别的会话占着（提醒，不拦）：');
    for (const x of foreign.slice(0, 10)) console.log(`      ${x.f}  ← 会话 ${x.owners.join(' / ')}`);
    console.log(`      当前会话解析成：${curSid}（钩子里可能和命令行不一致，所以只提示）`);
    console.log('      若这一单里确实混进了别人的在途改动，先用 git restore --staged <文件> 撤出去。');
  }
  if (need.length) {
    console.log('  [租约闸] ✗ 下列代码/配置改动没有租约覆盖：');
    for (const f of need) {
      console.log(`      ${f}`);
      if (argv.includes('--blame')) console.log(`        ↳ ${blameOf(path.resolve(ROOT, f))}`);
    }
    console.log('');
    console.log('  这条闸是盖住"不接 hook 的那一方"的唯一机械手段——豆包不会自己 guard，但躲不过提交。');
    console.log('  先占租约再提交：');
    for (const f of need) console.log(`      node scripts/task-lease.mjs guard "${norm(path.resolve(ROOT, f))}" -d "用途" --ttl 60`);
    console.log('  确实不该占（比如只是改名/格式）：git commit --no-verify，并在当天工作日志写明原因。');
    // 现场：隔壁在跑什么、有没有人正好占着我要交的文件（2026-12-23 加，见 liveTasks 注释）
    const live = liveTasks();
    if (live.length) {
      console.log('');
      console.log(`  隔壁正在跑 ${live.length} 个任务（心跳都还活着）：`);
      for (const t of live) {
        const hitFiles = need.filter((n) => t.files.some((f) => baseName(f).toLowerCase() === baseName(n).toLowerCase()));
        const tail = hitFiles.length ? `  ← 正占着你要交的 ${hitFiles.map(baseName).join(' / ')}` : '';
        const who = t.files.length ? `占 ${t.files.slice(0, 2).map(baseName).join(' / ')}${t.files.length > 2 ? ` 等 ${t.files.length} 份` : ''}` : '未登记文件';
        console.log(`      · ${t.desc}（${who}）${tail}`);
      }
      if (!live.some((t) => need.some((n) => t.files.some((f) => baseName(f).toLowerCase() === baseName(n).toLowerCase())))) {
        console.log('      （没有人占着你要交的文件，是租约过期或压根没占 —— 直接 guard 再交即可）');
      }
    }
    return 1;
  }

  if (!codeFiles.length) {
    console.log(`  [租约闸] ✓ 无代码/配置改动（跳过 ${skipped.length} 个笔记类文件，形态 ${mode}）`);
    return 0;
  }

  // ①.2 静态检查：本单的 .js/.mjs 必须过 eslint（只开 4 条规则，存量靠 eslint-suppressions.json）。
  //
  // 为什么放在提交闸里：2026-12-14 一天里两笔 CI 红都是**本地就能抓到**的问题——
  // mutation-smoke.mjs 多写一个右括号（Parsing error）、一个变量写了不用（no-unused-vars）。
  // verify 的 lint 步骤排在 49 步的第 40+ 位，提交前几乎不会跑到；而钩子是每次提交必经之路，
  // 只跑本单文件（通常 1–10 个）也就 1–3 秒。
  //
  // 逃生口：SKIP_LINT=1（仅限已知误伤，且当天日志要写原因）。
  if (!process.env.SKIP_LINT) {
    const eslintEntry = path.join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
    const lintTargets = codeFiles.filter((f) => /\.(m?js)$/.test(f) && fs.existsSync(path.join(ROOT, f)));
    if (lintTargets.length && fs.existsSync(eslintEntry)) {
      const r = spawnSync(process.execPath, [eslintEntry, ...lintTargets], { cwd: ROOT, encoding: 'utf8' });
      if (r.status !== 0) {
        const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n');
        console.log(`  [静态检查] ✗ ${lintTargets.length} 个文件里有 eslint 错误：`);
        out.slice(0, 14).forEach((l) => console.log('      ' + l));
        console.log('  修法：node node_modules/eslint/bin/eslint.js <文件>；确实误伤才用 SKIP_LINT=1 并写当天日志。');
        return 1;
      }
      console.log(`  [静态检查] ✓ ${lintTargets.length} 个文件通过 eslint`);
    }
  }

  // ①.5 声明了 COMMIT_BATCH：清单必须盖住**全部** staged 代码文件（两种形态都查）
  if (declared) {
    const b = loadBatchFile(batchesDir, declared);
    if (!b) {
      console.log(`  [租约闸] ✗ COMMIT_BATCH 指向的清单读不到：${declared}`);
      return 1;
    }
    const uncovered = codeFiles.filter((f) => !covers(b.files, f));
    if (uncovered.length) {
      console.log(`  [租约闸] ✗ 提交声明的是批次「${b.name}」，但暂存区混进了不属于它的代码：`);
      uncovered.slice(0, 15).forEach((f) => console.log(`        ${f}`));
      console.log('  这正是"替你交"的形状：清单没写的东西，不该出现在这一单里。');
      return 1;
    }
    // 清单可声明 expectLines：{"src/bridge.js": {"add": 3, "del": 3}}
    // 文件级盖住只说明"这个文件该我交"，不说明"里面只有我的行"。行数对不上就是有人插队。
    const exp = b.expectLines && typeof b.expectLines === 'object' ? b.expectLines : null;
    if (exp) {
      const bad = [];
      for (const [f, want] of Object.entries(exp)) {
        const got = numstat(f);
        const fmt = (x) => `+${x.add}/−${x.del}`;
        if (!got) bad.push(`${f}：清单声明 ${fmt(want)}，暂存区里没有这个文件的改动`);
        else if (got.add !== Number(want.add) || got.del !== Number(want.del)) bad.push(`${f}：清单声明 ${fmt(want)}，实际 ${fmt(got)}`);
      }
      if (bad.length) {
        console.log('  [租约闸] ✗ 改动行数与清单声明不符——文件里混进了不是你的行：');
        for (const x of bad) console.log(`      ${x}`);
        console.log('  要么把那几行让出去（对方先提交，你再 rebase），要么确认后更新清单里的 expectLines。');
        return 1;
      }
      console.log(`  [租约闸] ✓ 改动行数与清单声明一致（${Object.keys(exp).length} 个文件）`);
    }
    // 清单可声明 sessionId：这一单是哪个会话交的。
    // 多会话同仓库时，文件级归属分不清"两个会话各写一份清单盖住同一个文件"——记下 sid 才能追责。
    // 只警告不拦：钩子进程的会话解析可能拿到新 sid（锚点不同），硬拦会误伤正常提交。
    if (b.sessionId) {
      let cur = '';
      try {
        // 懒加载：commit-own 的自测在临时仓库里跑钩子，那里没有 session-identity.mjs。
        // 静态 import 会在解析期就崩掉整条钩子——钩子挂掉的后果是"所有提交都被拒"，比少一条校验糟得多。
        const mod = await import('./session-identity.mjs');
        cur = mod.resolveSession({ root: ROOT, ws: process.env.COORD_WS || 'qq-bridge' }).sid;
      } catch { /* 解析不了就只报清单里的 */ }
      if (cur && cur !== b.sessionId) {
        console.log(`  [租约闸] ! 清单「${b.name}」属于会话 ${b.sessionId}，当前会话是 ${cur}`);
        console.log('      另一个会话的文件混进这一单时，先把它还回去再提交。');
      } else {
        console.log(`  [租约闸] ✓ 清单与当前会话一致（${b.sessionId}）`);
      }
    }
    console.log(`  [租约闸] ✓ 租约覆盖 + 声明清单「${b.name}」盖住 ${codeFiles.length} 个代码文件（形态 ${mode}）`);
    return 0;
  }

  // ②.5 路径提交（`git commit -- <paths>`）：按路径取，但取的是该文件**工作树的全部改动**，
  //      不是"我以为的那几处"。三次踩踏里有两次是这个形态（b02a7ce 带走并行线 13 行 B2 快照）。
  //      路径级隔离挡不住 hunk 级混入，所以代码文件同样要求声明清单。
  if (mode === 'partial') {
    const ap = attribute(loadBatches(batchesDir), codeFiles);
    if (ap.uncovered.length) {
      console.log('  [租约闸] ✗ 路径提交（git commit -- <paths>）带的是文件工作树的**全部**改动，不是你以为的那几处：');
      for (const f of ap.uncovered.slice(0, 10)) console.log(`      ${f}`);
      console.log('  它挡不住"同一个文件里别人刚写的行"。两条路：');
      console.log('      COMMIT_BATCH=handoff/batches/<清单>.json git commit -m "..." -- <files>');
      console.log('      node scripts/commit-own.mjs --batch handoff/batches/<清单>.json -m "..."');
      console.log('  清单里写 expectLines 可以再钉一层行数：{"<file>": {"add": N, "del": M}}');
      return 1;
    }
    console.log(`  [租约闸] ✓ 路径提交（git commit -- <paths>）+ 归属清晰（批次 ${ap.best}，${codeFiles.length} 个代码文件）`);
    return 0;
  }

  // ② 整索引提交：共用仓库里等于"把任何人此刻暂存的都提走"，代码文件必须声明清单
  if (mode === 'whole') {
    if (fs.existsSync(path.join(GITDIR, 'MERGE_HEAD'))) {
      console.log('  [租约闸] ! 合并提交（MERGE_HEAD 存在），放行；冲突解法请写进当天日志');
      return 0;
    }
    console.log('  [租约闸] ✗ 整索引提交（裸 `git commit` 或 `-a`）在共用工作区被禁用：');
    console.log(`      暂存区里有 ${codeFiles.length} 个代码文件，而整索引提交无法证明"它们都是你要交的"。`);
    console.log('      两次踩踏（e24c70f / 196d208）都是这个形态。改用隔离提交：');
    console.log('      node scripts/commit-own.mjs --batch handoff/batches/<你的清单>.json -m "type(scope): ..."');
    console.log('      （它会用独立索引 + 锁内最新基线提交，不碰共享 .git/index）');
    console.log('  确实要手工提交，就显式声明清单 + 指定路径：');
    console.log('      COMMIT_BATCH=handoff/batches/<清单>.json git commit -m "..." -- <files>');
    // 代价优化：如果暂存区恰好被某一份清单完整覆盖，直接把可复制的命令给出来，省掉摸索一步。
    const bs = loadBatches(batchesDir);
    const hint = attribute(bs, codeFiles);
    const bf = bs.find((b) => b.name === hint.best);
    if (bf && !hint.uncovered.length) {
      console.log('');
      console.log(`  你的文件正好被清单「${bf.name}」完整覆盖，直接跑：`);
      console.log(`      node scripts/commit-own.mjs --batch handoff/batches/${bf.file} -m "type(scope): ..."`);
      console.log('      （隔离索引提交，不会带走别人暂存；提交后自动回填清单 hash）');
    }
    return 1;
  }

  // ③ 隔离提交（next-index-* / .git/idx/*）：只提示归属，不拦
  const a = attribute(loadBatches(batchesDir), codeFiles);
  if (!a.uncovered.length) {
    console.log(`  [租约闸] ✓ 隔离提交（${mode}）+ 归属清晰（批次 ${a.best}，${codeFiles.length} 个代码文件）`);
    return 0;
  }
  console.log('  [租约闸] ! 隔离提交（提交内容只来自自己的索引，不会带走别人的暂存），但没有对应批次清单：');
  for (const f of a.uncovered.slice(0, 10)) console.log(`      ${f}`);
  console.log('      建议：先写 handoff/batches/<日期>-<主题>.json，再用 scripts/commit-own.mjs 提交');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code));
}
