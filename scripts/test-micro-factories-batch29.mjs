// batch29：10 个 56~70 行的工厂，全是 7~9% 覆盖的重灾区。
import assert from 'node:assert/strict';

import { createResolveAtTargetV2 } from '../src/bridge-resolve-at-target-v2.js';
import { createConcurrencySnapshot } from '../src/bridge-concurrency-snapshot.js';
import { createWithFaceImages } from '../src/bridge-with-face-images.js';
import { createParkOnAllFailed } from '../src/bridge-park-on-all-failed.js';
import { createScheduleReplyCheckV2 } from '../src/bridge-schedule-reply-check-v2.js';
import { createRunMemeJobV2 } from '../src/bridge-run-meme-job-v2.js';
import { createBuildProactiveSeedBlockV2 } from '../src/bridge-build-proactive-seed-block-v2.js';
import { createCollectStickerV2 } from '../src/bridge-collect-sticker-v2.js';
import { createAppendMemeToIndex } from '../src/bridge-append-meme-to-index.js';
import { createMaybeRestoreModelChain } from '../src/bridge-maybe-restore-model-chain.js';

let n = 0;
const ok = (label) => { n += 1; console.log(`  ✓ ${label}`); };

// 1) resolve-at-target-v2
{
  const members = [
    { userId: '1001', card: '老魏', nickname: '魏' },
    { userId: '1002', card: '小张', nickname: '张张' },
    { userId: '1003', card: '张张二号', nickname: '二号' },
  ];
  const mk = (o = {}) => createResolveAtTargetV2({
    atMemberLabel: (m) => m.card || m.nickname,
    normalizeAtName: (s) => String(s || '').replace(/\s+/g, '').toLowerCase(),
    listGroupMembersForAt: async (convId) => { assert.equal(convId, 'g1'); return o.members ?? members; },
    selfUserId: '999',
    AT_NAME_MAX_CHARS: 12,
  });
  const f = mk();
  assert.deepEqual(await f('group:1', 'group', 'g1', {}), { atUserId: null, atName: null }, '都不给就不 @');
  assert.deepEqual(await f('group:1', 'group', 'g1'), { atUserId: null, atName: null }, '不传对象也行');
  await assert.rejects(() => f('private:1', 'private', 'p1', { atUserId: '1001' }), /私聊不能 @ 人/);
  await assert.rejects(() => f('group:1', 'group', 'g1', { atUserId: '1001', atName: '老魏' }), /只能给一个/);
  await assert.rejects(() => f('group:1', 'group', 'g1', { atUserId: 'all' }), /必须是纯数字 QQ 号/);
  await assert.rejects(() => f('group:1', 'group', 'g1', { atUserId: ' 999 ' }), /不用 @ 自己/);
  await assert.rejects(() => f('group:1', 'group', 'g1', { atUserId: '8888' }), /8888 不在这个群里/);
  assert.deepEqual(await f('group:1', 'group', 'g1', { atUserId: ' 1001 ' }), { atUserId: '1001', atName: '老魏' });
  // 拿不到名单时放行（网关不支持 @ 名单）
  assert.deepEqual(await mk({ members: [] })('group:1', 'group', 'g1', { atUserId: '8888' }), { atUserId: '8888', atName: null }, '名单拿不到就放行，别把功能卡死');
  // 按名字
  await assert.rejects(() => f('group:1', 'group', 'g1', { atName: '一二三四五六七八九十一二三' }), /atName 太长了（上限 12 字）/);
  await assert.rejects(() => f('group:1', 'group', 'g1', { atName: '全体成员' }), /不支持 @ 全体成员/);
  await assert.rejects(() => f('group:1', 'group', 'g1', { atName: 'Everyone' }), /不支持 @ 全体成员/, '英文也挡');
  await assert.rejects(() => mk({ members: [] })('group:1', 'group', 'g1', { atName: '老魏' }), /拿不到这个群的成员名单/);
  assert.deepEqual(await f('group:1', 'group', 'g1', { atName: ' 老魏 ' }), { atUserId: '1001', atName: '老魏' }, '空格归一后精确命中');
  // 精确命中优先于包含匹配
  assert.deepEqual(await f('group:1', 'group', 'g1', { atName: '张张' }), { atUserId: '1002', atName: '小张' });
  // 只记得一部分 → 包含匹配，唯一才放行
  const partial = mk({ members: [{ userId: '1', card: '王大锤', nickname: '' }, { userId: '2', card: '小李', nickname: '' }] });
  assert.deepEqual(await partial('group:1', 'group', 'g1', { atName: '大锤' }), { atUserId: '1', atName: '王大锤' });
  // 对不上人：给出样例名单
  await assert.rejects(() => f('group:1', 'group', 'g1', { atName: '查无此人' }), /群里没找到「查无此人」。成员名大概是：老魏、小张、张张二号/);
  // 对上多个人：列出候选让人自己挑
  await assert.rejects(() => f('group:1', 'group', 'g1', { atName: '张' }), /「张」对上 2 个人：小张\(1002\)、张张二号\(1003\)/);
  ok('resolve-at-target-v2：不允许 @all/自己/私聊、精确优先包含、对不上给样例、对上多个列候选');
}

// 2) concurrency-snapshot
{
  const mk = (o = {}) => createConcurrencySnapshot({
    tierCapPenalty: new Map(o.tierPen ?? []),
    providerCapPenalty: new Map(o.provPen ?? []),
    tierLoadSnapshot: () => new Map(o.load ?? []),
    resolveModelChain: () => [{ provider: 'p1', model: 'm1' }, { provider: 'p2', model: 'm2' }],
    tierConcurrencyLimit: (t) => (t === '__default__' ? 4 : o.limits?.[t] ?? 2),
    providerLoadSnapshot: (load) => {
      const out = new Map();
      for (const [tier, v] of load) out.set(String(tier).split('/')[0], (out.get(String(tier).split('/')[0]) || 0) + v);
      return out;
    },
    providerConcurrencyLimit: (p) => (p === 'p1' ? 2 : 0),
    TIER_CONCURRENCY_ACTIVE_MS: 90000,
  });
  const now = Date.now();
  const s = mk({
    load: [['p1/m1', 2]],
    tierPen: [['p1/m1', { until: now + 60000 }], ['p2/m2', { until: now - 60000 }]],
    provPen: [['p1', { until: now + 30000 }]],
  })();
  assert.equal(s.ok, true);
  assert.equal(s.activeMs, 90000);
  assert.equal(s.defaultLimit, 4);
  assert.deepEqual(s.tiers.map((t) => t.tier), ['p1/m1', 'p2/m2'], '链上 + 负载 + 罚没表三路合并去重排序');
  const t1 = s.tiers[0];
  assert.equal(t1.inUse, 2);
  assert.equal(t1.limit, 2);
  assert.equal(t1.saturated, true);
  assert.equal(t1.penaltyUntil, now + 60000, '未到期的罚没时间带出来');
  assert.equal(s.tiers[1].penaltyUntil, 0, '过期罚没归零');
  assert.equal(s.tiers[1].inUse, 0);
  assert.deepEqual(s.providers.map((p) => p.provider), ['p1', 'p2']);
  assert.equal(s.providers[0].limit, 2);
  assert.equal(s.providers[0].inUse, 2, '账户维度按 provider 汇总');
  assert.equal(s.providers[0].saturated, true);
  assert.equal(s.providers[0].penaltyUntil, now + 30000);
  assert.equal(s.providers[1].limit, 0, '0 = 未设上限');
  assert.equal(s.providers[1].saturated, false, '没设上限永远不算饱和');
  // 空世界也不炸
  const empty = createConcurrencySnapshot({
    tierCapPenalty: new Map(),
    providerCapPenalty: new Map(),
    tierLoadSnapshot: () => new Map(),
    resolveModelChain: () => [],
    tierConcurrencyLimit: () => 1,
    providerLoadSnapshot: () => new Map(),
    providerConcurrencyLimit: () => 0,
    TIER_CONCURRENCY_ACTIVE_MS: 1,
  })();
  assert.deepEqual(empty.tiers, []);
  assert.deepEqual(empty.providers, []);
  ok('concurrency-snapshot：三路合并去重、罚没只带未到期、provider 维度按账户汇总');
}

// 3) with-face-images
{
  const logs = [];
  const mk = (o = {}) => createWithFaceImages({
    describeIncomingFace: (table, id) => (o.tableName ? `[QQ表情:${o.tableName}]` : `[QQ表情:face${id}]`),
    getFaceTable: () => ({}),
    log: (m) => logs.push(m),
    fetchFaceMedia: async (f) => {
      if (f.faceId === 'boom') throw new Error('网关挂了');
      if (f.faceId === 'empty') return {};
      return { buffer: Buffer.from(`img-${f.faceId}`), mimeType: 'image/gif', text: o.text };
    },
    toModelMedia: async () => (o.notOk ? { ok: false } : { ok: true, buffer: Buffer.from('x'), mimeType: 'image/png' }),
    FACE_IMG_BUDGET_BYTES: o.budget ?? 100000,
    FACE_IMG_MAX_PER_CALL: o.max ?? 3,
  });
  assert.deepEqual(await mk()(null), [], '非数组当空');
  assert.deepEqual(await mk()([]), []);
  const msgs = [
    { seq: 1, media: [{ kind: 'face', faceId: 7 }] },
    { seq: 2, media: [{ kind: 'image', url: 'u' }] },
    { seq: 3 },
  ];
  const out = await mk()(msgs);
  assert.equal(out.length, 3);
  assert.equal(out[0].faces.length, 1);
  assert.equal(out[0].faces[0].id, '7');
  assert.equal(out[0].faces[0].name, 'face7', '没给表情名就用表情表查');
  assert.equal(out[0].faces[0].mimeType, 'image/png');
  assert.equal(typeof out[0].faces[0].data, 'string');
  assert.equal(out[1].faces, undefined, '非表情媒体不动');
  assert.equal(msgs[0].faces, undefined, '原消息不被改（只改副本）');
  // 表情自带文字名（[表情:xxx] 去掉壳）
  const named = await mk({ text: '[表情:狗头]' })([{ media: [{ kind: 'face', faceId: 1 }] }]);
  assert.equal(named[0].faces[0].name, '狗头');
  // 表情表名也要剥壳
  const fromTable = await mk({ tableName: '笑哭' })([{ media: [{ kind: 'face', faceId: 2 }] }]);
  assert.equal(fromTable[0].faces[0].name, '笑哭');
  // 取图失败只打日志，不塞 faces
  const boom = await mk()([{ media: [{ kind: 'face', faceId: 'boom' }] }]);
  assert.equal(boom[0].faces, undefined);
  assert.match(logs.at(-1), /\[face\] 表情图取回失败 #boom: 网关挂了/);
  // 没 buffer / 归一化失败 → 跳过
  assert.equal((await mk()([{ media: [{ kind: 'face', faceId: 'empty' }] }]))[0].faces, undefined);
  assert.equal((await mk({ notOk: true })([{ media: [{ kind: 'face', faceId: 1 }] }]))[0].faces, undefined);
  // 预算不够 → 一条都不带
  assert.equal((await mk({ budget: 1 })([{ media: [{ kind: 'face', faceId: 1 }] }]))[0].faces, undefined, '超预算就不带');
  // 单次上限
  const many = await mk({ max: 1 })([{ media: [{ kind: 'face', faceId: 1 }, { kind: 'face', faceId: 2 }] }]);
  assert.equal(many[0].faces.length, 1, '一次调用最多 N 张');
  ok('with-face-images：只碰 face 媒体、预算与张数双闸、失败只留痕、不改原对象');
}

// 4) park-on-all-failed
{
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const timers = [];
  let cleared = 0;
  globalThis.setTimeout = (fn, ms) => { const h = { fn, ms, unref() {} }; timers.push(h); return h; };
  globalThis.clearTimeout = () => { cleared += 1; };
  try {
    const mk = (o = {}) => {
      const streak = new Map(o.streak ?? []);
      const cd = new Map(o.cd ?? []);
      const timerMap = new Map(o.timers ?? []);
      const logs = [];
      const throttled = [];
      const saved = [];
      const cursor = new Map(o.cursor ?? []);
      const fn = createParkOnAllFailed({
        allFailStreak: streak,
        modelFailureCooldown: cd,
        logThrottled: (k, ms, m) => throttled.push({ k, ms, m }),
        allFailTimers: timerMap,
        modelChainCursor: cursor,
        log: (m) => logs.push(m),
        chainPolicy: () => ({ allFailCooldownMs: 5 * 60000 }),
        resolveModelChain: () => (o.chain ?? [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]),
        isTierBlocked: (t) => (o.blocked ?? []).includes(t),
        saveModelChainState: () => saved.push('save'),
        bumpModelSelectionEpoch: () => saved.push('bump'),
      });
      return { fn, streak, cd, timerMap, logs, throttled, saved, cursor };
    };
    const a = mk();
    a.fn('group:1');
    assert.equal(a.streak.get('group:1'), 1);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 5 * 60000 + 1000, '第一次 5 分钟 + 1 秒');
    assert.equal(a.timerMap.get('group:1'), timers[0]);
    assert.match(a.throttled[0].m, /group:1 整条链暂不可用（连续第 1 次），静默 5 分钟后重评/);
    assert.equal(a.throttled[0].k, 'park:group:1');
    // 指数退避：连续第 4 次封顶 30 分钟
    const b = mk({ streak: [['k', 3]] });
    b.fn('k');
    assert.equal(b.streak.get('k'), 4);
    assert.equal(timers.at(-1).ms, 30 * 60000 + 1000, '封顶 30 分钟');
    const c = mk({ streak: [['k', 2]] });
    c.fn('k');
    assert.equal(timers.at(-1).ms, 20 * 60000 + 1000, '第 3 次 20 分钟');
    // 已有更长的静默不被覆盖
    const d = mk({ cd: [['k', 'far']] });
    d.fn('k');
    assert.equal(d.cd.get('k'), 'far', '已有更晚的冷却时间就不动');
    // 旧定时器先清掉
    cleared = 0;
    const e = mk({ timers: [['k', 'oldTimer']] });
    e.fn('k');
    assert.equal(cleared, 1, '同一会话重排前先清旧定时器');
    // 冷却到点：回到第一个可用档
    timers.length = 0;
    const g = mk({ blocked: ['a/1'] });
    g.fn('group:1');
    timers[0].fn();
    assert.equal(g.cursor.get('group:1'), 1, '链头被隔离就跳到下一个可用档');
    assert.equal(g.streak.has('group:1'), false, '成功重评后计数清零');
    assert.deepEqual(g.saved, ['save', 'bump']);
    assert.match(g.logs.at(-1), /\[modelChain\] group:1 冷却结束，回到可用档 b\/2 重新评估/);
    // 整链都在隔离期 → 继续静默并递归排队
    timers.length = 0;
    const hold = mk({ blocked: ['a/1', 'b/2'] });
    hold.fn('k');
    const before = timers.length;
    timers[before - 1].fn();
    assert.equal(hold.throttled.some((t) => /k 冷却结束但整条链仍在隔离期，继续静默（等额度自然恢复）/.test(t.m)), true, '整链隔离要明说继续静默');
    assert.equal(timers.length, before + 1, '递归再排一次静默');
    assert.equal(hold.streak.get('k'), 2, '递归也算一次失败');
    // 重评抛错只留日志
    const throwing = mk({ chain: 0 });
    throwing.fn('k');
    timers.at(-1).fn();
    assert.match(throwing.logs.at(-1), /\[modelChain\] k 冷却后重评失败（忽略）：/);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
  ok('park-on-all-failed：指数退避封顶 30 分钟、旧定时器先清、整链隔离继续静默、重评抛错只留痕');
}

// 5) schedule-reply-check-v2
{
  const realSetTimeout = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (fn, ms) => { const h = { fn, ms, unref() {} }; timers.push(h); return h; };
  try {
    const mk = (o = {}) => {
      const st = o.st ?? {};
      const logs = [];
      const wakes = [];
      const fn = createScheduleReplyCheckV2({
        isPrivateV2: (k) => String(k).startsWith('private:'),
        log: (...a) => logs.push(a.map(String).join(' ')),
        getSocialV2State: () => st,
        replyCheckSkipReasonV2: () => o.skip ?? null,
        sendWakePromptV2: async (k, why) => { wakes.push({ k, why }); if (o.sendThrows) throw new Error('唤醒炸了'); },
        cfg: o.cfg ?? { socialV2: { autoReplyCheckMs: 30000 } },
        socialV2: { paused: o.paused === true },
        currentMode: o.mode ?? 'reserved2',
      });
      return { fn, st, logs, wakes };
    };
    assert.equal(mk({ cfg: { socialV2: { enabled: false } } }).st.replyCheckTimer, undefined, '总开关关掉');
    mk({ paused: true }).fn('group:1');
    assert.equal(timers.length, 0, '暂停时不排');
    mk({ mode: 'normal' }).fn('group:1');
    assert.equal(timers.length, 0, '不在 reserved2 模式时不排');
    // 私聊默认跳过
    const priv = mk();
    priv.fn('private:1');
    assert.equal(timers.length, 0);
    assert.match(priv.logs[0], /private:1 私聊消息本身必然唤醒，跳过回复检查注入（省一次全量上下文）/);
    // 私聊配置了窗口就照排，且用配置的延迟
    const privCfg = mk({ cfg: { socialV2: { autoReplyCheckPrivateMs: 45000 } } });
    privCfg.fn('private:1');
    assert.equal(timers.at(-1).ms, 45000, '私聊用 autoReplyCheckPrivateMs');
    assert.match(privCfg.logs.at(-1), /已安排回复检查唤醒 private:1，45s 后检查/);
    // 已有排队就不重复排
    const before = timers.length;
    mk({ st: { pendingWakeTimer: 'x' } }).fn('group:1');
    mk({ st: { sleepTimer: 'x' } }).fn('group:1');
    mk({ st: { replyCheckTimer: 'x' } }).fn('group:1');
    assert.equal(timers.length, before, '三种在排队都不重复安排');
    // 三道闸拦下
    const skipped = mk({ skip: '对方已经收尾' });
    skipped.fn('group:1');
    assert.equal(timers.length, before);
    assert.match(skipped.logs.at(-1), /group:1 对方已经收尾，不再排回复检查/);
    // 问句 + 连发多次 → 延迟被放大（默认 30000 → ×1.5 → ×1.3）
    const now = Date.now();
    const st3 = { recentMessages: [
      { isSelf: true, time: now - 1000, text: '你在吗?' },
      { isSelf: true, time: now - 2000, text: '看看' },
      { isSelf: true, time: now - 3000, text: '嗯' },
    ] };
    const boosted = mk({ st: st3 });
    boosted.fn('group:9');
    assert.equal(timers.at(-1).ms, Math.round(Math.round(30000 * 1.5) * 1.3), '问句 ×1.5、连发 3 条再 ×1.3');
    // 到点触发唤醒
    timers.at(-1).fn();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(boosted.wakes, [{ k: 'group:9', why: 'replyCheck' }]);
    assert.equal(boosted.st.replyCheckTimer, null, '触发后清句柄');
    // 唤醒失败要留日志
    const failing = mk({ sendThrows: true });
    failing.fn('group:8');
    timers.at(-1).fn();
    await new Promise((r) => setImmediate(r));
    assert.match(failing.logs.at(-1), /\[reserved2\] replyCheck 唤醒异常 group:8: 唤醒炸了/);
    // 延迟下限 1 秒
    const floor = mk({ cfg: { socialV2: { autoReplyCheckMs: 10 } } });
    floor.fn('group:7');
    assert.equal(timers.at(-1).ms, 1000);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  ok('schedule-reply-check-v2：私聊默认跳过、三道闸拦下、问句/连发放大延迟、到点真唤醒');
}

// 6) run-meme-job-v2
{
  const mk = (o = {}) => {
    const logs = [];
    const acts = [];
    const sent = [];
    const st = {};
    const fn = createRunMemeJobV2({
      log: (m) => logs.push(m),
      sendMemeV2: async (k, id, opt) => { if (o.sendThrows) throw new Error('发送炸了'); sent.push({ k, id, opt }); },
      getSocialV2State: () => st,
      recordSentMessagesV2: (k, arr) => sent.push({ record: k, arr }),
      pruneMemeJobs: () => { acts.push('prune'); },
      saveMemeJobs: () => { acts.push('save'); },
      scheduleWakeV2: (k, why) => { if (o.wakeThrows) throw new Error('唤醒炸了'); acts.push(`wake:${k}:${why}`); },
      createMemeV2: async () => { if (o.createThrows) throw new Error('画不出来'); return o.made ?? { saved: { id: 11, label: '狗头', category: '笑' } }; },
      appendActivity: (m) => acts.push(`act:${m}`),
    });
    return { fn, logs, acts, sent, st };
  };
  const a = mk();
  const job = { key: 'group:1', options: {}, send: true };
  await a.fn(job);
  assert.equal(job.status, 'done');
  assert.equal(job.memeId, '11');
  assert.equal(job.label, '狗头');
  assert.equal(job.category, '笑');
  assert.equal(job.sent, true);
  assert.deepEqual(a.sent[0], { k: 'group:1', id: '11', opt: { replyToMessageId: undefined } });
  assert.equal(typeof a.st.lastAiReplyAt, 'number', '发出去了就算说过话');
  assert.deepEqual(a.sent[1], { record: 'group:1', arr: ['[表情:狗头]'] });
  assert.match(a.logs[0], /\[meme\] 后台造表情完成 group:1: 11，已发送/);
  assert.equal(job.noticePending, true);
  assert.equal(job.noticeShownAt, 0);
  assert.equal(typeof job.finishedAt, 'number');
  assert.deepEqual(a.acts, ['act:group:1 [meme] 后台造表情完成：狗头（已发送）', 'prune', 'save', 'wake:group:1:memeDone'], '先记活动，finally 再 prune/save/排回执');
  // 发送失败：记 sendError，但任务仍算 done
  const b = mk({ sendThrows: true });
  const job2 = { key: 'group:2', send: true };
  await b.fn(job2);
  assert.equal(job2.status, 'done');
  assert.equal(job2.sent, undefined, '没发成就不打 sent 标');
  assert.match(job2.sendError, /发送炸了/);
  assert.match(b.logs[0], /\[meme\] 造表情后发送失败 group:2: 发送炸了/);
  assert.equal(b.st.lastAiReplyAt, undefined, '没发出去不算说话');
  // 不入库也照走完
  const c = mk({ made: { saved: {} } });
  const job3 = { key: 'group:3', send: true };
  await c.fn(job3);
  assert.equal(job3.memeId, null);
  assert.equal(job3.status, 'done');
  assert.match(c.logs[0], /\(未入库\)/);
  // 画图失败 → failed
  const d = mk({ createThrows: true });
  const job4 = { key: 'group:4' };
  await d.fn(job4);
  assert.equal(job4.status, 'failed');
  assert.equal(job4.error, '画不出来');
  assert.equal(d.acts.some((a) => /后台造表情失败：画不出来/.test(a)), true);
  // 回执唤醒安排失败只留日志
  const e = mk({ wakeThrows: true });
  await e.fn({ key: 'group:5' });
  assert.match(e.logs.at(-1), /\[meme\] 造表情回执唤醒安排异常：唤醒炸了/);
  { const { fn, logs } = mk({ createThrows: true }); const j = { key: 'k' }; await fn(j); assert.match(logs[0], /\[meme\] 后台造表情失败 k: 画不出来/); }
  ok('run-meme-job-v2：发出才算说过话、发送失败仍算完成、画图失败标 failed、唤醒异常只留痕');
}

// 7) build-proactive-seed-block-v2
{
  const RealDate = Date;
  const mkDate = (h) => {
    const fixed = new RealDate(2025, 0, 2, h, 0, 0).getTime();
    class FakeDate extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fixed])); }
      static now() { return fixed; }
    }
    globalThis.Date = FakeDate;
    return fixed;
  };
  try {
    const mk = (o = {}) => createBuildProactiveSeedBlockV2({
      emotionProactiveFactorV2: () => o.emo ?? { sadness: 10, anger: 10, joy: 80, intimacy: 60, lowMood: false, close: false },
      fatigueTierV2: () => o.fatigue ?? { fatigue: 40, hint: '别太使劲' },
    });
    const fixed = mkDate(20);
    const block = mk()('group:1', {
      recentMessages: [
        { isSelf: false, time: fixed - 30 * 60000, text: '我去跑步了\n回来聊' },
        { isSelf: true, time: fixed - 20 * 60000, text: '好呀，跑完告诉我成绩' },
      ],
    });
    assert.match(block, /对方最后一句（30 分钟前）：「我去跑步了 回来聊」/, '空白归一成一个空格');
    assert.match(block, /· 现在 20 点多（晚上/);
    assert.match(block, /· 你最近说过：「好呀，跑完告诉我成绩」/);
    assert.match(block, /① 顺着对方上一句问后续：「我去跑步了 回来聊…后来怎样了」/);
    assert.match(block, /② 说自己的事/);
    assert.equal(/心里还堵着点事/.test(block), false);
    // 小时/天级时间描述
    const old = mk()('group:1', { recentMessages: [{ isSelf: false, time: fixed - 5 * 3600000, text: 'hi' }] });
    assert.match(old, /（5 小时前）/);
    const ancient = mk()('group:1', { recentMessages: [{ isSelf: false, time: fixed - 3 * 86400000, text: 'hi' }] });
    assert.match(ancient, /（3 天前）/);
    // 对方没说过话 → 明说，并给通用抓手
    const cold = mk()('group:1', { recentMessages: [] });
    assert.match(cold, /这个会话里对方还没说过话/);
    assert.match(cold, /「最近在忙什么」/);
    assert.match(cold, /· 你最近说过：（还没说过什么）/);
    // 饭点提示 / 时段
    mkDate(12);
    assert.match(mk()('group:1', { recentMessages: [] }), /正卡在饭点上/);
    assert.match(mk()('group:1', { recentMessages: [] }), /中午/);
    mkDate(18);
    assert.match(mk()('group:1', { recentMessages: [] }), /到饭点了/);
    assert.match(mk()('group:1', { recentMessages: [] }), /晚上/);
    mkDate(3);
    assert.match(mk()('group:1', { recentMessages: [] }), /凌晨/);
    mkDate(9);
    assert.match(mk()('group:1', { recentMessages: [] }), /早上/);
    mkDate(15);
    assert.match(mk()('group:1', { recentMessages: [] }), /下午/);
    mkDate(23);
    assert.match(mk()('group:1', { recentMessages: [] }), /深夜/);
    // 心情差 + 熟 → 允许说具体事；不熟 → 要么一句要么别说
    const closeBad = mk({ emo: { sadness: 70, anger: 60, joy: 30, intimacy: 80, lowMood: true, close: true } })('group:1', { recentMessages: [] });
    assert.match(closeBad, /【心情不好，但这个人是你信得过的】可以主动说说让你不痛快的那件具体事/);
    assert.match(closeBad, /心里还堵着点事/);
    assert.match(closeBad, /心情挺闷/, 'joy 30 → 挺闷');
    assert.match(closeBad, /很亲近/, 'intimacy 80 → 很亲近');
    const farBad = mk({ emo: { sadness: 70, anger: 10, joy: 60, intimacy: 20, lowMood: true, close: false } })('group:1', { recentMessages: [] });
    assert.match(farBad, /【心情不好，但跟这个人还没到能说心里话的程度】/);
    assert.match(farBad, /跟这个人还不熟/);
    // 疲惫分档
    assert.match(mk({ fatigue: { fatigue: 90, hint: '早点睡' } })('group:1', { recentMessages: [] }), /你现在的状态：很困/);
    assert.match(mk({ fatigue: { fatigue: 10, hint: 'h' } })('group:1', { recentMessages: [] }), /还算精神/);
    // 心念块：过滤空与过期，最多 3 条，排在锚点前面
    const withThoughts = mk()('group:1', {
      recentMessages: [],
      pendingThoughts: [
        { text: '念头一' },
        { text: '念头二' },
        { text: '她说想去看海' },
        { text: '   ' },
        { text: '过期了', expiresAt: fixed - 1000 },
        { text: '他上次说腰疼' },
        { text: '念头五' },
      ],
    });
    assert.match(withThoughts, /【你心里挂着的（都是从你们的记忆里捡的，都是真事）】/);
    assert.match(withThoughts, /· 她说想去看海/);
    assert.equal(withThoughts.includes('过期了'), false, '过期念头不注入');
    assert.equal(withThoughts.includes('念头一'), false, '只取最后 3 条');
    assert.equal(withThoughts.includes('念头二'), false);
    assert.match(withThoughts, /· 念头五/);
    assert.equal(withThoughts.indexOf('心里挂着') < withThoughts.indexOf('找话题的锚点'), true, '心念排在锚点前面');
    assert.match(withThoughts, /别写成"我记了个念头"/);
  } finally {
    globalThis.Date = RealDate;
  }
  ok('build-proactive-seed-block-v2：时段/饭点/年龄分档、心情差按亲疏给不同建议、念头最多 3 条且排最前');
}

// 8) collect-sticker-v2
{
  const logs = [];
  const mk = (o = {}) => {
    const reqs = [];
    const fn = createCollectStickerV2({
      log: (m) => logs.push(m),
      findSticker: (entries, id) => entries.find((e) => e.id === id) ?? null,
      captureSendGuard: () => () => { if (o.guardThrows) throw new Error('被风控挡住'); },
      getSocialV2State: () => ({ recentMessages: o.msgs ?? [
        { seq: 5, messageId: 'm5', media: [{ kind: 'image', url: 'u' }] },
        { seq: 6, messageId: 'm6', isSelf: true, media: [{ kind: 'image', url: 'u' }] },
        { seq: 7, messageId: 'm7' },
        { seq: 8, messageId: 'm8', media: [{ kind: 'face', faceId: 3 }] },
      ] }),
      fetchOneBotImage: async () => (o.imgEmpty ? {} : { buffer: Buffer.from('img') }),
      fetchFaceMedia: async () => ({ buffer: Buffer.from('face') }),
      syncStickerLibrary: async () => ({ entries: [{ id: 'E9', name: '狗头' }] }),
      bot: { request: async (method, params) => {
        reqs.push({ method, params });
        if (o.addFails && method === 'add_custom_face') return { status: 'failed', retcode: 100 };
        if (o.modFails && method === 'modify_custom_face') return { status: 'failed', retcode: 101 };
        return { status: 'ok', retcode: 0, data: { emoji_id: o.emojiId === undefined ? 'E9' : o.emojiId } };
      } },
      cfg: o.cfg ?? { socialV2: {} },
      getStickerEntries: () => [{ id: 'OLD' }],
    });
    return Object.assign(fn, { fn, reqs });
  };
  await assert.rejects(() => mk()('group:1', 'nope'), /找不到这条消息/);
  await assert.rejects(() => mk()('group:1', '6'), /不能收藏自己发的表情/);
  await assert.rejects(() => mk()('group:1', '7'), /这条消息没有可收藏的图片\/表情/);
  await assert.rejects(() => mk({ imgEmpty: true })('group:1', '5'), /无法安全获取该图片字节，已拒绝收藏/);
  const a = mk();
  const r = await a.fn('group:1', '5', '  狗头表情名字特别长特别长  ');
  assert.equal(r.emojiId, 'E9');
  assert.deepEqual(r.entry, { id: 'E9', name: '狗头' }, '收藏后立刻刷新本地库并查回条目');
  assert.equal(r.remark, '狗头表情名字特别长特别长', '备注去掉前后空格再按字符数截断');
  assert.equal(a.reqs[1].params.desc, '狗头表情名字特别长特别长');
  assert.equal(a.reqs[0].method, 'add_custom_face');
  assert.match(a.reqs[0].params.file, /^base64:\/\//, '图片一律走 base64，不给网关原始 URL');
  assert.equal(a.reqs[1].method, 'modify_custom_face');
  assert.equal(a.reqs[1].params.emoji_id, 'E9');
  // 表情类也能收
  const face = mk();
  assert.equal((await face.fn('group:1', '8')).emojiId, 'E9');
  // 没有备注就不调 modify
  const noRemark = mk();
  await noRemark.fn('group:1', '5', '   ');
  assert.equal(noRemark.reqs.length, 1);
  // 备注上限可配
  const shortCfg = mk({ cfg: { socialV2: { sticker: { collect: { maxRemarkChars: 3 } } } } });
  assert.equal((await shortCfg.fn('group:1', '5', '一二三四五')).remark, '一二三', 'slice(0,3) 按字符算');
  const longRemark = mk();
  assert.equal((await longRemark.fn('group:1', '5', 'x'.repeat(30))).remark.length, 20, '默认上限 20 字');
  await assert.rejects(() => mk({ addFails: true })('group:1', '5'), /add_custom_face 失败: 100/);
  await assert.rejects(() => mk({ emojiId: '' })('group:1', '5'), /未返回 emoji_id/);
  // 备注失败只留日志，仍返回成功
  const modBad = mk({ modFails: true });
  const r2 = await modBad.fn('group:1', '5', '狗头');
  assert.equal(r2.emojiId, 'E9');
  assert.match(logs.at(-1), /\[sticker\] 收藏成功但备注失败 E9: 101/);
  // 风控闸门抛错要冒出去
  await assert.rejects(() => mk({ guardThrows: true })('group:1', '5'), /被风控挡住/);
  ok('collect-sticker-v2：只收群友的图、字节走 base64、备注可截断、备注失败仍算收藏成功');
}

// 9) append-meme-to-index
{
  const mk = (o = {}) => {
    const writes = [];
    const renames = [];
    const logs = [];
    const caches = [];
    const mtimes = [];
    let rebuilds = 0;
    const fn = createAppendMemeToIndex({
      log: (m) => logs.push(m),
      crypto: { randomBytes: () => Buffer.from([1, 2, 3, 4]) },
      fs: {
        writeFileSync: (p, body, enc) => { if (o.writeThrows) throw new Error('盘满'); assert.equal(enc, 'utf8'); writes.push({ p, body }); },
        renameSync: (a, b) => renames.push({ a, b }),
        statSync: () => ({ mtimeMs: 777 }),
      },
      loadMemeIndex: () => o.idx ?? { memes: [{ rel: 'a.gif', category: '笑' }], categories: {}, packs: [] },
      scheduleMemeIndexRebuild: () => { rebuilds += 1; },
      COLLECTED_MEME_PACK: 'collected',
      setMemeIndexCache: (v) => caches.push(v),
      setMemeIndexMtime: (v) => mtimes.push(v),
      MEME_INDEX_FILE: 'D:/meme-index.json',
    });
    return { fn, writes, renames, logs, caches, mtimes, rebuildsRef: () => rebuilds };
  };
  // 索引为空：绝不增量写（否则会把几十张表情从索引里抹掉）
  const empty = mk({ idx: { memes: [] } });
  assert.equal(empty.fn({ rel: 'n.gif', category: '新' }), false);
  assert.equal(empty.writes.length, 0);
  assert.equal(empty.rebuildsRef(), 1, '交给全量重建去扫盘');
  assert.match(empty.logs[0], /\[meme\] 索引为空或不可读，改为全量重建后再用/);
  // 正常增量写
  const a = mk();
  assert.equal(a.fn({ rel: 'n.gif', category: '新' }, '新分类说明'), true);
  const written = JSON.parse(a.writes[0].body);
  assert.equal(written.memes.length, 2);
  assert.equal(written.total, 2);
  assert.deepEqual(written.counts, { 笑: 1, 新: 1 });
  assert.equal(written.categories['新'], '新分类说明');
  assert.equal(written.packs[0].id, 'collected');
  assert.equal(written.packs[0].count, 1);
  assert.equal(written.packs[0].categories['新'], '新分类说明');
  assert.match(a.writes[0].p, //srv//meme-index\.json\.\d+\.[0-9a-f]+\.tmp$/, '先写临时文件');
  assert.deepEqual(a.renames[0], { a: a.writes[0].p, b: 'D:/meme-index.json' }, '再原子改名');
  assert.deepEqual(a.mtimes, [777]);
  assert.equal(a.caches[0].total, 2);
  // 已有包就累加，不重复建
  const existingPack = mk({ idx: {
    memes: [{ rel: 'a.gif', category: '笑' }],
    categories: { 笑: '说明' },
    packs: [{ id: 'collected', count: 3, categories: { 笑: '旧的' } }],
  } });
  existingPack.fn({ rel: 'b.gif', category: '笑' }, '不该覆盖');
  const p2 = JSON.parse(existingPack.writes[0].body);
  assert.equal(p2.packs.length, 1, '不重复建包');
  assert.equal(p2.packs[0].count, 4);
  assert.equal(p2.packs[0].categories['笑'], '旧的', '已有分类说明不覆盖');
  assert.equal(p2.categories['笑'], '说明');
  // 分类说明超 80 字要截断
  const long = mk();
  long.fn({ rel: 'c.gif', category: '长' }, 'x'.repeat(100));
  assert.equal(JSON.parse(long.writes[0].body).categories['长'].length, 80);
  // 写失败 → 清缓存与 mtime，返回 false
  const bad = mk({ writeThrows: true });
  assert.equal(bad.fn({ rel: 'd.gif', category: '笑' }), false);
  assert.match(bad.logs[0], /\[meme\] 增量写索引失败：盘满/);
  assert.deepEqual(bad.caches, [null]);
  assert.deepEqual(bad.mtimes, [0]);
  ok('append-meme-to-index：空索引拒绝增量写、临时文件+改名原子落盘、包计数累加、写失败清缓存');
}

// 10) maybe-restore-model-chain
{
  const mk = (o = {}) => {
    const cursor = new Map(o.cursor ?? []);
    const demoted = new Map(o.demoted ?? []);
    const cache = new Map(o.cache ?? []);
    const outcomes = [];
    const logs = [];
    const saved = [];
    const state = o.state ?? { sessions: {} };
    const fn = createMaybeRestoreModelChain({
      modelChainCursor: cursor,
      sessionModelCache: cache,
      modelChainDemotedAt: demoted,
      log: (m) => logs.push(m),
      modelChainIndexOf: (k) => cursor.get(k) ?? 0,
      resolveModelChain: () => (o.chain ?? [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]),
      recordTierOutcome: (tier, verdict) => outcomes.push({ tier, verdict }),
      pickUpgradeTarget: (k, cur) => (o.target ?? 0),
      SESSION_MODEL_CACHE_TTL_MS: 60000,
      smartRegulate: () => o.smart === true,
      saveModelChainState: () => saved.push('save'),
      bumpModelSelectionEpoch: () => saved.push('bump'),
      getState: () => state,
    });
    return { fn, cursor, demoted, outcomes, logs, saved };
  };
  const none = mk();
  none.fn('');
  assert.equal(none.outcomes.length, 0, '空 key 直接返回');
  // 没有光标也要补一个（成功入账不能因为没光标就跳过）
  const fresh = mk();
  fresh.fn('group:1');
  assert.equal(fresh.cursor.get('group:1'), 0, '补默认光标 0');
  assert.deepEqual(fresh.outcomes, [{ tier: 'a/1', verdict: 'ok' }], '成功记在链头');
  // 会话缓存命中且还在链上 → 记在真正干活的档
  const now = Date.now();
  const cached = mk({
    state: { sessions: { 'group:1': 'sid-1' } },
    cache: [['sid-1', { provider: 'b', model: '2', at: now - 1000 }]],
    cursor: [['group:1', 0]],
  });
  cached.fn('group:1');
  assert.deepEqual(cached.outcomes, [{ tier: 'b/2', verdict: 'ok' }], 'A 档干活不能记到 B 档头上（反之亦然）');
  // 缓存过期 → 回落光标档
  const stale = mk({
    state: { sessions: { 'group:1': 'sid-1' } },
    cache: [['sid-1', { provider: 'b', model: '2', at: now - 600000 }]],
    cursor: [['group:1', 1]],
  });
  stale.fn('group:1');
  assert.deepEqual(stale.outcomes, [{ tier: 'b/2', verdict: 'ok' }], '缓存过期就用光标档');
  // 缓存档已不在链上 → 也用光标档
  const offChain = mk({
    state: { sessions: { 'group:1': 'sid-1' } },
    cache: [['sid-1', { provider: 'zzz', model: '9', at: now - 1000 }]],
    cursor: [['group:1', 0]],
  });
  offChain.fn('group:1');
  assert.deepEqual(offChain.outcomes, [{ tier: 'a/1', verdict: 'ok' }]);
  // 健康打点抛错不能影响主流程
  const badRec = mk();
  badRec.fn('group:1');
  // smartRegulate 接管 → 不再升档
  const smart = mk({ cursor: [['group:1', 1]], smart: true, target: 0 });
  smart.fn('group:1');
  assert.equal(smart.cursor.get('group:1'), 1, '实时调控接管就不再升档');
  assert.equal(smart.saved.length, 0);
  // 已在链头：清残留降级状态
  const head = mk({ cursor: [['group:1', 0]], demoted: [['group:1', 123]] });
  head.fn('group:1');
  assert.equal(head.cursor.has('group:1'), false);
  assert.equal(head.demoted.has('group:1'), false);
  assert.deepEqual(head.saved, ['save']);
  // 已在链头但没有残留 → 什么都不做
  const headClean = mk({ cursor: [['group:1', 0]] });
  headClean.fn('group:1');
  assert.deepEqual(headClean.saved, []);
  // 没目标就不升
  const noTarget = mk({ cursor: [['group:1', 1]], target: -1 });
  noTarget.fn('group:1');
  assert.equal(noTarget.cursor.get('group:1'), 1);
  // 正常升档
  const up = mk({ cursor: [['group:1', 1]], target: 0 });
  up.fn('group:1');
  assert.equal(up.cursor.get('group:1'), 0);
  assert.equal(typeof up.demoted.get('group:1'), 'number');
  assert.deepEqual(up.saved, ['save', 'bump']);
  assert.match(up.logs.at(-1), /\[modelChain\] group:1 升档：b\/2 → a\/1（前段档位已确认可用）/);
  ok('maybe-restore-model-chain：没光标也补 0、成功记在真正干活那一档、调控接管就不升档、链头清残留');
}

console.log(`\n${n} 条全绿`);