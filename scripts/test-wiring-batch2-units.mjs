// 第二批搬运工厂直测：build-context-output-line / chain-index-for-context / apply-healed-tokens / flush-summaries。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBuildContextOutputLine } from '../src/bridge-build-context-output-line.js';
import { createChainIndexForContext } from '../src/bridge-chain-index-for-context.js';
import { createApplyHealedTokens } from '../src/bridge-apply-healed-tokens.js';
import { createFlushSummaries } from '../src/bridge-flush-summaries.js';

const mkLog = () => { const lines = []; const f = (m) => lines.push(String(m)); f.lines = lines; return f; };

test('buildContextOutputLine：开关关/没消息/没正文返回空串，正常产出语境行，判定炸了也不影响发消息', () => {
  const logs = mkLog();
  const base = {
    resolveContextConfig: (cfg) => ({ enabled: cfg.enabled !== false }),
    detectEmotionEvents: () => [{ kind: 'anger' }],
    classifyMessage: () => ({ attack: true }),
    detectRoast: () => ({ playful: false }),
    pickRoastProbe: () => ({ attackCount: 3 }),
    detectContext: ({ attackCount }) => ({ kind: attackCount > 1 ? 'burst' : 'single', reason: `count=${attackCount}` }),
    buildContextLine: (kind) => `【语境】${kind}`,
    log: logs, cfg: { socialV2: { roast: { lookback: 8 } } }, social: { recentMessages: new Map() },
    ROAST_TARGET_WORDS: ['你'], ROAST_TARGET_RE: /她/,
  };
  const f = createBuildContextOutputLine(base);
  assert.equal(createBuildContextOutputLine({ ...base, resolveContextConfig: () => ({ enabled: false }) })('group:1', {}), '');
  assert.equal(f('group:1', {}), '', '没消息返回空串');
  assert.equal(f('private:1', { recentMessages: [{ isSelf: false, text: '' }] }), '', '没正文返回空串');
  const line = f('private:1', { recentMessages: [{ isSelf: false, sender: 'a', text: '你说话真难听' }] });
  assert.equal(line, '【语境】burst');
  assert.ok(logs.lines.some((l) => l.includes('[语境] private:1 burst')));
  // 社交媒体缓存里拿消息
  const social = { recentMessages: new Map([['group:2', [{ isSelf: false, sender: 'b', text: '你真厉害' }]]]) };
  assert.equal(createBuildContextOutputLine({ ...base, social })('group:2', {}), '【语境】burst');
  // buildContextLine 返回空 → 不注入
  assert.equal(createBuildContextOutputLine({ ...base, buildContextLine: () => '' })('private:1', { recentMessages: [{ isSelf: false, text: 'x' }] }), '');
  // 判定抛错 → 返回空串并记日志
  const threw = createBuildContextOutputLine({ ...base, detectContext: () => { throw new Error('boom'); } });
  assert.equal(threw('private:1', { recentMessages: [{ isSelf: false, text: 'x' }] }), '');
  assert.ok(logs.lines.some((l) => l.includes('判定失败')));
  // 群聊未点名 → directedAtSelf=false 也必须能跑
  const groupCtx = createBuildContextOutputLine({ ...base, detectContext: ({ directedAtSelf }) => ({ kind: directedAtSelf ? 'toSelf' : 'chatter', reason: '' }) });
  assert.equal(groupCtx('group:9', { recentMessages: [{ isSelf: false, sender: 'c', text: '今天天气不错' }] }), '【语境】chatter');
});

test('chainIndexForContext：装得下不动，装不下往后跳，全链都装不下取最大窗口，blocked 档跳过', () => {
  const logs = mkLog();
  const chain = [
    { provider: 'a', model: 'small' }, { provider: 'b', model: 'big' },
    { provider: 'c', model: 'noTool' }, { provider: 'd', model: 'blocked' },
  ];
  const windows = { 'a/small': 10_000, 'b/big': 200_000, 'c/noTool': 400_000, 'd/blocked': 500_000 };
  const cursor = new Map();
  let saves = 0;
  const mk = (over = {}) => createChainIndexForContext({
    modelChainCursor: cursor, log: logs, resolveModelChain: () => chain,
    modelChainIndexOf: () => 0, currentContextTokens: () => 0,
    chainPolicy: () => ({ contextPreferRatio: 0.5 }),
    modelWindowOf: (p, m) => windows[`${p}/${m}`] ?? 0,
    isTierBlocked: (t) => t === 'd/blocked',
    isChatNoToolTier: (p, m) => m === 'noTool',
    saveModelChainState: () => { saves += 1; },
    ...over,
  });
  const f = mk();
  assert.equal(f('k', 0), 0, '没有上下文 → 不动');
  assert.equal(f('k', 5_000), 0, '装得下 → 不动');
  // 需要 200K：a 只有 10K → 往后找 b/big(200K) 够
  assert.equal(f('k', 400_000), 1);
  assert.equal(cursor.get('k'), 1);
  assert.equal(saves, 1);
  assert.ok(logs.lines.some((l) => l.includes('选档直接跳到')));
  // 需要 300K：b 200K 不够，c 被 isChatNoToolTier 排除，d blocked → 全链都装不下 → 取最大可用（b 200K > a 10K）→ 1
  cursor.clear();
  assert.equal(f('k', 600_000), 1);
  // 没有任何更大窗口 → 保持 idx
  const f2 = mk({ modelWindowOf: () => 0 });
  assert.equal(f2('k', 999_999), 0, '没配窗口的档乐观沿用');
  // isTierBlocked 全真 → 保持 idx
  const f3 = mk({ isTierBlocked: () => true });
  assert.equal(f3('k', 400_000), 0);
  // ctxOverride 缺省走 currentContextTokens
  const f4 = mk({ currentContextTokens: () => 400_000 });
  assert.equal(f4('k'), 1);
});

test('applyHealedTokens：跟随端点时写回 config，跟随关闭时只自愈 token 不动 URL，写失败只记日志', async () => {
  const logs = mkLog();
  const bot = { accessToken: 'old', url: 'ws://old:3001', closed: [], connected: 0, close(c, r) { this.closed.push([c, r]); }, connect() { this.connected += 1; } };
  const cfg = { snowluma: { wsUrl: 'ws://cfg:3001', accessToken: 'oldHttp' } };
  const written = [];
  const mk = (over = {}) => createApplyHealedTokens({
    log: logs, resolveProvider: () => 'snowluma', path: { join: (...a) => a.join('/') },
    persistSnowLumaEndpoint: (file, data) => { written.push([file, data]); return { updated: true, changed: { accessToken: 1 } }; },
    cfg, bot, ROOT: 'D:/qq-bridge', ...over,
  });
  const r = { token: 'newHttp', wsToken: 'newWs', wsUrl: 'ws://new:4321', baseUrl: 'http://new', source: 'discover' };
  assert.equal(await mk()(r), true);
  assert.equal(bot.accessToken, 'newWs');
  assert.equal(bot.url, 'ws://new:4321');
  assert.equal(cfg.snowluma.accessToken, 'newHttp');
  assert.deepEqual(written[0][1], { accessToken: 'newHttp', wsUrl: 'ws://new:4321', httpUrl: 'http://new' });
  assert.equal(bot.closed.length, 1);
  assert.equal(bot.connected, 1);

  // followDiscoveredEndpoint=false：不写 URL、保留配置端点，但仍自愈 token
  const bot2 = { accessToken: 'old', url: 'ws://cfg:3001', close() {}, connect() {} };
  const cfg2 = { snowluma: { wsUrl: 'ws://cfg:3001', accessToken: 'oldHttp', followDiscoveredEndpoint: false } };
  const w2 = [];
  const f2 = mk({ bot: bot2, cfg: cfg2, persistSnowLumaEndpoint: (file, d) => { w2.push(d); return { updated: true, changed: {} }; } });
  await f2(r);
  assert.equal(bot2.url, 'ws://cfg:3001', '端点跟随关闭 → 不动 URL');
  assert.deepEqual(w2[0], { accessToken: 'newHttp' }, '只写回 token');
  assert.ok(logs.lines.some((l) => l.includes('忽略发现到的端点')));

  // token 没变 → wsChanged=false，不重连
  const bot3 = { accessToken: 'same', url: 'ws://new:4321', close() {}, connect() {} };
  const cfg3 = { snowluma: { wsUrl: 'ws://new:4321', accessToken: 'sameHttp' } };
  let conn3 = 0;
  const f3 = mk({ bot: { ...bot3, connect() { conn3 += 1; } }, cfg: cfg3, persistSnowLumaEndpoint: () => ({ updated: false, changed: {} }) });
  assert.equal(await f3({ token: 'sameHttp', wsToken: 'same', wsUrl: 'ws://new:4321', source: 'x' }), false);
  assert.equal(conn3, 0);

  // 写回失败只记日志，不影响返回
  const f4 = mk({ bot: { accessToken: 'o', url: 'ws://o:1', close() {}, connect() {} }, cfg: { snowluma: { wsUrl: 'ws://o:1', accessToken: 'o' } }, persistSnowLumaEndpoint: () => { throw new Error('disk full'); } });
  assert.equal(await f4(r), true);
  assert.ok(logs.lines.some((l) => l.includes('写回 config.json 失败')));

  // generic 提供商：完全不碰 snowluma 配置
  const cfg5 = { snowluma: { wsUrl: 'ws://cfg:3001', accessToken: 'x' } };
  const w5 = [];
  const f5 = mk({ cfg: cfg5, resolveProvider: () => 'generic', persistSnowLumaEndpoint: (f, d) => { w5.push(d); return { updated: true, changed: {} }; } });
  await f5({ token: 'tk', wsToken: 'tk', wsUrl: 'ws://z:1', source: 'g' });
  assert.equal(w5.length, 0, 'generic 不写回');
});

test('flushSummaries：空条目跳过，建会话失败跳过，投喂成功后清空并回收，失败回滚 silent', async () => {
  const logs = mkLog();
  const mkSocial = () => ({
    pendingSummaries: new Map([
      ['group:1', { items: [{ sender: 'a', text: 'hi', messageId: 'm1', media: [{ type: 'image' }] }] }],
      ['group:2', { items: [] }],
    ]),
    silentTurns: new Map(),
  });
  const mk = (over = {}) => createFlushSummaries({
    speakerLabelOf: (m) => m.sender,
    log: logs,
    pronounHintFor: () => '【人称】',
    mediaHintFor: (k, id, media) => (Array.isArray(media) && media.length ? ' [图]' : ''),
    roleHintForTurn: () => '【角色】',
    buildContextBlock: () => '最近对话正文',
    deliverPrompt: async () => ({ ok: true }),
    social: mkSocial(),
    ensureSession: async () => 'sid-1',
    ...over,
  });

  const social = mkSocial();
  const ok = mk({ social });
  await ok('missing-key');
  assert.equal(social.pendingSummaries.get('group:1').items.length, 1, '指定不存在的 key 不动有内容的条目');
  assert.equal(social.pendingSummaries.has('group:2'), false, '空条目在收尾时被回收');
  await ok();
  assert.equal(social.pendingSummaries.has('group:1'), false, '投喂成功后条目被回收');
  assert.equal(social.silentTurns.get('sid-1')?.length, 1, '投喂成功后 silent 标记留给投喂链路消费');
  assert.ok(logs.lines.some((l) => l.includes('已投喂群聊摘要')));

  // deliver 返回 not ok → 回滚 silent 并保留条目
  const social2 = mkSocial();
  const fail = mk({ social: social2, deliverPrompt: async () => ({ ok: false, error: 'busy' }) });
  await fail('group:1');
  assert.equal(social2.silentTurns.size, 0, '被拒后回滚 silent');
  assert.equal(social2.pendingSummaries.get('group:1').items.length, 1, '被拒时条目保留');

  // deliver 抛错 → 同样回滚
  const social3 = mkSocial();
  const boom = mk({ social: social3, deliverPrompt: async () => { throw new Error('net'); } });
  await boom('group:1');
  assert.equal(social3.silentTurns.size, 0);
  assert.ok(logs.lines.some((l) => l.includes('摘要投喂失败')));

  // 建会话失败 → 跳过该 key，不抛
  const social4 = mkSocial();
  const noSess = mk({ social: social4, ensureSession: async () => { throw new Error('no session'); } });
  await noSess();
  assert.ok(logs.lines.some((l) => l.includes('摘要投喂创建会话失败')));
  assert.equal(social4.pendingSummaries.get('group:1').items.length, 1);

  // 投喂过程中 silent 标记确实挂到 session 上
  const social5 = mkSocial();
  let seen = null;
  const watch = mk({ social: social5, deliverPrompt: async (k, text) => { seen = { text, silent: social5.silentTurns.get('sid-1')?.length }; return { ok: true }; } });
  await watch('group:1');
  assert.equal(seen.silent, 1, '投喂期间挂了一条 silent');
  assert.ok(seen.text.includes('【群聊摘要】') && seen.text.includes('【最近对话】'));
});