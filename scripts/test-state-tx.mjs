// 判据：SQLite 事务化状态中枢（照 dsh-world store.js 的 WAL + FULL + BEGIN IMMEDIATE）
// TDD：先红，改完绿，反向验证退回必红。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const SRC = path.join(ROOT, 'src/state-tx.js');
const src = fs.existsSync(SRC) ? fs.readFileSync(SRC, 'utf8') : '';
const modUrl = pathToFileURL(SRC).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-tx-'));
const dbFile = path.join(dir, 'state.sqlite');
let lib;

await check('T0 模块可加载', async () => {
  lib = await import(modUrl);
  assert(typeof lib.transaction === 'function', '无 transaction');
});

await check('T1 建库并开 WAL', () => {
  lib.openStateTx(dbFile);
  const mode = lib.pragma('journal_mode');
  assert(String(mode).toLowerCase().includes('wal'), `journal_mode=${mode}`);
});

await check('T2 synchronous=FULL + busy_timeout=10000（源码静态）', () => {
  assert(/synchronous\s*=\s*FULL/i.test(src), '未设 synchronous=FULL');
  assert(/busy_timeout\s*=\s*10000/.test(src), '未设 busy_timeout=10000');
});

await check('T3 事务内多步写入全部生效', () => {
  lib.transaction((tx) => {
    tx.set('a', '1');
    tx.set('b', '2');
  });
  assert(lib.get('a') === '1' && lib.get('b') === '2', '多步写入不完整');
});

await check('T4 中途抛错全回滚（全成或全不成）', () => {
  let threw = false;
  try {
    lib.transaction((tx) => {
      tx.set('c', '3');
      throw new Error('fail inside');
    });
  } catch { threw = true; }
  assert(threw, '异常未抛出');
  assert(lib.get('c') === undefined, `脏数据残留：${lib.get('c')}`);
});

await check('T5 BEGIN IMMEDIATE 显式事务（源码静态）', () => {
  assert(/BEGIN IMMEDIATE/.test(src), '未用 BEGIN IMMEDIATE');
  assert(/ROLLBACK/.test(src), '缺 ROLLBACK');
});

await check('T6 持久化：关闭后重开数据仍在', () => {
  lib.closeStateTx();
  lib.openStateTx(dbFile);
  assert(lib.get('a') === '1', '重开后数据丢失');
});

await check('T7 bridge 收尾接入事务中枢', () => {
  const bridgeSrc = bridgeSource();
  assert(/from '\.\/state-tx\.js'/.test(bridgeSrc), 'bridge 未 import state-tx');
  assert(/transaction\(/.test(bridgeSrc), 'bridge 未调用 transaction');
});

let pass = 0;
for (const [name, ok, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '  :: ' + err : ''}`);
  if (ok) pass += 1;
}
console.log(`\n${pass}/${results.length} PASS`);
try { lib?.closeStateTx?.(); } catch {}
fs.rmSync(dir, { recursive: true, force: true });
if (pass !== results.length) process.exitCode = 1;
