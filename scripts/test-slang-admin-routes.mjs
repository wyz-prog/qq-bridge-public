// 判据：黑话库管理 9 端点（src/console-routes-slang-admin.js）
// 口径：这一族全在写盘，错了不报错但会「删错/写丢/白删一遍」——
//   ① clear 与 batch-delete 都按 status 批量删：status 校验放宽 = 传个错别字就把整库删空；
//   ② clear 清空全部时才清四个窗口/冷却 Map，按 status 删时清了 = 刚提取的窗口被无故丢弃；
//   ③ batch-delete 的「0 条匹配」必须 404 而不是 ok:0：否则控制台显示「删除成功」而库没动；
//   ④ batch-confirm 把「不是候选」「缺少含义」静默确认 = 没释义的黑话被注入上下文（等于教她瞎用）；
//   ⑤ H8 配置端点的每个数字都要夹紧：不夹 = 传 0 或负数把学习门槛变成「每条都研究」，一把烧穿会话。
//   A 列表/新增 | B 清空 | C 批量删 | D 批量确认 | E 批量拒绝 | F 手动提取 | G 手动研究 | H 系统配置
import { createSlangAdminRoutes } from '../src/console-routes/console-routes-slang-admin.js';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const SLANG_STATUS = { CANDIDATE: 'candidate', CONFIRMED: 'confirmed', REJECTED: 'rejected' };

const mk = (over = {}) => {
  const calls = { sendJson: [], log: [], save: 0, queued: [], invalidate: 0, write: [] };
  let entries = [
    { id: 's1', content: '绝绝子', status: 'confirmed', meaning: '很厉害' },
    { id: 's2', content: 'yyds', status: 'candidate', meaning: '' },
    { id: 's3', content: '躺平', status: 'rejected', meaning: '不努力' },
    { id: 's4', content: '整活', status: 'candidate', meaning: '搞事情', count: 9 },
  ];
  const slangState = {
    get entries() { return entries; },
    set entries(v) { entries = v; },
    get writable() { return true; },
  };
  const deps = {
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    readBody: async () => ({}),
    log: (m) => calls.log.push(String(m)),
    cfg: { slang: { enabled: true, injectMax: 6 } },
    path: { join: (...a) => a.join('/') },
    ROOT: '/repo',
    SLANG_STATUS,
    createSlangEntry: (x) => ({ id: 'new', ...x }),
    saveSlangStore: () => { calls.save += 1; },
    slangState,
    slangWindows: new Map(),
    slangExtractionCooldowns: new Map(),
    slangSubmitTimes: new Map(),
    slangResearchingIds: new Set(),
    queueSlangTask: (fn) => { calls.queued.push(fn); },
    runSlangExtraction: (k) => ({ ran: k }),
    runSlangResearch: (list) => ({ ran: list.length }),
    readConfigObject: () => ({ slang: { enabled: true, injectMax: 6 } }),
    atomicWriteJson: (f, o) => { calls.write.push([f, o]); },
    invalidateSlangLearnerSession: () => { calls.invalidate += 1; },
    ...over,
  };
  return { deps, calls, routes: createSlangAdminRoutes(deps), get entries() { return entries; }, setEntries: (v) => { entries = v; } };
};
const url = (q = '') => new URL(`http://x/api/x${q}`);
const last = (c) => c.sendJson[c.sendJson.length - 1];
const run = async (r, key, u = url(), req = {}) => r[key]({ req, url: u });

// ── A 列表 / 新增 ────────────────────────────────────────────────────────────
{
  const d = mk();
  await run(d.routes, 'GET /api/slang', url('?status=candidate'));
  const b = last(d.calls).body;
  ok('A1 按 status 精确过滤（不是包含匹配），并带出 config 与 writable 读数',
    b.entries.length === 2 && b.entries.every((e) => e.status === 'candidate')
    && b.config.injectMax === 6 && b.writable === true, JSON.stringify(b).slice(0, 160));
}
{
  const d = mk();
  await run(d.routes, 'GET /api/slang', url('?status=candi'));
  ok('A1b status 只认全等：拼一半不能命中（否则控制台筛「候选」会混进别的）', last(d.calls).body.entries.length === 0, String(last(d.calls).body.entries.length));
}
{
  const d = mk();
  await run(d.routes, 'GET /api/slang');
  ok('A1c 不带 status 返回全库', last(d.calls).body.entries.length === 4, String(last(d.calls).body.entries.length));
}
{
  const d = mk({ readBody: async () => ({ content: '   ' }) });
  await run(d.routes, 'POST /api/slang');
  ok('A2 空内容 → 400，且不落盘', last(d.calls).code === 400 && d.calls.save === 0, JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ content: '绝绝子' }) });
  await run(d.routes, 'POST /api/slang');
  ok('A2b 重名 → 400 且把「已存在」说清（不静默加出两条一样的）',
    last(d.calls).code === 400 && last(d.calls).body.error.includes('已存在') && d.calls.save === 0, JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ content: '泰裤辣', status: 'candidate', sources: ['a', '', 3], evidence: { x: 1 } }) });
  await run(d.routes, 'POST /api/slang');
  const e = last(d.calls).body.entry;
  ok('A3 新增：status 只认 candidate，其余一律 confirmed；sources 去空转字符串；evidence 非数组落 []，来源标 manual',
    e.status === 'candidate' && JSON.stringify(e.sources) === '["a","3"]'
    && Array.isArray(e.evidence) && e.evidence.length === 0 && e.source === 'manual', JSON.stringify(e));
  ok('A3b 入库后必须 saveSlangStore（只改内存 = 重启就没了）', d.calls.save === 1 && d.entries.length === 5, `${d.calls.save}/${d.entries.length}`);
  ok('A3c 日志带内容原话', d.calls.log[0] === '控制台：新增黑话「泰裤辣」', String(d.calls.log[0]));
}
{
  const d = mk({ readBody: async () => ({ content: '嘎嘎', status: 'confirmed' }) });
  await run(d.routes, 'POST /api/slang');
  ok('A3d status 传 confirmed 时同样落 confirmed（不是被默认值覆盖）', last(d.calls).body.entry.status === 'confirmed', String(last(d.calls).body.entry.status));
}

// ── B 清空 ───────────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ status: 'candidat' }) });
  await run(d.routes, 'POST /api/slang/clear');
  ok('B1 非法 status → 400，一条都不删（错别字不能当「清空全部」）',
    last(d.calls).code === 400 && d.entries.length === 4 && d.calls.save === 0, `code=${last(d.calls).code} 剩 ${d.entries.length}`);
}
{
  const d = mk({ readBody: async () => ({ status: 'candidate' }) });
  d.deps.slangWindows.set('group:1', [1]);
  d.deps.slangExtractionCooldowns.set('group:1', 1);
  await run(d.routes, 'POST /api/slang/clear');
  ok('B2 按 status 删：只删该状态，其余保留', last(d.calls).body.removedCount === 2 && d.entries.length === 2 && d.entries.every((e) => e.status !== 'candidate'), JSON.stringify(d.entries.map((e) => e.status)));
  ok('B2b 按 status 删时不许清窗口/冷却（那是「全清」才该做的事）',
    d.deps.slangWindows.size === 1 && d.deps.slangExtractionCooldowns.size === 1, `${d.deps.slangWindows.size}/${d.deps.slangExtractionCooldowns.size}`);
  ok('B2c 日志写明删的是哪个 status', d.calls.log[0] === '控制台：清空黑话 2 条（candidate）', String(d.calls.log[0]));
}
{
  const d = mk({ readBody: async () => ({}) });
  d.deps.slangWindows.set('group:1', [1]);
  d.deps.slangExtractionCooldowns.set('group:1', 1);
  d.deps.slangSubmitTimes.set('group:1', 1);
  d.deps.slangResearchingIds.add('s2');
  await run(d.routes, 'POST /api/slang/clear');
  ok('B3 留空 = 全清，并同步清掉四个窗口/冷却（否则「删了又回来」）',
    last(d.calls).body.removedCount === 4 && d.entries.length === 0
    && d.deps.slangWindows.size === 0 && d.deps.slangExtractionCooldowns.size === 0
    && d.deps.slangSubmitTimes.size === 0 && d.deps.slangResearchingIds.size === 0,
    `${d.entries.length}/${d.deps.slangWindows.size}/${d.deps.slangExtractionCooldowns.size}/${d.deps.slangSubmitTimes.size}/${d.deps.slangResearchingIds.size}`);
}
{
  const d = mk({ readBody: async () => ({}) });
  await run(d.routes, 'POST /api/slang/clear');
  ok('B3b 全清时日志不带 status 括号', d.calls.log[0] === '控制台：清空黑话 4 条', String(d.calls.log[0]));
}

// ── C 批量删 ─────────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ ids: ['s1', 's9'] }) });
  await run(d.routes, 'POST /api/slang/batch-delete');
  ok('C1 按 ids 删：只删命中的，计数按差算', last(d.calls).body.removedCount === 1 && d.entries.length === 3, JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ ids: ['nope'] }) });
  await run(d.routes, 'POST /api/slang/batch-delete');
  ok('C2 一条都没命中 → 404（不是 ok:0，否则控制台报「删除成功」而库没动）',
    last(d.calls).code === 404 && d.calls.save === 0, `code=${last(d.calls).code}`);
}
{
  const d = mk({ readBody: async () => ({ ids: [], status: 'candidat' }) });
  await run(d.routes, 'POST /api/slang/batch-delete');
  ok('C3 ids 为空时 status 要校验：非法 → 400 且不删', last(d.calls).code === 400 && d.entries.length === 4, `code=${last(d.calls).code}`);
}
{
  const d = mk({ readBody: async () => ({}) });
  await run(d.routes, 'POST /api/slang/batch-delete');
  ok('C4 ids 与 status 都没有 → 400「请提供 ids 或 status」', last(d.calls).code === 400 && last(d.calls).body.error === '请提供 ids 或 status', JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ ids: [], status: 'rejected' }) });
  await run(d.routes, 'POST /api/slang/batch-delete');
  ok('C5 按 status 删：计数 + 日志带（status）',
    last(d.calls).body.removedCount === 1 && d.entries.length === 3 && d.calls.log[0] === '控制台：批量删除黑话 1 条（rejected）', String(d.calls.log[0]));
}
{
  const d = mk({ readBody: async () => ({ ids: ['s1'] }) });
  await run(d.routes, 'POST /api/slang/batch-delete');
  ok('C6 按 ids 删时日志不带（status）', d.calls.log[0] === '控制台：批量删除黑话 1 条', String(d.calls.log[0]));
}

// ── D 批量确认 ───────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ ids: [] }) });
  await run(d.routes, 'POST /api/slang/batch-confirm');
  ok('D1 没选任何一条 → 400', last(d.calls).code === 400 && d.calls.save === 0, `code=${last(d.calls).code}`);
}
{
  const d = mk({ readBody: async () => ({ ids: ['s1', 's2', 's9', 's4'] }) });
  await run(d.routes, 'POST /api/slang/batch-confirm');
  const b = last(d.calls).body;
  const byId = Object.fromEntries(b.skipped.map((s) => [s.id, s.reason]));
  ok('D2 三种跳过各自记清理由：不存在 / 不是候选 / 缺少含义',
    b.confirmedCount === 1 && b.skippedCount === 3
    && byId.s9 === '不存在' && byId.s1 === '不是候选' && byId.s2 === '缺少含义', JSON.stringify(b));
  ok('D2b 确认成功的那条必须真改成 confirmed 并打 updatedAt，且落盘',
    d.entries.find((e) => e.id === 's4').status === 'confirmed'
    && typeof d.entries.find((e) => e.id === 's4').updatedAt === 'string' && d.calls.save === 1, JSON.stringify(d.entries[2]));
  ok('D2c 没释义的候选不许被确认（没释义注入上下文 = 教她瞎用）', d.entries.find((e) => e.id === 's2').status === 'candidate', String(d.entries.find((e) => e.id === 's2').status));
}
{
  const d = mk({ readBody: async () => ({ ids: ['s1'] }) });
  await run(d.routes, 'POST /api/slang/batch-confirm');
  ok('D3 一条都没确认 → 不落盘（避免每次点一遍就写一次盘）', d.calls.save === 0 && last(d.calls).body.confirmedCount === 0, String(d.calls.save));
}
{
  // 只有空白字符的释义等于没释义：判据必须是「缺 或 去空白后为空」，
  // 写成 `!meaning && !trim()` 就会把这类候选确认掉（没释义注入上下文 = 教她瞎用）。
  const d = mk({ readBody: async () => ({ ids: ['s5'] }) });
  d.setEntries([{ id: 's5', content: '糊弄', status: 'candidate', meaning: '   ' }]);
  await run(d.routes, 'POST /api/slang/batch-confirm');
  ok('D3b 释义只有空格 → 仍算缺少含义，不许确认',
    last(d.calls).body.confirmedCount === 0 && last(d.calls).body.skipped[0].reason === '缺少含义'
    && d.entries[0].status === 'candidate', JSON.stringify(last(d.calls).body));
}
{
  const ids = Array.from({ length: 30 }, (_, i) => `x${i}`);
  const d = mk({ readBody: async () => ({ ids }) });
  await run(d.routes, 'POST /api/slang/batch-confirm');
  ok('D4 跳过明细回前 20 条（响应体不能跟着条数涨）', last(d.calls).body.skipped.length === 20 && last(d.calls).body.skippedCount === 30, String(last(d.calls).body.skipped.length));
}

// ── E 批量拒绝 ───────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ ids: ['s1', 's3', 'nope'] }) });
  await run(d.routes, 'POST /api/slang/batch-reject');
  ok('E1 只数真正改状态的：已拒绝的不重复计，不存在的静默跳过',
    last(d.calls).body.rejectedCount === 1 && d.entries.find((e) => e.id === 's1').status === 'rejected' && d.calls.save === 1,
    JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ ids: ['s3'] }) });
  await run(d.routes, 'POST /api/slang/batch-reject');
  ok('E2 全是已拒绝 → 0 条且不落盘', last(d.calls).body.rejectedCount === 0 && d.calls.save === 0, String(d.calls.save));
}
{
  const d = mk({ readBody: async () => ({ ids: [] }) });
  await run(d.routes, 'POST /api/slang/batch-reject');
  ok('E3 没选任何一条 → 400', last(d.calls).code === 400, String(last(d.calls).code));
}

// ── F 手动提取 ───────────────────────────────────────────────────────────────
{
  const d = mk();
  d.deps.cfg.slang = { enabled: false };
  await run(d.routes, 'POST /api/slang/extract');
  ok('F1 slang.enabled=false 时明确拒绝（400），不排队空转', last(d.calls).code === 400 && d.calls.queued.length === 0, JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({ key: 'group:7' }) });
  d.deps.slangWindows.set('group:7', [1]);
  d.deps.slangWindows.set('group:8', [2]);
  await run(d.routes, 'POST /api/slang/extract');
  ok('F2 指定 key 且有窗口 → 就学那一个（不是随便挑第一个）', last(d.calls).body.key === 'group:7' && d.calls.queued.length === 1, JSON.stringify(last(d.calls).body));
  // 入队的是个闭包，得真跑一次才知道它把 key 传对了没（只断言「排了一个任务」等于没测）
  ok('F2b 入队的任务真去跑那个 key（闭包不是空转）', JSON.stringify(d.calls.queued[0]()) === '{"ran":"group:7"}', JSON.stringify(d.calls.queued[0]()));
}
{
  const d = mk({ readBody: async () => ({ key: 'group:7' }) });
  d.deps.slangWindows.set('group:8', [2]);
  await run(d.routes, 'POST /api/slang/extract');
  ok('F3 指定 key 但窗口不在 → 回落第一个可用窗口，并如实回报哪个 key',
    last(d.calls).body.key === 'group:8' && d.calls.queued.length === 1, JSON.stringify(last(d.calls).body));
}
{
  const d = mk({ readBody: async () => ({}) });
  await run(d.routes, 'POST /api/slang/extract');
  ok('F4 一个窗口都没有 → 400「当前没有可学习消息窗口」，不排队', last(d.calls).code === 400 && d.calls.queued.length === 0, JSON.stringify(last(d.calls).body));
}

// ── G 手动研究 ───────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ ids: ['s2', 's1'] }) });
  await run(d.routes, 'POST /api/slang/research');
  ok('G1 指定 ids 时只取「候选」交集：已确认的 s1 不重研究', last(d.calls).body.count === 1 && d.calls.queued.length === 1, JSON.stringify(last(d.calls).body));
  ok('G1b 入队的任务拿到的是那 1 条候选（不是空数组也不整库）', d.calls.queued[0]().ran === 1, JSON.stringify(d.calls.queued[0]()));
}
{
  const d = mk({ readBody: async () => ({}) });
  await run(d.routes, 'POST /api/slang/research');
  ok('G2 不给 ids：只挑「候选且没释义」的（s4 有释义不重研究，s2 没释义要研究）', last(d.calls).body.count === 1, JSON.stringify(last(d.calls).body));
}
{
  const many = Array.from({ length: 80 }, (_, i) => ({ id: `c${i}`, content: `t${i}`, status: 'candidate', meaning: '', count: i }));
  const d = mk({ readBody: async () => ({}) });
  d.setEntries(many);
  await run(d.routes, 'POST /api/slang/research');
  ok('G3 候选很多时只取出现次数最高的 50 条（不许把整库塞进学习会话）', last(d.calls).body.count === 50, String(last(d.calls).body.count));
}
{
  const d = mk({ readBody: async () => ({}) });
  d.setEntries([{ id: 'a', content: 'x', status: 'confirmed', meaning: 'y' }]);
  await run(d.routes, 'POST /api/slang/research');
  ok('G4 没有可研究的候选 → 400，不排队', last(d.calls).code === 400 && d.calls.queued.length === 0, JSON.stringify(last(d.calls).body));
}

// ── H 系统配置 ───────────────────────────────────────────────────────────────
{
  const d = mk({ readBody: async () => ({ extractMinMessages: '0', extractCooldownMs: '-5', injectMax: '99', admitMinCount: '0', researchMinCount: '0', staleCandidateDays: '9999', maxEntries: '1' }) });
  await run(d.routes, 'POST /api/slang/config');
  const saved = d.calls.write[0][1].slang;
  ok('H1 每个数字都要夹紧：extractMin≥1 / cooldown≥0 / injectMax≤30 / admit 下限默认 3 / research 下限默认 10 / stale≤365 / maxEntries≥100',
    saved.extractMinMessages === 1 && saved.extractCooldownMs === 0 && saved.injectMax === 30
    && saved.admitMinCount === 3 && saved.researchMinCount === 10 && saved.staleCandidateDays === 365 && saved.maxEntries === 100,
    JSON.stringify(saved));
}
{
  const d = mk({ readBody: async () => ({ extractMinMessages: 'abc', injectMax: 'x', admitMinCount: '', researchMinCount: null }) });
  await run(d.routes, 'POST /api/slang/config');
  const saved = d.calls.write[0][1].slang;
  ok('H2 非数字回落各自默认：min 1 / research 10 / admit 3（不是 NaN 也不是 0）',
    saved.extractMinMessages === 1 && saved.injectMax === 1 && saved.admitMinCount === 3 && saved.researchMinCount === 10, JSON.stringify(saved));
}
{
  const d = mk({ readBody: async () => ({ enabled: 'yes', autoResearch: 'true', workspaceTitle: '   ' }) });
  await run(d.routes, 'POST /api/slang/config');
  const saved = d.calls.write[0][1].slang;
  ok('H3 enabled 非布尔按 ===true 折算（字符串 "yes" 不能当开闸）、autoResearch 同理、空工作区名回落默认',
    saved.enabled === false && saved.autoResearch === false && saved.workspaceTitle === 'QQ 黑话学习', JSON.stringify(saved));
}
{
  const d = mk({ readBody: async () => ({ enabled: true, autoResearch: true }) });
  await run(d.routes, 'POST /api/slang/config');
  const saved = d.calls.write[0][1].slang;
  ok('H3b 真布尔 true 原样保存（不被折算成 false）', saved.enabled === true && saved.autoResearch === true, JSON.stringify(saved));
}
{
  const d = mk({ readBody: async () => ({ inferenceThresholds: [1, 2, 3], injectMax: 9 }) });
  await run(d.routes, 'POST /api/slang/config');
  const saved = d.calls.write[0][1].slang;
  ok('H4 旧字段 inferenceThresholds 读到就清掉（留着会让下一个人以为它生效）', !('inferenceThresholds' in saved) && saved.injectMax === 9, JSON.stringify(saved));
}
{
  const d = mk({ readBody: async () => ({ injectMax: 9 }) });
  await run(d.routes, 'POST /api/slang/config');
  ok('H5 写盘落 ROOT/config.json，且内存里的 cfg.slang 同步（不同步 = 重启前所有改动都不生效）',
    d.calls.write[0][0] === '/repo/config.json' && d.deps.cfg.slang.injectMax === 9
    && last(d.calls).body.config.injectMax === 9, JSON.stringify(d.calls.write[0][0]));
}
{
  const d = mk({ readBody: async () => ({ learnerPreset: '另一个预设' }) });
  await run(d.routes, 'POST /api/slang/config');
  ok('H6 学习 preset 变了 → 重置学习会话（不重置会拿旧人格继续学）且日志说清原因',
    d.calls.invalidate === 1 && d.calls.log.includes('黑话学习 preset 已变更，已重置学习会话'), JSON.stringify(d.calls.log));
}
{
  const d = mk({ readBody: async () => ({ workspaceTitle: '新工作区' }) });
  await run(d.routes, 'POST /api/slang/config');
  ok('H6b 工作区名变了 → 同样重置，且不回退到 preset 那条分支', d.calls.invalidate === 1 && d.calls.log.includes('黑话学习工作区名已变更，已重置学习会话'), JSON.stringify(d.calls.log));
}
{
  const d = mk({ readBody: async () => ({ injectMax: 8 }) });
  await run(d.routes, 'POST /api/slang/config');
  ok('H7 只改数字 → 不许重置学习会话（白重置等于丢掉正在学的上下文）', d.calls.invalidate === 0, String(d.calls.invalidate));
}
{
  const d = mk({ readBody: async () => ({ learnerPreset: '' }) });
  d.deps.cfg.slang.learnerPreset = '';
  await run(d.routes, 'POST /api/slang/config');
  ok('H7b preset 传原值（都是空）→ 不算变更，不重置', d.calls.invalidate === 0, String(d.calls.invalidate));
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { console.error('失败：' + fails.join('、')); process.exit(1); }