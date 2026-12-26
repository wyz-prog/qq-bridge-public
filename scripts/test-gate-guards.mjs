// 自动防线两件新闸的直测：过闸回执（绕闸记账）+ 门禁耗时 SLO。
// 都是「闸自己」的判据，所以必须用真 git 仓验，桩不出来。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { stampTicket, verifyHead, readBypass, summarizeBypass, ticketPathFor, bypassFileOf, TICKET_TTL_MS } from '../src/../scripts/gate-receipt.mjs';
import { percentile, recordTiming, readTimings, summarizeTimings, timingsFileOf, BUDGETS_MS } from '../scripts/gate-slo.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-guards-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();

function newRepo(name) {
  const root = path.join(tmp, name);
  fs.mkdirSync(root, { recursive: true });
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'tester']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  git(root, ['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(root, 'a.js'), 'export const a = 1;\n', 'utf8');
  git(root, ['add', '-A']);
  return root;
}

// ── 1. 过闸回执：有票 = 过闸；无票 = 绕闸，必须记账 ──────────────
{
  assert.match(ticketPathFor('/r', 'abcdef1234567890'), /state[\\/]gate-tickets[\\/]abcdef1234567890\.json$/);
  assert.match(bypassFileOf('/r'), /gate-bypass\.jsonl$/);
  assert.equal(TICKET_TTL_MS, 7 * 24 * 3600 * 1000, '票只留 7 天');

  const good = newRepo('good');
  const st = stampTicket(good, 1_000_000);
  assert.match(st.tree, /^[0-9a-f]{40}$/);
  assert.equal(st.staged, 1);
  assert.equal(st.lines, 1, '新增 1 行要算出来');
  assert.ok(fs.existsSync(st.file));
  const ticket = JSON.parse(fs.readFileSync(st.file, 'utf8'));
  assert.equal(ticket.tree, st.tree);
  assert.equal(ticket.pid > 0, true);

  git(good, ['commit', '-q', '-m', 'feat: 正常提交']);
  const v1 = verifyHead(good, 1_100_000);
  assert.equal(v1.ok, true);
  assert.equal(v1.mode, 'ticket');
  assert.equal(readBypass(good).length, 0, '过了闸不该产生绕闸记录');

  // 只改 message 的 amend：树没变，仍然算过闸，不能误报
  git(good, ['commit', '-q', '--amend', '-m', 'feat: 改个说法']);
  assert.equal(verifyHead(good, 1_200_000).ok, true, 'amend 只改 message，树没变，不该记成绕闸');

  const bad = newRepo('bad');
  git(bad, ['commit', '-q', '--no-verify', '-m', 'chore: 偷偷跳过']);
  const v2 = verifyHead(bad, 2_000_000);
  assert.equal(v2.ok, false);
  assert.equal(v2.reason, 'no-ticket');
  const rows = readBypass(bad);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, 'chore: 偷偷跳过');
  assert.match(rows[0].head, /^[0-9a-f]{40}$/);

  // 同一个绕过提交再核一次，会再记一条（post-commit 只跑一次，这里模拟重复调用不该崩）
  verifyHead(bad, 2_000_001);
  assert.equal(readBypass(bad).length, 2);

  // 空仓（还没有 HEAD）不记账
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  git(empty, ['init', '-q']);
  const v3 = verifyHead(empty, 3_000_000);
  assert.equal(v3.mode, 'skip');
  assert.equal(v3.reason, 'no-head');
  assert.equal(readBypass(empty).length, 0);

  // 合并提交的树是三方合成的，从来没过闸，跳过
  const merge = newRepo('merge');
  git(merge, ['commit', '-q', '-m', 'feat: base']);
  git(merge, ['checkout', '-q', '-b', 'side']);
  fs.writeFileSync(path.join(merge, 'b.js'), 'export const b = 2;\n', 'utf8');
  git(merge, ['add', '-A']);
  git(merge, ['commit', '-q', '-m', 'feat: side']);
  git(merge, ['checkout', '-q', '-']);
  fs.writeFileSync(path.join(merge, 'c.js'), 'export const c = 3;\n', 'utf8');
  git(merge, ['add', '-A']);
  git(merge, ['commit', '-q', '-m', 'feat: main']);
  git(merge, ['merge', '-q', '--no-ff', '-m', 'merge side', 'side']);
  const v4 = verifyHead(merge, 4_000_000);
  assert.equal(v4.mode, 'skip');
  assert.equal(v4.reason, 'merge-commit');

  // 过期票要被清掉
  const old = path.join(path.dirname(st.file), 'stale.json');
  fs.writeFileSync(old, '{}');
  const past = new Date(Date.now() - TICKET_TTL_MS - 3600_000);
  fs.utimesSync(old, past, past);
  const st2 = stampTicket(good, Date.now());
  assert.equal(st2.pruned >= 1, true, '超过 7 天的票顺手清掉');

  const sum = summarizeBypass(readBypass(bad), { days: 7, now: 2_000_100 });
  assert.equal(sum.recent, 2);
  assert.equal(sum.total, 2);
  assert.equal(sum.subjects.length, 2);
  assert.equal(summarizeBypass(readBypass(bad), { days: 7, now: 99_999_999_999 }).recent, 0, '窗口外的老账不算近期');
  ok('gate-receipt：落票/回车票闭环、--no-verify 记账、amend 不误报、合并与空仓跳过、过期票自清');
}

// ── 2. 门禁耗时 SLO：P90 与预算 ───────────────────────────────
{
  assert.equal(percentile([], 90), null);
  assert.equal(percentile([100], 90), 100);
  assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 90), 90, '10 个样本的 P90 取第 9 个');
  assert.equal(percentile([5, 'x', 15], 50), 5, '脏值剔掉再算');

  const root = path.join(tmp, 'slo');
  fs.mkdirSync(root, { recursive: true });
  assert.deepEqual(readTimings(root), [], '没有文件返回空');
  assert.equal(timingsFileOf(root).endsWith(path.join('state', 'gate-timings.jsonl')), true);

  const r1 = recordTiming(root, { name: 'pre-commit', ms: 12_345.6, exit: 0, now: 1_000 });
  assert.equal(r1.ms, 12346, '毫秒取整');
  recordTiming(root, { name: 'pre-commit', ms: 20_000, now: 1_100 });
  recordTiming(root, { name: 'verify', ms: 300_000, now: 1_200 });
  assert.equal(readTimings(root).length, 3);
  assert.throws(() => recordTiming(root, { name: '', ms: 1 }), /缺 name/);
  assert.throws(() => recordTiming(root, { name: 'x', ms: -1 }), /ms 非法/);

  // 样本 <3 不判超，避免一两次冷启动就红
  const few = summarizeTimings(readTimings(root), { days: 1, now: 1_300 });
  const pc = few.find((x) => x.name === 'pre-commit');
  assert.equal(pc.samples, 2);
  assert.equal(pc.over, false, '样本不足 3 条不判超预算');
  assert.equal(pc.p90, 20_000);

  recordTiming(root, { name: 'pre-commit', ms: 120_000, now: 1_400 });
  recordTiming(root, { name: 'pre-commit', ms: 130_000, now: 1_500 });
  const many = summarizeTimings(readTimings(root), { days: 1, now: 1_600 });
  const pc2 = many.find((x) => x.name === 'pre-commit');
  assert.equal(pc2.samples, 4);
  assert.equal(pc2.p90, 130_000);
  assert.equal(pc2.budget, BUDGETS_MS['pre-commit']);
  assert.equal(pc2.over, true, 'P90 超过 90s 预算要红');
  assert.equal(pc2.worst, 130_000);

  const verifyRow = summarizeTimings(readTimings(root), { days: 1, now: 1_600 }).find((x) => x.name === 'verify');
  assert.equal(verifyRow.over, false, 'verify 只有 1 条样本，不判超');

  assert.deepEqual(summarizeTimings(readTimings(root), { days: 1, now: 99_999_999 }).length, 0, '窗口外全不计');

  const fails = [
    { at: 10, name: 'verify', ms: 1000, exit: 1 },
    { at: 11, name: 'verify', ms: 1100, exit: 1 },
    { at: 12, name: 'verify', ms: 1200, exit: 0 },
  ];
  assert.equal(summarizeTimings(fails, { days: 1, now: 100 }).find((x) => x.name === 'verify').fails, 2, '失败次数单独计');
  ok('gate-slo：P90/预算判据、样本不足不误判、窗口过滤、失败次数单列');
}

// ── 3. CLI 走一遍：钩子里真正调用的是这四条命令 ────────────────
{
  const node = process.execPath;
  const run = (args) => execFileSync(node, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const runOut = (args) => {
    try { return { code: 0, out: execFileSync(node, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
    catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? '') }; }
  };
  const runCode = (args) => runOut(args).code;
  const cli = path.join('scripts', 'gate-receipt.mjs');
  const slo = path.join('scripts', 'gate-slo.mjs');

  const repo = newRepo('cli');
  const stamped = run([cli, '--stamp', '--root', repo]);
  assert.match(stamped, /已落票 1 个文件 \/ 1 行/);
  git(repo, ['commit', '-q', '-m', 'feat: cli 正常提交']);
  assert.equal(run([cli, '--verify', '--root', repo]).trim(), '', '过闸时静默');
  assert.equal(runCode([cli, '--check', '--days', '7', '--root', repo]), 0, '没绕闸就绿');
  assert.match(run([cli, '--check', '--days', '7', '--root', repo]), /没有绕闸记录/);

  const repo2 = newRepo('cli-bad');
  git(repo2, ['commit', '-q', '--no-verify', '-m', 'chore: 跳闸']);
  const warned = run([cli, '--verify', '--root', repo2]);
  assert.match(warned, /这一笔没过闸/);
  assert.equal(runCode([cli, '--check', '--days', '7', '--root', repo2]), 1, '有绕闸就红');
  assert.match(runOut([cli, '--check', '--days', '7', '--root', repo2]).out, /近 7 天有 1 笔没过闸/);
  const asJson = JSON.parse(runOut([cli, '--check', '--days', '7', '--json', '--root', repo2]).out);
  assert.equal(asJson.recent, 1);

  assert.match(runOut([cli]).out, /用法: node scripts\/gate-receipt\.mjs/);
  assert.equal(runCode([cli]), 2, '不给参数返回 2');

  const sloRoot = path.join(tmp, 'cli-slo');
  fs.mkdirSync(sloRoot, { recursive: true });
  assert.match(run([slo, '--record', 'pre-commit', '4200', '--exit', '0', '--root', sloRoot]), /pre-commit 4\.2s/);
  assert.equal(runCode([slo, '--check', '--root', sloRoot]), 0, '没记录过多就绿');
  assert.match(run([slo, '--check', '--json', '--root', sloRoot]), /"rows"/);

  // --run 要能透传退出码，并把耗时写进去
  assert.equal(runCode([slo, '--run', 'test-suite', '--root', sloRoot, '--', node, '-e', 'process.exit(0)']), 0);
  assert.equal(runCode([slo, '--run', 'test-suite', '--root', sloRoot, '--', node, '-e', 'process.exit(3)']), 3, '子进程退出码原样透传');
  const rec = readTimings(sloRoot).filter((r) => r.name === 'test-suite');
  assert.equal(rec.length, 2);
  assert.equal(rec[1].exit, 3);
  assert.equal(runCode([slo, '--run', 'x', '--root', sloRoot]), 2, '不给命令返回 2');

  // 三条 100s 的 pre-commit → P90 超预算，--check 必须红
  for (let i = 0; i < 3; i += 1) recordTiming(sloRoot, { name: 'pre-commit', ms: 100_000 });
  assert.equal(runCode([slo, '--check', '--root', sloRoot]), 1, 'P90 超预算必须红');
  assert.match(runOut([slo, '--check', '--root', sloRoot]).out, /✗ 超/);
  ok('两闸 CLI：钩子调用的四条命令都能跑通，绕闸/超预算各自返回非零，--run 透传退出码');
}

console.log(`\n${n} 条全绿`);