// 独立覆盖率直测：src/console-routes/console-routes-library.js
// 真 import 被测模块、真跑路由；桩只出现在上游依赖 / fs / 时间 / 发送通道边界。
// 不读真实 state、不联网、不起外部 MCP；临时目录全部 mkdtemp。本文件直接调 handler，不建 http server。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLibraryRoutes } from '../src/console-routes/console-routes-library.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const getReq = (headers = {}) => ({ method: 'GET', headers });
const postReq = (payload, headers = {}) => ({ method: 'POST', headers });

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-lib-root-'));
const mk = (over = {}) => {
  const calls = { sendJson: [], log: [], exec: [], spawn: [], touch: 0 };
  const deps = {
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    readBody: async () => ({}),
    log: (m) => calls.log.push(String(m)),
    path,
    spawn: (cmd, args, opt) => { calls.spawn.push({ cmd, args, opt }); return { unref() {} }; },
    execFileSync: (cmd, args, opt) => { calls.exec.push({ cmd, args, opt }); return Buffer.from(''); },
    ROOT: tmpRoot,
    STATE_DIR: path.join(tmpRoot, 'state'),
    DAILY_BRIEF_FILE: path.join(tmpRoot, 'brief.json'),
    CREDIT_SNAPSHOT_FILE: path.join(tmpRoot, 'snap.json'),
    TOKEN_USAGE_FILE: path.join(tmpRoot, 'usage.jsonl'),
    KB_GATE_SCRIPT: path.join(tmpRoot, 'kb-gate.mjs'),
    readJsonSafe: () => null,
    loadLibraryIndex: async () => ({ buildLibrary: async () => ({ ok: true, lib: 1 }) }),
    parseCreditTable: () => [{ platform: 'x' }],
    applyYesterday: () => {},
    snapshotOf: () => ({ at: 1 }),
    atomicWriteJson: () => {},
    getRaccoonUsage: async () => ({}),
    mergeUsage: () => {},
    readDayUsage: () => ({}),
    mergeLocalUsage: () => {},
    bjDay: () => '2026-12-13',
    getGuardian: async () => ({ advice: 'ok' }),
    dailyBriefRebuildAt: 0,
    touchDailyBriefRebuildAt: () => { calls.touch += 1; },
    loadKbFollowup: async () => ({ REPORT_FILE: path.join(tmpRoot, 'report.json'), buildReport: async () => ({ ok: true, fresh: 1 }), saveReport: () => {} }),
    loadLibraryFollowups: async () => ({
      addManual: async () => ({ ok: true, item: { id: 'a1' } }),
      removeManual: async () => ({ ok: true }),
      setDismissed: async (k, v) => ({ ok: true, key: k, dismissed: v }),
    }),
    loadWatchlist: async () => ({ buildWatchlist: () => ({ ok: true, items: [] }) }),
    loadRedundancyScan: async () => ({ buildSnapshot: () => ({ generatedAt: 1 }), setMark: () => ({ ok: true, item: { status: 'keep' } }) }),
    ...over,
  };
  return { deps, calls, routes: createLibraryRoutes(deps) };
};
const hit = (routes, key) => routes[key];

// ── H0 kb-followup ────────────────────────────────────────────────────────────
const REPORT = path.join(tmpRoot, 'report.json');
fs.writeFileSync(REPORT, JSON.stringify({ ok: true, cached: 'file' }), 'utf8');
{
  const built = [];
  const { routes, calls } = mk({
    loadKbFollowup: async () => ({ REPORT_FILE: REPORT, buildReport: async (o) => { built.push(o); return { ok: true, fresh: 1 }; }, saveReport: () => {} }),
  });
  await hit(routes, 'GET /api/console/kb-followup')({ req: getReq(), url: new URL('http://x/api/console/kb-followup') });
  ok('H0 命中缓存就不重算', built.length === 0 && calls.sendJson[0].body.cached === true && calls.sendJson[0].body.ok === true, JSON.stringify(calls.sendJson[0]?.body));
}
{
  const built = []; let saved = 0;
  const { routes, calls } = mk({
    loadKbFollowup: async () => ({ REPORT_FILE: REPORT, buildReport: async (o) => { built.push(o); return { ok: true, fresh: 2 }; }, saveReport: () => { saved += 1; } }),
  });
  await hit(routes, 'GET /api/console/kb-followup')({ req: getReq(), url: new URL('http://x/api/console/kb-followup?refresh=1') });
  ok('H0b refresh=1 强制重算且不落盘', built.length === 1 && built[0].doRun === false && saved === 0 && calls.sendJson[0].body.cached === false && calls.sendJson[0].body.fresh === 2, JSON.stringify(calls.sendJson[0]?.body));
}
{
  const saved = [];
  const { routes, calls } = mk({
    readJsonSafe: () => null,
    loadKbFollowup: async () => ({ REPORT_FILE: path.join(tmpRoot, 'no-such-report.json'), buildReport: async () => ({ ok: true, fresh: 3 }), saveReport: (r) => saved.push(r) }),
  });
  await hit(routes, 'GET /api/console/kb-followup')({ req: getReq(), url: new URL('http://x/api/console/kb-followup') });
  ok('H0c 无缓存时重算并落盘', saved.length === 1 && saved[0].fresh === 3 && calls.sendJson[0].body.cached === false, JSON.stringify(calls.sendJson[0]?.body));
}
{
  const { routes, calls } = mk({ loadKbFollowup: async () => { throw new Error('脚本炸了'); } });
  await hit(routes, 'GET /api/console/kb-followup')({ req: getReq(), url: new URL('http://x/api/console/kb-followup') });
  ok('H0d 异常 500 且带前缀', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '资料跟进体检失败：脚本炸了', JSON.stringify(calls.sendJson[0]));
}

// ── H1 library 索引 ───────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ loadLibraryIndex: async () => ({ buildLibrary: async () => ({ ok: true, books: 9 }) }) });
  await hit(routes, 'GET /api/library')({ req: getReq() });
  ok('H1 索引透传', calls.sendJson[0].body.books === 9 && calls.sendJson[0].code === undefined, JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ loadLibraryIndex: async () => { throw new Error('索引坏了'); } });
  await hit(routes, 'GET /api/library')({ req: getReq() });
  ok('H1b 异常 500', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '图书馆索引读取失败：索引坏了', JSON.stringify(calls.sendJson[0]));
}

// ── H1T 项目树 ────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({
    loadLibraryIndex: async () => ({ buildTree: () => ({ projects: [{ id: 'p1' }] }) }),
  });
  await hit(routes, 'GET /api/library/tree')({ req: getReq() });
  ok('H1T 项目树透传', calls.sendJson[0].body.projects.length === 1 && calls.sendJson[0].code === undefined, JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ loadLibraryIndex: async () => ({ buildLibrary: async () => ({}) }) });
  await hit(routes, 'GET /api/library/tree')({ req: getReq() });
  ok('H1Tb 旧版索引无 buildTree → 501', calls.sendJson[0].code === 501 && calls.sendJson[0].body.error === 'library-index 里还没有 buildTree（脚本未更新或加载到了旧版本）', JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ loadLibraryIndex: async () => { throw new Error('索引树炸了'); } });
  await hit(routes, 'GET /api/library/tree')({ req: getReq() });
  ok('H1Tc 项目树异常 500', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '图书馆项目树读取失败：索引树炸了', JSON.stringify(calls.sendJson[0]));
}

// ── H2 待跟进 ─────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'POST /api/library/followups')({ req: postReq({ action: 'remove', id: 'x' }, { 'x-agent-token': 't' }) });
  ok('H2 agent 只能 add', calls.sendJson[0].code === 403 && calls.sendJson[0].body.error.includes('只开放登记'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'add', project: 'p', title: 't' }),
    loadLibraryFollowups: async () => ({ addManual: async (o) => ({ ok: true, item: { id: 'a1', title: o.title }, duplicated: false }) }),
  });
  await hit(routes, 'POST /api/library/followups')({ req: postReq({}, { 'x-agent-token': 't' }) });
  const r = calls.sendJson[0];
  ok('H2b add → 200 + item + 日志', r.code === 200 && r.body.item.id === 'a1' && r.body.duplicated === false && calls.log[0].includes('手动登记'), calls.log[0]);
}
{
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'add', title: 't' }),
    loadLibraryFollowups: async () => ({ addManual: async () => ({ ok: false, error: '重复了' }) }),
  });
  await hit(routes, 'POST /api/library/followups')({ req: postReq({}) });
  ok('H2c add 失败 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error === '重复了', JSON.stringify(calls.sendJson[0].body));
}
{
  const seen = [];
  const { routes } = mk({
    readBody: async () => ({ action: 'done', key: 'k1' }),
    loadLibraryFollowups: async () => ({ setDismissed: async (k, v) => { seen.push([k, v]); return { ok: true, key: k, dismissed: v }; } }),
  });
  await hit(routes, 'POST /api/library/followups')({ req: postReq({}) });
  ok('H2d done → setDismissed(key,true)', seen.length === 1 && seen[0][0] === 'k1' && seen[0][1] === true, JSON.stringify(seen));
}
{
  const mkD = (action) => mk({
    readBody: async () => ({ action, key: 'k2' }),
    loadLibraryFollowups: async () => ({ setDismissed: async (k, v) => ({ ok: true, key: k, dismissed: v }) }),
  });
  const d = mkD('done'); await hit(d.routes, 'POST /api/library/followups')({ req: postReq({}) });
  const u = mkD('undone'); await hit(u.routes, 'POST /api/library/followups')({ req: postReq({}) });
  ok('H2e done/undone 日志文案相反', d.calls.log[0].includes('已处理') && u.calls.log[0].includes('恢复跟进') && !u.calls.log[0].includes('已处理'), `${d.calls.log[0]} | ${u.calls.log[0]}`);
}
{
  const { routes, calls } = mk({ readBody: async () => ({ action: 'nope' }) });
  await hit(routes, 'POST /api/library/followups')({ req: postReq({}) });
  ok('H2f 未知 action 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('未知 action'), JSON.stringify(calls.sendJson[0].body));
}
{
  const seen = [];
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'remove', id: 'r9' }),
    loadLibraryFollowups: async () => ({ removeManual: async (id) => { seen.push(id); return { ok: true }; } }),
  });
  await hit(routes, 'POST /api/library/followups')({ req: postReq({}) });
  ok('H2g remove → 200 + 日志', seen[0] === 'r9' && calls.sendJson[0].code === 200 && calls.sendJson[0].body.ok === true && calls.log[0].includes('已删除'), JSON.stringify(calls.log[0]));
}
{
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'remove', id: 'r10' }),
    loadLibraryFollowups: async () => ({ removeManual: async () => ({ ok: false, error: '条目不存在' }) }),
  });
  await hit(routes, 'POST /api/library/followups')({ req: postReq({}) });
  ok('H2h remove 失败 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error === '条目不存在', JSON.stringify(calls.sendJson[0]));
}
{
  const e = new Error('写盘失败'); e.statusCode = 409;
  const { routes, calls } = mk({ readBody: async () => ({ action: 'add' }), loadLibraryFollowups: async () => ({ addManual: async () => { throw e; } }) });
  await hit(routes, 'POST /api/library/followups')({ req: postReq({}) });
  ok('H2i 异常带 statusCode', calls.sendJson[0].code === 409 && calls.sendJson[0].body.error === '待跟进写入失败：写盘失败', JSON.stringify(calls.sendJson[0]));
}

// ── H3 监察组读 ──────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ loadWatchlist: async () => ({ buildWatchlist: () => ({ items: [1, 2] }) }) });
  await hit(routes, 'GET /api/watchlist')({ req: getReq() });
  ok('H3 GET 透传', calls.sendJson[0].body.items.length === 2, JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ loadWatchlist: async () => { throw new Error('磁盘炸了'); } });
  await hit(routes, 'GET /api/watchlist')({ req: getReq() });
  ok('H3b 监察组读失败取 message', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '监察组读取失败：磁盘炸了', JSON.stringify(calls.sendJson[0]));
}

// ── H4 监察组写 ───────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'POST /api/watchlist')({ req: postReq({ action: 'add' }, { 'x-agent-token': 't' }) });
  ok('H4b POST 挡 agent', calls.sendJson[0].code === 403 && calls.sendJson[0].body.error.includes('只对控制台开放'), JSON.stringify(calls.sendJson[0].body));
}
{
  const seen = [];
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'verdict', id: 'i1', verdict: 'bad', note: 'n' }),
    loadWatchlist: async () => ({ setVerdict: async (...a) => { seen.push(a); return { ok: true }; } }),
  });
  await hit(routes, 'POST /api/watchlist')({ req: postReq({}) });
  ok('H4c verdict 透传三参 + 200', seen[0].join('|') === 'i1|bad|n' && calls.sendJson[0].code === 200 && calls.sendJson[0].body.ok === true, JSON.stringify(seen));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ action: 'zzz' }) });
  await hit(routes, 'POST /api/watchlist')({ req: postReq({}) });
  ok('H4d 未知 action 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('未知 action'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => ({ action: 'add' }), loadWatchlist: async () => { throw new Error('写盘炸了'); } });
  await hit(routes, 'POST /api/watchlist')({ req: postReq({}) });
  ok('H4e 监察组写失败取 message', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '监察组写入失败：写盘炸了', JSON.stringify(calls.sendJson[0]));
}
{
  const seen = [];
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'add', item: { title: '盯一眼' } }),
    loadWatchlist: async () => ({ addItem: (it) => { seen.push(['add', it]); return { ok: true }; } }),
  });
  await hit(routes, 'POST /api/watchlist')({ req: postReq({}) });
  ok('H4f add 透传条目 + 200', seen[0][0] === 'add' && seen[0][1].title === '盯一眼' && calls.sendJson[0].code === 200, JSON.stringify(seen));
}
{
  const seen = [];
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'reopen', id: 'i2' }),
    loadWatchlist: async () => ({ reopen: (id) => { seen.push(['reopen', id]); return { ok: true }; } }),
  });
  await hit(routes, 'POST /api/watchlist')({ req: postReq({}) });
  ok('H4g reopen 透传 id + 200', seen[0].join('|') === 'reopen|i2' && calls.sendJson[0].code === 200, JSON.stringify(seen));
}
{
  const seen = [];
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'remove', id: 'i3' }),
    loadWatchlist: async () => ({ removeItem: (id) => { seen.push(['remove', id]); return { ok: true }; } }),
  });
  await hit(routes, 'POST /api/watchlist')({ req: postReq({}) });
  ok('H4h removeItem 透传 id + 200', seen[0].join('|') === 'remove|i3' && calls.sendJson[0].code === 200, JSON.stringify(seen));
}

// ── H5 冗余清单读 ─────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ loadRedundancyScan: async () => ({ buildSnapshot: () => ({ generatedAt: 0 }) }) });
  await hit(routes, 'GET /api/redundancy')({ req: getReq() });
  ok('H5 没扫过 404 且给命令', calls.sendJson[0].code === 404 && calls.sendJson[0].body.hint === 'node scripts/redundancy-scan.mjs', JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ loadRedundancyScan: async () => ({ buildSnapshot: () => ({ generatedAt: 5, items: [] }) }) });
  await hit(routes, 'GET /api/redundancy')({ req: getReq() });
  ok('H5b 有快照透传', calls.sendJson[0].body.generatedAt === 5, JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ loadRedundancyScan: async () => { throw new Error('扫描炸了'); } });
  await hit(routes, 'GET /api/redundancy')({ req: getReq() });
  ok('H5c 冗余读失败取 message', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '冗余清单读取失败：扫描炸了', JSON.stringify(calls.sendJson[0]));
}

// ── H6 冗余清单写 ─────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'POST /api/redundancy')({ req: postReq({ action: 'scan' }, { 'x-agent-token': 't' }) });
  ok('H6c POST 挡 agent', calls.sendJson[0].code === 403, JSON.stringify(calls.sendJson[0].body));
}
{
  // L187 守卫（2026-12-20 并行会话加的）：ROOT 下没有 scripts/redundancy-scan.mjs 时
  // 直接 503 且不起子进程 —— 干净检出/测试沙箱里本来就没有这个脚本。
  const { routes, calls } = mk({ readBody: async () => ({ action: 'scan' }) });
  await hit(routes, 'POST /api/redundancy')({ req: postReq({}) });
  ok('H6d0 没脚本时 503 且不起子进程',
    calls.spawn.length === 0 && calls.sendJson[0].code === 503 && String(calls.sendJson[0].body.error).includes('redundancy-scan'),
    JSON.stringify(calls.sendJson[0]?.body));
}
{
  // 脚本在的情况下才走 spawn：只起子进程，detached + stdio ignore，并立刻回 started。
  fs.mkdirSync(path.join(tmpRoot, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, 'scripts', 'redundancy-scan.mjs'), '// stub for spawn path\n', 'utf8');
  const { routes, calls } = mk({ readBody: async () => ({ action: 'scan' }) });
  await hit(routes, 'POST /api/redundancy')({ req: postReq({}) });
  const s = calls.spawn[0];
  ok('H6d scan 只起子进程', s && s.args[0].endsWith(path.join('scripts', 'redundancy-scan.mjs')) && s.opt.detached === true && s.opt.stdio === 'ignore'
    && calls.sendJson[0].body.started === true, JSON.stringify(s));
}
{
  const seen = [];
  const { routes, calls } = mk({
    readBody: async () => ({ action: 'mark', id: 'r1', status: 'keep', note: 'n' }),
    loadRedundancyScan: async () => ({ setMark: (...a) => { seen.push(a); return { ok: true, item: { status: 'keep' } }; } }),
  });
  await hit(routes, 'POST /api/redundancy')({ req: postReq({}) });
  ok('H6e mark 落标记 + 200', seen[0].join('|') === 'r1|keep|n' && calls.sendJson[0].code === 200 && calls.log[0].includes('冗余清单标记'), calls.log[0]);
}
{
  const { routes, calls } = mk({ readBody: async () => ({ action: 'zzz' }) });
  await hit(routes, 'POST /api/redundancy')({ req: postReq({}) });
  ok('H6f 未知 action 400', calls.sendJson[0].code === 400 && calls.sendJson[0].body.error.includes('未知 action'), JSON.stringify(calls.sendJson[0].body));
}
{
  const { routes, calls } = mk({ readBody: async () => { throw new Error('body 炸了'); } });
  await hit(routes, 'POST /api/redundancy')({ req: postReq({}) });
  ok('H6g 冗余写失败取 message', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '冗余清单写入失败：body 炸了', JSON.stringify(calls.sendJson[0]));
}

// ── H7 每日日报 ──────────────────────────────────────────────────────────────
const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
const briefToday = { ok: true, date: today, lines: ['a'] };
{
  const { routes, calls } = mk({ readJsonSafe: () => null });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  ok('H7 没开工 404', calls.sendJson[0].code === 404 && calls.sendJson[0].body.error.includes('今天还没开过工'), JSON.stringify(calls.sendJson[0].body));
  ok('H7b 没开工时先重算一次再 404', calls.exec.length === 1 && calls.touch === 1, `exec=${calls.exec.length} touch=${calls.touch}`);
}
{
  const { routes, calls } = mk({
    readJsonSafe: (p) => (p === path.join(tmpRoot, 'brief.json') ? briefToday : null),
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  const b = calls.sendJson[0].body;
  ok('H7c 当天新鲜就不重算', b.ok === true && b.rebuilt === false && calls.exec.length === 0 && calls.touch === 0, JSON.stringify({ rebuilt: b.rebuilt, exec: calls.exec.length }));
  ok('H7d 积分表 + 首日提示 + 守卫', b.creditTable.length === 1 && b.tableNote === '今日起记录余额，明日可见「较昨日」' && b.guardian.advice === 'ok', JSON.stringify(b.tableNote));
}
{
  const { routes, calls } = mk({
    readJsonSafe: (p) => (p === path.join(tmpRoot, 'brief.json') ? { ...briefToday, date: '2000-01-01' } : null),
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  const e = calls.exec[0];
  ok('H7e 过期就重算一次（--fast + 20s 超时）', calls.exec.length === 1 && e.args[0] === path.join(tmpRoot, 'kb-gate.mjs') && e.args.slice(1).join(' ') === 'daily-brief --fast'
    && e.opt.timeout === 20000 && calls.touch === 1 && calls.sendJson[0].body.rebuilt === true, JSON.stringify(e));
}
{
  const { routes, calls } = mk({
    dailyBriefRebuildAt: Date.now(),
    readJsonSafe: (p) => (p === path.join(tmpRoot, 'brief.json') ? { ...briefToday, date: '2000-01-01' } : null),
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  ok('H7f 10 秒节流内不重算', calls.exec.length === 0 && calls.touch === 0 && calls.sendJson[0].body.rebuilt === false);
}
{
  const { routes, calls } = mk({
    readJsonSafe: (p) => (p === path.join(tmpRoot, 'brief.json') ? briefToday : null),
    parseCreditTable: () => { throw new Error('表格炸了'); },
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  const b = calls.sendJson[0].body;
  ok('H7g 表格解析失败只坏一格', b.ok === true && b.creditTable.length === 0 && b.tableNote === '表格解析失败：表格炸了', JSON.stringify(b.tableNote));
}
{
  const { routes, calls } = mk({
    readJsonSafe: (p) => (p === path.join(tmpRoot, 'brief.json') ? briefToday : null),
    getGuardian: async () => { throw new Error('守卫炸了'); },
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  ok('H7h 守卫失败不影响日报', calls.sendJson[0].body.ok === true && calls.sendJson[0].body.guardian === null, JSON.stringify(calls.sendJson[0].body.guardian));
}
{
  const seen = [];
  const mkc = (remain) => mk({
    readJsonSafe: (p) => (p === path.join(tmpRoot, 'brief.json') ? briefToday
      : String(p).includes('credit-guard-state') ? { officeace: { remain } } : null),
    parseCreditTable: (lines, opts) => { seen.push(opts.guanguanBalance); return [{ platform: 'x' }]; },
  });
  const z = mkc(0); await hit(z.routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  const p = mkc(5); await hit(p.routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  ok('H7i 余额 0 传 null、余额 5 传 5', seen[0] === null && seen[1] === 5, JSON.stringify(seen));
}
{
  const seen = [];
  const { routes } = mk({
    readJsonSafe: (p) => {
      if (p === path.join(tmpRoot, 'brief.json')) return briefToday;
      if (String(p).includes('modelscope-checkin')) return { accounts: [{ label: '魔塔号', balance: 7, ok: true }, { label: '坏号', balance: 1, ok: false }] };
      return null;
    },
    parseCreditTable: (lines, opts) => { seen.push(opts.dailyRefresh); return [{ platform: 'x' }]; },
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  const rows = seen[0] || [];
  ok('H7j 魔塔 ok 账号进表、坏号跳过', rows.length === 1 && rows[0].platform === '魔塔' && rows[0].account === '魔塔号' && rows[0].balance === 7, JSON.stringify(rows));
}
{
  const merged = [];
  const { routes, calls } = mk({
    readJsonSafe: (p) => (p === path.join(tmpRoot, 'brief.json') ? briefToday : null),
    getRaccoonUsage: async () => ({ acct1: { cost: 3 }, acct2: { cost: 1 } }),
    mergeUsage: (rows, usage) => { merged.push(Object.keys(usage)); },
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  const b = calls.sendJson[0].body;
  ok('H7k 浣熊用量合并 + 注记', merged.length === 1 && merged[0].length === 2 && /浣熊 2 个号昨日用量取自官方账单（精确）/.test(b.tableNote || ''), JSON.stringify(b.tableNote));
}
{
  // 历史快照已存在：hadHistory 为真，`some` 回调被走到，且不再打「今日起记录余额」首日提示
  const { routes, calls } = mk({
    readJsonSafe: (p) => {
      if (p === path.join(tmpRoot, 'brief.json')) return briefToday;
      if (p === path.join(tmpRoot, 'snap.json')) return { '2026-12-19': {} };
      return null;
    },
  });
  await hit(routes, 'GET /api/daily-brief')({ req: getReq(), url: new URL('http://x/api/daily-brief') });
  const b = calls.sendJson[0].body;
  ok('H7l 有历史记录不打首日提示', b.ok === true && !/今日起记录余额/.test(b.tableNote || ''), JSON.stringify(b.tableNote));
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) process.exit(1);
