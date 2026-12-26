// 判据：回合判定（照 dsh-world ecosystem/shared/turn.js askTurn 的 admit/cut/answer 语义）
// 注入的召回不算人说话；真人插入截断；同一 turn 只回一次。不替换 wake-score。
// TDD：先红，改完绿，反向验证退回必红。
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const modUrl = pathToFileURL(`${ROOT}/src/turn-gate.js`).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

let lib;
await check('G0 模块可加载+导出', async () => {
  lib = await import(modUrl);
  assert(typeof lib.createTurnGate === 'function', '无 createTurnGate');
});

await check('G1 words 被 admitted，下一 turn/end 才 answer', async () => {
  const g = lib.createTurnGate();
  g.onEvent({ type: 'user/message', id: 'w1', source: 'user' }); // 真人 words
  assert(g.admitted === true, '未 admitted');
  assert(g.answer() === null, '未到 turn/end 不应有答案');
  g.onEvent({ type: 'assistant/message', text: '回答内容' });
  const r = g.onEvent({ type: 'turn/end', reason: 'completed' });
  assert(r && r.answer === '回答内容', `答案错: ${JSON.stringify(r)}`);
});

await check('G2 注入的召回不算人说话', async () => {
  const g = lib.createTurnGate();
  g.onEvent({ type: 'user/message', id: 'inj1', source: 'recall' }); // 注入召回
  assert(g.admitted === false, '注入被误当人说话');
  g.onEvent({ type: 'user/message', id: 'w1', source: 'user' });
  assert(g.admitted === true, '真人未 admitted');
});

await check('G3 真人插入截断(cut)', async () => {
  const g = lib.createTurnGate();
  g.onEvent({ type: 'user/message', id: 'w1', source: 'user' });
  g.onEvent({ type: 'assistant/message', text: '半句' });
  const r = g.onEvent({ type: 'user/message', id: 'w2', source: 'user' }); // 真人插入
  assert(r && r.cut === true, `未截断: ${JSON.stringify(r)}`);
});

await check('G4 同一 turn 只回一次', async () => {
  const g = lib.createTurnGate();
  g.onEvent({ type: 'user/message', id: 'w1', source: 'user' });
  const r1 = g.onEvent({ type: 'turn/end', reason: 'completed' });
  const r2 = g.onEvent({ type: 'turn/end', reason: 'completed' });
  assert(r1 && r1.answer !== undefined, '第一次未回');
  assert(r2 === null, `同一 turn 回两次: ${JSON.stringify(r2)}`);
});

await check('G5 中断/失败不返回半条', async () => {
  const g = lib.createTurnGate();
  g.onEvent({ type: 'user/message', id: 'w1', source: 'user' });
  g.onEvent({ type: 'assistant/message', text: '半句', interrupted: true });
  const r = g.onEvent({ type: 'turn/end', reason: 'interrupted' });
  assert(r && r.failed === true && !r.answer, `半条被发出: ${JSON.stringify(r)}`);
});

await check('G6 接入点: bridge.js import + createTurnGate', async () => {
  const s = bridgeSource();
  assert(/from '\.\/turn-gate\.js'/.test(s), 'bridge 未 import turn-gate');
  assert(/createTurnGate\(/.test(s), 'bridge 无 createTurnGate 调用');
});

for (const [name, ok, err] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? ' :: ' + err : ''}`);
const pass = results.filter(r => r[1]).length;
console.log(`RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
