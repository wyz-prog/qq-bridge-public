// commit-own 的「提交后自审」回归（2026-12-21）。
//
// 现场：pre-commit 钩子跑在同一个索引上，任何一处误写索引都会让这次提交带上不属于本单的改动。
// 2026-12-21 的实际事故是 351 个文件被记成删除（adc8bcb / 07de1cf），而事务里的自检（步骤③）
// 在钩子之前跑，拦不到。这里在临时仓库里放一个「故意偷删索引」的钩子复现同一形状，
// 判据：commit-own 必须拒绝并撤回这次提交，HEAD 留在父提交、索引不残缺。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBin } from './lib/git-bin.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

function run(cwd, args) {
  const r = spawnSync(gitBin(), args, { cwd, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

// 2026-12-23 修（根因）：下面两个用例原先手抄一份「依赖清单」往临时仓里搬
// （commit-size / recon-gate / txn-index-sweep / lib/git-bin）。commit-own 后来多 import 了
// ./lib-session-id.mjs，清单没跟上 —— 临时仓里直接 ERR_MODULE_NOT_FOUND，两条断言一起红，
// 在 CI 摘要里还只剩「常规批第 1 次红了」，查不出凶手（打地鼠好几轮就是这么来的）。
// 手抄清单必然漂，改成顺着相对 import 递归搬：以后 commit-own 再加依赖也不会红。
const IMPORT_RE = /(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
function copyWithImports(dir, rel, seen = new Set()) {
  const norm = String(rel).replace(/\\/g, '/');
  if (seen.has(norm)) return;
  const src = path.join(REPO, norm);
  if (!fs.existsSync(src)) return;
  seen.add(norm);
  const dest = path.join(dir, norm);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const buf = fs.readFileSync(src);
  fs.writeFileSync(dest, buf);
  if (!/\.m?js$/.test(norm)) return;
  for (const m of String(buf).matchAll(IMPORT_RE)) {
    const child = path.posix.normalize(path.posix.join(path.posix.dirname(norm), m[1]));
    copyWithImports(dir, child, seen);
  }
}

// 审查 4c5c5cc 的建议（照做）：两个用例里各手抄一份四项根清单，改一处忘另一处就红一半。
// 现在只留这一份。
const NEEDED_RELS = ['scripts/commit-own.mjs', 'scripts/commit-size.mjs', 'scripts/recon-gate.mjs', 'scripts/txn-index-sweep.mjs'];
function copyNeeded(dir) { for (const rel of NEEDED_RELS) copyWithImports(dir, rel); }

test('commit-own：钩子偷改索引时拒绝提交并撤回，HEAD 不前进', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-own-guard-'));
  try {
    run(dir, ['init', '-q', '.']);
    run(dir, ['config', 'user.email', 'fixture@example.com']);
    run(dir, ['config', 'user.name', 'fixture']);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'A\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'B\n');
    run(dir, ['add', '-A']);
    run(dir, ['commit', '-qm', 'base']);
    const baseCount = run(dir, ['rev-list', '--count', 'HEAD']).out.trim();

    // 被测脚本 + 它 import 的依赖 + 它自己 spawn 的子脚本（见文件头 copyNeeded）
    copyNeeded(dir);

    // 坏钩子：把 b.txt 从索引里偷删（复现「提交带上莫名删除」的形状）
    const hooksDir = path.join(dir, '.githooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    const hook = path.join(hooksDir, 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\ngit rm -q --cached b.txt\nexit 0\n');
    try { fs.chmodSync(hook, 0o755); } catch { /* Windows 上不需要可执行位 */ }
    run(dir, ['config', 'core.hooksPath', '.githooks']);

    const batch = path.join(dir, 'handoff.json');
    fs.writeFileSync(batch, JSON.stringify({ topic: 'fixture', files: ['a.txt', 'handoff.json'], why: 'fixture', how: 'fixture', verify: 'fixture' }));
    fs.writeFileSync(path.join(dir, 'a.txt'), 'A2\n');
    run(dir, ['add', 'a.txt', 'handoff.json']);

    const r = spawnSync(process.execPath, ['scripts/commit-own.mjs', '--batch', 'handoff.json', '-m', 'fixture: 越界自审'], { cwd: dir, encoding: 'utf8' });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    assert.notEqual(r.status, 0, `勾子偷改索引时必须拒绝提交，实际退出码 ${r.status}：${out.slice(-400)}`);
    assert.match(out, /混进了本单之外/, `要明说是越界路径，实际：${out.slice(-400)}`);

    assert.equal(run(dir, ['rev-list', '--count', 'HEAD']).out.trim(), baseCount, '被污染的提交必须撤回，HEAD 不许前进');
    assert.match(run(dir, ['ls-files']).out, /^b\.txt$/m, 'b.txt 必须还在索引里（不许被钩子偷删后留在残缺状态）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-12-21 补（审查器在 6db50f0 上报的真问题）：并发会话在我提交「之前」落了一笔时，
// `rev-list --reverse --ancestry-path baseHead..HEAD` 的第一条是「别人那笔」，拿它去自审等于审错对象，
// 撤回建议也会撤掉别人的提交。现在改成认 `git commit` 自己回报的短 sha。这条把「认 sha」这一步钉住：
// 同一现场下，老办法选中别人、新办法必须选中我。
test('commit-own：并发会话在我之前落过一笔时，必须认出自己那笔', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-own-pick-'));
  try {
    run(dir, ['init', '-q', '.']);
    run(dir, ['config', 'user.email', 'fixture@example.com']);
    run(dir, ['config', 'user.name', 'fixture']);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'A\n');
    run(dir, ['add', '-A']);
    run(dir, ['commit', '-qm', 'base']);
    const baseHead = run(dir, ['rev-parse', 'HEAD']).out.trim();

    // 并发会话在我读到 baseHead 之后、我 commit 之前落的一笔
    fs.writeFileSync(path.join(dir, 'other.txt'), 'O\n');
    run(dir, ['add', 'other.txt']);
    run(dir, ['commit', '-qm', 'other: 并发会话']);
    const other = run(dir, ['rev-parse', 'HEAD']).out.trim();

    // 我这一笔（父 = 别人的提交，正是出问题的形状）
    fs.writeFileSync(path.join(dir, 'a.txt'), 'A2\n');
    run(dir, ['add', 'a.txt']);
    const r = spawnSync(gitBin(), ['commit', '-m', 'mine: 我这笔'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, `提交必须成功：${r.stderr || ''}`);
    const now = run(dir, ['rev-parse', 'HEAD']).out.trim();

    // 老办法：ancestry-path 第一条 = 别人的提交（这就是 bug 的现场）
    const first = run(dir, ['rev-list', '--reverse', '--ancestry-path', `${baseHead}..HEAD`]).out
      .split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    assert.equal(first, other, '老办法确实取到别人的提交（复现现场）');

    // 新办法：解析 git commit 回报的短 sha
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    const hit = out.match(/\[[^\]\n]*?([0-9a-f]{7,40})\]/);
    assert.ok(hit, `git commit 输出里应有短 sha：${out}`);
    const mine = run(dir, ['rev-parse', '--verify', `${hit[1]}^{commit}`]).out.trim();
    assert.equal(mine, now, '必须认到我自己这笔');
    assert.notEqual(mine, first, '不许再认成并发会话那笔');
    // 我这笔确实落在基线之后（新加的守门条件）
    assert.equal(run(dir, ['merge-base', '--is-ancestor', baseHead, mine]).status, 0, '我这笔必须能追到基线');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 原实现自己再读 HEAD 去比，比到的是「别人的提交」，reset --soft HEAD^ 撤掉的也是别人的活
// （审查器在 9491da2 上实测报出的那条）。这里用 post-commit 钩子模拟「别人的提交压上来」。
test('commit-own：提交被并发提交压住时，不许 reset 撤掉别人的提交', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-own-race-'));
  try {
    run(dir, ['init', '-q', '.']);
    run(dir, ['config', 'user.email', 'fixture@example.com']);
    run(dir, ['config', 'user.name', 'fixture']);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'A\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'B\n');
    run(dir, ['add', '-A']);
    run(dir, ['commit', '-qm', 'base']);
    const baseCount = Number(run(dir, ['rev-list', '--count', 'HEAD']).out.trim());

    copyNeeded(dir);

    const hooksDir = path.join(dir, '.githooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    // pre-commit：偷删索引里的 b.txt（制造越界）；post-commit：落一笔「别人的提交」（制造并发压顶）
    fs.writeFileSync(path.join(hooksDir, 'pre-commit'), '#!/bin/sh\ngit rm -q --cached b.txt\nexit 0\n');
    fs.writeFileSync(path.join(hooksDir, 'post-commit'), [
      '#!/bin/sh',
      'test -f .other-done && exit 0',
      'touch .other-done',
      'git commit -q --allow-empty -m "other: 并发会话的提交" || true',
      'exit 0',
      '',
    ].join('\n'));
    try { fs.chmodSync(path.join(hooksDir, 'pre-commit'), 0o755); fs.chmodSync(path.join(hooksDir, 'post-commit'), 0o755); } catch { /* Windows 不需要可执行位 */ }
    run(dir, ['config', 'core.hooksPath', '.githooks']);

    const batch = path.join(dir, 'handoff.json');
    fs.writeFileSync(batch, JSON.stringify({ topic: 'fixture', files: ['a.txt', 'handoff.json'], why: 'fixture', how: 'fixture', verify: 'fixture' }));
    fs.writeFileSync(path.join(dir, 'a.txt'), 'A2\n');
    run(dir, ['add', 'a.txt', 'handoff.json']);

    const r = spawnSync(process.execPath, ['scripts/commit-own.mjs', '--batch', 'handoff.json', '-m', 'fixture: 并发压顶'], { cwd: dir, encoding: 'utf8' });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    assert.notEqual(r.status, 0, `被污染就该报失败，实际退出码 ${r.status}：${out.slice(-400)}`);
    assert.match(out, /不自动撤回|已被后续提交压住/, `要明说不自动撤回，实际：${out.slice(-400)}`);
    assert.doesNotMatch(out, /已撤回这次提交/, '别人的提交压在上面时不许说“已撤回”');

    const count = Number(run(dir, ['rev-list', '--count', 'HEAD']).out.trim());
    assert.equal(count, baseCount + 2, `两笔提交（我的 + 别人的）都必须还在，实际 ${count} 笔：${out.slice(-400)}`);
    assert.match(run(dir, ['log', '--format=%s', '-1']).out, /并发会话的提交/, '别人的提交必须还是 HEAD');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
