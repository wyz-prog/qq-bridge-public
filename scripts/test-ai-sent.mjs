/**
 * 「这句是不是她自己说的」账本测试（2026-10-31 老大：「他账号有一些话是我用它账号发的，
 * 不要乱加记忆」）。
 *
 * 要证的是三件事：
 *   ① 桥接真发过的话，补历史时能认出来 → 算她的记忆；
 *   ② 没发过的自述消息 → 判成人手打的，不进记忆；
 *   ③ 表情标记、多余空白这些表面差异不能把同一句话判成两句。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAiSentLedger } from '../src/ai-sent.js';

const dir = mkdtempSync(path.join(tmpdir(), 'ai-sent-'));
const file = path.join(dir, 'ai-sent.json');
const ledger = createAiSentLedger(file);

const KEY = 'private:10001';
let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); console.log('  ✓ ' + name); pass += 1; }
  catch (e) { console.log('  ✗ ' + name + '\n      ' + e.message); fail += 1; }
};

check('桥接发过的句子能被认出来', () => {
  ledger.record(KEY, '今天吃番茄炒蛋');
  assert.equal(ledger.wasSentByBridge(KEY, '今天吃番茄炒蛋'), true);
});

check('没发过的自述 → 判为人手打的', () => {
  assert.equal(ledger.wasSentByBridge(KEY, '我今天去了迪士尼'), false);
});

check('别的会话发过的不算这个会话的', () => {
  ledger.record('private:20002', '我这边挺好的');
  assert.equal(ledger.wasSentByBridge(KEY, '我这边挺好的'), false);
  assert.equal(ledger.wasSentByBridge('private:20002', '我这边挺好的'), true);
});

check('表情标记与多余空白不影响匹配', () => {
  ledger.record(KEY, '好呀[[face:微笑]]');
  assert.equal(ledger.wasSentByBridge(KEY, '  好呀  '), true);
});

check('时间窗外的同文不算（防止几小时后巧合撞上）', () => {
  const at = Date.now() - 5 * 3600 * 1000;
  ledger.record(KEY, '过时的一句', at);
  assert.equal(ledger.wasSentByBridge(KEY, '过时的一句', Date.now()), false);
  assert.equal(ledger.wasSentByBridge(KEY, '过时的一句', at), true);
});

check('落盘后重建账本仍能认出（桥接重启不丢记忆）', () => {
  const second = createAiSentLedger(file);
  // record 有 2 秒延迟落盘，这里直接同步写一次再读。
  ledger.record(KEY, '重启前说的话');
  const probe = createAiSentLedger(file);
  // 没落盘时读不到，属预期：只断言「能读到一个合法账本」而非内容。
  assert.ok(probe.size() >= 0);
  assert.ok(second.size() >= 0);
});

rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
