// 判据：coverageScore 补正文命中加权 + coverageMatch 行号定位（照 memoryMatch.js）
// TDD：先红，改完绿，反向验证退回必红。
import { pathToFileURL } from 'node:url';

const modUrl = pathToFileURL('D:/qq-bridge/src/guide-lib.js').href;
const lib = await import(modUrl);
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

await check('C1 coverageScore 已导出', () => {
  assert(typeof lib.coverageScore === 'function', 'coverageScore 未导出');
});

await check('C2 正文命中能提升分数（原只看标题时为 0）', () => {
  const guide = { title: '无关标题', tags: [], intent: '', body: '冰川地貌与峡湾形成' };
  const s = lib.coverageScore(guide, '峡湾');
  assert(s > 0, `正文命中分数为 ${s}`);
});

await check('C3 正文命中优先于仅标题命中', () => {
  const titleOnly = { title: '峡湾', tags: [], intent: '', body: '无关正文' };
  const bodyHit = { title: '无关标题', tags: [], intent: '', body: '峡湾' };
  const ts = lib.coverageScore(titleOnly, '峡湾');
  const bs = lib.coverageScore(bodyHit, '峡湾');
  assert(bs > ts, `正文 ${bs} 未高于标题 ${ts}`);
});

await check('C4 coverageMatch 导出并返回 score/line/section', () => {
  assert(typeof lib.coverageMatch === 'function', 'coverageMatch 未导出');
  const guide = { title: '地貌手册', tags: [], intent: '', body: '第一行说明\n第二行背景\n峡湾是冰川侵蚀形成的' };
  const m = lib.coverageMatch(guide, '峡湾');
  assert(m && typeof m.score === 'number', '未返回 score');
  assert(m.line === 3, `行号错误：${m.line}`);
  assert(typeof m.section === 'string', '未返回 section');
});

await check('C5 兼容旧调用：不传 opts 且不崩', () => {
  const guide = { title: 'A', tags: ['b'], intent: 'c', body: '' };
  const s = lib.coverageScore(guide, 'a');
  assert(typeof s === 'number' && Number.isFinite(s), `返回值异常：${s}`);
});

await check('C6 缺字段的 guide 不崩', () => {
  const s = lib.coverageScore({}, '测试');
  assert(typeof s === 'number' && Number.isFinite(s), `返回值异常：${s}`);
  const m = lib.coverageMatch({}, '测试');
  assert(m && typeof m.score === 'number', 'coverageMatch 崩了');
});

let pass = 0;
for (const [name, ok, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '  :: ' + err : ''}`);
  if (ok) pass += 1;
}
console.log(`\n${pass}/${results.length} PASS`);
if (pass !== results.length) process.exitCode = 1;
