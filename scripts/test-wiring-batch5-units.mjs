// 第五批搬运工厂直测：record-sent-messages-v2 / resolve-media-list / pick-upgrade-target。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecordSentMessagesV2 } from '../src/bridge-sent-record.js';
import { createResolveMediaList } from '../src/bridge-media-list.js';
import { createPickUpgradeTarget } from '../src/bridge-upgrade-target.js';

const mkLog = () => { const lines = []; const f = (m) => lines.push(String(m)); f.lines = lines; return f; };

function mkSent(over = {}) {
  const log = mkLog();
  const saved = { n: 0 };
  const acked = { video: 0, meme: 0 };
  const recorded = [];
  const dayNotes = [];
  const st = over.state || { recentMessages: [], wakeTurn: { sent: 0 }, preSleepWaitSatisfiedAt: 9, preSleepWaitObservedAt: 9, preSleepWaitAccumMs: 9 };
  const f = createRecordSentMessagesV2({
    ackVideoJobNotices: () => { acked.video += 1; },
    ackMemeJobNotices: () => { acked.meme += 1; },
    getSocialV2State: () => st,
    redactKnownTokensOnly: (s) => s.replace(/sk-\w+/g, 'sk-***'),
    saveSocialV2State: () => { saved.n += 1; },
    cfg: over.cfg || {},
    FOOD_CFG: { begCooldownMs: 7200000 },
    aiSent: { record: (k, t, at) => recorded.push({ k, t, at }) },
    log,
    countBegsToday: () => 2,
    describeCooldown: (ms) => `${Math.round(ms / 3600000)} 小时`,
    noteDayMessage: over.noteDayMessage || ((k, m, o) => dayNotes.push({ k, m, o })),
    ...over.deps
  });
  return { f, log, st, saved, acked, recorded, dayNotes };
}

test('recordSentMessagesV2：清两份回执、脱敏截断、补 message_id、系统话不登记', () => {
  const s = mkSent();
  const msgs = ['你好 sk-abc123', '⚠️ 这段对话我记太多了，换个新本子', '正常第二句'];
  msgs.ids = [111, 222, null];
  s.f('group:1', msgs, { systemNotice: true });
  assert.equal(s.acked.video, 1);
  assert.equal(s.acked.meme, 1);
  assert.equal(s.saved.n, 1);
  assert.equal(s.st.wakeTurn.sent, 3);
  assert.equal(s.st.preSleepWaitAccumMs, 0, '开口了就把睡前等待清零');

  const texts = s.st.recentMessages.map((m) => m.text);
  assert.equal(texts.length, 2, '系统话不进上下文');
  assert.equal(texts[0], '你好 sk-***', '敏感串被脱敏');
  assert.equal(s.st.recentMessages[0].messageId, '111', '补平台 id 走字符串');
  assert.equal(s.st.recentMessages[0].isSelf, true);
  assert.equal(s.st.recentMessages[0].isOwner, false, '自己说的话绝不算 owner 说的');
  assert.equal(s.st.recentMessages[0].systemNotice, true, 'systemNotice 透传');
  assert.equal(s.recorded.length, 3, '三句都登记指纹（含系统话，判重仍需指纹）');
  assert.equal(s.dayNotes.length, 2, '日档只记真正说出口的两句');
});

test('recordSentMessagesV2：讨饭只落账一次，日档炸了不挡发送，recent 按上限裁', () => {
  const st = { recentMessages: [], wakeTurn: {}, begLicense: { used: 1, logged: false }, begTimes: [Date.now() - 30 * 24 * 3600 * 1000, Date.now() - 3600 * 1000] };
  const s = mkSent({
    state: st,
    cfg: { socialV2: { context: { recentLimit: 2 } } },
    noteDayMessage: () => { throw new Error('日档坏了'); }
  });
  s.f('group:1', ['讨口饭']);
  assert.equal(st.begLicense.logged, true);
  assert.equal(st.begTimes.length, 2, '七天外的那条被丢掉，今天这条补进来');
  assert.match(s.log.lines[0], /说出一句讨饭，今日已讨 2 次，冷却 2 小时/);

  s.f('group:1', ['再一句']);
  assert.equal(s.log.lines.filter((l) => /讨饭/.test(l)).length, 1, '同一许可只落一次账');
  assert.equal(st.recentMessages.length, 2, 'recent 裁到上限');

  // 非数组 messages 也不炸
  const s2 = mkSent();
  s2.f('group:1', null);
  assert.equal(s2.st.recentMessages.length, 0);
  assert.equal(s2.st.wakeTurn.sent, 0);
});

function mkMedia(over = {}) {
  const log = mkLog();
  const calls = { convert: [], person: 0, text: 0 };
  const f = createResolveMediaList({
    fetchFaceMedia: over.fetchFaceMedia || (async (m) => ({ buffer: Buffer.from('face'), mimeType: 'image/png', text: `[表情#${m.faceId}]` })),
    toModelMedia: over.toModelMedia || (async (buf, mime, label) => ({ ok: true, buffer: Buffer.from('x'), mimeType: mime, label, note: '已压缩' })),
    fetchOneBotImage: over.fetchOneBotImage || (async () => ({ buffer: Buffer.from('img'), mimeType: 'image/jpeg' })),
    personHintFor: async () => { calls.person += 1; return '画面里有 2 个人'; },
    textHintFor: async () => { calls.text += 1; return '图上文字：加油'; },
    resolveSessionModel: over.resolveSessionModel || (() => ({ provider: 'p', model: 'm' })),
    MAX_MEDIA_COUNT: over.maxCount ?? 2,
    MAX_MEDIA_BYTES: over.maxBytes ?? 1000,
    SEND_IMAGES: over.sendImages !== false,
    convertImagesToText: async (parts, target, opts) => { calls.convert.push({ parts, target, opts }); return { parts, target, opts }; },
    stickerLabel: (s) => (s ? `[表情包:${String(s).replace(/[[\]]/g, '')}]` : null),
    kindOfKey: (k) => (String(k || '').startsWith('group:') ? 'group' : 'private'),
    log
  });
  return { f, log, calls };
}

test('resolveMediaList：表情/图片各走三条分支，超限跳过，前 3 张才跑旁注', async () => {
  const m = mkMedia({ maxCount: 3 });
  const out = await m.f([
    { kind: 'face', faceId: 21 },
    { kind: 'image', summary: '哦鲸鲸' },
    { kind: 'image' },
    null,
    { kind: 'image' }
  ], 'private:9');
  const texts = out.parts.filter((p) => p.type === 'text').map((p) => p.text);
  assert.ok(texts.includes('[表情#21]'), '表情自带的文字标签');
  assert.ok(texts.includes('[表情包:哦鲸鲸]'));
  assert.ok(texts.includes('[图片3]'), '没名字的普通图');
  assert.match(texts.join('|'), /超过单条上限 3，已跳过/, '第 3 条起直接给提示');
  assert.equal(m.calls.person, 2, '两张真图（index 2/3）跑了人物旁注，表情不跑');
  assert.equal(out.parts.filter((p) => p.type === 'image').length, 3, 'SEND_IMAGES 开着就真塞图：表情+两张真图');
  assert.deepEqual(out.target, { provider: 'p', model: 'm' });
  assert.deepEqual(out.opts, { blindTextOnly: false, viewKey: 'private:9' });

  const group = await mkMedia().f([{ kind: 'image' }], 'group:1');
  assert.equal(group.opts.blindTextOnly, true, '群聊按看不见图处理');
});

test('resolveMediaList：压缩失败/超体积/动图转述/开关关掉 都有话说', async () => {
  // 压不到可用体积
  const bad = mkMedia({ toModelMedia: async () => ({ ok: false, error: '压缩后仍超 3MB' }) });
  const a = await bad.f([{ kind: 'image' }], 'private:1');
  assert.match(a.parts.map((p) => p.text).join('|'), /\[图片1\]（压缩后仍超 3MB）/);

  // 总量超限
  const heavy = mkMedia({ maxBytes: 0 });
  const b = await heavy.f([{ kind: 'image' }], 'private:1');
  assert.match(b.parts.map((p) => p.text || '').join('|'), /（图片总大小超限，已跳过）/);

  // 动图转述：只给文字，不塞 image part
  const anim = mkMedia({ toModelMedia: async () => ({ described: true, description: '是一只猫在打滚', note: '按时间轴转述' }) });
  const c = await anim.f([{ kind: 'sticker', summary: '' }], 'private:1');
  assert.match(c.parts.map((p) => p.text).join('|'), /\[表情包1\]是一只猫在打滚/);
  assert.equal(c.parts.filter((p) => p.type === 'image').length, 0);

  // 取图失败 / 表情没有 buffer
  const fail = mkMedia({ fetchOneBotImage: async () => null, fetchFaceMedia: async () => ({ text: '' }) });
  const d = await fail.f([{ kind: 'image' }, { kind: 'face', faceId: 7 }], 'private:1');
  const dt = d.parts.map((p) => p.text);
  assert.ok(dt.includes('[图片1]（获取失败）'));
  assert.ok(dt.includes('[表情#7]'));

  // 关掉塞图
  const noImg = mkMedia({ sendImages: false });
  const e = await noImg.f([{ kind: 'image' }], 'private:1');
  assert.equal(e.parts.filter((p) => p.type === 'image').length, 0);

  // 解析本轮模型炸了 → 记日志、按看不见处理
  const boom = mkMedia({ resolveSessionModel: () => { throw new Error('会话没建好'); } });
  const f2 = await boom.f([], 'private:1');
  assert.equal(f2.target, null);
  assert.match(boom.log.lines.at(-1), /按「看不见图」处理（走识图插件）：会话没建好/);
});

function mkUp(over = {}) {
  const chain = over.chain || [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }];
  const map = (o) => new Map(Object.entries(o));
  const th = map(over.tierHealth || {});
  const logLines = [];
  const f = createPickUpgradeTarget({
    tierHealth: th,
    upgradeGuardDecision: () => ({ allow: over.guardAllow !== false, why: '同档刚失败过 3 分钟' }),
    lastBadAtOf: () => Date.now() - 60_000,
    logThrottled: (k, ms, m) => logLines.push(m),
    modelTierFailAt: map(over.failAt || {}),
    tierRecentFails: () => over.fails ?? 1,
    resolveModelChain: () => chain,
    chainPolicy: () => ({ contextPreferRatio: 1.11, restoreMs: 60000, probeRestoreMs: 5000, probeMaxQuietMs: 480000 }),
    currentContextTokens: () => over.ctx ?? 0,
    kindCeilingOf: () => (over.ceil === undefined ? Infinity : over.ceil),
    isTierBlocked: (t) => (over.blocked || []).includes(t),
    modelWindowOf: () => over.window ?? 0,
    tierProbe: (t) => (over.probes || {})[t] || { kind: 'skip' },
    quotaAtLimit: (p) => (over.quotaLimit || []).includes(p),
    recentBadCount: () => over.badCount ?? 0,
    adaptiveRegulateCfg: over.noAdaptive ? undefined : () => ({ enabled: true, upgradeQuietAfterFailMs: 60000, upgradeCheckConcurrency: true }),
    tierLoadSnapshot: () => map(over.tierLoad || {}),
    tierConcurrencyLimit: () => over.tierCap ?? 3,
    providerLoadSnapshot: () => map(over.provLoad || {}),
    providerConcurrencyLimit: () => over.provCap ?? 5,
    HEALTH_UPGRADE_BLOCK_MS: 1800000
  });
  return { f, logs: logLines };
}

test('pickUpgradeTarget：六道闸门逐层挡，挡完还能落到第一个可用档', () => {
  assert.equal(mkUp().f('group:1', 0), -1, '本来就是首位 → 不升');

  // 第 0 档隔离 → 落到第 1 档
  assert.equal(mkUp({ blocked: ['p/a'] }).f('group:1', 2), 1);

  // 窗口装不下
  assert.equal(mkUp({ ctx: 500000, window: 131000 }).f('group:1', 2), -1);
  // 探针说额度用尽 / 余额 0 → 跳过
  assert.equal(mkUp({ probes: { 'p/a': { kind: 'quota' }, 'p/b': { kind: 'hard' } } }).f('group:1', 2), -1);
  assert.equal(mkUp({ probes: { 'p/a': { kind: 'ok', balance: 0 } } }).f('group:1', 2), 1);
  // 额度已用 ≥ 阈值
  assert.equal(mkUp({ quotaLimit: ['p'] }).f('group:1', 2), -1);
  // 半小时内真实失败 ≥2 次
  assert.equal(mkUp({ badCount: 2 }).f('group:1', 2), -1);
  // 自适应护栏不让升
  const guarded = mkUp({ guardAllow: false });
  assert.equal(guarded.f('group:1', 2), -1);
  assert.match(guarded.logs[0], /暂不升到 p\/a：同档刚失败过 3 分钟/);
  // 群聊付费天花板把可升范围压到 1 → 只剩 p/a
  assert.equal(mkUp({ ceil: 1, blocked: ['p/a'] }).f('group:1', 2), -1);
});

test('pickUpgradeTarget：失败后的安静期按失败次数指数拉长，探针确认可用就缩短', () => {
  // 刚失败（0ms 前）且没探针佐证 → 安静期 60s 没过 → 跳过 p/a 落到 p/b
  const justFailed = mkUp({ failAt: { 'p/a': Date.now() } });
  assert.equal(justFailed.f('group:1', 2), 1);
  // 探针 ok → 安静期只用 5s，10 秒前挂的已经过了，允许升
  const probedOk = mkUp({ failAt: { 'p/a': Date.now() - 10000 }, probes: { 'p/a': { kind: 'ok' } } });
  assert.equal(probedOk.f('group:1', 2), 0);
  // 一小时内挂了 4 次 → 60s*8=480s（封顶）→ 10 秒前挂的还得等，落到 p/b
  const manyFails = mkUp({ failAt: { 'p/a': Date.now() - 10000 }, probes: { 'p/a': { kind: 'ok' } }, fails: 4 });
  assert.equal(manyFails.f('group:1', 2), 1);
  // 没给 adaptiveRegulateCfg（离线切段跑）也能走通
  const offline = mkUp({ noAdaptive: true });
  assert.equal(offline.f('group:1', 2), 0);
});