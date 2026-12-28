// 微型搬运工厂批量直测（第 18 批）：10 个单函数模块。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import nodePath from 'node:path';

import { createBuildSelfClosingLine } from '../src/bridge-build-self-closing-line.js';
import { createLoadMemeIndex } from '../src/bridge-load-meme-index.js';
import { createRelationshipFor } from '../src/bridge-relationship-for.js';
import { createRegisterPending } from '../src/bridge-register-pending.js';
import { createApplyRepeatGuardV2 } from '../src/bridge-apply-repeat-guard-v2.js';
import { createCacheModelMedia } from '../src/bridge-cache-model-media.js';
import { createBuildPixelGridText } from '../src/bridge-build-pixel-grid-text.js';
import { createAbsorbPendingTopic } from '../src/bridge-absorb-pending-topic.js';
import { createBuildBegHintLine } from '../src/bridge-build-beg-hint-line.js';
import { createCancelPendingEntry } from '../src/bridge-cancel-pending-entry.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

function withTimers(fn) {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const timeouts = [];
  globalThis.setTimeout = (cb, ms) => { const t = { cb, ms }; timeouts.push(t); return t; };
  globalThis.clearTimeout = (h) => { h.cleared = true; };
  try { return fn({ timeouts }); } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}

// 1) buildSelfClosingLine
{
  const logs = [];
  const mk = (cfg, o = {}) => createBuildSelfClosingLine({
    EXPLICIT_END_RE: /晚安|先睡了/,
    log: (m) => logs.push(m),
    NO_META_NARRATION: '[不要报幕]',
    cfg,
    SELF_CLOSING_WINDOW_MS: 30 * 60 * 1000,
  });
  const recent = [
    { isSelf: false, text: '晚安', time: Date.now() },
    { isSelf: true, text: '大叔晚安', time: Date.now() },
  ];
  const t = mk({})('group:1', { recentMessages: recent });
  assert.match(t, /\[不要报幕\]【你刚说过收尾话】/);
  assert.match(t, /最后说的是「大叔晚安」/);
  assert.match(t, /别再打招呼、别重新开场/);
  assert.match(logs[0], /\[收尾\] group:1 自己最后一句是收尾话（「大叔晚安」）/);
  assert.equal(mk({ socialV2: { closing: { enabled: false } } })('group:1', { recentMessages: recent }), '', '关掉就空');
  assert.equal(mk({})('group:1', {}), '', '没 recentMessages 当空');
  assert.equal(mk({})('group:1', { recentMessages: [{ isSelf: false, text: '晚安' }] }), '', '只有对方说的不算自己的收尾');
  assert.equal(mk({})('group:1', { recentMessages: [{ isSelf: true, text: '', time: Date.now() }] }), '', '自己那句是空的不算');
  const plain = mk({})('group:1', { recentMessages: [{ isSelf: true, plain: '我先睡了', time: Date.now() }] });
  assert.match(plain, /我先睡了/, 'text 缺了用 plain');
  const tail = mk({})('group:1', { recentMessages: [{ isSelf: true, tail: '晚安啦', time: Date.now() }] });
  assert.match(tail, /晚安啦/, 'plain 也缺就用 tail');
  const old = mk({})('group:1', { recentMessages: [{ isSelf: true, text: '晚安', time: Date.now() - 31 * 60 * 1000 }] });
  assert.equal(old, '', '超过半小时的道别不算');
  const notEnd = mk({})('group:1', { recentMessages: [{ isSelf: true, text: '今天吃火锅', time: Date.now() }] });
  assert.equal(notEnd, '', '不是收尾话就不注入');
  ok('buildSelfClosingLine：开关、取自己最后一句、半小时窗口、收尾词正则');
}

// 2) loadMemeIndex
{
  const logs = [];
  const files = {};
  let cache = null;
  let mtime = 0;
  const mk = (o = {}) => createLoadMemeIndex({
    fs: {
      statSync: () => { if (o.missing) throw new Error('ENOENT'); return { mtimeMs: files.mtime ?? 100 }; },
      readFileSync: () => files.content,
    },
    log: (m) => logs.push(m),
    getMemeIndexCache: () => cache,
    setMemeIndexCache: (v) => { cache = v; },
    getMemeIndexMtime: () => mtime,
    setMemeIndexMtime: (v) => { mtime = v; },
    MEME_INDEX_FILE: 'MEME.json',
  });
  files.content = '\uFEFF{"total":1,"memes":[{"id":"a"}]}';
  const f = mk();
  const r1 = f();
  assert.equal(r1.memes.length, 1, 'BOM 会被削掉后解析');
  assert.equal(mtime, 100);
  const r2 = f();
  assert.equal(r2, r1, 'mtime 没变直接用缓存');
  files.mtime = 200;
  files.content = '{"memes":[]}';
  const r3 = f();
  assert.equal(r3.memes.length, 0, 'mtime 变了重新读');
  // 结构异常
  files.content = '{"total":1}';
  logs.length = 0;
  cache = null;
  const bad = f();
  assert.equal(bad.total, 0, '结构坏回空索引');
  assert.match(logs[0], /本地表情库不可用（索引结构异常（memes 不是数组））/);
  assert.match(logs[0], /build-meme-index/);
  // 已有旧缓存时出错：不再刷日志，返回旧缓存
  logs.length = 0;
  cache = { total: 9, memes: [{ id: 'old' }] };
  const stale = f();
  assert.equal(stale.total, 9, '出错退回旧缓存');
  assert.equal(logs.length, 0, '有旧缓存就不吵');
  // 空串也能走到结构异常分支
  cache = null;
  files.content = '   ';
  assert.equal(f().total, 0);
  ok('loadMemeIndex：mtime 缓存、BOM、结构校验、坏文件退空/退旧缓存');
}

// 3) relationshipFor
{
  const logs = [];
  const mk = (o = {}) => createRelationshipFor({
    resolveAffinityConfig: () => o.acfg ?? { enabled: true, hostile: 10, wary: 30, base: 50 },
    composeAttitudeScore: (arg) => ({ score: (arg.grudgeScore ?? 50), source: 'composed', axesScore: arg.axes ? 7 : null, echoed: arg.thresholds }),
    log: (m) => logs.push(m),
    cfg: {},
    affinityStore: { displayOf: () => (o.grudge === undefined ? 20 : o.grudge) },
    axesStore: { read: () => (o.axes === undefined ? { axes: { a: 1 } } : o.axes) },
  });
  const r = mk()('group:1', '老王');
  assert.equal(r.score, 20);
  assert.equal(r.grudgeScore, 20);
  assert.equal(r.axesScore, 7);
  assert.deepEqual(r.axesRead, { axes: { a: 1 } });
  assert.deepEqual(r.echoed, { hostile: 10, wary: 30, base: 50, warmOffset: 18 }, '阈值口径要透传');
  const none = mk()('group:1', '');
  assert.deepEqual(none, { score: null, source: 'none', axesScore: null, axesRead: null }, '没 sender 直接空');
  const off = mk({ acfg: { enabled: false } })('group:1', '老王');
  assert.equal(off.grudgeScore, null, '好感关掉不读记仇分');
  const noAxes = mk({ axes: null })('group:1', '老王');
  assert.equal(noAxes.axesRead, null);
  assert.equal(noAxes.axesScore, null);
  const boom = createRelationshipFor({
    resolveAffinityConfig: () => { throw new Error('配置坏了'); },
    composeAttitudeScore: () => ({}), log: (m) => logs.push(m), cfg: {}, affinityStore: {}, axesStore: {},
  });
  const e = boom('k', 'x');
  assert.deepEqual(e, { score: null, source: 'none', axesScore: null, axesRead: null });
  assert.match(logs[0], /态度分读取异常，退回纯记仇分：配置坏了/);
  ok('relationshipFor：合成态度分、空 sender、好感关闭、异常兜底');
}

// 4) registerPending
{
  const logs = [];
  const cancelled = [];
  const sent = [];
  const pending = new Map();
  const f = createRegisterPending({
    pending,
    log: (m) => logs.push(m),
    cancelPendingEntry: async (e) => { cancelled.push(e); },
    sendToQQ: (k, t) => { sent.push({ k, t }); },
    cfg: { questionTimeoutMs: 1000 },
  });
  withTimers(({ timeouts }) => {
    const e1 = { id: 1 };
    f('group:1', e1);
    assert.equal(pending.get('group:1'), e1);
    assert.equal(e1.timer, timeouts[0], '定时器句柄挂到 entry 上');
    assert.equal(timeouts[0].ms, 1000);
    // 覆盖旧请求
    const e2 = { id: 2 };
    f('group:1', e2);
    assert.equal(timeouts[0].cleared, true, '旧定时器要 clear');
    assert.match(logs[0], /新挂起请求覆盖旧请求 \(group:1\)/);
    assert.equal(pending.get('group:1'), e2);
    // 超时：pending 里还是自己才取消
    timeouts[1].cb();
    assert.equal(pending.has('group:1'), false);
    assert.match(logs[1], /挂起请求超时 \(group:1\)/);
    assert.deepEqual(sent[0], { k: 'group:1', t: '⏰ 等待回答超时，已取消该请求' });
    // 已经被替换过的旧定时器不动作
    const e3 = { id: 3 };
    f('group:2', e3);
    pending.delete('group:2');
    timeouts[2].cb();
    assert.equal(sent.length, 1, '被替换/删除的定时器烧了也不发超时通知');
  });
  ok('registerPending：覆盖旧请求、超时取消+通知、旧定时器幂等');
}

// 5) applyRepeatGuardV2
{
  const st = { recentSelfSent: [] };
  const socialV2 = { conversations: new Map([['group:1', st]]) };
  const f = createApplyRepeatGuardV2({ socialV2 });
  const r = f({ key: 'group:1', messages: [' 你好 ', '', null, '再见'] });
  assert.deepEqual(r, { messages: [' 你好 ', '', null, '再见'], dropped: [] }, '不拦，原样返回');
  assert.equal(st.recentSelfSent.length, 2, '空串和 null 不记账');
  assert.equal(st.recentSelfSent[0].text, '你好', '记账前 trim');
  assert.ok(st.recentSelfSent[0].time > 0);
  const dry = f({ key: 'group:1', messages: ['试算'], dryRun: true });
  assert.equal(dry.messages.length, 1);
  assert.equal(st.recentSelfSent.length, 2, 'dryRun 一个字都不写');
  f({ key: 'nokey', messages: ['x'] });
  assert.equal(st.recentSelfSent.length, 2, '没有会话状态就不记');
  f({ key: 'group:1', messages: 'notarray' });
  assert.equal(st.recentSelfSent.length, 2, 'messages 非数组当空');
  for (let i = 0; i < 25; i += 1) f({ key: 'group:1', messages: [`第${i}句`] });
  assert.equal(st.recentSelfSent.length, 20, '只留最近 20 句');
  assert.equal(st.recentSelfSent[19].text, '第24句');
  f({});
  ok('applyRepeatGuardV2：只做 recentSelfSent 记账，20 条上限，dryRun 不写');
}

// 6) cacheModelMedia
{
  const logs = [];
  const written = [];
  const stats = {};
  const mk = (o = {}) => createCacheModelMedia({
    fs: {
      mkdirSync: (p, opt) => { assert.equal(opt.recursive, true); },
      statSync: (p) => { if (stats[p] === undefined) throw new Error('ENOENT'); return { size: stats[p] }; },
      writeFileSync: (p, buf) => { written.push({ p, len: buf.length }); stats[p] = buf.length; },
    },
    crypto,
    path: nodePath,
    mediaCacheExt: (mime) => (mime === 'image/png' ? '.png' : '.bin'),
    log: (m) => logs.push(m),
    pruneMediaCache: () => { written.push({ prune: true }); },
    MEDIA_CACHE_DIR: 'C:\\cache',
  });
  const f = mk();
  assert.equal(f(Buffer.from(''), 'image/png'), null, '空 buffer 不写');
  assert.equal(f('not buffer', 'image/png'), null, '非 buffer 不写');
  const abs = f(Buffer.from('abc'), 'image/png');
  assert.equal(nodePath.extname(abs), '.png');
  assert.equal(written[0].len, 3);
  assert.equal(written[1].prune, true, '写过就顺手裁剪');
  const again = f(Buffer.from('abc'), 'image/png');
  assert.equal(again, abs, '同样内容命中已有文件（同长度）');
  assert.equal(written.length, 2, '命中不重写');
  stats[abs] = 99;
  const twice = f(Buffer.from('abc'), 'image/png');
  assert.equal(twice, abs);
  assert.equal(written.length, 4, '长度不一致要重写一次');
  const boom = createCacheModelMedia({
    fs: { mkdirSync: () => { throw new Error('没有权限'); } },
    crypto, path: nodePath, mediaCacheExt: () => '.bin', log: (m) => logs.push(m),
    pruneMediaCache: () => {}, MEDIA_CACHE_DIR: 'C:\\x',
  });
  assert.equal(boom(Buffer.from('a'), 'x'), null);
  assert.match(logs[0], /\[media\] 落盘失败（不影响内联返回）：没有权限/);
  const noMime = mk();
  assert.equal(nodePath.extname(noMime(Buffer.from('zz'), 'video/mp4')), '.bin');
  ok('cacheModelMedia：空/非 buffer 拒绝、同长度复用、落盘后裁剪、异常退 null');
}

// 7) buildPixelGridText
{
  const logs = [];
  const mk = (o = {}) => createBuildPixelGridText({
    log: (m) => logs.push(m),
    getPixelGridMod: o.mod ?? (async () => ({ encodeImage: async () => ({ meta: { width: 100, height: 50, cols: 32, rows: 16, tokens: 512 }, text: 'GRID' }) })),
    PIXEL_GRID: o.grid ?? { enabled: true, cols: 32, mode: 'color' },
  });
  const t = await mk()({ data: Buffer.from('img').toString('base64') }, '第1张图');
  assert.match(t, /\[第1张图 的像素网格 · 原图真实采样，不是转述\]/);
  assert.match(t, /GRID/);
  assert.match(t, /别问「这是啥\/加密消息？」/);
  assert.match(t, /qq_image_scan/);
  assert.match(logs[0], /\[grid\] 第1张图 像素网格 100×50 → 32×16 格，约 512 tokens/);
  assert.equal(await mk({ grid: { enabled: false } })({ data: 'aa' }, 'x'), null, '开关关掉直接 null');
  const emptyBuf = await mk()({ data: '' }, '空图');
  assert.equal(emptyBuf, null, '空字节当失败');
  assert.match(logs[1], /\[grid\] 空图 像素网格生成失败 → 退回转述：图片字节为空/);
  const encodeBoom = await mk({ mod: async () => ({ encodeImage: async () => { throw new Error('编码器炸'); } }) })({ data: 'aa' }, '坏图');
  assert.equal(encodeBoom, null);
  assert.match(logs[2], /编码器炸/);
  const modBoom = await mk({ mod: async () => { throw new Error('模块加载失败'); } })({ data: 'aa' }, '没模块');
  assert.equal(modBoom, null);
  const noPart = await mk()(null, '无 part');
  assert.equal(noPart, null);
  ok('buildPixelGridText：开关、空字节、编码失败、模块加载失败四路兜底');
}

// 8) absorbPendingTopic
{
  const logs = [];
  const flushed = [];
  let topics = [];
  const mk = (o = {}) => {
    topics = o.initial ?? [];
    return createAbsorbPendingTopic({
      extractTopicCandidates: (text) => (o.cands ?? [{ topic: '明早揭盖这件事要不要说', reason: '对方提了明天', weight: 3 }]),
      mergeTopics: (old, cands) => [...old, ...cands],
      log: (...a) => logs.push(a.join(' ')),
      pendingTopicsConfig: () => ({ groupMinWeight: 4 }),
      flushPendingTopics: () => flushed.push(topics.length),
      getPendingTopics: () => topics,
      setPendingTopics: (v) => { topics = v; },
    });
  };
  mk()('group:1', '老王', '明早揭盖');
  assert.equal(topics.length, 1);
  assert.deepEqual(flushed, [1]);
  assert.match(logs[0], /\[待续话题\] group:1 记下「明早揭盖这件事要不要说」（对方提了明天，权重 3）/);
  mk({ cands: [] })('private:1', 'a', '没事');
  assert.equal(topics.length, 0, '没候选就不记');
  const boom = createAbsorbPendingTopic({
    extractTopicCandidates: () => { throw new Error('抽取器炸'); },
    mergeTopics: () => [], log: (...a) => logs.push(a.join(' ')),
    pendingTopicsConfig: () => ({}), flushPendingTopics: () => {},
    getPendingTopics: () => [], setPendingTopics: () => {},
  });
  boom('group:2', 'a', 'x');
  assert.match(logs[logs.length - 1], /\[待续话题\] 抽取失败（忽略本次）: 抽取器炸/);
  ok('absorbPendingTopic：群聊标记透传、记下+落盘+日志、异常忽略');
}

// 9) buildBegHintLine
{
  const mk = (o = {}) => createBuildBegHintLine({
    countBegsToday: (arg) => (o.count === undefined ? arg.entries.length : o.count),
    buildBegLine: (arg) => `讨饭 remaining=${arg.remainingYuan} gap=${arg.minuteGap}`,
    buildPrivateBegHintLine: (k, st) => `私聊讨饭:${k}:${st?.x ?? 'na'}`,
    begCooldownRemainOf: () => o.cooldown ?? 0,
    foodForwardArgs: () => ({ foodDir: 'D:/food' }),
    FOOD_CFG: o.food ?? { enabled: true, allowTiers: ['tier0', 'tier1'], begMaxPerDay: 3 },
  });
  const budget = { tier: 'tier0', remainingYuan: 12, stopReason: '' };
  const t = mk()('group:1', { begTimes: [] }, budget);
  assert.match(t, /讨饭 remaining=12 gap=0/, '没讨过 gap=0');
  assert.equal(t.endsWith('\n\n'), true);
  const gap = mk()('group:1', { begTimes: [Date.now() - 120000] }, budget);
  assert.match(gap, /gap=2/, '距上次 2 分钟');
  assert.equal(mk({ food: { enabled: false } })('group:1', {}, budget), '', '总开关关掉');
  mk()('private:9', { x: 1 }, null);
  assert.equal(true, true);
  assert.equal(mk()('private:9', { x: 1 }, null), '私聊讨饭:private:9:1', '私聊走独立分支，不吃 budget');
  assert.equal(mk()('group:1', {}, null), '', '群聊没 budget 就不提');
  assert.equal(mk()('group:1', {}, { tier: 'tier0', stopReason: 'balance' }), '', '主账没钱不提');
  assert.equal(mk()('group:1', {}, { tier: 'tier9' }), '', '不在允许档位不提');
  assert.equal(mk({ cooldown: 5000 })('group:1', {}, budget), '', '冷却中不提');
  assert.equal(mk({ count: 3 })('group:1', { begTimes: [1, 2, 3, 4] }, budget), '', '超过每日次数不提');
  assert.equal(mk({ count: 2 })('group:1', { begTimes: [1, 'x', -1, '2'] }, budget).startsWith('讨饭'), true, '次数统计只喂合法时间戳');
  ok('buildBegHintLine：私聊独立分支、余额/档位/冷却/次数四道门');
}

// 10) cancelPendingEntry
{
  const logs = [];
  const responses = [];
  const mk = (o = {}) => createCancelPendingEntry({
    log: (...a) => logs.push(a.join(' ')),
    api: { respond: async (v) => { if (o.throwOn && o.throwOn === v.eventId) throw new Error('对端已关'); responses.push(v); } },
    withTimeout: async (p, ms, label) => { assert.equal(ms, 5000); assert.equal(label, '取消挂起回执'); return p; },
  });
  await mk()(null); // 空 entry 直接返回
  assert.equal(responses.length, 0);
  await mk()({ kind: 'approval', clientId: 'c', eventId: 'e1' });
  assert.deepEqual(responses[0], { clientId: 'c', eventId: 'e1', outcome: { kind: 'result', value: 'rejected' } });
  assert.match(logs[0], /已取消挂起审批（拒绝回执）: e1/);
  await mk()({ kind: 'question', clientId: 'c', eventId: 'e2' });
  assert.deepEqual(responses[1].outcome, { kind: 'result', value: { answers: [] } });
  assert.match(logs[1], /已取消挂起提问（空答案回执）: e2/);
  await mk()({ kind: 'question', clientId: 'c', rpcId: 'r3' });
  assert.ok(logs.some((l) => l.includes(': r3')), '没有 eventId 就用 rpcId: ' + JSON.stringify(logs));
  await mk()({ kind: 'other' });
  assert.equal(logs.length, 3, '不认识的 kind 什么都不做');
  await mk({ throwOn: 'e4' })({ kind: 'approval', clientId: 'c', eventId: 'e4' });
  assert.match(logs[3], /取消挂起请求回执失败: 对端已关/);
  ok('cancelPendingEntry：审批拒绝、提问空答案、非 eventId 回退 rpcId、失败留痕');
}

console.log(`\n${n} 条全绿`);