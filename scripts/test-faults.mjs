// 判据：自愈灯 Faults（照 dsh-world lib/faults.js）——失败点灯/成功清/track 仍抛错/多 key 隔离
// TDD：先红，改完绿，反向验证退回必红。
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const modUrl = pathToFileURL(`${ROOT}/src/faults.js`).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

let lib;
await check('F0 模块可加载+导出 Faults/errorText', async () => {
  lib = await import(modUrl);
  assert(typeof lib.Faults === 'function', '无 Faults 类');
  assert(typeof lib.errorText === 'function', '无 errorText');
});
await check('F1 失败点灯', async () => {
  const f = new lib.Faults();
  await f.track('llm', 'LLM 调用', async () => { throw new Error('boom'); }).catch(() => {});
  const list = f.list();
  assert(list.length === 1 && /LLM 调用/.test(list[0]) && /boom/.test(list[0]), `点灯失败: ${JSON.stringify(list)}`);
});
await check('F2 成功清灯', async () => {
  const f = new lib.Faults();
  await f.track('llm', 'LLM', async () => { throw new Error('x'); }).catch(() => {});
  assert(f.list().length === 1, '前置未点灯');
  await f.track('llm', 'LLM', async () => 42);
  assert(f.list().length === 0, '成功未清灯');
});
await check('F3 track 后错误仍抛出(不改变语义)', async () => {
  const f = new lib.Faults();
  let threw = false;
  try { await f.track('k', 'L', async () => { throw new Error('must-propagate'); }); }
  catch (e) { threw = e?.message === 'must-propagate'; }
  assert(threw, '错误未继续抛出');
});
await check('F4 多 key 互不影响', async () => {
  const f = new lib.Faults();
  await f.track('a', 'A', async () => { throw new Error('x'); }).catch(() => {});
  await f.track('b', 'B', async () => 1);
  assert(f.list().length === 1 && /A/.test(f.list()[0]), `key 隔离失败: ${JSON.stringify(f.list())}`);
  f.clear('a');
  assert(f.list().length === 0, 'clear 无效');
});
await check('F5 errorText 兼容非 Error', async () => {
  assert(lib.errorText(new Error('e')) === 'e', 'Error 提取失败');
  assert(lib.errorText('plain') === 'plain', '字符串提取失败');
});
await check('F6 接入点: bridge.js import + track 调用', async () => {
  const s = bridgeSource();
  assert(/from '\.\/faults\.js'/.test(s), 'bridge 未 import faults');
  assert(/faults\.track\(/.test(s), 'bridge 无 track 调用');
});

for (const [name, ok, err] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? ' :: ' + err : ''}`);
const pass = results.filter(r => r[1]).length;
console.log(`RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
