// tier-capability 直测：通道能力注册表是「一档能不能调工具」的单一真相源（2026-12-20）。
// 为什么单独有这份：三处（沉底 stage-04、健康排序 gateway-routing、对账闸 check-chain-tool-calling）
// 都从这个文件取判据，判据漂了的表现是「工具明明挂了，模型却从来没调过」——这种故障不看代码看不出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECT_TEXT_PROVIDERS,
  tierSupportsTools,
  isNoToolTier,
  staticNoToolSet,
  ledgerTextOnlySet,
} from '../src/tier/tier-capability.js';

test('直连纯文本通道一律判不能调工具（理由要能区分来源）', () => {
  for (const p of DIRECT_TEXT_PROVIDERS) {
    const r = tierSupportsTools(p, 'any-model');
    assert.equal(r.supportsTools, false, `${p} 走逆向直连旁路，body 不带 tools，必须判不能调`);
    assert.equal(r.reason, 'direct-text-channel');
    assert.equal(r.tier, `${p}/any-model`, 'tier 归一成 provider/model');
  }
});

test('判据优先级：直连通道声明 > 静态名单 > 台账实测', () => {
  const staticNoTool = staticNoToolSet(['raccoon/x', 'cheap/y']);
  const ledgerTextOnly = new Set(['raccoon/x', 'cheap/y', 'ledger/z']);
  // 静态名单与台账都点名 raccoon/x，但它是直连通道，理由必须是最高优先那一层
  assert.equal(tierSupportsTools('raccoon', 'x', { staticNoTool, ledgerTextOnly }).reason, 'direct-text-channel');
  // 非直连但在静态名单里 → 静态名单这一层
  assert.equal(tierSupportsTools('cheap', 'y', { staticNoTool, ledgerTextOnly }).reason, 'static-noTool');
  // 只在台账里 → 台账这一层
  assert.equal(tierSupportsTools('ledger', 'z', { staticNoTool, ledgerTextOnly }).reason, 'ledger-text-only');
});

test('三处都没点名就放行，且 isNoToolTier 与主判据互为反义', () => {
  const ctx = { staticNoTool: staticNoToolSet(['cheap/y']), ledgerTextOnly: new Set() };
  const ok = tierSupportsTools('main', 'm1', ctx);
  assert.equal(ok.supportsTools, true);
  assert.equal(ok.reason, 'ok');
  assert.equal(isNoToolTier('main', 'm1', ctx), false);
  assert.equal(isNoToolTier('cheap', 'y', ctx), true, '静态名单里的档要判成纯文本兜底');
});

test('静态名单归一：逐项 trim、滤空串、非数组当空', () => {
  assert.deepEqual([...staticNoToolSet([' a/b ', '', null, 'c/d'])], ['a/b', 'c/d']);
  assert.equal(staticNoToolSet(undefined).size, 0);
  assert.equal(staticNoToolSet('a/b').size, 0, '传字符串不该被当成列表逐字符拆开');
});

test('provider/model 缺失也不崩，归一成空串拼出来的 key', () => {
  const r = tierSupportsTools(undefined, undefined);
  assert.equal(r.supportsTools, true);
  assert.equal(r.tier, '/');
});

test('台账第三源：只收时效内的 text-only，排除别名与其他 verdict', () => {
  const now = Date.now();
  const isoNow = new Date(now).toISOString();
  const isoOld = new Date(now - 8 * 24 * 3600 * 1000).toISOString();
  const ledger = {
    'our-free-model/iceman-free': { verdict: 'text-only', at: isoNow },
    'qqbridge-qoder/qfmodel': { verdict: 'text-only', at: isoNow },
    'teleai/xing4.1-preview': { verdict: 'tool', at: isoNow },
    'gwchat/private': { verdict: 'text-only', at: isoNow },
    'old/stale': { verdict: 'text-only', at: isoOld },
  };
  const set = ledgerTextOnlySet(ledger, { now, maxAgeMs: 7 * 24 * 3600 * 1000 });
  assert.ok(set.has('our-free-model/iceman-free'), '时效内 text-only 要进沉尾集');
  assert.ok(set.has('qqbridge-qoder/qfmodel'), '时效内 text-only 要进沉尾集');
  assert.equal(set.has('teleai/xing4.1-preview'), false, 'tool 档不进');
  assert.equal(set.has('gwchat/private'), false, '网关别名不进');
  assert.equal(set.has('old/stale'), false, '超时效剔除');
});

test('台账第三源：空/坏台账 fail-open 返回空集，不崩', () => {
  assert.equal(ledgerTextOnlySet(null).size, 0);
  assert.equal(ledgerTextOnlySet(undefined).size, 0);
  assert.equal(ledgerTextOnlySet("nope").size, 0);
  assert.equal(ledgerTextOnlySet({}).size, 0);
});
