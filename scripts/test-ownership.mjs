#!/usr/bin/env node
// 文件所有权（事前分工）契约测试（2026-12-12，N17）
// 判据：①别人认领后 claim 必须失败并指出认领方；②guard 即使锁是空的也要被分工挡住；
//      ③release 后能正常拿锁；④过期认领视为失效（否则烂尾任务能锁死仓库）；⑤交集必报。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 测试隔离（2026-12-21）：台账指到 tmpdir，绝不碰真台账。
// 不隔离时这些用例会往 ~/.workbuddy/coord 写 own-test 假会话。
process.env.COORD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-own-'));

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OWN = path.join(ROOT, 'scripts', 'ownership.mjs');
const LEASE = path.join(ROOT, 'scripts', 'task-lease.mjs');
const DIR = path.join(ROOT, 'state', 'ownership');
const probe = path.join(os.tmpdir(), `own-probe-${Date.now()}.js`);
fs.writeFileSync(probe, '// probe\n');

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); } };
const run = (args, env = {}) => spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env } });
const own = (args, env) => run([OWN, ...args], env);

console.log('\n【文件分工（事前）】');

// ① 认领
const a = own(['claim', '--task', 'own-a', '--role', 'sub', probe]);
ok('A 认领成功', a.status === 0 && /认领 1 个文件/.test(a.stdout), a.stdout + a.stderr);

// ② 别人再来认领同一文件 → 失败并指出 A
const b = own(['claim', '--task', 'own-b', '--role', 'sub', probe]);
ok('B 认领同一文件被拒', b.status === 2, `exit ${b.status}`);
ok('拒绝信息指出认领方 own-a', /own-a/.test(b.stderr + b.stdout), (b.stderr + b.stdout).slice(0, 120));

// ③ guard 即使锁是空的也必须被分工挡住（核心：分工优先于抢锁）
const g = run([LEASE, 'guard', probe, '-d', '抢别人认领的文件'], { COORD_WS: 'own-test' });
ok('guard 被分工拒绝（锁空也不给）', g.status === 2 && /已被认领|事前分工/.test(g.stdout + g.stderr), `exit ${g.status} ${g.stdout}`);

// ④ 无交集时可以认领
const probe2 = probe.replace('.js', '-b.js');
fs.writeFileSync(probe2, '// probe2\n');
const c = own(['claim', '--task', 'own-c', '--role', 'sub', probe2]);
ok('互不相交的文件可以正常认领', c.status === 0, c.stderr);

// ⑤ 交集必报（人为造一份重叠的认领）
fs.mkdirSync(DIR, { recursive: true });
const bad = path.join(DIR, '__dup.json');
fs.writeFileSync(bad, JSON.stringify({ task: '__dup', role: 'test', files: [path.resolve(probe).replace(/\\/g, '/').toLowerCase()], expiresAt: Date.now() + 60000 }));
const au = own(['audit']);
ok('audit 能报出交集', au.status === 1 && /同时认领/.test(au.stderr), au.stderr);
fs.unlinkSync(bad);

// ⑥ release 后可以拿到锁
own(['release', '--task', 'own-a']);
const g2 = run([LEASE, 'guard', probe, '-d', 'A 已释放'], { COORD_WS: 'own-test' });
ok('A 释放后 guard 成功', g2.status === 0, g2.stdout + g2.stderr);
run([LEASE, 'release', probe], { COORD_WS: 'own-test' });

// ⑦ 过期认领视为失效
const stale = path.join(DIR, '__stale.json');
fs.writeFileSync(stale, JSON.stringify({ task: '__stale', role: 'test', files: [path.resolve(probe).replace(/\\/g, '/').toLowerCase()], expiresAt: Date.now() - 1000 }));
const chk = own(['check', probe]);
ok('过期认领不再挡人', chk.status === 0, chk.stderr);
fs.unlinkSync(stale);

// 收尾
own(['release', '--task', 'own-b']);
own(['release', '--task', 'own-c']);
for (const f of [probe, probe2]) { try { fs.unlinkSync(f); } catch { /* 已删 */ } }

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
