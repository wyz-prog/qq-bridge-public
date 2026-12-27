#!/usr/bin/env node
// session-identity 判据测试（2026-12-12）：owner 身份 = pid + 启动时间，不靠宿主注入 sid
//   ① 存活判定：自己活、瞎 pid 死、EPERM 算活（口径见 filelock/tracker）
//   ② 启动时间：同 pid 稳定、死的 pid 拿不到
//   ③ 锚点判活：pid 死 → 判死；pid 活但启动时间对不上（PID 复用）→ 判死
//   ④ resolveSession：两次调用复用同一 sid；SESSION_IDENTITY=off 直接关闭
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { procAlive, procStart, anchorAlive, resolveSession, sessionsDir } from './session-identity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

const start = procStart(process.pid);
ok('自己活着', procAlive(process.pid) === true);
ok('瞎 pid 判死', procAlive(999999) === false);
ok('启动时间可读（防 PID 复用的 token）', !!start, String(start));
ok('死进程拿不到启动时间', procStart(999999) === '');
ok('锚点 pid 已死 → 判死', anchorAlive({ anchorPid: 999999, anchorStart: '' }) === false);
ok('锚点活 + 启动时间一致 → 判活', start ? anchorAlive({ anchorPid: process.pid, anchorStart: start }) === true : true);
ok('锚点活但启动时间对不上（PID 复用）→ 判死', start ? anchorAlive({ anchorPid: process.pid, anchorStart: '1' }) === false : true);

const one = resolveSession({ root: ROOT, ws: 'test-sid' });
const two = resolveSession({ root: ROOT, ws: 'test-sid' });
ok('同锚点两次解析得到同一 sid', !!one.sid && one.sid === two.sid, `${one.sid} vs ${two.sid}`);
ok('第二次走文件复用（不是每轮新建）', two.source === 'file', two.source);
const prev = process.env.SESSION_IDENTITY;
process.env.SESSION_IDENTITY = 'off';
const off = resolveSession({ root: ROOT, ws: 'test-sid' });
if (prev === undefined) delete process.env.SESSION_IDENTITY; else process.env.SESSION_IDENTITY = prev;
ok('SESSION_IDENTITY=off → 不生成身份', off.sid === '' && off.source === 'off');

try { fs.rmSync(path.join(sessionsDir(ROOT), `${one.sid}.json`), { force: true }); } catch { /* 不存在 */ }

console.log(`\n${fail ? '✗' : '✓'} 会话身份 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
