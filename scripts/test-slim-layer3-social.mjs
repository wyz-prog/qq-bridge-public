// 精简批次 B-3 判据：视频/社交域 2 函数外移到 createSocialMediaDomain 工厂
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = join(root, 'src');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}

const mod = await import(pathToFileURL(join(src, 'social/social-media-domain.js')).href);
const bridge = readFileSync(join(src, 'bridge.js'), 'utf8');

ok('F1 导出 createSocialMediaDomain', () => assert.equal(typeof mod.createSocialMediaDomain, 'function'));

function depsOf(overrides = {}) {
  const calls = { save: 0, note: 0, index: 0, slides: 0, mark: 0, logs: [] };
  const state = {
    recentMessages: [], messages: [], unread: [], pendingWakeReasons: [],
    modelSeenSeqs: [], profile: {}, activeTopics: [], pendingThoughts: [],
  };
  const deps = {
    GENERATED_IMAGE_MAX_BYTES: 1024, STATE_DIR: 'D:/tmp-state',
    VIDEO_GEN: { enabled: true, engine: 'slideshow', queueWaitMs: 1000, model: 'test' },
    ensureGeneratedIndexLoaded: () => { calls.index++; },
    fs: { existsSync: () => false, readFileSync: () => '{}', writeFileSync: () => {}, mkdirSync: () => {} },
    generateSlideshowGifV2: async ({ key }) => { calls.slides++; return { ok: true, key }; },
    generatedImageStore: new Map(), loadAgnesAccounts: () => [],
    log: (...a) => calls.logs.push(a.join(' ')),
    modelMediaLimits: {}, path: { join: (...p) => p.join('/') },
    pruneGeneratedImages: () => {}, saveGeneratedIndex: () => {},
    sleep: async () => {}, transcodeVideoToGif: async () => ({}),
    videoGenPending: new Map(), videoGenTimes: new Map(),
    affinityStore: { observe: () => {} }, buildModulatedLine: () => '',
    cfg: { socialV2: { context: {}, dayArchive: { enabled: true } } },
    circleOf: () => '朋友', detectIntent: () => ({ tag: '' }), detectTone: () => ({ tag: '' }),
    getSocialV2State: () => state, isOwnerPrivateKey: () => false, isSystemNotice: () => false,
    lastMarkUsedAt: 0, markLaterUsed: () => { calls.mark++; }, noteDayMessage: () => { calls.note++; },
    peerEmotionState: { observe: () => {}, buildResidualLine: () => '' },
    peopleEmotion: { observe: () => {} }, readEmotion: () => null,
    resolveAffinityConfig: () => ({}), resolveAim: () => '',
    sanitizeForwardId: (s) => String(s || ''), sanitizeMediaSummary: (s) => String(s || '').slice(0, 60),
    saveSocialV2State: () => { calls.save++; }, seenForwardIds: new Map(),
    selfDisplayName: '小吉', selfNickname: 'deepseek',
    truncateText: (s, n) => String(s ?? '').slice(0, n), truncateTextTail: (s, n) => String(s ?? '').slice(0, n),
    ...overrides,
  };
  return { deps, calls, state };
}

console.log('--- generateVideoGifV2 ---');
await okAsync('V1 关闭开关抛明确错误', async () => {
  const b = depsOf({ VIDEO_GEN: { enabled: false } });
  const m = mod.createSocialMediaDomain(b.deps);
  await assert.rejects(() => m.generateVideoGifV2({ key: 'private:1', prompt: '画一只猫' }), /配置里关闭/);
  assert.equal(b.calls.index, 1);
});
await okAsync('V2 slideshow 引擎产出并释放在飞计数', async () => {
  const b = depsOf();
  const m = mod.createSocialMediaDomain(b.deps);
  const r = await m.generateVideoGifV2({ key: 'private:1', prompt: '画一只猫' });
  assert.equal(r.ok, true);
  assert.equal(b.calls.slides, 1);
  assert.equal(b.deps.videoGenPending.get('private:1'), undefined);
});
await okAsync('V3 空 prompt 直接抛错不占额度', async () => {
  const b = depsOf();
  const m = mod.createSocialMediaDomain(b.deps);
  await assert.rejects(() => m.generateVideoGifV2({ key: 'private:1', prompt: '' }), /prompt 不能为空/);
  assert.equal(b.deps.videoGenPending.size, 0);
});

console.log('--- appendSocialV2Message ---');
await okAsync('A1 落状态 + 日档调用 + 转发 id 记账', async () => {
  const b = depsOf();
  const m = mod.createSocialMediaDomain(b.deps);
  m.appendSocialV2Message('private:1', '对方', '你好', '你好', false, false, 'm1', [], null, ['fwd-1']);
  assert.equal(b.calls.save, 1);
  assert.equal(b.calls.note, 1);
  assert.equal(b.calls.mark, 1, '可变依赖 lastMarkUsedAt 必须可赋值，否则 markLaterUsed 被静默吞掉');
  assert.equal(b.deps.seenForwardIds.get('private:1').has('fwd-1'), true);
  assert.equal(b.state.recentMessages.length, 1);
});
await okAsync('A2 关掉日档就不写', async () => {
  const b = depsOf({ cfg: { socialV2: { context: {}, dayArchive: { enabled: false } } } });
  const m = mod.createSocialMediaDomain(b.deps);
  m.appendSocialV2Message('private:2', '对方', '你好', '你好', false, false, 'm2');
  assert.equal(b.calls.note, 0);
});

console.log('--- 接入点 ---');
ok('I1 引入 createSocialMediaDomain', () => assert.match(bridge, /import \{ createSocialMediaDomain \} from '\.\/social-media-domain\.js'/));
ok('I2 两处薄包装保留原名', () => {
  for (const fn of ['generateVideoGifV2', 'appendSocialV2Message']) {
    const delegate = bridge.split('\n').find((l) => l.includes(`getSocialMediaDomain().${fn}(`));
    assert.ok(delegate, `${fn} 未委托给工厂`);
    assert.ok(/^\s*return\s/.test(delegate), `${fn} 委托不是一行 return`);
    assert.equal([...bridge.matchAll(new RegExp(`function ${fn}\\([^)]*\\)\\s*\\{`, 'g'))].length, 1);
  }
});
ok('I3 惰性工厂装配块存在', () => {
  assert.match(bridge, /let __socialMediaDomain = null;/);
  assert.match(bridge, /function getSocialMediaDomain\(\)/);
});
ok('I4 实现逐字节指纹（内容保真）', () => {
  const text = readFileSync(join(src, 'social/social-media-domain.js'), 'utf8');
  // 2026-12-27 指纹重算：#206 场所判据收口，appendSocialV2Message 的群聊身份尾号判断
  // 迁到 venueOf(key).isGroup，分支语义等价；指纹按新实现重新钉一次（改实现就要在这里显式换值）。
  assert.equal(createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex'), '816992fbd0763a74c7f1e5ccd36e546b1079f710234533b3d9735df52c8102e0');
});

console.log(`\nRESULT ${pass}/${pass + fail} PASS`);
if (fail) process.exit(1);
