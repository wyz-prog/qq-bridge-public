// 配置漂移守卫直测：摘要有界、三态判定（未建/干净/漂移）、CLI 记账。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { digest, dig, snapshotOf, driftOf, stateFileOf, PROTECTED_PATHS } from '../scripts/config-drift-guard.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'config-guard-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// ── 1. 摘要与取值 ───────────────────────────────────────────
{
  assert.equal(dig({ a: { b: 1 } }, 'a.b'), 1);
  assert.equal(dig({}, 'a.b'), undefined, '缺键不能抛');
  assert.equal(digest(undefined), 'absent');
  assert.equal(digest(42), '42');
  assert.equal(digest(null), 'absent', 'null 当没写，和 undefined 同一处理');
  assert.match(digest(['a', 'b']), /^array\(2\) [0-9a-f]{12}$/, '数组只留形状 + 摘要');
  assert.match(digest({ x: 1 }), /^object\(1\) [0-9a-f]{12}$/);
  const long = 'x'.repeat(500);
  const d = digest(long);
  assert.equal(d.includes(long), false, '超长值不整段抄进快照');
  assert.match(d, /…\(500\)$/);
  assert.equal(digest('Bearer abc123456'), 'redacted', '看着像密钥的值不落盘');
  ok('config-drift-guard：摘要只留形状/长度/12 位 hash，密钥样值打红，缺键不抛');
}

// ── 2. 三态 ─────────────────────────────────────────────────
{
  const cfg = { dsh: { model: 'glm-4.5-flash', modelChain: ['a', 'b'] }, compactionGuard: { ratio: 0.62 } };

  const fresh = driftOf(cfg, null);
  assert.equal(fresh.status, 'unsnapshotted');
  assert.deepEqual(fresh.changed, []);

  const snap = snapshotOf(cfg);
  assert.equal(Object.keys(snap).length, PROTECTED_PATHS.length);

  const clean = driftOf(cfg, { keys: snap });
  assert.equal(clean.status, 'clean');

  const drifted = driftOf({ ...cfg, dsh: { ...cfg.dsh, model: 'gpt-5' } }, { keys: snap });
  assert.equal(drifted.status, 'drifted');
  assert.deepEqual(drifted.changed, [{ key: 'dsh.model', from: 'glm-4.5-flash', to: 'gpt-5' }], '只点名真正变的键');

  const ratioUp = driftOf({ ...cfg, compactionGuard: { ratio: 0.8 } }, { keys: snap });
  assert.equal(ratioUp.changed[0].key, 'compactionGuard.ratio', '压缩阈值也算敏感键');
  ok('config-drift-guard：未建快照/干净/漂移三态，只点名变了的键');
}

// ── 3. CLI ──────────────────────────────────────────────────
{
  const node = process.execPath;
  // 用绝对路径：下面有一段要 cwd 到临时 git 仓库里跑，相对路径就找不着脚本了。
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), 'config-drift-guard.mjs');
  const root = path.join(tmp, 'repo');
  fs.mkdirSync(root, { recursive: true });
  const cfgPath = path.join(root, 'config.json');
  const write = (ratio) => fs.writeFileSync(cfgPath, JSON.stringify({ dsh: { model: 'x', authToken: 'SECRET-token-1' }, compactionGuard: { ratio } }), 'utf8');
  write(0.6);

  const run = (args) => {
    try {
      return { code: 0, out: execFileSync(node, [cli, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? '') + String(e.stderr ?? '') }; }
  };

  assert.match(run([`--root=${root}`]).out, /还没建过快照/, '首跑不判红');
  assert.equal(run(['--check', `--root=${root}`]).code, 0);

  assert.equal(run(['--snapshot', `--root=${root}`]).code, 0);
  assert.equal(run(['--check', `--root=${root}`]).code, 0, '刚记完必须干净');

  const saved = fs.readFileSync(stateFileOf(root), 'utf8');
  assert.equal(saved.includes('SECRET-token-1'), false, '快照不许把 token 落盘');

  write(0.85);
  const drifted = run(['--check', `--root=${root}`]);
  assert.equal(drifted.code, 1, '阈值变了要拦');
  assert.match(drifted.out, /compactionGuard\.ratio/);
  assert.match(drifted.out, /--ack/);

  const acked = run(['--ack', '问过老大，压缩比从 0.6 调到 0.85', `--root=${root}`]);
  assert.equal(acked.code, 0);
  assert.equal(run(['--check', `--root=${root}`]).code, 0, '确认后恢复正常');
  assert.match(fs.readFileSync(stateFileOf(root), 'utf8'), /问过老大/, '理由要存下来，事后能追');

  assert.equal(run(['--ack', `--root=${root}`]).code, 2, '--ack 不带理由要 exit 2');

  // 提交口：说明没提配置 → 拦；提了 → 放行
  const json = run(['--json', `--root=${root}`]);
  assert.equal(JSON.parse(json.out).status, 'clean');

  write(0.9);
  const silent = run(['--require-ack-in-batch', `--root=${root}`]);
  assert.equal(silent.code, 1, '悄悄改阈值必须拦');
  assert.match(silent.out, /没提配置改动/);
  const batchFile = path.join(root, 'batch.json');
  fs.writeFileSync(batchFile, JSON.stringify({ why: '把 compactionGuard.ratio 从 0.85 调到 0.9，压得太勤', how: '', verify: '' }), 'utf8');
  const declared = (() => {
    try {
      return { code: 0, out: execFileSync(node, [cli, '--require-ack-in-batch', `--root=${root}`], { encoding: 'utf8', env: { ...process.env, COMMIT_BATCH: batchFile } }) };
    } catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? '') }; }
  })();
  assert.equal(declared.code, 0, '说明里写了配置改动就放行');
  assert.match(declared.out, /提到了配置改动/);

  // 提交口第二态（2026-12-19）：本笔暂存区里没有配置文件时不拦。
  // 起因：config.json 被 .gitignore 排除，而 DSH 运行时会自己轮换 dsh.internalChain 等链，
  // 旧判据逼得每一笔提交都得在说明里补一句「本笔没改配置」——闸没防住暗改，只教人写套话。
  const gitRepo = path.join(tmp, 'repo-git');
  fs.mkdirSync(gitRepo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: gitRepo, stdio: 'ignore', windowsHide: true });
  const gitCfg = path.join(gitRepo, 'config.json');
  fs.writeFileSync(gitCfg, JSON.stringify({ compactionGuard: { ratio: 0.6 } }), 'utf8');
  execFileSync(node, [cli, '--snapshot', `--root=${gitRepo}`], { cwd: gitRepo, stdio: 'ignore' });
  fs.writeFileSync(gitCfg, JSON.stringify({ compactionGuard: { ratio: 0.95 } }), 'utf8');
  fs.writeFileSync(path.join(gitRepo, 'README.md'), 'x\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: gitRepo, stdio: 'ignore', windowsHide: true });
  const runIn = (args) => {
    try {
      return { code: 0, out: execFileSync(node, [cli, ...args], { cwd: gitRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? '') + String(e.stderr ?? '') }; }
  };
  const noCfgStaged = runIn(['--require-ack-in-batch', `--root=${gitRepo}`]);
  assert.equal(noCfgStaged.code, 0, '本笔没暂存配置文件 → 只提醒不拦');
  assert.match(noCfgStaged.out, /提醒不拦/);
  // 反过来：暂存了配置文件就必须报备，说明里没提 → 拦
  fs.writeFileSync(path.join(gitRepo, 'config.prod.json'), '{}', 'utf8');
  execFileSync('git', ['add', 'config.prod.json'], { cwd: gitRepo, stdio: 'ignore', windowsHide: true });
  assert.equal(runIn(['--require-ack-in-batch', `--root=${gitRepo}`]).code, 1, '暂存了配置文件又没说明 → 拦');

  fs.unlinkSync(cfgPath);
  assert.match(run([`--root=${root}`]).out, /跳过/, '本机没有 config.json 时安静跳过');
  ok('config-drift-guard：CLI 首跑不拦、--snapshot/--check/--ack/--json、token 不落盘、缺文件跳过');
}

console.log(`\n${n} 条全绿`);