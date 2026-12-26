// 判据：autonomous 只读观测七端点（src/console-routes-autonomous.js）
// 口径：这族是「看着像只读、错了也不报错」的典型——
//   ① view / resource / regression 三个投影端点异常时必须降级返回 ok:true，绝不能 500 把控制台页面打空；
//   ② artifact 的错误码映射决定用户看到什么：EDENY 必须 403（越界就是越界），其余一律 200 带人话，
//      映射写错 = 越界被当成「文件不在了」，或者反过来把普通失败渲染成权限错误；
//   ③ permissions POST 的 decision 只认 grant/reject：写成 `decision ? ... : ...` 会让任意字符串都变成一次授权；
//   ④ resource 的 demo 只用于模拟，一旦漏了 `demo: null`，前端会把「上次那个 demo」当成实况显示；
//   ⑤ regression 的 5 分钟缓存过期判据写反 = 永远读旧报告，分层回归永远绿。
//   V 舞台投影 | A 时间线原文 | P 权限队列 | D 权限裁决 | Y 日记入口 | R 资源投影 | G 开闸自检 | H 分层回归
import { createAutonomousRoutes } from '../src/console-routes/console-routes-autonomous.js';
// H8 动态 import 的能力库：静态引入一次，让变异冒烟的临时镜像把它一起收进去，
// 否则镜像里动态 import 落空走降级分支，189/198/215 三处全观测不到。
import * as capabilityLib from '../src/autonomous/autonomous-capability-lib.js';
import os from 'node:os';
import nodeFs from 'node:fs';
import nodePath from 'node:path';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const mkFs = (files = {}, over = {}) => ({
  existsSync: (p) => Object.prototype.hasOwnProperty.call(files, p),
  readFileSync: (p) => {
    if (!Object.prototype.hasOwnProperty.call(files, p)) { const e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; throw e; }
    return files[p];
  },
  ...over,
});

const mk = (over = {}) => {
  const calls = { sendJson: [], readBody: 0, view: [], viewCfg: [], classify: [], resourceView: [], snapshot: [], regression: [], readArtifact: [], decide: [], diary: 0, queue: 0 };
  const deps = {
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    readBody: async () => ({}),
    fs: mkFs(),
    path: { join: (...a) => a.join('/') },
    STATE_DIR: '/st',
    ROOT: '/root',
    cfg: {},
    resolveViewConfig: (c) => { calls.viewCfg.push(c); return { enabled: true }; },
    buildView: (dir, c) => { calls.view.push([dir, c]); return { generatedAt: 'T', timeline: [1, 2], memory: [1], memoryCards: [1, 2, 3], reasons: [], weights: [1, 2], homecoming: { eventCount: 7 }, resource: { state: 'normal' } }; },
    RESOURCE_STATES: ['normal', 'on-battery'],
    buildResourceView: (r) => { calls.resourceView.push(r); return { view: r }; },
    classifyResource: (a) => { calls.classify.push(a); return { state: 'high-load' }; },
    readResourceSnapshot: (d) => { calls.snapshot.push(d); return { state: '来自快照' }; },
    readArtifact: (p) => { calls.readArtifact.push(p); return { kind: 'md', text: 'hi' }; },
    latestDiaryFile: () => { calls.diary += 1; return { path: '/st/diary/1.md' }; },
    readPermissionQueue: (d) => { calls.queue += 1; return { pending: {}, grants: [], rejects: [], dir: d }; },
    decidePermission: (d, k, dec) => { calls.decide.push([d, k, dec]); return { ok: true, dir: d }; },
    runLayeredRegression: (a) => { calls.regression.push(a); return { layers: [{ n: 1 }], summary: '实时' }; },
    ...over,
  };
  return { deps, calls, routes: createAutonomousRoutes(deps) };
};
const url = (q = '') => new URL(`http://x/api/x${q}`);
const last = (c) => c.sendJson[c.sendJson.length - 1];

// ── V 舞台投影 ───────────────────────────────────────────────────────────────
{
  const d = mk();
  await d.routes['GET /api/autonomous/view']({ url: url() });
  const b = last(d.calls).body;
  ok('V1 正常：enabled 透传 + 各段原样 + counts 按长度算',
    b.ok === true && b.enabled === true && b.generatedAt === 'T'
    && b.counts.timeline === 2 && b.counts.memory === 1 && b.counts.memoryCards === 3 && b.counts.reasons === 0
    && b.counts.weights === 2 && b.counts.homecoming === 7, JSON.stringify(b).slice(0, 200));
  ok('V1b viewConfig / buildView 用的是同一份 cfg 与 STATE_DIR',
    d.calls.viewCfg[0] === d.deps.cfg && d.calls.view[0][0] === '/st' && d.calls.view[0][1] === d.deps.cfg
    && d.calls.sendJson.length === 1, JSON.stringify(d.calls.view));
}
{
  const d = mk({ buildView: () => ({ generatedAt: 'T', timeline: [], memory: [], memoryCards: [], reasons: [], weights: [], homecoming: { eventCount: 0 }, resource: { state: 'unknown-态' } }) });
  await d.routes['GET /api/autonomous/view']({ url: url() });
  ok('V2 资源态不在白名单 → counts.resource = 0（不数进「在线资源态」）', last(d.calls).body.counts.resource === 0, String(last(d.calls).body.counts.resource));
}
{
  const d = mk({ buildView: () => ({ generatedAt: 'T', timeline: [], memory: [], memoryCards: [], reasons: [], weights: [], homecoming: { eventCount: 0 }, resource: { state: 'on-battery' } }) });
  await d.routes['GET /api/autonomous/view']({ url: url() });
  ok('V2b 资源态在白名单 → counts.resource = 1', last(d.calls).body.counts.resource === 1, String(last(d.calls).body.counts.resource));
}
{
  const d = mk({ buildView: () => { throw new Error('投影炸了'); } });
  await d.routes['GET /api/autonomous/view']({ url: url() });
  const r = last(d.calls);
  ok('V3 投影异常 → ok:true 降级成空视图（不是 500、不是 ok:false）',
    r.body.ok === true && r.body.enabled === false && r.code === undefined
    && r.body.timeline.length === 0 && r.body.memoryCards.length === 0
    && r.body.homecoming.windowMs === 5000 && r.body.homecoming.eventCount === 0
    && r.body.counts.timeline === 0 && r.body.resource.view === null, JSON.stringify(r.body).slice(0, 220));
  ok('V3b 降级时把原因写进 degraded，不吞', r.body.degraded === '投影炸了', String(r.body.degraded));
}

// ── A 时间线原文 ─────────────────────────────────────────────────────────────
{
  const d = mk();
  await d.routes['GET /api/autonomous/artifact']({ url: url('?path=/st/view/a.md') });
  ok('A1 成功：读到的产物原样铺开 + path 参数原样传下去',
    d.calls.readArtifact[0] === '/st/view/a.md' && last(d.calls).body.ok === true
    && last(d.calls).body.kind === 'md' && last(d.calls).body.text === 'hi', JSON.stringify(last(d.calls).body));
}
{
  const err = (code, message) => { const e = new Error(message ?? code); e.code = code; return e; };
  const cases = [
    ['A2 目录外 → 403 且用人话说明只允许读时间线产物目录', err('EDENY', ''), 403, '只允许读时间线产物目录里的文件'],
    ['A2b EDENY 带自定义说明时用它的说法', err('EDENY', '这个路径穿越到别处了'), 403, '这个路径穿越到别处了'],
    ['A3 EACCES → 200 + 权限边界文案（不是「文件不在了」）', err('EACCES'), 200, '这个文件在 DSH 私有目录，当前账号读不到（链接没坏，是权限边界）'],
    ['A3b EPERM 与 EACCES 同文案', err('EPERM'), 200, '这个文件在 DSH 私有目录，当前账号读不到（链接没坏，是权限边界）'],
    ['A4 ENOENT → 文件已不在了', err('ENOENT'), 200, '文件已不在了'],
    ['A4b ETOOLARGE → 用原始说明（要讲清多大）', err('ETOOLARGE', '文件 12MB，超过 8MB 上限'), 200, '文件 12MB，超过 8MB 上限'],
    ['A4c 未知错误码 → 读取失败：原文', err('EWHATEVER', '磁盘只读'), 200, '读取失败：磁盘只读'],
    ['A5 连 code 都没有 → code=EFAIL、错误文案走兜底', new Error('没码'), 200, '读取失败：没码'],
  ];
  for (const [name, e, code, msg] of cases) {
    const d = mk({ readArtifact: () => { throw e; } });
    await d.routes['GET /api/autonomous/artifact']({ url: url('?path=/x') });
    const r = last(d.calls);
    ok(name, r.code === code && r.body.ok === false && r.body.error === msg, `code=${r.code} error=${JSON.stringify(r.body.error)}`);
  }
  const d2 = mk({ readArtifact: () => { throw new Error('没码'); } });
  await d2.routes['GET /api/autonomous/artifact']({ url: url() });
  ok('A5b 没有 code 时不能把 undefined 抛给前端', last(d2.calls).body.code === 'EFAIL', String(last(d2.calls).body.code));
}

// ── P 权限队列（GET）／D 权限裁决（POST）─────────────────────────────────────
{
  const q = {
    pending: { a: { key: 'a', lastAt: 10 }, b: { key: 'b', lastAt: 30 }, c: { key: 'c' } },
    grants: Array.from({ length: 60 }, (_, i) => i),
    rejects: Array.from({ length: 60 }, (_, i) => i),
  };
  const d = mk({ readPermissionQueue: (dir) => { d.calls.queue += 1; return { ...q, dir }; } });
  await d.routes['GET /api/autonomous/permissions']({ url: url() });
  const b = last(d.calls).body;
  ok('P1 待批按 lastAt 倒序，缺 lastAt 的排最后（当 0）',
    b.ok === true && b.pending.map((x) => x.key).join(',') === 'b,a,c', JSON.stringify(b.pending.map((x) => x.key)));
  ok('P2 已批准 / 已拒绝各只带最后 50 条（控制台不背整个历史）',
    b.grants.length === 50 && b.grants[49] === 59 && b.rejects.length === 50 && b.rejects[0] === 10, `${b.grants.length}/${b.rejects.length}`);
  ok('P2b 读的是 STATE_DIR 下那份队列', d.calls.queue === 1, String(d.calls.queue));
}
{
  const d = mk({ readBody: async () => ({ key: 'k1' }) });
  await d.routes['POST /api/autonomous/permissions']({});
  ok('D1 缺 decision → 400 且不去动队列', last(d.calls).code === 400 && d.calls.decide.length === 0, JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ decision: 'grant' }) });
  await d.routes['POST /api/autonomous/permissions']({});
  ok('D1b 缺 key → 400', last(d.calls).code === 400 && d.calls.decide.length === 0, JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ key: 'k1', decision: 'approve' }) });
  await d.routes['POST /api/autonomous/permissions']({});
  ok('D2 decision 只认 grant / reject：approve 这类近似词必须 400，不能当成授权',
    last(d.calls).code === 400 && d.calls.decide.length === 0, `code=${last(d.calls).code} decide=${JSON.stringify(d.calls.decide)}`);
}
{
  const d = mk({ readBody: async () => ({ key: 'k1', decision: 'grant' }) });
  await d.routes['POST /api/autonomous/permissions']({});
  ok('D3 通过：裁决走 STATE_DIR + key + grant，结果 ok 即 200',
    d.calls.decide[0].join('|') === '/st|k1|grant' && last(d.calls).code === 200 && last(d.calls).body.dir === '/st', JSON.stringify(d.calls.decide));
}
{
  const d = mk({ readBody: async () => ({ key: 'k9', decision: 'reject' }), decidePermission: () => ({ ok: false, error: '队列里没有这一条' }) });
  await d.routes['POST /api/autonomous/permissions']({});
  ok('D3b 裁决不成立 → 404 且带上原因（不能吞成 200）',
    last(d.calls).code === 404 && last(d.calls).body.error === '队列里没有这一条', `code=${last(d.calls).code}`);
}

// ── Y 日记入口 ───────────────────────────────────────────────────────────────
{
  const d = mk();
  await d.routes['GET /api/autonomous/diary']({ url: url() });
  ok('Y1 最近一篇日记的路径原样返回（正文走 artifact 读）',
    last(d.calls).body.ok === true && last(d.calls).body.path === '/st/diary/1.md' && d.calls.diary === 1, JSON.stringify(last(d.calls).body));
}
{
  const e = new Error('没有'); e.code = 'ENOENT';
  const d = mk({ latestDiaryFile: () => { throw e; } });
  await d.routes['GET /api/autonomous/diary']({ url: url() });
  ok('Y2 还没写过 → 「还没写过日记」，不是读取失败', last(d.calls).body.ok === false && last(d.calls).body.error === '还没写过日记' && last(d.calls).body.code === 'ENOENT', JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ latestDiaryFile: () => { throw new Error('盘挂了'); } });
  await d.routes['GET /api/autonomous/diary']({ url: url() });
  ok('Y2b 其它异常 → 读取失败：原文 + code 兜底 EFAIL',
    last(d.calls).body.error === '读取失败：盘挂了' && last(d.calls).body.code === 'EFAIL', JSON.stringify(last(d.calls).body));
}

// ── R 资源投影 ───────────────────────────────────────────────────────────────
{
  const d = mk();
  await d.routes['GET /api/autonomous/resource']({ url: url('?demo=NORMAL') });
  const b = last(d.calls).body;
  ok('R1 demo 命中：用同一份判定函数模拟信号，且强制 consoleViewing=true（demo 永远看不到「有人在看」）',
    b.ok === true && b.demo === 'NORMAL' && d.calls.classify.length === 1
    && d.calls.classify[0].signals.consoleViewing === true && d.calls.classify[0].signals.cpuPct === 8
    && d.calls.classify[0].cfg === d.deps.cfg && typeof d.calls.classify[0].at === 'number'
    && d.calls.snapshot.length === 0, JSON.stringify(d.calls.classify[0]));
}
{
  const d = mk();
  await d.routes['GET /api/autonomous/resource']({ url: url('?demo=NOPE') });
  const b = last(d.calls).body;
  ok('R2 不认识的 demo：不模拟，直接读快照，且 demo 回 null（不然前端会拿上次的 demo 当实况）',
    b.demo === null && d.calls.classify.length === 0 && d.calls.snapshot[0] === '/st'
    && b.resource.view.state === '来自快照', JSON.stringify(b));
}
{
  const d = mk();
  await d.routes['GET /api/autonomous/resource']({ url: url() });
  ok('R2b 不带 demo：同样读快照、demo 回 null', last(d.calls).body.demo === null && d.calls.snapshot[0] === '/st', String(last(d.calls).body.demo));
}
{
  const d = mk({ readResourceSnapshot: () => { throw new Error('快照坏了'); } });
  await d.routes['GET /api/autonomous/resource']({ url: url() });
  const r = last(d.calls);
  ok('R3 读快照异常 → ok:true 降级（控制台不能因为一次读数失败就整块空掉）+ degraded',
    r.body.ok === true && r.body.resource.view === null && r.body.degraded === '快照坏了' && r.code === undefined, JSON.stringify(r.body));
}

// ── G 开闸自检 ───────────────────────────────────────────────────────────────
{
  const fs = mkFs({
    '/st/audit.jsonl': '{"a":1}\n\n{"a":2}\n\n',
    '/st/view/timeline.json': JSON.stringify({ items: [1, 2, 3] }),
    '/st/view/reasons.json': JSON.stringify([1, 2]),
    '/st/view/weights.json': '{坏 JSON',
  });
  const d = mk({ fs, cfg: { autonomous: { enabled: true, sandbox: { mode: 'strict', playground: '/pg', workdirDenied: ['D:/x'] }, interest: { enabled: true, weightSource: 'audit', weightDriven: true }, scheduler: { enabled: true, heartbeatMs: 60000 }, whitelist: { roots: ['/a', '/b'] }, egress: 'off' } } });
  await d.routes['GET /api/autonomous/gate']({ url: url() });
  const b = last(d.calls).body;
  ok('G1 审计行数只数非空行', b.auditLines === 2, String(b.auditLines));
  ok('G2 投影计数兼容 {items:[]} 与裸数组两种形状，坏文件当 0',
    b.view.timeline === 3 && b.view.reasons === 2 && b.view.weights === 0 && b.view.memory === 0, JSON.stringify(b.view));
  ok('G3 总闸/边界字段原样透出（开闸自检要能一眼看出跑在什么档）',
    b.ok === true && b.enabled === true && b.configPresent === true && b.sandbox === 'strict'
    && b.interest.enabled === true && b.interest.weightSource === 'audit' && b.interest.weightDriven === true
    && b.scheduler.enabled === true && b.scheduler.heartbeatMs === 60000
    && b.boundary.playground === '/pg' && b.boundary.whitelistRoots.length === 2 && b.boundary.egress === 'off'
    && typeof b.at === 'string', JSON.stringify(b).slice(0, 260));
}
{
  const d = mk({ cfg: {} });
  await d.routes['GET /api/autonomous/gate']({ url: url() });
  const b = last(d.calls).body;
  ok('G4 没配 autonomous：enabled false、configPresent false、各档位 null 而不是 undefined',
    b.enabled === false && b.configPresent === false && b.sandbox === null
    && b.interest.enabled === false && b.interest.weightSource === null
    && b.scheduler.heartbeatMs === null && b.boundary.whitelistRoots.length === 0
    && b.boundary.egress === null && b.auditLines === 0, JSON.stringify(b).slice(0, 240));
}
{
  const d = mk({ path: { join: () => { throw new Error('路径拼不出来'); } } });
  await d.routes['GET /api/autonomous/gate']({ url: url() });
  ok('G5 自检本身炸了 → ok:false 带原因（这里必须报错，不是降级：自检读不出就等于没自检）',
    last(d.calls).body.ok === false && last(d.calls).body.error === '路径拼不出来', JSON.stringify(last(d.calls).body));
}

// ── H 分层回归 ───────────────────────────────────────────────────────────────
{
  const fresh = { at: new Date().toISOString(), layers: [{ n: 1 }, { n: 2 }], summary: '缓存' };
  const d = mk({ fs: mkFs({ '/st/regression.json': JSON.stringify(fresh) }) });
  await d.routes['GET /api/autonomous/regression']({ url: url() });
  const b = last(d.calls).body;
  ok('H1 5 分钟内的 CLI 报告直接用：cached=true 且不实时重跑（省 DSH 一次全量）',
    b.cached === true && b.summary === '缓存' && b.layers.length === 2 && d.calls.regression.length === 0, JSON.stringify(b).slice(0, 160));
}
{
  const old = { at: new Date(Date.now() - 6 * 60_000).toISOString(), layers: [1], summary: '过期' };
  const d = mk({ fs: mkFs({ '/st/regression.json': JSON.stringify(old) }) });
  await d.routes['GET /api/autonomous/regression']({ url: url() });
  const b = last(d.calls).body;
  ok('H2 超过 5 分钟就实时重跑：cached=false，且带上 stateDir / root / cfg',
    b.cached === false && b.summary === '实时' && d.calls.regression.length === 1
    && d.calls.regression[0].stateDir === '/st' && d.calls.regression[0].root === '/root'
    && d.calls.regression[0].cfg === d.deps.cfg, JSON.stringify(d.calls.regression[0]));
}
{
  const d = mk({ fs: mkFs({ '/st/regression.json': '{坏' }) });
  await d.routes['GET /api/autonomous/regression']({ url: url() });
  ok('H2b 坏缓存当没有 → 实时重跑（不是把坏 JSON 当报告返回）',
    last(d.calls).body.cached === false && d.calls.regression.length === 1, String(last(d.calls).body.cached));
}
{
  const d = mk({ fs: mkFs({ '/st/regression.json': JSON.stringify({ at: new Date().toISOString() }) }) });
  await d.routes['GET /api/autonomous/regression']({ url: url() });
  ok('H2c 缓存里没有 layers 数组（旧格式）→ 也不认，实时重跑',
    last(d.calls).body.cached === false && d.calls.regression.length === 1, String(last(d.calls).body.cached));
}
{
  const d = mk({ runLayeredRegression: () => { throw new Error('分层跑不起来'); } });
  await d.routes['GET /api/autonomous/regression']({ url: url() });
  const r = last(d.calls);
  ok('H3 实时跑炸了 → ok:true 降级 + layers/[] + 固定说法（门禁页不能因为一次失败就白屏）',
    r.body.ok === true && r.body.cached === false && r.body.layers.length === 0
    && r.body.summary === '分层回归读取失败' && r.body.degraded === '分层跑不起来' && r.code === undefined, JSON.stringify(r.body));
}

// ── C 能力清单只读聚合（GET /api/autonomous/capabilities）─────────────────────
// 口径：H8 动态 import 能力库，先走 capabilitySummary（只出 8 条种子账），
// 文件里多出的非种子动作不进清单；每条按 ok/(ok+failed+denied) 算 successRate，
// 全零为 null，按 lastAt 倒序、缺 lastAt 沉底。只读：连调两次不重复累加。
const mkCapRoot = (items, updatedAt) => {
  const dir = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), 'autocap-'));
  const sub = nodePath.join(dir, 'state', 'autonomous');
  nodeFs.mkdirSync(sub, { recursive: true });
  nodeFs.writeFileSync(nodePath.join(sub, 'capabilities.json'), JSON.stringify({ version: 1, updatedAt, items }));
  return dir;
};
{
  const capItems = {
    write_playground: { ok: 5, failed: 1, denied: 0, consecFails: 0, lastAt: 1000, lastOutcome: 'ok', lastMs: 200 },
    list_windows: { ok: 0, failed: 2, denied: 1, consecFails: 2, lastAt: 3000, lastOutcome: 'failed' },
    read_file: { ok: 2, failed: 0, denied: 0, consecFails: 0, lastAt: 2000, lastOutcome: 'ok', lastMs: 50 },
    extra_thing: { ok: 3, failed: 1, denied: 0, consecFails: 0, lastAt: 5000 }
  };
  const root = mkCapRoot(capItems, 9999);
  const d = mk({ ROOT: root, cfg: {} });
  await d.routes['GET /api/autonomous/capabilities']({ url: url() });
  const b = last(d.calls).body;
  const wp = b.items.find((x) => x.action === 'write_playground');
  const lw = b.items.find((x) => x.action === 'list_windows');
  const rf = b.items.find((x) => x.action === 'read_file');
  const sc = b.items.find((x) => x.action === 'screenshot');
  ok('C1 成功：ok:true、kinds=8 条种子、updatedAt 透传，条目计数与 successRate 按 ok/(ok+failed+denied) 算',
    b.ok === true && b.kinds === 8 && b.updatedAt === 9999 && typeof b.generatedAt === 'number'
    && b.items.length === 8
    && wp.ok === 5 && wp.failed === 1 && wp.denied === 0 && wp.consecFails === 0 && wp.successRate === 0.83 && wp.lastMs === 200
    && lw.ok === 0 && lw.failed === 2 && lw.denied === 1 && lw.consecFails === 2
    && rf.ok === 2 && rf.failed === 0 && rf.successRate === 1
    && typeof capabilityLib.capabilitySummary === 'function',
    JSON.stringify(b).slice(0, 260));
  ok('C1b 排序：按 lastAt 倒序（3000 在前、2000 次之、1000 再次），文件里多出的非种子动作 extra_thing 不进清单',
    b.items[0].action === 'list_windows' && b.items[1].action === 'read_file' && b.items[2].action === 'write_playground'
    && !b.items.some((x) => x.action === 'extra_thing'),
    b.items.map((x) => `${x.action}:${x.lastAt}`).join(','));
  ok('C2 边界：ok=0 且 failed>0 → successRate=0（有分母必须出率，不是 null）；全零条目 successRate=null；缺 lastAt 的种子条目 lastAt=0 沉到正时间戳之后',
    lw.successRate === 0
    && sc && sc.ok === 0 && sc.failed === 0 && sc.denied === 0 && sc.consecFails === 0 && sc.successRate === null && sc.lastAt === 0
    && b.items[3].action === 'screenshot',
    JSON.stringify({ lw: lw && lw.successRate, sc: sc && sc.successRate, third: b.items[3] && b.items[3].action }));
  nodeFs.rmSync(root, { recursive: true, force: true });
}
{
  const root = mkCapRoot({ write_playground: { ok: 5, failed: 1, denied: 0, consecFails: 0, lastAt: 1000, lastOutcome: 'ok', lastMs: 200 } }, 9999);
  const d = mk({ ROOT: root, cfg: {} });
  await d.routes['GET /api/autonomous/capabilities']({ url: url() });
  const first = { ...last(d.calls).body };
  await d.routes['GET /api/autonomous/capabilities']({ url: url() });
  const second = { ...last(d.calls).body };
  delete first.generatedAt; delete second.generatedAt;
  ok('C3 幂等：只读聚合连调两次，除生成时间外结果一致，计数不重复累加',
    JSON.stringify(first) === JSON.stringify(second)
    && first.items.length === second.items.length
    && first.items.find((x) => x.action === 'write_playground').ok === 5,
    JSON.stringify({ f: first.items.length, s: second.items.length, same: JSON.stringify(first) === JSON.stringify(second) }));
  nodeFs.rmSync(root, { recursive: true, force: true });
}

// ── C4/C5 降级路径（2026-12-15 补）────────────────────────────────────────────
// 这两条覆盖的是「能力库还没落盘 / 只有 loadCapabilities 没有 capabilitySummary」——
// 之前 import 写死，这两段只有在真出事时才会被走到，测不到就等于没有防线。
{
  const root = mkCapRoot({ write_playground: { ok: 1, failed: 0, denied: 0, consecFails: 0, lastAt: 10 } }, 4242);
  // C4：只有 loadCapabilities（另一 agent 在建时的半成品形态）→ 走 192-195 的兜底聚合
  const d = mk({
    ROOT: root,
    cfg: {},
    importCapabilityLib: async () => ({
      loadCapabilities: async () => ({
        updatedAt: 4242,
        items: {
          a: { action: 'write_playground', can: 'play', ok: 3, failed: 1, denied: 0, lastAt: 2000 },
          b: { action: 'list_windows', can: 'list', ok: 0, failed: 0, denied: 0, lastAt: 1000 },
        },
      }),
    }),
  });
  await d.routes['GET /api/autonomous/capabilities']({ url: url() });
  const b = last(d.calls).body;
  ok('C4 兜底：库只有 loadCapabilities 时也能聚合（kinds 按 distinct can 算、items 从对象转数组、successRate 照算）',
    b.ok === true && b.kinds === 2 && b.updatedAt === 4242
    && b.items.length === 2
    && b.items[0].action === 'write_playground' && b.items[0].successRate === 0.75
    && b.items[1].action === 'list_windows' && b.items[1].successRate === null,
    JSON.stringify(b).slice(0, 260));
  nodeFs.rmSync(root, { recursive: true, force: true });
}
{
  const root = mkCapRoot({ write_playground: { ok: 1, failed: 0, denied: 0, consecFails: 0, lastAt: 10 } }, 1);
  // C5：导入就抛（库还没落盘）→ 必须 HTTP 200 + ok:false，绝不让控制台 500
  const d = mk({
    ROOT: root,
    cfg: {},
    importCapabilityLib: async () => { throw new Error('lib-missing'); },
  });
  await d.routes['GET /api/autonomous/capabilities']({ url: url() });
  const r = last(d.calls);
  ok('C5 降级：能力库导入失败时返回 ok:false + error，状态码仍是 200（控制台不许 500）',
    r.body.ok === false && Array.isArray(r.body.items) && r.body.items.length === 0
    && String(r.body.error).includes('lib-missing') && r.code === 200,
    JSON.stringify({ body: r.body, code: r.code }).slice(0, 200));
  nodeFs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { console.error('失败：' + fails.join('、')); process.exit(1); }