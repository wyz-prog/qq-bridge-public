// resolveModelChainBase 工厂化（第 61 刀，2026-12-15）后的装配契约。
// 这是这一批里注入面最干净的：无 import、无顶层依赖，只要 1 个函数 + 2 个状态。
import assert from 'node:assert/strict';
import { createChainResolve } from '../src/bridge-chain-resolve.js';

const f = createChainResolve({
  dropExpiredLimitedFree: (tiers) => tiers,
  cfg: {},
  SELF_PAID_PROVIDERS: new Set(['deepseek-account'])
});

assert.equal(typeof f.resolveModelChainBase, 'function', '必须导出 resolveModelChainBase');

// 返回必须是数组：调用方直接 .filter/.map，返回 undefined 会在上层炸
const out = f.resolveModelChainBase('group:test');
assert.ok(Array.isArray(out), '必须返回数组');

// 2026-12-22 回归：桥侧直连档（loomy-direct）由网关专属直连分支承接，
// 链解析层不再摘除它——private 链里写了就必须保留在结果里。
const f2 = createChainResolve({
  dropExpiredLimitedFree: (tiers) => tiers,
  cfg: {
    dsh: {
      privateChain: [
        { provider: 'modelscope', model: 'Qwen/Qwen3.8-27B' },
        { provider: 'loomy-direct', model: 'deepseek-v4-flash-0731' },
        { provider: 'qqbridge-lingxi', model: 'lx' },
      ],
    },
  },
  SELF_PAID_PROVIDERS: new Set(['deepseek-account']),
});
const priv = f2.resolveModelChainBase('private:test');
assert.ok(
  priv.some((e) => e.provider === 'loomy-direct' && e.model === 'deepseek-v4-flash-0731'),
  '直连档 loomy-direct 必须保留在解析后的私聊链上（不再被链解析层摘除）'
);
assert.ok(
  priv.some((e) => e.provider === 'wps-lingxi' && e.model === 'lx'),
  '投影名链档解析后必须归一到宿主旧名 wps-lingxi'
);

const unknown = f2.resolveModelChainBase('weird:9');
assert.ok(!unknown.some((e) => e.provider === 'loomy-direct'), '未知场所键不走私聊专属链');

// 缺依赖必须早失败
assert.throws(() => createChainResolve({}), /缺失：工厂化模块依赖必须全部注入/, '缺依赖必须抛');

console.log('✓ test-chain-resolve：6 条断言通过');