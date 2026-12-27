#!/usr/bin/env node
/**
 * 提交闸「回执 + 绕闸记账」（2026-12-18）
 *
 * 自动防线这一维一直有两个洞，都是「闸还在，但没人能证明它生效过」：
 *   ① 闸跑没跑、跑了多久，没有留痕 —— 慢到没人愿意等时，就会被 `--no-verify` 掉，而事后谁也说不清；
 *   ② `--no-verify` 在 git 层面拦不住（它本来就是让人跳过的），但**跳过必须记账**，
 *      否则「一次都没生效」和「每次都生效」在历史里长得一模一样。
 *
 * 做法：以 **暂存树的 tree hash** 为主题做一张票。
 *   - pre-commit 全绿之后 `--stamp` 落一张票（谁、何时、多少文件多少行）；
 *   - post-commit 用 `--verify` 拿 `HEAD^{tree}` 回车票：票在 = 这一笔真过了闸；票不在 = 绕闸或闸崩，记进
 *     `state/gate-bypass.jsonl`，并在巡检 `--check` 里算欠账。
 *   - 为什么用 tree 而不是 commit hash：`--no-verify` 只跳钩子、改不了树；只改 message 的 amend 树也没变，
 *     仍然算「这棵树过了闸」，不会误报。
 *   - 合并提交（>1 个父）的树是三方合成出来的，从来没过闸，跳过不记账。
 *
 * 用法：
 *   node scripts/gate-receipt.mjs --stamp                     pre-commit 末尾（写票）
 *   node scripts/gate-receipt.mjs --verify                    post-commit（核票 + 绕闸记账）
 *   node scripts/gate-receipt.mjs --check [--days 7] [--json] 巡检：有绕闸记录就 exit 1
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TICKET_TTL_MS = 7 * 24 * 3600 * 1000;

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

/**
 * 用**索引的副本**算 tree（2026-12-21 修：落票从来就没成功过，只是没人看得出来）。
 *
 * 症状：`git commit` 跑到 pre-commit 末尾这一步时，git 自己正持着 `<index>.lock`；
 * 带 GIT_INDEX_FILE 的 `git write-tree` 为了写回 cache-tree 也要创建同一把锁，于是
 * `fatal: Unable to create '...index.lock': File exists` 退出 128 —— 而原来这里的 stdio
 * 把 stderr 丢进黑洞（`stdio: ['ignore','pipe','ignore']`），现场只剩下
 * 「提交失败（钩子拦下或冲突）」一句没有任何信息的话，连续 4 次提交都查不出原因。
 *
 * 修法：把索引文件复制成临时文件，让 write-tree 在副本上算（副本自己那把锁没人抢），
 * 算完删掉。tree 与在真索引上算的完全一致（同一份内容），只是绕开了那把锁。
 * 另外所有 git 调用的 stderr 都留下来了：失败时把原文抛出去，别再让下一轮的人猜。
 */
export function writeTreeOfIndex(root) {
  let idx = process.env.GIT_INDEX_FILE || '';
  if (!idx) {
    try { idx = execFileSync('git', ['rev-parse', '--git-path', 'index'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim(); } catch { idx = ''; }
  }
  if (!idx) return git(root, ['write-tree']);          // 拿不到索引路径就退回老路子，别把落票彻底弄坏
  const abs = path.isAbsolute(idx) ? idx : path.join(root, idx);
  // 索引文件缺失（git init 后尚未生成、或 GIT_INDEX_FILE 指向不存在路径）：退回默认索引算 tree，
  // 别让 copyFileSync 抛一个不在 try/catch 内的 ENOENT，把落票链路打断。
  if (!fs.existsSync(abs)) {
    const savedIdx = process.env.GIT_INDEX_FILE;
    delete process.env.GIT_INDEX_FILE;
    try { return git(root, ['write-tree']); }
    finally { if (savedIdx !== undefined) process.env.GIT_INDEX_FILE = savedIdx; }
  }
  const tmp = `${abs}.stamp-${process.pid}-${Date.now()}`;
  fs.copyFileSync(abs, tmp);
  try {
    return execFileSync('git', ['write-tree'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      env: { ...process.env, GIT_INDEX_FILE: tmp },
    }).trim();
  } catch (e) {
    const detail = String((e && e.stderr) || (e && e.message) || '').trim().split('\n').slice(0, 3).join(' / ');
    throw new Error(`git write-tree 失败（${(e && e.status) ?? '?'}）：${detail || '无输出'}`);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 临时副本删不掉不影响结论，下次会换个名字 */ }
  }
}
const iso = (ms) => new Date(ms).toISOString();

export function ticketPathFor(root, tree) {
  return path.join(root, 'state', 'gate-tickets', `${String(tree).slice(0, 40)}.json`);
}

export function bypassFileOf(root) {
  return path.join(root, 'state', 'gate-bypass.jsonl');
}

/** pre-commit 落票。返回 { tree, file, staged, lines, pruned } */
export function stampTicket(root = ROOT, now = Date.now()) {
  const tree = writeTreeOfIndex(root);
  if (!tree) throw new Error('git write-tree 没返回 tree（索引为空？）');
  const staged = git(root, ['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
  const lines = git(root, ['diff', '--cached', '--numstat'])
    .split('\n')
    .filter(Boolean)
    .reduce((sum, l) => {
      const [a, d] = l.split('\t');
      const n = (x) => (x === '-' ? 0 : Number(x) || 0);
      return sum + n(a) + n(d);
    }, 0);
  const dir = path.dirname(ticketPathFor(root, tree));
  fs.mkdirSync(dir, { recursive: true });
  const file = ticketPathFor(root, tree);
  fs.writeFileSync(file, `${JSON.stringify({ tree, at: now, iso: iso(now), staged: staged.length, lines, pid: process.pid })}\n`, 'utf8');
  // 票只留 7 天：它服务的是「这一笔有没有过闸」，不是长期档案
  let pruned = 0;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    try {
      if (now - fs.statSync(p).mtimeMs > TICKET_TTL_MS) { fs.unlinkSync(p); pruned += 1; }
    } catch { /* 并发删掉的就算了 */ }
  }
  return { tree, file, staged: staged.length, lines, pruned };
}

/** post-commit 核票。返回 { ok, mode, head?, tree?, reason? } */
export function verifyHead(root = ROOT, now = Date.now()) {
  let head;
  try { head = git(root, ['rev-parse', 'HEAD']); } catch { return { ok: true, mode: 'skip', reason: 'no-head' }; }
  const fields = git(root, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').filter(Boolean);
  if (fields.length > 2) return { ok: true, mode: 'skip', reason: 'merge-commit', head };
  const tree = git(root, ['rev-parse', 'HEAD^{tree}']);
  const file = ticketPathFor(root, tree);
  if (fs.existsSync(file)) return { ok: true, mode: 'ticket', head, tree, file };
  const subject = (() => { try { return git(root, ['log', '-1', '--format=%s']); } catch { return ''; } })();
  const row = { at: now, iso: iso(now), head, tree, subject };
  fs.mkdirSync(path.dirname(bypassFileOf(root)), { recursive: true });
  fs.appendFileSync(bypassFileOf(root), `${JSON.stringify(row)}\n`, 'utf8');
  return { ok: false, mode: 'bypass', head, tree, reason: 'no-ticket', row };
}

export function readBypass(root = ROOT) {
  const file = bypassFileOf(root);
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* 脏行跳过 */ }
  }
  return rows;
}

/** 只统计窗口内的绕闸，并给出「最近一次」用于排查。 */
export function summarizeBypass(rows, { days = 7, now = Date.now() } = {}) {
  const span = Math.max(1, Number(days) || 7) * 24 * 3600 * 1000;
  const recent = rows.filter((r) => Number.isFinite(Number(r.at)) && now - Number(r.at) <= span);
  return {
    total: rows.length,
    recent: recent.length,
    lastIso: recent.length ? iso(Math.max(...recent.map((r) => Number(r.at)))) : '',
    subjects: recent.slice(-5).map((r) => String(r.subject ?? '').slice(0, 60)),
  };
}

function main() {
  const argv = process.argv.slice(2);
  const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : null; };
  // --root：默认本仓；换 worktree 或给巡检脚本指定别的仓时用，测试也靠它落在临时仓里。
  const root = path.resolve(argOf('--root') || ROOT);
  if (argv.includes('--stamp')) {
    const r = stampTicket(root);
    console.log(`[gate-receipt] ✓ 已落票 ${r.staged} 个文件 / ${r.lines} 行（tree ${r.tree.slice(0, 10)}${r.pruned ? `，顺手清掉 ${r.pruned} 张过期票` : ''}）`);
    return 0;
  }
  if (argv.includes('--verify')) {
    const r = verifyHead(root);
    if (r.mode === 'skip') return 0;
    if (r.ok) return 0;
    console.log('');
    console.log(`[gate-receipt] ⚠️ 这一笔没过闸：${r.head.slice(0, 10)}「${String(r.row?.subject ?? '').slice(0, 40)}」没有 pre-commit 票。`);
    console.log('              已记进 state/gate-bypass.jsonl（--no-verify 或闸异常中止都会走到这里）。');
    console.log('              如属有意跳过，请在当天工作日志写明原因；巡检 node scripts/gate-receipt.mjs --check 会算这笔欠账。');
    return 0;
  }
  if (argv.includes('--check')) {
    const days = Number(argOf('--days')) || 7;
    const s = summarizeBypass(readBypass(root), { days });
    if (argv.includes('--json')) {
      console.log(JSON.stringify({ days, ...s }));
    } else if (!s.recent) {
      console.log(`[gate-receipt] ✓ 近 ${days} 天没有绕闸记录（历史累计 ${s.total} 条）`);
    } else {
      console.log(`[gate-receipt] ✗ 近 ${days} 天有 ${s.recent} 笔没过闸（历史累计 ${s.total} 条，最近 ${s.lastIso}）`);
      s.subjects.forEach((x) => console.log(`  · ${x}`));
    }
    return s.recent ? 1 : 0;
  }
  console.log('用法: node scripts/gate-receipt.mjs --stamp | --verify | --check [--days 7] [--json] [--root <dir>]');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}