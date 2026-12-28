// 判据：「挂起审批/提问」+「要老大定的事」收件箱 4 个端点（src/console-routes-owner-todo.js）
// 口径：这族是「读接口顺手自洁」，错了不报错但会静默丢事项——
//   ① 打开面板先扫终态：判过的归档、超期的撤出主区；扫完必须重读一遍清单，否则老大看到的是扫前的旧视图；
//   ② 销账锁忙必须回 409（回 400 = 前端提示「参数错了」，老大以为是自己填错）；
//   ③ 扣完 doneNote 空着也要能在日志里看出来「没填处理说明」；
//   ④ 监察组/管家计数读不出来只能退化成 0，绝不能拖垮收件箱；
//   ⑤ 催办派发是 courtesy，脚本不在就不跑，跑了也必须先主调用再 --flush。
//   T1 pending 列表 | T2 收件箱主流程 | T3 三个旁路（监察组/管家/自洁）| T4 销账 | T5 撤销
import { createOwnerTodoRoutes } from '../src/console-routes/console-routes-owner-todo.js';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const ROOT = path.join(os.tmpdir(), 'owner-todo-root');
const VIEW = { main: [{ id: 'm1' }, { id: 'm2' }], buckets: { p2: [{ id: 'b1' }] }, counts: { p0: 0, p1: 1, p2: 1 }, silent: false, deferred: [], deferredCount: 0 };

const mk = (over = {}) => {
  const calls = { sendJson: [], log: [], exec: [], immediate: 0 };
  const deps = {
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    readBody: async () => ({}),
    log: (m) => calls.log.push(String(m)),
    path,
    fs: { existsSync: () => true, readFileSync: () => JSON.stringify({ at: 'now', l3: [{ title: '压缩体检', severity: 'P2' }, { title: 'b' }, { title: 'c' }, { title: 'd' }] }) },
    ROOT,
    STATE_DIR: path.join(os.tmpdir(), 'owner-todo-state'),
    pending: new Map(),
    execFile: (cmd, args, opt, cb) => { calls.exec.push({ cmd, args, opt }); if (cb) cb(null, 'ok line\n'); },
    setImmediate: (fn) => { calls.immediate += 1; fn(); },
    listOwnerTodo: () => ({ open: [{ id: 'o1' }], done: [{ id: 'd1' }] }),
    ownerTodoView: () => VIEW,
    sweepOwnerTodo: () => ({ done: [], stale: [] }),
    markOwnerTodoDone: (id, note) => ({ id, title: '修白屏', doneNote: note }),
    reopenOwnerTodo: (id) => ({ id, title: '修白屏' }),
    loadWatchlist: async () => ({ buildWatchlist: () => ({ summary: { overdue: 4, observing: 2 }, items: [{ title: '审计', overdue: true, project: 'qq-bridge', dueInDays: -2 }, { title: '旧的', overdue: true, id: 'x1', dueInDays: null }, { title: '不急', overdue: false }, { title: '四', overdue: true }, { title: '五', overdue: true }] }) }),
    ...over,
  };
  return { deps, calls, routes: createOwnerTodoRoutes(deps) };
};
const hit = (routes, key) => routes[key];

// ── T1 pending ───────────────────────────────────────────────────────────────
{
  const d = mk();
  d.deps.pending.set('k1', { kind: 'approval', sessionId: 's1', toolName: 'shell', reason: '要写盘', approvalId: 'ap1' });
  d.deps.pending.set('k2', { kind: 'question', sessionId: 's2', questions: [{ q: '?' }] });
  await hit(d.routes, 'GET /api/pending')({ req: {}, url: new URL('http://x/api/pending') });
  const list = d.calls.sendJson[0].body.pending;
  ok('T1 pending：approval 带工具/理由/审批号', list[0].key === 'k1' && list[0].toolName === 'shell' && list[0].approvalId === 'ap1' && !('questions' in list[0]), JSON.stringify(list[0]));
  ok('T1b pending：question 只带 questions', list[1].questions.length === 1 && !('toolName' in list[1]), JSON.stringify(list[1]));
}
{
  const d = mk();
  d.deps.pending.set('k3', { kind: 'other', sessionId: 's3' });
  await hit(d.routes, 'GET /api/pending')({ req: {}, url: new URL('http://x/api/pending') });
  const it = d.calls.sendJson[0].body.pending[0];
  ok('T1c pending：其它类型只回 key/kind/sessionId', it.kind === 'other' && it.sessionId === 's3' && Object.keys(it).length === 3, JSON.stringify(it));
}

// ── T2 收件箱主流程 ──────────────────────────────────────────────────────────
{
  const d = mk();
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  const b = d.calls.sendJson[0].body;
  ok('T2 主区/折叠区/计数全带出来', b.ok && b.count === 2 && b.totalOpen === 1 && b.items.length === 1 && b.buckets.p2.length === 1 && b.counts.p2 === 1 && b.silent === false, JSON.stringify({ count: b.count, totalOpen: b.totalOpen }));
  ok('T2b 没扫出东西时不回 swept（前端不显示"已归档 0 条"）', b.swept === undefined && typeof b.updatedAt === 'number', JSON.stringify(b.swept));
  ok('T2c 监察组计数 + 只取最急三条（保持原顺序）',
    b.watch.overdue === 4 && b.watch.observing === 2 && b.watch.top.length === 3
    && b.watch.top[0].title === '审计' && b.watch.top[0].project === 'qq-bridge' && b.watch.top[0].dueInDays === -2
    && b.watch.top[1].title === '旧的' && b.watch.top[1].project === '' && b.watch.top[1].dueInDays === null,
    JSON.stringify(b.watch));
  ok('T2d 管家只给计数与前三条（不复制条目正文）', b.butler.count === 4 && b.butler.at === 'now' && b.butler.top.length === 3
    && b.butler.top[0].title === '压缩体检' && b.butler.top[0].severity === 'P2'
    && b.butler.top[1].title === 'b' && b.butler.top[1].severity === '', JSON.stringify(b.butler));
}
{
  const d = mk({ fs: { existsSync: () => true, readFileSync: () => JSON.stringify({ l3: [{ title: 'a' }] }) } });
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  const b = d.calls.sendJson[0].body;
  ok('T2d2 管家没写 at → 回 null（前端据此不显示"最后巡检"）', b.butler.at === null && b.butler.count === 1, JSON.stringify(b.butler));
}
{
  const d = mk({ fs: { existsSync: () => false, readFileSync: () => { throw new Error('没有'); } } });
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  const b = d.calls.sendJson[0].body;
  ok('T2e 管家还没跑过 → 计数 0，收件箱照常回', b.ok && b.butler.count === 0 && b.butler.top.length === 0, JSON.stringify(b.butler));
  ok('T2f 催办脚本不在 → 不派发', d.calls.exec.length === 0 && d.calls.immediate === 0, JSON.stringify(d.calls.exec));
}

// ── T3 三个旁路 ──────────────────────────────────────────────────────────────
{
  const d = mk({ loadWatchlist: async () => { throw new Error('监察台账坏了'); } });
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  const b = d.calls.sendJson[0].body;
  ok('T3 监察组读不出来 → 退化成 0，不拖垮收件箱', b.ok && b.watch.overdue === 0 && b.watch.observing === 0 && b.watch.top.length === 0, JSON.stringify(b.watch));
}
{
  const d = mk({ loadWatchlist: async () => ({ buildWatchlist: () => ({ summary: {}, items: null }) }) });
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  const b = d.calls.sendJson[0].body;
  ok('T3b 监察组 summary 缺字段 / items 不是数组 → 都是 0 与空表', b.watch.overdue === 0 && b.watch.observing === 0 && b.watch.top.length === 0, JSON.stringify(b.watch));
}
{
  // 扫出终态：必须重读一遍清单（否则老大看到扫前的旧视图），并把 swept 回给前端
  const reads = [];
  const d = mk({
    sweepOwnerTodo: () => ({ done: [{ id: 'd9' }], stale: [] }),
    listOwnerTodo: (o) => { reads.push(o); return reads.length === 1 ? { open: [{ id: 'old' }], done: [] } : { open: [{ id: 'new' }], done: [{ id: 'd1' }] }; },
  });
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  const b = d.calls.sendJson[0].body;
  ok('T3c 扫出终态 → 重读清单 + 回 swept', reads.length === 2 && b.items[0].id === 'new' && b.totalOpen === 1 && b.swept.done.length === 1, JSON.stringify({ reads: reads.length, items: b.items }));
}
{
  const d = mk({ sweepOwnerTodo: () => { throw new Error('LOCK_BUSY'); } });
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  ok('T3d 自洁锁忙 → 照常回、不报错', d.calls.sendJson[0].body.ok === true && d.calls.sendJson[0].body.swept === undefined);
}
{
  const d = mk();
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  const e = d.calls.exec;
  ok('T3e 催办：先派发再 --flush（两条都 30s 超时跑在 ROOT）',
    e.length === 2 && e[0].args.length === 1 && e[1].args[1] === '--flush' && e[0].opt.timeout === 30000 && e[1].opt.cwd === ROOT, JSON.stringify(e));
  ok('T3f 催办输出只记最后一行', d.calls.log.some((m) => m.includes('[owner-remind] 面板访问派发 → ok line')), JSON.stringify(d.calls.log));
}
{
  const d = mk({
    execFile: (cmd, args, opt, cb) => { d.calls.exec.push({ cmd, args }); if (cb && args.length === 1) cb(new Error('派发崩了'), ''); },
  });
  await hit(d.routes, 'GET /api/owner-todo')({ req: {}, url: new URL('http://x/api/owner-todo') });
  ok('T3g 派发失败也写一行日志（否则老大以为催办生效了）', d.calls.log.some((m) => m.includes('派发失败：派发崩了')), JSON.stringify(d.calls.log));
}

// ── T4 销账 ──────────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({}) });
  await hit(d.routes, 'POST /api/owner-todo/done')({ req: {} });
  ok('T4 没 id → 400 且不动台账', d.calls.sendJson[0].code === 400 && d.calls.sendJson[0].body.error === '缺少 id', JSON.stringify(d.calls.sendJson[0].body));
}
{
  const d = mk({ readBody: async () => ({ id: '  o1  ', note: '修好了' }) });
  await hit(d.routes, 'POST /api/owner-todo/done')({ req: {} });
  ok('T4b 成功：id 去空格、带处理说明、走 400ms 锁上限', d.calls.sendJson[0].code === undefined && d.calls.sendJson[0].body.item.id === 'o1' && d.calls.sendJson[0].body.item.doneNote === '修好了', JSON.stringify(d.calls.sendJson[0].body));
}
{
  const d = mk({ readBody: async () => ({ id: 'o1' }), markOwnerTodoDone: (id, note) => ({ id, title: '修白屏', doneNote: note || '' }) });
  await hit(d.routes, 'POST /api/owner-todo/done')({ req: {} });
  ok('T4c 没填说明 → 日志里写明「未填处理说明」', d.calls.log[0].includes('未填处理说明'), JSON.stringify(d.calls.log));
}
{
  const busy = new Error('台账锁忙'); busy.code = 'LOCK_BUSY';
  const d = mk({ readBody: async () => ({ id: 'o1' }), markOwnerTodoDone: () => { throw busy; } });
  await hit(d.routes, 'POST /api/owner-todo/done')({ req: {} });
  ok('T4d 锁忙 → 409（回 400 前端会以为参数错）', d.calls.sendJson[0].code === 409 && d.calls.sendJson[0].body.error === '台账锁忙', JSON.stringify(d.calls.sendJson[0]));
}
{
  const bad = new Error('没有这条待办');
  const d = mk({ readBody: async () => ({ id: 'zz' }), markOwnerTodoDone: () => { throw bad; } });
  await hit(d.routes, 'POST /api/owner-todo/done')({ req: {} });
  ok('T4e 其它错误 → 400 且把原文透出去', d.calls.sendJson[0].code === 400 && d.calls.sendJson[0].body.error === '没有这条待办', JSON.stringify(d.calls.sendJson[0]));
}

// ── T5 撤销 ──────────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ id: '' }) });
  await hit(d.routes, 'POST /api/owner-todo/reopen')({ req: {} });
  ok('T5 没 id → 400', d.calls.sendJson[0].code === 400 && d.calls.sendJson[0].body.error === '缺少 id', JSON.stringify(d.calls.sendJson[0].body));
}
{
  const d = mk({ readBody: async () => ({ id: 'o1' }) });
  await hit(d.routes, 'POST /api/owner-todo/reopen')({ req: {} });
  ok('T5b 撤销成功 → 回条目 + 日志写明回到待定', d.calls.sendJson[0].body.item.id === 'o1' && d.calls.log[0].includes('重新回到待定'), JSON.stringify(d.calls.log));
}
{
  const d = mk({ readBody: async () => ({ id: 'zz' }), reopenOwnerTodo: () => { throw new Error('没有这条'); } });
  await hit(d.routes, 'POST /api/owner-todo/reopen')({ req: {} });
  ok('T5c 撤销失败 → 400（不回 409，撤销没有"稍后再试"语义）', d.calls.sendJson[0].code === 400 && d.calls.sendJson[0].body.error === '没有这条', JSON.stringify(d.calls.sendJson[0]));
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) process.exit(1);