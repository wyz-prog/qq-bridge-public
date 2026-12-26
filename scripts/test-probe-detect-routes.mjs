// 判据：POST /api/console/probe-detect（src/console-routes-probe-detect.js）
// 口径：只读回放三个判定器，绝不落账；判定器抛错包成 __error 事件（不能让探测口自己 500）。
//   P1 非 POST → 不处理（交给别处）
//   P2 缺 text（含纯空格）→ 400，且不调判定器
//   P3 正常 → ok:true 且 abandon/farewell/events 原样透传，pid/uptimeSec 存在
//   P4 detectEmotionEvents 抛错 → 仍 ok:true，events=[{type:'__error'}]，cause 被截到 160
//   P5 readBody 抛错 → 500
//   P6 sender 缺省为「老大」，isOwner 缺省 true
import { createProbeDetectRoutes } from '../src/console-routes/console-routes-probe-detect.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const mk = (over = {}) => {
  const calls = { detectAbandon: [], detectFarewell: [], detectEmotionEvents: [], sendJson: [] };
  const deps = {
    readBody: async () => ({ text: ' 算了  ' }),
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    detectAbandon: (q) => { calls.detectAbandon.push(q); return { kind: 'soft' }; },
    detectFarewell: (q) => { calls.detectFarewell.push(q); return { kind: 'closing' }; },
    detectEmotionEvents: (q, o) => { calls.detectEmotionEvents.push({ q, o }); return [{ type: 'hurt_owner', cause: 'c', extra: 'drop' }]; },
    ...over,
  };
  return { deps, calls, routes: createProbeDetectRoutes(deps) };
};
const hit = (routes) => routes['POST /api/console/probe-detect'];

{
  const { routes, calls } = mk();
  await hit(routes)({ req: { method: 'GET' } });
  ok('P1 非 POST 不处理', calls.sendJson.length === 0);
}
{
  const { routes, calls } = mk({ readBody: async () => ({ text: '   ' }) });
  await hit(routes)({ req: { method: 'POST' } });
  ok('P2 空 text → 400', calls.sendJson.length === 1 && calls.sendJson[0].code === 400 && calls.detectAbandon.length === 0);
}
{
  const { routes, calls } = mk();
  await hit(routes)({ req: { method: 'POST' } });
  const r = calls.sendJson[0];
  ok('P3 正常透传', r.body.ok === true && r.body.text === '算了'
    && r.body.abandon.kind === 'soft' && r.body.farewell.kind === 'closing'
    && r.body.events.length === 1 && r.body.events[0].type === 'hurt_owner'
    && r.body.events[0].extra === undefined, JSON.stringify(r.body));
  ok('P3b pid/uptimeSec 是数字', typeof r.body.pid === 'number' && typeof r.body.uptimeSec === 'number');
}
{
  const { routes, calls } = mk({ detectEmotionEvents: () => { throw new Error('x'.repeat(400)); } });
  await hit(routes)({ req: { method: 'POST' } });
  const r = calls.sendJson[0];
  // 精确到「只留 message、丢掉 Error 前缀、截 160」：只判长度的话 `&&`/`||` 互换后 String(error) 也是 160。
  ok('P4 判定器抛错 → __error 且截断', r.body.ok === true && r.body.events[0].type === '__error' && r.body.events[0].cause === 'x'.repeat(160), JSON.stringify(r.body.events[0]).slice(0, 60));
}
{
  const { routes, calls } = mk({ readBody: async () => { throw new Error('boom'); } });
  await hit(routes)({ req: { method: 'POST' } });
  ok('P5 readBody 抛错 → 500 且 error 只留 message', calls.sendJson.length === 1 && calls.sendJson[0].code === 500 && calls.sendJson[0].body.ok === false && calls.sendJson[0].body.error === 'boom', JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ text: '嗯' }) });
  await hit(routes)({ req: { method: 'POST' } });
  const o = calls.detectEmotionEvents[0].o;
  ok('P6 默认 sender/isOwner', o.sender === '老大' && o.isOwner === true);
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) process.exit(1);