#!/usr/bin/env node
// 提交分账守卫的判据测试（2026-12-12）
// 要证明它能判红，不是只会说"没问题"：
//   ① 噪音路径（截图/日志/备份）→ FAIL
//   ② 知识库与代码混装 → FAIL
//   ③ 正常的小单（代码+测试+文档）→ PASS
//   ④ 单笔过大（130 个文件）→ FAIL
//   ⑤ 提交信息不规范 → FAIL；规范 → PASS
//   ⑥ --json 输出可机读
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, 'scripts', 'commit-scope-check.mjs');
let pass = 0;
let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};
const run = (args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: ROOT });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* 非 JSON */ }
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, json: j };
};

console.log('\n【提交分账守卫】');

const noise = run(['--files', 'scripts/data/shots/a.png,logs/run.log,verify-out.txt']);
ok('噪音路径 → FAIL', noise.code === 1 && /禁止路径/.test(noise.out), noise.out.slice(0, 200));

const mix = run(['--files', 'src/bridge.js,knowledge-base/cases/a.md']);
ok('知识库+代码混装 → FAIL', mix.code === 1 && /混装/.test(mix.out), mix.out.slice(0, 200));

const small = run(['--files', 'src/a.js,scripts/test-a.mjs,docs/a.md']);
ok('正常小单 → PASS', small.code === 0 && /PASS/.test(small.out), small.out.slice(0, 200));

const many = Array.from({ length: 130 }, (_, i) => `src/f${i}.js`).join(',');
const big = run(['--files', many]);
ok('130 个文件 → FAIL（单笔过大）', big.code === 1 && /单笔过大/.test(big.out), big.out.slice(0, 200));

// 纯知识库批次另有上限（案例一次几十上百个 md 是常态，不能按代码的 120 卡）
const kbBatch = Array.from({ length: 300 }, (_, i) => `knowledge-base/cases/c${i}.md`).join(',');
const kbOk = run(['--files', kbBatch]);
ok('300 个知识库文件 → PASS（纯 kb 批次放宽）', kbOk.code === 0 && /PASS/.test(kbOk.out), kbOk.out.slice(0, 200));

const kbHuge = Array.from({ length: 520 }, (_, i) => `knowledge-base/cases/c${i}.md`).join(',');
const kbBig = run(['--files', kbHuge]);
ok('520 个知识库文件 → FAIL（仍设上限）', kbBig.code === 1 && /单笔过大/.test(kbBig.out), kbBig.out.slice(0, 200));

const badMsg = run(['--files', 'src/a.js', '--message', 'update stuff']);
ok('提交信息不规范 → FAIL', badMsg.code === 1 && /Conventional Commits/.test(badMsg.out), badMsg.out.slice(0, 200));

const goodMsg = run(['--files', 'src/a.js', '--message', 'feat(coop): 加提交分账守卫', '--json']);
ok('规范信息 + JSON → PASS 且可机读', goodMsg.code === 0 && goodMsg.json?.pass === true && goodMsg.json.files === 1, goodMsg.out.slice(0, 200));

console.log(`\n${fail ? '✗' : '✓'} 提交分账守卫 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
