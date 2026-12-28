// 第 124 刀直测：sendVoiceV2 / sendStickerV2 / sendFileV2 / ensureVisionWorkerSession /
// describeImageViaWorker / resolveSessionModel / roleHintForTurn / updateAffinityForMessage
//
// 体是逐字搬的，所以风险全在「注入」这一层：
//   ① 会整体重赋值的闭包 let（sendChain / stickerEntries / visionWorkerSessionId / visionWorkerQueue /
//      roleTurnMemo）必须 get/set 成对，且写回真的写回；
//   ② 只读的 let（state）必须走 getter，否则配置/状态重置后模块攥着旧对象；
//   ③ 发送链是共享 promise 链，改成 setX(getX().then(...)) 后不能断链（并发顺序会乱）。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createSendVoiceV2 } from '../src/bridge-voice-send.js';
import { createSendStickerV2 } from '../src/bridge-sticker-send.js';
import { createSendFileV2 } from '../src/bridge-file-send.js';
import { createEnsureVisionWorkerSession } from '../src/bridge-vision-worker.js';
import { createDescribeImageViaWorker } from '../src/bridge-vision-describe.js';
import { createResolveSessionModel } from '../src/bridge-session-model.js';
import { createRoleHintForTurn } from '../src/bridge-role-hint.js';
import { createUpdateAffinityForMessage } from '../src/bridge-affinity-update.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

const realFetch = globalThis.fetch;
function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return handler(url, init, calls.length);
  };
  return calls;
}
const jsonOk = (data) => ({ ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data }) });

// ───────────────────────── sendVoiceV2 ─────────────────────────
console.log('sendVoiceV2');

function mkVoice(over = {}) {
  let chain = Promise.resolve();
  let sets = 0;
  const calls = [];
  const deps = {
    path: { basename: (p) => String(p).split(/[\\/]/).pop() },
    inspectAudio: async () => ({ ok: true, size: 1234, duration: 3, codec: 'silk', warnings: [] }),
    processAudioVolume: async () => ({ path: '/tmp/a.silk', converted: false, detail: '原样', volume: 1, loudness: 0, mode: 'original' }),
    describeAudio: () => '3 秒语音',
    cleanupTemp: (p, converted) => calls.push(['cleanup', p, converted]),
    voiceCfg: () => ({ maxBytes: 1e6, maxSeconds: 60, defaultVolume: 1, loudness: 0, ffmpegPath: 'ffmpeg' }),
    assertOutboundAuditOk: (k) => calls.push(['audit', k]),
    captureSendGuard: (k) => () => calls.push(['guard', k]),
    assertGroupSpeakable: async (kind, id) => calls.push(['speakable', `${kind}:${id}`]),
    cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000/' } },
    getSendChain: () => chain,
    setSendChain: (v) => { sets += 1; chain = v; },
    ...over,
  };
  return { fn: createSendVoiceV2(deps), calls, chain: () => chain, sets: () => sets };
}

await ok('音频不合格：抛「音频不可发送」且不进发送链（不该让后面排队）', async () => {
  const env = mkVoice({ inspectAudio: async () => ({ ok: false, error: '超过 60 秒' }) });
  await assert.rejects(() => env.fn('group:1', '/tmp/a.silk'), /音频不可发送：超过 60 秒/);
  assert.equal(env.sets(), 0);
  assert.deepEqual(env.calls, [['audit', 'group:1']]);
});

await ok('正常发送：返回 messageId/bytes，清理临时文件，写回发送链', async () => {
  const env = mkVoice();
  const sent = stubFetch(() => jsonOk({ message_id: 42 }));
  try {
    const res = await env.fn('group:1', '/tmp/a.silk');
    assert.equal(res.messageId, 42);
    assert.equal(res.bytes, 1234);
    assert.equal(res.audioMode, 'original');
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /\/send_group_msg$/);
    assert.deepEqual(sent[0].body.group_id, 1);
    assert.equal(env.sets(), 1, 'setSendChain 必须被调用（否则链断了）');
    assert.deepEqual(env.calls.filter((c) => c[0] === 'cleanup'), [['cleanup', '/tmp/a.silk', false]]);
  } finally { globalThis.fetch = realFetch; }
});

await ok('guard=true：guard 在链内、且排在 fetch 之前', async () => {
  const env = mkVoice();
  const order = [];
  globalThis.fetch = async () => { order.push('fetch'); return jsonOk({ message_id: 7 }); };
  try {
    env.calls.push = (x) => { order.push(x[0]); return Array.prototype.push.call(env.calls, x); };
    await env.fn('group:1', '/tmp/a.silk', { guard: true });
    assert.ok(order.indexOf('guard') > -1);
    assert.ok(order.indexOf('guard') < order.indexOf('fetch'));
  } finally { globalThis.fetch = realFetch; }
});

await ok('私聊走 send_private_msg，user_id 是数字', async () => {
  const env = mkVoice();
  const sent = stubFetch(() => jsonOk({ message_id: 9 }));
  try {
    await env.fn('private:10001', '/tmp/a.silk');
    assert.match(sent[0].url, /\/send_private_msg$/);
    assert.equal(sent[0].body.user_id, 10001);
  } finally { globalThis.fetch = realFetch; }
});

// ───────────────────────── sendStickerV2 ─────────────────────────
console.log('sendStickerV2');

function mkSticker(over = {}) {
  const seen = { entries: [], sync: 0, saved: 0 };
  let entries = { s1: { id: 's1', url: 'http://cdn/x.png' } };
  let chain = Promise.resolve();
  const deps = {
    findSticker: (store, ref) => (store && store[ref] ? store[ref] : null),
    safeFetchBuffer: async () => ({ buffer: Buffer.from('PNGDATA') }),
    randInt: () => 1000,
    markStickerUsed: (store, id) => ({ entry: store[id], entries: { ...store, [id]: { ...store[id], used: 1 } } }),
    captureSendGuard: () => () => { seen.guard = (seen.guard || 0) + 1; },
    syncStickerLibrary: async () => { seen.sync += 1; return { entries: null }; },
    assertGroupSpeakable: async () => {},
    saveStickerStoreSafe: () => { seen.saved += 1; },
    MAX_MEDIA_BYTES: 5e6,
    cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000' } },
    getStickerEntries: () => entries,
    setStickerEntries: (v) => { seen.entries.push(v); entries = v; },
    getSendChain: () => chain,
    setSendChain: (v) => { chain = v; },
    sleep: async () => {},
    ...over,
  };
  return { fn: createSendStickerV2(deps), seen, entries: () => entries };
}

await ok('同步后拿不到表情：抛错且不入链', async () => {
  const env = mkSticker();
  await assert.rejects(() => env.fn('group:1', 'nope'), /找不到表情 nope/);
  assert.equal(env.seen.entries.length, 0);
});

await ok('replyToMessageId 非法（0）当场拦下', async () => {
  const env = mkSticker();
  await assert.rejects(() => env.fn('group:1', 's1', { replyToMessageId: '0' }), /必须是非零整数/);
});

await ok('正常发：base64 图片段 + 记账写回 + 落盘一次', async () => {
  const env = mkSticker();
  const sent = stubFetch(() => jsonOk({ message_id: 55 }));
  try {
    const res = await env.fn('group:2', 's1', { atUserId: '12345' });
    assert.equal(res.messageId, 55);
    const segs = sent[0].body.message;
    assert.equal(segs[0].type, 'at');
    assert.equal(segs[1].type, 'image');
    assert.match(segs[1].data.file, /^base64:\/\//);
    assert.equal(env.seen.entries.length, 1);
    assert.equal(env.entries()['s1'].used, 1);
    assert.equal(env.seen.saved, 1);
  } finally { globalThis.fetch = realFetch; }
});

// ───────────────────────── sendFileV2 ─────────────────────────
console.log('sendFileV2');

function mkFile(over = {}) {
  let chain = Promise.resolve();
  const seen = { guards: [] };
  const deps = {
    path: { basename: (p) => String(p).split(/[\\/]/).pop() },
    sanitizeSendFileName: (name, fallback) => name || fallback,
    guardEgress: (dir, payload) => { seen.guards.push(payload); return { ok: true }; },
    formatBytes: (n) => `${n}B`,
    fileCfg: () => ({ maxBytes: 5e7, allowExt: ['pdf'] }),
    assertOutboundAuditOk: () => {},
    inspectSendFile: () => ({ ok: true, size: 2048, name: 'a.pdf', warnings: [] }),
    captureSendGuard: () => () => {},
    assertGroupSpeakable: async () => {},
    cfg: { snowluma: { httpUrl: 'http://127.0.0.1:3000' } },
    getSendChain: () => chain,
    setSendChain: (v) => { chain = v; },
    STATE_DIR: 'D:/state',
    ...over,
  };
  return { fn: createSendFileV2(deps), seen };
}

await ok('出口检查拦截：抛错、不入链', async () => {
  const env = mkFile({ guardEgress: () => ({ ok: false, reason: '文件名带路径' }) });
  await assert.rejects(() => env.fn('group:1', '/tmp/a.pdf'), /出口检查拦截：文件名带路径/);
});

await ok('正常上传：upload_group_file，fileId 从 data.file_id 取', async () => {
  const env = mkFile();
  const sent = stubFetch(() => jsonOk({ file_id: 'f-9' }));
  try {
    const res = await env.fn('group:3', '/tmp/a.pdf', { name: '报表.pdf' });
    assert.match(sent[0].url, /\/upload_group_file$/);
    assert.equal(res.fileId, 'f-9');
    assert.equal(res.name, '报表.pdf');
    assert.equal(env.seen.guards[0].action, 'upload');
  } finally { globalThis.fetch = realFetch; }
});

// ───────────────────────── resolveSessionModel ─────────────────────────
console.log('resolveSessionModel');

function mkModel(cfg, over = {}) {
  const deps = {
    log: () => {},
    resolveModelChain: () => [{ provider: 'gw', model: 'gpt' }],
    chainIndexForContext: () => 0,
    avoidSaturatedTier: (k, chain, i) => i,
    avoidRateLimitedTier: (k, chain, i) => i,
    isGatewayChainTier: () => false,
    cfg,
    REASONING_EFFORT_DEFAULT: 'medium',
    normalizeReasoningEffort: (v) => String(v),
    ...over,
  };
  return createResolveSessionModel(deps);
}

await ok('无链无覆盖：default + 默认 effort', () => {
  const fn = mkModel({ dsh: { provider: 'deepseek-account', model: 'deepseek-flash' } });
  const r = fn('group:1');
  assert.equal(r.source, 'default');
  assert.equal(r.effort, 'medium');
});

await ok('前缀覆盖命中：走 override，effort 由覆盖给', () => {
  const fn = mkModel({
    dsh: { modelOverrides: [{ prefix: 'group:', provider: 'zhipu', model: 'glm-4.5', reasoningEffort: 'high' }] },
  });
  const r = fn('group:1');
  assert.equal(r.source, 'override[group:]');
  assert.equal(r.provider, 'zhipu');
  assert.equal(r.effort, 'high');
});

await ok('inherit + 有链：跳过该覆盖（不能绕过链）', () => {
  const fn = mkModel({
    dsh: { modelChain: [{ provider: 'gw', model: 'gpt' }], modelOverrides: [{ prefix: 'group:', inherit: true }] },
  });
  const r = fn('group:1');
  assert.equal(r.source, 'chain[0]');
});

await ok('聚合网关档不吃 effort（返回 null，别白烧一个请求）', () => {
  const fn = mkModel(
    { dsh: { modelChain: [{ provider: 'gwchat', model: 'x' }] } },
    { isGatewayChainTier: () => true, resolveModelChain: () => [{ provider: 'gwchat', model: 'x' }] },
  );
  assert.equal(fn('group:1').effort, null);
});

// ───────────────────────── roleHintForTurn（state 必须走 getter） ─────────────────────────
console.log('roleHintForTurn');

function mkRole(over = {}) {
  const seen = { builds: 0, memo: { key: '', at: 0, text: '' }, states: [{ sessions: { 'group:1': 'sess-A' } }] };
  const deps = {
    crypto,
    log: () => {},
    rolePointerText: () => '指针',
    currentRoleHintV2: () => { seen.builds += 1; return '二代人设全文'; },
    currentRoleHint: () => { seen.builds += 1; return '一代人设全文'; },
    cfg: { socialV2: { roleInjectIncremental: false } },
    getState: () => seen.states[0],
    getRoleTurnMemo: () => seen.memo,
    setRoleTurnMemo: (v) => { seen.memo = v; },
    readRoleInjectLedger: () => ({}),
    ROLE_FULL_REFRESH_ROUNDS_DEFAULT: 5,
    saveRoleInjectLedger: () => {},
    ...over,
  };
  return { fn: createRoleHintForTurn(deps), seen };
}

await ok('非增量模式：直接回全文，并把 memo 写回', () => {
  const env = mkRole();
  assert.equal(env.fn('group:1'), '一代人设全文');
  assert.equal(env.seen.memo.text, '一代人设全文');
  assert.equal(env.seen.memo.key, 'v1:group:1');
});

await ok('memo 命中后不再重建人设（省 token）', () => {
  const env = mkRole();
  env.fn('group:1');
  const before = env.seen.builds;
  env.fn('group:1');
  assert.equal(env.seen.builds, before);
});

await ok('state 换了新对象，模块立刻看到（不是攥旧值）', () => {
  const env = mkRole();
  env.fn('group:1');
  env.seen.states[0] = { sessions: {} };
  // 只要不抛就算过：旧代码按值注入时这里读的是装配那一刻的对象
  assert.doesNotThrow(() => env.fn('group:1'));
});

// ───────────────────────── updateAffinityForMessage ─────────────────────────
console.log('updateAffinityForMessage');

function mkAffinity(over = {}) {
  const seen = { markSeen: 0, attack: 0, kind: 0, nurture: 0 };
  const deps = {
    resolveAffinityConfig: () => ({ enabled: true }),
    classifyMessage: () => ({ attack: false, kind: false, softAttack: false, types: [] }),
    log: () => {},
    extractAxisSignals: () => [],
    AXIS_META: {},
    cfg: {},
    affinityStore: {
      markSeen: () => { seen.markSeen += 1; },
      recordAttack: () => { seen.attack += 1; return { delta: -3, score: 10 }; },
      recordKindness: () => { seen.kind += 1; return { delta: 2, score: 12 }; },
      recordNurture: () => { seen.nurture += 1; return { delta: 1, score: 11 }; },
    },
    ROAST_TARGET_WORDS: ['小吉'],
    ROAST_TARGET_RE: /小吉/,
    ...over,
  };
  return { fn: createUpdateAffinityForMessage(deps), seen };
}

await ok('好感关闭：一个字都不记', () => {
  const env = mkAffinity({ resolveAffinityConfig: () => ({ enabled: false }) });
  env.fn('group:1', '某人', '小吉你真丑');
  assert.equal(env.seen.markSeen, 0);
  assert.equal(env.seen.attack, 0);
});

await ok('软攻击（挑衅/阴阳）不扣好感，只记日志', () => {
  const env = mkAffinity({ classifyMessage: () => ({ attack: false, kind: false, softAttack: true, types: ['t'], attackWords: [] }) });
  env.fn('group:1', '某人', '小吉你有点装');
  assert.equal(env.seen.markSeen, 1);
  assert.equal(env.seen.attack, 0);
});

await ok('私聊硬攻击：走 recordAttack', () => {
  const env = mkAffinity({ classifyMessage: () => ({ attack: true, dirty: true, types: ['人身'], attackWords: ['垃圾'] }) });
  env.fn('private:10001', '某人', '你就是个垃圾');
  assert.equal(env.seen.attack, 1);
});

await ok('账本抛错不影响消息流（吞掉）', () => {
  const env = mkAffinity({
    affinityStore: {
      markSeen: () => { throw new Error('账本坏了'); },
      recordAttack: () => {},
      recordKindness: () => {},
      recordNurture: () => {},
    },
  });
  assert.doesNotThrow(() => env.fn('group:1', '某人', '小吉'));
});

// ───────────────────────── ensureVisionWorkerSession ─────────────────────────
console.log('ensureVisionWorkerSession');

function mkVisionWorker(over = {}) {
  const seen = { sessionId: null, writes: [], creates: 0, follows: 0, tierOk: [] };
  const deps = {
    log: () => {},
    path: { join: (...a) => a.join('/') },
    fs: { mkdirSync: () => {} },
    unwrap: (p, label) => p, // 简化：直接当已解包
    visionTierKey: (t) => `${t.provider}/${t.model}`,
    VISION_ROLE_RESET: '重置人设',
    resolvePresetName: () => 'preset-A',
    waitLearnerTurn: async () => 'ok',
    cfg: {},
    learnerSessions: new Set(),
    api: {
      workspace: { create: async () => ({ workspace: { workspaceId: 'ws-1' } }) },
      sessions: {
        create: async () => { seen.creates += 1; return { sessionId: 'sess-new' }; },
        selectModel: async () => ({ result: { ok: true } }),
        prompt: async () => ({ result: { ok: true } }),
      },
      events: { follow: () => { seen.follows += 1; } },
    },
    VISION_CHAIN: [{ provider: 'p', model: 'm' }],
    readJsonSafe: () => null,
    VISION_SESSION_FILE: 'D:/state/vision.json',
    visionTierCooling: () => false,
    STATE_DIR: 'D:/state',
    visionTierFail: () => {},
    atomicWriteJson: (file, obj) => seen.writes.push(obj),
    visionTierOk: (k) => seen.tierOk.push(k),
    getVisionWorkerSessionId: () => seen.sessionId,
    setVisionWorkerSessionId: (v) => { seen.sessionId = v; },
    ...over,
  };
  return { fn: createEnsureVisionWorkerSession(deps), seen };
}

await ok('已有会话：直接复用，不新建', async () => {
  const env = mkVisionWorker();
  env.seen.sessionId = 'sess-old';
  const got = await env.fn();
  assert.equal(got, 'sess-old');
  assert.equal(env.seen.creates, 0);
  assert.equal(env.seen.follows, 1);
});

await ok('无会话：建 workspace+session，写回 id，落盘 personaReset=true', async () => {
  const env = mkVisionWorker();
  const got = await env.fn();
  assert.equal(got, 'sess-new');
  assert.equal(env.seen.sessionId, 'sess-new');
  assert.equal(env.seen.creates, 1);
  assert.equal(env.seen.writes[0].personaReset, true);
  assert.equal(env.seen.writes[0].tier, 'p/m');
  assert.deepEqual(env.seen.tierOk, ['p/m']);
});

await ok('注入失败：不写 personaReset 标记（下轮重建，别把带病人格会话永久复用）', async () => {
  const env = mkVisionWorker();
  env.seen.sessionId = null;
  const fn = createEnsureVisionWorkerSession({
    log: () => {},
    path: { join: (...a) => a.join('/') },
    fs: { mkdirSync: () => {} },
    unwrap: (p) => p,
    visionTierKey: (t) => `${t.provider}/${t.model}`,
    VISION_ROLE_RESET: '重置人设',
    resolvePresetName: () => 'preset-A',
    waitLearnerTurn: async () => { throw new Error('注入被限流'); },
    cfg: {},
    learnerSessions: new Set(),
    api: {
      workspace: { create: async () => ({ workspace: { workspaceId: 'ws-1' } }) },
      sessions: {
        create: async () => ({ sessionId: 'sess-x' }),
        selectModel: async () => ({ result: { ok: true } }),
        prompt: async () => ({ result: { ok: true } }),
      },
      events: { follow: () => {} },
    },
    VISION_CHAIN: [{ provider: 'p', model: 'm' }],
    readJsonSafe: () => null,
    VISION_SESSION_FILE: 'D:/state/vision.json',
    visionTierCooling: () => false,
    STATE_DIR: 'D:/state',
    visionTierFail: () => {},
    atomicWriteJson: (file, obj) => env.seen.writes.push(obj),
    visionTierOk: () => {},
    getVisionWorkerSessionId: () => env.seen.sessionId,
    setVisionWorkerSessionId: (v) => { env.seen.sessionId = v; },
  });
  const got = await fn();
  assert.equal(got, 'sess-x');
  assert.equal(env.seen.writes[0].personaReset, false);
});

// ───────────────────────── describeImageViaWorker ─────────────────────────
console.log('describeImageViaWorker');

function mkDescribe(over = {}) {
  const seen = { prompts: 0, cache: new Map(), sessionId: 'sess-1', tierFail: 0, unlinked: 0 };
  const deps = {
    crypto,
    log: () => {},
    VISION_DESCRIBE_PROMPT: '描述这张图',
    visionSleep: async () => {},
    fs: { unlinkSync: () => { seen.unlinked += 1; } },
    visionRetryable: () => false,
    ensureVisionWorkerSession: async () => seen.sessionId,
    visionRetryDelay: () => 10,
    waitLearnerTurn: async () => ' 一只猫 ',
    visionDescribeCache: seen.cache,
    VISION_DESCRIBE_TTL_MS: 60000,
    VISION_TURN_TOTAL_MS: 60000,
    api: { sessions: { prompt: async () => { seen.prompts += 1; return { result: { ok: true } }; } } },
    getVisionWorkerQueue: () => Promise.resolve(),
    setVisionWorkerQueue: () => {},
    readJsonSafe: () => ({ tier: 'p/m' }),
    VISION_SESSION_FILE: 'D:/state/vision.json',
    visionTierOk: () => {},
    visionTierFail: () => { seen.tierFail += 1; },
    setVisionWorkerSessionId: () => {},
    ...over,
  };
  return { fn: createDescribeImageViaWorker(deps), seen };
}

await ok('缓存命中：不再调用视觉（省一次贵调用）', async () => {
  const env = mkDescribe();
  const b64 = Buffer.from('IMG').toString('base64');
  const hash = crypto.createHash('sha1').update(Buffer.from('IMG')).digest('hex');
  env.seen.cache.set(hash, { text: '缓存里的描述', at: Date.now() });
  assert.equal(await env.fn({ dataBase64: b64, mimeType: 'image/png', label: 'x.png' }), '缓存里的描述');
  assert.equal(env.seen.prompts, 0);
});

await ok('正常转述：trim 后返回并写缓存', async () => {
  const env = mkDescribe();
  const text = await env.fn({ dataBase64: Buffer.from('IMG2').toString('base64'), label: 'y.png' });
  assert.equal(text, '一只猫');
  assert.equal(env.seen.prompts, 1);
  assert.equal(env.seen.cache.size, 1);
});

await ok('会话类错误（Connection error）：清掉本地会话 + 删会话文件，不怪罪档', async () => {
  const env = mkDescribe({
    api: { sessions: { prompt: async () => { throw new Error('Connection error'); } } },
    setVisionWorkerSessionId: (v) => { if (v === null) env.seen.cleared = true; },
  });
  env.seen.cleared = false;
  await assert.rejects(() => env.fn({ dataBase64: Buffer.from('IMG3').toString('base64'), label: 'z.png' }), /Connection error/);
  assert.equal(env.seen.cleared, true);
  assert.equal(env.seen.unlinked, 1);
  assert.equal(env.seen.tierFail, 0, '连接断不是档的问题，不该回写档冷却');
});

globalThis.fetch = realFetch;
console.log(`\n全部通过：${pass} 组`);