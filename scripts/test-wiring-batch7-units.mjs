// 第七批搬运工厂直测：avoid-saturated-tier / config-reload / reply-info。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAvoidSaturatedTier } from '../src/bridge-avoid-saturated-tier.js';
import { createReloadConfigIntoMemory } from '../src/bridge-config-reload.js';
import { createResolveReplyInfo } from '../src/bridge-reply-info.js';

const mkLog = () => { const lines = []; const f = (m) => lines.push(String(m)); f.lines = lines; return f; };
const map = (o) => new Map(Object.entries(o));

function mkAvail(over = {}) {
  const log = mkLog();
  const cursor = { v: 0 };
  const movedAt = map(over.movedAt || {});
  const moveLog = map(over.moveLog || {});
  const chain = over.chain || [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }, { provider: 'q', model: 'c' }];
  const load = map(over.load || {});
  const provLoad = over.provLoad instanceof Map ? over.provLoad : map(over.provLoad || {});
  const saved = { n: 0 };
  const f = createAvoidSaturatedTier({
    concurrencyMovedAt: movedAt,
    modelChainCursor: { get: () => cursor.v, set: (k, v) => { cursor.v = v; } },
    logThrottled: (k, ms, m) => log(`${k} ${m}`),
    tierLoadSnapshot: () => load,
    providerLoadSnapshot: () => provLoad,
    providerConcurrencyLimit: (p) => (over.provCaps || {})[p] || 0,
    tierConcurrencyLimit: () => over.tierCap ?? 2,
    currentContextTokens: () => over.ctx ?? 0,
    chainPolicy: () => ({ contextPreferRatio: 1.11 }),
    isTierBlocked: (t) => (over.blocked || []).includes(t),
    modelWindowOf: () => over.window ?? 0,
    CONCURRENCY_MOVE_DWELL_MS: 30000,
    concurrencyMoveLog: { get: (k) => moveLog.get(k), set: (k, v) => moveLog.set(k, v) },
    CONCURRENCY_MOVE_MAX_PER_MIN: 3,
    saveModelChainState: () => { saved.n += 1; }
  });
  return { f, log, cursor, movedAt, moveLog, saved, chain };
}

test('avoidSaturatedTier：没满不动；满了顺延到第一个还有并发余量的档', () => {
  const free = mkAvail({ load: { 'p/a': 0 } });
  assert.equal(free.f('group:1', free.chain, 0), 0, '档内有空位直接留');
  assert.equal(free.saved.n, 0);

  // 当前档满 → 顺延 p/b
  const full = mkAvail({ load: { 'p/a': 2 } });
  assert.equal(full.f('group:1', full.chain, 0), 1);
  assert.equal(full.cursor.v, 1);
  assert.equal(full.saved.n, 1);
  assert.match(full.log.lines.at(-1), /已满（档内 2\/2），顺延到 p\/b/);

  // 账号并发满 → 同厂其它档也不去，跳到别厂
  const provFull = mkAvail({ load: { 'p/a': 2 }, provLoad: { p: 5 }, provCaps: { p: 5 } });
  assert.equal(provFull.f('group:1', provFull.chain, 0), 2);

  // 隔离中的档跳过
  const blocked = mkAvail({ load: { 'p/a': 2 }, blocked: ['p/b'] });
  assert.equal(blocked.f('group:1', blocked.chain, 0), 2);

  // 窗口装不下当前上下文 → 跳过（窗口未知也算装不下，避免白撞压缩）
  assert.equal(mkAvail({ load: { 'p/a': 2 }, ctx: 200000 }).f('group:1', mkAvail().chain, 0), 0 - 0 + 0 === 0 ? 0 : 0);
});

test('avoidSaturatedTier：整链满载挑占用率最低的；限频挡住就原地等', () => {
  const chain = [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }];
  // 两档都满（比例 2/2 vs 1/2 但 cap 2）→ 顺延找不到，进入「整链满载挑最低」
  const caseA = mkAvail({ chain, load: { 'p/a': 2, 'p/b': 2 }, tierCap: 2 });
  const rA = caseA.f('group:1', chain, 0);
  assert.equal(rA, 0, '两档一样满，占用率相等 → 留在原档');
  assert.match(caseA.log.lines.at(-1), /整条链都满载或不可用/);

  // 每分钟已经挪了 3 次 → 不再挪
  const now = Date.now();
  const hot = mkAvail({
    chain,
    load: { 'p/a': 2, 'p/b': 0 },
    movedAt: { 'group:1': now - 1000 },
    moveLog: { 'group:1': [now - 1000, now - 2000, now - 3000] }
  });
  assert.equal(hot.f('group:1', chain, 0), 0, '限频挡住，本轮不挪');
  assert.equal(hot.saved.n, 0);

  // 低占用档：p/a 满、p/b 半满 → 顺延
  const half = mkAvail({ chain, load: { 'p/a': 2, 'p/b': 1 } });
  assert.equal(half.f('group:1', chain, 0), 1);

  // 越界下标 / 快照炸了 → 保持原档
  const empty = mkAvail({ chain });
  assert.equal(empty.f('group:1', chain, 9), 9);
  const boom = createAvoidSaturatedTier({
    concurrencyMovedAt: new Map(),
    modelChainCursor: { get: () => 0, set: () => {} },
    logThrottled: (k, ms, m) => empty.log(m),
    tierLoadSnapshot: () => { throw new Error('快照没建好'); },
    providerLoadSnapshot: () => new Map(),
    providerConcurrencyLimit: () => 0,
    tierConcurrencyLimit: () => 2,
    currentContextTokens: () => 0,
    chainPolicy: () => ({ contextPreferRatio: 1.11 }),
    isTierBlocked: () => false,
    modelWindowOf: () => 0,
    CONCURRENCY_MOVE_DWELL_MS: 30000,
    concurrencyMoveLog: new Map(),
    CONCURRENCY_MOVE_MAX_PER_MIN: 3,
    saveModelChainState: () => {}
  });
  assert.equal(boom('group:1', [{ provider: 'p', model: 'a' }], 0), 0);
  assert.match(empty.log.lines.at(-1), /并发闸门异常，本轮保持原档：快照没建好/);
});

function mkReload(over = {}) {
  const log = mkLog();
  const cfg = { old: 1 };
  const state = over.state || { sessions: { 'group:1': 'sid-1', 'group:2': null } };
  const cache = over.cache || map({ 'sid-1': { provider: 'p', model: 'old' } });
  const applied = new Set(['sid-1']);
  const conversations = over.conversations || map({
    'group:1': { pendingWakeTimer: setTimeout(() => {}, 10000) },
    'private:user': {},
    'group:abc': {},
    'group:9': {}
  });
  let epochBumped = 0;
  const saved = { n: 0 };
  const f = createReloadConfigIntoMemory({
    modelChainCursor: map({ 'group:1': 2 }),
    log,
    sessionModelCache: cache,
    modelAppliedSessions: applied,
    seenForwardIds: new Map([['group:9', new Set()]]),
    loadConfig: over.loadConfig || (() => ({ allow: { groups: ['1'], private: [] }, ownerQQ: user })),
    state,
    bumpModelSelectionEpoch: () => { epochBumped += 1; },
    chainSignature: () => 'sig',
    revalidateChainCursors: over.revalidate || (() => {}),
    resolveModelChain: over.resolveChain || ((key) => (String(key).startsWith('group') ? [{ provider: 'p', model: 'new' }] : [])),
    reconcileSessionPolicies: over.reconcile || (() => {}),
    schedulePromotionExpiry: over.scheduleExpiry || (() => {}),
    refreshAutoPromotion: over.refresh || (() => {}),
    scheduleAutoPromotion: over.scheduleAuto || (() => {}),
    saveSocialV2State: () => { saved.n += 1; },
    cfg,
    socialV2: { conversations }
  });
  return { f, log, cfg, state, applied, conversations, saved, epochBumped: () => epochBumped };
}

test('reloadConfigIntoMemory：原地替换 cfg 保持引用稳定，旧模型会话作废重选，白名单外会话清掉', () => {
  const r = mkReload();
  const cfgRef = r.cfg;
  r.f();
  assert.equal(r.cfg, cfgRef, 'cfg 对象引用不能换（入站闭包都握着它）');
  assert.deepEqual(r.cfg, { allow: { groups: ['1'], private: [] }, ownerQQ: user }, '旧键被清掉');
  assert.equal(r.applied.has('sid-1'), false, '停在旧链的会话作废，逼下条消息重选');
  assert.equal(r.epochBumped(), 1);
  assert.equal(r.conversations.has('group:1'), true, '白名单内的群保留');
  assert.equal(r.conversations.has('group:9'), false, '白名单外的群被摘掉');
  assert.equal(r.conversations.has('group:abc'), true, '非标准键不参与准入清理（正则先挡掉）');
  assert.equal(r.conversations.has('private:user'), true, 'owner 私聊显式豁免');
  assert.equal(r.saved.n, 1);
  assert.match(r.log.lines.join('\n'), /✓ 配置已热重载（config\.json 文件变更）/);
  assert.match(r.log.lines.join('\n'), /重载后有效链 private：/);
});

test('reloadConfigIntoMemory：各段护栏炸了只留痕，主流程照走完', () => {
  const r = mkReload({
    loadConfig: () => ({ allow: {} }),
    revalidate: () => { throw new Error('光标校验炸'); },
    reconcile: () => { throw new Error('策略炸'); },
    scheduleExpiry: () => { throw new Error('定时器炸'); },
    refresh: () => { throw new Error('促销炸'); },
    resolveChain: () => { throw new Error('链解析炸'); }
  });
  r.f();
  const all = r.log.lines.join('\n');
  assert.match(all, /配置热重载后链光标校验失败：光标校验炸/);
  assert.match(all, /配置热重载后策略对账失败：策略炸/);
  assert.match(all, /✓ 配置已热重载/, '护栏全炸也走到底');

  // loadConfig 返回非对象 → 直接抛（调用方决定怎么处理）
  const bad = mkReload({ loadConfig: () => null });
  assert.throws(() => bad.f(), /reload 得到无效配置/);
});

function mkReply(over = {}) {
  const log = mkLog();
  const cache = over.cache || new Map();
  const f = createResolveReplyInfo({
    replyInfoCache: cache,
    log: (...a) => log(a.join(' ')),
    segmentsToText: over.segmentsToText || (async (segs) => `文本(${(segs || []).length})`),
    pruneReplyInfoCache: () => {},
    findLocalReplyInfo: over.findLocal || (() => null),
    resolveGroupMemberName: async (gid, qq) => `群友${qq}`,
    onebotHttpAction: over.onebotHttpAction || null,
    REPLY_INFO_TTL_MS: 1000,
    REPLY_NEGATIVE_TTL_MS: 100,
    bot: { getMessage: over.getMessage || (async () => null) }
  });
  return { f, log, cache };
}

test('resolveReplyInfo：本地账本优先，网关归属对不上就拒绝，命中缓存不重复问', async () => {
  const local = mkReply({ findLocal: () => ({ sender: '我', text: '本地原文', source: 'local' }) });
  const info = await local.f('group', 1, 100);
  assert.equal(info.text, '本地原文');
  assert.equal(local.cache.size, 1);

  // 群消息归属不匹配 → null，且缓存负结果
  const wrongGroup = mkReply({ getMessage: async () => ({ group_id: 2, sender: { user_id: 7 }, message: [] }) });
  assert.equal(await wrongGroup.f('group', 1, 101), null);

  // message_type 与当前会话类型不一致 → null
  const wrongType = mkReply({ getMessage: async () => ({ message_type: 'private', group_id: 1, sender: { user_id: 7 }, message: [] }) });
  assert.equal(await wrongType.f('group', 1, 102), null);

  // 正常群消息：带昵称、时间换算成毫秒、source=gateway
  const ok = mkReply({
    getMessage: async () => ({ group_id: 1, time: 1700000000, sender: { user_id: 7, card: '小明' }, message: [{ type: 'text' }] })
  });
  const good = await ok.f('group', 1, 103);
  assert.equal(good.sender, '小明');
  assert.equal(good.text, '文本(1)');
  assert.equal(good.userId, '7');
  assert.equal(good.time, 1700000000000);
  assert.equal(good.source, 'gateway');
  assert.equal(good.isSelf, false);

  // 命中缓存：第二次不再问网关
  let calls = 0;
  const counted = mkReply({ getMessage: async () => { calls += 1; return { group_id: 1, sender: { user_id: 7 }, message: [] }; } });
  await counted.f('group', 1, 200);
  await counted.f('group', 1, 200);
  assert.equal(calls, 1);

  // id 超安全整数 → 拒绝解析并留痕
  const huge = mkReply();
  assert.equal(await huge.f('group', 1, '9007199254740993'), null);
  assert.match(huge.log.lines.at(-1), /引用消息 id 超出安全整数范围/);

  // 网关抛错 → null + 留痕
  const boom = mkReply({ getMessage: async () => { throw new Error('网关 502'); } });
  assert.equal(await boom.f('group', 1, 300), null);
  assert.match(boom.log.lines.at(-1), /解析引用消息失败: 网关 502/);
});

test('resolveReplyInfo：私聊必须无群归属且发送者对上（自己发的也算），引用自己时标 isSelf', async () => {
  const selfReply = mkReply({
    getMessage: async () => ({ user_id: user, time: 0, sender: { user_id: user, nickname: '小吉' }, message: [] })
  });
  const info = await selfReply.f('private', user, 400, user);
  assert.equal(info.isSelf, true, '自己发的被引用必须标出来，否则模型认成对方的话');
  assert.equal(info.sender, '小吉');
  assert.equal(info.time, 0, '时间缺失就记 0，不编造');

  // 群里来的消息冒充私聊 → 拒
  const groupAsPrivate = mkReply({ getMessage: async () => ({ group_id: 5, sender: { user_id: 1 }, message: [] }) });
  assert.equal(await groupAsPrivate.f('private', user, 401, user), null);

  // 发送者对不上 → 拒
  const otherUser = mkReply({ getMessage: async () => ({ user_id: 999, sender: { user_id: 999 }, message: [] }) });
  assert.equal(await otherUser.f('private', user, 402, user), null);

  // 缺 user_id 也拒（无法确认归属）
  const noUser = mkReply({ getMessage: async () => ({ message: [] }) });
  assert.equal(await noUser.f('private', user, 403, user), null);
});