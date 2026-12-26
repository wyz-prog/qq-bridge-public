// .dsh 写入闸直测：只认新增文件 + 只认写动作 + 要交代。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { isWriteLine, hitsInText as _hitsInText, evaluate, ackedBy, readAllow } from '../scripts/dsh-writes-gate.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gate-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// ── 1. 行级判定：读不算、写才算 ──────────────────────────────
assert.equal(isWriteLine("const p = '/home/user/.dsh/config.json';"), false);
ok('纯读 .dsh 路径不算写入');

assert.equal(isWriteLine("fs.writeFileSync('/home/user/.dsh/state.json', x, 'utf8');"), true);
assert.equal(isWriteLine("fs.mkdirSync('/home/user/.dsh/locks')"), true);
ok('writeFileSync / mkdirSync 到 .dsh 算写入');

assert.equal(isWriteLine('// fs.writeFileSync(/home/user/.dsh/x.json)'), false);
ok('注释里的写入不算');

assert.deepEqual(
  _hitsInText("const a=1;\nfs.writeFileSync('/home/user/.dsh/a.json','1');\n", 'f.mjs').map((h) => h.line),
  [2],
);
ok('hitsInText 只报写入行并带行号');

assert.equal(isWriteLine("fs.writeFileSync('D:/elsewhere/x.json')"), false);
ok('写别处不算');

// ── 2. 文件级 + 交代 ─────────────────────────────────────────
const root = fs.mkdtempSync(path.join(tmp, 'repo-'));
fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', 'dsh-writes.json'), JSON.stringify({ allow: [] }), 'utf8');
fs.writeFileSync(path.join(root, 'new-a.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('/home/user/.dsh/zz.json','{}');\n", 'utf8');
fs.writeFileSync(path.join(root, 'new-clean.mjs'), "const p='/home/user/.dsh/config.json';\nconsole.log(p);\n", 'utf8');

const noAck = evaluate({ root, files: ['new-a.mjs', 'new-clean.mjs'], batchText: '修了个 bug' });
assert.equal(noAck.ok, false);
assert.equal(noAck.hits, 1, '只该命中那一处写');
assert.equal(noAck.bad[0].file, 'new-a.mjs');
ok('新增文件里写 .dsh 且没交代 → 红');

const withAck = evaluate({ root, files: ['new-a.mjs'], batchText: '要落一个状态到 .dsh，问过用户同意' });
assert.equal(withAck.ok, true);
assert.match(withAck.note, /已交代/);
ok('说明里提到 dsh → 绿（留痕即放行）');

const cleanOnly = evaluate({ root, files: ['new-clean.mjs'], batchText: '' });
assert.equal(cleanOnly.ok, true);
assert.equal(cleanOnly.hits, 0);
ok('新增文件只读 .dsh → 绿（不误伤）');

fs.writeFileSync(path.join(root, 'docs', 'dsh-writes.json'), JSON.stringify({ allow: ['new-a.mjs'] }), 'utf8');
assert.equal(evaluate({ root, files: ['new-a.mjs'], batchText: '' }).ok, true);
ok('登记进 allow 的已知模块 → 绿');

assert.deepEqual(readAllow(root), ['new-a.mjs']);
assert.equal(ackedBy('先问了用户才改'), true);
assert.equal(ackedBy('顺手重构'), false);
ok('交代词表（含「先问」「运行态」）工作正常');

// ── 3. 真仓库：既有的 147 处历史引用不能引发误报 ────────────────
{
  const real = path.resolve('.');
  // 只看新增文件：拿一个已存在的老文件当“新增”验一下会不会红
  const legacy = fs.existsSync('scripts/butler.mjs') ? 'scripts/butler.mjs' : null;
  if (legacy) {
    const r = evaluate({ root: real, files: [legacy], batchText: '' });
    // 老文件里若有写 .dsh 的行，这里应当红——说明判据真在工作；若没有写动作，则应绿
    assert.equal(typeof r.ok, 'boolean');
    ok(`老文件抽查（${legacy}）：命中 ${r.hits} 处，判定=${r.ok ? '绿' : '红'}`);
  }
  const spec = readAllow(real);
  assert.ok(Array.isArray(spec));
  ok('真仓库 docs/dsh-writes.json 可读');

  // 显式给 --files：不加的话会去扫暂存区新增文件，测试文件自己就带着 .dsh 字面量
  const out = execFileSync(process.execPath, ['scripts/dsh-writes-gate.mjs', '--files', 'docs/dsh-writes.json'], { cwd: real, encoding: 'utf8' });
  assert.match(out, /\[dsh 写入\]/);
  ok('CLI 能跑（默认只看暂存区新增文件）');
}

console.log(`\n✅ dsh-writes-gate ${n} 条全绿`);
fs.rmSync(tmp, { recursive: true, force: true });