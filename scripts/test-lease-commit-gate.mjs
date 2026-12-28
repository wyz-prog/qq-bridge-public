#!/usr/bin/env node
// 提交边界闸的判据测试（2026-12-12 v2：加"提交形态"判定）
// 要证明它能判红，不是只会说"没问题"：
//   ① 形态识别：.git/index / index.lock = 整索引；next-index-* = 路径提交；.git/idx/* = 隔离索引
//   ② 整索引 + 代码文件 + 没声明清单 → FAIL（两次踩踏的形状）
//   ③ 声明清单盖得住 → PASS；声明了但混进别人的文件 → FAIL
//   ④ 隔离提交（commit-own v2）→ 不拦，无清单只提醒
//   ⑤ 路径模式：`dir/**` 能覆盖子目录
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { attribute, covers, indexMode } from './lease-commit-gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(ROOT, 'scripts', 'lease-commit-gate.mjs');
const GITDIR = path.join(ROOT, '.git');
let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

console.log('\n【提交边界闸 · 归属 + 提交形态】');

ok('`dir/**` 覆盖子目录', covers(['scripts/**'], 'scripts/a/b.mjs') && !covers(['scripts/**'], 'src/a.js'));

const one = attribute([{ name: 'b1', files: ['scripts/a.mjs', 'src/x.js'] }], ['scripts/a.mjs', 'src/x.js']);
ok('同一份清单写全 → 无外人', one.uncovered.length === 0 && one.best === 'b1');

const mixed = attribute([{ name: 'b1', files: ['scripts/a.mjs'] }], ['scripts/a.mjs', 'scripts/somebody-else.mjs']);
ok('一半在清单、一半不在 → 识别出外人', mixed.uncovered.length === 1 && mixed.uncovered[0] === 'scripts/somebody-else.mjs');

const none = attribute([{ name: 'b1', files: ['docs/a.md'] }], ['scripts/a.mjs']);
ok('没有清单覆盖 → uncovered 全量', none.best === null && none.uncovered.length === 1);

ok('形态：.git/index = 整索引', indexMode(path.join(GITDIR, 'index'), GITDIR) === 'whole');
ok('形态：.git/index.lock（-a）= 整索引', indexMode(path.join(GITDIR, 'index.lock'), GITDIR) === 'whole');
ok('形态：next-index-*.lock（-- <paths>）= 路径提交', indexMode(path.join(GITDIR, 'next-index-42.lock'), GITDIR) === 'partial');
ok('形态：.git/idx/txn-*.index（commit-own v2）= 隔离索引', indexMode(path.join(GITDIR, 'idx', 'txn-1.index'), GITDIR) === 'isolated');

// 集成：临时租约台账 + 临时清单目录，验证 exit code
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
const leases = path.join(tmp, 'leases.json');
fs.writeFileSync(leases, JSON.stringify({ leases: [{ files: [path.join(ROOT, 'scripts/verify.mjs'), path.join(ROOT, 'scripts/commit-own.mjs')] }] }));
const bdir = path.join(tmp, 'batches');
fs.mkdirSync(bdir);
fs.writeFileSync(path.join(bdir, 'b1.json'), JSON.stringify({ batch: 'b1', files: ['scripts/verify.mjs'] }));

const run = (files, mode, env = {}) => spawnSync(process.execPath, [GATE, '--mode', mode, '--files', ...files, '--batches-dir', bdir], {
  cwd: ROOT,
  encoding: 'utf8',
  env: { ...process.env, COORD_LEASES: leases, ...env },
});
const E = (extra) => { const e = { ...extra }; delete e.COMMIT_BATCH; return e; };

const wholeClean = run(['scripts/verify.mjs'], 'whole', E());
ok('整索引 + 代码 + 未声明清单 → exit 1', wholeClean.status === 1 && /整索引提交/.test(wholeClean.stdout), wholeClean.stdout.slice(-300));
ok('拒绝时给出可直接复制的命令（代价优化）', /commit-own\.mjs --batch handoff\/batches\/b1\.json/.test(wholeClean.stdout), wholeClean.stdout.slice(-300));

const declaredOk = run(['scripts/verify.mjs'], 'whole', { COMMIT_BATCH: 'b1.json' });
ok('整索引 + 声明清单盖得住 → exit 0', declaredOk.status === 0 && /声明清单「b1」/.test(declaredOk.stdout), declaredOk.stdout.slice(-300));

const declaredSneak = run(['scripts/verify.mjs', 'scripts/commit-own.mjs'], 'whole', { COMMIT_BATCH: 'b1.json' });
ok('整索引 + 声明清单盖不住（混入别人文件）→ exit 1', declaredSneak.status === 1 && /混进了不属于它/.test(declaredSneak.stdout), declaredSneak.stdout.slice(-300));

const isolated = run(['scripts/verify.mjs'], 'isolated', E());
ok('隔离提交 + 清单全覆盖 → exit 0', isolated.status === 0 && /归属清晰/.test(isolated.stdout), isolated.stdout.slice(-200));

const empty = path.join(tmp, 'empty');
fs.mkdirSync(empty);
const legacy = spawnSync(process.execPath, [GATE, '--mode', 'isolated', '--files', 'scripts/verify.mjs', '--batches-dir', empty], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, COORD_LEASES: leases, COMMIT_BATCH: '' },
});
ok('隔离提交 + 无清单 → 只提醒不拦（exit 0）', legacy.status === 0 && /没有对应批次清单/.test(legacy.stdout), legacy.stdout.slice(-200));

const partial = spawnSync(process.execPath, [GATE, '--mode', 'partial', '--files', 'scripts/verify.mjs', '--batches-dir', empty], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, COORD_LEASES: leases, COMMIT_BATCH: '' },
});
ok('路径提交（git commit -- <paths>）+ 无清单 → exit 1', partial.status === 1 && /路径提交/.test(partial.stdout), partial.stdout.slice(-260));
ok('路径提交被拒时给出清单/commit-own 两条路', /commit-own\.mjs --batch/.test(partial.stdout) && /COMMIT_BATCH=handoff/.test(partial.stdout), partial.stdout.slice(-260));

const partialOk = run(['scripts/verify.mjs'], 'partial', { COMMIT_BATCH: 'b1.json' });
ok('路径提交 + 声明清单 → exit 0', partialOk.status === 0 && /声明清单「b1」/.test(partialOk.stdout), partialOk.stdout.slice(-200));

// expectLines：清单钉了行数，暂存区对不上就必须红（正向路径依赖真实 diff，留给实际提交时验）
fs.writeFileSync(path.join(bdir, 'b2.json'), JSON.stringify({ batch: 'b2', files: ['scripts/verify.mjs'], expectLines: { 'scripts/verify.mjs': { add: 999, del: 999 } } }));
const lineMismatch = run(['scripts/verify.mjs'], 'whole', { COMMIT_BATCH: 'b2.json' });
ok('清单声明行数与暂存区不符 → exit 1', lineMismatch.status === 1 && /改动行数与清单声明不符/.test(lineMismatch.stdout), lineMismatch.stdout.slice(-260));

// sessionId：清单属于别的会话时只警告不拦（钩子里的会话解析可能拿到新 sid，硬拦会误伤）
fs.writeFileSync(path.join(bdir, 'b3.json'), JSON.stringify({ batch: 'b3', files: ['scripts/verify.mjs'], sessionId: 'sid-of-another-session' }));
const foreignSession = run(['scripts/verify.mjs'], 'whole', { COMMIT_BATCH: 'b3.json' });
ok('清单 sessionId 与当前会话不符 → 警告但放行', foreignSession.status === 0 && /属于会话 sid-of-another-session/.test(foreignSession.stdout), foreignSession.stdout.slice(-300));

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${fail ? '✗' : '✓'} 提交边界闸 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
