// 单源判据的直测：bridge-source 的 importsBridgeMain、text-norm 的 normForCompare、
// console-route-deps 的四张装配清单。
//
// 为什么单独一个文件：这三样都是 2026-12-27 从别处收拢/搬出来的「判据与装配」，
// 它们的正确性没法靠调用方兜住——正则漏一种 import 写法、归一化少去一类标点、
// 装配清单少一个键，现场表现都是「某个端点莫名 404 / 某句判重不命中」，
// 排查成本远高于在这里逐条钉死。所以这里只做纯函数直测，不启动 bridge、不碰真状态。
import assert from 'node:assert';
import { importsBridgeMain } from './lib/bridge-source.mjs';
import { normForCompare } from '../src/lib/text-norm.js';
import {
  buildSendUnifiedDeps, buildSessionLifecycleDeps, buildMemoryDeps, buildMediaInspectDeps,
} from '../src/console-routes/console-route-deps.js';

console.log('\n── importsBridgeMain：四种写法都要认 ──');
// 这几条测例是**字符串**，不是真的 import。但仓里的静态闸（check-import-resolution /
// test-impl-dirty-check）会把源码里长得像 import 的字面量当语句去解析，于是报
// 「scripts/bridge.js 不在索引里」。所以路径用常量 + JSON.stringify 拼出来，
// 源码里看不到完整的「import 后紧跟引号」那种写法；改这几条时别图省事写回字面量。
const q = (p) => JSON.stringify(p);
const MAIN = './bridge.js';
const MAIN_UP = '../src/bridge.js';
const HER_INJECT = './reply/her-inject-bridge.js';
const OTHER_MODULE = './other-bridge.js';

const shouldHit = [
  [`import ${q(MAIN)};`, '裸 import（带空格）'],
  [`import${q(MAIN)};`, '裸 import（引号紧跟，无空格）'],
  [`import { x } from ${q(MAIN)};`, 'from'],
  [`import { x } from ${q(MAIN_UP)};`, 'from + 回退一级'],
  [`const b = require(${q(MAIN)});`, 'CJS require'],
  [`const m = await import(${q(MAIN)});`, '动态 import()'],
];
for (const [line, why] of shouldHit) {
  assert.ok(importsBridgeMain(line), `应命中但漏了：${why} → ${line}`);
}
console.log('✓', shouldHit.length, '种写法全部命中');

console.log('\n── importsBridgeMain：不许误伤同后缀与注释 ──');
const shouldMiss = [
  [`import { stash } from ${q(HER_INJECT)};`, '模块名以 -bridge.js 结尾但不是主文件'],
  ['// 见 bridge.js 的注释', '纯注释'],
  [`import { x } from ${q(OTHER_MODULE)};`, '另一个同后缀模块'],
];
for (const [line, why] of shouldMiss) {
  assert.ok(!importsBridgeMain(line), `不该命中却命中了：${why} → ${line}`);
}
console.log('✓', shouldMiss.length, '种不该命中的都没命中');

console.log('\n── normForCompare：去空白/标点/符号，只留字并小写 ──');
assert.strictEqual(normForCompare('我 闭着眼，随你！'), '我闭着眼随你', '中文标点与空白没去掉');
assert.strictEqual(normForCompare('Hello, World!'), 'helloworld', '英文标点或大小写没归一');
assert.strictEqual(normForCompare('—「引号」《书名》…'), '引号书名', '全角标点符号没去掉、汉字不该被吃掉');
assert.strictEqual(normForCompare('「」《》…——""'), '', '纯标点串应归一成空串');
assert.strictEqual(normForCompare('abc　１２３'), 'abc１２３', '全角空格应去掉、全角数字应保留');
assert.strictEqual(normForCompare(null), '', 'null 应归一成空串');
assert.strictEqual(normForCompare(undefined), '', 'undefined 应归一成空串');
// 0 / false 走 `s || ''` 归空串——这是从两个日记模块逐字搬来的既有行为，故意不改：
// 这里比对的是消息文本，不会是数字 0，改成 `??` 只会平白改变口径。
assert.strictEqual(normForCompare(0), '', '0 走 || 归空串（沿用搬来前的行为）');
assert.strictEqual(normForCompare(false), '', 'false 走 || 归空串');
// 两个日记模块共用这一份：同一句在两边必须算出同一结果（否则归属核验与采样去重会各判各的）
assert.strictEqual(normForCompare('别光发害羞，我不猜'), normForCompare('别光发害羞 我不猜'), '空白差异必须抹平');
console.log('✓ 7 条归一化断言全过');

console.log('\n── 四张装配清单：键要齐、getter 要保持函数 ──');
// scope 用 Proxy 兜住任意属性名，这样断言只看「清单里写了哪些键」，不依赖真 bridge 的 scope。
const scope = new Proxy({}, {
  get: (t, k) => (k in t ? t[k] : () => {}),
  set: (t, k, v) => { t[k] = v; return true; },
});
const inner = { readBody: () => {}, sendJson: () => {} };

// 期望键名一律按 sorted 排列后整体比对，不只看数量：数量相同而换错一个键（比如
// getCfg 写成 getCfg2）同样会让端点拿不到依赖，键数断言抓不到这种。
const EXPECT_SEND = ["appendActivity", "applyRepeatGuardV2", "cfg", "cleanOutbound", "getCurrentMode", "getSocialV2State", "isPaused", "log", "modeAllowed", "pickSendMaxChars", "readBody", "recordSentMessagesV2", "resolveAtTargetV2", "resolveReplyTargetV2", "sanitizeOutgoingBubbles", "saveSocialV2State", "scheduleReplyCheckV2", "sendJson", "sendMessagesV2", "shouldBlockSilentReply", "tokenCanSendTo", "unquoteJsonString", "v2ToolEnabled"];
const EXPECT_LIFECYCLE = ["ACTIVITY_LOG", "CONVERSATION_TOKENS", "DSH_CONTROL_TIMEOUT_MS", "KNOWN_AGENT_TOKENS", "STATE_DIR", "api", "bumpSessionEpoch", "canArchiveSession", "cancelAllSocialTimers", "cancelPendingEntry", "cancelSocialTimers", "clearAllSocialV2Timers", "clearSocialV2Timers", "collectors", "drainAllPromptQueues", "drainPromptQueue", "dropPendingWakeKey", "forgetAgentToken", "isOwnerPrivateKey", "log", "markReadCalledKeys", "markRetiredSessionTitle", "messageMediaStore", "modelAppliedSessions", "pending", "pendingSendToolCalls", "queued", "queuedHintAt", "readBody", "reverse", "saveSocialV2State", "saveState", "seenForwardIds", "sendJson", "sendToolSucceededSessions", "sessionPromises", "slangExtractionCooldowns", "slangSubmitTimes", "slangWindows", "social", "socialV2", "state", "toolCallNames", "turnLeaseNoted", "unwrap", "v2TurnStartAt", "wakeConfigMissCount", "wakeConfigUpdatedKeys", "withTimeout"];
const EXPECT_MEMORY = ["agentTokenOk", "appendMemoryV2", "decayImpressions", "decayTopics", "effectiveMaxItems", "experienceConfig", "forgetConfig", "formatMemoryV2", "getSocialV2State", "isImpressionDueForReinforcement", "loadExperiences", "readBody", "readInjectStats", "redactKnownTokensOnly", "reinforceMemory", "saveSocialV2State", "sendJson", "splitTraitText", "stateDir", "v2SessionAllowed", "v2ToolEnabled"];
const EXPECT_MEDIA = ["agentTokenOk", "autoRememberViewed", "cacheModelMedia", "fetchMediaData", "findMessageMedia", "getCfg", "getCurrentMode", "log", "modeAllowed", "pickBestVideoMedia", "sendJson", "v2ToolEnabled", "videoMediaToImageParts"];

const cases = [
  ['统一发送', buildSendUnifiedDeps(scope, inner), EXPECT_SEND],
  ['会话生命周期', buildSessionLifecycleDeps(scope, inner), EXPECT_LIFECYCLE],
  ['memory', buildMemoryDeps(scope, inner), EXPECT_MEMORY],
  ['媒体查询', buildMediaInspectDeps(scope, inner), EXPECT_MEDIA],
];
for (const [name, deps, want] of cases) {
  assert.deepStrictEqual(
    Object.keys(deps).sort(),
    want,
    `${name} 依赖清单与期望不一致（少一个键就是端点拿不到依赖，换错一个键同样是拿不到）`,
  );
}
console.log('✓ 四张清单键名', cases.map(([n, , w]) => `${n} ${w.length}`).join(' / '));

// getter 必须还是函数：这些值每轮都变，装配时拷成值就是永久旧值。
const send = cases[0][1];
const life = cases[1][1];
const mem = cases[2][1];
const media = cases[3][1];
assert.strictEqual(typeof send.getCurrentMode, 'function', 'currentMode 必须是 getter');
assert.strictEqual(typeof send.isPaused, 'function', 'socialV2.paused 必须是 getter');
assert.strictEqual(typeof life.bumpSessionEpoch, 'function', 'sessionEpoch 自增必须是回调');
assert.strictEqual(typeof mem.experienceConfig, 'function', 'experienceConfig 必须是闭包');
assert.strictEqual(typeof mem.forgetConfig, 'function', 'forgetConfig 必须是闭包');
assert.strictEqual(typeof media.getCfg, 'function', 'cfg 必须是 getter');
assert.strictEqual(typeof media.getCurrentMode, 'function', 'currentMode 必须是 getter');
console.log('✓ 7 个 getter/闭包都还是函数');

// 局部参数必须原样透传，不能被 scope 上的同名值顶掉
assert.strictEqual(send.sendJson, inner.sendJson, 'sendJson 应透传局部实参');
assert.strictEqual(life.readBody, inner.readBody, 'readBody 应透传局部实参');
console.log('✓ 局部参数透传正常');

console.log('\n✓ 单源判据直测全部通过');
