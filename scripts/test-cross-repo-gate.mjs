// 跨仓接口闸直测：路径在 / 版本对得上 / HEAD 只提示。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { checkRepo, runCheck, readSpec, syncSpec, pkgVersionOf } from '../scripts/cross-repo-gate.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-repo-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const mkRepo = (name, version) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }), 'utf8');
  execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir, windowsHide: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir, windowsHide: true });
  return dir;
};

// ── 1. 版本对得上 / 对不上 / 路径没了 ────────────────────────────
{
  const dir = mkRepo('plugin-a', '0.1.0');
  assert.equal(pkgVersionOf(dir), '0.1.0');
  const head = execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();

  const same = checkRepo({ id: 'a', path: dir, pin: { version: '0.1.0', head } });
  assert.equal(same.ok, true);
  ok('版本与 HEAD 都对得上 → 绿');

  const drifted = checkRepo({ id: 'a', path: dir, pin: { version: '0.0.9', head } });
  assert.equal(drifted.ok, false);
  assert.match(drifted.why, /隔壁升级了/);
  ok('版本漂了 → 红（要求本仓适配跟进）');

  // HEAD 动了但版本没动：只提示不红
  fs.writeFileSync(path.join(dir, 'b.txt'), 'y\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['commit', '-qm', 'second'], { cwd: dir, windowsHide: true });
  const moved = checkRepo({ id: 'a', path: dir, pin: { version: '0.1.0', head } });
  assert.equal(moved.ok, true, 'HEAD 动了不该红');
  assert.match(moved.notes.join(''), /HEAD 从/);
  ok('HEAD 动了但版本没动 → 绿 + 提示');

  const gone = checkRepo({ id: 'ghost', path: path.join(tmp, 'nope'), pin: { version: '1.0.0' } });
  assert.equal(gone.ok, false);
  assert.match(gone.why, /路径不存在/);
  ok('隔壁目录不见了 → 红（不许静默跳过）');
}

// ── 2. spec 读 / 汇总 / 重钉 ───────────────────────────────────
{
  const dir = mkRepo('plugin-b', '2.3.4');
  const root = fs.mkdtempSync(path.join(tmp, 'root-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'repo-links.json'), JSON.stringify({
    repos: [{ id: 'b', path: dir.replace(/\\/g, '/'), pin: { version: '0.0.1', head: '' } }],
  }), 'utf8');

  assert.equal(readSpec(root).length, 1);
  const r = runCheck({ root });
  assert.equal(r.ok, false);
  assert.equal(r.bad[0].id, 'b');
  ok('runCheck 汇总：有一条对不上就整体红');

  const next = syncSpec(root);
  assert.equal(next[0].pin.version, '2.3.4');
  assert.equal(runCheck({ root }).ok, true);
  ok('--sync 重钉后转绿（重钉 = 明确接受新版）');
}

// ── CI 模式（v5.119）──────────────────────────────────────
{
  const ghost = { id: 'ghost-repo', path: path.join(tmp, 'not-there'), pin: { version: '1.0.0', head: 'abc1234' } };
  const strict = runCheck({ repos: [ghost] });
  assert.equal(strict.ok, false);
  ok('本机模式：隔壁仓路径不存在 → 红（仓搬了/盘没挂要人知道）');

  const ciMode = runCheck({ repos: [ghost], allowMissing: true });
  assert.equal(ciMode.ok, true);
  assert.equal(ciMode.skipped.length, 1);
  assert.match(ciMode.skipped[0].why, /SKIP/);
  ok('CI 模式：路径不存在 → 记 SKIP（打印出来，不静默跳过）');

  const drifted = { id: 'drift-repo', path: mkRepo('drift', '9.9.9'), pin: { version: '1.0.0', head: 'abc1234' } };
  const ciDrift = runCheck({ repos: [drifted], allowMissing: true });
  assert.equal(ciDrift.ok, false);
  ok('CI 模式：版本漂了照样红（只有"仓不在"才跳过）');
}

console.log(`\n✅ cross-repo-gate ${n} 条全绿`);
fs.rmSync(tmp, { recursive: true, force: true });