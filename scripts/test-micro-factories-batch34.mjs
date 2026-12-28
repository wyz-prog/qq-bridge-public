// batch34：又一批工厂/纯函数的「桩依赖 + 真跑」直测。
// 目标：bridge-meme / bridge-memory-format / bridge-onebot-send / bridge-proactive-check /
//       bridge-promotion-pick / bridge-quota-exhausted / gateway-keys / gateway-body-error /
//       disposer-registry / image-identity
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';

import { createMeme } from '../src/bridge-meme.js';
import { createMemoryFormat } from '../src/bridge-memory-format.js';
import { createOnebotSend } from '../src/bridge-onebot-send.js';
import { createScheduleProactiveCheckV2 } from '../src/bridge-proactive-check.js';
import { createWithPromotion } from '../src/bridge-promotion-pick.js';
import { createQuotaExhaustedHandler } from '../src/bridge-quota-exhausted.js';
import { ensureGatewayKeys } from '../src/gateway/gateway-keys.js';
import { gatewayBodyError, gatewayPermanentError, rejectGatewayBodyError } from '../src/gateway/gateway-body-error.js';
import { register, unregister, size, isDisposed, disposeAllSync, disposeAll, resetForTest } from '../src/disposer-registry.js';
import { imagePHash, hashDistance, SAME_IMAGE_MAX_DISTANCE } from '../src/image-identity.js';
import { compactQuotaStreak } from '../src/bridge-state.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'batch34-'));
fs.writeFileSync(path.join(tmp, 'ref.png'), Buffer.from('REFIMG'));
let n = 0;
const ok = (msg) => { n += 1; console.log(`  ✓ ${msg}`); };

// ── 1. bridge-meme：自己造表情 ──────────────────────────────────
{
  const mk = (o = {}) => {
    const acts = [];
    const logs = [];
    const store = new Map();
    const times = new Map();
    const { createMemeV2 } = createMeme({
      memeEnabled: () => o.memeOn !== false,
      tasteCfg: () => ({ create: o.create ?? { enabled: true, maxPerDay: 2, autoSave: true } }),
      loadMemeIndex: () => ({ memes: o.memes ?? [] }),
      resolveMemeFile: (rel) => (o.refAbs === null ? null : o.refAbs ?? path.join(tmp, 'ref.png')),
      resolveRefImageFromMessage: async () => ({ buffer: Buffer.from('MSGIMG'), mimeType: 'image/png' }),
      currentMemeTaste: () => ({ memeTaste: { tone: '冷' }, stats: { n: 1 } }),
      generateImageViaAgnes: async ({ prompt, size, ratio, refImage }) => {
        const imageId = `img-${store.size}`;
        const file = path.join(tmp, `${imageId}.png`);
        fs.writeFileSync(file, Buffer.from('GEN'));
        store.set(imageId, { key: 'g:1', file, prompt, createdAt: Date.now() });
        logs.push({ prompt, size, ratio, refImage });
        return { imageId, prompt, file };
      },
      persistMemeBuffer: async (k, arg) => (o.persist ?? (async () => ({ duplicated: false, meme: { category: 'created', label: arg.label || '表情' } })))(k, arg),
      MEME_CREATE_STATE_FILE: path.join(tmp, 'meme-create.json'),
      imageGenTimes: times,
      generatedImageStore: store,
      readJsonSafe: () => o.state ?? {},
      appendActivity: (m) => acts.push(m),
    });
    return { createMemeV2, acts, logs, store, times };
  };

  assert.throws(() => createMeme({}), /缺失：工厂化模块依赖必须全部注入/, '构造时就校依赖，不做静默 undefined');

  await assert.rejects(mk({ memeOn: false }).createMemeV2('g:1', { prompt: 'x' }), /本地表情库已关闭/);
  await assert.rejects(mk({ create: { enabled: false } }).createMemeV2('g:1', { prompt: 'x' }), /自己造表情已关闭/);
  await assert.rejects(mk().createMemeV2('g:1', { prompt: '  ' }), /prompt 不能为空/);
  await assert.rejects(mk().createMemeV2('g:1', { prompt: 'x'.repeat(601) }), /prompt 最长 600 字/);
  const today = new Date().toISOString().slice(0, 10);
  await assert.rejects(mk({ state: { day: today, count: 2 } }).createMemeV2('g:1', { prompt: '猫' }), /今天已经自己造了 2 张表情/);

  const notFound = mk({ memes: [] });
  await assert.rejects(notFound.createMemeV2('g:1', { prompt: '猫', refMemeId: 'nope' }), /找不到参考表情 nope/);
  const noFile = mk({ memes: [{ id: 'm1', rel: 'a/b.png' }], refAbs: null });
  await assert.rejects(noFile.createMemeV2('g:1', { prompt: '猫', refMemeId: 'm1' }), /参考表情文件不可用/);

  const busy = mk();
  busy.times.set('g:1', [Date.now(), Date.now(), Date.now()]);
  await assert.rejects(busy.createMemeV2('g:1', { prompt: '猫' }), /画图太频繁了/);

  const a = mk();
  const r = await a.createMemeV2('g:1', { prompt: '一只戴墨镜的猫', caption: '酷', size: '9K', ratio: '5:5' });
  assert.equal(r.imageId, 'img-0');
  assert.match(r.prompt, /^一只戴墨镜的猫\. Style: /, '具体画面在前、风格词在后');
  assert.equal(a.logs[0].size, '1K', '非法 size 回落 1K');
  assert.equal(a.logs[0].ratio, '1:1', '非法 ratio 回落 1:1');
  assert.equal(r.saved.label, '表情');
  assert.equal(r.duplicated, false);
  assert.equal(r.remainingToday, 1);
  assert.equal(a.acts.length, 1);
  assert.match(a.acts[0], /\[meme\] 自己造表情：表情/);

  const noSave = mk({ create: { enabled: true, maxPerDay: 0, autoSave: false } });
  const r2 = await noSave.createMemeV2('g:1', { prompt: '猫', ratio: null });
  assert.equal(r2.saved, null, '自动保存关掉就只回图');
  assert.equal(r2.remainingToday, null, '不设上限就不报剩余');
  assert.equal(noSave.logs[0].ratio, null, 'ratio 显式 null 要保留');

  const lost = mk();
  lost.store.clear = () => {};
  await assert.rejects((async () => {
    const { createMemeV2 } = createMeme({
      memeEnabled: () => true, tasteCfg: () => ({ create: {} }), loadMemeIndex: () => ({ memes: [] }),
      resolveMemeFile: () => null, resolveRefImageFromMessage: async () => null,
      currentMemeTaste: () => ({ memeTaste: {}, stats: {} }),
      generateImageViaAgnes: async () => ({ imageId: 'gone', prompt: '', file: '' }),
      persistMemeBuffer: async () => null, MEME_CREATE_STATE_FILE: path.join(tmp, 'x.json'),
      imageGenTimes: new Map(), generatedImageStore: new Map(), readJsonSafe: () => ({}), appendActivity: () => {},
    });
    return createMemeV2('g:1', { prompt: '猫' });
  })(), /生成结果已失效/);

  const withRef = mk({ memes: [{ id: 'm9', rel: 'lib/m9.png' }] });
  await withRef.createMemeV2('g:1', { prompt: '照这张', refMemeId: 'm9' });
  assert.equal(withRef.logs[0].refImage.mimeType, 'image/png');
  const byMsg = mk();
  await byMsg.createMemeV2('g:1', { prompt: '照那张', refMessageId: '123' });
  assert.equal(byMsg.logs[0].refImage.buffer.toString(), 'MSGIMG', '没库内参考图就用聊天里的那张');
  ok('bridge-meme：开关/prompt/日上限/参考图三级来源/限频/非法档位回落/自动保存开关');
}

// ── 2. bridge-memory-format：记忆排版 ──────────────────────────
{
  const mk = (o = {}) => {
    const { formatMemoryV2 } = createMemoryFormat({
      MEMORY_TOPIC_FRESH_MS: 2 * 3600 * 1000,
      memoryAffect: {
        pickTopics: (topics, idxs) => (o.pickTopics ? o.pickTopics(topics, idxs) : idxs.map((i) => topics[i])),
        pickImpressions: (list, rec, cap) => list.slice(0, cap),
      },
    });
    return formatMemoryV2;
  };
  assert.throws(() => createMemoryFormat({}), /缺失：工厂化模块依赖必须全部注入/);

  assert.equal(mk()(null), '');
  const now = Date.now();
  const st = {
    activeTopics: [
      { text: '明早八点开锅', lastMentionAt: now - 30 * 60000, expiresAt: now + 3600000 },
      { text: '过期一天多的约定', lastMentionAt: now - 3 * 86400000, expiresAt: now - 2 * 86400000 },
      { text: '', lastMentionAt: now },
      { text: '已经过去的约定', lastMentionAt: now - 90 * 60000, expiresAt: now - 60000 },
    ],
    profile: { nickname: '老大', birthday: '10-01', likes: ['咖啡'], dislikes: ['吵'], facts: ['在青岛'] },
    pendingThoughts: [{ text: '想问问他睡没睡', motivation: '关心' }, { text: '过期念头', expiresAt: now - 1000 }],
    memberImpressions: {
      阿宝: { interactionCount: 5, traits: null, uid: '100012345' },
      老张: { interactionCount: 1 },
    },
  };
  const out = mk()(st, { enabled: false });
  assert.match(out, /【进行中的话题】/);
  assert.match(out, /- 明早八点开锅（30分钟前）/);
  assert.doesNotMatch(out, /过期一天多的约定/, '过期超一天不占进行中位置');
  assert.match(out, /已经过去的约定（这事已经过去了，别再当成还没发生）（90分钟前）/);
  assert.match(out, /【关于 ta 的长期档案】/);
  assert.match(out, /- 怎么称呼：老大/);
  assert.match(out, /- 喜欢：咖啡/);
  assert.match(out, /- 在青岛/);
  assert.match(out, /【你想说但还没说的】/);
  assert.match(out, /- 想问问他睡没睡（关心）/);
  assert.doesNotMatch(out, /过期念头/);
  assert.match(out, /【对群友的印象】/);
  assert.match(out, /- 阿宝（#2345）：暂无记录（互动 5 次）/, '尾号是硬身份');
  assert.match(out, /- 老张：暂无记录（互动 1 次）/);

  // 同名话题多版本：留最早 + 最新，中间折叠
  const many = {
    activeTopics: Array.from({ length: 5 }, (_, i) => ({ text: `开锅第${i}版`, lastMentionAt: now - i * 60000 })),
  };
  const folded = mk()(many, { enabled: false });
  assert.match(folded, /开锅第0版/);
  assert.match(folded, /开锅第4版/);
  assert.match(folded, /另有 \d+ 条同主题的中间版本/);

  // 遗忘开启时走 stage：很久没提的话题要么被筛掉、要么降成模糊/gist 文案
  const gist = mk()({ activeTopics: [{ text: '很旧很旧的约定', lastMentionAt: now - 400 * 86400000 }] });
  assert.match(gist, /^(|【进行中的话题】[\s\S]*)$/, '遗忘开着时只可能是不显示或降级显示');
  assert.equal(typeof mk()({}), 'string');
  ok('bridge-memory-format：话题过期/搁置标注、多版本首尾保留中间折叠、长期档案、心念与印象带尾号');
}

// ── 3. bridge-onebot-send：出站统一口 ──────────────────────────
{
  const realFetch = globalThis.fetch;
  const mk = (o = {}) => {
    const logs = [];
    const recalls = [];
    const fn = createOnebotSend({
      log: (...a) => logs.push(a.join(' ')),
      guardEgress: () => o.egress ?? { ok: true, text: o.text ?? '你好' },
      describeHits: () => '手机号',
      splitFaceText: (table, text) => (String(text).includes('[[face:') ? [{ kind: 'face', name: '微笑' }, { kind: 'text', text: '哈哈' }] : [{ kind: 'text', text }]),
      getFaceTable: () => new Map(),
      stripUnknownFaceTags: (t) => t,
      buildFaceSegmentData: (part, opts) => ({ id: 14, ...(opts.superMode ? { large: true } : {}) }),
      escapeCqText: (t) => String(t).replace(/\[CQ:/g, '&#91;CQ:'),
      muteStatusText: () => o.muteText ?? '禁言到 21:00',
      openRecallWindow: (dir, arg) => recalls.push(arg),
      assertGroupSpeakable: async () => { if (o.speakThrows) throw new Error('本群禁言中'); },
      ensureFaceTableReadySync: () => {},
      refreshGroupMuteV2: async () => o.mute ?? null,
      cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000/', accessToken: o.token } },
      FACE_MAX_PER_MSG: 3,
      FACE_SUPER_MODE: o.superMode ?? false,
      KNOWN_AGENT_TOKENS: new Set(['sk-secret']),
      STATE_DIR: path.join(tmp, 'send-state'),
    });
    return { fn, logs, recalls };
  };

  try {
    const a = mk();
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 777 } }) });
    const data = await a.fn('group', 123, '你好');
    assert.deepEqual(data, { message_id: 777 });
    assert.equal(a.recalls.length, 1, '发出去了就开撤回窗');
    assert.equal(a.recalls[0].messageId, '777');
    assert.equal(a.recalls[0].channel, 'qq');

    await assert.rejects(mk().fn('group', 1, 'hi', 'abc'), /replyToMessageId 必须是非零整数/);
    await assert.rejects(mk().fn('group', 1, 'hi', null, 'all'), /atUserId 必须是正整数 QQ 号/);
    await assert.rejects(mk().fn('group', 1, '带你 sk-secret 走'), /发送内容包含会话令牌/);
    await assert.rejects(mk({ egress: { ok: false, reason: '含手机号', hits: [1] } }).fn('private', 2, '打电话给我'), /出口检查未通过：含手机号/);
    await assert.rejects(mk({ speakThrows: true }).fn('group', 3, 'hi'), /本群禁言中/);

    // 群禁言 result=120：先 force 复查，命中就给出人话
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'failed', retcode: 120, wording: 'result=120' }) });
    await assert.rejects(mk({ mute: {} }).fn('group', 4, 'hi'), /消息没发出去：本群禁言到 21:00/);
    await assert.rejects(mk({ mute: null, muteText: '' }).fn('group', 5, 'hi'), /result=120（发送被拒）/);
    // 426 提示
    globalThis.fetch = async () => ({ ok: false, status: 426, json: async () => ({ status: 'failed', retcode: 1, wording: 'bad' }) });
    await assert.rejects(mk().fn('private', 6, 'hi'), /HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口/);

    // 空文本 + 表情段：face 段与文本段都要出来
    const seg = [];
    globalThis.fetch = async (url, init) => { seg.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ status: 'ok', retcode: 0, data: {} }) }; };
    await mk({ text: '[[face:微笑]]哈哈' }).fn('group', 9, 'ignored', '-42', '10001');
    const message = seg[0].message;
    assert.deepEqual(message[0], { type: 'reply', data: { id: '-42' } }, '回复号可以是负数');
    assert.deepEqual(message[1], { type: 'at', data: { qq: '10001' } });
    assert.equal(message[2].type, 'face');
    assert.equal(message[3].data.text, '哈哈');

    // 全空 → 兜底一条空文本段
    const emptySeg = [];
    globalThis.fetch = async (url, init) => { emptySeg.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ status: 'ok', retcode: 0, data: {} }) }; };
    await mk({ text: '   ' }).fn('private', 10, '');
    assert.deepEqual(emptySeg[0].message, [{ type: 'text', data: { text: '   ' } }]);
    ok('bridge-onebot-send：reply/at 校验、令牌与出口双闸、群禁言人话、426 提示、段拼装与空消息兜底');
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── 4. bridge-proactive-check：主动机会巡检排期 ─────────────────
{
  const realSetTimeout = globalThis.setTimeout;
  const realRandom = Math.random;
  const mk = (o = {}) => {
    const wakes = [];
    const logs = [];
    const throttles = [];
    const st = o.st ?? { wakeConfig: {}, lastIncomingAt: Date.now() };
    const fn = createScheduleProactiveCheckV2({
      isDeepSleep: () => o.deepSleep === true,
      lastPeerMessageAtV2: () => (o.peerAt ?? Date.now() - 60000),
      log: (...a) => logs.push(a.join(' ')),
      wakeThrottle: () => ({ proactiveFactor: o.factor ?? 1 }),
      resolveAffinityConfig: () => ({}),
      proactiveHasReasonV2: () => o.reason ?? '',
      logThrottled: (...a) => throttles.push(a.join(' ')),
      isSessionAllowedInCurrentMode: () => o.allowed !== false,
      getSocialV2State: () => st,
      ensureWakeableV2: () => { o.awakened = (o.awakened || 0) + 1; },
      groupBudgetOf: () => ({ tier: 'normal' }),
      harvestIntoStateV2: () => {},
      smoothIntimacyV2: () => {},
      intimacyDetailOfV2: () => ({ score: 50 }),
      isConversationBusyV2: () => o.busy === true,
      emotionProactiveFactorV2: () => ({ factor: o.emo ?? 1, fatigue: 10, anger: 0, sadness: 0 }),
      kickMindWebSearch: () => o.studySubject ?? null,
      sendWakePromptV2: async (k, why) => { wakes.push([k, why]); },
      cfg: { socialV2: { proactive: { ...(o.p ?? {}) } } },
      socialV2: { paused: o.paused === true },
      currentMode: o.mode ?? 'reserved2',
      affinityStore: { settleAll: () => {} },
    });
    return { fn, st, wakes, logs, throttles };
  };

  globalThis.setTimeout = (fn2, ms) => ({ fn: fn2, ms, unref() {} });
  Math.random = () => 0;
  try {
    const noTimer = (o) => { const m = mk(o); m.st.proactiveTimer = undefined; m.fn('g:1'); return m.st.proactiveTimer; };
    assert.equal(noTimer({ p: { enabled: false } }), undefined, '总开关关掉不排');
    assert.equal(noTimer({ paused: true }), undefined, '暂停时不排');
    assert.equal(noTimer({ mode: 'normal' }), undefined, '非 reserved2 不排');
    assert.equal(noTimer({ allowed: false }), undefined, '当前模式不允许该会话');
    const already = { proactiveTimer: 'x' };
    const keep = mk({ st: already });
    keep.fn('g:1');
    assert.equal(already.proactiveTimer, 'x', '已有定时器不重复排');

    const a = mk();
    a.fn('g:1');
    assert.ok(a.st.proactiveTimer, '排上了');
    assert.equal(a.st.proactiveTimer.ms, 30 * 60 * 1000, '下限 30 分钟');
    assert.match(a.logs.at(-1), /已安排主动机会检查 g:1，约 30min 后/);

    // 深睡：只续期不开口
    a.st.proactiveTimer.fn();
    assert.equal(a.wakes.length, 0);
    assert.ok(a.st.proactiveTimer, '深睡也要续下一轮');

    // 失联超两天：跳过主动唤醒，并记录一次（6 小时节流）
    const stale = mk({ peerAt: Date.now() - 3 * 86400000 });
    stale.fn('g:2');
    stale.st.proactiveTimer.fn();
    assert.equal(stale.wakes.length, 0);
    assert.equal(stale.logs.some((m) => /对方已 3\.0 天没说话（闸门 2\.0 天），跳过主动唤醒/.test(m)), true);
    const notedAt = stale.st.staleProactiveNotedAt;
    assert.ok(notedAt > 0, '记录过就不再刷');

    // 情绪不适合：只打节流日志，不开口
    const moody = mk({ emo: 0 });
    moody.fn('g:3');
    moody.st.proactiveTimer.fn();
    assert.equal(moody.wakes.length, 0);
    assert.match(moody.throttles.join('\n'), /状态不适合主动，这次不开口/);

    // 正常：idle 够久、随机数 0 → 主动唤醒
    const live = mk({ st: { wakeConfig: {}, lastIncomingAt: Date.now() - 60 * 60000 } });
    live.fn('g:4');
    live.st.proactiveTimer.fn();
    assert.equal(live.wakes.length, 1);
    assert.deepEqual(live.wakes[0], ['g:4', 'proactiveCheck']);

    // 求知回合：查到东西就只计数，不再开口
    const study = mk({ st: { wakeConfig: {}, lastIncomingAt: Date.now() - 60 * 60000 }, studySubject: '为什么天是蓝的', p: { studyProbability: 1 } });
    study.fn('g:5');
    study.st.proactiveTimer.fn();
    assert.equal(study.wakes.length, 0);
    assert.equal(study.st.studyCount, 1);

    // 太忙：不开口
    const busy = mk({ st: { wakeConfig: {}, lastIncomingAt: Date.now() - 60 * 60000 }, busy: true });
    busy.fn('g:6');
    busy.st.proactiveTimer.fn();
    assert.equal(busy.wakes.length, 0);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    Math.random = realRandom;
  }
  ok('bridge-proactive-check：四道早退、深睡续期不开口、失联闸门、情绪闸、求知只查不说、忙时不打扰');
}

// ── 5. bridge-promotion-pick：促销插档 ─────────────────────────
{
  const mk = (o = {}) => {
    const throttles = [];
    const fn = createWithPromotion({
      promoExclusionDecision: (list, tier) => ({ excluded: (o.excluded ?? []).includes(tier), reason: (o.reasons ?? {})[tier] ?? '' }),
      logThrottled: (...a) => throttles.push(a.join(' ')),
      effectivePromotion: () => (o.promo === null ? null : { source: 'auto', tiers: o.promo ?? ['p/x'] }),
      promotionPolicyCfg: () => ({ excludeTiers: o.exclusions ?? [], minWindowForChat: o.floor ?? 0 }),
      usableChainTierCount: () => o.usable ?? 3,
      currentContextTokens: () => o.ctx ?? 0,
      chainPolicy: () => ({ contextPreferRatio: 1.3 }),
      modelWindowOf: (p, m) => (o.windows ? o.windows[`${p}/${m}`] ?? 0 : 100000),
      isTierBlocked: (t) => (o.blocked ?? []).includes(t),
      isChatNoToolTier: (p, m) => (o.noTool ?? []).includes(`${p}/${m}`),
    });
    return { fn, throttles };
  };
  const chain = [{ provider: 'base', model: 'm' }];

  assert.equal(mk({ promo: null }).fn(chain, 'private', 'k'), chain, '没有促销原样返回');
  assert.deepEqual(mk().fn(chain, 'private', 'k'), [{ provider: 'p', model: 'x' }, ...chain]);

  assert.equal(mk({ windows: { 'p/x': 0 } }).fn(chain, 'private', 'k'), chain, '没登记窗口的档不插');
  assert.equal(mk({ excluded: ['p/x'] }).fn(chain, 'private', 'k'), chain, '静态排除生效就不插');
  assert.equal(mk({ blocked: ['p/x'] }).fn(chain, 'private', 'k'), chain, '冷却中的档不顶链首');
  assert.equal(mk({ noTool: ['p/x'] }).fn(chain, 'private', 'k'), chain, '不会调工具的档不能当主档');

  const narrow = mk({ ctx: 100000, windows: { 'p/x': 50000 } });
  assert.equal(narrow.fn(chain, 'private', 'k'), chain, '窗口装不下本轮上下文');
  assert.match(narrow.throttles.join('\n'), /本轮上下文需 130K，该档窗口只有 50K/);

  const floor = mk({ windows: { 'p/x': 100000 }, floor: 200000 });
  assert.equal(floor.fn(chain, 'private', 'k'), chain, '低于聊天档地板窗口');
  assert.match(floor.throttles.join('\n'), /低于聊天档地板/);
  assert.deepEqual(floor.fn(chain, 'internal', 'k'), [{ provider: 'p', model: 'x' }, ...chain], '内部链不设地板');

  const lapse = mk({ reasons: { 'p/x': 'lapsed' } });
  assert.deepEqual(lapse.fn(chain, 'private', 'k'), [{ provider: 'p', model: 'x' }, ...chain]);
  assert.match(lapse.throttles.join('\n'), /排除项 p\/x 随形势失效/);

  const multi = mk({ promo: ['a/1', 'b/2'] });
  const out = multi.fn([{ provider: 'a', model: '1' }, { provider: 'c', model: '3' }], 'private', 'k');
  assert.deepEqual(out.map((e) => `${e.provider}/${e.model}`), ['a/1', 'b/2', 'c/3'], '原链里已在的不重复插');
  const bad = mk({ promo: ['noslash', 'p/x'] });
  assert.deepEqual(bad.fn(chain, 'private', 'k').map((e) => `${e.provider}/${e.model}`), ['p/x', 'base/m'], '没斜杠的伪档直接忽略');
  assert.match(multi.throttles.join('\n'), /促销窗口生效（private·自动）/);
  ok('bridge-promotion-pick：无促销原样、窗口/排除/冷却/无工具/地板五道过滤、失效放行、去重保序');
}

// ── 6. bridge-quota-exhausted：额度见底处理 ────────────────────
{
  const mk = (o = {}) => {
    const quarantines = [];
    const _logs = [];
    const promos = [];
    const switched = [];
    const fn = createQuotaExhaustedHandler({
      isTierQuotaExhausted: () => true,
      quarantineTier: (name, msg) => quarantines.push([name, msg]),
      quotaMonitorState: o.monitor ?? { tiers: {} },
      refreshAutoPromotion: (r) => promos.push(r),
      recoverPromptOverflow: () => o.recover ?? true,
      switchAway: (why) => { switched.push(why); return { switched: { provider: 'n', model: 'm' }, reason: why }; },
    });
    return { fn, quarantines, promos, switched };
  };

  compactQuotaStreak.delete('k1');
  const monitor = { tiers: { 'dead/m1': { balance: 50 }, 'live/m2': { balance: 30 } } };
  const a = mk({ monitor });
  a.fn({ penaltyName: 'dead', penaltyTier: { provider: 'dead' }, failedTier: { provider: 'live' }, compactionFailed: false, key: 'k1', msg: '402', switchAway: (why) => { a.switched.push(why); return { switched: 1, reason: why }; } });
  assert.equal(a.quarantines.length, 1);
  assert.equal(monitor.tiers['dead/m1'].balance, 0, '同厂商余额记 0');
  assert.equal(monitor.tiers['dead/m1'].balanceLive, true);
  assert.equal(monitor.tiers['live/m2'].balance, 30, '别的厂商不动');
  assert.equal(a.promos.length, 1);

  // 压缩路径：不换会话档，原地重试；连撞 3 次换新会话
  compactQuotaStreak.delete('k2');
  const c = mk({ recover: true });
  const r1 = c.fn({ penaltyName: 'sum', penaltyTier: { provider: 'sum' }, compactionFailed: true, key: 'k2', msg: 'x', switchAway: () => 'no' });
  assert.equal(r1.switched, null);
  assert.equal(r1.waitMs, 30000, '第一次原地等 30s 再试');
  c.fn({ penaltyName: 'sum', penaltyTier: { provider: 'sum' }, compactionFailed: true, key: 'k2', msg: 'x', switchAway: () => 'no' });
  const r3 = c.fn({ penaltyName: 'sum', penaltyTier: { provider: 'sum' }, compactionFailed: true, key: 'k2', msg: 'x', switchAway: () => 'no' });
  assert.equal(r3.reason, '压缩摘要档持续额度耗尽');
  assert.equal(compactQuotaStreak.has('k2'), false, '到 3 次就清零重来');

  const noName = mk();
  noName.fn({ penaltyName: '', compactionFailed: false, key: 'k3', msg: 'x', switchAway: (why) => ({ switched: 1, reason: why }) });
  assert.equal(noName.quarantines.length, 0, '没认出档就不隔离');
  assert.equal(noName.promos.length, 0, '也不知道是哪家，不重算促销');
  ok('bridge-quota-exhausted：按归因档清零余额并重算促销、压缩路径原地重试 3 次后换新会话');
}

// ── 7. gateway-keys：用途 key 读写 ─────────────────────────────
{
  const dir = path.join(tmp, 'gw');
  const keysFile = path.join(dir, 'gateway-keys.json');
  const logs = [];
  const doc = ensureGatewayKeys({ keysFile, stateDir: dir, log: (m) => logs.push(m) });
  assert.equal(doc.version, 1);
  assert.equal(Object.keys(doc.keys).length, 3, '首次生成三把用途 key');
  const names = Object.values(doc.keys).map((k) => k.name).sort();
  assert.deepEqual(names, ['group', 'private', 'scripts']);
  assert.ok(Object.keys(doc.keys).every((k) => /^[0-9a-f]{48}$/.test(k)), 'key 是 24 字节 hex');
  assert.deepEqual(Object.values(doc.keys).find((k) => k.name === 'scripts').aliases, ['scripts', 'private']);
  assert.match(logs[0], /已生成用途 key/);

  const again = ensureGatewayKeys({ keysFile, stateDir: dir, log: (m) => logs.push(m) });
  assert.equal(Object.keys(again.keys).length, 3, '再读一次用的是同一个文件');
  assert.deepEqual(Object.keys(again.keys), Object.keys(doc.keys));

  // 存在但坏了：绝不重建
  fs.writeFileSync(keysFile, '{ 坏掉的 json', 'utf8');
  const broken = ensureGatewayKeys({ keysFile, stateDir: dir, log: (m) => logs.push(m) });
  assert.deepEqual(broken.keys, {}, '解析不了就返回空，不轮换 key');
  assert.match(logs.at(-1), /存在但无法解析，拒绝自动重建/);
  assert.equal(fs.readFileSync(keysFile, 'utf8'), '{ 坏掉的 json', '原文件一个字都不改');

  // BOM 也要能读
  const dir2 = path.join(tmp, 'gw2');
  fs.mkdirSync(dir2, { recursive: true });
  const f2 = path.join(dir2, 'gateway-keys.json');
  fs.writeFileSync(f2, '\uFEFF' + JSON.stringify({ version: 2, keys: { abc: { name: 'group' } } }), 'utf8');
  assert.equal(ensureGatewayKeys({ keysFile: f2, stateDir: dir2 }).version, 2);
  ok('gateway-keys：首次生成三把用途 key、已存在直接复用、坏文件拒绝重建且不覆盖、BOM 容错');
}

// ── 8. gateway-body-error：200 假成功识别 ──────────────────────
{
  assert.equal(gatewayBodyError(''), '');
  assert.equal(gatewayBodyError('{"ok":1}'), '');
  assert.equal(gatewayBodyError('{"error":"our free model does not serve x on this egress"}'), 'our free model does not serve x on this egress');
  assert.equal(gatewayBodyError('{"error":{"message":"额度不足"}}'), '额度不足');
  assert.equal(gatewayBodyError('{"type":"error","message":"直接是错误类型"}'), '直接是错误类型');
  assert.equal(gatewayBodyError('data: {"error":"流式里的错"}\n\ndata: [DONE]'), '流式里的错');
  assert.equal(gatewayBodyError('data: not-json'), '');
  assert.equal(gatewayBodyError('x'.repeat(10)), '');

  assert.equal(gatewayPermanentError('model not found'), true);
  assert.equal(gatewayPermanentError('当前分组不支持该模型'), true);
  assert.equal(gatewayPermanentError('rate limited'), false);

  const calls = { outcomes: [], until: [], quar: [], logs: [] };
  const tried = [];
  const attempts = [];
  rejectGatewayBodyError({
    tier: 'p/m', bodyErr: 'model not found', tried, attempts,
    recordTierOutcome: (t, k) => calls.outcomes.push([t, k]),
    quarantineTierUntil: (t, at, msg) => calls.until.push([t, msg]),
    quarantineTier: () => calls.quar.push(1),
    logThrottled: (...a) => calls.logs.push(a.join(' ')),
  });
  assert.deepEqual(tried, ['p/m:200:body-error']);
  assert.equal(attempts[0].kind, 'hard');
  assert.deepEqual(calls.outcomes, [['p/m', 'hard']]);
  assert.equal(calls.until.length, 1, '永久错误罚 6 小时');
  assert.equal(calls.quar.length, 0);
  assert.match(calls.logs[0], /返回 200 但包体是错误/);

  rejectGatewayBodyError({
    tier: 'q/n', bodyErr: '限流', tried, attempts, recordTierOutcome: () => {},
    quarantineTierUntil: () => calls.until.push(['bad']), quarantineTier: () => calls.quar.push(1),
    logThrottled: () => {}, sig: 'hk2', tag: 'chat',
  });
  assert.equal(calls.quar.length, 1, '临时错误走普通隔离');
  assert.equal(calls.until.length, 1);
  ok('gateway-body-error：JSON/SSE 错误体识别、永久错误判据、台账+隔离+节流三件套');
}

// ── 9. disposer-registry：退出清理清单 ────────────────────────
{
  resetForTest();
  const order = [];
  assert.throws(() => register('bad', null), /disposer 必须是函数/);

  const off = register('a', () => order.push('a'));
  register('b', () => order.push('b'));
  assert.equal(size(), 2);
  assert.equal(isDisposed(), false);
  off();
  assert.equal(size(), 1, '撤销注册');
  unregister({}); // 不存在的条目也不能炸
  register('c', () => { order.push('c'); throw new Error('清理失败'); });

  const r = disposeAllSync();
  assert.deepEqual(order, ['c', 'b'], '逆序执行');
  assert.equal(r.ok, false);
  assert.equal(r.count, 1);
  assert.deepEqual(r.errors, [{ name: 'c', error: '清理失败' }], '单个失败不影响其余并汇总');
  assert.equal(isDisposed(), true);
  assert.deepEqual(disposeAllSync(), { ok: true, skipped: true, count: 0, errors: [] }, '第二次直接跳过');

  resetForTest();
  assert.equal(isDisposed(), false);
  assert.equal(size(), 0);

  const aorder = [];
  register('x', async () => { aorder.push('x'); });
  register('y', () => aorder.push('y'));
  const ra = await disposeAll();
  assert.deepEqual(aorder, ['y', 'x'], '异步版同样逆序');
  assert.equal(ra.ok, true);
  assert.equal(ra.count, 2);
  resetForTest();
  ok('disposer-registry：逆序清理、单点失败汇总、幂等跳过、撤销注册、同步与异步两版');
}

// ── 10. image-identity：画面指纹 ───────────────────────────────
{
  assert.equal(SAME_IMAGE_MAX_DISTANCE, 12);
  assert.equal(hashDistance('', 'abcd'), Infinity, '空串不能判同');
  assert.equal(hashDistance('abcd', 'abc'), Infinity, '长度不同不能判同');
  assert.equal(hashDistance('ffff', 'ffff'), 0);
  assert.equal(hashDistance('0000', 'ffff'), 16);
  assert.equal(hashDistance('0001', '0000'), 1);

  assert.equal(await imagePHash(''), '');
  assert.equal(await imagePHash(null), '');
  assert.equal(await imagePHash('bm90LWFuLWltYWdl'), '', '解不开就返回空串，调用方退回字节去重');

  const canvas = createCanvas(24, 20);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#123456';
  ctx.fillRect(0, 0, 24, 20);
  const png = canvas.toBuffer('image/png');
  const h1 = await imagePHash(png.toString('base64'));
  assert.match(h1, /^[0-9a-f]{16}$/, '64 位 dHash → 16 位十六进制');
  const h2 = await imagePHash(png.toString('base64'));
  assert.equal(h1, h2, '同一张图指纹稳定');
  assert.equal(hashDistance(h1, h2), 0);
  ok('image-identity：dHash 16 位十六进制、汉明距离与空串/长度不等判据、解码失败退回空串');
}

console.log(`\n${n} 条全绿`);
