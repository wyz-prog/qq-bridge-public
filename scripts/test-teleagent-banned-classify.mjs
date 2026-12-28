#!/usr/bin/env node
// test-teleagent-banned-classify.mjs — 天翼账号封禁错误分类回归（2026-12-22）。
//
// 起因：teleagent 40109/40105 走 HTTP 401，旧分类兜底归 auth（密钥失效），
// 文案被当成「换号/重登」，封禁期再探只会加重风控。本用例守两件事：
//   1. 40109 / current user is banned / 40105 / 疑似攻击 → 判 banned；
//   2. 40108 含义未核实，不得误判 banned；普通 401/429/402 也不得命中 banned。
// 分类顺序：banned 必须排在 401/403 auth 兜底之前。
//
// 2026-12-22 改造：原来是 readBridgeSource + cutFunction 抽 06c 外壳里的源码文本喂 new Function ——
// 函数确实执行了，但覆盖记在匿名脚本上，src/bridge-stage-06c.js 一分不涨，门禁被摊薄判红。
// 判定已搬进 src/gateway/fail-classify.js，这里改成真 import，测的就是真文件真覆盖。
import assert from 'node:assert/strict';
import { isTeleagentBanned, createGatewayFailureClassifier } from '../src/gateway/fail-classify.js';

let pass = 0;
const fails = [];
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fails.push(`${name}\n    ${e.message}`); console.log(`  ✗ ${name}\n    ${e.message}`); }
}

// 桩：默认什么都不命中，只让被断言的那一层命中，用来验分类顺序。
const classifyStub = (over = {}) => createGatewayFailureClassifier({
  isContentRefusal: () => false,
  isUpstreamBillingWall: () => false,
  isTierQuotaExhausted: () => false,
  isTierThrottled: () => false,
  ...over,
});
const classify = classifyStub();

const BANNED_SAMPLES = [
  ['40109 确认封禁', 'teleagent: HTTP 401 code=40109 current user is banned'],
  ['40109 等号纯码（归一化文案，无文本兜底）', 'teleagent: HTTP 401 code=40109'],
  ['40109 冒号无引号', 'teleagent: HTTP 401 code:40109'],
  ['40109 JSON 形态', '{"code":"40109","message":"current user is banned"}'],
  ['40105 等号纯码（归一化文案）', 'teleagent: HTTP 401 code=40105'],
  ['40105 疑似攻击', 'code 40105 疑似攻击'],
  ['40105 纯码', '{"code":"40105","message":"risk"}'],
  ['中文疑似攻击', '触发风控：疑似攻击，请稍后再试'],
];
const SAFE_SAMPLES = [
  ['40108 含义未核实，不判封禁', 'teleagent: HTTP 401 code=40108'],
  ['普通 401 密钥失效', '401 invalid api key'],
  ['429 限流', '429 code 1305 该模型当前访问量过大'],
  ['402 额度耗尽', '402 Usage limit reached'],
];

console.log('\n[1] 账号封禁码段命中 banned（判定 + 分类两层）');
for (const [name, text] of BANNED_SAMPLES) {
  check(name, () => {
    assert.equal(isTeleagentBanned(text), true, `isTeleagentBanned 应命中：${text}`);
    assert.equal(classify(401, text), 'banned', `401 文本应归 banned：${text}`);
  });
}

console.log('\n[2] 非封禁报文不得命中 banned');
for (const [name, text] of SAFE_SAMPLES) {
  check(name, () => {
    assert.equal(isTeleagentBanned(text), false, `isTeleagentBanned 不应命中：${text}`);
    assert.notEqual(classify(401, text), 'banned', `401 文本不得归 banned：${text}`);
  });
}

console.log('\n[3] 分类顺序：banned 排在 401/403 auth 兜底之前');
check('banned 优先于 auth 兜底', () => {
  assert.equal(classify(401, 'code=40109'), 'banned');
  assert.equal(classify(403, 'code=40109'), 'banned');
  assert.equal(classify(401, '401 invalid api key'), 'auth');
  assert.equal(classify(403, '403 forbidden'), 'auth');
});
check('额度墙优先于 banned 与 auth', () => {
  const quota = classifyStub({ isUpstreamBillingWall: () => true });
  assert.equal(quota(403, 'HTTP 403 code=112 pricingUrl https://qoder.com.cn/pricing'), 'quota');
});
check('内容拒绝与限流各自先命中', () => {
  assert.equal(classifyStub({ isContentRefusal: () => true })(401, 'x'), 'content');
  assert.equal(classifyStub({ isTierThrottled: () => true })(429, 'x'), 'throttle');
  assert.equal(classifyStub({ isTierQuotaExhausted: () => true })(402, 'x'), 'quota');
});
check('其余状态码落到 client/server/hard', () => {
  assert.equal(classify(400, 'bad request'), 'client');
  assert.equal(classify(404, 'not found'), 'client');
  assert.equal(classify(422, 'unprocessable'), 'client');
  assert.equal(classify(500, 'boom'), 'server');
  assert.equal(classify(200, 'weird'), 'hard');
});

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项失败`);
  // 不用 process.exit：node --test 里测试自己强退会把整文件判成 failed 并吞掉其它输出。
  process.exitCode = 1;
} else {
  console.log(`\n结果：${pass} 通过 / 0 失败`);
}
