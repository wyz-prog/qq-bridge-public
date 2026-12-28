// 第 102~106 刀直测：probeQoderOnce / buildMemeContext / normalizeHistoryMessage / pickStudySeed / pickUpgradeTarget
import assert from 'node:assert/strict';
import { createProbeQoderOnce } from '../src/bridge-qoder-probe.js';
import { createBuildMemeContext } from '../src/bridge-meme-context.js';
import { createNormalizeHistoryMessage } from '../src/bridge-history-normalize.js';
import { createPickStudySeed } from '../src/bridge-study-seed.js';
import { createPickUpgradeTarget } from '../src/bridge-upgrade-target.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

console.log('probeQoderOnce');

function mkQoder(over = {}) {
  return createProbeQoderOnce({
    readQoderJson: () => over.json ?? { accounts: [{ pat: 'pt-abc' }] },
    qoderLocalCheckin: () => (over.local === undefined ? null : over.local),
  });
}
function stubFetch(handler) {
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, opts) => handler(String(url), opts);
  return () => { globalThis.fetch = prev; };
}

await ok('PAT 换 token → usage 取到总额与余额，标 balanceLive', async () => {
  const restore = stubFetch((url) => {
    if (url.includes('exchange')) return { status: 200, text: async () => JSON.stringify({ token: 'jt-1' }) };
    return { status: 200, text: async () => JSON.stringify({ qoderUsage: { userQuota: { remaining: 120, total: 300 }, addOnQuota: { remaining: 20, total: 200 }, refreshAt: 1767225600000 } }) };
  });
  try {
    const r = await mkQoder({}).call(null);
    assert.equal(r.kind, 'ok');
    assert.equal(r.balance, 140);
    assert.equal(r.balanceTotal, 500);
    assert.equal(r.balanceLive, true);
    assert.match(r.detail, /套餐 120\/300 \+ 加油包 20\/200/);
    assert.ok(r.balanceExpireAt);
  } finally { restore(); }
});

await ok('余额为 0 时 kind=quota，仍带明细', async () => {
  const restore = stubFetch((url) => {
    if (url.includes('exchange')) return { status: 200, text: async () => JSON.stringify({ token: 'jt-1' }) };
    return { status: 200, text: async () => JSON.stringify({ qoderUsage: { userQuota: { remaining: 0, total: 300 } } }) };
  });
  try {
    const r = await mkQoder({}).call(null);
    assert.equal(r.kind, 'quota');
    assert.equal(r.balance, 0);
  } finally { restore(); }
});

await ok('上游炸了 → 走本地签到兜底，detail 说明「上游未取到」', async () => {
  const restore = stubFetch(() => { throw new Error('ECONNRESET'); });
  try {
    const r = await mkQoder({ local: { total: 88, nearest: Date.now() + 86400000 } }).call(null);
    assert.equal(r.kind, 'ok');
    assert.match(r.detail, /签到积分 88（上游未取到，.*到期）/);
  } finally { restore(); }
});

await ok('上游炸 + 本地也没有 → skip', async () => {
  const restore = stubFetch(() => { throw new Error('boom'); });
  try {
    const r = await mkQoder({ local: null }).call(null);
    assert.equal(r.kind, 'skip');
  } finally { restore(); }
});

await ok('没有 pt- 开头的 PAT 时根本不发请求', async () => {
  let called = 0;
  const restore = stubFetch(() => { called += 1; return { status: 200, text: async () => '{}' }; });
  try {
    await mkQoder({ json: { accounts: [{ pat: 'xx' }] }, local: { total: 0, nearest: 0 } }).call(null);
    assert.equal(called, 0);
  } finally { restore(); }
});

console.log('buildMemeContext');

function mkMeme(over = {}) {
  const logs = [];
  return {
    logs,
    fn: createBuildMemeContext({
      buildMemeTasteContext: (stats, taste) => `[审美]${stats?.n ?? 0}`,
      log: (m) => logs.push(m),
      memeEnabled: () => over.enabled !== false,
      loadMemeIndex: () => over.index ?? {
        total: 3,
        counts: { happy: 2, reply: 1 },
        categories: { happy: '开心', reply: '应答' },
        memes: [
          { id: 'm1', label: '笑死', category: 'happy' },
          { id: 'm2', label: '哦', category: 'reply' },
          { id: 'm3', label: '超大', category: 'happy', oversized: true },
        ],
        packs: [{ name: '包A' }],
      },
      currentMemeTaste: over.taste ?? (() => ({ memeTaste: {}, stats: { n: 1 } })),
      tasteCfg: () => ({}),
      cfg: over.cfg ?? { socialV2: { memes: { promptMaxCategories: 2, promptSampleCount: 2 } } },
    }),
  };
}

await ok('表情功能关闭 / 库里 0 张 → 返回空串', async () => {
  assert.equal(mkMeme({ enabled: false }).fn(), '');
  assert.equal(mkMeme({ index: { total: 0 } }).fn(), '');
});

await ok('分类按张数降序、截断到 promptMaxCategories', async () => {
  const txt = mkMeme({}).fn();
  const lines = txt.split('\n');
  assert.match(lines[0], /现有 3 张表情（包A）/);
  assert.equal(lines[1], '- happy（2张）：开心');
  assert.equal(lines[2], '- reply（1张）：应答');
  assert.equal(lines[3].startsWith('- '), false, '最多两行分类');
  assert.match(txt, /包A/);
});

await ok('超尺寸表情不进取样；取样按分类轮流，不集中在一类', async () => {
  const txt = mkMeme({}).fn();
  assert.equal(/超大/.test(txt), false, 'oversized 不出现');
  assert.match(txt, /笑死（happy）memeId=m1/);
  assert.match(txt, /哦（reply）memeId=m2/);
});

await ok('审美摘要生成抛错只记日志，目录照常返回', async () => {
  const { fn, logs } = mkMeme({ taste: () => { throw new Error('taste 坏了'); } });
  const txt = fn();
  assert.match(txt, /本地表情库/);
  assert.equal(/\[审美\]/.test(txt), false);
  assert.ok(logs.some((m) => /生成表情审美摘要失败/.test(m)));
});

console.log('normalizeHistoryMessage');

const mkNorm = (over = {}) => createNormalizeHistoryMessage({
  stickerLabel: (s) => (s ? `[表情包:${String(s).replace(/[[\]]/g, '')}]` : null),
  truncateText: (t, n) => String(t).slice(0, n),
  truncateTextTail: (t, n) => String(t).slice(-n),
  HISTORY_MESSAGE_FLAG: 'history',
  aiSent: { wasSentByBridge: (k, t) => over.sentByBridge === true },
  selfUserId: over.selfUserId ?? '1001',
  cfg: { ownerQQ: '2002' },
});

await ok('没有 message_id / 不是对象 → null', () => {
  const fn = mkNorm();
  assert.equal(fn(null), null);
  assert.equal(fn({ text: 'x' }), null);
  assert.equal(fn({ message_id: '' }), null);
});

await ok('秒级时间戳自动乘 1000，毫秒原样', () => {
  const fn = mkNorm();
  assert.equal(fn({ message_id: 1, time: 1767000000 }).time, 1767000000000);
  assert.equal(fn({ message_id: 2, time: 1767000000000 }).time, 1767000000000);
  assert.ok(fn({ message_id: 3, time: 'x' }).time > 0, '时间无效时用当前时间兜底');
});

await ok('媒体段转占位符，图片优先用 summary 的表情名', () => {
  const fn = mkNorm();
  const m = fn({
    message_id: 9,
    time: 1767000000,
    sender: { user_id: 5, card: '小明' },
    message: [
      { type: 'text', data: { text: '你好' } },
      { type: 'at', data: { qq: 7 } },
      { type: 'image', data: { summary: '[哦鲸鲸]' } },
      { type: 'face' }, { type: 'record' }, { type: 'video' }, { type: 'weird' },
    ],
  });
  assert.equal(m.text, '你好@7[表情包:哦鲸鲸][表情][语音][视频]');
  assert.equal(m.sender, '小明');
  assert.equal(m.userId, '5');
  assert.equal(m.history, true);
  assert.equal(m.messageId, '9');
});

await ok('文本段为空时回退 raw_message', () => {
  const fn = mkNorm();
  assert.equal(fn({ message_id: 9, raw_message: '裸文本' }).text, '裸文本');
});

await ok('自己发的号：isSelf=true；指纹对不上 → byHuman=true', () => {
  const fn = mkNorm({ sentByBridge: false });
  const m = fn({ message_id: 9, sender: { user_id: 1001 }, message: [{ type: 'text', data: { text: '我打的' } }] }, 'private:1');
  assert.equal(m.isSelf, true);
  assert.equal(m.byHuman, true, '没指纹 → 当成老大手动打的');
});

await ok('指纹对得上 → byHuman=false', () => {
  const fn = mkNorm({ sentByBridge: true });
  const m = fn({ message_id: 9, sender: { user_id: 1001 }, message: [{ type: 'text', data: { text: '她发的' } }] }, 'private:1');
  assert.equal(m.byHuman, false);
});

await ok('selfUserId 传取值函数：登录后刷新也能识别自己号（防空串固化）', () => {
  let sid = '';
  const fn = createNormalizeHistoryMessage({
    stickerLabel: () => null,
    truncateText: (t, n) => String(t).slice(0, n),
    truncateTextTail: (t, n) => String(t).slice(-n),
    HISTORY_MESSAGE_FLAG: 'history',
    aiSent: { wasSentByBridge: () => true },
    selfUserId: () => sid,
    cfg: { ownerQQ: '2002' },
  });
  const before = fn({ message_id: 1, sender: { user_id: 1001 }, message: [{ type: 'text', data: { text: 'x' } }] }, 'private:1');
  assert.equal(before.isSelf, false, 'sid 未就绪时不误判');
  sid = '1001';
  const after = fn({ message_id: 2, sender: { user_id: 1001 }, message: [{ type: 'text', data: { text: 'x' } }] }, 'private:1');
  assert.equal(after.isSelf, true, 'sid 就绪后同一实例应识别自己号');
});

await ok('老大号：isOwner=true 且 ownerLabel 带 ownerQQ', () => {
  const fn = mkNorm();
  const m = fn({ message_id: 9, sender: { user_id: 2002 }, message: [{ type: 'text', data: { text: 'hi' } }] });
  assert.equal(m.isOwner, true);
  assert.match(m.ownerLabel, /2002/);
});

await ok('超长文本按 200 截断，tail 取尾部', () => {
  const fn = mkNorm();
  const long = 'A'.repeat(300);
  const m = fn({ message_id: 9, message: [{ type: 'text', data: { text: long } }] });
  assert.equal(m.text.length, 200);
  assert.equal(m.tail.length, 200);
});

console.log('pickStudySeed');

function mkSeed(over = {}) {
  return createPickStudySeed({
    path: { join: (...p) => p.join('/') },
    fs: { readFileSync: () => JSON.stringify(over.seeds ?? { seeds: ['量子计算'] }) },
    interestSeedsStatus: () => ({ stale: over.stale === true }),
    ROOT: 'D:/root',
    tasteCfg: () => ({}),
    mindStore: {
      raw: () => ({ conversations: { 'private:1': { seenWords: over.seen ?? [] } } }),
      isKnowledgeSubject: (s) => !/^(sorry|wb)$/.test(s),
    },
    tasteStore: { list: () => over.tastes ?? [] },
    cfg: {},
    PRIVATE_SUBJECT_RE: /^私密/,
  });
}

await ok('没有任何来源 → null', () => {
  assert.equal(mkSeed({ seeds: { seeds: [] }, seen: [] }).call(null, 'private:1'), null);
});

await ok('长期种子池可用时按它出题', () => {
  const w = mkSeed({}).call(null, 'private:1');
  assert.equal(w, '量子计算');
});

await ok('种子过期（stale）就不再进池', () => {
  assert.equal(mkSeed({ stale: true, seeds: { seeds: ['量子计算'] } }).call(null, 'private:1'), null);
});

await ok('兴趣偏好权重最高：只有兴趣词时也出得出来', () => {
  const w = mkSeed({ seeds: { seeds: [] }, tastes: [{ category: 'interest', thing: '黑洞' }] }).call(null, 'private:1');
  assert.equal(w, '黑洞');
});

await ok('隐私词 / 纯数字 / 停用词 / 质量闸全被过滤', () => {
  const fn = mkSeed({
    seeds: { seeds: ['私密日记', '12345', '这', 'sorry', 'ok词'] },
    tastes: [],
    seen: [],
  });
  const w = fn('private:1');
  assert.equal(w, 'ok词');
});

await ok('最近见过的词也参与（时间衰减后仍能出）', () => {
  const fn = mkSeed({ seeds: { seeds: [] }, seen: [{ word: '相对论', at: Date.now() - 3600_000 }] });
  assert.equal(fn('private:1'), '相对论');
});

console.log('pickUpgradeTarget');

function mkUp(over = {}) {
  const logs = [];
  return {
    logs,
    fn: createPickUpgradeTarget({
      tierHealth: new Map(),
      upgradeGuardDecision: over.guard || (() => ({ allow: true })),
      lastBadAtOf: () => 0,
      logThrottled: (_k, _ms, m) => logs.push(m),
      modelTierFailAt: over.failAt || new Map(),
      tierRecentFails: () => 1,
      resolveModelChain: () => over.chain ?? [
        { provider: 'a', model: 'x' },
        { provider: 'b', model: 'y' },
        { provider: 'c', model: 'z' },
      ],
      chainPolicy: () => ({ contextPreferRatio: 1.3, probeRestoreMs: 600000, restoreMs: 1800000, probeMaxQuietMs: 7200000 }),
      currentContextTokens: () => over.ctx ?? 0,
      kindCeilingOf: () => over.ceil ?? Infinity,
      isTierBlocked: over.blocked || (() => false),
      modelWindowOf: () => over.win ?? 200000,
      tierProbe: over.probe || (() => ({ kind: 'ok', balance: 100 })),
      quotaAtLimit: over.quota || (() => false),
      recentBadCount: () => over.bad ?? 0,
      adaptiveRegulateCfg: () => ({ enabled: false }),
      tierLoadSnapshot: () => new Map(),
      tierConcurrencyLimit: () => 2,
      providerLoadSnapshot: () => new Map(),
      providerConcurrencyLimit: () => 0,
      HEALTH_UPGRADE_BLOCK_MS: 1800000,
    }),
  };
}

await ok('cur 不是正数 → -1', () => {
  assert.equal(mkUp({}).fn('k', 0), -1);
  assert.equal(mkUp({}).fn('k', -2), -1);
});

await ok('正常升到链首', () => {
  assert.equal(mkUp({}).fn('k', 2), 0);
});

await ok('链首被隔离 → 顺延到下一档', () => {
  assert.equal(mkUp({ blocked: (t) => t === 'a/x' }).fn('k', 2), 1);
});

await ok('探针 quota/hard 跳过，skip 放行', () => {
  const q = mkUp({ probe: (t) => (t === 'a/x' ? { kind: 'quota' } : { kind: 'skip' }) });
  assert.equal(q.fn('k', 2), 1, 'skip 不该被挡');
});

await ok('探针说余额为 0 → 跳过', () => {
  assert.equal(mkUp({ probe: (t) => (t === 'a/x' ? { kind: 'ok', balance: 0 } : { kind: 'ok', balance: 10 }) }).fn('k', 2), 1);
});

await ok('窗口装不下当前上下文 → 跳过', () => {
  assert.equal(mkUp({ ctx: 200000, win: 100000 }).fn('k', 2), -1);
});

await ok('额度已到闸门线 → 跳过', () => {
  assert.equal(mkUp({ quota: (p) => p === 'a' }).fn('k', 2), 1);
});

await ok('近 30 分钟真实失败 ≥2 次 → 跳过', () => {
  assert.equal(mkUp({ bad: 2 }).fn('k', 2), -1);
  assert.equal(mkUp({ bad: 1 }).fn('k', 2), 0);
});

await ok('群聊天花板收窄候选范围', () => {
  assert.equal(mkUp({ ceil: 0 }).fn('k', 2), -1, '天花板 0 → 无候选');
});

await ok('安静期未过 → 跳过该档', () => {
  const failAt = new Map([['a/x', Date.now() - 60000]]);
  assert.equal(mkUp({ failAt }).fn('k', 2), 1);
});

await ok('升档护栏拒绝时记一条日志并顺延', () => {
  const { fn, logs } = mkUp({ guard: (arg) => (arg.tierLoad === 0 && arg.lastBadAt === 0 && logs.length === 0 ? { allow: false, why: '刚撞过 503' } : { allow: true }) });
  assert.equal(fn('k', 2), 1);
  assert.ok(logs.some((m) => /暂不升到 a\/x：刚撞过 503/.test(m)));
});

console.log(`\n✓ ${pass} 条断言全部通过`);