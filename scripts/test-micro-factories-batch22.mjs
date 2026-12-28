// 微型搬运工厂批量直测（第 22 批）：10 个模块。
import assert from 'node:assert/strict';

import { createBuildCarryOverLine } from '../src/bridge-build-carry-over-line.js';
import { warmModelScopeVision } from '../src/vision/vision-warm.js';
import { createPromotionSurplusOf } from '../src/bridge-promotion-surplus-of.js';
import { createPickBiggerWindowTier } from '../src/bridge-pick-bigger-window-tier.js';
import { createScheduleCapacityRetry } from '../src/bridge-schedule-capacity-retry.js';
import { createListGroupMembersForAt } from '../src/bridge-list-group-members-for-at.js';
import { createDescribeAnimatedForModel } from '../src/bridge-describe-animated-for-model.js';
import { createVerifyFileUploadedV2 } from '../src/bridge-verify-file-uploaded-v2.js';
import { createTryOpenBegLicense } from '../src/bridge-try-open-beg-license.js';
import { createResolveSpeakEmotion } from '../src/bridge-resolve-speak-emotion.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };
const DAY = 86400000;

// 1) build-carry-over-line
{
  const f = createBuildCarryOverLine({ CARRY_OVER_TTL_MS: 12 * 3600 * 1000 });
  const now = Date.UTC(2025, 0, 2, 3, 0, 0);
  assert.equal(f(null, now), '');
  assert.equal(f('不是对象', now), '');
  assert.equal(f({ at: now, text: '' }, now), '', '没正文就没有尾巴');
  assert.equal(f({ at: 0, text: 'x' }, now), '', 'at=0 当没有');
  assert.equal(f({ at: now + 60000, text: 'x' }, now), '', '未来时间戳当没有');
  assert.equal(f({ at: now - 13 * 3600 * 1000, text: 'x' }, now), '', '超 12 小时 TTL 当没有');
  assert.equal(f({ at: now - 60000, text: 'x', injected: 2 }, now), '', '已经播报两次不再播');
  assert.equal(f({ at: now - 60000, text: 'x', injected: 1 }, now).includes('x'), true, '只播过一次还能再播一次');
  const three = f({ at: now - 3 * 60000, text: '旧话', scope: 'group:1' }, now);
  assert.match(three, /^【上一次会话的尾巴】3 分钟前/);
  assert.match(three, /历史记录，不是现在有人在找你说话/);
  assert.match(three, /接话前先看这一轮的群聊快照/);
  assert.match(three, /更早的对话已按天收成滚动摘要/);
  assert.match(three, /本轮没有新消息时，不要回答这里面的旧问题/);
  assert.match(f({ at: now - 3 * 60000, text: 'x', scope: 'private' }, now), /接着往下聊就行，别把旧话当新话重说一遍/);
  assert.match(f({ at: now - 3 * 3600 * 1000, text: 'x' }, now), /3 小时前/, '超 2 小时用小时口径');
  // 读取属性就抛（比如对象已失效）→ 整段吞掉返回空，不让尾巴把整轮唤醒搞挂
  assert.equal(f({ get text() { throw new Error('尾巴坏了'); } }, now), '');
  assert.match(f({ at: now - 30 * 1000, text: 'x' }, now), /1 分钟前/, '不到 1 分钟也说 1 分钟');
  ok('build-carry-over-line：TTL/未来/at=0 都当没有、播报上限 2 次、群私聊收尾不同');
}

// 2) vision-warm
{
  const realFetch = globalThis.fetch;
  const calls = [];
  const logs = [];
  const reports = [];
  const mk = (o = {}) => ({
    chain: o.chain ?? [{ provider: 'modelscope', model: 'Intern-S2' }],
    pickKeys: () => { if (o.pickThrows) throw new Error('池坏了'); return o.keys ?? [{ key: 'k1', token: 't1', cooling: false }]; },
    report: (k, kind, txt) => { if (o.reportThrows) throw new Error('落盘失败'); reports.push({ k, kind, txt }); },
    classify: (status) => (status === 429 ? 'rate_limit' : 'other'),
    log: (m) => logs.push(m),
  });
  const stubFetch = (o = {}) => {
    globalThis.fetch = async (url, opt) => {
      calls.push({ url, opt });
      if (o.throws) throw new Error('连不上');
      return { ok: o.ok !== false, status: o.status ?? 200, text: async () => o.body ?? 'ok' };
    };
  };
  try {
    stubFetch();
    await warmModelScopeVision(mk({ chain: [{ provider: 'trae', model: 'x' }] }));
    assert.equal(calls.length, 0, '链里没有 modelscope 就不热身');
    await warmModelScopeVision(mk({ pickThrows: true }));
    assert.equal(calls.length, 0, '取号抛错就放弃');
    await warmModelScopeVision(mk({ keys: [] }));
    assert.equal(calls.length, 0, '没有可用号就不打');
    await warmModelScopeVision(mk({ keys: [{ key: 'k0', token: 't', cooling: true }] }));
    assert.equal(calls.length, 0, '全在冷却就不打');
    await warmModelScopeVision(mk());
    assert.equal(calls.length, 1, '只有一个号且没冷却就打一次');
    assert.equal(calls[0].url, 'https://api-inference.modelscope.cn/v1/chat/completions');
    assert.equal(calls[0].opt.method, 'POST');
    assert.equal(calls[0].opt.headers.Authorization, 'Bearer t1');
    assert.equal(JSON.parse(calls[0].opt.body).max_tokens, 1, '只花 1 token');
    assert.deepEqual(reports[0], { k: 'k1', kind: 'ok', txt: undefined });
    assert.match(logs[0], /\[vision-warm\] modelscope\/Intern-S2 预热完成 \d+ms（k1）/);
    stubFetch({ ok: false, status: 429, body: '限流了'.repeat(50) });
    await warmModelScopeVision(mk());
    assert.equal(reports[1].kind, 'rate_limit');
    assert.equal(reports[1].txt, '限流了'.repeat(50).slice(0, 160), '失败正文截 160');
    assert.match(logs[1], /预热失败 429\/rate_limit/);
    stubFetch({ throws: true });
    await warmModelScopeVision(mk());
    assert.match(logs[2], /预热异常 连不上/);
    stubFetch();
    await warmModelScopeVision(mk({ reportThrows: true }));
    assert.match(logs[3], /预热完成/, '落盘失败不影响热身成功日志');
    await warmModelScopeVision(mk({ keys: [{ key: 'k2', token: 't2' }] }));
    assert.equal(calls[calls.length - 1].opt.headers.Authorization, 'Bearer t2');
    // 不传 log 时走默认空函数，不该炸
    await warmModelScopeVision({
      chain: [{ provider: 'modelscope', model: 'm' }],
      pickKeys: () => [{ key: 'k3', token: 't3', cooling: false }],
      report: () => {},
      classify: () => 'x',
    });
    assert.equal(calls[calls.length - 1].opt.headers.Authorization, 'Bearer t3');
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('vision-warm：只在配了 modelscope 时打、挑不冷却的号、成功/限流/异常三路留痕');
}

// 3) promotion-surplus-of
{
  const now = Date.UTC(2025, 0, 1);
  const f = createPromotionSurplusOf({
    parseExpireAt: (v) => (typeof v === 'number' ? v : (v ? Date.parse(v) : 0)),
    PROMOTION_DEFAULTS: { horizonDays: 30, reserveRatio: 0.1 },
  });
  assert.deepEqual(f({ balance: 0 }), { surplus: 0, until: 0, batchBalance: 0, burn: 0, daysLeft: 0, balance: 0 }, '没余额直接零');
  assert.deepEqual(f(null).surplus, 0);
  assert.deepEqual(f({ balance: '不是数' }).surplus, 0);
  const pool = { balance: 1000, dailyBurn: 10, batches: [{ amount: 500, expiresAt: now + 10 * DAY }] };
  const r = f(pool, now);
  assert.equal(r.surplus, 350, '500 - 10/天×10天 - 500×10% 预留');
  assert.equal(r.batchBalance, 500);
  assert.equal(r.until, now + 10 * DAY);
  assert.equal(r.daysLeft, 10);
  assert.equal(r.burn, 10);
  assert.equal(r.balance, 1000);
  assert.equal(f(pool, now, undefined, { balance: 2000 }).balance, 2000, 'live 余额优先');
  assert.equal(f({ balance: 1000, batches: [{ amount: 500, expiresAt: now + 10 * DAY }] }, now, undefined, null, 10).surplus, 350, '没 dailyBurn 用实测燃烧量');
  assert.equal(f({ balance: 1000, batches: [{ amount: 500, expiresAt: now + 40 * DAY }] }, now).surplus, 0, '超 horizonDays 不算');
  assert.equal(f({ balance: 1000, batches: [{ amount: 500, expiresAt: now - DAY }] }, now).surplus, 0, '已过期不算');
  assert.equal(f({ balance: 1000, dailyBurn: 500, batches: [{ amount: 500, expiresAt: now + 10 * DAY }] }, now).surplus, 0, '不够烧就没富余');
  // 没有 batches 时退化成单批（用 balance + expiresAt）
  const single = f({ balance: 500, dailyBurn: 0, expiresAt: now + 5 * DAY }, now);
  assert.equal(single.batchBalance, 500);
  assert.equal(single.daysLeft, 5);
  assert.equal(f({ balance: 500, dailyBurn: 0, expiresAt: '2025-01-06T00:00:00Z' }, now).daysLeft, 5, '字符串到期时间也认');
  assert.equal(f({ balance: 500, dailyBurn: 0, expiresAt: now + 5 * DAY }, now, { horizonDays: 3, reserveRatio: 0 }).surplus, 0, '策略可覆盖');
  // 多批：取最近到期、天数取最大
  const multi = f({
    balance: 1000, dailyBurn: 10,
    batches: [{ amount: 300, expiresAt: now + 3 * DAY }, { amount: 300, expiresAt: now + 9 * DAY }],
  }, now);
  assert.equal(multi.until, now + 3 * DAY, 'until 取最近到期的');
  assert.equal(multi.daysLeft, 9, 'daysLeft 取最大的');
  assert.equal(multi.surplus, 420, '两批富余相加：240+180');
  ok('promotion-surplus-of：预留比例、按天燃烧、horizon/过期过滤、多批取最近到期');
}

// 4) pick-bigger-window-tier
{
  const chain = [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, { provider: 'c', model: '3' }];
  const wins = { 'a/1': 128000, 'b/2': 256000, 'c/3': 200000 };
  const failAt = new Map();
  const blocked = new Set();
  const mk = (o = {}) => createPickBiggerWindowTier({
    modelTierFailAt: failAt,
    resolveModelChain: () => o.chain ?? chain,
    modelChainIndexOf: () => o.cur ?? 0,
    modelWindowOf: (p, m) => wins[`${p}/${m}`],
    isTierBlocked: (name) => blocked.has(name),
    MODEL_CHAIN_RESTORE_MS: 10 * 60000,
  });
  assert.deepEqual(mk()('group:1'), { index: 1, provider: 'b', model: '2', window: 256000, currentWindow: 128000 }, '挑窗口最大的那档');
  failAt.set('b/2', Date.now());
  assert.equal(mk()('group:1').provider, 'c', '刚失败过的档不挑');
  failAt.clear();
  blocked.add('c/3');
  assert.equal(mk()('group:1').provider, 'b', '被封锁的档不挑');
  blocked.clear();
  assert.equal(mk()('group:1', { needTokens: 300000 }), null, '装不下当前上下文就不升');
  assert.equal(mk()('group:1', { needTokens: 200000 }).provider, 'b', '装得下才升');
  failAt.set('b/2', Date.now());
  blocked.add('c/3');
  assert.equal(mk()('group:1'), null, '都不行就返回 null');
  failAt.clear();
  blocked.clear();
  assert.equal(mk({ cur: 1 })('group:1'), null, '当前已最大窗口不动');
  failAt.set('b/2', Date.now() - 11 * 60000);
  assert.equal(mk({ cur: 0 })('group:1').provider, 'b', '过了恢复窗口可以再挑');
  ok('pick-bigger-window-tier：只升不降、跳失败档、跳封锁档、必须装得下 needTokens');
}

// 5) schedule-capacity-retry
{
  const realSet = globalThis.setTimeout;
  const realRandom = Math.random;
  const timers = [];
  globalThis.setTimeout = (cb, ms) => { const t = { cb, ms, unrefed: false, unref() { this.unrefed = true; } }; timers.push(t); return t; };
  Math.random = () => 0.5; // jitter 恒等于 1.0，便于算准
  try {
    const state = new Map();
    const cooldown = new Map();
    const logs = [];
    const wakes = [];
    const mk = (o = {}) => createScheduleCapacityRetry({
      capacityRetryState: state,
      modelFailureCooldown: cooldown,
      log: (m) => logs.push(m),
      sendWakePromptV2: async (k, why) => { wakes.push({ k, why }); if (o.wakeThrows) throw new Error('唤醒炸了'); },
    });
    assert.equal(mk()('group:1'), 3, '首退避 3 秒');
    assert.equal(timers[0].ms, 3000);
    assert.equal(timers[0].unrefed, true, '定时器要 unref，别拖住进程');
    assert.equal(state.get('group:1').count, 1);
    assert.equal(cooldown.get('group:1') > Date.now(), true, '失败冷却被抬到退避之后');
    assert.equal(mk()('group:1'), 3, '已经在排队就报剩余秒数，不重复排');
    assert.equal(timers.length, 1);
    // 到期回调
    timers[0].cb();
    assert.equal(state.has('group:1'), false, '触发后先清状态');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(wakes[0], { k: 'group:1', why: 'replyCheck' });
    // 指数退避：5 分钟内的第二次失败 → 15 秒
    state.set('group:2', { count: 1, at: Date.now() - 1000, delay: 3000 });
    assert.equal(mk()('group:2'), 15, '第二轮 15 秒');
    assert.equal(state.get('group:2').count, 2);
    state.set('group:3', { count: 1, at: Date.now() - 6 * 60000, delay: 3000 });
    assert.equal(mk()('group:3'), 3, '距上次超过 5 分钟算新一轮');
    assert.equal(state.get('group:3').count, 1);
    assert.equal(mk()('group:4', 65000), 65, 'minDelayMs 是硬下限');
    // 冷却不能被压低
    cooldown.set('group:5', Date.now() + 10 * 60000);
    const before = cooldown.get('group:5');
    mk()('group:5');
    assert.equal(cooldown.get('group:5'), before, '已有更长的冷却不缩短');
    // 唤醒异常只留痕
    const boom = mk({ wakeThrows: true });
    boom('group:6');
    timers[timers.length - 1].cb();
    await new Promise((r) => setImmediate(r));
    assert.match(logs[0], /\[capacity\] 重试唤醒异常 group:6: 唤醒炸了/);
    // 退避上限 5 分钟
    state.set('group:7', { count: 99, at: Date.now() - 1000, delay: 1000 });
    assert.equal(mk()('group:7'), 240, '指数封顶 240 秒（×1.0 抖动）');
  } finally {
    globalThis.setTimeout = realSet;
    Math.random = realRandom;
  }
  ok('schedule-capacity-retry：3s→15s 指数、5 分钟算新一轮、minDelay 硬下限、冷却只抬不压');
}

// 6) list-group-members-for-at
{
  const cache = new Map();
  const httpCalls = [];
  const mk = (o = {}) => createListGroupMembersForAt({
    groupAtMembersCache: cache,
    GROUP_AT_MEMBERS_TTL_MS: 60000,
    bot: {
      getGroupMemberList: async (gid) => {
        if (o.botThrows) throw new Error('网关没实现');
        assert.equal(gid, Number(String(gid)), '群号按数字传');
        return o.raw;
      },
    },
    onebotHttpAction: async (action, params) => { httpCalls.push({ action, params }); if (o.httpThrows) throw new Error('http 也挂了'); return o.httpRaw; },
  });
  const raw = [{ user_id: 1, card: ' 老魏 ', nickname: '魏' }, { userId: 2, nickname: '小李' }, { card: '没有 id' }];
  const got = await mk({ raw })('111');
  assert.deepEqual(got, [{ userId: '1', card: '老魏', nickname: '魏' }, { userId: '2', card: '', nickname: '小李' }], '映射字段并丢掉没有 userId 的');
  assert.equal(cache.get('111').members, got, '结果进缓存');
  const again = await mk({ botThrows: true })('111');
  assert.equal(again, got, 'TTL 内直接用缓存，不去问网关');
  assert.equal(httpCalls.length, 0);
  cache.get('111').ts = Date.now() - 120000;
  const fb = await mk({ botThrows: true, httpRaw: { data: [{ user_id: 3 }] } })('111');
  assert.deepEqual(fb, [{ userId: '3', card: '', nickname: '' }], 'bot 失败退回 HTTP 动作');
  assert.deepEqual(httpCalls[0], { action: 'get_group_member_list', params: { group_id: 111 } });
  assert.equal((await mk({ botThrows: true, httpThrows: true })('222')).length, 0, '两条路都挂就当拿不到');
  assert.equal(cache.has('222'), false, '空结果不写缓存，避免把「拿不到」固化');
  // 超 50 个群清理 30 分钟前的旧条目
  for (let i = 0; i < 60; i += 1) cache.set(`old${i}`, { members: [], ts: Date.now() - 40 * 60000 });
  await mk({ raw: [{ user_id: 9 }] })('333');
  assert.equal(cache.has('old0'), false, '超 50 条先清过期条目');
  ok('list-group-members-for-at：字段映射、TTL 缓存、HTTP 兜底、空结果不缓存、超量清理');
}

// 7) describe-animated-for-model
{
  const logs = [];
  const mk = (o = {}) => createDescribeAnimatedForModel({
    VIDEO_DESCRIBE: { enabled: o.enabled ?? true },
    log: (m) => logs.push(m),
    modelMediaLimits: 'LIMITS',
    toModelVideo: async (buf, info, limits) => {
      assert.equal(buf, 'BUF'); assert.equal(info, 'INFO'); assert.equal(limits, 'LIMITS');
      if (o.toThrows) throw new Error('转码炸了');
      return o.video ?? { ok: true, buffer: Buffer.from('vid'), mimeType: 'video/mp4', note: '已转 mp4' };
    },
    describeVideoViaAgnes: async (arg) => {
      assert.equal(arg.mimeType, 'video/mp4');
      assert.equal(arg.label, '群里的动图');
      if (o.descThrows) throw new Error('视觉链挂了');
      return `描述：${arg.dataBase64}`;
    },
  });
  assert.equal(await mk({ enabled: false })('BUF', 'INFO', '群里的动图'), null, '开关关了直接 null');
  assert.equal(await mk({ toThrows: true })('BUF', 'INFO', '群里的动图'), null);
  assert.match(logs[0], /\[video\] 群里的动图 转视频失败：转码炸了/);
  assert.equal(await mk({ video: { ok: false, error: '太大' } })('BUF', 'INFO', '群里的动图'), null);
  assert.match(logs[1], /走不了视频通道（太大），回落抽帧拼图/);
  const good = await mk()('BUF', 'INFO', '群里的动图');
  assert.equal(good.text, `描述：${Buffer.from('vid').toString('base64')}`, '视频 base64 传给视觉链');
  assert.equal(good.note, '已转 mp4');
  assert.equal(await mk({ descThrows: true })('BUF', 'INFO', '群里的动图'), null);
  assert.match(logs[2], /视频描述失败，回落抽帧拼图：视觉链挂了/);
  ok('describe-animated-for-model：开关优先、转码失败/通道不通/描述失败都回落不抛');
}

// 8) verify-file-uploaded-v2
{
  const realFetch = globalThis.fetch;
  const logs = [];
  const calls = [];
  const mk = (o = {}) => createVerifyFileUploadedV2({
    log: (m) => logs.push(m),
    cfg: { snowluma: o.snowluma ?? { httpUrl: 'http://127.0.0.1:3000/', accessToken: 'TK' } },
  });
  const stub = (o = {}) => {
    globalThis.fetch = async (url, opt) => {
      calls.push({ url, opt });
      if (o.throws) throw new Error('连不上');
      return { ok: o.ok !== false, json: async () => { if (o.jsonThrows) throw new Error('不是 json'); return o.body ?? { status: 'ok', retcode: 0, data: { url: 'https://cdn/x.zip' } }; } };
    };
  };
  try {
    stub();
    assert.equal(await mk()('private', '1', null), null, '没有 fileId 不校验');
    assert.deepEqual(await mk()('private', '1', 'f1'), { confirmed: true, hasUrl: true });
    assert.equal(calls[0].url, 'http://127.0.0.1:3000/get_private_file_url', 'httpUrl 末尾斜杠要去掉');
    assert.equal(calls[0].opt.headers.authorization, 'Bearer TK');
    assert.deepEqual(JSON.parse(calls[0].opt.body), { user_id: 1, file_id: 'f1' });
    assert.deepEqual(await mk()('group', '2', 'f2'), { confirmed: true, hasUrl: true });
    assert.equal(calls[1].url, 'http://127.0.0.1:3000/get_group_file_url');
    assert.deepEqual(JSON.parse(calls[1].opt.body), { group_id: 2, file_id: 'f2', busid: 102 }, '群文件要带 busid');
    stub({ body: { status: 'ok', retcode: 0, data: { url: '/srv/\local\\x.zip' } } });
    assert.equal(await mk()('private', '1', 'f1'), null, '回的是本机路径不算校验通过');
    stub({ body: { status: 'ok', retcode: 0, data: {} } });
    assert.equal(await mk()('private', '1', 'f1'), null, '没有 url 不算');
    stub({ body: { status: 'failed', retcode: 0 } });
    assert.equal(await mk()('private', '1', 'f1'), null, 'status 不是 ok 不算');
    stub({ body: { status: 'ok', retcode: 100 } });
    assert.equal(await mk()('private', '1', 'f1'), null, 'retcode 非 0 不算');
    stub({ ok: false });
    assert.equal(await mk()('private', '1', 'f1'), null);
    stub({ jsonThrows: true });
    assert.equal(await mk()('private', '1', 'f1'), null, 'body 不是 json 当空对象');
    stub({ throws: true });
    assert.equal(await mk()('private', '1', 'f1'), null);
    assert.match(logs[0], /\[file\] 发送后落地校验失败（不影响已发送）：连不上/);
    stub();
    await mk({ snowluma: {} })('private', '1', 'f1');
    assert.equal(calls[calls.length - 1].url.startsWith('http://127.0.0.1:3000/'), true, '没配默认打本机');
    assert.equal(calls[calls.length - 1].opt.headers.authorization, undefined, '没 token 就不带 Authorization');
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('verify-file-uploaded-v2：私聊/群文件两套参数、只认 http 直链、异常只留痕');
}

// 9) try-open-beg-license
{
  const now = Date.now();
  const mk = (o = {}) => {
    let saved = 0;
    const fn = createTryOpenBegLicense({
      FOOD_CFG: {
        enabled: o.enabled ?? true,
        begCooldownMs: 600000,
        begMaxPerDay: 3,
        allowTiers: ['low'],
        begLicenseTtlMs: 900000,
      },
      countBegsToday: ({ entries, now: n2 }) => { assert.equal(n2, Date.now() === n2 ? n2 : n2); return entries.filter((e) => n2 - e.at < 86400000).length; },
      planBeg: (arg) => { o.seen = arg; return o.plan ?? { allow: true, reason: 'ok' }; },
      begLicenseActive: ({ license, now: n2 }) => Boolean(license) && n2 - license.at < (license.ttlMs || 0),
      saveSocialV2State: () => { saved += 1; },
      get saved() { return saved; },
    });
    fn.getSaved = () => saved;
    fn.getSeen = () => o.seen;
    return fn;
  };
  assert.deepEqual(mk({ enabled: false })('k', {}), { allow: false, reason: 'disabled' });
  assert.deepEqual(mk()('k', null), { allow: false, reason: 'no-state' });
  const deny = mk({ plan: { allow: false, reason: 'too-hot' } });
  assert.deepEqual(deny('k', {}), { allow: false, reason: 'too-hot', begCountToday: 0 }, '计划拒绝时把今天次数带出来');
  assert.equal(deny.getSaved(), 0, '拒绝不落盘');
  const st = { begTimes: [now - 1000, 'bad', null, now - 2000] };
  const reuse = mk();
  reuse('k', st, { tier: 'low' });
  assert.equal(reuse.getSeen().begCountToday, 2, '脏数据先过滤再计数');
  assert.equal(reuse.getSeen().lastBegAt, now - 2000, '取数组最后一个有效值，不排序');
  assert.equal(reuse.getSeen().cooldownMs, 600000);
  assert.equal(reuse.getSeen().enabled, true);
  assert.deepEqual(st.begLicense, { at: reuse.getSeen().now, used: 0, ttlMs: 900000 }, '开出新许可');
  assert.equal(reuse.getSaved(), 1, '开许可要落盘');
  assert.equal(reuse('k', st).reason, 'reuse', '许可还有效就复用，不重复开');
  assert.equal(reuse.getSaved(), 1, '复用不再落盘');
  st.begLicense.at = now - 1000000;
  assert.equal(reuse('k', st).reason, 'ok', '过期许可重新开');
  assert.equal(reuse.getSaved(), 2);
  ok('try-open-beg-license：开关/无状态短路、计划拒绝带次数、许可复用与过期重开');
}

// 10) resolve-speak-emotion
{
  const refs = { annoyed: {}, low: {}, happy: {}, pout: {}, tender: {} };
  const mk = (o = {}) => createResolveSpeakEmotion({
    ttsConfig: (raw) => o.tcfg ?? { emotionRefs: refs },
    resolveEmotionPreset: (tcfg, want) => (tcfg.emotionRefs?.[want] ? { key: want } : null),
    cfg: { socialV2: { voice: { tts: {} } } },
    peopleEmotion: {
      snapshot: (arg) => {
        if (o.throwSnap) throw new Error('情绪库炸了');
        assert.equal(arg.qq, arg.qq);
        return { effective: o.eff ?? null };
      },
    },
  });
  assert.equal(mk()('private:1', 'Happy'), 'happy', '认得出的形容词走预设 key（小写）');
  assert.equal(mk()('private:1', '温柔一点'), '温柔一点', '认不出照传，剥掉首尾空格');
  assert.equal(mk()('private:1', '  高兴  '), '高兴');
  assert.equal(mk({ tcfg: { emotionRefs: {} } })('private:1'), '', '没配参考就不自带情绪');
  assert.equal(mk()('private:1'), '', '没情绪数据返回空');
  assert.equal(mk({ throwSnap: true })('private:1'), '', '情绪库炸了返回空');
  assert.equal(mk({ eff: { anger: 45 } })('private:1'), 'annoyed', '火气 45 走嗔怪');
  assert.equal(mk({ eff: { anger: 44, fatigue: 70 } })('private:1'), 'low', '疲惫 70 走低落');
  assert.equal(mk({ eff: { sadness: 45 } })('private:1'), 'low');
  assert.equal(mk({ eff: { anxiety: 55 } })('private:1'), 'low');
  assert.equal(mk({ eff: { joy: 65 } })('private:1'), 'happy');
  assert.equal(mk({ eff: { playfulness: 60 } })('private:1'), 'pout');
  assert.equal(mk({ eff: { shyness: 55 } })('private:1'), 'pout');
  assert.equal(mk({ eff: { affection: 70 } })('private:1'), 'tender');
  assert.equal(mk({ eff: { anger: 45 } })('group:1'), 'annoyed', '群里也按情绪走（群拿不到 qq）');
  assert.equal(mk({ eff: { joy: 10, anger: 10 } })('private:1'), '', '都不够阈值返回空');
  ok('resolve-speak-emotion：显式形容词优先、五档阈值按优先级、异常返回空');
}

console.log(`\n${n} 条全绿`);