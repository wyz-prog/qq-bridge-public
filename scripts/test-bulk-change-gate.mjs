// 删除/批量改闸直测：动作大小判据 + 说明留痕 + CLI。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { parseStatus, evaluate, batchText, BULK_FILES } from '../scripts/bulk-change-gate.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bulk-gate-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// ── 1. 解析与判据 ───────────────────────────────────────────
{
  const rows = parseStatus('D\tsrc/a.js\nM\tsrc/b.js\nR100\told/x.js\tnew/x.js\n\n');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { code: 'D', file: 'src/a.js' });
  assert.deepEqual(rows[2], { code: 'R', file: 'new/x.js' }, '重命名取新路径');

  const plain = evaluate({ rows: parseStatus('M\tsrc/a.js'), text: '' });
  assert.equal(plain.ok, true, '改一个文件不用交代');

  const del = evaluate({ rows, text: '' });
  assert.equal(del.ok, false);
  assert.match(del.problems[0], /删了 1 个文件/);

  assert.equal(evaluate({ rows, text: '顺手删掉 src/a.js，它已经没人 import' }).ok, true, '说明里点名文件即可');
  assert.equal(evaluate({ rows, text: '删除历史遗留脚本' }).ok, true, '说明里说「删」即可');

  const many = Array.from({ length: BULK_FILES }, (_, i) => ({ code: 'M', file: `src/m${i}.js` }));
  const bulk = evaluate({ rows: many, text: '' });
  assert.equal(bulk.ok, false);
  assert.match(bulk.problems[0], /一笔改了 8 个文件/);
  assert.equal(evaluate({ rows: many, text: '批量把 8 个模块的 writeFileSync 换成 writeFileAtomic' }).ok, true);
  assert.equal(evaluate({ rows: many, text: `改了 ${BULK_FILES} 个文件的默认值` }).ok, true, '写文件数也算交代');

  const delTest = evaluate({ rows: parseStatus('D\tscripts/test-foo.mjs'), text: '删掉过期的 test-foo' });
  assert.equal(delTest.ok, false, '删测试必须明写');
  assert.match(delTest.problems[0], /删测试/);
  assert.equal(evaluate({ rows: parseStatus('D\tscripts/test-foo.mjs'), text: '删测试：这个测试锚点已随模块下线，删测试而非抬门禁' }).ok, true);

  assert.equal(batchText(null), '');
  assert.equal(batchText({ title: 't', why: 'w', how: 'h', verify: 'v' }), 'w\nh\nv\nt', '四段都要参与判');
  ok('bulk-change-gate：删除要点名、批量按文件数、删测试必须写明');
}

// ── 2. CLI ──────────────────────────────────────────────────
{
  const node = process.execPath;
  const cli = path.join('scripts', 'bulk-change-gate.mjs');
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: repo, windowsHide: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = 1;\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo, stdio: 'ignore', windowsHide: true });

  const run = (args, env = {}) => {
    try {
      return { code: 0, out: execFileSync(node, [cli, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }) };
    } catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? '') }; }
  };

  // 空暂存区：直接放行
  assert.equal(run([`--root=${repo}`]).code, 0);

  // --status 预演
  assert.equal(run([`--status=M\tsrc/a.js`, `--root=${repo}`]).code, 0, '只改不删照常放行');

  fs.unlinkSync(path.join(repo, 'src', 'a.js'));
  execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore', windowsHide: true });
  const denied = run([`--root=${repo}`]);
  assert.equal(denied.code, 1, '真删文件且没说明要拦');
  assert.match(denied.out, /删了 1 个文件/);

  const batchFile = path.join(repo, 'b.json');
  fs.writeFileSync(batchFile, JSON.stringify({ why: '删除 src/a.js，它已经被 a2 取代', how: '', verify: '' }), 'utf8');
  const passed = run([`--root=${repo}`], { COMMIT_BATCH: batchFile });
  assert.equal(passed.code, 0, '说明点名文件就放行');
  assert.match(passed.out, /删 1 · 说明已交代/);

  const json = run(['--json', `--root=${repo}`], { COMMIT_BATCH: batchFile });
  assert.equal(JSON.parse(json.out).deletions.length, 1);
  ok('bulk-change-gate：CLI 空暂存放行、真删拦、说明点名放行、--json');
}

console.log(`\n${n} 条全绿`);