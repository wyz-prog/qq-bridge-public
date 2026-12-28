// 微型搬运工厂批量直测（第 10 批）：20 个单函数模块（含定时器与文件读写的桩驱动）。
import assert from 'node:assert/strict';
import nodePath from 'node:path';

import { createPruneReplyInfoCache } from '../src/bridge-prune-reply-info-cache.js';
import { createArmPendingWakeLease } from '../src/bridge-arm-pending-wake-lease.js';
import { createCompactionGuardCfg } from '../src/bridge-compaction-guard-cfg.js';
import { createResolveRefImageFromMessage } from '../src/bridge-resolve-ref-image-from-message.js';
import { createPluginProxyHealthSave } from '../src/bridge-plugin-proxy-health-save.js';
import { createFileBudgetCheck } from '../src/bridge-file-budget-check.js';
import { createProviderFullyUncallable } from '../src/bridge-provider-fully-uncallable.js';
import { createHandleToolAuthCommand } from '../src/bridge-handle-tool-auth-command.js';
import { createBuildMindLine } from '../src/bridge-build-mind-line.js';
import { createResolveMemeFile } from '../src/bridge-resolve-meme-file.js';
import { createBuildSoftForOwnerLine } from '../src/bridge-build-soft-for-owner-line.js';
import { createIsSafeLocalMediaPath } from '../src/bridge-is-safe-local-media-path.js';
import { createAppendFeedbackEntry } from '../src/bridge-append-feedback-entry.js';
import { createPersonHintFor } from '../src/bridge-person-hint-for.js';
import { createTextHintFor } from '../src/bridge-text-hint-for.js';
import { createSuggestQuietMsV2 } from '../src/bridge-suggest-quiet-ms-v2.js';
import { createReadModalVideoConfig } from '../src/bridge-read-modal-video-config.js';
import { createResolveVoicePathForOperator } from '../src/bridge-resolve-voice-path-for-operator.js';
import { createSaveGeneratedIndex } from '../src/bridge-save-generated-index.js';
import { createStartSnowlumaWatch } from '../src/bridge-start-snowluma-watch.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 定时器桩：不真的排期，只记回调和 id，避免测试进程被 setInterval 挂住。
const realTimers = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, clearTimeout: globalThis.clearTimeout };
let timerSeq = 0;
const timers = [];
const withTimers = (fn) => {
  timers.length = 0;
  globalThis.setTimeout = (cb, ms) => { timerSeq += 1; timers.push({ id: timerSeq, cb, ms, kind: 'timeout' }); return timerSeq; };
  globalThis.setInterval = (cb, ms) => { timerSeq += 1; timers.push({ id: timerSeq, cb, ms, kind: 'interval' }); return timerSeq; };
  globalThis.clearTimeout = (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
  try { fn(); } finally { Object.assign(globalThis, realTimers); }
};

// 1) pruneReplyInfoCache
{
  const c = new Map();
  const f = createPruneReplyInfoCache({ replyInfoCache: c, REPLY_INFO_TTL_MS: 1000 });
  for (let i = 0; i < 500; i += 1) c.set(`k${i}`, { ts: Date.now() });
  f();
  assert.equal(c.size, 500, '没超过 1000 条不动');
  for (let i = 0; i < 600; i += 1) c.set(`old${i}`, { ts: Date.now() - 9999 });
  f();
  assert.equal(c.has('old0'), false);
  assert.ok(c.size <= 1001);
  const big = new Map();
  for (let i = 0; i < 1005; i += 1) big.set(`b${i}`, { ts: Date.now() });
  createPruneReplyInfoCache({ replyInfoCache: big, REPLY_INFO_TTL_MS: 1000 })();
  assert.equal(big.has('b0'), false);
  assert.equal(big.size, 1004);
  ok('pruneReplyInfoCache：先清过期，仍超 1000 就删最旧一条');
}

// 2) armPendingWakeLease
{
  const dropped = [];
  const map = new Map();
  withTimers(() => {
    const f = createArmPendingWakeLease({ dropPendingWakeKey: (k) => dropped.push(k), pendingWakeLeaseTimers: map, TURN_BUSY_LEASE_MS: 60000 });
    f('g1');
    const first = map.get('g1');
    f('g1');
    assert.equal(timers.find((t) => t.id === first).cleared, true);
    assert.equal(map.get('g1') !== first, true);
    timers.filter((t) => !t.cleared).forEach((t) => t.cb());
    assert.deepEqual(dropped, ['g1']);
    assert.equal(map.has('g1'), false);
  });
  ok('armPendingWakeLease：重复布防先清旧定时器，到点丢弃并清表');
}

// 3) compactionGuardCfg
{
  const D = { ratio: 0.8, minContext: 1000, minIntervalMs: 5000, enabled: true };
  const mk = (raw) => createCompactionGuardCfg({ cfg: { compactionGuard: raw }, COMPACTION_GUARD_DEFAULTS: D })();
  assert.deepEqual(mk(undefined), { enabled: true, ratio: 0.8, ratioPrivate: 0.8, minContext: 1000, minIntervalMs: 5000, includePrivate: false });
  const loose = mk({ enabled: false, ratio: 5, minContext: -1, minIntervalMs: 0, includePrivate: true });
  assert.equal(loose.enabled, false);
  assert.equal(loose.ratio, 1.6);
  assert.equal(loose.minContext, 1000);
  assert.equal(loose.minIntervalMs, 5000);
  assert.equal(loose.includePrivate, true);
  assert.equal(mk({ ratio: 0.1 }).ratio, 0.5);
  // 非法/缺省 ratioPrivate 一律回落 ratio，不能落成 NaN（下游算阈值 NaN 比较恒 false）
  assert.equal(mk({ ratioPrivate: 'abc' }).ratioPrivate, 0.8);
  assert.equal(mk({ ratioPrivate: 0 }).ratioPrivate, 0.8);
  assert.equal(mk({ ratioPrivate: -1 }).ratioPrivate, 0.8);
  assert.equal(mk({ ratioPrivate: null }).ratioPrivate, 0.8);
  assert.equal(mk({ ratioPrivate: 1.2 }).ratioPrivate, 1.2);
  assert.equal(createCompactionGuardCfg({ cfg: { compactionGuard: 'x' }, COMPACTION_GUARD_DEFAULTS: D })().ratio, 0.8);
  ok('compactionGuardCfg：ratio 夹在 0.5~1.6，非法数字回落默认，非对象配置当空');
}

// 4) resolveRefImageFromMessage
{
  const f = createResolveRefImageFromMessage({
    getSocialV2State: (key) => ({
      recentMessages: key === 'g1' ? [
        { seq: 7, media: [{ kind: 'video' }] },
        { messageId: 'm8', media: [{ kind: 'image', url: 'u' }] },
      ] : [],
    }),
    fetchOneBotImage: async (media) => (media.url === 'u' ? { buffer: Buffer.from('x') } : {}),
  });
  const img = await f('g1', 'm8');
  assert.ok(img.buffer);
  await assert.rejects(() => f('g1', 'nope'), /找不到参考图所在的消息/);
  await assert.rejects(() => f('g1', 7), /没有可作参考的图片/);
  const bad = createResolveRefImageFromMessage({ getSocialV2State: () => ({ recentMessages: [{ seq: 1, media: [{ kind: 'image' }] }] }), fetchOneBotImage: async () => ({}) });
  await assert.rejects(() => bad('g1', '1'), /无法安全获取该图片的字节/);
  ok('resolveRefImageFromMessage：seq/messageId 双键查找，非图或取不到字节都明确拒绝');
}

// 5) pluginProxyHealthSave
{
  const calls = [];
  const f = createPluginProxyHealthSave({
    fs: { mkdirSync: (d, o) => calls.push(['mkdir', d, o]), writeFileSync: (p, s) => calls.push(['write', p, s]) },
    log: () => { throw new Error('不该失败'); },
    PLUGIN_PROXY_HEALTH_FILE: '/s/h.json',
    pluginProxyHealth: { a: 1 },
    STATE_DIR: '/s',
  });
  f();
  assert.deepEqual(calls[0], ['mkdir', '/s', { recursive: true }]);
  assert.deepEqual(JSON.parse(calls[1][2]), { a: 1 });
  const logs = [];
  createPluginProxyHealthSave({ fs: { mkdirSync: () => {}, writeFileSync: () => { throw new Error('ENOSPC'); } }, log: (m) => logs.push(m), PLUGIN_PROXY_HEALTH_FILE: '/x', pluginProxyHealth: {}, STATE_DIR: '/s' })();
  assert.match(logs[0], /健康标记落盘失败：ENOSPC/);
  ok('pluginProxyHealthSave：先建目录再落盘，失败只留日志');
}

// 6) fileBudgetCheck
{
  const m = new Map();
  const f = createFileBudgetCheck({ fileSendTimes: m });
  const now = Date.now();
  m.set('g', [now - 1000, now - 2000]);
  assert.doesNotThrow(() => f('g', { maxPerMinute: 3, maxPerHour: 10 }));
  assert.throws(() => f('g', { maxPerMinute: 2, maxPerHour: 10 }), /每分钟最多 2 个/);
  m.set('h', Array.from({ length: 5 }, (_, i) => now - 60000 * (i + 1)));
  assert.throws(() => f('h', { maxPerMinute: 0, maxPerHour: 5 }), /每小时最多 5 个/);
  assert.doesNotThrow(() => f('h', { maxPerMinute: 0, maxPerHour: 0 }));
  ok('fileBudgetCheck：0 表示不限，分钟/小时两道闸分别拦');
}

// 7) providerFullyUncallable
{
  const mk = (bad, chain) => createProviderFullyUncallable({ cfg: { dsh: { modelChainPolicy: { rotationGuard: { uncallableTiers: bad } }, privateChain: chain } } });
  assert.equal(mk([], [])( 'p'), false);
  assert.equal(mk(['p/m'], [{ provider: 'p', model: 'm' }])('p'), true);
  assert.equal(mk(['p/m'], [{ provider: 'p', model: 'm' }, { provider: 'p', model: 'm2' }])('p'), false);
  assert.equal(mk(['p/m'], [{ provider: 'q', model: 'm' }])('p'), false);
  ok('providerFullyUncallable：只有该厂在用的档全在名单里才算整厂不可用');
}

// 8) handleToolAuthCommand
{
  const issued = [];
  const sent = [];
  const f = createHandleToolAuthCommand({ issueToolToken: (...a) => issued.push(a), sendToQQ: async (...a) => sent.push(a) });
  assert.equal(f('授权 a', 'g', false), false);
  assert.equal(f('随便说', 'g', true), false);
  assert.equal(f('授权 qq_send 5 分钟', 'g', true), true);
  assert.deepEqual(issued[0], ['qq_send', 5 * 60_000, 'g']);
  assert.equal(f('授权 qq_send 2 小时', 'g', true), true);
  assert.deepEqual(issued[1], ['qq_send', 2 * 3600_000, 'g']);
  assert.equal(f('允许 x', 'g', true), true);
  assert.deepEqual(issued[2], ['x', 10 * 60_000, 'g']);
  assert.equal(f('授权 y 999 分钟', 'g', true), true);
  assert.equal(issued[3][1], 120 * 60_000);
  ok('handleToolAuthCommand：只有老大能授权，分钟/小时换算，上限 120');
}

// 9) buildMindLine
{
  const logs = [];
  const mk = (mcfg, store) => createBuildMindLine({ resolveMindConfig: () => mcfg, log: (m) => logs.push(m), cfg: {}, mindStore: store });
  assert.equal(mk({ enabled: false, includeInPrompt: true }, { buildLine: () => 'x' })('k', 'bootstrap'), '');
  assert.equal(mk({ enabled: true, includeInPrompt: false }, { buildLine: () => 'x' })('k', 'bootstrap'), '');
  const lines = [];
  assert.equal(mk({ enabled: true, includeInPrompt: true }, { buildLine: (k, o) => { lines.push([k, o.full]); return '心念'; } })('g1', 'bootstrap'), '心念');
  assert.deepEqual(lines[0], ['g1', true]);
  assert.equal(mk({ enabled: true, includeInPrompt: true }, { buildLine: () => { throw new Error('store 炸了'); } })('g1', 'x'), '');
  assert.match(logs[0], /提示词生成失败：store 炸了/);
  ok('buildMindLine：两个开关都要开才注入，出错只留日志');
}

// 10) resolveMemeFile
{
  // 源码用 path.sep 判越界，Windows 上必须用反斜杠路径，否则断言会假绿。
  const R = (...p) => nodePath.join('C:\\', ...p);
  const ROOT = R('meme');
  const mk = (rootReal, real, isFile = true) => createResolveMemeFile({
    path: nodePath,
    fs: { realpathSync: { native: () => { if (real === 'throw') throw new Error('ENOENT'); return real; } }, statSync: () => ({ isFile: () => isFile }) },
    getMemeRootReal: () => rootReal,
    ROOT,
  });
  assert.equal(mk(null, R('meme','a.png'))('a.png'), null);
  assert.equal(mk(ROOT, 'throw')('a.png'), null);
  assert.equal(mk(ROOT, R('other','passwd'))('a.png'), null);
  assert.equal(mk(ROOT, R('meme','sub','a.png'), false)('sub/a.png'), null);
  assert.equal(mk(ROOT, R('meme','sub','a.png'))('sub/a.png'), R('meme','sub','a.png'));
  ok('resolveMemeFile：realpath 后必须落在表情包根目录内且是文件');
}

// 11) buildSoftForOwnerLine
{
  const logs = [];
  const mk = (ownerQQ, key, st) => createBuildSoftForOwnerLine({ log: (m) => logs.push(m), cfg: { ownerQQ } })(key, st);
  assert.equal(mk('', 'private:1', {}), '');
  assert.equal(mk('10001', 'group:1', {}), '');
  assert.equal(mk('10001', 'private:10001', {}), '');
  assert.equal(mk('10001', 'private:10001', { recentMessages: [{ isSelf: true, time: Date.now() }] }), '');
  assert.equal(mk('10001', 'private:10001', { recentMessages: [{ isSelf: false, time: Date.now() - 60 * 60_000 }] }), undefined);
  const text = mk('10001', 'private:10001', { recentMessages: [{ isSelf: true, time: Date.now() }, { isSelf: false, time: Date.now() }] });
  assert.match(text, /【跟老大有分歧时】/);
  assert.match(logs.at(-1), /对管理员启用冲突提示/);
  ok('buildSoftForOwnerLine：只在私聊老大且半小时内互动过才注入软化提示');
}

// 12) isSafeLocalMediaPath
{
  const H = nodePath.join('/srv/\', 'snow', 'home');
  const IN = nodePath.join(H, 'a.png');
  const OUT = nodePath.join('/srv/\', 'other', 'p');
  const realmap = { [IN]: IN, [H]: H, [OUT]: OUT };
  const mk = (homeDir) => createIsSafeLocalMediaPath({
    fs: { realpathSync: (p) => { if (!(p in realmap)) throw new Error('ENOENT'); return realmap[p]; } },
    path: nodePath,
    cfg: { snowluma: { homeDir } },
  });
  assert.equal(mk(null)(IN), false);
  assert.equal(mk(H)(H), true);
  assert.equal(mk(H)(IN), true);
  assert.equal(mk(H)(OUT), false);
  assert.equal(mk(H)(nodePath.join('/srv/\', 'nope')), false);
  ok('isSafeLocalMediaPath：realpath 必须落在 snowluma homeDir 内');
}

// 13) appendFeedbackEntry
{
  let written = null;
  const list = [];
  for (let i = 0; i < 505; i += 1) list.push({ i });
  const f = createAppendFeedbackEntry({
    readFeedbackEntries: () => list.slice(),
    redactSensitiveText: (s) => s.replace(/sk-\w+/g, '***'),
    atomicWriteJson: (p, v) => { written = [p, v]; },
    FEEDBACK_FILE: '/f.json',
  });
  f({ message: 'key sk-abc123 坏了' });
  assert.equal(written[0], '/f.json');
  assert.equal(written[1].length, 500);
  assert.match(written[1].at(-1).message, /\*\*\*/);
  f({ note: '没 message 字段' });
  assert.equal(written[1].at(-1).message, undefined);
  ok('appendFeedbackEntry：message 脱敏后追加，超 500 条只留最新');
}

// 14) personHintFor
{
  const logs = [];
  const mk = (enabled, buf, mod) => createPersonHintFor({ logThrottled: (...a) => logs.push(a), PERSON_DETECT_ENABLED: enabled, personDetectMod: mod })(buf);
  assert.equal(await mk(false, Buffer.from('x'), {}), '');
  assert.equal(await mk(true, Buffer.alloc(0), {}), '');
  const good = await mk(true, Buffer.from('x'), { detectPersons: async () => ({ n: 2 }), formatPersonHint: (r) => `人:${r.n}` });
  assert.equal(good, '人:2');
  const bad = await mk(true, Buffer.from('x'), { detectPersons: async () => { throw new Error('模型没装'); } });
  assert.equal(bad, '');
  assert.match(String(logs.at(-1)[2]), /人物检测旁注跳过：模型没装/);
  ok('personHintFor：开关关/无字节直接跳，检测炸了只留限流日志');
}

// 15) textHintFor
{
  const logs = [];
  const mk = (enabled, buf, mod) => createTextHintFor({ logThrottled: (...a) => logs.push(a), OCR_ENABLED: enabled, ocrMod: mod })(buf);
  assert.equal(await mk(false, Buffer.from('x'), {}), '');
  assert.equal(await mk(true, null, {}), '');
  assert.equal(await mk(true, Buffer.from('x'), { recognizeText: async () => ({ t: '你好' }), formatTextHint: (r) => r.t }), '你好');
  assert.equal(await mk(true, Buffer.from('x'), { recognizeText: async () => { throw new Error('ocr 挂了'); } }), '');
  assert.match(String(logs.at(-1)[2]), /本地OCR跳过：ocr 挂了/);
  ok('textHintFor：OCR 开关与容错同口径');
}

// 16) suggestQuietMsV2
{
  const f = createSuggestQuietMsV2({ looksLikeUnfinished: (t) => t.endsWith('...'), cfg: {} });
  assert.equal(f(null), 8000);
  assert.equal(f({ recentMessages: [] }), 8000);
  assert.equal(f({ recentMessages: [{ isSelf: true }] }), 8000);
  assert.equal(f({ recentMessages: [{ isSelf: false, text: '我想说...' }] }), 12000);
  const burst = { recentMessages: Array.from({ length: 3 }, () => ({ isSelf: false, text: '嗯', time: Date.now() })) };
  assert.equal(f(burst), 12000);
  assert.equal(createSuggestQuietMsV2({ looksLikeUnfinished: () => false, cfg: { socialV2: { wait: { defaultQuietMs: 3000 } } } })(null), 3000);
  ok('suggestQuietMsV2：话没说完或连发 ≥3 条 → 等 12 秒');
}

// 17) readModalVideoConfig
{
  const mk = (fs) => createReadModalVideoConfig({ fs, log: (m) => logs.push(m), MODAL_VIDEO_STATE: '/m.json' });
  const logs = [];
  assert.equal(mk({ existsSync: () => false })(), null);
  assert.equal(mk({ existsSync: () => true, readFileSync: () => '\uFEFF{"endpoint":"https://x"}' })().endpoint, 'https://x');
  assert.equal(mk({ existsSync: () => true, readFileSync: () => '{"endpoint":"ftp://x"}' })(), null);
  assert.equal(mk({ existsSync: () => true, readFileSync: () => '{bad' })(), null);
  assert.match(logs[0], /modal-video\.json 读不出来/);
  ok('readModalVideoConfig：去 BOM，端点必须是 http(s)，坏文件只留日志');
}

// 18) resolveVoicePathForOperator
{
  const f = createResolveVoicePathForOperator({
    resolveAudioSource: (raw) => (raw === 'ok.wav' ? { path: '/v/ok.wav', via: 'dir' } : { candidates: [{ path: '/v/类似.wav' }] }),
    path: nodePath,
    voiceCfg: () => ({ dir: '/v' }),
  });
  assert.throws(() => f('  '), /缺少音频路径/);
  assert.throws(() => f('base64://abc'), /只接受本地文件/);
  assert.throws(() => f('data:audio/wav;base64,xx'), /只接受本地文件/);
  assert.throws(() => f('http://x/a.wav'), /只接受本地文件/);
  assert.deepEqual(f('ok.wav'), { path: '/v/ok.wav', via: 'dir', resolvedFrom: 'ok.wav' });
  assert.throws(() => f('miss.wav'), /语音库近似匹配：类似\.wav/);
  ok('resolveVoicePathForOperator：只收本地路径，找不到给出近似候选');
}

// 19) saveGeneratedIndex
{
  let written = null;
  const store = new Map([['id1', { key: 'g', file: '/f.png', prompt: '猫', createdAt: 1, extra: '丢弃' }]]);
  createSaveGeneratedIndex({ fs: { writeFileSync: (p, s) => { written = [p, JSON.parse(s)]; } }, log: () => {}, generatedImageStore: store, GENERATED_INDEX_FILE: '/idx.json' })();
  assert.deepEqual(written[1], { id1: { key: 'g', file: '/f.png', prompt: '猫', createdAt: 1 } });
  const logs = [];
  createSaveGeneratedIndex({ fs: { writeFileSync: () => { throw new Error('EACCES'); } }, log: (m) => logs.push(m), generatedImageStore: store, GENERATED_INDEX_FILE: '/x' })();
  assert.match(logs[0], /生成图索引写入失败：EACCES/);
  ok('saveGeneratedIndex：只落四个字段，写失败不炸');
}

// 20) startSnowlumaWatch
{
  let started = false;
  const polls = [];
  withTimers(() => {
    const f = createStartSnowlumaWatch({
      pollSnowlumaStatus: async () => { polls.push(1); },
      reportSnowlumaHealth: () => {},
      getSnowlumaWatchStarted: () => started,
      setSnowlumaWatchStarted: (v) => { started = v; },
      SNOWLUMA_STATUS_POLL_MS: 60000,
    });
    f();
    assert.equal(started, true);
    assert.equal(timers.length, 3);
    assert.equal(timers[0].ms, 5000);
    assert.equal(timers[1].kind, 'interval');
    assert.equal(timers[1].ms, 60000);
    assert.equal(timers[2].ms, 30000);
    f();
    assert.equal(timers.length, 3, '已经启过就不再排一轮');
  });
  ok('startSnowlumaWatch：首次延迟 5 秒 + 两条常驻心跳，重复调用不重复起');
}

console.log(`\n${n} 条全绿`);
assert.ok(n >= 20);