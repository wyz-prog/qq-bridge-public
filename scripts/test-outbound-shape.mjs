// 判据：出站拆段（照 dsh-world replies.js shieldFencedCode + stripHostNoise + splitSegments）
// 工具标记被剥、空段不发、多段拆多条、中文正文(含群聊黑话)不误伤、代码块内标记不误剥。
// TDD：先红，改完绿，反向验证退回必红。
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const modUrl = pathToFileURL(`${ROOT}/src/outbound/outbound-shape.js`).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

let lib;
await check('O0 模块可加载+导出', async () => {
  lib = await import(modUrl);
  for (const fn of ['stripToolMarkup','splitSegments','shapeOutbound'])
    assert(typeof lib[fn] === 'function', `无 ${fn}`);
});
await check('O1 工具标记被剥', async () => {
  const s = '你好[[feel:happy]]这是正文';
  const out = lib.stripToolMarkup(s);
  assert(!out.includes('[[feel:'), '工具标记未剥');
  assert(out.includes('你好') && out.includes('这是正文'), '正文误伤');
});
await check('O2 多段拆多条(按空行)', async () => {
  const segs = lib.splitSegments('第一段\n\n第二段\n\n第三段');
  assert(segs.length === 3, `应 3 段，得到 ${segs.length}`);
  assert(segs[0] === '第一段' && segs[2] === '第三段', '分段内容错');
});
await check('O3 空段不发', async () => {
  const segs = lib.splitSegments('第一段\n\n\n\n第二段');
  assert(segs.length === 2, `应过滤空段得 2，得到 ${segs.length}`);
  assert(lib.splitSegments('   \n\n  ').length === 0, '纯空白应 0 段');
});
await check('O4 中文正文+群聊黑话不误伤', async () => {
  const s = '咕咕嘎嘎，我认，地球横着转';
  const out = lib.shapeOutbound(s);
  assert(out.length === 1 && out[0] === s, `黑话被误伤: ${JSON.stringify(out)}`);
});
await check('O5 代码块内工具标记不误剥(U+E000 遮罩)', async () => {
  const s = '看代码：\n```\n[[feel:happy]]\n```\n结束';
  const out = lib.shapeOutbound(s);
  assert(out.join('\n').includes('[[feel:happy]]'), '代码块内标记被误剥');
  assert(out.join('\n').includes('结束'), '正文丢失');
});
await check('O6 shapeOutbound 剥标记+拆段+空段不发', async () => {
  const s = '第一段[[feel:x]]\n\n第二段';
  const out = lib.shapeOutbound(s);
  assert(out.length === 2 && !out[0].includes('[[feel:'), `整形失败: ${JSON.stringify(out)}`);
});
await check('O7 接入点: bridge.js import + 调用', async () => {
  const s = bridgeSource();
  assert(/from '\.\/(?:outbound\/)?outbound-shape\.js'/.test(s), 'bridge 未 import outbound-shape');
  assert(/shapeOutbound\(/.test(s), 'bridge 无 shapeOutbound 调用');
});

for (const [name, ok, err] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? ' :: ' + err : ''}`);
const pass = results.filter(r => r[1]).length;
console.log(`RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
