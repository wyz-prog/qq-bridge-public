// 变更风险分级闸的直测：分级判据 + 高风险必须有说明 + 变更台账。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { classifyFile, classify, validateBatchDoc, appendLedger, ledgerFileOf, norm, validateSubstance, referencedPaths, readLedger, validateTrace } from '../scripts/change-risk-gate.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'risk-gate-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// ── 1. 分级判据 ───────────────────────────────────────────────
{
  assert.equal(norm('.\\src\\a.js'), 'src/a.js', '反斜杠归一化');
  assert.equal(norm('./docs/x.md'), 'docs/x.md');

  assert.equal(classifyFile('.githooks/pre-commit'), 'R2', '钩子动错会让之后所有提交的检查失效');
  assert.equal(classifyFile('scripts/file-cap-gate.mjs'), 'R2');
  assert.equal(classifyFile('scripts/gate-receipt.mjs'), 'R2');
  assert.equal(classifyFile('scripts/lease-commit-gate.mjs'), 'R2');
  assert.equal(classifyFile('scripts/secret-scan.mjs'), 'R2');
  assert.equal(classifyFile('docs/guard-checks.spec.json'), 'R2', '阈值声明不能悄悄改');
  assert.equal(classifyFile('src/bridge.js'), 'R1');
  assert.equal(classifyFile('scripts/make-bundle.mjs'), 'R1', '普通脚本只记账');
  assert.equal(classifyFile('docs/工程成熟度评估-20261211.md'), 'R0');
  assert.equal(classifyFile('handoff/batches/x.json'), 'R0');
  assert.equal(classifyFile('scripts/sub/gate-x.mjs'), 'R1', '子目录里的不算闸本体');

  const byRisk = classify(['src/a.js', '.githooks/pre-commit', 'docs/a.md', 'scripts/gate-x.mjs']);
  assert.deepEqual(byRisk.R2, ['.githooks/pre-commit', 'scripts/gate-x.mjs']);
  assert.deepEqual(byRisk.R1, ['src/a.js']);
  assert.deepEqual(byRisk.R0, ['docs/a.md']);
  assert.deepEqual(classify([]), { R0: [], R1: [], R2: [] });

  assert.deepEqual(validateBatchDoc({ why: '这个改动会让之后的闸失效', how: '改了 pre-commit 的 trap 计时', verify: 'node scripts/test-gate-guards.mjs 3 条全绿' }), { ok: true, missing: [] });
  assert.deepEqual(validateBatchDoc({ why: '短', how: '改了 pre-commit 的 trap 计时', verify: 'node scripts/test-gate-guards.mjs' }).missing, ['why'], '10 字以下算占位');
  assert.deepEqual(validateBatchDoc(null).missing, ['why', 'how', 'verify']);
  ok('change-risk-gate：R2/R1/R0 判据（钩子·闸本体·阈值声明 / 业务代码·普通脚本 / 文档）、说明三段非空校验');
}

// ── 2. CLI：高风险无说明拒；有说明通过并记账 ──────────────────
{
  const node = process.execPath;
  const cli = path.join('scripts', 'change-risk-gate.mjs');
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: repo, windowsHide: true });
  fs.writeFileSync(path.join(repo, '.githooks', 'pre-commit'), '#!/bin/bash\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = 1;\n', 'utf8');
  // 可追溯锚：R2 的说明要能点开去核，这里放一篇真 ADR 当锚
  fs.mkdirSync(path.join(repo, 'docs', 'adr'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'adr', '0005-x.md'), '# 0005 x\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore', windowsHide: true });

  const runOut = (args, env = {}) => {
    try {
      return { code: 0, out: execFileSync(node, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }) };
    } catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? '') }; }
  };

  // 只动文档 = 免检
  const docsOnly = runOut([cli, '--files', 'docs/a.md', '--root', repo, '--no-ledger']);
  assert.equal(docsOnly.code, 0);
  assert.equal(docsOnly.out.trim(), '', 'R0 不吭声');

  // 动 R1 = 不拦、只记账
  const r1 = runOut([cli, '--files', 'src/a.js', '--root', repo]);
  assert.equal(r1.code, 0);
  const rows = fs.readFileSync(ledgerFileOf(repo), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].r1, 1);
  assert.deepEqual(rows[0].r2, []);
  assert.equal(rows[0].files, 1);

  // 动 R2 且没说明 = 拒
  const denied = runOut([cli, '--files', '.githooks/pre-commit', '--root', repo]);
  assert.equal(denied.code, 1, '高风险无说明必须拒');
  assert.match(denied.out, /动到了高风险文件/);
  assert.match(denied.out, /gen-batch\.mjs/);
  assert.equal(fs.readFileSync(ledgerFileOf(repo), 'utf8').trim().split('\n').length, 1, '拒掉的笔不进台账');

  // 说明不完整 = 拒
  const badBatch = path.join(repo, 'bad.json');
  fs.writeFileSync(badBatch, JSON.stringify({ why: '这个改动会让之后的闸失效', how: '', verify: '' }), 'utf8');
  const partial = runOut([cli, '--staged', '--root', repo], { COMMIT_BATCH: badBatch });
  assert.equal(partial.code, 1);
  assert.match(partial.out, /说明不完整：缺 how \/ verify/);

  // 说明齐全 = 过，并记台账（含批次名）
  const goodBatch = path.join(repo, 'handoff-batch.json');
  fs.writeFileSync(goodBatch, JSON.stringify({ why: '这一笔改的是闸自身的计时口径，见 ADR-0005', how: 'pre-commit 顶部加 trap EXIT', verify: 'node scripts/test-gate-guards.mjs 全绿' }), 'utf8');
  const passed = runOut([cli, '--staged', '--root', repo], { COMMIT_BATCH: goodBatch });
  assert.equal(passed.code, 0, '说明齐全要放行');
  assert.match(passed.out, /R2 × 1（\.githooks\/pre-commit）· 说明齐全/);
  const rows2 = fs.readFileSync(ledgerFileOf(repo), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows2.length, 2);
  assert.equal(rows2[1].batch, 'handoff-batch');
  assert.deepEqual(rows2[1].r2, ['.githooks/pre-commit']);

  // --explain 回答「这个文件算几级」
  assert.match(runOut([cli, '--explain', 'scripts/gate-slo.mjs']).out, /scripts\/gate-slo\.mjs → R2/);

  // 空 staged 直接放行
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo, stdio: 'ignore', windowsHide: true });
  assert.equal(runOut([cli, '--staged', '--root', repo]).code, 0);

  const file = appendLedger(repo, { at: 1, iso: 'x', batch: '', r1: 0, r2: [], files: 0 });
  assert.equal(file, ledgerFileOf(repo));
  ok('change-risk-gate：R0 免检、R1 只记账、R2 无说明/说明不全一律拒、说明齐全放行并把批次写进台账');
}

// ── 3. 说明实在度：点名的文件要存在、why 不能照抄上一笔 ──────────
{
  const repo = path.join(tmp, 'sub-repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'real.js'), '// x\n', 'utf8');
  fs.mkdirSync(path.join(repo, 'state'), { recursive: true });

  assert.deepEqual(referencedPaths('改了 src/real.js 和 scripts/gone.mjs，顺便把 docs/x.md 记上'), ['src/real.js', 'scripts/gone.mjs', 'docs/x.md']);
  ok('referencedPaths 能把说明里的仓库路径抠出来');

  const ghost = validateSubstance({ why: '改了 src/ghost.js 的入口', how: '把 src/ghost.js 拆开', verify: 'node x.mjs' }, { root: repo, files: [] });
  assert.equal(ghost.ok, false);
  assert.deepEqual(ghost.ghost, ['src/ghost.js']);
  ok('说明点名仓库里没有的文件 → 红（说明是编的）');

  const inFiles = validateSubstance({ why: '新增 src/new.js 当入口', how: '写 src/new.js', verify: 'x' }, { root: repo, files: ['src/new.js'] });
  assert.equal(inFiles.ok, true);
  ok('点名的是这一笔新增的文件 → 绿（还没落盘也算）');

  const realOne = validateSubstance({ why: '参照 src/real.js 的写法', how: '照 src/real.js 抄结构', verify: 'x' }, { root: repo, files: [] });
  assert.equal(realOne.ok, true);
  ok('点名仓库里真实存在的模块（当参照）→ 绿，不误伤');

  const row = { why: '把闸的计时改成 trap EXIT', at: 1 };
  const dup = validateSubstance({ why: '把闸的计时改成 trap EXIT', how: '改 pre-commit', verify: 'x' }, { root: repo, files: [], ledgerRows: [row] });
  assert.equal(dup.ok, false);
  assert.equal(dup.dup, true);
  ok('why 与台账里某笔一字不差 → 红（复制粘贴说明）');

  const fresh = validateSubstance({ why: '换成 trap EXIT 之后计时更准', how: '改 pre-commit', verify: 'x' }, { root: repo, files: [], ledgerRows: [row] });
  assert.equal(fresh.ok, true);
  ok('换了说法 → 绿');

  appendLedger(repo, { at: 2, iso: 'x', batch: 'b1', why: '真实交代一句', r1: 0, r2: [], files: 1 });
  const rows = readLedger(repo);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].why, '真实交代一句', '台账要留下 why，否则重复检测无从比对');
  ok('台账行里带 why（readLedger 读得回来）');
}

// ── 4. 可追溯：说明里要有一个能点开去核的锚 ─────────────────────
{
  const repo = path.join(tmp, 'trace-repo');
  fs.mkdirSync(path.join(repo, 'docs', 'adr'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'adr', '0005-x.md'), '# 0005\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'scripts', 'real.mjs'), '// x\n', 'utf8');

  assert.equal(validateTrace({ why: '照 ADR-0005 的口径改', how: '改脚本' }, { root: repo }).ok, true);
  ok('锚 = 存在的 ADR 编号 → 绿');

  const dead = validateTrace({ why: '照 ADR-0099 的口径改', how: '改脚本' }, { root: repo });
  assert.equal(dead.ok, false);
  assert.equal(dead.dead[0].ref, 'ADR-0099');
  ok('锚写了但文件不存在（ADR-0099）→ 红，且点出是哪个');

  assert.equal(validateTrace({ why: '跑 node scripts/real.mjs 复现后改的', how: '改' }, { root: repo }).ok, true);
  ok('锚 = 能跑的脚本 → 绿');

  assert.equal(validateTrace({ why: '跑 node scripts/ghost.mjs 复现', how: '改' }, { root: repo }).ok, false);
  ok('锚指向不存在的脚本 → 红');

  assert.equal(validateTrace({ why: '对应 issue #42', how: '改' }, { root: repo }).ok, true);
  ok('锚 = issue 号 → 绿');

  assert.equal(validateTrace({ why: '就是顺手改一下这里', how: '改脚本' }, { root: repo }).ok, false);
  ok('一个锚都没有 → 红（这才是「没交代」）');
}

console.log(`\n${n} 条全绿`);