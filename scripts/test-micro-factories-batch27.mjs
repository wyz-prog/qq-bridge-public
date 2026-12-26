// batch27：继续掏 10 个 ≤52 行、原本 10% 上下的小工厂。同样是「桩依赖 + 真跑」。
import assert from 'node:assert/strict';

import { createLoadCompactionPolicies } from '../src/bridge-load-compaction-policies.js';
import { createBuildTasteNudgeLine } from '../src/bridge-build-taste-nudge-line.js';
import { createHealthSnapshot } from '../src/bridge-health-snapshot.js';
import { createBuildCrossChatLine } from '../src/bridge-build-cross-chat-line.js';
import { createBuildDeskBriefLines } from '../src/bridge-build-desk-brief-lines.js';
import { createBuildRoastNudgeLine } from '../src/bridge-build-roast-nudge-line.js';
import { createBuildTimeSenseLine } from '../src/bridge-build-time-sense-line.js';
import { createCanReceiveImages } from '../src/bridge-can-receive-images.js';
import { createDrainPendingWakeV2 } from '../src/bridge-drain-pending-wake-v2.js';
import { createSaveSlangStore } from '../src/bridge-save-slang-store.js';

let n = 0;
const ok = (label) => { n += 1; console.log(`  ✓ ${label}`); };

// 1) load-compaction-policies
{
  const YAML = [
    'other:',
    '  - provider: nope',
    'modelPolicies:',
    '  - provider: officeace',
    '    model: glm-5.3',
    '    thresholdRatio: 0.8',
    '  - provider: teleai',
    '    model: fast',
    '    thresholdRatio: 0',
    '    note: 0 不记',
    '  - provider: qwen',
    '    thresholdRatio: 0.5',
    '  - model: orphan',
    '    thresholdRatio: 0.5',
    'nextSection:',
    '  - provider: after',
  ].join('\n');
  const mk = (o = {}) => {
    let cache = null;
    let reads = 0;
    const fn = createLoadCompactionPolicies({
      path: { join: (...a) => a.join('/') },
      os: { homedir: () => 'C:/Users/x' },
      fs: { readFileSync: (p, enc) => { assert.equal(enc, 'utf8'); reads += 1; if (o.throws) throw new Error('没这个文件'); return o.yaml ?? YAML; } },
      setCompactionPolicyCache: (v) => { cache = v; },
      getCompactionPolicyCache: () => cache,
    });
    return { fn, readsRef: () => reads, cacheRef: () => cache };
  };
  const a = mk();
  const map = a.fn();
  assert.deepEqual([...map.entries()], [['officeace/glm-5.3', 0.8]], '只收 provider+model+ratio>0 齐全的');
  assert.equal(a.readsRef(), 1);
  assert.equal(a.cacheRef().map, map);
  a.fn();
  assert.equal(a.readsRef(), 1, '5 分钟内吃缓存');
  const b = mk({ throws: true });
  assert.equal(b.fn().size, 0, '读不到就当作没有策略，绝不猜');
  assert.equal(b.cacheRef().map.size, 0);
  const c = mk({ yaml: ['modelPolicies:', '  - provider: p', '    model: m', '    thresholdRatio: 0.3', '  - provider: p2'].join('\n') });
  assert.deepEqual([...c.fn().keys()], ['p/m'], '没有 ratio 的档不收');
  // 缓存过期（at 早于 5 分钟）会重读
  let cache2 = { at: Date.now() - 10 * 60000, map: new Map([['old/old', 0.1]]) };
  const d = createLoadCompactionPolicies({
    path: { join: () => 'x' },
    os: { homedir: () => 'h' },
    fs: { readFileSync: () => 'modelPolicies:\n  - provider: n\n    model: w\n    thresholdRatio: 0.6' },
    setCompactionPolicyCache: (v) => { cache2 = v; },
    getCompactionPolicyCache: () => cache2,
  });
  assert.deepEqual([...d().keys()], ['n/w'], '过期缓存重读覆盖');
  ok('load-compaction-policies：只认三件齐全的档、5 分钟缓存、读不到就当没策略');
}

// 2) build-taste-nudge-line
{
  const logs = [];
  const mk = (o = {}) => createBuildTasteNudgeLine({
    buildTasteNudge: () => o.nudge ?? '',
    log: (m) => logs.push(m),
    extractTasteMentions: () => o.mentions ?? [],
    tasteEnabled: () => o.tasteOn !== false,
    tasteCfg: () => ({}),
    tasteSnapshotForPrompt: () => o.snap ?? { likes: [], hates: [] },
    cfg: o.cfg ?? { socialV2: {} },
  });
  const st = (arr) => ({ recentMessages: arr });
  assert.equal(mk({ tasteOn: false })('k', st([{ text: 'a' }])), '', '总开关关掉就是空');
  assert.equal(mk({ cfg: { socialV2: { taste: { includeInPrompt: false } } } })('k', st([{ text: 'a' }])), '', '提示词里关掉就空');
  assert.equal(mk()('k', st([])), '', '没有对方消息');
  assert.equal(mk()('k', st([{ text: '我喜欢香菜', isSelf: true }])), '', '自己说的不算');
  assert.equal(mk()('k', st([{ text: '我喜欢香菜', sender: '我' }])), '', '存成「我」的也排除');
  assert.equal(mk()('k', st([{ text: '我喜欢香菜', isOwner: true }])), '', '老大自己说的不算口味信号');
  assert.equal(mk()('k', st([{ text: '' }, { plain: '' }])), '', '最后一条没正文就空');
  assert.equal(mk({ nudge: '【好恶】她讨厌香菜\n' })('group:1', st([{ text: '我讨厌香菜', sender: '老魏' }])), '【好恶】她讨厌香菜\n');
  assert.match(logs.at(-1), /\[好恶\] group:1 消息提到她的口味，注入立场提示 \d+ 字/);
  // 对方先表态、账本里没有 → 推她去接一句
  const fresh = mk({ mentions: [{ thing: '香菜', sentiment: 0.5 }] })('group:1', st([{ text: '我超爱香菜', sender: '老魏' }]));
  assert.match(fresh, /^【轮到你了】老魏刚说 TA 喜欢「香菜」——你自己呢？/);
  assert.match(fresh, /qq_taste\(thing="香菜", sentiment=0\.6, why="…"\)/);
  assert.match(fresh, /没感觉就别附和/);
  const dislike = mk({ mentions: [{ thing: '折耳根', sentiment: -1 }] })('group:2', st([{ text: '折耳根我受不了', sender: '一个名字特别特别长的人' }]));
  assert.match(dislike, /刚说 TA 受不了「折耳根」/);
  assert.match(dislike, /一个名字特别特别长的人/);
  // 账本里已经有了就不再推
  const known = mk({ mentions: [{ thing: '香菜', sentiment: 1 }], snap: { likes: [{ thing: '香菜' }], hates: [] } })('k', st([{ text: '这事你怎么看', sender: '老魏' }]));
  assert.equal(known, '', '已知口味不再推，也没命中可评价词就不硬凑');
  // 提到可评价的东西但没命中口味 → 轻推一次
  const light = mk({ mentions: [{ thing: '香菜', sentiment: 1 }], snap: { likes: [{ thing: '香菜' }], hates: [] } })('k', st([{ text: '这家店真好吃，绝了', sender: '老魏' }]));
  assert.match(light, /可以用 qq_taste 记一笔 things/);
  assert.match(light, /真有感觉才记/);
  // extractTasteMentions 抛错要吞掉
  const throwing = createBuildTasteNudgeLine({
    buildTasteNudge: () => '',
    log: () => {},
    extractTasteMentions: () => { throw new Error('炸了'); },
    tasteEnabled: () => true,
    tasteCfg: () => ({}),
    tasteSnapshotForPrompt: () => ({ likes: [], hates: [] }),
    cfg: { socialV2: {} },
  });
  assert.equal(throwing('k', st([{ text: '随便' }])), '', '抓不到就不推，宁可不记');
  ok('build-taste-nudge-line：对方先表态才推、已知口味不重复推、抓错吞掉不炸');
}

// 3) health-snapshot
{
  const mk = (o = {}) => createHealthSnapshot({
    tierHealth: o.tiers ?? new Map([
      ['b-tier', { streakOk: 2, streakBad: 1, lastOkAt: 10, lastAt: 20, events: [1, 2] }],
      ['a-tier', { streakOk: 5, streakBad: 0, lastOkAt: 30, lastAt: 40, events: [] }],
    ]),
    tierHealthScore: (s, now, opt) => { assert.equal(typeof now, 'number'); assert.deepEqual(opt, { windowMs: 60000 }); return s.streakOk * 10 + (s.blockedUntil ? 1 : 0); },
    modelTierQuarantine: new Map([['a-tier', 999]]),
    modelTierCooldown: new Map([['b-tier', 5]]),
    smartRegulateCfg: () => ({ enabled: true, mode: 'auto', windowMs: 60000 }),
    isTierBlocked: (t) => t === 'a-tier',
    resolveModelChain: () => [{ provider: 'p1' }, { provider: 'p1' }, { provider: 'p2' }],
    quotaRatioOf: (p) => (p === 'p1' ? 0.3333 : NaN),
    effectivePromotion: (k) => (k === 'private' ? { tier: 'p1/1' } : null),
    autoPromotionPlan: o.noPlan ? null : { at: 1, until: 2, tiers: ['p1/1'], pools: undefined },
  });
  const s = mk()();
  assert.equal(s.ok, true);
  assert.equal(typeof s.at, 'number');
  assert.equal(s.enabled, true);
  assert.equal(s.mode, 'auto');
  assert.equal(s.windowMs, 60000);
  assert.deepEqual(s.tiers.map((t) => t.tier), ['a-tier', 'b-tier'], '按档名排序');
  const a = s.tiers[0];
  assert.equal(a.score, 51, 'quarantine 与 cooldown 取大的当 blockedUntil');
  assert.equal(a.blocked, true);
  assert.equal(a.samples, 0);
  const b = s.tiers[1];
  assert.equal(b.score, 21, 'cooldown 也算 blockedUntil');
  assert.equal(b.samples, 2);
  assert.deepEqual(s.quota, { p1: 0.33 }, 'provider 去重且只收有限值，保留两位');
  assert.deepEqual(s.promotion.auto.pools, [], 'pools 缺省补空数组');
  assert.deepEqual(s.promotion.active, { private: { tier: 'p1/1' }, group: null });
  const noPlan = mk({ noPlan: true })();
  assert.equal(noPlan.promotion.auto, null, '没有自动促销方案就是 null');
  // 额度读崩了当未知，不影响整体
  const broken = createHealthSnapshot({
    tierHealth: new Map(),
    tierHealthScore: () => 0,
    modelTierQuarantine: new Map(),
    modelTierCooldown: new Map(),
    smartRegulateCfg: () => ({ enabled: false, mode: 'off', windowMs: 1 }),
    isTierBlocked: () => false,
    resolveModelChain: () => { throw new Error('链坏了'); },
    quotaRatioOf: () => 1,
    effectivePromotion: () => null,
    autoPromotionPlan: null,
  })();
  assert.deepEqual(broken.quota, {}, '链读不到就空表');
  assert.deepEqual(broken.tiers, []);
  assert.equal(broken.enabled, false);
  ok('health-snapshot：blockedUntil 取隔离与冷却的较大值、额度去重取两位、促销方案可为 null');
}

// 4) build-cross-chat-line
{
  const logs = [];
  const now = Date.now();
  const min = 60000;
  const socialV2 = { conversations: new Map() };
  socialV2.conversations.set('private:10086', { recentMessages: [{ text: '当前窗口', time: now - min }] });
  socialV2.conversations.set('private:20001', { recentMessages: [
    { text: '我发的', at: now - 3 * min, isMine: true },
    { text: '对面说的', time: now - 2 * min },
    { text: '[表情 笑]', time: now - min },
    { text: '   ', time: now - min },
    { text: '太久以前', time: now - 999 * min },
  ] });
  socialV2.conversations.set('private:30003', { recentMessages: [{ text: '第三方真人', time: now - min }] });
  socialV2.conversations.set('group:111', { recentMessages: [{ text: '群里', time: now - min }] });
  const mk = (o = {}) => createBuildCrossChatLine({
    isMineMessage: (m) => m.isMine === true,
    log: (m) => logs.push(m),
    isOwnPrivateKey: (k) => k === 'private:10086' || k === 'private:20001',
    cfg: o.cfg ?? { socialV2: { crossChat: {} } },
    socialV2,
  });
  assert.equal(mk({ cfg: { socialV2: { crossChat: { enabled: false } } } })('private:10086'), '', '跨窗口关掉就不注入');
  assert.equal(mk()('private:30003'), '', '第三方私聊窗口不注入（防串号）');
  assert.equal(mk()('group:111'), '', '群里不注入跨私聊近况');
  const line = mk()('private:10086');
  assert.match(line, /【另一边的私聊】你同时在几个私聊窗口在线/);
  assert.match(line, /- （私聊 …0001，3 分钟前）我方：我发的/);
  assert.match(line, /- （私聊 …0001，2 分钟前）对方：对面说的/);
  assert.equal(line.includes('[表情'), false, '表情占位不进近况');
  assert.equal(line.includes('第三方真人'), false);
  assert.equal(line.includes('太久以前'), false, '窗口外的旧消息不带');
  assert.equal(line.endsWith('\n\n'), true);
  assert.match(logs.at(-1), /\[跨私聊\] private:10086 带入其他私聊近况 2 条（窗口 60 分钟）/);
  // perSide 只留每条会话最后 N 条
  socialV2.conversations.set('private:20001', { recentMessages: [
    { text: '一', time: now - 5 * min }, { text: '二', time: now - 4 * min }, { text: '三', time: now - 3 * min },
  ] });
  const per = mk({ cfg: { socialV2: { crossChat: { perSide: 1, maxTotal: 1 } } } })('private:10086');
  assert.equal(per.includes('三'), true);
  assert.equal(per.includes('二'), false, 'perSide=1 只带最后一条');
  assert.equal(per.split('\n').filter((l) => l.startsWith('- （私聊')).length, 1, 'maxTotal=1 只带一条');
  assert.match(logs.at(-1), /窗口 60 分钟/);
  // 窗口可配
  const wide = mk({ cfg: { socialV2: { crossChat: { windowMinutes: 3 } } } })('private:10086');
  assert.match(logs.at(-1), /窗口 5 分钟/, '窗口最少 5 分钟，配 3 也按 5 算');
  assert.equal(wide.includes('三'), true);
  // 正文超 40 字截断
  socialV2.conversations.set('private:20001', { recentMessages: [{ text: '字'.repeat(100), time: now - min }] });
  const cut = mk()('private:10086');
  assert.equal(cut.includes('字'.repeat(41)), false, '正文截 40 字');
  assert.equal(cut.includes('字'.repeat(40)), true);
  // 一条都没有就返回空
  socialV2.conversations.set('private:20001', { recentMessages: [] });
  assert.equal(mk()('private:10086'), '');
  ok('build-cross-chat-line：只带自己的窗口、剔表情与空文、perSide/maxTotal/窗口时长都生效');
}

// 5) build-desk-brief-lines
{
  const logs = [];
  const writes = [];
  const told = [];
  const mk = (o = {}) => {
    let cache = o.cache ?? { at: 0, line: '', offerLine: '' };
    const fn = createBuildDeskBriefLines({
      buildDeskBriefBlock: () => { if (o.blockThrows) throw new Error('简报炸了'); return o.block ?? '桌上：一杯水'; },
      readDeskSnapshot: (dir, x) => ({ dir, ...x }),
      readHeavyLane: () => ({}),
      readUsageSummary: () => ({}),
      log: (m) => logs.push(m),
      readHandyOffer: () => { if (o.offerThrows) throw new Error('报价读不出'); return { id: 1 }; },
      buildHandyOfferBlock: () => (o.offerLine ?? '要不要顺手做点啥'),
      markHandyOfferTold: (dir, offer) => told.push({ dir, offer }),
      fs: { writeFileSync: (p, body, enc) => { if (o.writeThrows) throw new Error('盘满'); assert.equal(enc, 'utf8'); writes.push({ p, body }); } },
      path: { join: (...a) => a.join('/') },
      setDeskBriefCache: (v) => { cache = v; },
      getDeskBriefCache: () => cache,
      STATE_DIR: 'D:/state',
    });
    return { fn, cacheRef: () => cache };
  };
  const a = mk();
  const r = a.fn();
  assert.equal(r.line, '桌上：一杯水');
  assert.equal(r.offerLine, '要不要顺手做点啥');
  assert.deepEqual(told, [{ dir: 'D:/state', offer: { id: 1 } }], '提过一次就记账');
  assert.equal(writes.length, 1);
  assert.match(writes[0].p, //srv//state\/desk-brief-last\.json$/);
  assert.deepEqual(Object.keys(JSON.parse(writes[0].body)), ['at', 'line', 'offerLine'], '留档给「真进了提示词」举证');
  // 30 秒内直接吃缓存
  const before = writes.length;
  a.fn();
  assert.equal(writes.length, before, '30 秒内不重算也不重写');
  const cached = mk({ cache: { at: Date.now(), line: '旧', offerLine: '旧' } });
  assert.equal(cached.fn().line, '旧');
  // 简报抛错只留痕
  const b = mk({ blockThrows: true });
  assert.equal(b.fn().line, '');
  assert.match(logs.at(-1), /\[桌面简报\] 生成失败（不影响对话）：简报炸了/);
  // 报价抛错不影响；写盘抛错也不影响
  const c = mk({ offerThrows: true, writeThrows: true });
  assert.equal(c.fn().offerLine, '');
  assert.equal(c.fn().line, '桌上：一杯水');
  // 报价为空就不记账
  told.length = 0;
  mk({ offerLine: '' }).fn();
  assert.deepEqual(told, [], '没有报价就不记「已经提过」');
  ok('build-desk-brief-lines：30 秒缓存、报价只提一次、留档写不出不影响对话');
}

// 6) build-roast-nudge-line
{
  const logs = [];
  const mk = (o = {}) => createBuildRoastNudgeLine({
    pickRoastProbe: () => o.probe === undefined ? { message: { text: '你是不是傻', sender: '老魏' }, types: ['attack'], hitWords: ['傻'], attackCount: 2 } : o.probe,
    resolveAffinityConfig: () => ({ enabled: o.affOn !== false }),
    buildRoastNudge: (args) => { return `NUDGE:${args.types.join(',')}|${args.isGroup}|${args.isOwner}|${args.attackCount}|${args.tierFloor}`; },
    tierFloorForAffinity: (score) => (score == null ? 0 : Math.floor(score / 50)),
    log: (m) => logs.push(m),
    cfg: o.cfg ?? { socialV2: { roast: {} } },
    ROAST_TARGET_WORDS: ['你'],
    ROAST_TARGET_RE: /你们/,
    affinityStore: { displayOf: () => o.aff ?? 80 },
  });
  assert.equal(mk({ cfg: { socialV2: { roast: { enabled: false } } } })('group:1', {}), '', '关掉就是空');
  assert.equal(mk({ probe: null })('group:1', {}), '', '没识别到就不注入');
  // 群里：没指向词、也不是脏话 → 不注入
  assert.equal(mk({ probe: { message: { text: '今天天气不错' }, types: ['attack'], hitWords: [], attackCount: 1 } })('group:1', {}), '', '群里没指向自己就不注入');
  // 群里脏话免指向词门槛
  const dirty = mk({ probe: { message: { text: 'nmsl' }, types: ['dirty'], hitWords: [], attackCount: 1 } })('group:1', {});
  assert.match(dirty, /NUDGE:dirty\|true\|false\|1\|1/, '脏话不带「你」也算冲在场的人');
  const targeted = mk({ probe: { message: { text: '你这个人真行', sender: '老魏' }, types: ['attack'], hitWords: ['你'], attackCount: 2 } })('group:1', {});
  assert.match(targeted, /NUDGE:attack\|true\|false\|2\|1/);
  assert.match(logs.at(-1), /\[还嘴\] group:1 识别到 attack（词：你，连击 2，好感 80），注入 \d+ 字/);
  // 「你们」正则也算指向
  assert.match(mk({ probe: { message: { text: '你们都不行' }, types: ['attack'], hitWords: [], attackCount: 1 } })('group:1', {}), /NUDGE/);
  // 私聊不走指向词门槛
  assert.match(mk({ probe: { message: { text: '随便说说', isOwner: true }, types: ['attack'], hitWords: [], attackCount: 1 } })('private:10086', {}), /NUDGE:attack\|false\|true\|1\|1/);
  // 好感关掉 → 不读账本、日志不带好感
  assert.equal(mk({ affOn: false })('group:1', {}).includes('|0'), true);
  assert.match(logs.at(-1), /连击 2/);
  assert.equal(/好感/.test(logs.at(-1)), false, '好感关掉就不打好感');
  ok('build-roast-nudge-line：群里要指向词（脏话除外）、私聊不设门槛、好感分决定档位');
}

// 7) build-time-sense-line
{
  const now = Date.now();
  const localClockText = (t) => `T${t}`;
  const mk = (o = {}) => createBuildTimeSenseLine({
    describeAge: (t, n2) => (o.noAge ? '' : `${Math.floor((n2 - t) / 60000)} 分钟`),
    localClockText,
    timeSenseCfg: () => o.cfg ?? { chatMin: 60, silentMin: 180 },
  });
  assert.equal(mk()({}), '', '一条消息都没有');
  assert.equal(mk()({ unread: [], recentMessages: [] }), '');
  assert.equal(mk({ noAge: true })({ unread: [{ time: now - 60000, sender: '老魏' }] }), '', '年龄算不出来就空');
  const fresh = mk()({ unread: [{ time: now - 5 * 60000, sender: '老魏', isSelf: false }] });
  assert.match(fresh, /【时间感：每条消息有各自的年龄】现在 T\d+；最新一条来自「老魏」，是 5 分钟 之前发的/);
  assert.match(fresh, /- 单条在 60 分钟以内：正常当实时对话接。/);
  assert.match(fresh, /- 单条在 60～180 分钟：可以接，但别用"刚""哈哈哈刚看到"这类实时语气/);
  assert.match(fresh, /- 单条超过 180 分钟：默认不回，看完这一轮就结束/);
  assert.match(fresh, /都不许提设备、程序、连接、会话、上下文、模型、提示词/);
  assert.equal(fresh.includes('最新这条已经隔了'), false, '没超静默线就不下「旧账」判断');
  assert.equal(fresh.endsWith('\n\n'), true);
  // 静默线等于聊天线时不写「60～60 分钟」这种废话
  const same = mk({ cfg: { chatMin: 60, silentMin: 60 } })({ unread: [{ time: now - 5 * 60000, sender: 'x' }] });
  assert.equal(same.includes('60～60'), false);
  assert.match(same, /单条超过 60 分钟/);
  // 已经隔了很久 → 只约束这一条，不推翻前文
  const stale = mk()({ unread: [{ time: now - 300 * 60000, sender: '老魏' }] });
  assert.match(stale, /最新这条已经隔了 300 分钟：只影响\*\*这一条\*\*怎么接/);
  assert.match(stale, /这不代表前面聊过的内容作废/);
  // unread 里全是自己说的 → 回落到 recentMessages 找对方
  const fallback = mk()({ unread: [{ time: now - 60000, isSelf: true }], recentMessages: [{ time: now - 9 * 60000, sender: '小李', isSelf: false }] });
  assert.match(fallback, /最新一条来自「小李」，是 9 分钟 之前发的/);
  // 连对方消息都没有 → 空
  assert.equal(mk()({ unread: [{ isSelf: true }], recentMessages: [] }), '');
  // 没写 sender 用「未知」
  assert.match(mk()({ unread: [{ time: now - 60000 }] }), /最新一条来自「未知」/);
  ok('build-time-sense-line：单条年龄分三档、静默线不重复时不写废话、旧消息不推翻前文');
}

// 8) can-receive-images
{
  const mk = (o = {}) => createCanReceiveImages({
    modelSeesImages: (p, m) => o.regSees === true && `${p}/${m}` === 'reg/ok',
    catalogDeclaresImage: () => o.declares === true,
    visionWrapperFor: (t) => (o.noTwin ? null : `${t.provider}-vision`),
    VISION_WRAPPER: { suffix: '-vision' },
    VISION_PROVEN_TWINS: o.proven ?? ['good-vision/g1'],
    VISION_BLIND_TIERS: new Set(o.blind ?? ['officeace/op']),
    VISION_TWIN_MISSING: new Set(o.missing ?? ['router/r1']),
    IMAGE_DESCRIBE: { trustCatalogImages: o.trust === true },
  });
  const f = mk();
  assert.equal(f(null), false, '没档位');
  assert.equal(f({}), false, '没 provider');
  assert.equal(mk({ regSees: true })({ provider: 'reg', model: 'ok' }), true, '注册表说看得见就收');
  // 会话已经粘在 <provider>-vision 孪生上：实测过的孪生按「能收原图」处理
  assert.equal(f({ provider: 'good-vision', model: 'g1' }), true);
  assert.equal(f({ provider: 'zhip-vision', model: 'z1' }), false, '没实测过的孪生退回文字转述');
  // 盲名单一票否决（实测给 image part 会整轮失败）
  assert.equal(f({ provider: 'officeace', model: 'op' }), false);
  // twin-missing 是否定缓存，优先于配置声明
  assert.equal(f({ provider: 'router', model: 'r1' }), false);
  // 目录声明 + 显式开关才放宽声明层
  assert.equal(f({ provider: 'cat', model: 'm' }), false, '默认不信目录声明');
  assert.equal(mk({ trust: true, declares: true })({ provider: 'cat', model: 'm' }), true, '显式开了才信声明');
  assert.equal(mk({ trust: true, declares: false })({ provider: 'cat', model: 'm' }), false);
  assert.equal(mk({ trust: true, declares: true })({ provider: 'officeace', model: 'op' }), false, '盲名单仍然一票否决');
  // 配置里没声明孪生 → 收不了
  assert.equal(mk({ noTwin: true })({ provider: 'good', model: 'g1' }), false);
  // 声明了孪生且实测过 → 收
  assert.equal(f({ provider: 'good', model: 'g1' }), true, '配置声明 + 实测名单都对上才收');
  assert.equal(f({ provider: 'good', model: 'g2' }), false, '声明了但没实测 → 转述');
  ok('can-receive-images：实测优先于声明、盲名单/否定缓存一票否决、目录声明默认不信');
}

// 9) drain-pending-wake-v2
{
  const realClearTimeout = globalThis.clearTimeout;
  const realSetTimeout = globalThis.setTimeout;
  const cleared = [];
  globalThis.clearTimeout = (h) => { cleared.push(h); };
  let captured = null;
  globalThis.setTimeout = (fn, ms) => {
    const handle = { ms, unref() {}, hasRef: () => false, fn };
    captured = handle;
    return handle;
  };
  try {
    const mk = (o = {}) => {
      const st = o.st ?? { pendingWakeTimer: 'T1', pendingWakeReason: 'message' };
      const calls = [];
      const stats = { forcedDrain: 0 };
      const logs = [];
      const fn = createDrainPendingWakeV2({
        log: (m) => logs.push(m),
        getSocialV2State: () => st,
        oldestPendingWakeAtV2: () => o.oldest ?? 0,
        pendingWakeMaxWaitMs: () => o.maxWait ?? 60000,
        armPendingWakeDrainV2: (k) => { calls.push(['arm', k]); if (o.armThrows) throw new Error('arm 炸了'); },
        hasRealInflightV2: () => o.inflight === true,
        dropPendingWakeKey: (k) => calls.push(['drop', k]),
        disarmPendingWakeLease: (k) => calls.push(['disarm', k]),
        replayPendingWakeReasonsV2: (k, opt) => calls.push(['replay', k, opt]),
        pendingWakeStats: stats,
      });
      return { fn, st, calls, stats, logs };
    };
    // 队列是空的 → 什么都不做
    const empty = mk({ oldest: 0 });
    empty.fn('group:1');
    assert.deepEqual(empty.calls, [], '没有排队就不动');
    // 还没等够 → 只重新武装排空
    const waiting = mk({ oldest: Date.now() - 1000, maxWait: 60000 });
    waiting.fn('group:1');
    assert.deepEqual(waiting.calls, [['arm', 'group:1']], '没等够就只是继续等');
    // 超时但真有在途调用 → 留 15s 复查，不硬抢
    const busy = mk({ oldest: Date.now() - 120000, maxWait: 60000, inflight: true });
    busy.fn('group:1');
    assert.equal(busy.calls.length, 0, '有在途调用就不回放');
    assert.equal(Boolean(busy.st.pendingWakeDrainTimer), true, '留一个 15s 复查定时器');
    assert.equal(busy.st.pendingWakeDrainTimer.hasRef(), false, '复查定时器必须 unref，别把进程钉住');
    assert.equal(captured.ms, 15000, '复查间隔 15s');
    assert.match(busy.logs[0], /group:1 排队已超 120s，但仍有真实在途调用，15s 后复查/);
    // 复查真跑一次：仍在途就再留一次 15s（先把旧句柄摘掉）
    captured.fn();
    assert.equal(busy.logs.length, 2, '复查时仍在途 → 再留一次');
    assert.equal(Boolean(busy.st.pendingWakeDrainTimer), true);
    cleared.length = 0;
    // 超时且无在途 → 拆残标 + 强制回放 + 重新武装
    const forced = mk({ oldest: Date.now() - 200000, maxWait: 60000 });
    forced.fn('group:1');
    assert.deepEqual(forced.calls, [
      ['drop', 'group:1'],
      ['disarm', 'group:1'],
      ['replay', 'group:1', { force: true }],
      ['arm', 'group:1'],
    ], '先拆软忙碌标记再回放，最后重新武装');
    assert.deepEqual(cleared, ['T1'], '残留的 pendingWakeTimer 要清掉');
    assert.equal(forced.st.pendingWakeTimer, null);
    assert.equal(forced.st.pendingWakeReason, null);
    assert.equal(forced.stats.forcedDrain, 1);
    assert.match(forced.logs[0], /group:1 排队超时让位：最老消息等待 200s，无真实在途调用，强制回放队列/);
    // 没有残留定时器时不 clear
    cleared.length = 0;
    const noTimer = mk({ oldest: Date.now() - 200000, maxWait: 60000, st: { pendingWakeTimer: null } });
    noTimer.fn('group:1');
    assert.deepEqual(cleared, []);
    ok('drain-pending-wake-v2：没等够继续等、有在途留 15s 复查、无在途拆残标强制回放');
  } finally {
    globalThis.clearTimeout = realClearTimeout;
    globalThis.setTimeout = realSetTimeout;
  }
}

// 10) save-slang-store
{
  const logs = [];
  const mk = (o = {}) => {
    let entries = o.entries ?? [{ w: 'yyds' }];
    const saveCalls = [];
    const refreshed = [];
    const fn = createSaveSlangStore({
      log: (...a) => logs.push(a.map(String).join(' ')),
      saveSlang: (file, list, opt) => {
        saveCalls.push({ file, list, opt });
        if (o.saveThrows) throw new Error('写不进去');
        if (opt.onArchiveError && o.archiveError) opt.onArchiveError({ file: 'D:/arch.jsonl', error: 'locked' }, 3);
        return o.result ?? { dropped: 0 };
      },
      SLANG_MAX_ENTRIES: 500,
      refreshArchiveShards: (file, dir) => { refreshed.push({ file, dir }); if (o.refreshThrows) throw new Error('分片炸了'); return o.refresh ?? { ok: true }; },
      slangStoreWritable: o.writable !== false,
      setSlangEntries: (v) => { entries = v; },
      cfg: o.cfg ?? { slang: {} },
      SLANG_FILE: 'D:/slang.json',
      SLANG_ARCHIVE_FILE: 'D:/arch.jsonl',
      SLANG_ARCHIVE_DIR: 'D:/arch',
      getSlangEntries: () => entries,
    });
    return { fn, saveCalls, refreshed, entriesRef: () => entries };
  };
  // 只读降级：一行日得，不落盘
  const ro = mk({ writable: false });
  ro.fn();
  assert.match(logs.at(-1), /⚠️ 黑话库处于只读降级状态/);
  assert.equal(ro.saveCalls.length, 0, '降级时不碰盘');
  // 正常：max 用配置，默认 500
  const a = mk();
  a.fn();
  assert.equal(a.saveCalls[0].file, 'D:/slang.json');
  assert.equal(a.saveCalls[0].opt.max, 500, '没配就用常量');
  const cfgMax = mk({ cfg: { slang: { maxEntries: 42 } } });
  cfgMax.fn();
  assert.equal(cfgMax.saveCalls[0].opt.max, 42, '配置优先');
  // 挤出词条：留痕成功
  const dropped = mk({ result: { dropped: 2, entries: [{ w: 'a' }], archived: { ok: true, file: 'D:/arch.jsonl', written: 2 } } });
  dropped.fn();
  assert.deepEqual(dropped.entriesRef(), [{ w: 'a' }], '挤出后把内存里的词条换成新的');
  assert.match(logs.at(-1), /黑话库超过 500 条上限，已按「已确认 > 有释义 > 高频」挤出 2 条最不活跃的词条；已留痕到 /srv//arch\.jsonl（\+2 条，可随时捞回）/);
  assert.deepEqual(dropped.refreshed, [{ file: 'D:/arch.jsonl', dir: 'D:/arch' }], '留痕完顺手刷新本地分片');
  // 留痕失败：明说永久丢失
  const lost = mk({ result: { dropped: 1, entries: [], archived: { ok: false } } });
  lost.fn();
  assert.match(logs.at(-1), /⚠️ 留痕失败，这批词条已永久丢失/);
  // 分片刷新失败/抛错都只记日志
  const badRefresh = mk({ result: { dropped: 1, entries: [], archived: { ok: true, file: 'f', written: 1 } }, refresh: { ok: false, error: 'io' } });
  badRefresh.fn();
  assert.match(logs.at(-1), /⚠️ 黑话冷档分片刷新失败（不影响主库）：io/);
  const throwRefresh = mk({ result: { dropped: 1, entries: [], archived: { ok: true, file: 'f', written: 1 } }, refreshThrows: true });
  throwRefresh.fn();
  assert.match(logs.at(-1), /黑话冷档分片刷新异常（不影响主库）: 分片炸了/);
  // onArchiveError 回调：留痕彻底失败要喊出来
  const archErr = mk({ archiveError: true });
  archErr.fn();
  assert.match(logs.at(-1), /❌ 黑话词条留痕失败（3 条无处可查！）：/srv//arch\.jsonl → locked/);
  // 保存本身抛错
  const boom = mk({ saveThrows: true });
  boom.fn();
  assert.match(logs.at(-1), /保存黑话库失败: 写不进去/);
  ok('save-slang-store：降级不落盘、上限可配、挤出必留痕、分片刷新失败不影响主库');
}

console.log(`\n${n} 条全绿`);