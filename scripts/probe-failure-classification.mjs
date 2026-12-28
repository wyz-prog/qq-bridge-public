#!/usr/bin/env node
/**
 * 失败分类回归探针（2026-11-15）。
 *
 * 为什么要有它：`handleModelFailure` 的四五个桶全是一堆正则 + 判定顺序，
 * 顺序错一位就是「一个无关的 401 封掉一整个 provider 一天」（17:54:44 现场）。
 * 这个脚本**直接从 src/bridge.js 里抠出真实的正则源码**再跑，不在脚本里抄一份，
 * 所以桥接改了正则它立刻跟着变，不会漂移成「测试自己骗自己」。
 *
 * 用法：node scripts/probe-failure-classification.mjs
 * 退出码 0 = 全部通过；1 = 有断言失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// 2026-12-19：原来只读 src/bridge.js。Tier 失败分类用的几条正则（TIER_QUOTA_RE / TIER_THROTTLE_RE …）
// 随模块拆分搬到了 bridge-islands-core.js / bridge-is-tier-*.js，只读 bridge.js 就「源码里找不到」。
// 改成拼全文（bridge.js + 全部 src 模块），grab() 的判据不变：这些正则必须能在线上源码里被抠出来。
const SRC_DIR = path.resolve(here, '..', 'src');
const text = [
  fs.readFileSync(path.join(SRC_DIR, 'bridge.js'), 'utf8'),
  ...fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(SRC_DIR, f), 'utf8')),
].join('\n// ══ next module ══\n');

/** 从源码里抠 `const NAME = /.../i;` 的正则字面量（含 flags）。 */
function grab(name) {
  const re = new RegExp(`const\\s+${name}\\s*=\\s*/((?:\\\\.|\\[(?:\\\\.|[^\\]\\\\])*\\]|[^/\\\\\\n])+)/([gimsuy]*)\\s*;`);
  const m = re.exec(text);
  if (!m) throw new Error(`源码里找不到 ${name}`);
  return new RegExp(m[1], m[2]);
}

const TIER_QUOTA_RE = grab('TIER_QUOTA_RE');
const TIER_THROTTLE_RE = grab('TIER_THROTTLE_RE');
const TIER_HARD_RE = grab('TIER_HARD_RE');
const TIER_CONTENT_REFUSAL_RE = grab('TIER_CONTENT_REFUSAL_RE');
const TIER_TRANSPORT_RE = grab('TIER_TRANSPORT_RE');
// 2026-11-17 新增：模态拒收（这一档不收图片）。它必须排在硬故障之前判，
// 否则 `does not support image input` 会走 quarantineTier 把这一档封到次日零点。
const IMAGE_MODALITY_RE = grab('IMAGE_MODALITY_RE');
const MODEL_ROUTE_ERROR_RE = grab('MODEL_ROUTE_ERROR_RE');

// ── 与 src/bridge.js 保持同构的判定函数（只做判定，不碰状态）──────────────────
const isTransportFailure = (m) => TIER_TRANSPORT_RE.test(String(m ?? ''));
const isTierQuotaExhausted = (m) => {
  const s = String(m ?? '');
  if (TIER_TRANSPORT_RE.test(s)) return false;
  return TIER_QUOTA_RE.test(s);
};
const isTierThrottled = (m) => {
  const s = String(m ?? '');
  if (TIER_TRANSPORT_RE.test(s)) return false;
  if (TIER_QUOTA_RE.test(s)) return false;
  return TIER_THROTTLE_RE.test(s);
};
const isTierHardFail = (m) => {
  const s = String(m ?? '');
  if (TIER_TRANSPORT_RE.test(s)) return false;
  if (TIER_QUOTA_RE.test(s)) return false;
  if (TIER_CONTENT_REFUSAL_RE.test(s)) return false;
  return TIER_HARD_RE.test(s);
};
const isContentRefusal = (m) => {
  const s = String(m ?? '');
  if (TIER_TRANSPORT_RE.test(s)) return false;
  if (TIER_QUOTA_RE.test(s)) return false;
  return TIER_CONTENT_REFUSAL_RE.test(s);
};
const isImageModalityReject = (m) => {
  const s = String(m ?? '');
  if (TIER_TRANSPORT_RE.test(s)) return false;
  if (TIER_QUOTA_RE.test(s)) return false;
  return IMAGE_MODALITY_RE.test(s);
};
const isModelRouteErrorMsg = (m) => MODEL_ROUTE_ERROR_RE.test(String(m ?? ''));

// ── 归因（同构）：TIER_FINGERPRINTS 也从源码抠 ────────────────────────────────
// 2026-12-19：指纹表在拆分后写成 `scope.TIER_FINGERPRINTS = [`，收尾缩进也不再固定两格。
// 判据放宽成「const 或 scope. 前缀 + 任意缩进的 ]; 收尾」，数组内容与跑法都不变。
const fpBlock = /(?:const|scope\.)\s*TIER_FINGERPRINTS\s*=\s*\[([\s\S]*?)\n\s*\];/.exec(text);
if (!fpBlock) throw new Error('源码里找不到 TIER_FINGERPRINTS');
const TIER_FINGERPRINTS = [...fpBlock[1].matchAll(/\['([^']+)',\s*\/((?:\\.|[^/\n])+)\/([gimsuy]*)\]/g)]
  .map((m) => [m[1], new RegExp(m[2], m[3])]);
const GENERIC_ERROR_TYPES = new Set(
  // 2026-12-19：拆分后写成 scope.GENERIC_ERROR_TYPES，原来只认 const 前缀 → 抠到空集合，
  // 「通用 type 不冒充厂商」那条因此假红。前缀放宽成 const / scope.。
  [...(/(?:const|scope\.)\s*GENERIC_ERROR_TYPES\s*=\s*new Set\(\[([\s\S]*?)\]\);/.exec(text)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]),
);
function providerFromErrorType(msg) {
  const m = /"type"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(String(msg ?? ''));
  if (!m) return '';
  const raw = m[1].toLowerCase();
  const base = raw.replace(/_error$/, '');
  if (!base || GENERIC_ERROR_TYPES.has(raw) || GENERIC_ERROR_TYPES.has(base)) return '';
  return base;
}
function fingerprintProviderOf(msg) {
  const s = String(msg ?? '');
  for (const [p, re] of TIER_FINGERPRINTS) if (re.test(s)) return p;
  return providerFromErrorType(s);
}
function attributeFailureTier({ msg = '', candidateTier = '', chain = [] }) {
  const fp = fingerprintProviderOf(msg);
  if (!fp) return { tier: candidateTier, corrected: false, provider: '' };
  const candProv = String(candidateTier || '').split('/')[0];
  if (candProv === fp) return { tier: candidateTier, corrected: false, provider: fp };
  const hit = chain.find((t) => t && String(t.provider) === fp);
  if (hit) return { tier: `${hit.provider}/${hit.model}`, corrected: true, provider: fp };
  return { tier: '', corrected: true, provider: fp };
}

// ── 用例 ─────────────────────────────────────────────────────────────────────
const CHAIN = [{ provider: 'codearts', model: 'openpangu-2.0-pro' }, { provider: 'router', model: 'loomy-glm' }];
const QODER_401 = '401: {"message":"未配置 Qoder PAT：请在插件设置里填写，或设置环境变量","code":"invalid_api_key","type":"qoder_error"}';
const LOOMY_DOWN = 'Loomy 客户端未运行（请先启动 Loomy 后再试）';
const cases = [];
const check = (name, actual, expect) => cases.push({ name, actual, expect, ok: JSON.stringify(actual) === JSON.stringify(expect) });

// 1. 17:54:44 那次自锁的复现：qoder 的 401 不许落到 router 头上
check('qoder 401 的厂商归因', fingerprintProviderOf(QODER_401), 'qoder');
check('qoder 401 归因后不罚任何链上档（候选=router）', attributeFailureTier({ msg: QODER_401, candidateTier: 'router/loomy-glm', chain: CHAIN }).tier, '');
check('qoder 401 归因后不罚任何链上档（候选=codearts）', attributeFailureTier({ msg: QODER_401, candidateTier: 'codearts/openpangu-2.0-pro', chain: CHAIN }).tier, '');
check('qoder 401 不是额度', isTierQuotaExhausted(QODER_401), false);
check('qoder 401 不是限流', isTierThrottled(QODER_401), false);

// 2. 通道类：本机客户端不在
check('Loomy 客户端未运行 → transport', isTransportFailure(LOOMY_DOWN), true);
check('transport 不被额度桶抢走', isTierQuotaExhausted(LOOMY_DOWN), false);
check('transport 不被硬故障桶抢走', isTierHardFail(LOOMY_DOWN), false);

// 3. 反向对照：真的欠费必须还是额度
check('LongCat 402 Usage limit → 额度', isTierQuotaExhausted('402 {"error":{"message":"Usage limit reached"}}'), true);
check('智谱 1113 → 额度', isTierQuotaExhausted('{"error":{"code":"1113","message":"余额不足"}}'), true);
check('反向：额度不被 transport 误吞', isTransportFailure('402 {"error":{"message":"Usage limit reached"}}'), false);

// 4. 反向对照：内容拒答 ≠ 硬故障；真鉴权 403 仍是硬故障
check('华为云 403 拒答 → 内容拒答', isContentRefusal('InferHub.ModelArts.81011.403 抱歉，我无法提供关于您提问内容的建议'), true);
check('华为云 403 拒答 → 不算硬故障', isTierHardFail('InferHub.ModelArts.81011.403 抱歉，我无法提供关于您提问内容的建议'), false);
check('反向：403 Forbidden invalid api key → 硬故障', isTierHardFail('403 Forbidden: invalid api key'), true);

// 5. 反向对照：限流保持原判
check('hfapi 8 rpm → 限流', isTierThrottled('rate limit exceeded: 8 requests per minute'), true);
check('智谱 1305 → 限流', isTierThrottled('{"error":{"code":"1305","message":"该模型当前访问量过大"}}'), true);

// 6. 通用 type 抽取的护栏：OpenAI 通用类型名不能被当成厂商
check('通用 type 不冒充厂商', providerFromErrorType('{"type":"invalid_request_error"}'), '');
check('qoder 靠 type 抽出厂商', providerFromErrorType('{"type":"qoder_error"}'), 'qoder');

// 7. 模态拒收（2026-11-17）：实机报文必须认出来，且不许被额度/限流/内容拒答桶抢走
// 前两条是日志里原样记过的报文（officeace 实机 / probe-vision 里 zhipu 那一跑）。
const PANGU_IMG = 'prompt: session/attachment-invalid: Model "openpangu-2.1-pro" does not support image input.';
const ZHIPU_IMG = 'session/attachment-invalid: does not support image input';
const VISION_MISSING = 'unsupported image content type';
check('officeace 实机报文 → 模态拒收', isImageModalityReject(PANGU_IMG), true);
check('zhipu 实机报文 → 模态拒收', isImageModalityReject(ZHIPU_IMG), true);
check('unsupported image content type → 模态拒收', isImageModalityReject(VISION_MISSING), true);
check('模态拒收不被额度桶抢走', isTierQuotaExhausted(PANGU_IMG), false);
check('模态拒收不被限流桶抢走', isTierThrottled(PANGU_IMG), false);
check('模态拒收不被内容拒答抢走', isContentRefusal(PANGU_IMG), false);
// 这条同名报错同时命中「路由类硬故障」——正是它导致整档被封一天，所以必须靠 IMAGE_MODALITY_RE 先拦。
check('旧判据确实会把它当硬故障（这就是旧 bug 的入口）', isModelRouteErrorMsg(PANGU_IMG), true);
check('但硬故障判据本身不含它（TIER_HARD_RE）', isTierHardFail(PANGU_IMG), false);
// 反向对照：真的密钥失效 / 模型下线不许被模态桶吞掉
check('反向：401 invalid api key 不是模态拒收', isImageModalityReject('401: {"message":"invalid api key"}'), false);
check('反向：模型下线不是模态拒收', isImageModalityReject('model not found: openpangu-9'), false);
check('反向：额度不足不是模态拒收', isImageModalityReject('402 {"error":{"message":"余额不足"}}'), false);
check('反向：Loomy 客户端未运行不是模态拒收', isImageModalityReject('Loomy 客户端未运行（请先启动 Loomy 后再试）'), false);

let failed = 0;
for (const c of cases) {
  if (!c.ok) failed += 1;
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  → ${JSON.stringify(c.actual)}${c.ok ? '' : `（应为 ${JSON.stringify(c.expect)}）`}`);
}
console.log(`\n${cases.length - failed}/${cases.length} 通过`);
process.exit(failed ? 1 : 0);
