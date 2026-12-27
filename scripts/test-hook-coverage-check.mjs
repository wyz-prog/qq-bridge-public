// 钩子覆盖闸直测：脚本在 / 钩子在跑 / 拦得住 三条判据 + 注释不算 + CLI。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { codeLines, checkGate, runCheck, readSpec } from '../scripts/hook-coverage-check.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-cov-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const mkRepo = (hookText, gates, scripts = ['scripts/a.mjs', 'scripts/b.mjs']) => {
  const root = fs.mkdtempSync(path.join(tmp, 'repo-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, '.githooks'), { recursive: true });
  for (const s of scripts) fs.writeFileSync(path.join(root, s), '// x\n', 'utf8');
  fs.writeFileSync(path.join(root, '.githooks', 'pre-commit'), hookText, 'utf8');
  fs.writeFileSync(path.join(root, 'docs', 'required-gates.json'), JSON.stringify({ gates }), 'utf8');
  return root;
};

// ── 1. 三条判据 ─────────────────────────────────────────────
{
  const root = mkRepo(
    '#!/bin/sh\nfail=0\nnode scripts/a.mjs --staged || fail=1\nexit $fail\n',
    [{ id: 'a', script: 'scripts/a.mjs' }],
  );
  const r = runCheck({ root });
  assert.equal(r.ok, true, '在跑且接 fail=1 应通过');
  assert.equal(r.total, 1);
  ok('脚本在 + 钩子在跑 + 接 fail=1 → 绿');

  const gone = checkGate({ id: 'b', script: 'scripts/b.mjs' }, codeLines(fs.readFileSync(path.join(root, '.githooks', 'pre-commit'), 'utf8')), root);
  assert.equal(gone.ok, false);
  assert.match(gone.why, /钩子里没有/);
  ok('脚本存在但钩子没调用 → 红（闸被删/改名）');

  const missing = checkGate({ id: 'z', script: 'scripts/ghost.mjs' }, codeLines('node scripts/ghost.mjs || fail=1'), root);
  assert.equal(missing.ok, false);
  assert.match(missing.why, /不存在/);
  ok('spec 点了不存在的脚本 → 红');
}

// ── 2. 拦不住 / 注释不算 ────────────────────────────────────
{
  const root = mkRepo(
    '#!/bin/sh\nnode scripts/a.mjs --staged || true\n# node scripts/b.mjs --staged || fail=1\n',
    [{ id: 'a', script: 'scripts/a.mjs' }],
  );
  const r = runCheck({ root });
  assert.equal(r.ok, false);
  assert.match(r.bad[0].why, /拦不住/);
  ok('写成 || true → 红（摆设不算闸）');

  const lines = codeLines('# node scripts/b.mjs || fail=1\nnode scripts/a.mjs || fail=1\n');
  const b = checkGate({ id: 'b', script: 'scripts/b.mjs' }, lines, root);
  assert.equal(b.ok, false, '注释行里提到该脚本不算它在跑');
  ok('注释里提到脚本不算在跑');

  // if ! cmd; then ... fail=1; fi 这种接法也算拦得住（secret-scan 就是）
  const ifRoot = mkRepo('#!/bin/sh\nif ! node scripts/a.mjs --staged; then fail=1; fi\n', [{ id: 'a', script: 'scripts/a.mjs' }]);
  assert.equal(runCheck({ root: ifRoot }).ok, true);
  ok('if ! node … then fail=1; fi 也认');
}

// ── 3. 真仓库 + 负向：把一道闸从钩子里删掉，闸要红 ───────────────
{
  const realRoot = path.resolve('.');
  const real = runCheck({ root: realRoot });
  assert.equal(real.ok, true, `真仓库应全绿，实际红：${real.bad.map((b) => `${b.id}:${b.why}`).join('；')}`);
  assert.ok(real.total >= 10, `声明的闸不该少于 10 道，实际 ${real.total}`);
  ok(`真仓库 ${real.total} 道闸全绿`);

  const spec = readSpec(realRoot);
  assert.ok(spec.some((g) => g.id === 'file-cap-gate'), '防巨石闸必须在清单里');
  ok('清单里必有 file-cap-gate（防巨石）');

  // 先把 \r\n 归一成 \n：JS 的 `.` 不吃 \r，钩子只要被 Windows 工具存成 CRLF，
  // 下面这条 `^.*….*\n` 就永远匹配不到，负向断言会假绿（2026-12-20 实际踩过一次：
  // 用 PowerShell 改钩子写回 CRLF，本测试在 scripts:85 报 actual true / expected false）。
  const hook = fs.readFileSync(path.join(realRoot, '.githooks', 'pre-commit'), 'utf8').replaceAll('\r\n', '\n');
  const cut = hook.replace(/^.*node scripts\/file-cap-gate\.mjs.*\n/m, '');
  const lines = codeLines(cut);
  const after = checkGate({ id: 'file-cap-gate', script: 'scripts/file-cap-gate.mjs' }, lines, realRoot);
  assert.equal(after.ok, false);
  ok('负向：把体量闸从钩子里删掉 → 立刻红（这就是这次要补的洞）');

  // CLI 能跑通并给退出码
  const out = execFileSync(process.execPath, ['scripts/hook-coverage-check.mjs'], { cwd: realRoot, encoding: 'utf8' });
  assert.match(out, /道闸都在/);
  ok('CLI 正跑通过');

  // 副钩子（commit-msg 里的提交说明检查）：在就绿，被删就红
  const { checkMsgHook } = await import('../scripts/hook-coverage-check.mjs');
  const msgHook = fs.readFileSync(path.join(realRoot, '.githooks', 'commit-msg'), 'utf8');
  assert.equal(checkMsgHook({ text: msgHook }).ok, true);
  ok('副钩子：commit-msg 里的 hedge-lint --msg 在跑且接 exit 1');

  const noMsg = msgHook.replace(/^.*hedge-lint\.mjs --msg.*$/m, '# 被删了');
  assert.equal(checkMsgHook({ text: noMsg }).ok, false);
  ok('负向：把提交说明检查从 commit-msg 删掉 → 立刻红');

  const r2 = runCheck({ root: realRoot, checkMsg: true });
  assert.equal(r2.ok, true);
  assert.ok(r2.total >= 15, `含副钩子至少要 15 条，实得 ${r2.total}`);
  ok('runCheck 带 checkMsg：主清单 + 副钩子一起判');
}

console.log(`\n✅ hook-coverage-check ${n} 条全绿`);
fs.rmSync(tmp, { recursive: true, force: true });