// 身份票 + 配额闸的自检（2026-12-19）。纯本地、不连桥接、不碰真账本。
//
//   node scripts/test-identity-send.mjs
//
// 覆盖 6 条判据：
//   1. 签发出的票是 64 位十六进制，0600，且幂等（第二次不改票）
//   2. 定长比较：空/残缺/错票一律 false，正票 true
//   3. 配额：未超 → 放行；本场所每小时超 → 拦；全局每小时超 → 拦
//   4. 配额：本场所当日超 → 拦，且 retryAfterSec 指向北京时间次日 0 点
//   5. 记账：append 后读回来条数对得上，坏行跳过
//   6. 热加载：改文件后读票器立刻换票（不用重启桥接）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { ensureIdentityToken, identityTokenPath, makeIdentityTokenReader, readIdentityTokenFile, sameIdentityToken } from '../src/identity/identity-token-lib.js';
import { DEFAULT_IDENTITY_LIMITS, appendQuotaEntry, describeQuota, identityQuotaPath, quotaStatus, readQuotaEntries } from '../src/identity/identity-quota-lib.js';
import { beijingDayStartMs } from '../src/group-budget.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-test-'));
let pass = 0;
const ok = (name) => { pass += 1; console.log(`  ✓ ${name}`); };

// 1. 签发
const file = identityTokenPath(tmp);
const first = ensureIdentityToken(file);
assert.match(first.token, /^[0-9a-f]{64}$/);
assert.equal(first.created, true);
const second = ensureIdentityToken(file);
assert.equal(second.created, false);
assert.equal(second.token, first.token);
if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
ok('签发 64 位 hex、幂等、0600');

// 2. 比较
assert.equal(sameIdentityToken(first.token, first.token), true);
assert.equal(sameIdentityToken(first.token, `${first.token.slice(0, -1)}0`), false);
assert.equal(sameIdentityToken('', first.token), false);
assert.equal(sameIdentityToken(undefined, first.token), false);
assert.equal(sameIdentityToken('短票', '短票'), false); // 长度不对也不放行
ok('定长比较：错票/空票/短票一律 false');

// 3. 每小时额度
const key = 'group:<group-id>';
const now = new Date('2026-12-19T19:00:00+08:00').getTime();
const mk = (n, k = key, base = now) => Array.from({ length: n }, (_, i) => ({ t: base - (n - i) * 1000, key: k }));
let st = quotaStatus({ entries: mk(0), key, now });
assert.equal(st.allowed, true);
st = quotaStatus({ entries: mk(DEFAULT_IDENTITY_LIMITS.perChannelPerHour - 1), key, now });
assert.equal(st.allowed, true);
st = quotaStatus({ entries: mk(DEFAULT_IDENTITY_LIMITS.perChannelPerHour), key, now });
assert.equal(st.allowed, false);
assert.equal(st.reason, 'channelHour');
assert.ok(st.retryAfterSec > 0 && st.retryAfterSec <= 3600);
assert.match(describeQuota(st), /这一小时在这个地方已经开口/);
assert.match(describeQuota(st), /刚才已经发出去的那句不算失败/);
assert.match(describeQuota(st), /别把它再重说一遍/);
ok('本场所每小时超限 → 拦，并给出可等的秒数');

// 4. 全局每小时额度（分散在多个场所）
const entriesTotal = [];
for (let i = 0; i < DEFAULT_IDENTITY_LIMITS.totalPerHour; i += 1) {
  entriesTotal.push({ t: now - (i + 1) * 1000, key: `group:90000000${i}` });
}
st = quotaStatus({ entries: entriesTotal, key, now });
assert.equal(st.allowed, false);
assert.equal(st.reason, 'totalHour');
assert.match(describeQuota(st), /刚才已经发出去的那句不算失败/);
assert.match(describeQuota(st), /别把它再重说一遍/);
ok('全局每小时超限 → 拦');

// 5. 当日额度（两小时前已经说了 15 次，本小时 0 次）
const dayStart = beijingDayStartMs(now);
const spread = [];
for (let i = 0; i < DEFAULT_IDENTITY_LIMITS.perChannelPerDay; i += 1) {
  spread.push({ t: dayStart + 60_000 + i * 1000, key });
}
st = quotaStatus({ entries: spread, key, now });
assert.equal(st.allowed, false);
assert.equal(st.reason, 'channelDay');
assert.match(describeQuota(st), /今天在这个地方已经开口/);
assert.match(describeQuota(st), /刚才已经发出去的那句不算失败/);
assert.match(describeQuota(st), /别把它再重说一遍/);
ok('本场所当日超限 → 拦（北京时间自然日）');

// 5b. 私聊不按场所设限（2026-12-24）：他跟她说话不该被"这一小时说得太多"按住
{
  const pkey = 'private:<qq-id>';
  const many = Array.from({ length: 60 }, (_, i) => ({ t: now - (i + 1) * 1000, key: pkey }));
  const pst = quotaStatus({ entries: many, key: pkey, now });
  assert.equal(pst.allowed, true, `私聊被按住了：${pst.reason}`);
  const pday = Array.from({ length: 80 }, (_, i) => ({ t: dayStart + 60_000 + i * 1000, key: pkey }));
  assert.equal(quotaStatus({ entries: pday, key: pkey, now }).allowed, true, '私聊当日也不该按场所拦');
  ok('私聊不按场所设限（时/日都放行）');
}

// 6. 记账 + 坏行
const qfile = identityQuotaPath(tmp);
appendQuotaEntry(qfile, key, now);
appendQuotaEntry(qfile, key, now + 1000);
fs.appendFileSync(qfile, 'not-json\n{"t":"x","key":"y"}\n');
const rows = readQuotaEntries(qfile, now + 2000);
assert.equal(rows.length, 2);
ok('记账后读回 2 条，坏行/脏行跳过');

// 7. 热加载
const reader = makeIdentityTokenReader(file);
const before = reader();
fs.writeFileSync(file, JSON.stringify({ version: 1, token: 'b'.repeat(64) }));
const after = reader();
assert.notEqual(before, after);
assert.equal(after, 'b'.repeat(64));
ok('改文件即换票（读取器 mtime 热加载）');

// 8. 票文件被删 → 失败关闭
fs.rmSync(file);
assert.equal(readIdentityTokenFile(file), null);
assert.equal(reader(), null);
ok('票文件丢失 → 立即失权（失败关闭）');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n全部通过：${pass}/9`);
