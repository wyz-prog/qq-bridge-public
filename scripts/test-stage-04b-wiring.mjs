// bridge-stage-04b.js 阶段函数装配 + 包装函数直测（全用临时目录/桩依赖，不跑真实桥接、不碰生产 state/）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStage04b } from '../src/bridge-stage-04b.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-s04b-'));
let savedAt = 0;
const preds = { quota: false, throttle: false, hard: false, gated: false, transport: false, capacity: false, route: false };
const scope = {
  STATE_DIR: tmp,
  cfg: {},
  log: () => {},
  logThrottled: () => {},
  providerOf: (t) => String(t).split('/')[0],
  isTierQuotaExhausted: () => preds.quota,
  isTierThrottled: () => preds.throttle,
  isTierHardFail: () => preds.hard,
  isAccountGatedTier: () => preds.gated,
  isTransportFailure: () => preds.transport,
  isCapacityErrorMsg: () => preds.capacity,
  isModelRouteErrorMsg: () => preds.route,
  saveModelChainState: () => { savedAt += 1; },
  TIER_FINGERPRINTS: [['hfapi', /hfapi/i], ['zhipu', /zhipu/i]],
  providerFromErrorType: () => 'unknown',
  tierHealthSavedAt: 0,
  readJsonSafe: () => ({}),
  atomicWriteJson: () => {},
  DESKTOP_PICKER_STATUS_PATH: path.join(tmp, 'picker.json'),
  DESKTOP_PICKER_FRESH_MS: 60000,
  loadManualPins: () => ({}),
  tierLoadSnapshot: () => ({}),
  modelChainCursor: { index: 0 },
  resolveModelChain: () => [],
  tierConcurrencyLimit: () => 2,
  providerConcurrencyLimit: () => 2,
  currentContextTokens: () => 1000,
  chainPolicy: {},
  isTierBlocked: () => false,
  modelWindowOf: () => 100000,
  state: {},
  turnLastEventAt: {},
  TIER_CONCURRENCY_ACTIVE_MS: 60000,
  manualPinsCache: null,
  MANUAL_PIN_FILE: path.join(tmp, 'pins.json'),
  sessionModelReadCache: new Map(),
  SESSION_MODEL_READ_TTL_MS: 1000,
  api: {},
  fetchModelCatalog: async () => ({ result: { ok: true, value: { catalog: { groups: [] } } } }),
  dynamicTierCatalog: {},
  raccoonOfficialCache: new Map(),
  QUOTA_MONITOR_PATH: path.join(tmp, 'quota.json'),
  quotaMonitorState: {},
  DYNAMIC_CATALOG_PROVIDERS: new Set(['zhipu']),
  withTimeout: async (p) => p,
};

assert.equal(await runStage04b({ scope }), false);
ok('runStage04b 装配完返回 false，把函数挂到 scope');
assert.equal(typeof scope.resolveQuarantineScope, 'function');
assert.equal(typeof scope.quotaRatioOf, 'function');
assert.equal(typeof scope.parkOnAllFailed, 'function');

preds.route = true;
assert.equal(scope.isModelSideReject('模型级错误'), true);
preds.route = false;
assert.equal(scope.isModelSideReject('普通错误'), false);
ok('isModelSideReject 汇总七类判据：任一条命中即为模型侧');

scope.scheduleTierHealthSave();
assert.equal(savedAt, 1);
const wrappedAt = scope.tierHealthSavedAt;
scope.scheduleTierHealthSave();
assert.equal(savedAt, 1, '30s 内不重复存盘');
assert.equal(typeof wrappedAt, 'number');
ok('scheduleTierHealthSave 30 秒节流');

assert.equal(scope.fingerprintProviderOf('hfapi 401'), 'hfapi');
assert.equal(scope.fingerprintProviderOf('无特征文本'), 'unknown');
ok('fingerprintProviderOf 按指纹表归 provider，认不出回落');

const smart = scope.smartRegulateCfg();
assert.equal(typeof smart, 'object');
assert.equal(smart.enabled, true);
ok('smartRegulateCfg 默认配置可读');
assert.equal(typeof scope.providerConcurrencyLimit(), 'number');
ok('providerConcurrencyLimit 返回数值');
scope.adaptiveRegulateCfg();
ok('adaptiveRegulateCfg 包装可调用不抛');

assert.equal(typeof scope.applyPinnedChain('k'), 'string');
assert.equal(typeof scope.tightenProviderConcurrency('p'), 'boolean');
scope.tightenChainRate('deepseek', 1);
assert.equal(typeof scope.resolveSessionModel({}), 'object');
ok('applyPinnedChain / tightenProviderConcurrency / tightenChainRate / resolveSessionModel 包装可用');

assert.equal(typeof scope.otherFailureKeysOf('p'), 'number');
assert.equal(typeof scope.attributeFailureTier('hfapi 401'), 'object');
assert.equal(typeof scope.tierConcurrencyLimit('p/m'), 'undefined');
ok('otherFailureKeysOf / attributeFailureTier / tierConcurrencyLimit 包装可用');

assert.equal(typeof scope.quotaRatioOf('p'), 'object');
assert.equal(typeof scope.desktopPickerStatus(), 'object');
assert.equal(typeof scope.setManualPin('k', {}), 'object');
assert.equal(typeof scope.raccoonOfficialModels(), 'object');
assert.equal(typeof scope.readRaccoonCredential(), 'object');
scope.loadQuotaMonitorState();
scope.avoidRateLimitedTier('p/m');
scope.avoidSaturatedTier('p/m');
ok('quotaRatioOf / desktopPickerStatus / setManualPin / raccoonOfficialModels / readRaccoonCredential / avoid* 包装可调用');
const groups = await scope.dynamicCatalogGroups();
assert.equal(typeof groups, 'object');
ok('dynamicCatalogGroups 在桩网络下可调用');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${n} 条全绿`);