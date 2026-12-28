// 第 111~113 刀直测：captureCarryOverBeforeRetire / generateImageViaAgnes / reloadConfigIntoMemory
import assert from 'node:assert/strict';
import path from 'node:path';
import { createCaptureCarryOverBeforeRetire } from '../src/bridge-carryover.js';
import { createGenerateImageViaAgnes } from '../src/bridge-image-agnes.js';
import { createReloadConfigIntoMemory } from '../src/bridge-config-reload.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

console.log('captureCarryOverBeforeRetire');

function mkCarry(over = {}) {
  const logs = [];
  const saved = [];
  const st = over.st ?? { recentMessages: over.msgs ?? [] };
  const fn = createCaptureCarryOverBeforeRetire({
    isMineMessage: (m) => m?.isSelf === true,
    isSystemNotice: (t) => /^⚠️/.test(t),
    normalizeForRepeat: (t) => String(t).replace(/\s+/g, ''),
    relativeAgeText: (ts, now) => `${Math.max(0, Math.round((now - ts) / 60000))} 分钟前`,
    log: (m) => logs.push(m),
    getSocialV2State: () => st,
    saveSocialV2State: () => saved.push(1),
    CARRY_OVER_MAX_MSGS: over.maxMsgs ?? 4,
    CARRY_OVER_MAX_CHARS: over.maxChars ?? 1000,
  });
  return { fn, st, logs, saved };
}

await ok('home: 不抄（主人自己维护语义）', () => {
  const { fn, st, saved } = mkCarry({ msgs: [{ text: 'x' }] });
  fn('home:main');
  assert.equal(st.carryOver, undefined);
  assert.equal(saved.length, 0);
});

await ok('没有历史消息 → 什么都不写', () => {
  const { fn, st, saved } = mkCarry({ msgs: [] });
  fn('private:1');
  assert.equal(st.carryOver, undefined);
  assert.equal(saved.length, 0);
});

await ok('标签分三类：主人手动 / 我方 / 对方·名字，并带相对时间', () => {
  const now = Date.now();
  const { fn, st } = mkCarry({
    msgs: [
      { text: '手动打的', byHuman: true, time: now - 120000 },
      { text: '她说的', isSelf: true, time: now - 60000 },
      { text: '群友说的', sender: '一尾', time: now - 30000 },
    ],
  });
  fn('private:1');
  assert.equal(st.carryOver.scope, 'private');
  const lines = st.carryOver.text.split('\n');
  assert.match(lines[0], /^（2 分钟前）主人手动：手动打的$/);
  assert.match(lines[1], /^（1 分钟前）我方：她说的$/);
  assert.match(lines[2], /^（1 分钟前）对方·一尾：群友说的$/);
});

await ok('系统播报不进尾巴（否则新会话开局满屏报错）', () => {
  const { fn, st } = mkCarry({ msgs: [{ text: '⚠️ 额度用尽', sender: '一尾' }, { text: '正常一句' }] });
  fn('group:9');
  assert.equal(/额度用尽/.test(st.carryOver.text), false);
  assert.match(st.carryOver.text, /正常一句/);
});

await ok('我方逐字重复只留最后一次，对方的重复保留', () => {
  const { fn, st } = mkCarry({
    msgs: [
      { text: '抱？我哪敢抱', isSelf: true },
      { text: '群友重复', sender: 'A' },
      { text: '抱？我哪敢抱', isSelf: true },
      { text: '群友重复', sender: 'A' },
    ],
  });
  fn('group:9');
  const t = st.carryOver.text;
  assert.equal((t.match(/抱？我哪敢抱/g) || []).length, 1);
  assert.equal((t.match(/群友重复/g) || []).length, 2);
});

await ok('超长尾巴按字数截尾（保留最近的话）', () => {
  const long = 'A'.repeat(50);
  const { fn, st } = mkCarry({ msgs: [{ text: long, isSelf: true }, { text: '最后一句', sender: 'B' }], maxChars: 30 });
  fn('private:1');
  assert.equal(st.carryOver.text.length, 30);
  assert.match(st.carryOver.text, /最后一句$/);
});

await ok('只抄最近 CARRY_OVER_MAX_MSGS 条，并记 count', () => {
  const msgs = Array.from({ length: 10 }, (_, i) => ({ text: `第${i}句`, sender: `S${i}` }));
  const { fn, st } = mkCarry({ msgs, maxMsgs: 3 });
  fn('private:1');
  assert.equal(st.carryOver.count, 3);
  assert.equal(/第6句/.test(st.carryOver.text), false);
  assert.match(st.carryOver.text, /第9句/);
});

await ok('内部异常只记日志不外抛', () => {
  const { fn, logs } = (() => {
    const logs = [];
    const fn = createCaptureCarryOverBeforeRetire({
      isMineMessage: () => { throw new Error('炸了'); },
      isSystemNotice: () => false,
      normalizeForRepeat: (t) => t,
      relativeAgeText: () => '',
      log: (m) => logs.push(m),
      getSocialV2State: () => ({ recentMessages: [{ text: 'x', isSelf: true }] }),
      saveSocialV2State: () => {},
      CARRY_OVER_MAX_MSGS: 5,
      CARRY_OVER_MAX_CHARS: 100,
    });
    return { fn, logs };
  })();
  fn('private:1');
  assert.ok(logs.some((m) => /抄轮换尾巴失败/.test(m)));
});

console.log('generateImageViaAgnes');

function mkAgnes(over = {}) {
  const logs = [];
  const written = [];
  const store = new Map();
  const calls = { prune: 0, save: 0, bodies: [] };
  const fn = createGenerateImageViaAgnes({
    loadAgnesAccounts: () => (over.accounts ?? [{ endpoint: 'https://agnes.example/', key: 'k-1' }]),
    log: (m) => logs.push(m),
    crypto: { randomBytes: () => Buffer.from([1, 2, 3, 4]) },
    path,
    fs: {
      mkdirSync: () => {},
      writeFileSync: (f, buf) => written.push({ f, len: buf.length }),
      readFileSync: () => Buffer.alloc(0),
      existsSync: () => true,
      statSync: () => ({ size: 1 }),
    },
    STATE_DIR: 'D:/state',
    pruneGeneratedImages: () => { calls.prune += 1; },
    saveGeneratedIndex: () => { calls.save += 1; },
    cfg: over.cfg ?? { socialV2: { media: {} } },
    GENERATED_IMAGE_MAX_BYTES: over.maxBytes ?? 1024,
    generatedImageStore: store,
  });
  return { fn, logs, written, store, calls };
}

function stubFetch(handler) {
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, opts) => handler(String(url), opts);
  return () => { globalThis.fetch = prev; };
}
const okJson = (obj, status = 200) => ({ ok: status < 400, status, json: async () => obj, arrayBuffer: async () => Buffer.from('img') });

await ok('默认模型 agnes-image-2.1-flash，且自动追加去框约束', async () => {
  const { fn, calls } = mkAgnes({});
  const restore = stubFetch((url, opts) => {
    if (url.includes('/images/generations')) { calls.bodies.push(JSON.parse(opts.body)); return okJson({ data: [{ b64_json: 'AAAA' }] }); }
    return okJson({});
  });
  try {
    await fn({ key: 'k', prompt: '一只猫', size: '1K', ratio: '1:1' });
    assert.equal(calls.bodies[0].model, 'agnes-image-2.1-flash');
    assert.match(calls.bodies[0].prompt, /no border, no frame, full-bleed/);
    assert.equal(calls.bodies[0].ratio, '1:1');
  } finally { restore(); }
});

await ok('配置成对象也能读模型名；prompt 里已写边框就不叠加', async () => {
  const { fn, calls } = mkAgnes({ cfg: { socialV2: { media: { imageModel: { model: 'agnes-image-2.5-flash' } } } } });
  const restore = stubFetch((url, opts) => {
    if (url.includes('/images/generations')) { calls.bodies.push(JSON.parse(opts.body)); return okJson({ data: [{ b64_json: 'AAAA' }] }); }
    return okJson({});
  });
  try {
    await fn({ key: 'k', prompt: '带边框的贴纸 border', size: '2K' });
    assert.equal(calls.bodies[0].model, 'agnes-image-2.5-flash');
    assert.equal(/no border/.test(calls.bodies[0].prompt), false);
  } finally { restore(); }
});

await ok('成功落盘：写文件 + 入 store + prune/save + 返回 file', async () => {
  const { fn, written, store, calls } = mkAgnes({});
  const restore = stubFetch((url) => (url.includes('/images/generations') ? okJson({ data: [{ b64_json: 'AAAA' }] }) : okJson({})));
  try {
    const r = await fn({ key: 'k', prompt: '猫', size: '1K' });
    assert.match(r.imageId, /^img-/);
    assert.equal(written.length, 1);
    assert.equal(pattern(r.file), pattern(path.join('D:/state', 'generated', `${r.imageId}.png`)));
    assert.ok(store.has(r.imageId));
    assert.equal(calls.prune, 1);
    assert.equal(calls.save, 1);
  } finally { restore(); }
});

function pattern(p) { return String(p).replace(/\\/g, '/'); }

await ok('HTTP 非 2xx → 抛「画图 API 返回 HTTP」', async () => {
  const { fn } = mkAgnes({});
  const restore = stubFetch(() => okJson({ error: { message: '额度不足' } }, 429));
  try {
    await assert.rejects(() => fn({ key: 'k', prompt: '猫', size: '1K' }), /HTTP 429：额度不足/);
  } finally { restore(); }
});

await ok('data 空 → 抛格式异常', async () => {
  const { fn } = mkAgnes({});
  const restore = stubFetch(() => okJson({ data: [] }));
  try {
    await assert.rejects(() => fn({ key: 'k', prompt: '猫', size: '1K' }), /返回格式异常/);
  } finally { restore(); }
});

await ok('url 下载超过上限 → 丢弃并提示换小尺寸', async () => {
  const { fn } = mkAgnes({ maxBytes: 2 });
  const restore = stubFetch((url) => (url.includes('/images/generations')
    ? okJson({ data: [{ url: 'https://cdn/x.png' }] })
    : { ok: true, status: 200, arrayBuffer: async () => Buffer.from('big') }));
  try {
    await assert.rejects(() => fn({ key: 'k', prompt: '猫', size: '1K' }), /超过 20MB/);
  } finally { restore(); }
});

await ok('参考图走 data-URI、只认 buffer（不接本地路径）', async () => {
  const { fn, calls } = mkAgnes({});
  const restore = stubFetch((url, opts) => {
    if (url.includes('/images/generations')) { calls.bodies.push(JSON.parse(opts.body)); return okJson({ data: [{ b64_json: 'AAAA' }] }); }
    return okJson({});
  });
  try {
    await fn({ key: 'k', prompt: '猫', size: '1K', refImage: { buffer: Buffer.from('ref'), mimeType: 'image/jpeg' } });
    assert.match(calls.bodies[0].extra_body.image[0], /^data:image\/jpeg;base64,/);
  } finally { restore(); }
});

console.log('reloadConfigIntoMemory');

function mkReload(over = {}) {
  const logs = [];
  const calls = { signature: 0, revalidate: 0, reconcile: 0, saveSocial: 0, promotions: 0, expiry: 0, bump: 0 };
  const maps = { cursors: new Map(), cache: new Map(), applied: new Set(), forwards: new Set() };
  const state = { startedAt: 1 };
  const fn = createReloadConfigIntoMemory({
    modelChainCursor: maps.cursors,
    log: (m) => logs.push(m),
    sessionModelCache: maps.cache,
    modelAppliedSessions: maps.applied,
    seenForwardIds: maps.forwards,
    loadConfig: () => over.next ?? { ownerQQ: '2002', socialV2: {} },
    state,
    chainSignature: () => { calls.signature += 1; return over.sig ?? 'sig-1'; },
    revalidateChainCursors: () => { calls.revalidate += 1; },
    resolveModelChain: () => [{ provider: 'p', model: 'm' }],
    reconcileSessionPolicies: () => { calls.reconcile += 1; },
    schedulePromotionExpiry: () => { calls.expiry += 1; },
    refreshAutoPromotion: () => { calls.promotions += 1; },
    scheduleAutoPromotion: () => {},
    saveSocialV2State: () => { calls.saveSocial += 1; },
    cfg: over.cfg ?? { socialV2: {} },
    socialV2: over.socialV2 ?? { conversations: new Map() },
    bumpModelSelectionEpoch: () => { calls.bump += 1; },
  });
  return { fn, logs, calls, maps, state };
}

await ok('热重载会重载配置、重验游标、重算促销与策略', () => {
  const { fn, calls, state, maps } = mkReload({});
  maps.cursors.set('private:1', 2);
  fn();
  assert.equal(calls.signature, 1);
  assert.equal(calls.revalidate, 1);
  assert.equal(calls.reconcile, 1);
  assert.equal(calls.promotions, 1);
  assert.equal(state.startedAt, 1, 'state 原样保留');
});

await ok('会话停在已不在新链的档 → 从缓存删掉、强制重选并 bump epoch', () => {
  const { fn, calls, maps, logs, state } = mkReload({});
  state.sessions = { 'private:1': 's1' };
  maps.cache.set('s1', { provider: 'old', model: 'gone' });
  maps.applied.add('s1');
  fn();
  assert.equal(maps.applied.has('s1'), false, '应用记录必须作废，下一条消息才会重选');
  assert.equal(calls.bump, 1, 'epoch 必须真的 +1（这是按值注入会静默失效的那一处）');
  assert.ok(logs.some((m) => /仍停在 old\/gone（已不在新链）/.test(m)));
});

await ok('会话档还在新链里 → 不动应用记录、不 bump', () => {
  const { fn, calls, maps, state } = mkReload({});
  state.sessions = { 'private:1': 's2' };
  maps.cache.set('s2', { provider: 'p', model: 'm' });
  maps.applied.add('s2');
  fn();
  assert.equal(maps.applied.has('s2'), true);
  assert.equal(calls.bump, 0);
});

await ok('对账出错也只记日志，后续步骤照跑', () => {
  const logs = [];
  const calls = { reconcile: 0 };
  const fn = createReloadConfigIntoMemory({
    modelChainCursor: new Map(),
    log: (m) => logs.push(m),
    sessionModelCache: new Map(),
    modelAppliedSessions: new Set(),
    seenForwardIds: new Set(),
    loadConfig: () => ({}),
    state: {},
    chainSignature: () => 's',
    revalidateChainCursors: () => {},
    resolveModelChain: () => [],
    reconcileSessionPolicies: () => { calls.reconcile += 1; throw new Error('策略坏了'); },
    schedulePromotionExpiry: () => {},
    refreshAutoPromotion: () => {},
    scheduleAutoPromotion: () => {},
    saveSocialV2State: () => {},
    cfg: { socialV2: {} },
    socialV2: {},
    bumpModelSelectionEpoch: () => {},
  });
  assert.doesNotThrow(() => fn());
  assert.equal(calls.reconcile, 1);
  assert.ok(logs.some((m) => /策略对账失败/.test(m)));
});

console.log(`\n✓ ${pass} 条断言全部通过`);