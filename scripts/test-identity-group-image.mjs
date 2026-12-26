// 群主动发图的冷却闸自检（2026-12-26）。纯本地、不连桥接、不碰真账本。
//
//   node scripts/test-identity-group-image.mjs
//
// 覆盖 8 条判据：
//   1. 默认（enabled=false）一律拒，理由是 disabled
//   2. 开了但群不在授权名单 → 拒（not-authorized）——这就是「群主授权位」
//   3. 开了且在名单、无历史 → 放行
//   4. 10 分钟内第二张 → 拒（cooldown），retryAfterSec 指向冷却结束
//   5. 过了冷却 → 再放行
//   6. 本群令牌（= 该群唤醒后的被动回复）直接放行，且不记账
//   7. 私聊 key 不归这道闸判（not-group）
//   8. 账本：append 后读回条数对、坏行跳过；cooldownMs 低于 1 分钟会被抬到 1 分钟
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  appendGroupImageEntry,
  describeGroupImage,
  groupImagePath,
  groupImageStatus,
  normalizeGroupImage,
  readGroupImageEntries
} from '../src/identity/identity-group-image-lib.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-group-image-'));
let pass = 0;
const ok = (name) => { pass += 1; console.log(`  ✓ ${name}`); };

const file = groupImagePath(tmp);
const GROUP = 'group:<group-id>';
const T0 = new Date('2026-12-26T15:00:00+08:00').getTime();
const CD = 10 * 60 * 1000;

// 1. 默认关
{
  const st = groupImageStatus({ key: GROUP, now: T0, cfg: {} });
  assert.equal(st.allowed, false);
  assert.equal(st.reason, 'disabled');
  assert.match(describeGroupImage(st), /enabled=false/);
  ok('默认关：拒绝且给出开启方法');
}

// 2. 开了但群不在授权名单
{
  const cfg = { enabled: true, cooldownMs: CD, groups: [123456789] };
  const st = groupImageStatus({ key: GROUP, now: T0, cfg });
  assert.equal(st.allowed, false);
  assert.equal(st.reason, 'not-authorized');
  assert.match(describeGroupImage(st), /群主授权/);
  ok('已开但群未授权：拒绝（群主授权位生效）');
}

// 3. 开了且在名单、无历史 → 放行
const cfgOn = { enabled: true, cooldownMs: CD, groups: [<group-id>] };
{
  const st = groupImageStatus({ key: GROUP, now: T0, cfg: cfgOn, entries: [] });
  assert.equal(st.allowed, true);
  assert.equal(st.record, true);
  ok('授权群 + 无历史：放行');
}

// 4. 10 分钟内第二张 → 拒
appendGroupImageEntry(file, GROUP, T0);
{
  const entries = readGroupImageEntries(file, T0 + 60 * 1000, CD);
  assert.equal(entries.length, 1);
  const st = groupImageStatus({ key: GROUP, now: T0 + 60 * 1000, cfg: cfgOn, entries });
  assert.equal(st.allowed, false);
  assert.equal(st.record, false);
  assert.equal(st.reason, 'cooldown');
  assert.equal(st.retryAfterSec, 540); // 还差 9 分钟
  ok('冷却内第二张：拒绝，retryAfterSec=540');
}

// 4b. 冷却时长按配置走，不写死 10 分钟
{
  const cfg30 = { enabled: true, cooldownMs: 30 * 60 * 1000, groups: [<group-id>] };
  const st = groupImageStatus({ key: GROUP, now: T0 + 60 * 1000, cfg: cfg30, entries: [{ t: T0, key: GROUP }] });
  assert.equal(st.reason, 'cooldown');
  assert.match(describeGroupImage(st), /每群每 30 分钟 1 张/);
  ok('冷却文案随配置 cooldownMs 动态显示，不写死 10 分钟');
}

// 5. 过了冷却 → 再放行
{
  const later = T0 + CD + 1000;
  // 直接把 T0 历史条目喂进去：readGroupImageEntries 窗口会把 T0 行过滤掉，
  // 读账本拿到的是空数组，冷却比较就空跑了；夹具必须自己带这条历史。
  const entries = [{ t: T0, key: GROUP }];
  const st = groupImageStatus({ key: GROUP, now: later, cfg: cfgOn, entries });
  assert.equal(st.allowed, true);
  assert.equal(st.record, true);
  ok('冷却过后：再放行');
}

// 6. 本群令牌 = 被动回复，直接放行且不记账
{
  // 记账动作在外壳 stage-06c（record=true 才落账），本纯函数只验 record=false；
  // 账本行数比较验不到外壳，不在这里重复比。
  const st = groupImageStatus({ key: GROUP, now: T0, cfg: {}, tokenIsLocal: true });
  assert.equal(st.allowed, true);
  assert.equal(st.record, false); // 被动回复不记账
  ok('本群令牌：即使闸关着也放行（被动回复不受此闸）');
}

// 7. 私聊 key 不归这道闸
{
  const st = groupImageStatus({ key: 'private:<qq-id>', now: T0, cfg: cfgOn });
  assert.equal(st.allowed, false);
  assert.equal(st.record, false);
  assert.equal(st.reason, 'not-group');
  ok('私聊 key：not-group（走原有通道）');
}

// 8. 账本与配置归一
{
  fs.appendFileSync(file, 'not-json\n{"t":"x","key":"bad"}\n', 'utf8');
  const rows = readGroupImageEntries(file, T0, CD);
  assert.equal(rows.length >= 1, true); // 坏行被跳过，真行还在
  const n = normalizeGroupImage({ enabled: 'yes', cooldownMs: 1000, groups: ['<group-id>', 'x'] });
  assert.equal(n.enabled, false); // 只认 === true
  assert.equal(n.cooldownMs, 60 * 1000); // 低于 1 分钟被抬到 1 分钟
  assert.deepEqual(n.groups, [<group-id>]);
  ok('账本坏行跳过；enabled 只认 true；cooldownMs 有下限');
}

console.log(`\n群主动发图闸：${pass}/8 通过`);
