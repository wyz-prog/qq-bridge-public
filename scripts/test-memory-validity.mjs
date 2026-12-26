// 生活记忆有效期（memory-validity-lib + 三个接入面）的判据。
// 目标：过期结论不再注入/不再驱动选题，但原文保留；展示侧能标 ⚠️。
// 跑法：node scripts/test-memory-validity.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  VALIDITY_DEFAULTS, resolveValidityConfig, localDay, parseDay, addDays,
  ttlUntil, isExpired, expiryMark, dayDiff
} from '../src/memory/memory-validity-lib.js';
import {
  seedValidityStatus, freshSeedsOnly, ensureSeedValidity, extractPerceptionSeeds,
  mergeSeeds, buildPerceptionSeedBlock, ROLLUP_DEFAULTS
} from '../src/offline-rollup-lib.js';
import {
  editSelf, loadSelf, parseSelf, renderSelfMd, renderSelfBlock, selfOverview
} from '../src/self/self-lib.js';
import { interestSeedsStatus, pickTheme } from '../src/autonomous/autonomous-interest-lib.js';

const NOW = new Date(2026, 11, 8, 12, 0, 0).getTime(); // 本地 2026-12-08 12:00

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'mem-validity-')); }

test('resolveValidityConfig：默认值 / clamp / false 总开关', () => {
  const d = resolveValidityConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.seedTtlDays, VALIDITY_DEFAULTS.seedTtlDays);
  const c = resolveValidityConfig({ experience: { validity: {
    seedTtlDays: 99999, monthlySeedTtlDays: -3, selfInterestTtlDays: 0,
    reflectTtlDays: 1.9, interestSeedsMaxAgeDays: 999
  } } });
  assert.ok(c.seedTtlDays <= 3650, 'seedTtlDays 被夹到上限');
  assert.ok(c.monthlySeedTtlDays >= 1, 'monthlySeedTtlDays 下限 ≥1');
  assert.ok(c.selfInterestTtlDays >= 1, 'selfInterestTtlDays 下限 ≥1');
  assert.equal(c.reflectTtlDays, 1, '小数向下取整');
  assert.ok(c.interestSeedsMaxAgeDays <= 365, 'interestSeedsMaxAgeDays 被夹到上限');
  assert.equal(resolveValidityConfig({ experience: { validity: false } }).enabled, false);
  assert.equal(resolveValidityConfig({ experience: { validity: { enabled: false } } }).enabled, false);
});

test('日期口径：本地日 / 加天 / 过期边界（含当天有效）/ 坏值不判过期', () => {
  assert.equal(localDay(NOW), '2026-12-08');
  assert.equal(addDays('2026-12-08', 30), '2027-01-07');
  assert.equal(ttlUntil(NOW, 30), '2027-01-07');
  assert.equal(parseDay('2026-12-08T23:59:59+08:00'), '2026-12-08');
  assert.equal(isExpired('2026-12-08', NOW), false, '有效期内当天不算过期');
  assert.equal(isExpired('2026-12-07', NOW), true, '过了当天算过期');
  assert.equal(isExpired('', NOW), false, '没标有效期不判过期');
  assert.equal(isExpired('不是日期', NOW), false, '坏值不判过期');
  assert.equal(expiryMark('2026-12-07', NOW), '⚠️已过期');
  assert.equal(expiryMark('2026-12-09', NOW), '');
  assert.equal(dayDiff('2026-12-01', '2026-12-08'), 7);
});

test('感知种子：新种子带 validUntil；过期的不注入；原文仍在账里', () => {
  const cfg = { experience: { validity: { seedTtlDays: 90, monthlySeedTtlDays: 30 } } };
  const vc = resolveValidityConfig(cfg);
  const ex = extractPerceptionSeeds({
    rollup: { monthly: [{ month: '2026-12', text: '这个月在收拾房间和写日记' }] },
    insights: [{ text: '我好像越来越不怕安静了', confidence: 0.9, at: new Date(NOW).toISOString() }],
    overview: '第一次被当成大人了',
    cfg: ROLLUP_DEFAULTS, validity: vc, at: NOW
  });
  const insight = ex.seeds.find((s) => s.source === 'insight');
  const monthly = ex.seeds.find((s) => s.source === 'monthly');
  assert.ok(insight?.validUntil, 'insight 带有效期');
  assert.equal(monthly?.validUntil, '2027-01-07', 'monthly 用 30 天 TTL');
  assert.equal(isExpired(insight.validUntil, NOW), false);

  // 造一个过期种子账 + 一个新种子账：注入块只含新鲜的
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'offline-rollup'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'offline-rollup', 'seeds.json'), JSON.stringify({
    seeds: [
      { text: '很久以前我以为自己讨厌热闹', source: 'insight', at: '2026-01-01T00:00:00Z', validUntil: '2026-04-01' },
      { text: '最近我喜欢在窗边待着', source: 'insight', at: new Date(NOW).toISOString(), validUntil: '2027-03-08' }
    ]
  }), 'utf8');
  const block = buildPerceptionSeedBlock(dir, { cfg, at: NOW, injectMaxChars: 500 });
  assert.ok(block.includes('最近我喜欢在窗边待着'), '新鲜种子照常注入');
  assert.ok(!block.includes('讨厌热闹'), '过期种子不注入');

  const store = JSON.parse(fs.readFileSync(path.join(dir, 'offline-rollup', 'seeds.json'), 'utf8'));
  const status = seedValidityStatus(store.seeds, { at: NOW, cfg });
  assert.equal(status[0].expired, true);
  assert.equal(status[0].mark, '⚠️已过期');
  assert.equal(status[1].expired, false, 'undated 展示仍是原文');
  assert.equal(store.seeds.length, 2, '过期不删原文');

  // 关掉总开关：过期种子也照常注入（反向）
  const off = buildPerceptionSeedBlock(dir, { cfg: { experience: { validity: false } }, at: NOW, injectMaxChars: 500 });
  assert.ok(off.includes('讨厌热闹'), '总开关关闭时行为回到改造前');
});

test('感知种子：老账无 validUntil 时按 at+TTL 补算，升级当天即生效', () => {
  const cfg = { experience: { validity: { seedTtlDays: 30 } } };
  const vc = resolveValidityConfig(cfg);
  const old = { text: '两个月前的结论', source: 'insight', at: '2026-10-01T00:00:00Z' };
  assert.equal(ensureSeedValidity(old, vc), '2026-10-31');
  assert.equal(freshSeedsOnly([old], { at: NOW, cfg }).length, 0, '补算后过期 → 过滤');
  const merged = mergeSeeds([old], [], ROLLUP_DEFAULTS, vc);
  assert.equal(merged[0].validUntil, '2026-10-31', '合并时把补算值写进账');
});

test('self.md：v= 有效期与 s= 来源可往返；过期条目不注入但仍在 md', () => {
  const dir = tmp();
  const state = path.join(dir, 'state');
  const cfg = { self: {} };
  const r1 = editSelf(state, {
    section: 'likes', text: '最近在琢磨咖啡拉花', source: 'interest', at: NOW, validUntil: '2027-02-06'
  }, { cfg });
  assert.equal(r1.ok, true);
  const md = fs.readFileSync(path.join(state, 'self', 'self.md'), 'utf8');
  assert.match(md, /｜v=2027-02-06/, '有效期落盘');
  assert.match(md, /｜s=interest/, '来源落盘');
  const back = parseSelf(md);
  assert.equal(back.sections.likes[0].validUntil, '2027-02-06');
  assert.equal(back.sections.likes[0].source, 'interest');

  // 手动写入一条已过期的（模拟时间过去）
  editSelf(state, { section: 'view', text: '我发现自己其实很怕安静', source: 'reflect', at: NOW, validUntil: '2026-12-01' }, { cfg });
  const block = renderSelfBlock(state, { cfg, at: NOW });
  assert.ok(!block.includes('很怕安静'), '过期条目不再注入');
  assert.ok(fs.readFileSync(path.join(state, 'self', 'self.md'), 'utf8').includes('很怕安静'), '原文保留');
  const ov = selfOverview(state, { cfg, at: NOW });
  assert.equal(ov.expiredCount >= 1, true, 'overview 标出过期条数');
  const view = ov.sections.find((s) => s.key === 'view');
  assert.equal(view.stale[0].mark, '⚠️已过期');

  const bad = editSelf(state, { section: 'nature', text: '坏有效期', validUntil: '不是日期' }, { cfg });
  assert.equal(bad.ok, false, '坏日期拒写，不静默当永久');
});

test('interest-seeds：派生过旧 → pickTheme 返回无源；新鲜/无时间戳照常', () => {
  const dir = tmp();
  const file = path.join(dir, 'interest-seeds.json');
  const fresh = { _derivedAt: NOW - 2 * 86400000, _ranking: [{ seed: '锅局记账', hits: 9 }] };
  fs.writeFileSync(file, JSON.stringify(fresh), 'utf8');
  const cfg = { autonomous: { interest: { seedsFile: file } }, experience: { validity: { interestSeedsMaxAgeDays: 14 } } };
  assert.equal(interestSeedsStatus(fresh, cfg, NOW).stale, false);
  assert.equal(pickTheme(dir, cfg, fs, { at: NOW })?.text, '锅局记账');

  const stale = { _derivedAt: NOW - 30 * 86400000, _ranking: [{ seed: '锅局记账', hits: 9 }] };
  fs.writeFileSync(file, JSON.stringify(stale), 'utf8');
  const st = interestSeedsStatus(stale, cfg, NOW);
  assert.equal(st.stale, true);
  assert.equal(pickTheme(dir, cfg, fs, { at: NOW }), null, '过期派生结果不当现状');

  const noStamp = { _ranking: [{ seed: '锅局记账', hits: 9 }] };
  assert.equal(interestSeedsStatus(noStamp, cfg, NOW).stale, false, '无 _derivedAt 不误杀');
  assert.equal(interestSeedsStatus(stale, { experience: { validity: false } }, NOW).stale, false, '总开关关闭不判过期');
});
