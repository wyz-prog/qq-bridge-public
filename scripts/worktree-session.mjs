// worktree-session.mjs — 给每个会话一个独立工作树（2026-12-12 / 2026-12-13 加宿主维度）
//
// 为什么：多个会话共用 D:/qq-bridge 一个工作树时，A 正在改的文件会被 B 的写入直接覆盖，
// 这不是"之后能解冲突"的 merge conflict，是当场丢数据；租约只能让人排队，不能让人并行。
//
// 「多会话」不只指豆包：Trae 多会话、WorkBuddy 多会话、MiniMax 多会话，以及任何将来接进来的宿主，
// 都在同一个 D:/qq-bridge 上干活。所以这套工具刻意做成**宿主无关**：
//   · 不读任何宿主的 sid 环境变量（实测豆包每调一次工具就起新 shell，锚点漂移，不可靠）
//   · owner 由调用方显式自报：`--owner trae:session-a`、`--owner workbuddy:1`、`--owner minimax:x`
//   · 归属文件落在主目录 state/worktrees/<名字>.json（state 不进 git，所有树通过 junction 都能读）
//
// 社区口径（2026）：Claude Code `--worktree`、Codex、Cursor 都内置 worktree 隔离；GitButler 虚拟分支
// 官方承认文件重叠会 race。worktree 把"运行时静默覆盖"换成"merge 时可见的 git 冲突"。
//
// 本仓库的特殊处：桥接进程在主目录跑，state/ 是活数据、config.json 含凭据且不进 git。
// 所以 node_modules / state / config.json 做成 junction 指回主目录：
//   · 只读验证（verify / bench / metrics）完全可用，实测五步 PASS
//   · 会写 state 的测试仍要回主目录跑，否则两边同时写同一份 state
//
// 用法：
//   node scripts/worktree-session.mjs create <名字> [--owner <宿主:会话>]
//   node scripts/worktree-session.mjs list
//   node scripts/worktree-session.mjs remove <名字>
//   node scripts/worktree-session.mjs prune [--apply]     默认只报告；--apply 才真删（只删干净的）
//
// 规矩：worktree 里只做"改码 + 只读验证"，合并回 baseline-clean 后再在主目录重启桥接——
// 运行中的进程永远读主目录，不会自己跑到 worktree 里。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const WT_ROOT = process.env.QQ_BRIDGE_WT_ROOT || '/srv/\qq-bridge-wt';
const OWNER_DIR = path.join(ROOT, 'state', 'worktrees');
const SHARED = [
  ['node_modules', path.join(ROOT, 'node_modules')],
  ['state', path.join(ROOT, 'state')],
  ['config.json', path.join(ROOT, 'config.json')],
];
const HOSTS = ['doubao', 'trae', 'workbuddy', 'minimax', 'cursor', 'claude', 'other'];

function git(args, cwd = ROOT) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function safeName(name) {
  const n = String(name || '').trim();
  if (!/^[a-zA-Z0-9._-]{2,40}$/.test(n)) throw new Error(`名字只能用字母数字 . _ -（2~40 字符）：${n}`);
  return n;
}

function normOwner(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length > 60) throw new Error(`owner 太长（≤60）：${s}`);
  const host = s.split(':')[0].toLowerCase();
  if (!HOSTS.includes(host)) throw new Error(`owner 要以宿主开头：${HOSTS.join(' / ')}（收到 ${s}）`);
  return s;
}

function ownerFile(name) {
  return path.join(OWNER_DIR, `${name}.json`);
}

function writeOwner(name, owner, extra = {}) {
  fs.mkdirSync(OWNER_DIR, { recursive: true });
  const rec = { name, owner: owner || 'unknown', createdAt: new Date().toISOString(), ...extra };
  fs.writeFileSync(ownerFile(name), `${JSON.stringify(rec, null, 2)}\n`);
  return rec;
}

function readOwner(name) {
  try {
    return JSON.parse(fs.readFileSync(ownerFile(name), 'utf8'));
  } catch {
    return null;
  }
}

// 链接类型按目标性质选：
//   · 目录 → junction（NTFS 原生，不需要管理员权限）
//   · 文件 → 硬链接（junction 只能指向目录；指文件时 Windows 会建出一个"打不开的目录"，
//     表现为 existsSync 为 true、readFileSync 报 ENOENT——2026-12-13 实测踩到：
//     worktree 里 config.json 变成这种坏链接，9 条读 config 的测试全红，看着像代码坏了）
function isDanglingLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink() && !fs.existsSync(fs.realpathSync(p));
  } catch {
    return false;
  }
}

function linkShared(dir) {
  const made = [];
  for (const [name, target] of SHARED) {
    const dst = path.join(dir, name);
    if (fs.existsSync(dst) || isDanglingLink(dst)) continue;
    if (!fs.existsSync(target)) continue;
    if (fs.statSync(target).isDirectory()) fs.symlinkSync(target, dst, 'junction');
    else fs.linkSync(target, dst);
    made.push(name);
  }
  return made;
}

// 建完就验一遍：能读才算接上。只报不抛——建树成功但共享没接上，是"能改码但跑不了测试"，
// 用户需要知道，而不是在第一次跑测试时看到一堆 ENOENT 去怀疑代码。
function checkLinks(dir) {
  const bad = [];
  for (const name of Object.keys(Object.fromEntries(SHARED))) {
    const p = path.join(dir, name);
    try {
      if (fs.statSync(p).isDirectory()) fs.readdirSync(p);
      else fs.readFileSync(p).subarray(0, 1);
    } catch {
      bad.push(name);
    }
  }
  return bad;
}

function create(nameRaw, ownerRaw) {
  const name = safeName(nameRaw);
  const owner = normOwner(ownerRaw) || process.env.QQ_BRIDGE_OWNER || 'unknown';
  const dir = path.join(WT_ROOT, name);
  if (fs.existsSync(dir)) throw new Error(`目录已存在：${dir}`);
  const branch = `wt/${name}`;
  const base = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  fs.mkdirSync(WT_ROOT, { recursive: true });
  git(['worktree', 'add', '-b', branch, dir, base]);
  const made = linkShared(dir);
  writeOwner(name, owner, { branch, base, dir, sessionId: process.env.COORD_SID || '' });
  console.log(`✓ 工作树 ${dir}`);
  console.log(`  分支 ${branch}（从 ${base} 起）· owner ${owner}`);
  console.log(`  已接回主目录：${made.length ? made.join('、') : '无（目标不存在或已存在）'}`);
  const bad = checkLinks(dir);
  if (bad.length) {
    console.log(`  ⚠ 共享没接上，读不到：${bad.join('、')}（这棵树能改码，但读 config/state 的测试会红）`);
    console.log('    修法：删掉这几个坏链接再跑一次 create 的同名校验，或手工硬链接到主目录同名文件。');
  }
  console.log('');
  console.log('  cd ' + dir);
  console.log('  改完 → git diff → 提交（批次清单里写清楚 owner）→ 合回 ' + base);
  console.log('  注意：state 是 junction，写 state 的测试回主目录跑；运行中的桥接只认主目录。');
}

function list() {
  const raw = git(['worktree', 'list', '--porcelain']);
  const blocks = raw.split(/\n\n+/).filter(Boolean);
  const rows = [];
  for (const b of blocks) {
    const line = (k) => (b.split('\n').find((x) => x.startsWith(`${k} `)) || '').slice(k.length + 1).trim();
    const dir = line('worktree');
    const head = line('HEAD').slice(0, 7);
    const branch = line('branch').replace('refs/heads/', '') || '(detached)';
    const name = path.basename(dir);
    const meta = readOwner(name);
    const ownDir = dir === ROOT ? '主目录' : meta ? meta.owner : '—';
    rows.push({ dir, head, branch, owner: ownDir, since: meta ? new Date(meta.createdAt).toLocaleString('zh-CN', { hour12: false }).slice(0, 16) : '' });
  }
  const w = (s, n) => String(s).padEnd(n).slice(0, n);
  console.log(`${w('目录', 34)}${w('HEAD', 9)}${w('分支', 22)}${w('owner', 18)}建立`);
  for (const r of rows) console.log(`${w(r.dir, 34)}${w(r.head, 9)}${w(r.branch, 22)}${w(r.owner, 18)}${r.since}`);
  const known = new Set(rows.map((r) => path.basename(r.dir)));
  const orphanMeta = fs.existsSync(OWNER_DIR)
    ? fs.readdirSync(OWNER_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((n) => !known.has(n))
    : [];
  if (orphanMeta.length) console.log(`\n! 归属记录没有对应工作树（可能被手工删了）：${orphanMeta.join('、')}　跑 prune 清理`);
}

function detachLinks(dir) {
  for (const [n] of SHARED) {
    const p = path.join(dir, n);
    try {
      if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p);
    } catch { /* 拆不掉就让 git 自己报 */ }
  }
}

function remove(nameRaw) {
  const name = safeName(nameRaw);
  const dir = path.join(WT_ROOT, name);
  if (!fs.existsSync(dir)) throw new Error(`没有这个工作树：${dir}`);
  detachLinks(dir); // 先拆，免得 worktree remove 顺着链接删到主目录
  const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  if (dirty) {
    console.error(`✗ 工作树里有未提交改动，先处理再删（不自动 --force）：\n${dirty.split('\n').slice(0, 10).join('\n')}`);
    process.exit(1);
  }
  git(['worktree', 'remove', dir]);
  try { git(['branch', '-D', `wt/${name}`]); } catch { /* 分支已删或未合，留着也行 */ }
  try { fs.unlinkSync(ownerFile(name)); } catch { /* 没有归属记录也正常 */ }
  console.log(`✓ 已删除 ${dir}`);
}

// prune：只处理"能确定安全"的两种——元数据残留（目录已不存在）与空目录残留。
// 有未提交改动的树一律跳过并在输出里点名，绝不 force。
function prune(apply) {
  const raw = git(['worktree', 'list', '--porcelain']);
  const dirs = raw.split(/\n\n+/).map((b) => (b.split('\n').find((x) => x.startsWith('worktree ')) || '').slice(9).trim()).filter(Boolean);
  const stale = [];
  for (const d of dirs) {
    if (d === ROOT) continue;
    if (!fs.existsSync(d)) { stale.push({ dir: d, why: '目录已不存在' }); continue; }
    const entries = fs.readdirSync(d).filter((n) => n !== '.git');
    if (!entries.length) { stale.push({ dir: d, why: '空目录' }); continue; }
    const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: d, encoding: 'utf8', windowsHide: true }).trim();
    if (!dirty) { stale.push({ dir: d, why: '干净、无未提交改动（可安全删；--apply 才动）' }); }
  }
  if (!stale.length) { console.log('✓ 没有可清理的工作树'); return; }
  console.log(`可清理 ${stale.length} 个：`);
  for (const s of stale) console.log(`  ${s.dir}　—— ${s.why}`);
  if (!apply) { console.log('\n（dry-run，加 --apply 才真删；有未提交改动的不会出现在上面）'); return; }
  for (const s of stale) {
    const name = path.basename(s.dir);
    try {
      if (fs.existsSync(s.dir)) { detachLinks(s.dir); git(['worktree', 'remove', '--force', s.dir]); }
      else git(['worktree', 'prune']);
      try { fs.unlinkSync(ownerFile(name)); } catch { /* 无记录 */ }
      console.log(`  ✓ 已清理 ${s.dir}`);
    } catch (e) {
      console.log(`  ✗ 清理失败 ${s.dir}：${e.message}`);
    }
  }
}

const argv = process.argv.slice(2);
const cmd = argv[0];
const pos = argv.slice(1).filter((a) => !a.startsWith('--'));
const flag = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : ''; };
try {
  if (cmd === 'create') create(pos[0], flag('--owner'));
  else if (cmd === 'list') list();
  else if (cmd === 'remove') remove(pos[0]);
  else if (cmd === 'prune') prune(argv.includes('--apply'));
  else {
    console.log('用法：node scripts/worktree-session.mjs create <名字> [--owner 宿主:会话] | list | remove <名字> | prune [--apply]');
    process.exit(2);
  }
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}