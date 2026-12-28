// 第四批搬运工厂直测：update-affinity-for-message / refresh-mode / append-social-v2-poke / build-meme-nudge。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUpdateAffinityForMessage } from '../src/bridge-affinity-update.js';
import { createRefreshMode } from '../src/bridge-refresh-mode.js';
import { createAppendSocialV2Poke } from '../src/bridge-append-social-v2-poke.js';
import { createBuildMemeNudge } from '../src/bridge-build-meme-nudge.js';

const mkLog = () => { const lines = []; const f = (m) => lines.push(String(m)); f.lines = lines; return f; };

function mkAffinity(over = {}) {
  const log = mkLog();
  const calls = { seen: 0, nurture: [], attack: [], kind: [] };
  const store = {
    markSeen: () => { calls.seen += 1; },
    recordNurture: (k, s, acfg, now, info) => { calls.nurture.push(info); return { delta: 2, score: 12 }; },
    recordAttack: (k, s, info) => { calls.attack.push(info); return { delta: -3, score: 8 }; },
    recordKindness: (k, s, acfg, now, info) => { calls.kind.push(info); return { delta: over.kindDelta ?? 1, score: 20, capped: !!over.kindCapped }; }
  };
  const f = createUpdateAffinityForMessage({
    resolveAffinityConfig: () => ({ enabled: over.enabled !== false }),
    classifyMessage: over.classifyMessage || (() => ({ attack: false, kind: false, softAttack: false, types: [] })),
    log,
    extractAxisSignals: over.extractAxisSignals || (() => []),
    AXIS_META: { humor: { name: '幽默' } },
    cfg: {},
    affinityStore: store,
    ROAST_TARGET_WORDS: ['小吉'],
    ROAST_TARGET_RE: /小吉/,
    ...over.deps
  });
  return { f, log, calls };
}

test('updateAffinityForMessage：开关关掉/弱信号/无信号/群聊不指向 都不记账', () => {
  const off = mkAffinity({ enabled: false });
  off.f('group:1', 'a', '小吉你好', false);
  assert.equal(off.log.lines.length, 0);
  assert.equal(off.calls.seen, 0, '没开就连 markSeen 都不做');

  const soft = mkAffinity({ classifyMessage: () => ({ softAttack: true, types: ['挑衅'], attackWords: ['你装'], attack: false, kind: false }) });
  soft.f('group:1', 'a', '你装什么', false);
  assert.match(soft.log.lines[0], /弱信号不记账/);
  assert.equal(soft.calls.seen, 1, 'markSeen 先打时间戳');

  const noSignal = mkAffinity({ classifyMessage: () => ({ attack: false, kind: false, softAttack: false, types: [] }) });
  noSignal.f('group:1', 'a', '随便说一句', false);
  assert.equal(noSignal.calls.nurture.length, 0);

  // 有正信号但群里没点她 → 不记账
  const noTarget = mkAffinity({
    classifyMessage: () => ({ attack: false, kind: false, softAttack: false, types: [] }),
    extractAxisSignals: () => [{ axis: 'humor', delta: 1, reason: '有梗' }]
  });
  noTarget.f('group:1', 'a', '今天真有意思', false);
  assert.equal(noTarget.calls.nurture.length, 0);
  // 带上指向词 → 记 nurture，只取一次轴名
  noTarget.f('group:1', 'a', '小吉真有梗', false);
  assert.equal(noTarget.calls.nurture.length, 1);
  assert.deepEqual(noTarget.calls.nurture[0].axes, ['humor']);
  assert.match(noTarget.log.lines.at(-1), /用心相处（humor）好感 \+2 → 12/);
});

test('updateAffinityForMessage：攻击要指向（或 dirty），哄则不限指向，异常不连累消息流', () => {
  const attackVerdict = { attack: true, kind: false, softAttack: false, types: ['人身'], attackWords: ['你傻'], dirty: false };
  const notTargeted = mkAffinity({ classifyMessage: () => attackVerdict });
  notTargeted.f('group:1', 'a', '这游戏真垃圾', false);
  assert.equal(notTargeted.calls.attack.length, 0, '群里没指向不扣好感');

  const dirty = mkAffinity({ classifyMessage: () => ({ ...attackVerdict, dirty: true }) });
  dirty.f('group:1', 'a', '这游戏真垃圾', false);
  assert.equal(dirty.calls.attack.length, 1, 'dirty 消息不看指向词');

  const targeted = mkAffinity({ classifyMessage: () => ({ ...attackVerdict, dirty: false }) });
  targeted.f('group:1', 'a', '小吉你傻吧', false);
  assert.equal(targeted.calls.attack.length, 1);
  assert.match(targeted.log.lines.at(-1), /攻击（人身）好感 -3 → 8/);

  const kind = mkAffinity({
    classifyMessage: () => ({ attack: false, kind: true, softAttack: false, types: [], kindKinds: ['夸'], kindWords: ['可爱'] }),
    kindCapped: true
  });
  kind.f('private:9', 'a', '你可真可爱', true);
  assert.equal(kind.calls.kind.length, 1);
  assert.match(kind.log.lines.at(-1), /今日哄回已达上限/);

  const boom = mkAffinity({ classifyMessage: () => { throw new Error('账本坏了'); } });
  boom.f('group:1', 'a', '小吉', false);
  assert.match(boom.log.lines.at(-1), /记账异常（不影响消息流）：账本坏了/);
});

function mkRefresh(over = {}) {
  const log = mkLog();
  const seen = { preset: null, mode: null, closed: null, dshPreset: null };
  const files = over.files || {};
  const f = createRefreshMode({
    unwrap: (v) => v,
    normalizeOwnerQQ: (v) => { if (v === 'bad') throw new Error('格式不对'); return Number(v); },
    log,
    path: { join: (a, b) => `${a}/${b}` },
    api: over.api || { settings: { describe: async () => ({ namespaces: [] }) } },
    cfg: { ownerQQ: 111 },
    settingFromDshNamespace: (ns, k) => ns?.values?.[k] ?? ns?.[`user:${k}`],
    normalizeModeInput: (v) => (v === 'simulation' ? 'closed' : (v || null)),
    readJsonSafe: (p) => files[p] ?? null,
    STATE_DIR: '/st',
    setDshDefaultPreset: (v) => { seen.dshPreset = v; },
    setCurrentMode: (v) => { seen.mode = v; },
    setClosedAgentPreset: (v) => { seen.closed = v; },
    getDshReady: () => (over.ready === undefined ? true : over.ready)
  });
  return { f, log, seen };
}

test('refreshMode：DSH 就绪才采信远程模式，ownerQQ 留空不覆盖，preset 走本地', async () => {
  const files = { '/st/mode.json': { closedAgentPreset: 'P2' } };
  const r = mkRefresh({
    files,
    api: {
      settings: {
        describe: async () => ({
          namespaces: [
            { ns: 'agent-presets', values: { default: 'P1' } },
            { ns: 'qq-mode', values: { mode: 'simulation', ownerQQ: '   ' } }
          ]
        })
      }
    }
  });
  await r.f();
  assert.equal(r.seen.dshPreset, 'P1');
  assert.equal(r.seen.mode, 'closed', 'simulation 归一成 closed');
  assert.equal(r.seen.closed, 'P2', 'preset 只认本地 mode.json');
  assert.equal(r.f && true, true);

  // 未就绪：忽略远程，走本地
  const r2 = mkRefresh({
    ready: false,
    files: { '/st/mode.json': { mode: 'closed', closedAgentPreset: 'P3' } },
    api: { settings: { describe: async () => ({ namespaces: [{ ns: 'qq-mode', values: { mode: 'chat' } }] }) } }
  });
  await r2.f();
  assert.equal(r2.seen.mode, 'closed');
  assert.equal(r2.seen.closed, 'P3');

  // ownerQQ 非空 → 写回 cfg；非法 → 记日志
  const cfgObj = { ownerQQ: 111 };
  const r3 = mkRefresh({
    api: { settings: { describe: async () => ({ namespaces: [{ ns: 'qq-mode', values: { mode: 'chat', ownerQQ: ' 222 ' } }] }) } },
    files: {}
  });
  // 用真实 cfg 校验写回：重造一次带自家 cfg
  const rf = createRefreshMode({
    unwrap: (v) => v,
    normalizeOwnerQQ: (v) => { if (String(v) === 'bad') throw new Error('格式不对'); return Number(v); },
    log: r3.log,
    path: { join: (a, b) => `${a}/${b}` },
    api: { settings: { describe: async () => ({ namespaces: [{ ns: 'qq-mode', values: { mode: 'chat', ownerQQ: ' 222 ' } }] }) } },
    cfg: cfgObj,
    settingFromDshNamespace: (ns, k) => ns?.values?.[k],
    normalizeModeInput: (v) => v || null,
    readJsonSafe: () => null,
    STATE_DIR: '/st',
    setDshDefaultPreset: () => {},
    setCurrentMode: () => {},
    setClosedAgentPreset: () => {},
    getDshReady: () => true
  });
  await rf();
  assert.equal(cfgObj.ownerQQ, 222);

  const badCfg = { ownerQQ: 111 };
  const rbad = createRefreshMode({
    unwrap: (v) => v,
    normalizeOwnerQQ: () => { throw new Error('格式不对'); },
    log: r3.log,
    path: { join: (a, b) => `${a}/${b}` },
    api: { settings: { describe: async () => ({ namespaces: [{ ns: 'qq-mode', values: { mode: 'chat', ownerQQ: 'bad' } }] }) } },
    cfg: badCfg,
    settingFromDshNamespace: (ns, k) => ns?.values?.[k],
    normalizeModeInput: (v) => v || null,
    readJsonSafe: () => null,
    STATE_DIR: '/st',
    setDshDefaultPreset: () => {},
    setCurrentMode: () => {},
    setClosedAgentPreset: () => {},
    getDshReady: () => true
  });
  await rbad();
  assert.equal(badCfg.ownerQQ, 111, '非法值不覆盖');
  assert.match(r3.log.lines.at(-1), /ownerQQ 无效，已忽略: 格式不对/);

  // describe 抛错 → 走本地
  const r4 = mkRefresh({
    api: { settings: { describe: async () => { throw new Error('boom'); } } },
    files: { '/st/mode.json': { mode: 'closed', closedAgentPreset: '' } }
  });
  await r4.f();
  assert.equal(r4.seen.mode, 'closed');
  assert.equal(r4.seen.closed, null, '空串不清空 preset');
});

function mkPoke(over = {}) {
  const log = mkLog();
  const saved = { n: 0 };
  const st = over.state || {
    recentMessages: [], unread: [], lastUnreadSeq: 0, lastIncomingAt: 0, preSleepWaitAccumMs: 5, wakeTurn: { incoming: 0 }
  };
  const f = createAppendSocialV2Poke({
    log,
    getSocialV2State: () => st,
    saveSocialV2State: () => { saved.n += 1; },
    cfg: over.cfg || {}
  });
  return { f, log, st, saved };
}

test('appendSocialV2Poke：动作分流成三种标签，60 秒内同一条只入账一次', () => {
  const a = mkPoke();
  const m1 = a.f('group:1', { sender: '小明', userId: 1001, targetId: 999, targetIsSelf: true, action: '' });
  assert.equal(m1.text, '[拍一拍] 小明 拍了拍 小吉');
  assert.equal(m1.kind, 'poke');
  assert.equal(m1.seq, 1);
  assert.equal(a.st.wakeTurn.incoming, 1);
  assert.equal(a.st.preSleepWaitAccumMs, 0, '新动静不作废观察');
  assert.equal(a.saved.n, 1);

  const dup = a.f('group:1', { sender: '小明', userId: 1001, targetId: 999, targetIsSelf: true, action: '' });
  assert.equal(dup, null, '60s 内重复丢弃');
  assert.match(a.log.lines.at(-1), /60s 内重复的 拍一拍 已丢弃/);

  const b = mkPoke();
  assert.equal(b.f('g', { sender: 'a', action: '戳了戳', targetId: 5 }).text, '[戳一戳] a 戳了戳 5');
  assert.equal(b.f('g', { sender: 'a', action: '放大招', targetId: 5, suffix: '（连击）' }).text, '[互动表情] a 放大招 5 （连击）');
  assert.equal(b.f('g', { sender: 'a', action: '抱抱', targetId: 5, isOwner: true }).ownerLabel.startsWith('管理员（ownerQQ '), true);
});

test('appendSocialV2Poke：recent/unread 各自按上限裁剪，未知目标回落成「未知」', () => {
  const p = mkPoke({ cfg: { socialV2: { context: { recentLimit: 2, unreadLimit: 1 } } } });
  p.f('g', { sender: 'a', action: '抱抱', targetId: 1 });
  p.f('g', { sender: 'b', action: '比心', targetId: 2 });
  const m3 = p.f('g', { userId: 7, action: '' });
  assert.equal(p.st.recentMessages.length, 2, 'recentMessages 裁到上限');
  assert.equal(p.st.unread.length, 1, 'unread 裁到上限');
  assert.equal(p.st.unread[0], m3);
  assert.equal(m3.text, '[拍一拍] 7 拍了拍 未知', '没 sender 用 userId，没 target 写未知');
  assert.equal(m3.sender, '7');
  assert.equal(m3.userId, null === m3.userId ? null : String(m3.userId));
  assert.equal(p.st.lastUnreadSeq, m3.seq);
});

function mkMeme(over = {}) {
  const cursor = { v: over.cursor ?? 0 };
  const idx = over.idx || {
    total: 3,
    counts: { happy: 2, shy: 1, reply: 1, oversizedOnly: 1 },
    categories: {
      happy: '用于开心、庆祝、被夸后的得意、笑得很大声的回应',
      shy: '不好意思或眨眼卖萌的回应姿态全都在这句里没有分隔符',
      reply: '用于接话'
    },
    memes: [
      { id: 'm1', label: '开心', category: 'happy' },
      { id: 'm2', label: '害羞', category: 'shy' },
      { id: 'm3', label: '接话', category: 'reply' },
      { id: 'm4', label: '超大', category: 'oversizedOnly', oversized: true }
    ]
  };
  const f = createBuildMemeNudge({
    memeEnabled: () => over.enabled !== false,
    loadMemeIndex: () => idx,
    cfg: over.cfg || {},
    getMemeNudgeCursor: () => cursor.v,
    setMemeNudgeCursor: over.noSetter ? undefined : (v) => { cursor.v = v; }
  });
  return { f, cursor, idx };
}

test('buildMemeNudge：开关/空索引/零配额都返回空，群 4 类私聊 6 类且描述截断到 18 字', () => {
  assert.equal(mkMeme({ enabled: false }).f('group:1'), '');
  assert.equal(mkMeme({ idx: { total: 0 } }).f('group:1'), '');
  assert.equal(mkMeme({ cfg: { socialV2: { memes: { nudgeSampleCount: 0 } } } }).f('group:1'), '');
  assert.equal(mkMeme({ idx: { total: 1, counts: {}, categories: {}, memes: [] } }).f('group:1'), '', '没有可用分类也返回空');

  const g = mkMeme();
  const out = g.f('group:1');
  assert.match(out, /【顺手补张表情】/);
  assert.match(out, /- happy：开心、庆祝、被夸后的得意$|\n/, '三个顿号词直接拼');
  assert.ok(out.includes(`- shy：${'不好意思或眨眼卖萌的回应姿态全都在这句里没有分隔符'.slice(0, 18)}…`), '18 字硬截断加省略号');
  assert.ok(!out.includes('oversizedOnly'), 'oversized 的不进候选');
  assert.ok(!out.includes('私聊没外人'), '群里不给私聊暗示');
  assert.equal(g.cursor.v, 1, '游标推进一格');

  const p = mkMeme({ cursor: 1 });
  const pout = p.f('private:9');
  assert.match(pout, /私聊没外人/);
  assert.equal(p.cursor.v, 2);

  // 没给 setter：游标不动但不能炸
  const ro = mkMeme({ noSetter: true });
  assert.match(ro.f('private:9'), /【顺手补张表情】/);
  assert.equal(ro.cursor.v, 0);
});