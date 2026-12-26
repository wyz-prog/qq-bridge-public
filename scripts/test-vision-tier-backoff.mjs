// 视觉档限流分级退避判据单测（2026-12-11，2026-12-11 23:xx 改为直接测真模块）
// 验证 src/vision-tier-backoff.js 的分级逻辑：限流/超时/额度/鉴权分流正确，
// 以及「连续 3 次容量错误才换档」的阈值。不再在测试里复制一份逻辑（复制会漂移）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVisionTierBackoff, VISION_CAP_FALLBACK_N } from '../src/vision/vision-tier-backoff.js';
import { isRateOnlyFailure as isRateOnly } from '../src/quota-scope-policy.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-tier-backoff-'));
const stateFile = path.join(dir, 'vision-tier-state.json');
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };

const bt = createVisionTierBackoff({
  stateDir: dir,
  atomicWriteJson: (f, obj) => fs.writeFileSync(f, JSON.stringify(obj)),
  log: () => {},
  isRateOnly
});

const cases = [
  [429, 'Rate limit exceeded', 'throttle'],
  [0, "We're sorry, your requests have exceeded the rate limit. Please slow down", 'throttle'],
  [0, '该模型当前访问量过大，请您稍后再试', 'throttle'],
  [502, 'upstream error 502', 'transient'],
  [0, '等待学习会话 turn 超时', 'transient'],
  [0, 'ETIMEDOUT socket hang up', 'transient'],
  [429, 'insufficient_quota', 'quota'],
  [402, 'payment required', 'quota'],
  [0, '账户余额不足，请充值', 'quota'],
  [401, 'unauthorized', 'invalid'],
  [403, 'invalid api key', 'invalid'],
  [0, 'model-unavailable', 'transient']
];

let pass = 0;
cases.forEach(([status, text, want], i) => {
  const key = `test-${i}/m`;
  const got = bt.fail(key, status, text);
  const ok = got === want && readState()[key]?.kind === want;
  console.log(`${ok ? '✓' : '✗'} ${String(status).padStart(3)} 「${text.slice(0, 38)}」→ ${got}${ok ? '' : ` (期望 ${want})`}`);
  if (ok) pass += 1;
});

// 阈值：限流类要连续 N 次才冷却，额度类一次就冷却。
const key = 'chain/m';
bt.fail(key, 429, 'rate limit');
const first = readState()[key];
const firstOk = !(Number(first.until) > Date.now());
bt.fail(key, 429, 'rate limit');
const second = readState()[key];
const secondOk = !(Number(second.until) > Date.now());
for (let i = 0; i < VISION_CAP_FALLBACK_N - 2; i += 1) bt.fail(key, 429, 'rate limit');
const third = readState()[key];
const thirdOk = Number(third.until) > Date.now();
console.log(`${firstOk && secondOk && thirdOk ? '✓' : '✗'} 限流连续 ${VISION_CAP_FALLBACK_N} 次才冷却（前两次不冷却、第 ${VISION_CAP_FALLBACK_N} 次冷却）`);
if (firstOk && secondOk && thirdOk) pass += 1;

const qkey = 'quota/m';
bt.fail(qkey, 402, 'payment required');
const quotaOk = Number(readState()[qkey].until) > Date.now();
console.log(`${quotaOk ? '✓' : '✗'} 额度错误一次就冷却到次日`);
if (quotaOk) pass += 1;

const total = cases.length + 2;
console.log(`结果：${pass}/${total} ${pass === total ? 'ALL PASS ✓' : '有失败 ✗'}`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(pass === total ? 0 : 1);
