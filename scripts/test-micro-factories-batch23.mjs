// 微型搬运工厂批量直测（第 23 批）：10 个模块。
import assert from 'node:assert/strict';
import nodePath from 'node:path';

import { createBuildEmotionReadLine } from '../src/bridge-build-emotion-read-line.js';
import { createStartDiaryInbox } from '../src/bridge-start-diary-inbox.js';
import { createGatewayAcquire } from '../src/bridge-gateway-acquire.js';
import { createCurrentRoleHintV2 } from '../src/bridge-current-role-hint-v2.js';
import { createSetInitialPrompt } from '../src/bridge-set-initial-prompt.js';
import { createBuildPrivateBegHintLine } from '../src/bridge-build-private-beg-hint-line.js';
import { createArchiveRetiredGroupSessions } from '../src/bridge-archive-retired-group-sessions.js';
import { createSchedulePromotionExpiry } from '../src/bridge-schedule-promotion-expiry.js';
import { createFindMessageMedia } from '../src/bridge-find-message-media.js';
import { createDescribeImageViaAgnes } from '../src/bridge-describe-image-via-agnes.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) build-emotion-read-line
{
  const logs = [];
  const recent = new Map();
  const f = createBuildEmotionReadLine({
    readEmotion: (t) => (t === '算不出来' ? null : { summary: `算出来的：${t}` }),
    buildLocalEmotionReadLine: (t) => `本地兜底：${t}`,
    log: (m) => logs.push(m),
    social: { recentMessages: recent },
    ROAST_TARGET_WORDS: ['你'],
    ROAST_TARGET_RE: /在吗/,
  });
  assert.equal(f('group:1'), '', '没有任何消息返回空');
  assert.equal(f('group:1', null), '');
  recent.set('group:1', [{ isSelf: true, text: '我自己' }, { sender: '我', text: '也是我' }]);
  assert.equal(f('group:1'), '', '自己的消息不算对方情绪');
  recent.set('group:1', [{ sender: '1', text: '在吗' }]);
  assert.equal(f('group:1'), '算出来的：在吗', '没算过就现算');
  const st = { recentMessages: [{ sender: '1', text: 'x', emotionRead: { modulatedLine: '调制行', residualLine: '余波' } }] };
  assert.equal(f('private:1', st), '调制行\n余波', '优先调制行，余波另起一行');
  assert.equal(f('private:1', { recentMessages: [{ sender: '1', text: 'x', emotionRead: { summary: '摘要' } }] }), '摘要');
  assert.equal(f('private:1', { recentMessages: [{ sender: '1', plain: '说点啥', emotionRead: null }] }), '算出来的：说点啥', 'plain 优先于 text');
  assert.equal(f('group:1', { recentMessages: [{ sender: '1', emotionRead: null }] }), '', '啥正文都没有返回空');
  assert.equal(f('group:1', { recentMessages: [{ sender: '1', text: '算不出来', emotionRead: null }] }), '', '算不出情绪返回空');
  assert.equal(f('group:1', { recentMessages: [{ sender: '1', plain: '随便聊' }] }), '（群友闲聊，未必对你）算出来的：随便聊', '群里不是冲她说要打标');
  assert.equal(f('group:1', { recentMessages: [{ sender: '1', plain: '你怎么看' }] }).startsWith('（群友闲聊'), false, '点名她会用词表命中');
  assert.equal(f('group:1', { recentMessages: [{ sender: '1', plain: '在吗' }] }).startsWith('（群友闲聊'), false, '正则命中也不打标');
  assert.equal(f('private:1', { recentMessages: [{ sender: '1', plain: '随便聊' }] }), '算出来的：随便聊', '私聊不打群聊标');
  const boom = createBuildEmotionReadLine({
    readEmotion: () => { throw new Error('情绪库炸了'); },
    buildLocalEmotionReadLine: () => '',
    log: (m) => logs.push(m),
    social: { recentMessages: new Map([['k', [{ sender: '1', text: 'x' }]]]) },
    ROAST_TARGET_WORDS: [], ROAST_TARGET_RE: /$^/,
  });
  assert.equal(boom('k'), '', '整段异常返回空');
  assert.match(logs[0], /\[对方情绪\] 判定失败，跳过本轮：情绪库炸了/);
  ok('build-emotion-read-line：跳过自己、调制行优先、群聊闲聊打标、异常不抛');
}

// 2) start-diary-inbox
{
  const realSetInterval = globalThis.setInterval;
  const realSetTimeout = globalThis.setTimeout;
  const intervals = [];
  const timeouts = [];
  globalThis.setInterval = (cb, ms) => { intervals.push({ cb, ms }); return { unref() {} }; };
  globalThis.setTimeout = (cb, ms) => { timeouts.push({ cb, ms }); return { unref() {} }; };
  try {
    const logs = [];
    const removed = [];
    const renamed = [];
    const contents = new Map([
      ['a.json', '\uFEFF{"scene":"d1","text":"日记","date":"2025-01-01"}'],
      ['b.json', '{坏掉的 json'],
    ]);
    let appendResult = { ok: true, date: '2025-01-01', bytes: 12 };
    const f = createStartDiaryInbox({
      diaryInboxDir: () => '/srv/\inbox',
      fs: {
        mkdirSync: () => {},
        readdirSync: () => { if (contents.size === 0) throw new Error('目录没了'); return [...contents.keys()]; },
        readFileSync: (f2) => contents.get(nodePath.basename(f2)),
        unlinkSync: (f2) => { removed.push(f2); contents.delete(nodePath.basename(f2)); },
        renameSync: (a, b) => { renamed.push(b); contents.delete(nodePath.basename(a)); },
      },
      log: (m) => logs.push(m),
      path: nodePath,
      appendSceneDiary: (scene, text, opt) => {
        if (opt.date) assert.equal(opt.date, '2025-01-01');
        assert.equal(typeof scene, 'string');
        assert.equal(typeof text, 'string');
        return appendResult;
      },
      cfg: {},
    });
    f();
    assert.equal(intervals[0].ms, 60000, '每分钟扫一次');
    assert.equal(timeouts[0].ms, 8000, '启动 8 秒后先扫一次');
    assert.match(logs[0], /\[diary-inbox\] 投递箱已监听：/srv/\inbox/);
    timeouts[0].cb();
    assert.equal(removed.length, 1, '成功写入后删掉投递文件');
    assert.match(logs[1], /收到 2 份兜底日记，开始写入/);
    assert.match(logs[2], /\[diary-inbox\] d1 2025-01-01 已写入（12 字节）/);
    assert.equal(renamed.length, 1, '坏投递改名留档不重试');
    assert.match(renamed[0], /b\.json\.bad$/);
    assert.match(logs[3], /b\.json 处理失败：/);
    // 写入失败也走 .bad
    contents.set('c.json', '{"scene":"d2","text":"x"}');
    appendResult = { ok: false, error: '当天已有一份' };
    intervals[0].cb();
    assert.match(logs[logs.length - 1], /c\.json 处理失败：当天已有一份/);
    // 空目录不刷日志
    const before = logs.length;
    contents.clear();
    intervals[0].cb();
    assert.equal(logs.length, before, '没有文件不刷日志');
    intervals[0].cb();
    assert.equal(logs.length, before, '目录读不了直接安静返回');
    // cfg 里配了目录优先
    const logs2 = [];
    createStartDiaryInbox({
      diaryInboxDir: () => '/srv/\default-inbox',
      fs: { mkdirSync: () => { throw new Error('建不了'); }, readdirSync: () => [] },
      log: (m) => logs2.push(m),
      path: nodePath,
      appendSceneDiary: () => ({ ok: true }),
      cfg: { socialV2: { diaryInboxDir: '/srv/\自定义' } },
    })();
    assert.match(logs2[0], //srv/\自定义/, 'cfg 配的目录优先，mkdri 失败也不拦');
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.setTimeout = realSetTimeout;
  }
  ok('start-diary-inbox：1 分钟 tick + 启动 8 秒先扫、成功删文件、坏投递改名留档');
}

// 3) gateway-acquire
{
  const rpm = new Map();
  const inflight = new Map();
  const mk = (o = {}) => createGatewayAcquire({
    gwProviderRpm: rpm,
    gwProviderInflight: inflight,
    gatewayLimits: () => o.lim ?? { concurrency: { p: 2 }, defaultConcurrency: 1, rpm: {} },
  });
  const a = mk()('p');
  assert.equal(a.ok, true);
  assert.equal(inflight.get('p'), 1);
  a.release();
  assert.equal(inflight.has('p'), false, '归零就删键，别留 0');
  a.release();
  assert.equal(inflight.has('p'), false, '重复 release 是空操作');
  const b = mk()('p');
  const c = mk()('p');
  assert.equal(b.ok, true);
  assert.equal(c.ok, true, '上限 2，第二个还能进');
  const over = mk()('p');
  assert.equal(over.ok, false, '超过并发上限');
  assert.equal(over.why, 'busy>2');
  b.release();
  assert.equal(inflight.get('p'), 1, '释放一个还剩一个');
  c.release();
  assert.equal(inflight.has('p'), false);
  // 走默认并发
  const d = mk()('other');
  assert.equal(inflight.get('other'), 1);
  assert.equal(mk()('other').ok, false, '默认并发 1');
  d.release();
  // rpm 限制
  const limited = mk({ lim: { concurrency: {}, defaultConcurrency: 5, rpm: { q: 1 } } });
  assert.equal(limited('q').ok, true);
  assert.equal(limited('q').why, 'rpm>1', '一分钟内第二次被 rpm 卡');
  rpm.set('q', [Date.now() - 120000]);
  assert.equal(limited('q').ok, true, '过期的时间戳先被清掉');
  assert.equal(rpm.get('q').length, 1, '新的一次记账');
  ok('gateway-acquire：并发上限/默认并发/rpm 一分钟窗口/幂等 release');
}

// 4) current-role-hint-v2
{
  const f = createCurrentRoleHintV2({
    convertExampleSpacesToComma: (line) => line.replace(/ /g, '，'),
    GEN1_ROLE_LINE_RE: /^〔一代〕/,
    roleHintForMode: (mode, opts) => {
      assert.equal(mode, 'v2');
      return opts.raw ?? '';
    },
  });
  assert.equal(f({ raw: '' }), '');
  assert.equal(f(), '');
  const raw = [
    '角色：小吉',
    '〔一代〕这行是一代专用指令，二代不要',
    '## 回复示例',
    '用户：在吗 我在',
    '〔一代〕示例段里的也照样转逗号',
    '## 下一节',
    '〔一代〕这行又该滤掉',
    '正常一行',
  ].join('\n');
  const out = f({ raw }).split('\n');
  assert.equal(out[0], '角色：小吉');
  assert.equal(out[1], '## 回复示例', '示例节标题保留');
  assert.equal(out[2], '用户：在吗，我在', '示例段内空格改逗号');
  assert.equal(out[3], '〔一代〕示例段里的也照样转逗号', '示例段内不按一代过滤');
  assert.equal(out[4], '## 下一节', '遇到下一个 ## 退出示例段');
  assert.equal(out.includes('〔一代〕这行又该滤掉'), false, '非示例段的一代指令整行过滤');
  assert.equal(out[out.length - 1], '正常一行');
  assert.equal(f({ raw: '## 回复示例（空格代表前后分两条消息回答）' }), '## 回复示例（示例中已用逗号表示停顿；想分多条请用数组）', '标题里的老语义改写');
  ok('current-role-hint-v2：一代指令过滤、示例段保标题/空格转逗号、## 收小节');
}

// 5) set-initial-prompt
{
  const prompts = new Map();
  let saveOk = true;
  const f = createSetInitialPrompt({
    normalizeInitialPromptText: (t) => String(t ?? '').replace(/\s+/g, ' ').trim(),
    initialPrompts: prompts,
    initialPromptMaxChars: () => 5,
    saveInitialPrompts: () => saveOk,
    canonicalV2Key: (k) => (/^(group|private):\d+$/.test(String(k)) ? String(k) : null),
  });
  assert.deepEqual(f('bad-key', 'x'), { ok: false, statusCode: 400, error: 'key 格式应为 group:群号 或 private:QQ号' });
  assert.deepEqual(f('group:1', '一二三四五六'), { ok: false, statusCode: 400, error: '初始提示词过长（6 字符，上限 5）；请精简后重试' });
  assert.deepEqual(f('group:1', '  你好   呀  '), { ok: true, key: 'group:1', deleted: false, chars: 4, entry: prompts.get('group:1') }, '空白归一后入库');
  const created = prompts.get('group:1').createdAt;
  assert.equal(typeof created, 'number');
  assert.equal(prompts.get('group:1').text, '你好 呀');
  assert.deepEqual(f('group:1', ''), { ok: true, key: 'group:1', deleted: true, chars: 0, entry: null });
  assert.equal(prompts.has('group:1'), false, '空文本等于删除');
  // 保存失败回滚
  saveOk = false;
  prompts.set('private:2', { text: '旧的', createdAt: 111 });
  const bad = f('private:2', '新的');
  assert.equal(bad.ok, false);
  assert.equal(bad.statusCode, 500);
  assert.match(bad.error, /保存失败：state\/initial-prompts\.json 写入失败，已回滚/);
  assert.equal(prompts.get('private:2').text, '旧的', '失败要回滚成原文');
  const badDel = f('private:2', '');
  assert.match(badDel.error, /删除失败/);
  assert.equal(prompts.has('private:2'), true, '删除失败也要回滚回来');
  saveOk = true;
  prompts.set('private:3', { text: '旧', createdAt: 222 });
  const upd = f('private:3', '新');
  assert.equal(upd.entry.createdAt, 222, 'createdAt 沿用第一次的');
  assert.equal(upd.entry.updatedAt >= 222, true);
  assert.equal(upd.entry.text, '新');
  ok('set-initial-prompt：key 校验、超长拒绝、空文本删除、写失败双向回滚、createdAt 沿用');
}

// 6) build-private-beg-hint-line
{
  const logs = [];
  let saved = 0;
  const mk = (o = {}) => createBuildPrivateBegHintLine({
    countBegsToday: ({ entries }) => entries.length,
    recentMentionsFoodOrMoney: () => o.mentionsFood ?? false,
    log: (m) => logs.push(m),
    describeCooldown: (ms) => `${ms / 60000} 分钟`,
    buildPrivateBegLine: (arg) => `讨饭台词:${arg.addressee}:${arg.outOfMoney ? '没钱' : '聊到饭'}:${arg.minuteGap}`,
    begCooldownRemainOf: () => o.cooldownRemain ?? 0,
    isBalanceStopped: () => o.stopped ?? false,
    saveSocialV2State: () => { saved += 1; },
    foodForwardArgs: () => ({ cash: 0 }),
    FOOD_CFG: o.cfg ?? { privateBeg: { enabled: true, targets: { 'private:1': { addressee: '姐', line: '给点饭钱' } } }, begMaxPerDay: 3, begCooldownMs: 600000 },
  });
  const st = { begTimes: [] };
  assert.equal(mk({ cfg: { privateBeg: { enabled: false }, begMaxPerDay: 3 } })('private:1', st), '', '开关关了不讨饭');
  assert.equal(mk({ cfg: {} })('private:1', st), '', '没配 privateBeg 不讨饭');
  assert.equal(mk()('private:1', null), '', '没会话状态不讨饭');
  assert.equal(mk()('private:9', st), '', '没配称呼的对象不讨饭');
  assert.equal(mk({ cooldownRemain: 60000 })('private:1', st), '', '冷却没到不讨饭');
  assert.equal(mk()('private:1', { begTimes: [Date.now(), Date.now(), Date.now()] }), '', '今天讨够了不讨饭');
  assert.equal(mk()('private:1', st), '', '没到饭点话题、也没缺钱，不开口');
  assert.equal(mk({ mentionsFood: true })('private:1', st), '讨饭台词:姐:聊到饭:0\n\n', '聊到饭就顺势卖惨');
  assert.equal(saved, 1);
  assert.equal(st.begTimes.length, 1, '讨一次记一次');
  const st2 = { begTimes: [Date.now() - 180000] };
  assert.match(mk({ stopped: true })('private:1', st2), /没钱:3/, '余额见底不用等话题，分钟差也带上');
  assert.equal(mk({ mentionsFood: true, cfg: { privateBeg: { enabled: true, targets: { 'private:1': { addressee: '姐', line: 'x' } } }, begMaxPerDay: 30 } })('private:1', { begTimes: [Date.now() - 180000] }).includes('3'), true, '聊到饭也带分钟差');
  // begTimes 只留最近 30 条
  const many = { begTimes: Array.from({ length: 35 }, (_, i) => Date.now() - (i + 1) * 1000) };
  mk({ stopped: true, cfg: { privateBeg: { enabled: true, targets: { 'private:1': { addressee: '姐', line: 'x' } } }, begMaxPerDay: 100, begCooldownMs: 600000 } })('private:1', many);
  assert.equal(many.begTimes.length, 30, 'begTimes 只留最近 30 条');
  assert.match(logs[logs.length - 1], /\[food\] private:1 私聊讨饭放行（余额见底，今日第 36 次，冷却 10 分钟）/);
  ok('build-private-beg-hint-line：开关/对象/冷却/次数四道门、缺钱或聊到饭才开口');
}

// 7) archive-retired-group-sessions
{
  const logs = [];
  const hidden = [];
  let saved = 0;
  let failOn = null;
  const mk = (o = {}) => createArchiveRetiredGroupSessions({
    canArchiveSession: () => o.can !== false,
    log: (m) => logs.push(m),
    hideArchivedProjection: (sid, why) => hidden.push({ sid, why }),
    api: {
      workspace: {
        archiveSession: async ({ sessionId }) => { if (sessionId === failOn) throw new Error('DSH 忙'); return { ok: true }; },
      },
    },
    state: o.state,
    withTimeout: (p) => p,
    DSH_CONTROL_TIMEOUT_MS: 1000,
    saveState: () => { saved += 1; },
  });
  const state = { sessions: { 'group:1': 'cur' }, retiredSessions: { 'group:1': ['cur', null, 's1', 's2'] } };
  await mk({ state })('group:1');
  assert.deepEqual(state.retiredSessions['group:1'], [], '全部归档完就清空');
  assert.deepEqual(hidden.map((h) => h.sid), ['s1', 's2'], '当前会话与空 id 不动');
  assert.equal(hidden[0].why, '群聊收旧 group:1');
  assert.match(logs[0], /\[archive\] group:1 已归档 2 个历史会话/);
  assert.equal(saved, 1);
  failOn = 'bad';
  const state2 = { sessions: {}, retiredSessions: { 'group:2': ['ok', 'bad'] } };
  await mk({ state: state2 })('group:2');
  assert.deepEqual(state2.retiredSessions['group:2'], ['bad'], '失败的留在登记里等重试');
  assert.match(logs[logs.length - 2], /归档群聊旧会话失败 group:2 \/ bad: DSH 忙/);
  assert.match(logs[logs.length - 1], /已归档 1 个历史会话，另有 1 个待重试/);
  const state3 = { sessions: {}, retiredSessions: { 'group:3': [] } };
  await mk({ state: state3, can: false })('group:3');
  assert.deepEqual(state3.retiredSessions['group:3'], [], '不允许归档就直接返回');
  await mk({ state: { sessions: {}, retiredSessions: {} } })('group:4');
  ok('archive-retired-group-sessions：跳过当前会话、失败留登记、归档后隐藏投影');
}

// 8) schedule-promotion-expiry
{
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const timers = [];
  const clearedIds = [];
  globalThis.setTimeout = (cb, ms) => { const t = { cb, ms, unrefed: false, unref() { this.unrefed = true; } }; timers.push(t); return t; };
  globalThis.clearTimeout = (h) => { clearedIds.push(h); };
  try {
    const logs = [];
    let timer = null;
    let epoch = 0;
    const applied = new Set(['s1', 's2']);
    const cache = new Map([['s1', {}], ['s2', {}], ['s3', {}]]);
    const mk = (o = {}) => createSchedulePromotionExpiry({
      sessionModelCache: o.cache ?? cache,
      modelAppliedSessions: applied,
      log: (m) => logs.push(m),
      effectivePromotion: (k) => (o.ends ? { until: o.ends[k] } : {}),
      refreshAutoPromotion: (why) => { if (o.refreshThrows) throw new Error('重算炸了'); logs.push(`refresh:${why}`); },
      setPromotionTimer: (t) => { timer = t; },
      getPromotionTimer: () => timer,
      bumpModelSelectionEpoch: () => { epoch += 1; },
    });
    // 没有到期时间 → 不排
    mk()();
    assert.equal(timer, null, '没促销窗口就不排');
    assert.equal(timers.length, 0);
    // 有到期时间 → 按最近的排（至少 1 秒）
    const ends = { private: Date.now() + 5000, group: Date.now() + 9000 };
    mk({ ends })();
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms >= 1000 && timers[0].ms <= 6000, true, '按最近到期的排');
    assert.equal(timers[0].unrefed, true);
    // 已有定时器先清
    const prev = timer;
    mk({ ends })();
    assert.equal(clearedIds[0], prev, '重排要先 clearTimeout');
    // 到期回调
    timers[timers.length - 1].cb();
    assert.equal(applied.size, 0, '到期作废所有已应用记录');
    assert.equal(epoch, 1);
    assert.match(logs.find((m) => m.includes('促销窗口到期')), /\[modelChain\] 🎫 促销窗口到期，2 个会话的模型应用记录已作废/);
    assert.equal(logs.includes('refresh:窗口到期重算'), true, '到期后重算自动计划');
    // 清理抛错只留痕
    const boomCache = { keys: () => { throw new Error('缓存坏了'); } };
    const boom = mk({ ends: { private: Date.now() + 1000 }, cache: boomCache });
    boom();
    timers[timers.length - 1].cb();
    assert.match(logs.find((m) => m.includes('促销到期清理失败')), /⚠️ 促销到期清理失败：缓存坏了/);
    // 重算抛错不影响
    const r = mk({ ends: { private: Date.now() + 1000 }, refreshThrows: true });
    r();
    timers[timers.length - 1].cb();
    ok('schedule-promotion-expiry：按最近到期排、到期作废记录并重算、异常只留痕');
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}

// 9) find-message-media
{
  const store = new Map();
  const convs = new Map();
  const mk = (o = {}) => createFindMessageMedia({
    messageMediaStore: store,
    getSocialV2State: () => o.st ?? null,
    currentMode: o.mode ?? 'gen1',
    socialV2: { conversations: convs },
  });
  assert.deepEqual(mk()('group:1', ''), [], '空 ref 返回空数组');
  assert.deepEqual(mk()('group:1', null), []);
  const media = [{ type: 'image', url: 'a' }];
  store.set('group:1', new Map([['m1', media]]));
  assert.equal(mk()('group:1', 'm1'), media, '一代按 messageId 从 store 取');
  assert.deepEqual(mk()('group:1', 'nope'), []);
  const seqStore = new Map([['group:2', new Map([['77', media]])]]);
  const f2 = createFindMessageMedia({
    messageMediaStore: seqStore, getSocialV2State: () => null, currentMode: 'gen1', socialV2: { conversations: new Map() },
  });
  assert.equal(f2('group:2', '77'), media, '按 seq 也能命中');
  // 二代：会话状态里的 media
  const st = {
    recentMessages: [{ messageId: 'm9', media }],
    unread: [{ seq: 12, media: [{ type: 'video' }] }],
  };
  convs.set('group:3', {});
  assert.equal(mk({ mode: 'reserved2', st })('group:3', 'm9'), media, '二代从 recentMessages 取');
  assert.deepEqual(mk({ mode: 'reserved2', st })('group:3', '12'), [{ type: 'video' }], 'unread 里的也能取');
  assert.deepEqual(mk({ mode: 'reserved2', st })('group:3', 'zzz'), [], '二代没有就回落 store');
  const noMedia = { recentMessages: [{ messageId: 'm1', media: [] }] };
  store.set('group:4', new Map([['m1', media]]));
  assert.equal(mk({ mode: 'reserved2', st: noMedia })('group:4', 'm1'), media, '二代 media 空时回落 store');
  const boom = createFindMessageMedia({
    messageMediaStore: store,
    getSocialV2State: () => { throw new Error('状态坏了'); },
    currentMode: 'reserved2',
    socialV2: { conversations: convs },
  });
  assert.equal(boom('group:4', 'm1'), media, '二代读取异常时老老实实回落到 store');
  ok('find-message-media：一代 store、二代 recentMessages/unread、异常回落');
}

// 10) describe-image-via-agnes
{
  const realFetch = globalThis.fetch;
  const logs = [];
  const calls = [];
  const mk = (o = {}) => createDescribeImageViaAgnes({
    loadAgnesAccounts: () => o.accounts ?? [{ endpoint: 'http://agnes.local/', key: 'KEY1' }],
    log: (m) => logs.push(m),
    IMAGE_DESCRIBE: { agnesModel: 'vision-1' },
    DESCRIBE_PROMPT: '描述这张图',
  });
  const stub = (o = {}) => {
    globalThis.fetch = async (url, opt) => {
      calls.push({ url, opt });
      return {
        ok: o.ok !== false,
        status: o.status ?? 200,
        json: async () => { if (o.jsonThrows) throw new Error('不是 json'); return o.body ?? { choices: [{ message: { content: ' 一只猫 ' } }] }; },
      };
    };
  };
  try {
    stub();
    assert.equal(await mk()({ dataBase64: 'AAA', mimeType: 'image/jpeg', label: '群里的图' }), '一只猫', '取回并 trim');
    assert.equal(calls[0].url, 'http://agnes.local/chat/completions', 'endpoint 末尾斜杠要去掉');
    assert.equal(calls[0].opt.headers.Authorization, 'Bearer KEY1');
    const body = JSON.parse(calls[0].opt.body);
    assert.equal(body.model, 'vision-1');
    assert.equal(body.max_tokens, 700);
    assert.equal(body.messages[0].content[0].text, '描述这张图');
    assert.equal(body.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,AAA');
    assert.match(logs[0], /\[image\] 识图 群里的图 → Agnes\/vision-1，\d+\.\ds \/ 3 字/);
    await mk()({ dataBase64: 'BBB', label: '没给类型' });
    assert.equal(JSON.parse(calls[1].opt.body).messages[0].content[1].image_url.url, 'data:image/png;base64,BBB', '没给 mimeType 默认 png');
    stub({ ok: false, status: 500, body: { error: { message: '服务挂了' } } });
    await assert.rejects(() => mk()({ dataBase64: 'x', label: 'l' }), /识图 API 返回 HTTP 500：服务挂了/);
    stub({ ok: false, status: 502, body: {} });
    await assert.rejects(() => mk()({ dataBase64: 'x', label: 'l' }), /识图 API 返回 HTTP 502：未知错误/);
    stub({ body: { choices: [] } });
    await assert.rejects(() => mk()({ dataBase64: 'x', label: 'l' }), /识图 API 返回空内容/);
    stub({ jsonThrows: true });
    await assert.rejects(() => mk()({ dataBase64: 'x', label: 'l' }), /识图 API 返回空内容/);
    // 多账号随机挑：只验证能跑通
    stub();
    const two = await mk({ accounts: [{ endpoint: 'http://a', key: 'A' }, { endpoint: 'http://b', key: 'B' }] })({ dataBase64: 'x', label: 'l' });
    assert.equal(two, '一只猫');
    assert.equal(/^Bearer [AB]$/.test(calls[calls.length - 1].opt.headers.Authorization), true, '多账号里挑一个');
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('describe-image-via-agnes：请求体结构、默认 png、HTTP 失败/空内容都抛，日志带耗时');
}

console.log(`\n${n} 条全绿`);