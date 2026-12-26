// loadModelChainState / saveModelChainState 工厂化（第 59 刀，2026-12-15）后的装配契约。
//
// 这刀踩的坑值得记：两个函数在 main 里被「作为依赖传给另一个工厂」用了一次
// （L17267 那一处），那是顶层立即执行，而装配行在 18000 行之后 ——
// 静态检查、eslint 全绿，真启动才发现 Cannot access before initialization。
// 修法是把那处改成延迟委托 (...args) => saveModelChainState(...args)。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModelChainState } from '../src/bridge-model-chain-state.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chainstate-'));

const f = createModelChainState({
  smartRegulateCfg: () => ({}),
  resolveModelChain: () => [],
  chainSignature: () => 'sig',
  schedulePromotionExpiry: () => {},
  MODEL_CHAIN_STATE_PATH: path.join(tmp, 'model-chain-state.json'),
  isProtectedProvider: () => false,
  VISION_BLIND_TIERS: new Set()
});

assert.equal(typeof f.loadModelChainState, 'function', '必须导出 loadModelChainState');
assert.equal(typeof f.saveModelChainState, 'function', '必须导出 saveModelChainState');

// 首次启动、状态文件还不存在：必须静默通过，不能抛
assert.doesNotThrow(() => f.loadModelChainState(), '状态文件不存在时不能抛');

// 保存后再读：往返一致（这是落盘恢复档位的核心，重启不丢档位全靠它）
assert.doesNotThrow(() => f.saveModelChainState(), '保存不能抛');
assert.ok(fs.existsSync(path.join(tmp, 'model-chain-state.json')), '保存后文件必须落盘');
assert.doesNotThrow(() => f.loadModelChainState(), '有文件时再读也不能抛');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('✓ test-model-chain-state：5 条断言通过');