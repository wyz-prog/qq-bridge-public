#!/usr/bin/env node
// test-failure-classify.mjs — 上游失败分类回归（2026-11-15）。
//
// 起因是 01:13:13 那次真实事故：
//   InferHub.ModelArts.81011.403 抱歉，我无法提供关于您提问内容的建议。作为 AI 编程助手…
// 华为云把「内容审核拒绝」也做成 403，被 TIER_HARD_RE 里的 `\b403\b` 抓成硬故障，
// 于是 codearts 整个 provider 被隔离 24 小时 → 私聊链两档全灭 → 回落群聊链 zhipu →
// 撞回「私聊与群聊抢智谱 2 路并发」这个私聊链本来要躲开的问题。
//
// 这里跑的是 src/bridge.js 里**同一份**实现（切函数段 + new Function 注入），不手抄逻辑。
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 换行符归一（2026-12-03 修）：src/bridge.js 现为 CRLF，而下面 sliceConst 用 '；\n' 这类
// LF 锚点找常量结尾 → CRLF 下切不到，表现为「TIER_QUOTA_RE 没有以 ; 收尾」的假红。
// 读入后统一成 LF 再切片，只改本用例取文本的方式，不动产品文件。
const src = bridgeSource().replace(/\r\n/g, '\n');

let pass = 0;
const fails = [];
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fails.push(`${name}\n    ${e.message}`); console.log(`  ✗ ${name}\n    ${e.message}`); }
}

// 2026-12-02：isTierQuotaExhausted / isTierHardFail 现在会调 isUpstreamBillingWall
// （住在 src/quota-scope-policy.js）。不把它带进 sandbox，就是
// 'isUpstreamBillingWall is not defined' → 整套分类用例假红（与 11-18 补
// TIER_TRANSPORT_RE 是同一类问题：跨文件的判据没跟着搬进来）。
// 这里用 import 直接拿真源，而不是再写一套切片器：那份正则字面量后面紧跟
// JSDoc 里的 {string}，按花括号配平会切出半截（12-02 踩过一次）。
const { isUpstreamBillingWall } = await import(
  pathToFileURL(path.join(ROOT, 'src', 'quota-scope-policy.js')).href
);
const { createIsTierQuotaExhausted } = await import(pathToFileURL(path.join(ROOT, 'src', 'bridge-is-tier-quota-exhausted.js')).href);
const { createIsTierHardFail } = await import(pathToFileURL(path.join(ROOT, 'src', 'bridge-is-tier-hard-fail.js')).href);
const islandsExports = await import(pathToFileURL(path.join(ROOT, 'src', 'bridge-islands-core.js')).href);
const scope = {
  TIER_THROTTLE_RE: islandsExports.TIER_THROTTLE_RE,
  TIER_QUOTA_RE: islandsExports.TIER_QUOTA_RE,
  TIER_TRANSPORT_RE: islandsExports.TIER_TRANSPORT_RE,
  TIER_CONTENT_REFUSAL_RE: islandsExports.TIER_CONTENT_REFUSAL_RE,
  TIER_HARD_RE: islandsExports.TIER_HARD_RE,
};
const mod = {
  isTierQuotaExhausted: createIsTierQuotaExhausted({ isUpstreamBillingWall, ...scope }),
  isTierHardFail: createIsTierHardFail({ isUpstreamBillingWall, ...scope }),
  isTierThrottled(msg) { const s = String(msg ?? ''); if (scope.TIER_TRANSPORT_RE.test(s)) return false; if (scope.TIER_QUOTA_RE.test(s)) return false; return scope.TIER_THROTTLE_RE.test(s); },
  isContentRefusal(msg) { const s = String(msg ?? ''); if (scope.TIER_TRANSPORT_RE.test(s)) return false; if (scope.TIER_QUOTA_RE.test(s)) return false; return scope.TIER_CONTENT_REFUSAL_RE.test(s); },
};

// 线上原文，逐字抄自 state/bridge.log.1 第 1789-1791 行。
const HUAWEI_REFUSAL = 'InferHub.ModelArts.81011.403 抱歉，我无法提供关于您提问内容的建议。作为 AI 编程助手，我更擅长协助您处理代码编写、代码调试、架构';

console.log('\n[1] 内容拒答：认得出来，且不再算硬故障');
check('华为云 ModelArts 403 拒答 → isContentRefusal=true', () => {
  assert.strictEqual(mod.isContentRefusal(HUAWEI_REFUSAL), true);
});
check('华为云 403 拒答 → isTierHardFail=false（这条就是修的那一刀）', () => {
  assert.strictEqual(mod.isTierHardFail(HUAWEI_REFUSAL), false,
    '还返回 true 的话，codearts 会再被整家隔离 24 小时');
});
check('OpenAI 风格 content_policy_violation → 也算拒答', () => {
  assert.strictEqual(mod.isContentRefusal('403 Your request was rejected: content_policy_violation'), true);
  assert.strictEqual(mod.isTierHardFail('403 Your request was rejected: content_policy_violation'), false);
});
check('中文「内容审核/安全审核」文案 → 算拒答', () => {
  assert.strictEqual(mod.isContentRefusal('400 内容审核未通过，请调整后重试'), true);
  assert.strictEqual(mod.isContentRefusal('输出被安全审核拦截'), true);
});

console.log('\n[2] 真鉴权失败不能被这条新规则放过（保护没被削弱）');
check('裸 403 Forbidden → 仍是硬故障', () => {
  assert.strictEqual(mod.isContentRefusal('403 Forbidden'), false);
  assert.strictEqual(mod.isTierHardFail('403 Forbidden'), true);
});
check('invalid api key / 401 → 仍是硬故障', () => {
  assert.strictEqual(mod.isTierHardFail('401 invalid api key'), true);
  assert.strictEqual(mod.isTierHardFail('Incorrect API key provided'), true);
});
check('模型下线 → 仍是硬故障', () => {
  assert.strictEqual(mod.isTierHardFail('404 no such model: glm-9'), true);
});

console.log('\n[3] 既有分类优先级没动');
check('智谱 1305「访问量过大」→ throttle，不是 hard', () => {
  assert.strictEqual(mod.isTierThrottled('429 code 1305 该模型当前访问量过大'), true);
  assert.strictEqual(mod.isTierHardFail('429 code 1305 该模型当前访问量过大'), false);
});
check('额度耗尽（Usage limit reached）→ quota，压过 throttle 与拒答', () => {
  const q = '402 Usage limit reached';
  assert.strictEqual(mod.isTierQuotaExhausted(q), true);
  assert.strictEqual(mod.isTierThrottled(q), false);
  assert.strictEqual(mod.isContentRefusal(q), false);
});
check('同时含 403 与额度文案 → 归额度，不归拒答（保持原判定顺序）', () => {
  const both = '403 余额不足';
  assert.strictEqual(mod.isTierQuotaExhausted(both), true);
  assert.strictEqual(mod.isContentRefusal(both), false);
});

console.log('\n[4] 源码不变量：拒答走「只降档、不罚档」这条路');
// 这一段不是一个函数而是一串分支（都在同一个失败处理里），按首尾标记切：
// 从 penaltyName 那行到「④ 其余」分支之前。
// 锚点只认「penaltyName 从 attr.tier 取值」这个语义，不绑整行字面量：
// 11-20 源码在 compactionFailed 后又加了 !compactionQuota（压缩额度耗尽不该罚档），
// 旧断言绑死全文 → 产品侧合法加守卫反而把测试跑红（同 11-15「取证挂滚动窗口」教训）。
const penaltyDecl = /const penaltyName = [^\n]*String\(attr\.tier \|\| ''\);/;
const penaltyMatch = penaltyDecl.exec(src);
assert.ok(penaltyMatch, '源码里找不到 penaltyName 声明（或不再从 attr.tier 取值）');
const hStart = penaltyMatch.index;
const hEnd = src.indexOf('// ④ 其余（连接中断', hStart);
assert.ok(hEnd > hStart, '源码里找不到 ④ 其余 分支的锚点');
const handler = src.slice(hStart, hEnd);
// 2026-11-18 口径更新：守卫后来又加了两道（模态拒收 modalityRefused、
// 通道类失败 transportFailed），源码里的条件现在是
//   if (penaltyName && !contentRefused && !modalityRefused && !transportFailed)
// 断言不能写死成只有 !contentRefused —— 那样等于逼着产品侧把新守卫删掉，
// 方向反了。红线的语义（拒答绝不入账）一个字没变，产品侧反而更严，
// 所以这里放宽成「必须含 !contentRefused，后面允许再挂更多 !xxx」。
const NOTE_TIER_GUARD = /if \(penaltyName && !contentRefused(?: && !\w+)*\) noteTierFailure\(penaltyName\)/;
const OUTCOME_GUARD = /if \(penaltyName && !contentRefused(?: && !\w+)*\) recordTierOutcome\(/;
check('主失败处理里真切了 contentRefused，并把拒答排除在记账之外', () => {
  assert.ok(/const contentRefused = .*isContentRefusal\(msg\)/.test(handler), '没切出 contentRefused');
  assert.ok(NOTE_TIER_GUARD.test(handler),
    'noteTierFailure 没加守卫 → 健康分会掉，等于用「一个提问被拒」惩罚完好的 provider');
  assert.ok(OUTCOME_GUARD.test(handler),
    'recordTierOutcome 没加守卫 → 事件账本里记成 hard');
});
check('拒答分支存在、且排在硬故障分支之前、且不隔离不冷却', () => {
  const iRefusal = handler.indexOf('if (contentRefused) {');
  const iHard = handler.indexOf('// ③ 硬故障：键失效 / 模型下线');
  assert.ok(iRefusal > 0, '没有独立的拒答分支，会掉进硬故障或容量类');
  assert.ok(iHard > iRefusal, '拒答分支必须排在硬故障之前');
  assert.ok(/return switchAway\('内容拒答'\)/.test(handler), '拒答必须立刻降档');
  // 2026-11-18：这段范围里现在还夹着「模态拒收」分支（③''），
  // 它的**注释**里写了 "会走 quarantineTier"（讲的是如果顺序排错会怎样），
  // 但那是散文不是代码。断言只该管真代码，所以先剥掉 // 注释再查禁用词，
  // 否则每次加说明文字都会假红 —— 削弱的是断言精度，不是红线本身。
  const block = handler.slice(iRefusal, iHard).replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/quarantineTier|quarantineProvider|coolDownTier/.test(block),
    `拒答分支里不许出现隔离/冷却：${block.slice(0, 200)}`);
});

console.log(`\n结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { for (const f of fails) console.log(`失败：${f}`); process.exit(1); }
