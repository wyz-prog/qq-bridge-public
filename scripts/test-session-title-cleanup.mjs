/**
 * 会话标题 = QQ 账号名 + 旧会话及时回收（2026-11-05 老大实测三连问之后）。
 *
 * 现场（00:45 的 DSH 会话列表，5 个活跃会话）：
 *   session-02beec26 「【当前时间】2026/11/4（周三）」
 *   session-c07e5fe9 「【当前时间】2026/11/4（周三）」
 *   session-07d63338 「【当前时间】2026/11/4（周三）」
 *   session-6f78bb62 「【当前时间】2026/11/4（周三）」
 *   session-87f0529a 「大善人的养鱼群」   ← 只有群聊因为兜底逻辑拿到了名字
 * 根因：sessionTitles 一直是 {}，而私聊没有「账号名兜底」这条分支，于是永远留 DSH 默认标题。
 * 另一条：私聊旧会话被换掉后既不登记也不归档（canArchiveSession 只放行 group:），
 * 只能等 6 小时的全量清扫，列表里就一直是「同一个人的好几个旧会话」。
 *
 * 这里锁住的口径：
 *   1. 建会话时标题必须 = 账号名（私聊备注优先，没备注用昵称；群聊用群名）；
 *   2. 名字要缓存，不能每次建会话都多打一次网关；
 *   3. 启动对账只改「默认标题 / 我们自己设过的标题」，人工改名一律不动；
 *   4. 私聊旧会话归档必须三条同时成立（在册 + 无映射 + 文件安静），少一条都不行；
 *   5. 压缩规避：上下文没到触发点绝不换会话。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { bridgeSource } from './lib/bridge-source.mjs';

// eslint-disable-next-line no-unused-vars
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = bridgeSource();

let pass = 0;
let fail = 0;
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (error) { fail += 1; console.log(`  ✗ ${name}\n      ${error?.message ?? error}`); }
};

const newHarness = (extra = {}) => bridgeHarness({
  config: {
    allow: { private: ['123', '<qq-id>', '<qq-id>'], groups: ['456'] },
    // 群名 / 昵称都走 OneBot HTTP；不给 httpUrl 时 queryGroupMuteV2 会直接返回 null
    // （真实行为：网关没配就别猜群名），测试里必须显式给一个口。
    snowluma: { httpUrl: 'http://127.0.0.1:3000' },
    sessionTitles: {},
    socialV2: { enabled: true, proactive: { enabled: false }, sticker: { enabled: false } },
    ...extra,
  },
});

console.log('\n[1] 建会话时的标题 = QQ 账号名');

await check('私聊：备注优先（<qq-id> → 大叔）', async () => {
  const h = await newHarness();
  try {
    h.setReady(true);
    h.setMode('reserved2');
    await h.ensureSession('private:<qq-id>');
    const last = h.calls.renamed.at(-1);
    assert.ok(last, '必须调用一次 session.rename');
    assert.equal(last.title, '大叔');
  } finally { await h.close(); }
});

await check('私聊：没有备注就退回昵称（768819321 → RiverStyx）', async () => {
  const h = await newHarness();
  try {
    h.setReady(true);
    h.setMode('reserved2');
    await h.ensureSession('private:<qq-id>');
    assert.equal(h.calls.renamed.at(-1)?.title, 'RiverStyx');
  } finally { await h.close(); }
});

await check('群聊：仍然用群名（fixture群）', async () => {
  const h = await newHarness();
  try {
    h.setReady(true);
    h.setMode('reserved2');
    // 群名走 get_group_info，而 queryGroupMuteV2 在 selfUserId 为空时直接返回 null（真实行为：
    // 网关没上线就别猜群名）。所以这里先把机器人身份塞进去，模拟「网关已连上」。
    h.setSelfIdentity('小吉', '999');
    await h.ensureSession('group:456');
    assert.equal(h.calls.renamed.at(-1)?.title, 'fixture群');
  } finally { await h.close(); }
});

await check('手动配置 sessionTitles 永远盖过自动解析', async () => {
  const h = await newHarness({ sessionTitles: { 'private:<qq-id>': '老大钦定的名字' } });
  try {
    h.setReady(true);
    h.setMode('reserved2');
    await h.ensureSession('private:<qq-id>');
    assert.equal(h.calls.renamed.at(-1)?.title, '老大钦定的名字');
  } finally { await h.close(); }
});

console.log('\n[2] 名字缓存：不重复打网关');

await check('第二次解析走缓存，不再请求 get_stranger_info', async () => {
  const h = await newHarness();
  try {
    const before = h.calls.http.filter((c) => c.url.endsWith('/get_stranger_info')).length;
    const first = await h.resolveSessionTitle('private:<qq-id>');
    const mid = h.calls.http.filter((c) => c.url.endsWith('/get_stranger_info')).length;
    const second = await h.resolveSessionTitle('private:<qq-id>');
    const after = h.calls.http.filter((c) => c.url.endsWith('/get_stranger_info')).length;
    assert.equal(first, '大叔');
    assert.equal(second, '大叔');
    assert.equal(mid - before, 1, '第一次应该问一次网关');
    assert.equal(after - mid, 0, '第二次必须命中缓存，一条请求都不该发');
  } finally { await h.close(); }
});

await check('查不到名字时返回空串，不写缓存、不挂假名字', async () => {
  const h = await newHarness();
  try {
    // 3241234567 不在夹具名单里 → 夹具会给「路人3241234567」，所以用一个非法 key 验证兜底
    const name = await h.resolveSessionTitle('private:not-a-number');
    assert.equal(name, '');
  } finally { await h.close(); }
});

console.log('\n[3] 启动对账：只改默认标题，不碰人工命名');

await check('默认标题「【当前时间】…」会被改成账号名', async () => {
  const h = await newHarness();
  try {
    h.setReady(true);
    h.state.sessions['private:<qq-id>'] = 'session-old-1';
    h.calls.sessionItems.push({ sessionId: 'session-old-1', title: '【当前时间】2026/11/4（周三）' });
    const result = await h.reconcileSessionTitles();
    assert.equal(result.renamed, 1);
    assert.equal(h.calls.renamed.at(-1).title, '大叔');
  } finally { await h.close(); }
});

await check('人工改过的标题不动（对账必须尊重用户）', async () => {
  const h = await newHarness();
  try {
    h.setReady(true);
    h.state.sessions['private:<qq-id>'] = 'session-old-2';
    h.calls.sessionItems.push({ sessionId: 'session-old-2', title: '我自己起的名字' });
    const result = await h.reconcileSessionTitles();
    assert.equal(result.renamed, 0, '人工标题不该被覆盖');
    assert.equal(h.calls.renamed.length, 0);
  } finally { await h.close(); }
});

await check('已经是正确标题时不做无意义 rename', async () => {
  const h = await newHarness();
  try {
    h.setReady(true);
    h.state.sessions['private:<qq-id>'] = 'session-old-3';
    h.calls.sessionItems.push({ sessionId: 'session-old-3', title: '大叔' });
    const result = await h.reconcileSessionTitles();
    assert.equal(result.renamed, 0);
    assert.equal(h.calls.renamed.length, 0);
  } finally { await h.close(); }
});

console.log('\n[4] 私聊旧会话归档：三条闸门缺一不可');

await check('在册 + 无映射 + 文件安静 → 允许归档', async () => {
  const h = await newHarness();
  try {
    h.state.bridgeSessions = { 'session-dead': { key: 'private:<qq-id>', at: Date.now() - 3600e3 } };
    h.state.sessions = { 'private:<qq-id>': 'session-live' };
    const ok = h.canArchiveSupersededPrivate('private:<qq-id>', 'session-dead', { mtime: Date.now() - 1800e3 });
    assert.equal(ok, true);
  } finally { await h.close(); }
});

await check('不在登记册（GUI 手开的会话）→ 永不归档', async () => {
  const h = await newHarness();
  try {
    h.state.bridgeSessions = {};
    h.state.sessions = {};
    const ok = h.canArchiveSupersededPrivate('private:<qq-id>', 'session-gui', { mtime: Date.now() - 1800e3 });
    assert.equal(ok, false);
  } finally { await h.close(); }
});

await check('还有 key 映射着它（活会话）→ 不归档', async () => {
  const h = await newHarness();
  try {
    h.state.bridgeSessions = { 'session-live': { key: 'private:<qq-id>', at: Date.now() - 3600e3 } };
    h.state.sessions = { 'private:<qq-id>': 'session-live' };
    const ok = h.canArchiveSupersededPrivate('private:<qq-id>', 'session-live', { mtime: Date.now() - 1800e3 });
    assert.equal(ok, false);
  } finally { await h.close(); }
});

await check('文件 10 分钟内还在动（刚建/还在跑）→ 不归档', async () => {
  const h = await newHarness();
  try {
    h.state.bridgeSessions = { 'session-new': { key: 'private:<qq-id>', at: Date.now() - 3600e3 } };
    h.state.sessions = {};
    const ok = h.canArchiveSupersededPrivate('private:<qq-id>', 'session-new', { mtime: Date.now() - 60_000 });
    assert.equal(ok, false);
  } finally { await h.close(); }
});

await check('canArchiveSupersededPrivate 只管私聊，群聊走原守卫', async () => {
  const h = await newHarness();
  try {
    const ok = h.canArchiveSupersededPrivate('group:456', 'session-x', { mtime: Date.now() - 1800e3 });
    assert.equal(ok, false);
  } finally { await h.close(); }
});

await check('config 关掉 archiveSupersededPrivate 时整体失效（一键回滚）', async () => {
  const h = await newHarness({ sessionRetention: { archiveSupersededPrivate: false } });
  try {
    h.state.bridgeSessions = { 'session-dead': { key: 'private:<qq-id>', at: Date.now() - 3600e3 } };
    h.state.sessions = {};
    const ok = h.canArchiveSupersededPrivate('private:<qq-id>', 'session-dead', { mtime: Date.now() - 1800e3 });
    assert.equal(ok, false);
  } finally { await h.close(); }
});

console.log('\n[5] 自建会话清扫：只认同在册且安静退出的');

await check('清扫候选只包含「在册 + 无映射 + 过了年龄线 + 文件安静」的会话', async () => {
  const h = await newHarness();
  try {
    const old = Date.now() - 2 * 3600e3;
    h.state.bridgeSessions = {
      'session-a': { key: 'group:456', at: old },
      'session-live': { key: 'group:456', at: old },
      'session-fresh': { key: 'group:456', at: Date.now() },
    };
    h.state.sessions = { 'group:456': 'session-live' };
    const found = h.findSupersededBridgeSessions({ minAgeMs: 1800e3, limit: 10 });
    const ids = found.map((f) => f.sessionId);
    assert.ok(ids.includes('session-a'), '老且无映射的应该入列');
    assert.ok(!ids.includes('session-live'), '活会话不能入列');
    assert.ok(!ids.includes('session-fresh'), '太新的不能入列');
  } finally { await h.close(); }
});

await check('retireSession 现在也登记私聊（否则永远等 6 小时清扫）', async () => {
  const h = await newHarness();
  try {
    h.state.sessions = { 'private:<qq-id>': 'session-will-die' };
    h.state.sessionPolicies = { 'private:<qq-id>': ['reserved2', 'qq-chat-v2', null] };
    h.retireSession('private:<qq-id>');
    const list = h.state.retiredSessions?.['private:<qq-id>'] || [];
    assert.ok(list.includes('session-will-die'), '私聊退役会话必须进 retiredSessions');
  } finally { await h.close(); }
});

console.log('\n[6] 压缩规避：不到触发点绝不换会话');

await check('DSH 压缩策略能解析出阈值比例（provider/model → ratio）', async () => {
  const h = await newHarness();
  try {
    const map = h.loadCompactionPolicies();
    assert.ok(map.size > 0, '模型策略表不该是空的');
    for (const [tier, ratio] of map) {
      assert.ok(ratio > 0 && ratio <= 1, `${tier} 的 thresholdRatio 异常：${ratio}`);
    }
  } finally { await h.close(); }
});

await check('上下文为 0（新会话）时绝不触发换本子', async () => {
  const h = await newHarness();
  try {
    h.setReady(true);
    h.state.sessions = { 'group:456': 'session-live' };
    const rotated = h.maybeRotateBeforeCompaction('session-live');
    assert.equal(rotated, false);
    assert.equal(h.state.sessions['group:456'], 'session-live');
  } finally { await h.close(); }
});

await check('默认不换私聊（关系连续性优先），includePrivate=true 才管', async () => {
  const h = await newHarness();
  try {
    assert.equal(h.compactionGuardCfg().includePrivate, false);
  } finally { await h.close(); }
});

await check('guard 参数有下界（ratio 再小也不会 0.1 就把会话换掉）', async () => {
  const h = await newHarness({ compactionGuard: { ratio: 0.05 } });
  try {
    assert.ok(h.compactionGuardCfg().ratio >= 0.5);
  } finally { await h.close(); }
});

console.log('\n[7] 源码级：这几处不能再走回头路');

await check('ensureSession 命名统一走 applySessionTitle（不再只认 sessionTitles）', () => {
  const at = src.indexOf('  async function ensureSession(key)');
  const fn = src.slice(at, at + 14000);
  assert.ok(/await applySessionTitle\(sessionId, key\)/.test(fn), '建会话时调 applySessionTitle');
  assert.ok(!/let sessionTitle = cfg\.sessionTitles\?\.\[key\]/.test(fn), '旧的内联命名分支必须删干净');
});

await check('清扫定时器里接了「自建会话清扫 + 标题对账」', () => {
  const at = src.indexOf('async function sessionSweepTick');
  const fn = src.slice(at, at + 2600);
  assert.ok(/sweepSupersededBridgeSessions\(\{ apply: true \}\)/.test(fn), '先收刚换掉的自建会话');
  assert.ok(/reconcileSessionTitles\(\)/.test(fn), '顺带对账标题');
});

await check('回合结束钩子里接了压缩规避', () => {
  const at = src.indexOf('function trackTurnEvent');
  const fn = src.slice(at, at + 2000);
  assert.ok(/maybeRotateBeforeCompaction\(sessionId\)/.test(fn), 'turn/end 时必须检查压缩触发点');
});

console.log(`\n${pass}/${pass + fail} 通过${fail ? `，${fail} 条失败` : ''}`);
process.exit(fail ? 1 : 0);
