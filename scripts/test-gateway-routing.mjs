#!/usr/bin/env node
// test-gateway-routing：钉住从 bridge.js 搬出来的三条网关规则。
// 这些断言故意都落在"看起来能跑但会静默改行为"的边界上——
// 比如 housekeeping key 的别名多了/少了、视觉档兜底被换成不可读图的档、会话键被 system 污染。
import assert from 'node:assert/strict';
import { gatewayAuth, gatewayChainOf, gatewaySessionKeyOf, gatewayVisionTiers, gatewayEstimateTokens } from '../src/gateway/gateway-routing.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const req = (auth) => ({ headers: auth ? { authorization: auth } : {} });
const keysDocWith = (rec) => () => ({ keys: { 'k-group': { name: 'group', aliases: ['group'], dailyRequestLimit: '30', dailyTokenLimit: 'abc' }, ...rec } });

// ── 鉴权 ─────────────────────────────────────────────────────────────
t('没有 Authorization → 401 missing api key', () => {
  const r = gatewayAuth(req(), { credential: () => 'hk', keysDoc: keysDocWith({}) });
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.equal(r.message, 'missing api key');
});

t('不是 Bearer 前缀 → 401（不会把裸 key 当口令）', () => {
  const r = gatewayAuth(req('RAWKEY'), { credential: () => 'hk', keysDoc: keysDocWith({}) });
  assert.equal(r.ok, false);
});

t('housekeeping key 命中 → 五个别名齐全（含 private/group）', () => {
  const r = gatewayAuth(req('Bearer hk'), { credential: () => 'hk', keysDoc: keysDocWith({}) });
  assert.equal(r.ok, true);
  assert.equal(r.keyName, 'housekeeping');
  assert.deepEqual(r.aliases, ['auto', 'housekeeping', 'vision', 'private', 'group']);
});

t('credential 抛错时按"没有 housekeeping key"处理，继续走用途 key', () => {
  const r = gatewayAuth(req('Bearer hk'), { credential: () => { throw new Error('boom'); }, keysDoc: keysDocWith({}) });
  assert.equal(r.ok, false);
  assert.equal(r.message, 'invalid api key');
});

t('用途 key 命中 → 别名补 vision，限额非法值归 0', () => {
  const r = gatewayAuth(req('Bearer k-group'), { credential: () => '', keysDoc: keysDocWith({}) });
  assert.equal(r.ok, true);
  assert.equal(r.keyName, 'group');
  assert.deepEqual(r.aliases, ['group', 'vision']);
  assert.equal(r.dailyRequestLimit, 30);
  assert.equal(r.dailyTokenLimit, 0);     // 'abc' → 0（不限），不能变成 NaN 让预算闸永远放行/永远拒绝
});

t('rec.name 缺失 → keyName 兜底 "key"', () => {
  const r = gatewayAuth(req('Bearer x'), { credential: () => '', keysDoc: () => ({ keys: { x: { aliases: [] } } }) });
  assert.equal(r.keyName, 'key');
  assert.deepEqual(r.aliases, ['vision']);
});

// ── 模型链 ───────────────────────────────────────────────────────────
const cfg = { dsh: { housekeepingChain: [{ provider: 'a', model: 'm1' }, null, { provider: '', model: 'x' }, { provider: 'b', model: 'm2' }] } };

t('auto / housekeeping 走 housekeepingChain，并剔掉残缺项', () => {
  for (const alias of ['auto', 'housekeeping']) {
    const c = gatewayChainOf(alias, { cfg, resolveModelChain: () => { throw new Error('不该走 resolve'); } });
    assert.deepEqual(c, [{ provider: 'a', model: 'm1' }, { provider: 'b', model: 'm2' }]);
  }
});

t('group → resolveModelChain("group:__gateway__")', () => {
  const seen = [];
  const c = gatewayChainOf('group', { cfg, resolveModelChain: (k) => { seen.push(k); return [{ provider: 'p', model: 'm' }]; } });
  assert.deepEqual(seen, ['group:__gateway__']);
  assert.equal(c.length, 1);
});

t('private / scripts → resolveModelChain("private:__gateway__")', () => {
  const seen = [];
  for (const alias of ['private', 'scripts']) gatewayChainOf(alias, { cfg, resolveModelChain: (k) => { seen.push(k); return []; } });
  assert.deepEqual(seen, ['private:__gateway__', 'private:__gateway__']);
});

t('resolveModelChain 抛错 → 空链（不是把异常抛给请求）', () => {
  assert.deepEqual(gatewayChainOf('group', { cfg, resolveModelChain: () => { throw new Error('x'); } }), []);
});

t('vision 没配 → 兜底两档且 provider/model 都是字符串', () => {
  const c = gatewayChainOf('vision', { cfg, resolveModelChain: () => [] });
  assert.equal(c.length, 2);
  for (const e of c) { assert.equal(typeof e.provider, 'string'); assert.equal(typeof e.model, 'string'); }
  assert.equal(c[0].provider, 'our-free-model');
});

t('vision 配了 → 用配置的链，且 String() 归一', () => {
  const c = gatewayChainOf('vision', { cfg: { dsh: { gateway: { visionChain: [{ provider: 1, model: 2 }, {}] } } }, resolveModelChain: () => [] });
  assert.deepEqual(c, [{ provider: '1', model: '2' }]);
});

t('未知别名 → 空链', () => {
  assert.deepEqual(gatewayChainOf('nope', { cfg, resolveModelChain: () => [] }), []);
});

// ── 会话键 ───────────────────────────────────────────────────────────
const fakeCrypto = (digestOut = 'deadbeefdeadbeef') => ({
  createHash: () => ({ update: () => ({ digest: () => digestOut }) }),
});

t('显式头优先，顺序：x-bridge-session > x-session-id > …', () => {
  const r1 = gatewaySessionKeyOf({}, { headers: { 'x-session-id': 'S1' } }, { crypto: fakeCrypto() });
  assert.deepEqual(r1, { key: 'h:S1', kind: 'header' });
  const r2 = gatewaySessionKeyOf({}, { headers: { 'x-session-id': 'S1', 'x-bridge-session': 'B1' } }, { crypto: fakeCrypto() });
  assert.equal(r2.key, 'h:B1');
});

t('空白的显式头不算（会被下次匹配顶掉）', () => {
  const r = gatewaySessionKeyOf({}, { headers: { 'x-bridge-session': '   ', 'x-session-id': 'S2' } }, { crypto: fakeCrypto() });
  assert.equal(r.key, 'h:S2');
});

t('user 字段其次；"anonymous" 视为没有', () => {
  const r = gatewaySessionKeyOf({ user: 'u1' }, { headers: {} }, { crypto: fakeCrypto() });
  assert.deepEqual(r, { key: 'u:u1', kind: 'user' });
  const anon = gatewaySessionKeyOf({ user: 'anonymous', model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { headers: {} }, { crypto: fakeCrypto('0123456789abcdef') });
  assert.equal(anon.kind, 'fingerprint');
});

t('指纹只吃 model + 首条 user（system 每轮变也不能影响键）', () => {
  const seen = [];
  const spy = { createHash: () => ({ update: (raw) => { seen.push(raw); return { digest: () => 'abcdefabcdefabcd' }; } }) };
  const p1 = { model: 'm1', messages: [{ role: 'system', content: '现在 12:00' }, { role: 'user', content: '你好' }] };
  const p2 = { model: 'm1', messages: [{ role: 'system', content: '现在 12:01' }, { role: 'user', content: '你好' }] };
  const k1 = gatewaySessionKeyOf(p1, { headers: {} }, { crypto: spy });
  const k2 = gatewaySessionKeyOf(p2, { headers: {} }, { crypto: spy });
  assert.equal(k1.key, k2.key);
  assert.deepEqual(seen, ['m1\u0000你好', 'm1\u0000你好']);
  assert.equal(k1.kind, 'fingerprint');
  assert.ok(k1.key.startsWith('f:') && k1.key.length === 18, `键形状不对：${k1.key}`);
});

t('数组 content 只拼 text 段，且截到 200 字', () => {
  const seen = [];
  const spy = { createHash: () => ({ update: (raw) => { seen.push(raw); return { digest: () => 'aaaaaaaaaaaaaaaa' }; } }) };
  const long = 'x'.repeat(300);
  gatewaySessionKeyOf({
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'text', text: long }, { type: 'image' }, { text: '尾部' }] }],
  }, { headers: {} }, { crypto: spy });
  assert.equal(seen[0], `m\u0000${'x'.repeat(200)}`);
});

t('没有 messages → 仍然给一个稳定键（不同 model 不撞）', () => {
  const r1 = gatewaySessionKeyOf({ model: 'a' }, { headers: {} }, { crypto: fakeCrypto('1111111111111111') });
  assert.equal(r1.key, 'f:1111111111111111');
});

// ── 下面三条是变异测试点名"存活"的边界，补上钉住 ─────────────────────
t('housekeeping key 不能顺带认下别的 key（认错=越权）', () => {
  const r = gatewayAuth(req('Bearer other'), { credential: () => 'hk', keysDoc: () => ({ keys: { other: { name: 'group', aliases: ['group'] } } }) });
  assert.equal(r.ok, true);
  assert.equal(r.keyName, 'group', 'given≠hk 时必须继续走用途 key，而不是当成 housekeeping');
});

t('resolveModelChain 返回 undefined → 空数组（不能把 undefined 交给调用方）', () => {
  const c = gatewayChainOf('group', { cfg, resolveModelChain: () => undefined });
  assert.ok(Array.isArray(c), `应为数组，实际 ${typeof c}`);
  assert.deepEqual(c, []);
});

t('cfg.dsh.gateway 为 null → vision 仍走兜底两档，不抛错', () => {
  const c = gatewayChainOf('vision', { cfg: { dsh: { gateway: null } }, resolveModelChain: () => [] });
  assert.equal(c.length, 2);
});

t('private/scripts 分支 resolveModelChain 返回 undefined → 也是空数组', () => {
  for (const alias of ['private', 'scripts']) {
    const c = gatewayChainOf(alias, { cfg, resolveModelChain: () => undefined });
    assert.ok(Array.isArray(c), `${alias} 应为数组，实际 ${typeof c}`);
    assert.deepEqual(c, []);
  }
});

console.log(`\n${process.exitCode ? '❌' : '✅'} ${pass} 条断言通过`);
// ── 视觉档白名单 / 窗口估算（第四刀，2026-12-12 搬出）────────────────────────
// 这两条错了不报错：估多了图片请求永远 413，白名单错了「她看不见图」且日志干净。

t('未配置 gatewayVisionCapable → 兜底两档，且两档都带 provider 前缀', () => {
  const set = gatewayVisionTiers({});
  assert.deepEqual([...set].sort(), [
    'bailian/deepseek-v4.1-flash',
    'our-free-model/nvidia/nemotron-3.5-super-vl:free',
  ]);
  for (const t0 of set) assert.ok(t0.includes('/'), `${t0} 必须带 provider/ 前缀，否则匹配永远失败`);
});

t('配置为空数组 → 是「显式禁止所有档」，不回落兜底', () => {
  const set = gatewayVisionTiers({ socialV2: { media: { imageDescribe: { gatewayVisionCapable: [] } } } });
  assert.equal(set.size, 0, '空数组应得空白名单；回落兜底会让用户关不掉视觉档');
});

t('配置项含空串/空格/非字符串 → trim 后丢空，不产生 "" 成员', () => {
  const set = gatewayVisionTiers({
    socialV2: { media: { imageDescribe: { gatewayVisionCapable: ['  a/x  ', '', '   ', null, 0, 'b/y'] } } },
  });
  assert.deepEqual([...set].sort(), ['a/x', 'b/y']);
});

t('配置项重复 → 集合去重', () => {
  const set = gatewayVisionTiers({ socialV2: { media: { imageDescribe: { gatewayVisionCapable: ['a/x', 'a/x'] } } } });
  assert.equal(set.size, 1);
});

t('字符串内容按字符数/2 上取整 + 1024 余量', () => {
  assert.equal(gatewayEstimateTokens({ messages: [{ content: 'abcd' }] }), 2 + 1024);
  assert.equal(gatewayEstimateTokens({ messages: [{ content: 'abcde' }] }), 3 + 1024, '5 字符应上取整成 3');
});

t('图片按固定 1024 预算，不把 base64 长度当 token', () => {
  const big = 'x'.repeat(200000);
  const one = gatewayEstimateTokens({ messages: [{ content: [{ type: 'image_url', image_url: { url: big } }] }] });
  assert.equal(one, 512 + 1024, `图片应只算 1024 字符（得 ${one}），按 base64 长度算会虚报十万级 token`);
  const two = gatewayEstimateTokens({
    messages: [{ content: [{ type: 'image', source: big }, { type: 'image_url', image_url: { url: big } }] }],
  });
  assert.equal(two, 1024 + 1024);
});

t('text 段只数字符，其它段按 JSON 长度', () => {
  const v = gatewayEstimateTokens({ messages: [{ content: [{ type: 'text', text: 'abcd' }, { type: 'weird', v: 'ab' }] }] });
  // 4 + JSON.stringify({type:'weird',v:'ab'}).length
  assert.equal(v, Math.ceil((4 + JSON.stringify({ type: 'weird', v: 'ab' }).length) / 2) + 1024);
});

t('messages 不是数组 / content 是数字 → 当空算，不抛错', () => {
  assert.equal(gatewayEstimateTokens({}), 1024);
  assert.equal(gatewayEstimateTokens({ messages: 'nope' }), 1024);
  assert.equal(gatewayEstimateTokens({ messages: [{ content: 42 }] }), 1024);
});

t('payload 为 undefined → 1024（估算绝不抛错，否则整个请求 500）', () => {
  assert.equal(gatewayEstimateTokens(undefined), 1024);
});

t('取属性就抛的坏 payload → 返回 0（放行，别把所有档过滤掉）', () => {
  const evil = { get messages() { throw new Error('boom'); } };
  assert.equal(gatewayEstimateTokens(evil), 0);
});

console.log(`\n${process.exitCode ? '❌' : '✅'} ${pass} 条断言通过`);
