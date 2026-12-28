// 微型搬运工厂批量直测（第 12 批）：20 个单函数模块。
import assert from 'node:assert/strict';
import nodePath from 'node:path';

import { createTightenTierConcurrency } from '../src/bridge-tighten-tier-concurrency.js';
import { createAutoRememberViewed } from '../src/bridge-auto-remember-viewed.js';
import { createRedactSensitive } from '../src/bridge-redact-sensitive.js';
import { createEnsureGeneratedIndexLoaded } from '../src/bridge-ensure-generated-index-loaded.js';
import { createSaveMemeJobs } from '../src/bridge-save-meme-jobs.js';
import { createRecordSessionUsage } from '../src/bridge-record-session-usage.js';
import { createBuildBatchPrompt } from '../src/bridge-build-batch-prompt.js';
import { createBuildTasteLine } from '../src/bridge-build-taste-line.js';
import { createGrantDesktopLease } from '../src/bridge-grant-desktop-lease.js';
import { createMarkStableInjectDirty } from '../src/bridge-mark-stable-inject-dirty.js';
import { createAcceptImageBuffer } from '../src/bridge-accept-image-buffer.js';
import { createRevalidateChainCursors } from '../src/bridge-revalidate-chain-cursors.js';
import { createOutreachNoteFor } from '../src/bridge-outreach-note-for.js';
import { createFileCfg } from '../src/bridge-file-cfg.js';
import { createRefreshPresetList } from '../src/bridge-refresh-preset-list.js';
import { createCleanupSocialForModeChange } from '../src/bridge-cleanup-social-for-mode-change.js';
import { createRecordDeliveryFailure } from '../src/bridge-record-delivery-failure.js';
import { createChainContextRoom } from '../src/bridge-chain-context-room.js';
import { createMemePublicView } from '../src/bridge-meme-public-view.js';
import { createQuarantineTierUntil } from '../src/bridge-quarantine-tier-until.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };
const tick = () => new Promise((r) => setImmediate(r));

// 1) tightenTierConcurrency
{
  const pen = new Map();
  const logs = [];
  const f = createTightenTierConcurrency({
    tierCapPenalty: pen,
    logThrottled: (...a) => logs.push(a),
    tierConcurrencyLimit: () => 8,
    tightenedConcurrencyLimit: (cur) => Math.max(1, Math.round(cur / 4)),
    TIER_CONCURRENCY_PENALTY_MS: 600000,
  });
  assert.equal(f(''), false);
  assert.equal(f('t1', '429'), true);
  assert.equal(pen.get('t1').limit, 2);
  assert.match(logs[0][2], /并发上限 8 → 2（收紧到 1\/4/);
  assert.equal(f('t1', '429'), false, '惩罚期内不重复罚');
  pen.set('t2', { limit: 1, until: Date.now() - 1 });
  assert.equal(f('t2', 'x'), true, '过期惩罚可以再罚');
  ok('tightenTierConcurrency：撞限流收紧到 1/4，惩罚期内不重复罚');
}

// 2) autoRememberViewed
{
  const logs = [];
  const calls = [];
  const mk = (cfg, impl) => createAutoRememberViewed({
    autoRememberImages: (args) => { calls.push(args); return impl(); },
    log: (m) => logs.push(m),
    autoViewedDesc: () => {},
    cfg,
  });
  mk({ socialV2: { media: { rememberViewedImages: false } } })({ images: [1], key: 'k', messageRef: 'r' });
  assert.equal(calls.length, 0);
  mk({}, async () => ({ seen: 2, described: 1, failed: 0, dupImage: 3, disabled: false }))({ images: [1, 2], key: 'k', messageRef: 'r' });
  await tick();
  await tick();
  assert.match(logs.at(-1), /入=2 可取=2 落盘=1 失败=0 同图已看过=3/);
  mk({}, async () => { throw new Error('识图挂了'); })({ images: [], key: 'k2', messageRef: 'r' });
  await tick();
  await tick();
  assert.match(logs.at(-1), /自动识图异常 k2: 识图挂了/);
  mk({}, () => { throw new Error('同步炸'); })({ images: [], key: 'k3', messageRef: 'r' });
  ok('autoRememberViewed：开关关就不调，成功/失败都留一行诊断，同步异常吞掉');
}

// 3) redactSensitive
{
  const f = createRedactSensitive({ SENSITIVE_ARG_KEYS: new Set(['token', 'apikey']), redactSensitiveText: (s) => s.replace(/sk-\w+/g, '***') });
  assert.equal(f('sk-abc'), '***');
  assert.equal(f(7), 7);
  const out = f({ token: 'x', deep: { APIKEY: 'y', note: 'sk-1' }, list: ['sk-2', { token: 'z' }] });
  assert.equal(out.token, '***');
  assert.equal(out.deep.APIKEY, '***', '敏感键按小写比较，但键名保持原样');
  assert.equal(out.deep.note, '***');
  assert.equal(out.list[0], '***');
  assert.equal(out.list[1].token, '***');
  const evil = f(JSON.parse('{"__proto__":{"polluted":1},"constructor":1,"prototype":1,"ok":2}'));
  assert.equal(evil.ok, 2);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getPrototypeOf(evil), null);
  ok('redactSensitive：敏感键打码、字符串脱敏，__proto__ 类键直接丢');
}

// 4) ensureGeneratedIndexLoaded
{
  let loaded = false;
  const store = new Map();
  const mk = (read) => createEnsureGeneratedIndexLoaded({
    fs: { readFileSync: read, existsSync: (p) => p !== 'gone.png' },
    getGeneratedIndexLoaded: () => loaded,
    setGeneratedIndexLoaded: (v) => { loaded = v; },
    GENERATED_INDEX_FILE: 'C:\\i.json',
    generatedImageStore: store,
  });
  mk(() => JSON.stringify({ a: { key: 'g', file: 'a.png', createdAt: '5' }, b: { file: 'gone.png' }, c: {}, '': { file: 'x.png' } }))();
  assert.equal(loaded, true);
  assert.equal(store.size, 1);
  assert.equal(store.get('a').createdAt, 5);
  mk(() => { throw new Error('没有索引'); })();
  const dup = new Map([['d', { file: 'd.png' }]]);
  let l2 = false;
  createEnsureGeneratedIndexLoaded({ fs: { readFileSync: () => JSON.stringify({ d: { file: 'd.png' } }), existsSync: () => true }, getGeneratedIndexLoaded: () => l2, setGeneratedIndexLoaded: (v) => { l2 = v; }, GENERATED_INDEX_FILE: 'x', generatedImageStore: dup })();
  assert.equal(dup.get('d').key, undefined);
  ok('ensureGeneratedIndexLoaded：只加载一次，文件没了的条目作废，已存在的 id 不覆盖');
}

// 5) saveMemeJobs
{
  const writes = [];
  const jobs = new Map([['j', { prompt: 'p'.repeat(300), options: { ref: '大段' }, key: 'g' }]]);
  createSaveMemeJobs({ log: () => {}, memeJobs: jobs, MEME_JOB_FILE: 'C:\\m.json', atomicWriteText: (p, s) => writes.push([p, JSON.parse(s)]) })();
  assert.equal(writes[0][1].j.prompt.length, 200);
  assert.equal(writes[0][1].j.options, undefined);
  assert.equal(writes[0][1].j.key, 'g');
  const logs = [];
  createSaveMemeJobs({ log: (m) => logs.push(m), memeJobs: jobs, MEME_JOB_FILE: 'x', atomicWriteText: () => { throw new Error('ENOSPC'); } })();
  assert.match(logs[0], /任务索引写入失败：ENOSPC/);
  ok('saveMemeJobs：落盘丢掉 options 大字段，prompt 截 200 字');
}

// 6) recordSessionUsage
{
  const remembered = [];
  const ingested = [];
  const logs = [];
  const f = createRecordSessionUsage({
    log: (...a) => logs.push(a.join('')),
    rememberModel: (sid, data) => remembered.push([sid, data]),
    sessionModels: new Map([['s2', { model: 'm-known', provider: 'p-known' }]]),
    tokenLedger: { ingestEvent: (e) => ingested.push(e) },
  });
  f('s1', { type: 'model/selection', data: { model: 'm1', provider: 'p1', usage: { model: 'm1' } } });
  assert.equal(remembered.length, 1);
  assert.equal(ingested[0].model, 'm1');
  f('s2', { type: 'other' });
  assert.equal(ingested[1].model, 'm-known');
  assert.equal(ingested[1].provider, 'p-known');
  const fail = createRecordSessionUsage({ log: (...a) => logs.push(a.join('')), rememberModel: () => {}, sessionModels: new Map(), tokenLedger: { ingestEvent: () => { throw new Error('账本锁住'); } } });
  fail('s3', {});
  assert.match(logs[0], /token 账本：摄入事件失败账本锁住/);
  ok('recordSessionUsage：选模型事件顺手记，账本失败只留日志');
}

// 7) buildBatchPrompt
{
  const f = createBuildBatchPrompt({
    speakerLabelOf: (m) => m.who,
    pronounHintFor: () => '【人称】\n',
    mediaHintFor: (k, id, media) => (media ? `[图:${id}]` : ''),
    DIRECTION_HINT: '【方向】',
    MULTI_MSG_HINT: '【多条】',
    SILENT_MARKER: '[SILENT]',
  });
  const silent = f('g1', [{ who: '甲', text: '[引用] 在吗', media: [{ kind: 'image' }] }], true);
  assert.match(silent, /甲：\[引用\] 在吗\[图:undefined\]/);
  assert.match(silent, /【方向】/);
  assert.match(silent, /只输出 \[SILENT\]/);
  assert.match(silent, /【多条】/);
  const forced = f('g1', [{ who: '乙', text: '嗯' }], false);
  assert.match(forced, /请回复消息。/);
  assert.doesNotMatch(forced, /\[SILENT\]/);
  assert.doesNotMatch(forced, /【方向】/);
  ok('buildBatchPrompt：允许潜水时给静默标记，出现引用时补方向提示');
}

// 8) buildTasteLine
{
  const mk = (enabled, include, ctx) => createBuildTasteLine({
    buildTasteContext: () => ctx,
    tasteEnabled: () => enabled,
    tasteCfg: () => ({ promptMaxLikes: 3 }),
    tasteSnapshotForPrompt: () => ({ likes: [{ a: 1 }], hates: [] }),
    cfg: { socialV2: { taste: { includeInPrompt: include } } },
    tasteStore: { memeTaste: () => ({ style: '沙雕' }) },
  });
  assert.equal(mk(false, true, 'X')(), '');
  assert.equal(mk(true, false, 'X')(), '');
  assert.equal(mk(true, true, '')(), '');
  assert.equal(mk(true, true, '口味')(), '口味\n\n');
  ok('buildTasteLine：两个开关都要开，上下文为空就不注入');
}

// 9) grantDesktopLease
{
  const writes = [];
  const logs = [];
  const f = createGrantDesktopLease({
    log: (m) => logs.push(m),
    desktopLeaseTtlMs: () => 30 * 60000,
    cfg: { ownerQQ: '999' },
    DESKTOP_LEASE_FILE: 'C:\\lease.json',
    atomicWriteText: (p, s) => writes.push([p, JSON.parse(s)]),
  });
  const body = f('group:1', '这'.repeat(100));
  assert.equal(body.by, '999');
  assert.equal(body.why.length, 60);
  assert.match(logs[0], /group:1 临时挂载 App 30 分钟/);
  const bad = createGrantDesktopLease({ log: (m) => logs.push(m), desktopLeaseTtlMs: () => 1000, cfg: {}, DESKTOP_LEASE_FILE: 'x', atomicWriteText: () => { throw new Error('EACCES'); } });
  assert.equal(bad('g', 'w'), null);
  assert.match(logs.at(-1), /写租约失败：EACCES/);
  ok('grantDesktopLease：写租约成功返回凭据，写失败返回 null');
}

// 10) markStableInjectDirty
{
  const logs = [];
  const saved = [];
  const st = { stableInject: { dirty: false, cache: 'v' }, injectMemo: { dirty: false } };
  const f = createMarkStableInjectDirty({ log: (m) => logs.push(m), getSocialV2State: () => st, saveSocialV2State: () => saved.push(1) });
  f('g1');
  assert.equal(st.stableInject.dirty, true);
  assert.equal(st.stableInject.cache, 'v');
  assert.equal(st.injectMemo.dirty, true);
  assert.equal(saved.length, 1);
  assert.match(logs[0], /上下文已压缩，下次唤醒全量重发记忆段/);
  const none = createMarkStableInjectDirty({ log: () => {}, getSocialV2State: () => null, saveSocialV2State: () => saved.push(1) });
  none('g2');
  assert.equal(saved.length, 1);
  const boom = createMarkStableInjectDirty({ log: (m) => logs.push(m), getSocialV2State: () => { throw new Error('state 挂了'); }, saveSocialV2State: () => {} });
  boom('g3');
  assert.match(logs.at(-1), /标记失效失败 g3: state 挂了/);
  ok('markStableInjectDirty：稳定段和增量记忆一起标脏，失败不炸主链路');
}

// 11) acceptImageBuffer
{
  const logs = [];
  const f = createAcceptImageBuffer({
    looksLikeImageBuffer: (b) => b[0] === 0x89,
    log: (m) => logs.push(m),
    getImageDimensions: (b) => (b[1] === 9 ? { width: 10000, height: 10000 } : { width: 10, height: 10 }),
    mimeFromBuffer: () => 'image/png',
    MAX_MEDIA_PIXELS: 1000000,
  });
  assert.equal(f(null), null);
  assert.equal(f(Buffer.alloc(0)), null);
  assert.equal(f(Buffer.from([1, 1])), null);
  assert.match(logs[0], /不是有效图片/);
  assert.equal(f(Buffer.from([0x89, 9])), null);
  assert.match(logs[1], /像素超限/);
  const good = f(Buffer.from([0x89, 1]), '截图');
  assert.equal(good.mimeType, 'image/png');
  assert.equal(good.buffer.length, 2);
  ok('acceptImageBuffer：非法/超像素拒收并说明，合法返回 buffer+mime');
}

// 12) revalidateChainCursors
{
  const cursor = new Map([['g1', 3], ['g2', 1]]);
  const demoted = new Map([['g1', 111], ['g2', 222]]);
  const logs = [];
  let saved = 0;
  const f = createRevalidateChainCursors({
    modelChainCursor: cursor,
    modelChainDemotedAt: demoted,
    log: (m) => logs.push(m),
    chainSignature: (k) => (k === 'g1' ? 'new' : 'same'),
    saveModelChainState: () => { saved += 1; },
  });
  f(null);
  f(new Map());
  f(new Map([['g2', 'same']]));
  assert.equal(logs.length, 0);
  f(new Map([['g1', 'old'], ['g2', 'same']]));
  assert.equal(cursor.has('g1'), false);
  assert.equal(demoted.has('g1'), false);
  assert.equal(cursor.has('g2'), true);
  assert.match(logs[0], /1 个 key 的链结构已变，光标回链头/);
  assert.equal(saved, 1);
  const bad = createRevalidateChainCursors({ modelChainCursor: new Map(), modelChainDemotedAt: new Map(), log: () => {}, chainSignature: () => 'z', saveModelChainState: () => { throw new Error('落盘失败'); } });
  assert.doesNotThrow(() => bad(new Map([['k', 'y']])));
  ok('revalidateChainCursors：链签名变了的 key 回链头，落盘失败不影响运行');
}

// 13) outreachNoteFor
{
  const logs = [];
  const applied = [];
  const mk = (ecfg, tickRes) => createOutreachNoteFor({
    log: (m) => logs.push(m),
    buildOutreachNote: () => '注',
    emotionStore: { noteOutreachIdle: () => tickRes, getOutreach: () => ({}) },
    peopleEmotion: { applyMoodDeltas: (d, o) => { applied.push([d, o]); if (o.at === 0) throw new Error(''); } },
  });
  assert.equal(mk(undefined)('private:1'), '');
  assert.equal(mk({ outreach: { enabled: false } })('private:1'), '');
  assert.equal(mk({ outreach: {} })('group:1'), '');
  assert.equal(mk({ outreach: {} })('weird:9'), '', '认不出的键按 unknown 收敛，不开 outreach');
  assert.equal(mk({ outreach: {} }, { ticked: false })('private:1', { outreach: {} }), '注');
  const t = Date.now();
  assert.equal(mk({ outreach: {} }, { ticked: true, deltas: { a: 1 }, cap: 5 })('private:1', { outreach: {} }, t), '注');
  assert.equal(applied.length, 1);
  const boom = createOutreachNoteFor({ log: (m) => logs.push(m), buildOutreachNote: () => '注', emotionStore: { noteOutreachIdle: () => ({ ticked: true, deltas: {} }), getOutreach: () => ({}) }, peopleEmotion: { applyMoodDeltas: () => { throw new Error('心情表坏了'); } } });
  boom('private:1', { outreach: {} });
  assert.match(logs[0], /整体心情同步失败，忽略：心情表坏了/);
  ok('outreachNoteFor：只在私聊且开了 outreach 时算，情绪同步失败只记日志');
}

// 14) fileCfg
{
  const mk = (f) => createFileCfg({ path: nodePath, cfg: { socialV2: { file: f } }, DEFAULT_FILE_EXTS: ['.png'], ROOT: 'C:\\r' })();
  const d = mk(undefined);
  assert.equal(d.enabled, true);
  assert.equal(d.dir, nodePath.resolve('C:\\r', 'files'));
  assert.equal(d.maxBytes, 50 * 1024 * 1024);
  assert.equal(d.maxPerMinute, 3);
  assert.equal(d.maxPerHour, 20);
  assert.deepEqual(d.allowExt, ['.png']);
  const c = mk({ enabled: false, dir: 'up', allowExt: ['TXT', '.JPEG'], maxBytes: 10, maxPerMinute: 0, maxPerHour: 0 });
  assert.equal(c.enabled, false);
  assert.equal(c.dir, nodePath.resolve('C:\\r', 'up'));
  assert.deepEqual(c.allowExt, ['.txt', '.jpeg']);
  assert.equal(c.maxBytes, 10);
  assert.equal(c.maxPerMinute, 0);
  assert.equal(c.maxPerHour, 0);
  ok('fileCfg：后缀自动补点并小写，0 表示不限次，默认 50MB/3-20');
}

// 15) refreshPresetList
{
  const logs = [];
  let ids = null;
  let def = '';
  const mk = (list, throws) => createRefreshPresetList({
    unwrap: (v) => { if (throws) throw new Error('unwrap 炸了'); return v; },
    log: (m) => logs.push(m),
    api: { agentPresets: { list: async () => ({ presets: list }) } },
    setDshPresetIds: (v) => { ids = v; },
    getDshDefaultPreset: () => def,
    setDshDefaultPreset: (v) => { def = v; },
  });
  await mk([{ id: 1 }, { id: 2, isDefault: true }], false)();
  assert.deepEqual(ids, ['1', '2']);
  assert.equal(def, '2');
  def = 'keep';
  await mk([{ id: 3, isDefault: true }], false)();
  assert.equal(def, 'keep');
  await mk([], true)();
  assert.match(logs[0], /获取 DSH preset 列表失败：unwrap 炸了/);
  ok('refreshPresetList：刷新 id 列表，已有默认 preset 不覆盖，失败只留日志');
}

// 16) cleanupSocialForModeChange
{
  const social = { states: new Map([['a', 1]]), recentMessages: new Map([['a', 1]]), pendingSummaries: new Map([['a', 1]]), silentContext: new Map([['a', 1]]), silentTurns: new Map([['a', 1]]), exitingSessions: new Map([['a', 1]]) };
  const media = new Map([['a', 1]]);
  const rejected = [];
  const queues = new Map([['k', { queue: [{ reject: (e) => rejected.push(e.message) }] }]]);
  let cancelled = 0;
  createCleanupSocialForModeChange({ messageMediaStore: media, cancelAllSocialTimers: () => { cancelled += 1; }, social, promptQueues: queues })();
  assert.equal(cancelled, 1);
  for (const v of Object.values(social)) assert.equal(v.size, 0);
  assert.equal(media.size, 0);
  assert.deepEqual(rejected, ['模式切换，已取消排队中的投递']);
  assert.equal(queues.size, 0);
  ok('cleanupSocialForModeChange：清空全部内存表，排队中的投递显式 reject');
}

// 17) recordDeliveryFailure
{
  const writes = [];
  const now = Date.now();
  const f = createRecordDeliveryFailure({
    fs: { mkdirSync: () => {} },
    path: nodePath,
    log: () => {},
    DELIVERY_FAIL_FILE: 'C:\\d\\f.json',
    readJsonSafe: () => [{ at: now - 8 * 24 * 3600_000, key: 'old' }, { at: now - 1000, key: 'keep' }],
    atomicWriteJson: (p, v) => writes.push([p, v]),
  });
  f('group:1', 'x'.repeat(400));
  assert.equal(writes[0][0], 'C:\\d\\f.json');
  assert.equal(writes[0][1].length, 2);
  assert.equal(writes[0][1][0].key, 'keep');
  assert.equal(writes[0][1][1].error.length, 300);
  const logs = [];
  createRecordDeliveryFailure({ fs: { mkdirSync: () => { throw new Error('EACCES'); } }, path: nodePath, log: (m) => logs.push(m), DELIVERY_FAIL_FILE: 'x', readJsonSafe: () => [], atomicWriteJson: () => {} })('k', 'e');
  assert.match(logs[0], /投递失败台账写入失败：EACCES/);
  ok('recordDeliveryFailure：7 天窗口内保留、错误截 300 字，写失败只留日志');
}

// 18) chainContextRoom
{
  const mk = (chain, ctx, ratio) => createChainContextRoom({ resolveModelChain: () => chain, chainPolicy: () => ({ contextPreferRatio: ratio }), modelWindowOf: (p, m) => (m === 'big' ? 200000 : m === 'none' ? 0 : 100000) })(ctx);
  const r = mk([{ provider: 'p', model: 'big' }, { provider: 'p', model: 'small' }, { provider: 'p', model: 'none' }, null, { provider: 'x' }], 50000, 1.3);
  assert.equal(r.total, 3);
  assert.equal(r.maxWin, 200000);
  assert.equal(r.fit, 2);
  const zero = mk([{ provider: 'p', model: 'small' }], 0);
  assert.equal(zero.fit, 1);
  assert.deepEqual(createChainContextRoom({ resolveModelChain: () => { throw new Error('x'); }, chainPolicy: () => ({}), modelWindowOf: () => 1 })(1), { total: 0, fit: 0, maxWin: 0 });
  ok('chainContextRoom：按偏好倍率算需要的窗口，窗口未配置的档不参与判断');
}

// 19) memePublicView
{
  const f = createMemePublicView({ resolveMemeFile: (rel) => (rel === 'a.png' ? 'C:\\m\\a.png' : null) });
  const base = f({ id: 1, category: 'c', label: 'l', pack: 'p', bytes: 10, oversized: 0, rel: 'a.png' });
  assert.deepEqual(base, { id: 1, category: 'c', label: 'l', pack: 'p', bytes: 10, oversized: false });
  assert.equal(f({ id: 1, rel: 'a.png' }, true).file, 'C:\\m\\a.png');
  assert.equal(f({ id: 1, rel: 'b.png' }, true).file, undefined);
  assert.equal(f({ id: 1, oversized: true }, true).oversized, true);
  ok('memePublicView：列表不带路径，单条返回才补绝对路径');
}

// 20) quarantineTierUntil
{
  const q = new Map();
  const calls = [];
  let saved = 0;
  let verdict = { promote: false };
  const mk = (protectedProv = false) => createQuarantineTierUntil({
    providerOf: (t) => String(t).split('/')[0],
    modelTierQuarantine: q,
    isRateOnly: (w) => /429/.test(String(w)),
    quarantineProvider: (p, u, w) => calls.push(['provider', p, u]),
    coolDownTier: (t, w) => calls.push(['cool', t, w]),
    resolveQuarantineScope: () => verdict,
    isProtectedProvider: () => protectedProv,
    quarantineTier: (t, w) => calls.push(['qTier', t]),
    saveModelChainState: () => { saved += 1; },
  });
  mk()('', 1);
  mk()('p/m', NaN);
  assert.equal(calls.length, 0);
  mk(true)('p/m', Date.now() + 1000);
  assert.deepEqual(calls[0], ['qTier', 'p/m']);
  q.set('p/m', Date.now() + 100000);
  mk()('p/m', Date.now() + 1000);
  assert.equal(q.get('p/m') > Date.now() + 90000, true, '已有更长的隔离不缩短');
  mk()('p/m2', Date.now() + 1000, '429 限流');
  assert.deepEqual(calls.at(-1), ['cool', 'p/m2', '429 限流']);
  const until = Date.now() + 3600_000;
  verdict = { promote: true, provider: 'p' };
  mk()('p/m3', until);
  assert.equal(q.get('p/m3'), until);
  assert.deepEqual(calls.at(-1), ['provider', 'p', until]);
  assert.equal(saved, 1);
  ok('quarantineTierUntil：受保护厂转短冷却、纯限流转冷却、只延长不缩短');
}

console.log(`\n${n} 条全绿`);
assert.ok(n >= 20);