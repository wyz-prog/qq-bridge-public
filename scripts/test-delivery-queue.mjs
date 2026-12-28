// 判据：投递状态机（照 dsh-world ecosystem/wechat/sending.js jobs 表）
// staged→queued→claimed→sent/failed/uncertain，CAS 防双发，崩溃恢复无主 claimed 转 uncertain。
// TDD：先红，改完绿，反向验证退回必红。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const SRC = path.join(ROOT, 'src/delivery-queue.js');
const modUrl = pathToFileURL(SRC).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-q-'));
const dbFile = path.join(dir, 'jobs.sqlite');
let lib;

await check('D0 模块可加载+导出', async () => {
  lib = await import(modUrl);
  for (const fn of ['openQueue','stage','enqueue','claim','markSent','markFailed','recover','statusOf','closeQueue'])
    assert(typeof lib[fn] === 'function', `无 ${fn}`);
});
await check('D1 staged→queued 生命周期', async () => {
  lib.openQueue(dbFile);
  const id = lib.stage({ body: '主动消息A', target: 'bark' });
  assert(lib.statusOf(id) === 'staged', 'stage 状态错');
  assert(lib.enqueue(id) === true, 'enqueue 失败');
  assert(lib.statusOf(id) === 'queued', 'queued 状态错');
});
await check('D2 并发 claim 只有一个成功(CAS)', async () => {
  const id = lib.stage({ body: '主动消息B', target: 'bark' });
  lib.enqueue(id);
  const a = lib.claim(id, 'adapter-A');
  const b = lib.claim(id, 'adapter-B');
  assert(a === true && b === false, `CAS 失败: a=${a} b=${b}`);
  assert(lib.statusOf(id) === 'claimed', 'claimed 状态错');
});
await check('D3 回执 sent + confirmed', async () => {
  const id = lib.stage({ body: '主动消息C', target: 'bark' });
  lib.enqueue(id);
  lib.claim(id, 'adapter-A');
  assert(lib.markSent(id, true) === true, 'markSent 失败');
  assert(lib.statusOf(id) === 'sent', 'sent 状态错');
});
await check('D4 失败状态', async () => {
  const id = lib.stage({ body: '主动消息D', target: 'bark' });
  lib.enqueue(id);
  lib.claim(id, 'adapter-A');
  assert(lib.markFailed(id, '网络错') === true, 'markFailed 失败');
  assert(lib.statusOf(id) === 'failed', 'failed 状态错');
});
await check('D5 崩溃恢复: 无主 claimed 转 uncertain', async () => {
  const id = lib.stage({ body: '主动消息E', target: 'bark' });
  lib.enqueue(id);
  lib.claim(id, null); // 无主占用（模拟适配器崩溃）
  const n = lib.recover();
  assert(n >= 1, 'recover 未处理无主 job');
  assert(lib.statusOf(id) === 'uncertain', `应 uncertain，得到 ${lib.statusOf(id)}`);
});
await check('D6 持久化: 关闭重开保留状态', async () => {
  const id = lib.stage({ body: '主动消息F', target: 'bark' });
  lib.enqueue(id);
  lib.claim(id, 'adapter-A');
  lib.markSent(id, true);
  lib.closeQueue();
  lib.openQueue(dbFile);
  assert(lib.statusOf(id) === 'sent', '重开后状态丢失');
});
await check('D7 接入点: bridge.js import + 调用', async () => {
  const s = bridgeSource();
  assert(/from '\.\/delivery-queue\.js'/.test(s), 'bridge 未 import delivery-queue');
  assert(/deliveryQueue\.(stage|enqueue|openQueue)\(/.test(s), 'bridge 无投递状态机调用');
});

for (const [name, ok, err] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? ' :: ' + err : ''}`);
const pass = results.filter(r => r[1]).length;
console.log(`RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
