// 判据：黑话单条子资源 4 端点（src/console-routes-slang-ids.js）
// 口径：这一族全是「按 id 定位条目后改写/删除」，错法都是静默的——
//   ① 404 判据放宽 = 改不存在的 id 也回 ok，控制台以为改成功、库里没动；
//   ② PATCH 重名不拦 = 两条同 content 的黑话，注入上下文时抖；
//   ③ PATCH 只清空 content（'   '）不拦 = 空条目留在库，inject 出空串；
//   ④ status 白名单放宽 = 传个非法值把状态写脏，之后 confirm/reject 判据全乱；
//   ⑤ confirm 不拦缺含义 = 没释义的黑话被确认并注入（等于教她瞎用）；
//   ⑥ sources 不截断 = 单条黑话挂几十条来源，注入预算被一条吃光；
//   ⑦ route 返回值：未命中必须 false，写成 undefined/true 会把后面的端点吞掉。
//   A PATCH | B confirm | C reject | D DELETE | E 路由命中/未命中
import { createSlangIdRoutes } from '../src/console-routes/console-routes-slang-ids.js';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const SLANG_STATUS = { CANDIDATE: 'candidate', CONFIRMED: 'confirmed', REJECTED: 'rejected' };

const mk = (body = {}, seed) => {
  const calls = { sendJson: [], log: [], save: 0 };
  let entries = seed || [
    { id: 's1', content: '绝绝子', status: 'confirmed', meaning: '很厉害', usage: '', sources: [] },
    { id: 's2', content: 'yyds', status: 'candidate', meaning: '' },
    { id: 's3', content: '躺平', status: 'candidate', meaning: '' },
  ];
  const slangState = { get entries() { return entries; }, set entries(v) { entries = v; } };
  const deps = {
    sendJson: (b, code) => calls.sendJson.push({ body: b, code }),
    readBody: async () => body,
    log: (m) => calls.log.push(String(m)),
    SLANG_STATUS,
    saveSlangStore: () => { calls.save += 1; },
    slangState,
  };
  const route = createSlangIdRoutes(deps);
  const hit = (method, path) => route({ req: { method }, url: new URL('http://x' + path) });
  return { calls, route, hit, get entries() { return entries; }, deps };
};
const last = (c) => c.sendJson[c.sendJson.length - 1] || {};

console.log('A PATCH /api/slang/:id');
{
  const m = mk({ meaning: ' 很棒 ' });
  const r = await m.hit('PATCH', '/api/slang/s1');
  const e = m.entries.find((x) => x.id === 's1');
  ok('A1 命中返回 true 并改 meaning（trim）', r === true && e.meaning === '很棒', JSON.stringify(e));
  ok('A2 updatedAt 刷新 + save 一次 + 回 ok', /^\d{4}-/.test(e.updatedAt || '') && m.calls.save === 1 && last(m.calls).body.ok === true);
  ok('A3 日志带条目内容', m.calls.log.some((l) => l.includes('更新黑话「绝绝子」')), m.calls.log.join('|'));
  ok('A4 未传的字段不动（usage 仍是空串）', e.usage === '');
}
{
  const m = mk({ meaning: 'x' });
  const r = await m.hit('PATCH', '/api/slang/nope');
  ok('A5 未知 id → 404「黑话不存在」且不落盘', r === true && last(m.calls).code === 404 && last(m.calls).body.error === '黑话不存在' && m.calls.save === 0);
}
{
  const m = mk({ content: '绝绝子' });
  const r = await m.hit('PATCH', '/api/slang/s2');
  ok('A6 改成与别人重名 → 400 且库里没变', r === true && last(m.calls).code === 400 && /已存在/.test(last(m.calls).body.error) && m.entries.find((x) => x.id === 's2').content === 'yyds' && m.calls.save === 0);
}
{
  const m = mk({ content: '   ' });
  const r = await m.hit('PATCH', '/api/slang/s2');
  ok('A7 content 只有空格 → 400「不能为空」，库内容原样', r === true && last(m.calls).code === 400 && last(m.calls).body.error === '黑话内容不能为空' && m.entries.find((x) => x.id === 's2').content === 'yyds' && m.calls.save === 0);
}
{
  const m = mk({ status: 'whatever' });
  await m.hit('PATCH', '/api/slang/s1');
  ok('A8 status 不在白名单 → 原样保留（不被写脏）', m.entries.find((x) => x.id === 's1').status === 'confirmed');
}
{
  const m = mk({ status: 'rejected' });
  await m.hit('PATCH', '/api/slang/s1');
  ok('A9 status 白名单内 → 生效', m.entries.find((x) => x.id === 's1').status === 'rejected');
}
{
  const m = mk({ sources: Array.from({ length: 14 }, (_, i) => `s${i}`).concat(['', null]) });
  await m.hit('PATCH', '/api/slang/s1');
  const src = m.entries.find((x) => x.id === 's1').sources;
  ok('A10 sources 取前 10 且丢掉空值', src.length === 10 && src[0] === 's0', JSON.stringify(src));
}
{
  const m = mk({ sources: 'not-an-array' });
  await m.hit('PATCH', '/api/slang/s1');
  ok('A11 sources 非数组 → 落空数组（不是字符串劈开）', Array.isArray(m.entries.find((x) => x.id === 's1').sources) && m.entries.find((x) => x.id === 's1').sources.length === 0);
}
{
  const m = mk({ usage: '这么用' });
  await m.hit('PATCH', '/api/slang/s1');
  const e = m.entries.find((x) => x.id === 's1');
  ok('A12 只改 usage：meaning 保留原值', e.meaning === '很厉害' && e.usage === '这么用');
}
{
  const m = mk({ content: null });
  await m.hit('PATCH', '/api/slang/s2');
  ok('A13 content 显式 null → 等同清空 → 400，库不动', last(m.calls).code === 400 && m.entries.find((x) => x.id === 's2').content === 'yyds' && m.calls.save === 0);
}
{
  const m = mk({ meaning: null });
  await m.hit('PATCH', '/api/slang/s1');
  ok('A14 meaning 显式 null → 写成空串（不是字符串 "null"）', m.entries.find((x) => x.id === 's1').meaning === '' && m.calls.save === 1);
}

console.log('B POST /api/slang/:id/confirm');
{
  const m = mk({ meaning: ' 永远的神 ' });
  const r = await m.hit('POST', '/api/slang/s2/confirm');
  const e = m.entries.find((x) => x.id === 's2');
  ok('B1 命中返回 true、置 confirmed、写 meaning(trim)、save 一次', r === true && e.status === 'confirmed' && e.meaning === '永远的神' && m.calls.save === 1);
  ok('B2 日志带「确认黑话」', m.calls.log.some((l) => l.includes('确认黑话「yyds」')), m.calls.log.join('|'));
}
{
  const m = mk({ usage: 'u', example: 'ex', risk: 'r', sources: ['a', 'b'] });
  await m.hit('POST', '/api/slang/s2/confirm');
  const e = m.entries.find((x) => x.id === 's2');
  ok('B3 confirm 缺含义 → 400「请先填写含义再确认」且状态不动', last(m.calls).code === 400 && /请先填写含义/.test(last(m.calls).body.error) && e.status === 'candidate' && m.calls.save === 0, JSON.stringify(e));
  ok('B4 400 前已并入的 usage/example/sources 不回滚（与原文一致）', e.usage === 'u' && e.example === 'ex' && e.sources.length === 2);
}
{
  const m = mk({ meaning: '   ' });
  const r = await m.hit('POST', '/api/slang/s3/confirm');
  ok('B5 meaning 只有空格 → 仍算缺含义 400', r === true && last(m.calls).code === 400 && m.entries.find((x) => x.id === 's3').status === 'candidate');
}
{
  const m = mk({ meaning: 'x' });
  const r = await m.hit('POST', '/api/slang/nope/confirm');
  ok('B6 未知 id → 404 且不落盘', r === true && last(m.calls).code === 404 && m.calls.save === 0);
}
{
  // 首条（idx 0）：idx<0 写成 <=0 时这里会误判 404 —— 这条专杀那个变异
  const m = mk({ usage: 'first' });
  const r = await m.hit('POST', '/api/slang/s1/confirm');
  ok('B7 命中的是库里的第 0 条 → 正常确认（不是 404）', r === true && last(m.calls).body.ok === true && m.entries[0].status === 'confirmed' && m.entries[0].usage === 'first', JSON.stringify(last(m.calls)));
}
{
  const m = mk({ meaning: null });
  const r = await m.hit('POST', '/api/slang/s3/confirm');
  ok('B8 meaning 显式 null → 仍算缺含义 400', r === true && last(m.calls).code === 400 && m.entries.find((x) => x.id === 's3').status === 'candidate');
}

console.log('C POST /api/slang/:id/reject');
{
  const m = mk();
  const r = await m.hit('POST', '/api/slang/s3/reject');
  const e = m.entries.find((x) => x.id === 's3');
  ok('C1 命中返回 true、置 rejected、save 一次', r === true && e.status === 'rejected' && m.calls.save === 1);
  ok('C2 日志带「拒绝黑话」', m.calls.log.some((l) => l.includes('拒绝黑话「躺平」')));
}
{
  const m = mk({ meaning: '不该写进来' });
  await m.hit('POST', '/api/slang/s3/reject');
  ok('C3 reject 不读 body（meaning 不被写）', m.entries.find((x) => x.id === 's3').meaning === '');
}
{
  const m = mk();
  const r = await m.hit('POST', '/api/slang/nope/reject');
  ok('C4 未知 id → 404 且不落盘', r === true && last(m.calls).code === 404 && m.calls.save === 0);
}
{
  const m = mk();
  const r = await m.hit('POST', '/api/slang/s1/reject');
  ok('C5 拒绝第 0 条 → 正常置 rejected（不是 404）', r === true && m.entries[0].status === 'rejected' && m.calls.save === 1);
}

console.log('D DELETE /api/slang/:id');
{
  const m = mk();
  const before = m.entries.length;
  const r = await m.hit('DELETE', '/api/slang/s1');
  ok('D1 命中返回 true、条目真被删、回 removed', r === true && m.entries.length === before - 1 && !m.entries.some((x) => x.id === 's1') && last(m.calls).body.removed.content === '绝绝子');
  ok('D2 save 一次 + 日志带「删除黑话」', m.calls.save === 1 && m.calls.log.some((l) => l.includes('删除黑话「绝绝子」')));
}
{
  const m = mk();
  const before = m.entries.length;
  const r = await m.hit('DELETE', '/api/slang/nope');
  ok('D3 未知 id → 404 且一条不少', r === true && last(m.calls).code === 404 && m.entries.length === before && m.calls.save === 0);
}
{
  const m = mk();
  const r = await m.hit('DELETE', '/api/slang/s1/confirm');
  ok('D4 DELETE 带子路径 → 未命中（不删）', r === false && m.entries.some((x) => x.id === 's1'));
}

console.log('E 路由命中/未命中');
{
  const m = mk();
  ok('E1 GET /api/slang/s1 → false（这族只认 PATCH/POST/DELETE）', (await m.hit('GET', '/api/slang/s1')) === false);
  ok('E2 POST /api/slang/s1（无子路径）→ false', (await m.hit('POST', '/api/slang/s1')) === false);
  ok('E3 PATCH 带子路径 → false', (await m.hit('PATCH', '/api/slang/s1/confirm')) === false);
  ok('E4 /reject/extra 三段 → false（正则不匹配）', (await m.hit('POST', '/api/slang/s1/reject/extra')) === false);
  ok('E5 别的前缀（/api/other/s1）→ false', (await m.hit('PATCH', '/api/other/s1')) === false);
  ok('E6 POST /api/slang/batch-reject（管理族的老路径）→ false，不被抢', (await m.hit('POST', '/api/slang/batch-reject')) === false && m.calls.save === 0);
  ok('E7 全程未命中不落盘、不写日志', m.calls.save === 0 && m.calls.log.length === 0);
}
{
  const m = mk({ meaning: 'm' });
  const r = await m.hit('PATCH', '/api/slang/s1?x=1');
  ok('E8 带 query 仍命中（前奏只取 pathname）', r === true);
}

console.log(`\n${fails.length ? '✗' : '✓'} slang-id-routes：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { for (const f of fails) console.log('  失败: ' + f); process.exit(1); }