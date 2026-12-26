// 判据：会话族 6 个端点（src/console-routes-sessions.js）
// 口径：这族动的是运行态而不是文件，错了不报错但会「回滚」——
//   ① 回绑只改 sessions.json 不 saveState()：SIGTERM 收尾 saveState 会把内存旧映射写回去，回绑等于没做；
//   ② 回绑不把 sessionId 从 retiredSessions 里摘掉：下一条消息会立刻把它当退役会话再退一次；
//   ③ 退役/清扫/清理三把刀都可逆性不同：孤儿归档可逆（默认试运行），黑话清理不可逆（默认试运行），
//      apply 判据写错 = 一条 GET 就把会话删了；
//   ④ 数字参数用 Number.isFinite && >0 兜底：传 abc / -1 / 0 必须落回默认值，不能变成 NaN 传进 DSH。
//   S1 会话列表 | S2 回绑 | S3 退役 | S4 标题对账+自建会话清扫 | S5 孤儿清扫 | S6 黑话会话清理
import { createSessionsRoutes } from '../src/console-routes/console-routes-sessions.js';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const SID = 'session-12345678-1234-1234-1234-123456789012';

const mk = (over = {}) => {
  const calls = { sendJson: [], log: [], save: 0, retire: [] };
  const deps = {
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    readBody: async () => ({}),
    log: (m) => calls.log.push(String(m)),
    state: { sessions: { 'group:1': 's-old', 'private:9': 'p-old' }, retiredSessions: { 'group:1': ['s-old', SID, 's-other'] } },
    cfg: { ownerQQ: '9' },
    saveState: () => { calls.save += 1; },
    retireSession: (k) => calls.retire.push(k),
    sweepSupersededBridgeSessions: async () => ({ count: 2, archived: 2 }),
    reconcileSessionTitles: async () => ({ renamed: 1 }),
    sweepOrphanMachineSessions: async () => ({ ok: true, count: 5, archived: 5 }),
    summarizeAndPurgeSlangSessions: async () => ({ ok: true, count: 3, summarized: 3, purged: 3 }),
    ...over,
  };
  return { deps, calls, routes: createSessionsRoutes(deps) };
};
const hit = (routes, key) => routes[key];
const url = (q = '') => new URL(`http://x/api/x${q}`);

// ── S1 会话列表 ──────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'GET /api/sessions')({ req: {}, url: url() });
  const list = calls.sendJson[0].body.sessions;
  ok('S1 列表带 key/sessionId，owner 只标自己的私聊', list.length === 2
    && list[0].key === 'group:1' && list[0].sessionId === 's-old' && list[0].owner === false
    && list[1].key === 'private:9' && list[1].owner === true, JSON.stringify(list));
}
{
  const { routes, calls } = mk({ cfg: {} });
  await hit(routes, 'GET /api/sessions')({ req: {}, url: url() });
  ok('S1b ownerQQ 缺省时没有私聊被标 owner', calls.sendJson[0].body.sessions.every((s) => s.owner === false), JSON.stringify(calls.sendJson[0].body.sessions));
}

// ── S2 回绑 ──────────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ key: 'group:abc', sessionId: SID }) });
  await hit(d.routes, 'POST /api/session/bind')({ req: {} });
  ok('S2 key 不合形 → 400 且不动运行态', d.calls.sendJson[0].code === 400 && d.calls.save === 0 && d.deps.state.sessions['group:1'] === 's-old', JSON.stringify(d.calls.sendJson[0].body));
}
{
  const d = mk({ readBody: async () => ({ key: 'group:1', sessionId: 'session-x' }) });
  await hit(d.routes, 'POST /api/session/bind')({ req: {} });
  ok('S2b sessionId 不合形 → 400（key 合法也不能放过）', d.calls.sendJson[0].code === 400 && d.calls.save === 0, JSON.stringify(d.calls.sendJson[0].body));
}
{
  const d = mk({ readBody: async () => ({ key: ' group:1 ', sessionId: ` ${SID} ` }) });
  await hit(d.routes, 'POST /api/session/bind')({ req: {} });
  const b = d.calls.sendJson[0].body;
  ok('S2c 回绑成功：写内存 + saveState + 回 prev', b.ok && b.prev === 's-old' && d.deps.state.sessions['group:1'] === SID && d.calls.save === 1, JSON.stringify({ body: b, save: d.calls.save }));
  ok('S2d 回绑要把 sessionId 从退役清单里摘掉（只摘这一个）', JSON.stringify(d.deps.state.retiredSessions['group:1']) === JSON.stringify(['s-old', 's-other']), JSON.stringify(d.deps.state.retiredSessions));
}
{
  const d = mk({ readBody: async () => ({ key: 'group:7', sessionId: SID }) });
  await hit(d.routes, 'POST /api/session/bind')({ req: {} });
  ok('S2e 原来没有映射 → prev 为 null，日志写「无」', d.calls.sendJson[0].body.prev === null && d.calls.log[0].includes('无'), JSON.stringify(d.calls.log[0]));
}

// ── S3 退役 ──────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readBody: async () => ({ key: 'nope' }) });
  await hit(routes, 'POST /api/session/retire')({ req: {} });
  ok('S3 key 不合形 → 400 且不调 retireSession', calls.sendJson[0].code === 400 && calls.retire.length === 0, JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ key: 'group:1' }) });
  await hit(routes, 'POST /api/session/retire')({ req: {} });
  ok('S3b 退役成功：走 retireSession + 回 retired 原映射 + 日志写原映射', calls.retire[0] === 'group:1' && calls.sendJson[0].body.retired === 's-old' && calls.log[0].includes('下一条消息重建') && calls.log[0].includes('原 s-old'), JSON.stringify(calls.log[0]));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ key: 'group:1' }), retireSession: () => { throw new Error('DSH 不认'); } });
  await hit(routes, 'POST /api/session/retire')({ req: {} });
  ok('S3c 退役失败 → 500 且带原因', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '退役失败: DSH 不认', JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ key: 'group:8' }) });
  await hit(routes, 'POST /api/session/retire')({ req: {} });
  ok('S3d 没有映射也能退役（retired 为 null、日志写「无映射」）', calls.sendJson[0].body.retired === null && calls.retire.length === 1 && calls.log[0].includes('无映射'), JSON.stringify(calls.log[0]));
}

// ── S4 标题对账 + 自建会话清扫 ───────────────────────────────────────────────
{
  const seen = [];
  const d = mk({ sweepSupersededBridgeSessions: async (o) => { seen.push(o); return { count: 2, archived: 1 }; } });
  await hit(d.routes, 'GET /api/sessions/tidy')({ req: {}, url: url() });
  ok('S4 默认试运行：apply=false、minAgeMs 落 undefined（不是 0）、limit 50',
    seen[0].apply === false && seen[0].minAgeMs === undefined && seen[0].limit === 50, JSON.stringify(seen[0]));
  ok('S4b 试运行不写「已执行」日志、但两个动作都跑了', d.calls.log.length === 0 && d.calls.sendJson[0].body.titles.renamed === 1, JSON.stringify(d.calls.log));
}
{
  const seen = [];
  const d = mk({ sweepSupersededBridgeSessions: async (o) => { seen.push(o); return { count: 2, archived: 2 }; } });
  await hit(d.routes, 'GET /api/sessions/tidy')({ req: {}, url: url('?apply=1&minAgeMs=5000&limit=9&force=1') });
  ok('S4c apply=1 才真扫：参数透传 minAgeMs/limit', seen[0].apply === true && seen[0].minAgeMs === 5000 && seen[0].limit === 9, JSON.stringify(seen[0]));
  ok('S4d apply 且命中才写「命中/归档」日志', d.calls.log[0] === '控制台：自建会话清扫 → 命中 2 个，归档 2 个', JSON.stringify(d.calls.log));
}
{
  const seen = [];
  const d = mk({ sweepSupersededBridgeSessions: async (o) => { seen.push(o); return { count: 0, archived: 0 }; } });
  await hit(d.routes, 'GET /api/sessions/tidy')({ req: {}, url: url('?apply=1') });
  ok('S4e apply 但命中 0 条 → 不写日志（日志只记真动作）', seen[0].apply === true && d.calls.log.length === 0, JSON.stringify(d.calls.log));
}
{
  const seen = [];
  let titles = 0;
  const d = mk({
    sweepSupersededBridgeSessions: async (o) => { seen.push(o); return { count: 1, archived: 0 }; },
    reconcileSessionTitles: async (o) => { titles += 1; return o; },
  });
  await hit(d.routes, 'GET /api/sessions/tidy')({ req: {}, url: url('?titles=0&superseded=0&force=1') });
  const b = d.calls.sendJson[0].body;
  ok('S4f titles=0 / superseded=0 就各自跳过', seen.length === 0 && titles === 0 && b.superseded === null && b.titles === null, JSON.stringify(b));
}
{
  const seen = [];
  const d = mk({ reconcileSessionTitles: async (o) => { seen.push(o); return { renamed: 0 }; } });
  await hit(d.routes, 'GET /api/sessions/tidy')({ req: {}, url: url('?force=1') });
  ok('S4g force=1 才强制对账标题', seen[0].force === true, JSON.stringify(seen));
}
{
  const d = mk({ sweepSupersededBridgeSessions: async () => { throw new Error('DSH 超时'); } });
  await hit(d.routes, 'GET /api/sessions/tidy')({ req: {}, url: url() });
  ok('S4h 出错回 ok:false 而不是 500 空壳', d.calls.sendJson[0].body.ok === false && d.calls.sendJson[0].body.error === 'DSH 超时', JSON.stringify(d.calls.sendJson[0].body));
}

// ── S5 孤儿清扫 ──────────────────────────────────────────────────────────────
{
  const seen = [];
  const d = mk({ sweepOrphanMachineSessions: async (o) => { seen.push(o); return { ok: true, count: 5, archived: 0 }; } });
  await hit(d.routes, 'GET /api/sessions/sweep-orphans')({ req: {}, url: url() });
  ok('S5 默认试运行 + 默认 6 小时 / 200 条', seen[0].apply === false && seen[0].minAgeMs === 6 * 3600 * 1000 && seen[0].limit === 200, JSON.stringify(seen[0]));
  ok('S5b 试运行日志写「试运行」且不带归档数', d.calls.log[0].includes('试运行') && !d.calls.log[0].includes('归档'), JSON.stringify(d.calls.log[0]));
}
{
  const seen = [];
  const d = mk({ sweepOrphanMachineSessions: async (o) => { seen.push(o); return { ok: true, count: 5, archived: 5 }; } });
  await hit(d.routes, 'GET /api/sessions/sweep-orphans')({ req: {}, url: url('?apply=1&minAgeMs=abc&limit=-3') });
  ok('S5c 非法数字落回默认（abc/-3 不能变 NaN）', seen[0].apply === true && seen[0].minAgeMs === 6 * 3600 * 1000 && seen[0].limit === 200, JSON.stringify(seen[0]));
  ok('S5d apply 日志写「已执行」+ 归档数', d.calls.log[0].includes('已执行') && d.calls.log[0].includes('归档 5 个'), JSON.stringify(d.calls.log[0]));
}
{
  const d = mk({ sweepOrphanMachineSessions: async () => { throw new Error('sessions 目录读不了'); } });
  await hit(d.routes, 'GET /api/sessions/sweep-orphans')({ req: {}, url: url() });
  ok('S5e 出错回 ok:false', d.calls.sendJson[0].body.ok === false && d.calls.sendJson[0].body.error === 'sessions 目录读不了', JSON.stringify(d.calls.sendJson[0].body));
}

// ── S6 黑话会话清理 ──────────────────────────────────────────────────────────
{
  const seen = [];
  const d = mk({ summarizeAndPurgeSlangSessions: async (o) => { seen.push(o); return { ok: true, count: 3, summarized: 0, purged: 0 }; } });
  await hit(d.routes, 'GET /api/sessions/purge-slang-agent')({ req: {}, url: url() });
  ok('S6 默认试运行 + 2 小时 / 50 条（删除不可逆，默认必须只试运行）', seen[0].apply === false && seen[0].minAgeMs === 2 * 3600 * 1000 && seen[0].limit === 50, JSON.stringify(seen[0]));
  ok('S6b 试运行日志写「试运行」且不带已删数', d.calls.log[0].includes('试运行') && !d.calls.log[0].includes('已删'), JSON.stringify(d.calls.log[0]));
}
{
  const seen = [];
  const d = mk({ summarizeAndPurgeSlangSessions: async (o) => { seen.push(o); return { ok: true, count: 3, summarized: 3, purged: 2 }; } });
  await hit(d.routes, 'GET /api/sessions/purge-slang-agent')({ req: {}, url: url('?apply=1&minAgeMs=1000&limit=7') });
  ok('S6c apply=1 透传参数并写「先摘要后删除」+ 已删数',
    seen[0].apply === true && seen[0].minAgeMs === 1000 && seen[0].limit === 7
    && d.calls.log[0].includes('已执行（先摘要后删除）') && d.calls.log[0].includes('已删 2'), JSON.stringify(d.calls.log[0]));
}
{
  const d = mk({ summarizeAndPurgeSlangSessions: async () => { throw new Error('摘要模型挂了'); } });
  await hit(d.routes, 'GET /api/sessions/purge-slang-agent')({ req: {}, url: url() });
  ok('S6d 出错回 ok:false（绝不静默）', d.calls.sendJson[0].body.ok === false && d.calls.sendJson[0].body.error === '摘要模型挂了', JSON.stringify(d.calls.sendJson[0].body));
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) process.exit(1);