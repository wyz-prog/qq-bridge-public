// bridge-fns-store.js 纯读写/键归一化函数直测（隔离临时目录，不碰生产 state/）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { S } from '../src/bridge-state.js';
import {
  canonicalV2Key, readJsonSafe, atomicWriteJson, atomicWriteText,
  readActivityTail, releaseLock, renameWithRetry, loadState, saveState,
  acquireLock, loadOrCreateConsoleToken, appendActivity, readConfigObject,
  isBridgeOwnCmd, hardenStateDirAcl, writeExitAudit,
} from '../src/bridge-fns-store.js';
import { openStateTx, get, closeStateTx } from '../src/state-tx.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-fns-store-'));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
S.ROOT = root;
S.STATE_DIR = stateDir;
S.STATE_FILE = path.join(stateDir, 'sessions.json');
S.LOCK_FILE = path.join(stateDir, 'bridge.lock');
S.ACTIVITY_LOG = path.join(stateDir, 'activity.log');

ok('canonicalV2Key：合法归一化，非法返回 null');
assert.equal(canonicalV2Key(' group:123 '), 'group:123');
assert.equal(canonicalV2Key('private:42'), 'private:42');
assert.equal(canonicalV2Key('group:0'), null);
assert.equal(canonicalV2Key('group:abc'), null);
assert.equal(canonicalV2Key(null), null);

ok('isBridgeOwnCmd：只认 bridge.js 本体，排除 daemon 与 PID 复用的别的程序');
assert.equal(isBridgeOwnCmd('"node" --import exit-tracer.mjs src/bridge.js'), true);
assert.equal(isBridgeOwnCmd('"node" scripts/bridge-daemon.mjs --serve'), false);
assert.equal(isBridgeOwnCmd('"node" other-app/index.mjs'), false);
assert.equal(isBridgeOwnCmd(''), false);

ok('atomicWriteJson + readJsonSafe 往返');
const jf = path.join(stateDir, 'a.json');
atomicWriteJson(jf, { a: 1, nested: { b: '二' } });
assert.deepEqual(readJsonSafe(jf, null), { a: 1, nested: { b: '二' } });
assert.deepEqual(readJsonSafe(path.join(stateDir, 'missing.json'), { fallback: true }), { fallback: true });
assert.throws(() => readJsonSafe(path.join(stateDir, 'missing.json'), null, true), /配置文件读取/);

ok('readJsonSafe：BOM 开头也能解析，坏 JSON 回落 fallback');
const bom = path.join(stateDir, 'bom.json');
fs.writeFileSync(bom, '\uFEFF{"x":2}', 'utf8');
assert.deepEqual(readJsonSafe(bom, null), { x: 2 });
fs.writeFileSync(bom, '{oops', 'utf8');
assert.deepEqual(readJsonSafe(bom, 'fb'), 'fb');

ok('atomicWriteText 落盘');
const tf = path.join(stateDir, 't.txt');
atomicWriteText(tf, '你好');
assert.equal(fs.readFileSync(tf, 'utf8'), '你好');

ok('readActivityTail：取末尾 n 行，无文件返回空串');
fs.writeFileSync(S.ACTIVITY_LOG, 'l1\nl2\nl3\n', 'utf8');
assert.equal(readActivityTail(2), 'l2\nl3');
S.ACTIVITY_LOG = path.join(stateDir, 'none.log');
assert.equal(readActivityTail(2), '');

ok('releaseLock：只删自己 pid 的锁');
fs.writeFileSync(S.LOCK_FILE, String(process.pid), 'utf8');
releaseLock();
assert.equal(fs.existsSync(S.LOCK_FILE), false);
fs.writeFileSync(S.LOCK_FILE, '99999999', 'utf8');
releaseLock();
assert.equal(fs.existsSync(S.LOCK_FILE), true);
fs.unlinkSync(S.LOCK_FILE);

ok('renameWithRetry：正常改名');
const from = path.join(stateDir, 'from.txt');
const to = path.join(stateDir, 'to.txt');
fs.writeFileSync(from, 'x', 'utf8');
renameWithRetry(from, to);
assert.equal(fs.existsSync(from), false);
assert.equal(fs.readFileSync(to, 'utf8'), 'x');

ok('loadState / saveState：缺文件建默认态，可写态原子落盘再读回');
loadState();
assert.deepEqual(S.state.sessions, {});
S.state = { sessions: { 'group:1': 'sess-1' }, sessionPolicies: { 'group:1': { mode: 'normal' } } };
S.stateWritable = true;
saveState();
assert.equal(JSON.parse(fs.readFileSync(S.STATE_FILE, 'utf8')).sessions['group:1'], 'sess-1');
loadState();
assert.equal(S.state.sessions['group:1'], 'sess-1');

ok('acquireLock / releaseLock：临时目录原子建锁并释放');
acquireLock();
assert.equal(fs.existsSync(S.LOCK_FILE), true);
assert.equal(fs.readFileSync(S.LOCK_FILE, 'utf8').trim(), String(process.pid));
releaseLock();
assert.equal(fs.existsSync(S.LOCK_FILE), false);

ok('loadOrCreateConsoleToken：首次生成并落盘，二次读回同一个');
const tk1 = loadOrCreateConsoleToken();
const tk2 = loadOrCreateConsoleToken();
assert.match(tk1, /^[0-9a-f]{48}$/);
assert.equal(tk2, tk1);

ok('loadState：内容损坏时降级只读，不覆盖原文件');
fs.writeFileSync(S.STATE_FILE, '{oops', 'utf8');
loadState();
assert.equal(S.stateWritable, false);
assert.deepEqual(S.state.sessions, {});
assert.equal(fs.readFileSync(S.STATE_FILE, 'utf8'), '{oops');

ok('acquireLock：空锁文件 / 已死 PID 都按过期锁清掉重建（2026-11-15 的 EPERM 根修不在这里，但过期判据要保住）');
fs.writeFileSync(S.LOCK_FILE, '   \n', 'utf8');
acquireLock();
assert.equal(fs.readFileSync(S.LOCK_FILE, 'utf8').trim(), String(process.pid), '空内容视为过期锁');
fs.writeFileSync(S.LOCK_FILE, '999999', 'utf8');
const realKill = process.kill;
process.kill = () => { const e = new Error('no such process'); e.code = 'ESRCH'; throw e; };
try { acquireLock(); } finally { process.kill = realKill; }
assert.equal(fs.readFileSync(S.LOCK_FILE, 'utf8').trim(), String(process.pid), 'PID 不存在也按过期锁处理');
releaseLock();

ok('acquireLock：锁里是自身 PID 时清锁重建，绝不终结自己');
fs.writeFileSync(S.LOCK_FILE, String(process.pid), 'utf8');
const selfKillCalls = [];
const realKillSelf = process.kill;
process.kill = (pid, sig) => { selfKillCalls.push([pid, sig]); };
try { acquireLock(); } finally { process.kill = realKillSelf; }
assert.equal(fs.readFileSync(S.LOCK_FILE, 'utf8').trim(), String(process.pid));
assert.ok(!selfKillCalls.some(([, sig]) => sig === 'SIGKILL'), '没有对自己发 SIGKILL');
releaseLock();

ok('appendActivity：一行化 + 本地时间 + 敏感串脱敏');
const writes = [];
const realAppend = S.appendActivityLog;
const realRedact = S.redactSensitiveText;
S.appendActivityLog = (line) => writes.push(line);
S.redactSensitiveText = (s) => String(s).replace(/sk-\w+/g, 'sk-***');
appendActivity('收到一条\n带换行的 sk-abcdefg 消息');
S.appendActivityLog = realAppend;
S.redactSensitiveText = realRedact;
assert.equal(writes.length, 1);
assert.match(writes[0], /^\[\d{2}:\d{2}:\d{2}\] /, '前缀是本地时钟（HH:MM:SS）');
assert.equal(writes[0].trimEnd().split('\n').length, 1, '正文里的换行被压平');
assert.match(writes[0], /sk-\*\*\*/, '敏感串脱敏后再落盘');
assert.equal(writes[0].includes('带换行的'), true);

ok('readConfigObject：顶层是对象才放行，数组/空一律拒改，避免覆盖整份配置');
const cfgPath = path.join(root, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ dsh: { baseUrl: 'x' } }), 'utf8');
assert.deepEqual(readConfigObject(cfgPath), { dsh: { baseUrl: 'x' } });
fs.writeFileSync(cfgPath, '[]', 'utf8');
assert.throws(() => readConfigObject(cfgPath), /顶层不是对象（实际是 数组）/);
fs.writeFileSync(cfgPath, 'null', 'utf8');
assert.throws(() => readConfigObject(cfgPath), /顶层不是对象（实际是 null）/);

ok('hardenStateDirAcl：测试沙箱开关置位时直接跳过，不硬化临时目录');
process.env.QQ_BRIDGE_NO_ACL_HARDEN = '1';
hardenStateDirAcl();
delete process.env.QQ_BRIDGE_NO_ACL_HARDEN;

ok('writeExitAudit：退出信号与时刻落进 state-tx，重读可回读');
writeExitAudit('SIGTERM');
openStateTx(path.join(stateDir, 'state-tx.sqlite'));
try {
  assert.equal(get('lastExitSignal'), 'SIGTERM');
  assert.ok(get('lastExitAt'), 'lastExitAt 非空');
} finally {
  closeStateTx();
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${n} 条全绿`);