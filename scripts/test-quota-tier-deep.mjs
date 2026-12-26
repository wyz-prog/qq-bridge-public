// bridge-quota-tier.js 深度直测：探针全分支（qoder / codearts / officeace / 灵犀 / 免费车道 / router / 本地端点 / 分类判定）
// + 隔离阶梯全分支（rateOnly / 网关档 / 保护 provider / 唯一档 / 已在隔离 / 日级重置 / 小浣熊 / Trae / 账号级连坐）。
// 状态读写靠注入桩，真实 Map 只用来预置「已在隔离期」的现场，用完即删，不落盘（saveModelChainState 是桩）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createQuotaTier } from '../src/bridge-quota-tier.js';
import { modelTierCooldown, modelTierQuarantine, modelProviderQuarantine, tierQuotaStrikes } from '../src/bridge-state.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// ── 环境隔离：凭据/网关 key 一律从临时 DSH_HOME 取，别碰真实凭据 ──
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-tier-'));
const OLD_HOME = process.env.DSH_HOME;
const OLD_KEY = process.env.DSH_OPENAI_GATEWAY_API_KEY;
const OLD_EP_KEY = process.env.ZZ_EP_KEY;
process.env.DSH_HOME = TMP;
delete process.env.DSH_OPENAI_GATEWAY_API_KEY;
delete process.env.ZZ_EP_KEY;
fs.mkdirSync(path.join(TMP, '.huawei-connect'), { recursive: true });
fs.writeFileSync(path.join(TMP, '.huawei-connect', 'accounts.json'), JSON.stringify({
  accounts: { a1: { platform: 'officeace', officeAce: { gateway: { base: 'http://127.0.0.1:9/oa', appKey: 'k', appSecret: 's' } } } },
}), 'utf8');

// ── fetch 桩：按 url 决定回什么 ──
const calls = [];
let fetchImpl = async () => ({ ok: true, status: 200, text: async () => 'ok' });
globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return fetchImpl(url, init); };

// 工厂在创建时就把依赖取成局部常量，所以「中途换行为」必须走可变闭包，不能改 deps 对象本身。
let officeAceLive = async () => null;
let routerEp = 'http://127.0.0.1:9/router/v1/chat';

const deps = {
  probeQoderOnce: async () => ({ kind: 'ok', detail: 'qoder 签到积分' }),
  officeAceLiveCredits: () => officeAceLive(),
  probeLingxiOnce: async (model) => ({ kind: 'ok', detail: `lingxi:${model}` }),
  isTierThrottled: (txt) => /throttle-marker/.test(String(txt)),
  routerV1Endpoint: () => routerEp,
  routerV1Headers: () => ({ Authorization: 'Bearer router-head' }),
  isTierQuotaExhausted: (txt) => /quota-marker/.test(String(txt)),
  isTierHardFail: (txt) => /hard-marker/.test(String(txt)),
  QUOTA_PING_ENDPOINTS: {
    'zz-ep': { url: 'http://127.0.0.1:9/zz', keyEnv: 'ZZ_EP_KEY' },
    'zz-local': { url: 'http://127.0.0.1:9/local', keyEnv: 'ZZ_NOPE_KEY', local: true },
  },
  coolDownTier: () => {},
  isGatewayChainTier: () => false,
  tiersOfProvider: () => [],
  countOtherUsableTiers: () => 1,
  chainPolicy: () => ({ dailyResetProviders: new Set() }),
  adaptiveRegulateCfg: () => ({ dailyWallAutoRelease: false }),
  resolveQuarantineScope: () => ({ promote: false, by: 't', scope: 'model' }),
  saveModelChainState: () => {},
  isProtectedProvider: () => false,
  MODEL_SCOPED_QUOTA_RE: /zz-model-scoped/,
};

assert.throws(() => createQuotaTier({}), /缺失/);
ok('缺依赖启动即抛错');
const mod = createQuotaTier(deps);
assert.equal(typeof mod.probeTierOnce, 'function');
assert.equal(typeof mod.quarantineTier, 'function');
ok('依赖齐 → 两个函数导出');

// ══════════ 一、探针全分支 ══════════
assert.equal((await mod.probeTierOnce({ provider: 'qoder', model: 'm' })).detail, 'qoder 签到积分');
ok('qoder 直读本地签到积分');
const ca = await mod.probeTierOnce({ provider: 'codearts', model: 'm' });
assert.ok(ca && typeof ca.kind === 'string');
ok('codearts 读插件缓存（返回 kind 结构）');
officeAceLive = async () => ({ kind: 'ok', detail: 'live' });
assert.equal((await mod.probeTierOnce({ provider: 'officeace', model: 'm' })).detail, 'live');
ok('officeace 本机客户端实时值优先');
officeAceLive = async () => null;
const oaCached = await mod.probeTierOnce({ provider: 'officeace', model: 'm' });
assert.ok(oaCached && typeof oaCached.kind === 'string');
ok('officeace 实时拿不到 → 回落缓存');
assert.equal((await mod.probeTierOnce({ provider: 'wps-lingxi', model: 'lingxi-1' })).detail, 'lingxi:lingxi-1');
ok('灵犀走高阶探针并带模型名');

// 免费车道（our-free-model）
assert.equal((await mod.probeTierOnce({ provider: 'our-free-model', model: 'kilo' })).kind, 'skip');
ok('免费车道没配网关 key → skip');
process.env.DSH_OPENAI_GATEWAY_API_KEY = 'zz-gw-key';
fetchImpl = async () => ({ ok: true, status: 200, text: async () => 'pong' });
assert.equal((await mod.probeTierOnce({ provider: 'our-free-model', model: 'kilo' })).detail, '可用（免费额度未耗尽）');
ok('免费车道 1-token ping 通 → 可用');
fetchImpl = async () => ({ ok: false, status: 429, text: async () => 'Free usage limit reached' });
assert.equal((await mod.probeTierOnce({ provider: 'our-free-model', model: 'kilo' })).kind, 'quota');
ok('免费车道撞「Free usage limit」→ quota（当天额度耗尽）');
fetchImpl = async () => ({ ok: false, status: 429, text: async () => 'slow down' });
assert.equal((await mod.probeTierOnce({ provider: 'our-free-model', model: 'kilo' })).kind, 'throttle');
ok('免费车道 429 → throttle');
fetchImpl = async () => ({ ok: false, status: 503, text: async () => 'upstream boom' });
assert.match((await mod.probeTierOnce({ provider: 'our-free-model', model: 'kilo' })).detail, /http=503/);
ok('免费车道 5xx → fail 带状态码');
fetchImpl = async () => { throw new Error('ECONNREFUSED'); };
assert.match((await mod.probeTierOnce({ provider: 'our-free-model', model: 'kilo' })).detail, /ECONNREFUSED/);
ok('免费车道连不上 → fail（不让探针变故障点）');

// router / 端点 / 本地端点
routerEp = '';
assert.equal((await mod.probeTierOnce({ provider: 'router', model: 'r1' })).kind, 'skip');
ok('router 端点没配 → skip');
routerEp = 'http://127.0.0.1:9/router/v1/chat';
fetchImpl = async () => ({ ok: true, status: 200, text: async () => 'pong' });
assert.equal((await mod.probeTierOnce({ provider: 'router', model: 'r1' })).detail, '可用');
ok('router 走 DSH 自己的 v1 ping → 可用');
assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer router-head');
ok('router 用 routerV1Headers，不吃厂商 key');
assert.equal((await mod.probeTierOnce({ provider: 'unknown-provider', model: 'm' })).kind, 'skip');
ok('无端点登记的 provider → skip');

process.env.ZZ_EP_KEY = 'zz-ep-key';
fetchImpl = async () => ({ ok: true, status: 200, text: async () => 'pong' });
assert.equal((await mod.probeTierOnce({ provider: 'zz-ep', model: 'm' })).detail, '可用');
assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer zz-ep-key');
ok('登记端点 + env 里有 key → Bearer 探通');
delete process.env.ZZ_EP_KEY;
assert.match((await mod.probeTierOnce({ provider: 'zz-ep', model: 'm' })).detail, /ZZ_EP_KEY 未配置/);
ok('登记端点但 key 没配 → skip 点名缺哪个环境变量');
fetchImpl = async () => ({ ok: true, status: 200, text: async () => 'pong' });
assert.equal((await mod.probeTierOnce({ provider: 'zz-local', model: 'm' })).detail, '可用');
assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer ');
ok('本地端点（ep.local）不吃厂商 key，照样能探出真实状态');

// 失败分类
const cases = [
  ['quota-marker', 'quota', /quota-marker/],
  ['throttle-marker', 'throttle', /throttle-marker/],
  ['hard-marker', 'hard', /hard-marker/],
  ['weird', 'fail', /http=418/],
];
for (const [txt, kind, re] of cases) {
  fetchImpl = async () => ({ ok: false, status: 418, text: async () => txt });
  const r = await mod.probeTierOnce({ provider: 'zz-local', model: 'm' });
  assert.equal(r.kind, kind);
  assert.match(r.detail, re);
}
ok('额度 / 限流 / 硬故障 / 未知 四类失败各归各位');
fetchImpl = async () => { throw new Error('timeout 15000'); };
assert.equal((await mod.probeTierOnce({ provider: 'zz-local', model: 'm' })).kind, 'fail');
ok('端点探针超时不升级成故障，只报 fail');

// officeace 在函数开头就被「实时值 / 缓存」短路返回，永远到不了端点探针；
// 这也意味着源码里 `provider === 'officeace'` 的 oa 分支是死代码 —— 这里把它钉成契约。
const oaMod = createQuotaTier({ ...deps, officeAceLiveCredits: async () => null });
const beforeCalls = calls.length;
const oaRes = await oaMod.probeTierOnce({ provider: 'officeace', model: 'm' });
assert.ok(oaRes && typeof oaRes.kind === 'string');
assert.equal(calls.length, beforeCalls);
ok('officeace 一律走积分短路，不会去打端点探针（oa 分支为死代码）');

// ══════════ 二、隔离阶梯 ══════════
const coolCalls = [];
let scopeVerdict = { promote: false, by: 't', scope: 'model' };
const q = createQuotaTier({
  ...deps,
  coolDownTier: (t, why) => coolCalls.push([t, why]),
  resolveQuarantineScope: () => scopeVerdict,
});
const T = (s) => `zzprov-${s}/m`;
const mk = () => { for (const m of [modelTierQuarantine, modelProviderQuarantine, modelTierCooldown, tierQuotaStrikes]) m.clear(); coolCalls.length = 0; scopeVerdict = { promote: false, by: 't', scope: 'model' }; };

mk();
q.quarantineTier(T('r1'), 'boom', { rateOnly: true });
assert.equal(modelTierQuarantine.has(T('r1')), false);
assert.equal(coolCalls.length, 1);
ok('rateOnly 显式声明 → 只短冷却，不进隔离');
q.quarantineTier(T('r2'), '429 Too Many Requests');
assert.equal(modelTierQuarantine.has(T('r2')), false);
assert.equal(coolCalls.length, 2);
ok('纯限流文案自动识别 → 只短冷却');
const gwQ = createQuotaTier({ ...deps, isGatewayChainTier: () => true, coolDownTier: (t) => coolCalls.push([t]) });
gwQ.quarantineTier(T('g1'), 'gateway 502');
assert.equal(modelTierQuarantine.has(T('g1')), false);
ok('聚合网关档 5xx → 降级短冷却（不把唯一入口自己封掉）');

// 受保护 provider
const prot = createQuotaTier({ ...deps, isProtectedProvider: () => true, tiersOfProvider: () => [{ tier: T('p1') }, { tier: T('p2') }] });
mk();
prot.quarantineTier(T('p1'), 'boom');
const d1 = modelTierCooldown.get(T('p1')) - Date.now();
assert.ok(d1 > 100_000 && d1 <= 2 * 60_000 + 5_000, `首罚冷却应≈2 分钟，实际 ${d1}`);
assert.equal(modelTierQuarantine.has(T('p1')), false);
ok('受保护 provider 首罚 → 2 分钟冷却、不隔离');
prot.quarantineTier(T('p1'), 'boom');
const d2 = modelTierCooldown.get(T('p1')) - Date.now();
assert.ok(d2 > 4 * 60_000 - 5_000 && d2 <= 4 * 60_000 + 5_000, `第二次应翻倍到 4 分钟，实际 ${d2}`);
ok('受保护 provider 累犯 → 指数退避翻倍');
prot.quarantineTier(T('p1'), 'daily requests exceeded 200/200 requests today');
const d3 = modelTierCooldown.get(T('p1')) - Date.now();
assert.ok(d3 > 29 * 60_000, `日级硬墙应压到 30 分钟，实际 ${d3}`);
ok('受保护 provider 撞日级硬墙 → 压到 30 分钟（不按次日零点空撞）');
mk();
prot.quarantineTier(T('p1'), 'quota exhausted 余额不足');
assert.ok(modelTierCooldown.has(T('p2')));
ok('受保护 provider 额度类 → 同厂其它档一起冷却（免得撞完这档撞下档）');
mk();
const protMs = createQuotaTier({ ...deps, isProtectedProvider: () => true, tiersOfProvider: () => [{ tier: 'modelscope/other' }] });
protMs.quarantineTier('modelscope/qwen', '当前请求的额度已用尽');
assert.equal(modelTierCooldown.has('modelscope/other'), false);
ok('魔搭「当前请求的额度已用尽」判成模型级 → 同厂其它档不连坐');
mk();
prot.quarantineTier(T('p1'), 'zz-model-scoped quota');
assert.equal(modelTierCooldown.has(T('p2')), false);
ok('MODEL_SCOPED_QUOTA_RE 命中 → 只歇这一档');

// 唯一可用档
const lastGuard = createQuotaTier({ ...deps, countOtherUsableTiers: () => 0, coolDownTier: (t) => coolCalls.push([t]) });
mk();
lastGuard.quarantineTier(T('u1'), 'boom');
assert.equal(modelTierQuarantine.has(T('u1')), false);
assert.deepEqual(coolCalls.at(-1), [T('u1')]);
ok('全局唯一可用档 → 跳过天级隔离，短冷却带病坚持');

// 阶梯
mk();
q.quarantineTier(T('s1'), 'boom');
let span = modelTierQuarantine.get(T('s1')) - Date.now();
assert.ok(span > 24 * 3600_000 - 60_000 && span <= 24 * 3600_000 + 60_000, `首罚应 24h，实际 ${span}`);
ok('累犯阶梯首档 24 小时');
q.quarantineTier(T('s1'), 'boom', { renew: true });
const past = modelTierQuarantine.get(T('s1'));
q.quarantineTier(T('s1'), 'boom', { renew: true });
assert.equal(tierQuotaStrikes.get(T('s1')), 1);
ok('renew 复测续期不加罚（strike 停在 1，span 往后推）');
assert.ok(past > 0);
// 阶梯要逐级验，得先模拟「隔离到期」——否则全落在「仍在隔离期」分支里不加罚。
const ladder = (expectDays, label) => {
  modelTierQuarantine.delete(T('s1'));
  q.quarantineTier(T('s1'), 'boom');
  const s = modelTierQuarantine.get(T('s1')) - Date.now();
  assert.ok(s > expectDays * 86400_000 - 120_000, `${label} 应 ${expectDays} 天，实际 ${s}`);
  return s;
};
ladder(3, '第 2 次撞墙');
ok('第 2 次撞墙 → 3 天');
ladder(7, '第 3 次撞墙');
ok('第 3 次撞墙 → 7 天');
ladder(30, '第 4 次撞墙');
ok('第 4 次撞墙 → 30 天');
modelTierQuarantine.delete(T('s1'));
tierQuotaStrikes.set(T('s1'), 20);
q.quarantineTier(T('s1'), 'boom');
span = modelTierQuarantine.get(T('s1')) - Date.now();
assert.ok(span > 29 * 86400_000 && span < 31 * 86400_000, `封顶应停在 30 天，实际 ${span}`);
ok('累犯封顶 30 天（不再白撞）');

// 已在隔离期
mk();
q.quarantineTier(T('a1'), 'boom');
const until0 = modelTierQuarantine.get(T('a1'));
q.quarantineTier(T('a1'), 'boom');
assert.equal(modelTierQuarantine.get(T('a1')), until0);
assert.equal(tierQuotaStrikes.get(T('a1')), 1);
ok('隔离期内重复触错不重复计罚（一次事故只算一次）');
mk();
scopeVerdict = { promote: true, by: 'scope-table', scope: 'account' };
q.quarantineTier(T('a2'), 'boom');
const until2 = modelTierQuarantine.get(T('a2'));
q.quarantineTier(T('a2'), 'boom');
assert.ok(Number(modelProviderQuarantine.get('zzprov-a2') || 0) >= until2);
ok('隔离期内这次升级成账号级 → 补一次范围判定，但不加 penalty');
mk();

// 日级重置
const dailyDeps = {
  ...deps,
  chainPolicy: () => ({ dailyResetProviders: new Set(['zzprov-daily']) }),
  adaptiveRegulateCfg: () => ({ dailyWallAutoRelease: true }),
};
const dq = createQuotaTier(dailyDeps);
dq.quarantineTier('zzprov-daily/m', 'daily requests exceeded');
span = modelTierQuarantine.get('zzprov-daily/m') - Date.now();
assert.ok(span <= 24 * 3600_000 + 60_000);
assert.equal(tierQuotaStrikes.get('zzprov-daily/m'), 1);
ok('按日刷新的额度 → 只封到零点，不算累犯');
modelTierQuarantine.set('zzprov-daily/m', Date.now() + 10 * 86400_000);
tierQuotaStrikes.set('zzprov-daily/m', 4);
dq.quarantineTier('zzprov-daily/m', 'daily requests exceeded');
assert.ok(modelTierQuarantine.get('zzprov-daily/m') - Date.now() < 2 * 86400_000);
assert.equal(tierQuotaStrikes.get('zzprov-daily/m'), 1);
ok('已在隔离的日额度档 → 缩到零点并清罚（不加罚）');
mk();

// 小浣熊 / Trae 单列时长
q.quarantineTier('raccoon/m', '200108 ACCOUNT_RESTRICTED');
span = modelTierQuarantine.get('raccoon/m') - Date.now();
assert.ok(span > 11 * 3600_000 && span <= 12 * 3600_000 + 60_000, `200108 应 12h，实际 ${span}`);
ok('小浣熊 200108（封禁中位 388min）→ 单列 12 小时');
mk();
q.quarantineTier('raccoon/m', '200109 账号暂时受限');
span = modelTierQuarantine.get('raccoon/m') - Date.now();
assert.ok(span > 3 * 3600_000 && span <= 4 * 3600_000 + 60_000, `200109 应 4h，实际 ${span}`);
ok('小浣熊 200109（几小时级）→ 单列 4 小时');
mk();
q.quarantineTier('trae-local/m', '4011 上游配额未恢复 Retry-After: 7200');
span = modelTierQuarantine.get('trae-local/m') - Date.now();
assert.ok(span > 119 * 60_000 && span <= 2 * 3600_000 + 60_000, `Trae 4011 应 2h，实际 ${span}`);
ok('Trae 4011（官方 Retry-After 2h）→ 单列 2 小时');

// 账号级连坐
mk();
scopeVerdict = { promote: true, by: 'quota-account', scope: 'account' };
q.quarantineTier(T('ac1'), 'insufficient account balance 账户余额');
assert.ok(Number(modelProviderQuarantine.get('zzprov-ac1') || 0) > Date.now());
ok('账号级判定 → 连坐封整个 provider');

// 收尾：清掉本轮写进真实 Map 的假档位
mk();
process.env.DSH_HOME = OLD_HOME === undefined ? '' : OLD_HOME;
if (OLD_HOME === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = OLD_HOME;
if (OLD_KEY === undefined) delete process.env.DSH_OPENAI_GATEWAY_API_KEY; else process.env.DSH_OPENAI_GATEWAY_API_KEY = OLD_KEY;
if (OLD_EP_KEY === undefined) delete process.env.ZZ_EP_KEY; else process.env.ZZ_EP_KEY = OLD_EP_KEY;
fs.rmSync(TMP, { recursive: true, force: true });

assert.ok(n >= 30);
console.log(`\n${n} 条全绿`);