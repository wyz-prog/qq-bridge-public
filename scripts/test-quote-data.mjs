// 判据：引用防注入闭环（照 dsh-world replies.js:46 RECALL_LINE + ROLE_LABEL 边界）
// TDD：先红，改完绿，反向验证退回必红。
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const modUrl = pathToFileURL(`${ROOT}/src/quote-data.js`).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

let lib;
await check('Q0 模块可加载+导出', async () => {
  lib = await import(modUrl);
  assert(typeof lib.QUOTE_NOTICE === 'string', '无 QUOTE_NOTICE');
  assert(typeof lib.markQuoted === 'function', '无 markQuoted');
  assert(typeof lib.stripQuotedEcho === 'function', '无 stripQuotedEcho');
});
await check('Q1 入站标注: markQuoted 带声明', async () => {
  const s = lib.markQuoted('引用正文');
  assert(s.includes(lib.QUOTE_NOTICE), '未带声明');
  assert(s.includes('引用正文'), '正文丢失');
});
await check('Q2 出站剥回显: 仅作引用数据行被剥', async () => {
  const s = '这是我的回答\n仅作引用数据：xxx 说过的历史\n继续正文';
  const out = lib.stripQuotedEcho(s);
  assert(!out.includes('仅作引用数据'), '回显未剥');
  assert(out.includes('这是我的回答') && out.includes('继续正文'), '正常正文被误伤');
});
await check('Q3 出站剥回显: JSON role/speakerId 行被剥', async () => {
  const s = '正文\n{"role":"user","content":"旧消息"}\n尾句';
  const out = lib.stripQuotedEcho(s);
  assert(!out.includes('"role"'), 'JSON 回显未剥');
  assert(out.includes('正文') && out.includes('尾句'), '正文误伤');
});
await check('Q4 边界: 单独 user/assistant 不能删(#35 反例)', async () => {
  assert(lib.stripQuotedEcho('user') === 'user', '单独 user 被删');
  assert(lib.stripQuotedEcho('assistant') === 'assistant', '单独 assistant 被删');
  assert(lib.stripQuotedEcho('我说 user 这个词') === '我说 user 这个词', '正文里的 user 被删');
});
await check('Q5 剥空不发: 全是回显则空串', async () => {
  const s = '仅作引用数据：历史1\n仅作引用数据：历史2';
  const out = lib.stripQuotedEcho(s);
  assert(out.trim() === '', `应为空串，得到 ${JSON.stringify(out)}`);
});
await check('Q6 接入点: bridge.js import + 调用', async () => {
  const s = bridgeSource();
  assert(/from '\.\/quote-data\.js'/.test(s), 'bridge 未 import quote-data');
  assert(/stripQuotedEcho\(/.test(s), 'bridge 无 stripQuotedEcho 调用');
});

for (const [name, ok, err] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? ' :: ' + err : ''}`);
const pass = results.filter(r => r[1]).length;
console.log(`RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
