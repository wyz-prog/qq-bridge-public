// 微型搬运工厂批量直测（第 16 批）：10 个单函数模块。
import assert from 'node:assert/strict';

import { createFlushToolAuthPending } from '../src/bridge-flush-tool-auth-pending.js';
import { createPruneMemeJobs } from '../src/bridge-prune-meme-jobs.js';
import { createBuildClosingNudgeLine } from '../src/bridge-build-closing-nudge-line.js';
import { createBuildSdkOutSegments } from '../src/bridge-build-sdk-out-segments.js';
import { createPruneVideoJobs } from '../src/bridge-prune-video-jobs.js';
import { createRoleHintForMode } from '../src/bridge-role-hint-for-mode.js';
import { createPluginProxyMarkFail } from '../src/bridge-plugin-proxy-mark-fail.js';
import { createSaveInitialPrompts } from '../src/bridge-save-initial-prompts.js';
import { createCompactionTriggerTokens } from '../src/bridge-compaction-trigger-tokens.js';
import { createHealTokenIfStale } from '../src/bridge-heal-token-if-stale.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) flushToolAuthPending
{
  const sent = [];
  let saved = 0;
  const rows = [
    { tool: 'qq_send_file', status: 'pending', args: '{"a":1}', expiresAt: Date.now() + 60000 },
    { tool: 'already', status: 'pending', notifiedAt: 1, expiresAt: Date.now() + 60000 },
    { tool: 'expired', status: 'pending', expiresAt: Date.now() - 1 },
    { tool: 'done', status: 'approved' },
    null,
    { tool: 'emptyArgs', status: 'pending', args: '{}', expiresAt: Date.now() + 1000 },
    { tool: 'willFail', status: 'pending', expiresAt: Date.now() + 1000 },
  ];
  const f = createFlushToolAuthPending({
    readToolPending: () => rows,
    sendToQQ: async (key, text) => {
      if (key === 'private:9' && text.includes('willFail')) throw new Error('发不出去');
      sent.push({ key, text });
    },
    saveToolPending: () => { saved += 1; },
    cfg: { ownerQQ: '9' },
  });
  await f();
  assert.equal(sent.length, 2, '只推真正待批的两条（一条带参数、一条空参数）');
  assert.equal(sent[0].key, 'private:9');
  assert.match(sent[0].text, /小吉想用 qq_send_file（\{"a":1\}）/);
  assert.match(sent[1].text, /小吉想用 emptyArgs，同意回「同意」/);
  assert.ok(rows[0].notifiedAt > 0, '推过的要打点');
  assert.ok(rows[5].notifiedAt > 0, '空参数那条也推成功了，要打点');
  assert.equal(rows[6].notifiedAt, undefined, '发失败的不能打点');
  assert.equal(saved, 1);
  const noOwner = createFlushToolAuthPending({ readToolPending: () => { throw new Error('不该读'); }, sendToQQ: async () => {}, saveToolPending: () => {}, cfg: {} });
  await noOwner(); // 没主人就别动
  const trim = createFlushToolAuthPending({
    readToolPending: () => [{ tool: 'x', status: 'pending', args: 'y'.repeat(300), expiresAt: Date.now() + 1 }],
    sendToQQ: async (k, t) => sent.push({ key: k, text: t }),
    saveToolPending: () => {},
    cfg: { ownerQQ: '9' },
  });
  await trim();
  assert.match(sent[2].text, /（y{160}）/);
  ok('flushToolAuthPending：只推未通知未过期的、失败不打点、参数截 160 字');
}

// 2) pruneMemeJobs
{
  const mk = (entries, ttl, keep) => {
    const jobs = new Map(entries);
    const f = createPruneMemeJobs({ memeJobs: jobs, MEME_JOB_TTL_MS: ttl, MEME_JOB_KEEP: keep });
    return { jobs, f };
  };
  const now = Date.now();
  const a = mk([
    ['old', { status: 'done', finishedAt: now - 10 * 86400_000 }],
    ['fresh', { status: 'done', finishedAt: now }],
    ['running', { status: 'running', createdAt: now - 10 * 86400_000 }],
    ['pending', { status: 'done', noticePending: true, finishedAt: now - 10 * 86400_000 }],
    ['noTs', { status: 'done' }],
  ], 86400_000, 100);
  assert.equal(a.f(), true);
  assert.equal(a.jobs.has('old'), false, '超 TTL 删');
  assert.equal(a.jobs.has('fresh'), true);
  assert.equal(a.jobs.has('running'), true, '在跑的不删');
  assert.equal(a.jobs.has('pending'), true, '还有回执没发的不删');
  assert.equal(a.jobs.has('noTs'), true, '没时间戳当 0 不按 TTL 删');
  assert.equal(a.f(), false, '没事可做就 false');
  const b = mk([
    ['j1', { status: 'done', createdAt: now }],
    ['j2', { status: 'done', createdAt: now }],
    ['j3', { status: 'running' }],
    ['j4', { status: 'done' }],
  ], 86400_000, 2);
  assert.equal(b.f(), true);
  assert.equal(b.jobs.size, 2, '超 KEEP 按插入顺序裁');
  assert.equal(b.jobs.has('j1'), false);
  assert.equal(b.jobs.has('j3'), true, '在跑的跳过不删，所以先删 j1/j2 里能删的');
  ok('pruneMemeJobs：TTL + KEEP 两道裁剪，running/待回执豁免');
}

// 3) buildClosingNudgeLine
{
  const logs = [];
  const mk = (cfg, recent, roast = null, hit = {}) => createBuildClosingNudgeLine({
    pickRoastProbe: () => roast,
    detectClosing: () => hit,
    buildClosingNudge: (o) => (o.explicit ? '明确收尾' : o.soft ? '软收尾' : ''),
    log: (m) => logs.push(m),
    cfg,
  });
  const recent = [{ sender: '对方', text: '我去睡了', time: Date.now() }];
  assert.equal(mk({ socialV2: { closing: { enabled: false } } }, recent)('private:1', { recentMessages: recent }), '', '关掉就空');
  assert.equal(mk({}, recent)('group:1', { recentMessages: recent }), '', '只有私聊做收尾');
  assert.equal(mk({}, recent)('weird:9', { recentMessages: recent }), '', '未知场所键不走收尾');
  assert.equal(mk({}, recent, { why: 'roast' })('private:1', { recentMessages: recent }), '', '有烤问点就留给烤问');
  const okF = mk({}, recent, null, { explicit: true, word: '睡了' });
  assert.equal(okF('private:1', { recentMessages: recent }), '明确收尾');
  assert.match(logs[0], /\[收尾\] private:1 「对方」命中明确收尾（睡了），注入 4 字/);
  const softF = mk({}, recent, null, { soft: true, word: '先忙' });
  assert.equal(softF('private:1', { recentMessages: recent }), '软收尾');
  assert.match(logs[1], /命中软收尾（先忙）/);
  const weakF = mk({}, recent, null, { soft: true, weak: true, word: '嗯' });
  weakF('private:1', { recentMessages: recent });
  assert.match(logs[2], /命中弱收尾（嗯）/);
  const noHit = mk({}, recent, null, {});
  assert.equal(noHit('private:1', { recentMessages: recent }), '', '没命中不出力');
  const tooOld = mk({}, [{ sender: '对方', text: '晚安', time: Date.now() - 3 * 3600_000 }], null, { explicit: true });
  assert.equal(tooOld('private:1', { recentMessages: [{ sender: '对方', text: '晚安', time: Date.now() - 3 * 3600_000 }] }), '', '两小时前的晚安不算');
  const onlySelf = mk({}, [], null, { explicit: true });
  assert.equal(onlySelf('private:1', { recentMessages: [{ isSelf: true, text: '睡吧', time: Date.now() }, { sender: '我', text: 'x', time: Date.now() }] }), '', '自己说的不拿来收尾');
  const emptyNudge = mk({}, recent, null, { explicit: true });
  const noBuild = createBuildClosingNudgeLine({
    pickRoastProbe: () => null, detectClosing: () => ({ explicit: true }), buildClosingNudge: () => '', log: () => {}, cfg: {},
  });
  assert.equal(noBuild('private:1', { recentMessages: recent }), '', '兜底文案为空就不注入也不打日志');
  assert.ok(emptyNudge);
  const roastCfgOff = mk({ socialV2: { roast: { enabled: false } } }, recent, { why: 'x' })('private:1', { recentMessages: recent });
  assert.equal(typeof roastCfgOff, 'string', '关掉烤问时正常走收尾');
  const lookback = createBuildClosingNudgeLine({
    pickRoastProbe: (msgs, opt) => { assert.equal(opt.lookback, 3); return null; },
    detectClosing: () => ({ explicit: true }), buildClosingNudge: () => 'n', log: () => {}, cfg: { socialV2: { roast: { lookback: 3 } } },
  });
  assert.equal(lookback('private:1', { recentMessages: recent }), 'n');
  const lookbackClamp = createBuildClosingNudgeLine({
    pickRoastProbe: (msgs, opt) => { assert.equal(opt.lookback, 8); return null; },
    detectClosing: () => ({ explicit: true }), buildClosingNudge: () => 'n', log: () => {}, cfg: { socialV2: { roast: { lookback: 0 } } },
  });
  assert.equal(lookbackClamp('private:1', { recentMessages: recent }), 'n', 'lookback 0 走 || 8 兜底变 8（现状，不是夹到 1）');
  const lookbackHi = createBuildClosingNudgeLine({
    pickRoastProbe: (msgs, opt) => { assert.equal(opt.lookback, 30); return null; },
    detectClosing: () => ({ explicit: true }), buildClosingNudge: () => 'n', log: () => {}, cfg: { socialV2: { roast: { lookback: 99 } } },
  });
  assert.equal(lookbackHi('private:1', { recentMessages: recent }), 'n', 'lookback 上限 30');
  const badRecent = mk({}, [], null, { explicit: true });
  assert.equal(badRecent('private:1', { recentMessages: 'notarray' }), '', 'recentMessages 不是数组就当空');
  ok('buildClosingNudgeLine：私聊限定 + 烤问让位 + 两小时新鲜度 + 三档收尾');
}

// 4) buildSdkOutSegments
{
  const calls = [];
  const f = createBuildSdkOutSegments({
    splitFaceText: (table, raw, opt) => {
      calls.push({ raw, max: opt.maxPerMessage });
      if (raw === 'plain') return [{ kind: 'text', text: 'hi' }];
      if (raw === 'mixed') return [{ kind: 'text', text: 'a' }, { kind: 'face', id: '12' }, { kind: 'text', text: '' }];
      if (raw === 'empty') return [];
      return [{ kind: 'text', text: 'x' }];
    },
    getFaceTable: () => ({ faces: [{ id: 12 }] }),
    stripUnknownFaceTags: (raw) => raw,
    pushSdkSegs: (segs, seg) => segs.push(seg),
    face: (id) => ({ type: 'face', data: { id } }),
    text: (t) => ({ type: 'text', data: { text: t } }),
    escapeCqText: (t) => `esc(${t})`,
    ensureFaceTableReadySync: () => calls.push({ ensured: true }),
    FACE_MAX_PER_MSG: 3,
  });
  assert.deepEqual(f('mixed'), [
    { type: 'text', data: { text: 'esc(a)' } },
    { type: 'face', data: { id: 12 } },
  ]);
  assert.equal(calls[0].ensured, true, '出站前先补载表情表');
  assert.equal(calls[1].max, 3);
  assert.deepEqual(f('plain'), [{ type: 'text', data: { text: 'esc(hi)' } }]);
  assert.deepEqual(f('empty'), [{ type: 'text', data: { text: '' } }], '空的也要给一段空文本，别发空消息数组');
  ok('buildSdkOutSegments：补载 → 切分 → 转义 → 空段兜底');
}

// 5) pruneVideoJobs
{
  const now = Date.now();
  const jobs = new Map([
    ['old', { status: 'done', createdAt: now - 30 * 86400_000 }],
    ['fresh', { status: 'done', createdAt: now }],
    ['running', { status: 'running' }],
  ]);
  const f = createPruneVideoJobs({ videoJobs: jobs, VIDEO_JOB_TTL_MS: 86400_000, VIDEO_JOB_KEEP: 10 });
  assert.equal(f(), true);
  assert.deepEqual([...jobs.keys()], ['fresh', 'running']);
  assert.equal(f(), false);
  const over = new Map([
    ['a', { status: 'done' }], ['b', { status: 'done' }], ['c', { status: 'done' }],
  ]);
  const f2 = createPruneVideoJobs({ videoJobs: over, VIDEO_JOB_TTL_MS: 86400_000, VIDEO_JOB_KEEP: 1 });
  assert.equal(f2(), true);
  assert.equal(over.size, 1);
  assert.equal(over.has('c'), true, '留下的必须是最新的');
  ok('pruneVideoJobs：TTL + KEEP 两道裁剪');
}

// 6) roleHintForMode
{
  const logs = [];
  const mk = (o) => createRoleHintForMode({
    selectRoleText: (raw, mode, opt) => { logs.push({ raw, mode, opt }); return o.selected; },
    truncateText: (t, n) => `${t.slice(0, n)}…`,
    buildConstitutionBlock: o.constitution ?? (() => '【宪法】'),
    resolveConstitutionConfig: (cfg) => cfg.constitution,
    roleRawContent: () => 'RAW',
    cfg: { constitution: 'C' },
    roleInjectMaxChars: 5,
    ROOT: 'D:/qq-bridge',
  });
  const f = mk({ selected: '一二三四五六七' });
  assert.equal(f('group', { a: 1 }), '【宪法】一二三四五…', '宪法在前、角色卡截断在后');
  assert.deepEqual(logs[0], { raw: 'RAW', mode: 'group', opt: { a: 1 } });
  const short = mk({ selected: '短' });
  assert.equal(short('private'), '【宪法】短');
  const none = mk({ selected: '' });
  assert.equal(none('group'), '', '没选中角色就空');
  const noConsti = mk({ selected: '角色', constitution: () => '' });
  assert.equal(noConsti('group'), '角色', '没有宪法就只给角色卡');
  const boomConsti = mk({ selected: '角色', constitution: () => { throw new Error('宪法文件坏了'); } });
  assert.equal(boomConsti('group'), '角色', '宪法读挂了不能连累角色卡');
  ok('roleHintForMode：宪法置顶、角色卡截断、异常退回角色卡');
}

// 7) pluginProxyMarkFail
{
  const logs = [];
  const store = {};
  let saves = 0;
  let state = { fails: 0, demotedUntil: 0 };
  const f = createPluginProxyMarkFail({
    log: (m) => logs.push(m),
    pluginProxyHealthLoad: () => store,
    pluginProxyHealthState: () => state,
    pluginProxyHealthSave: () => { saves += 1; },
    PLUGIN_PROXY_FAILS_TO_DEMOTE: 2,
    PLUGIN_PROXY_DEMOTE_MS: 120000,
  });
  f('p1', 'timeout');
  assert.equal(store.p1.fails, 1);
  assert.equal(store.p1.demotedUntil, 0, '没到阈值不降级');
  assert.equal(store.p1.lastWhy, 'timeout');
  assert.ok(store.p1.updatedAt, '要写时间戳');
  assert.equal(logs.length, 0);
  state = { fails: 1, demotedUntil: 5 };
  f('p1', 'x'.repeat(300));
  assert.equal(store.p1.fails, 2);
  assert.ok(store.p1.demotedUntil > Date.now(), '到阈值降级');
  assert.equal(store.p1.lastWhy.length, 200, '原因截 200 字');
  assert.match(logs[0], /连续失败 2 次 → 临时降级 2 分钟/);
  assert.equal(saves, 2);
  ok('pluginProxyMarkFail：计数、到阈值降级 2 分钟、原因截 200 字');
}

// 8) saveInitialPrompts
{
  const logs = [];
  const writes = [];
  const prompts = new Map([['group:1', { text: 'hi', createdAt: 1, updatedAt: 2 }], ['group:2', { text: 'yo' }]]);
  const f = createSaveInitialPrompts({
    log: (...a) => logs.push(a.join(' ')),
    initialPrompts: prompts,
    initialPromptsWritable: true,
    atomicWriteJson: (p, obj) => writes.push({ p, obj }),
    INITIAL_PROMPTS_FILE: 'IP.json',
  });
  assert.equal(f(), true);
  assert.equal(writes[0].p, 'IP.json');
  assert.deepEqual(writes[0].obj['group:1'], { text: 'hi', createdAt: 1, updatedAt: 2 });
  assert.deepEqual(writes[0].obj['group:2'], { text: 'yo', createdAt: 0, updatedAt: 0 }, '缺字段补 0');
  assert.equal(Object.getPrototypeOf(writes[0].obj), null, '无原型对象，防原型污染');
  const ro = createSaveInitialPrompts({
    log: (...a) => logs.push(a.join(' ')),
    initialPrompts: prompts,
    initialPromptsWritable: false,
    atomicWriteJson: () => { throw new Error('不该写'); },
    INITIAL_PROMPTS_FILE: 'IP.json',
  });
  assert.equal(ro(), false);
  assert.match(logs[0], /只读降级状态/);
  const boom = createSaveInitialPrompts({
    log: (...a) => logs.push(a.join(' ')),
    initialPrompts: prompts,
    initialPromptsWritable: true,
    atomicWriteJson: () => { throw new Error('盘满'); },
    INITIAL_PROMPTS_FILE: 'IP.json',
  });
  assert.equal(boom(), false);
  assert.match(logs[1], /保存会话初始提示词失败: 盘满/);
  ok('saveInitialPrompts：只读降级、无原型对象、写失败只留痕');
}

// 9) compactionTriggerTokens
{
  const policies = new Map([['p/m', 0.5]]);
  const models = new Map([['s1', { provider: 'p', model: 'm' }]]);
  const mk = (o = {}) => createCompactionTriggerTokens({
    loadCompactionPolicies: () => o.policies ?? policies,
    lastRoutedModel: (k) => (o.last === undefined ? null : o.last),
    modelWindowOf: (p, m) => (o.win === undefined ? 200000 : o.win),
    sessionModels: o.models ?? models,
  });
  assert.equal(mk()('s1', 'group:1'), 100000);
  assert.equal(mk({ policies: new Map() })('s1', 'group:1'), 0, '没策略就不压');
  // 新口径：缓存/sessionModels 优先，账本只兜底；要验「账本选型不命中/缺 model 返回 0」，
  // 必须先把 sessionModels 清空，否则会被 s1 的 p/m 兜住。
  assert.equal(mk({ models: new Map(), last: { provider: 'q', model: 'm' } })('s1', 'group:1'), 0, '没这个模型的策略');
  assert.equal(mk({ models: new Map(), last: { provider: 'p' } })('s1', 'group:1'), 0, '缺 model 也算没选型');
  assert.equal(mk({ win: 0 })('s1', 'group:1'), 0, '窗口未知算 0');
  assert.equal(mk()('s2', 'group:1'), 0, '会话没模型也不路由兜底');
  // sessionModels 优先，账本只在 models/缓存都空时兜底
  const ledgerFirst = mk({ last: { provider: 'p', model: 'm' } });
  assert.equal(ledgerFirst('s1', 'group:1'), 100000);
  const noLedger = mk({ last: null });
  models.set('s9', { provider: 'p', model: 'm' });
  assert.equal(noLedger('s9', 'group:9'), 100000, '账本没记就用 sessionModels');
  const boom = createCompactionTriggerTokens({
    loadCompactionPolicies: () => { throw new Error('策略文件炸'); },
    lastRoutedModel: () => null, modelWindowOf: () => 1, sessionModels: models,
  });
  assert.equal(boom('s1', 'k'), 0, '抛错一律 0，不能拖累主链');
  ok('compactionTriggerTokens：sessionModels/缓存优先、账本兜底，策略/窗口/选型三道 0 兜底');
}

// 10) healTokenIfStale
{
  const logs = [];
  let healAt = 0;
  const applied = [];
  const mk = (r, o = {}) => createHealTokenIfStale({
    resolveOneBotAuth: o.resolve ?? (async () => r),
    log: (...a) => logs.push(a.join(' ')),
    applyHealedTokens: async (x) => { if (o.applyThrows) throw new Error('写回炸了'); applied.push(x); },
    getTokenHealAt: () => healAt,
    setTokenHealAt: (v) => { healAt = v; },
    cfg: {},
  });
  await mk({ ok: false, error: 'cookie 过期' })('close 事件');
  assert.match(logs[0], /token 自愈失败（close 事件）：cookie 过期/);
  assert.ok(healAt > 0, '失败也要打节流点，别连爆');
  await mk({ ok: true, self: { user_id: 42 } })('心跳');
  assert.equal(logs.length, 1, '节流期内第二次直接返回');
  healAt = 0;
  await mk({ ok: true, self: { user_id: 42 } })('心跳');
  assert.equal(applied.length, 1);
  assert.match(logs[1], /自愈完成：账号 42（心跳）/);
  healAt = 0;
  await mk({ ok: true })('无 self');
  assert.match(logs[2], /账号 \?（无 self）/);
  healAt = 0;
  await mk({ ok: true }, { applyThrows: true })('写回');
  assert.match(logs[3], /token 自愈异常：写回炸了/);
  healAt = 0;
  await mk({}, { resolve: async () => { throw new Error('网络'); } })('抛错');
  assert.match(logs[4], /token 自愈异常：网络/);
  healAt = Date.now(); // 刚自愈过
  await mk({ ok: true })('立刻');
  assert.equal(logs.length, 5, '10 秒节流：close 连触发只自愈一次');
  ok('healTokenIfStale：10s 节流、失败/成功/无 self/异常四路');
}

console.log(`\n${n} 条全绿`);
