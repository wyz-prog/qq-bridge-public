// 需求账与意愿骰子判据（2026-12-08）：照 wake-score 的成熟做法——骰子说了算，评分器只否决。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NEEDS_DEFAULTS, resolveNeedsConfig, growNeed, readNeeds, tickNeeds, satisfyNeed,
  topNeed, needSummary, rollDesire, recordDesireShadow,
  readIntention, writeIntention, clearIntention, intentionExpired
} from '../src/autonomous/autonomous-needs-lib.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'needs-'));

test('N① 默认 shadow 只记账；显式 false 才 live；数值夹取', () => {
  const d = resolveNeedsConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.shadow, true);
  assert.equal(resolveNeedsConfig({ autonomous: { needs: { shadow: false } } }).shadow, false);
  const c = resolveNeedsConfig({ autonomous: { needs: { gain: 9, baseChance: -1, socialHours: 0 } } });
  assert.equal(c.gain, 1);
  assert.equal(c.baseChance, 0);
  assert.equal(c.socialHours, 1);
});

test('N② 需求随时间涨、趋近 1 但不过 1，且越满涨得越慢', () => {
  assert.equal(growNeed(0.5, 0, 24), 0.5);
  const a = growNeed(0.2, 3600000, 24);   // 1h
  const b = growNeed(0.2, 7200000, 24);   // 2h
  const c = growNeed(0.9, 3600000, 24);   // 快满时 1h
  assert.ok(a > 0.2 && b > a);
  assert.ok(c - 0.9 < a - 0.2, '越满涨得越慢（Sims 的非线性响应）');
  assert.ok(growNeed(0.99, 999 * 3600000, 24) <= 1);
});

test('N③ tickNeeds 按经过时间涨并落盘；satisfyNeed 回落到 satisfyTo', () => {
  const d = tmp();
  const t0 = new Date('2026-12-08T08:00:00+08:00').getTime();
  const r1 = tickNeeds({ root: d, cfg: {}, at: t0 });
  assert.equal(r1.ok, true);
  const r2 = tickNeeds({ root: d, cfg: {}, at: t0 + 8 * 3600000 });
  assert.ok(r2.needs.social > r1.needs.social);
  assert.ok(fs.existsSync(path.join(d, 'state', 'autonomous', 'needs.json')));
  const s = satisfyNeed({ root: d, cfg: {}, at: t0 + 9 * 3600000, need: 'social' });
  assert.equal(s.ok, true);
  assert.equal(readNeeds({ root: d, cfg: {} }).needs.social, resolveNeedsConfig({}).satisfyTo);
  fs.rmSync(d, { recursive: true, force: true });
});

test('N④ 最急的需求与一句人话', () => {
  assert.equal(topNeed({ social: 0.8, curiosity: 0.3, rest: 0.1 }).name, 'social');
  assert.match(needSummary({ social: 0.82, curiosity: 0.1, rest: 0.2 }), /想跟人说说话（82%）/);
});

test('N⑤ 骰子：同一时刻可复算；概率 = base + gain×max²；摇不中就是不动', () => {
  const at = new Date('2026-12-08T15:00:00+08:00').getTime();
  const needs = { social: 0.2, curiosity: 0.2, rest: 0.2 };
  const a = rollDesire({ at, needs, cfg: {} });
  const b = rollDesire({ at, needs, cfg: {} });
  assert.equal(a.roll, b.roll, '同一 at 必须同结果，日志才能复盘');
  const c = resolveNeedsConfig({});
  assert.ok(Math.abs(a.chance - (c.baseChance + c.gain * 0.04)) < 1e-9);
  const high = rollDesire({ at, needs: { social: 1, curiosity: 0, rest: 0 }, cfg: {} });
  assert.ok(high.chance > a.chance);
  assert.ok(['talk', 'do', 'rest'].includes(a.would));
});

test('N⑥ 否决权只留安全阀：情绪与刚说过；深夜不再按钟点禁言', () => {
  const night = new Date('2026-12-08T01:00:00+08:00').getTime();
  const r1 = rollDesire({ at: night, needs: { social: 1, curiosity: 0, rest: 0.2 }, cfg: {} });
  assert.ok(!r1.veto.includes('night'), '困不困由 rest 自己说，不由钟点替她决定');
  const angry = rollDesire({
    at: new Date('2026-12-08T15:00:00+08:00').getTime(),
    needs: { social: 1, curiosity: 0, rest: 0.2 },
    emotions: { anger: 80, irritated: 10 }, cfg: {}
  });
  assert.ok(angry.veto.includes('mood-anger'));
  const justTalked = rollDesire({
    at: 1000000, needs: { social: 1, curiosity: 0, rest: 0.2 },
    lastTalkAt: 1000000 - 60000, cfg: {}
  });
  assert.ok(justTalked.veto.includes('just-talked'));
});

test('N⑨ 夜里 rest 涨得比白天快（她的作息，不是禁言）', () => {
  const d1 = tmp();
  const d2 = tmp();
  const base = { social: 0.1, curiosity: 0.1, rest: 0.1 };
  fs.mkdirSync(path.join(d1, 'state', 'autonomous'), { recursive: true });
  fs.mkdirSync(path.join(d2, 'state', 'autonomous'), { recursive: true });
  fs.writeFileSync(path.join(d1, 'state', 'autonomous', 'needs.json'), JSON.stringify({ updatedAt: new Date('2026-12-08T10:00:00+08:00').getTime(), needs: base }));
  fs.writeFileSync(path.join(d2, 'state', 'autonomous', 'needs.json'), JSON.stringify({ updatedAt: new Date('2026-12-08T23:00:00+08:00').getTime(), needs: base }));
  const day = tickNeeds({ root: d1, cfg: {}, at: new Date('2026-12-08T11:00:00+08:00').getTime() });
  const night = tickNeeds({ root: d2, cfg: {}, at: new Date('2026-12-09T00:00:00+08:00').getTime() });
  assert.ok(night.needs.rest - 0.1 > day.needs.rest - 0.1, '夜间增幅应更大');
  fs.rmSync(d1, { recursive: true, force: true });
  fs.rmSync(d2, { recursive: true, force: true });
});

test('N⑦ 影子账：记下本该做什么 vs 实际做了什么', () => {
  const d = tmp();
  const at = Date.now();
  const desire = rollDesire({ at, needs: { social: 0.9, curiosity: 0.2, rest: 0.1 }, cfg: {} });
  const r = recordDesireShadow({ root: d, cfg: {}, at, needs: { social: 0.9, curiosity: 0.2, rest: 0.1 }, desire, actual: 'rest' });
  assert.equal(r.ok, true);
  const rows = fs.readFileSync(path.join(d, 'state', 'autonomous', 'desire-shadow.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actual, 'rest');
  assert.equal(rows[0].shadow, NEEDS_DEFAULTS.shadow);
  fs.rmSync(d, { recursive: true, force: true });
});

test('N⑧ 意图：写、读、过期、清', () => {
  const d = tmp();
  assert.equal(readIntention({ root: d, cfg: {} }), null);
  const w = writeIntention({ root: d, cfg: {}, at: 1000, what: '翻翻那张旧纸条', ttlMs: 60000 });
  assert.equal(w.ok, true);
  const it = readIntention({ root: d, cfg: {} });
  assert.equal(it.what, '翻翻那张旧纸条');
  assert.equal(intentionExpired(it, 30000), false);
  assert.equal(intentionExpired(it, 62000), true);
  clearIntention({ root: d, cfg: {} });
  assert.equal(readIntention({ root: d, cfg: {} }), null);
  fs.rmSync(d, { recursive: true, force: true });
});
