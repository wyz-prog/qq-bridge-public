/**
 * test-projcache-hide.mjs —— 归档后隐藏 projcache 投影的判据测试（TDD 红→绿→反向）
 *
 * 覆盖：家会话/活跃映射/非法 id 一律不隐藏；普通退役会话可隐藏；
 *      反向注入（保护集全量→0）、隔离执行器（移动而非删除、可恢复）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let mod;
try { mod = await import('./lib-projcache-hide.mjs'); }
catch (e) { console.log('FAIL 模块不存在（红）:', e?.message); process.exit(1); }
const { shouldHideProjection, hideProjection, HOME_SESSION_ID } = mod;

const results = [];
function t(name, fn) { try { fn(); results.push([name, true]); } catch (e) { results.push([name, false, e?.message]); } }

t('家会话不隐藏', () => assert.equal(shouldHideProjection({ sessionId: HOME_SESSION_ID, protectedIds: new Set() }), false));
t('活跃映射不隐藏', () => assert.equal(shouldHideProjection({ sessionId: 'session-active', protectedIds: new Set(['session-active']) }), false));
t('非法id不隐藏', () => assert.equal(shouldHideProjection({ sessionId: 'garbage', protectedIds: new Set() }), false));
t('空id不隐藏', () => assert.equal(shouldHideProjection({ sessionId: '', protectedIds: new Set() }), false));
t('普通退役会话可隐藏', () => assert.equal(shouldHideProjection({ sessionId: 'session-old-1234', protectedIds: new Set() }), true));
t('反向注入:保护全量→全false', () => {
  const ids = ['session-a', 'session-b', 'session-c'];
  const got = ids.filter((s) => shouldHideProjection({ sessionId: s, protectedIds: new Set(ids) }));
  assert.equal(got.length, 0);
});

// 执行器：临时目录里造一个投影文件，验证「移动而非删除 + 可恢复」
t('执行器:移动而非删除', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hideproj-'));
  const pc = path.join(tmp, 'pc'); const q = path.join(tmp, 'q');
  fs.mkdirSync(pc); fs.mkdirSync(q);
  const sid = 'session-move-test';
  fs.writeFileSync(path.join(pc, sid + '.json'), '{"record":{}}');
  const r = hideProjection(sid, { projcacheDir: pc, quarantineDir: q });
  assert.equal(r.moved, true);
  assert.equal(fs.existsSync(path.join(pc, sid + '.json')), false);
  assert.equal(fs.existsSync(path.join(q, sid + '.json')), true);
  fs.rmSync(tmp, { recursive: true, force: true });
});
t('执行器:不存在的文件返回moved=false', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hideproj-'));
  const pc = path.join(tmp, 'pc'); const q = path.join(tmp, 'q');
  fs.mkdirSync(pc); fs.mkdirSync(q);
  const r = hideProjection('session-nope', { projcacheDir: pc, quarantineDir: q });
  assert.equal(r.moved, false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

let pass = 0;
for (const [name, ok, msg] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${msg ? ' :: ' + msg : ''}`);
  if (ok) pass++;
}
console.log(`test-projcache-hide ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
