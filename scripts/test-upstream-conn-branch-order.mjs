// 验证：真实灵犀报错在 handleModelFailure 的分支顺序里，命中哪一支。
// 不启动桥接，只抽源码里的判据函数复现判定顺序。

const src = bridgeSource();
// isUpstreamBillingWall 由 bridge.js 从 quota-scope-policy.js import；测试直接注入真实实现。
import { isUpstreamBillingWall } from '../src/quota-scope-policy.js';
import { bridgeSource } from './lib/bridge-source.mjs';

// 抽出判据函数体（isTierQuotaExhausted / isTierThrottled / isTierHardFail / isUpstreamSoftFailMsg / isUpstreamConnFailure + 相关正则）
function grab(name) {
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) throw new Error('not found: ' + name);
  // 从函数头开始做花括号配对
  let j = src.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < src.length; k += 1) {
    const ch = src[k];
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced: ' + name);
}
function grabConst(name) {
  const re = new RegExp(`const ${name}\\s*=\\s*[\\s\\S]*?;\\r?\\n`, 'm');
  const m = src.match(re);
  if (!m) throw new Error('const not found: ' + name);
  return m[0];
}

const names = ['isTierQuotaExhausted', 'isTierThrottled', 'isTierHardFail', 'isUpstreamSoftFailMsg', 'isUpstreamConnFailure'];

const fns = names.map(grab);
// 迭代补全：函数体里引用的 UPPER_CASE 常量也要抽出来，直到不再新增
const collected = new Map();
let pending = fns.join('\n');
for (let round = 0; round < 8; round += 1) {
  const ids = [...pending.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)].map((m) => m[1]);
  let added = false;
  for (const id of new Set(ids)) {
    if (collected.has(id)) continue;
    try { collected.set(id, grabConst(id)); added = true; } catch { /* 可能是别处的常量，忽略 */ }
  }
  if (!added) break;
  pending = [...collected.values()].join('\n') + '\n' + fns.join('\n');
}

let code = [...collected.values()].join('\n') + '\n' + fns.join('\n');
const needed = ['NETWORK_ERROR_RE'];
for (const n of needed) if (!collected.has(n)) code = grabConst(n) + '\n' + code;

const factory = new Function('isUpstreamBillingWall', code + '\nreturn { isTierQuotaExhausted, isTierThrottled, isTierHardFail, isUpstreamSoftFailMsg, isUpstreamConnFailure, NETWORK_ERROR_RE, UPSTREAM_CONN_FAIL_RE };');
const F = factory(isUpstreamBillingWall);

// 分支复现（顺序严格照 handleModelFailure）
function classify(msg, { compactionFailed = false, contentRefused = false, modalityRefused = false, accountGated = false } = {}) {
  if (F.isTierQuotaExhausted(msg)) return '① 额度耗尽 → 隔离+换档';
  if (F.isTierThrottled(msg)) return '② 限流 → 短冷却+换档';
  if (F.isTierHardFail(msg)) return '③ 硬故障 → 隔离+换档';
  const upstreamConnFailed = !compactionFailed && F.isUpstreamConnFailure(msg);
  if (upstreamConnFailed && !compactionFailed && !contentRefused && !modalityRefused) return '③.5 上游连通失败 → 短冷却+立刻换档';
  if (F.NETWORK_ERROR_RE.test(String(msg))) return '④a 网络抖动 → capN 原地重试（旧行为）';
  return '④b 其余容量类 → capN 原地重试';
}

const cases = [
  ['灵犀 502（现场原样）', '502: {"message":"无法连接 WPS 灵犀：fetch failed","type":"upstream_error"}', '③.5 上游连通失败 → 短冷却+立刻换档'],
  ['502 Bad Gateway', '502 Bad Gateway', '③.5 上游连通失败 → 短冷却+立刻换档'],
  ['504 Gateway Timeout', '504 Gateway Timeout', '③.5 上游连通失败 → 短冷却+立刻换档'],
  ['socket hang up', 'socket hang up', '③.5 上游连通失败 → 短冷却+立刻换档'],
  ['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:8326', '③.5 上游连通失败 → 短冷却+立刻换档'],
  ['ENOTFOUND', 'getaddrinfo ENOTFOUND open.bigmodel.cn', '③.5 上游连通失败 → 短冷却+立刻换档'],
  ['智谱 1302 并发', '{"error":{"code":"1302","message":"您的账户并发数超限"}}', '② 限流 → 短冷却+换档'],
  ['智谱 1305 过载', '{"error":{"code":"1305","message":"当前并发数过高"}}', '② 限流 → 短冷却+换档'],
  ['429 限流', 'HTTP 429 Too Many Requests 请求过于频繁', '② 限流 → 短冷却+换档'],
  ['401', '401 Unauthorized invalid api key', '③ 硬故障 → 隔离+换档'],
  ['余额不足', '余额不足，请充值', '① 额度耗尽 → 隔离+换档'],
  ['纯超时 ETIMEDOUT', 'request timeout ETIMEDOUT', '④a 网络抖动 → capN 原地重试（旧行为）'],
];

let pass = 0, fail = 0;
for (const [name, msg, expect] of cases) {
  const got = classify(msg);
  const ok = got === expect;
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(22)} → ${got}${ok ? '' : `（期望 ${expect}）`}`);
}
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
