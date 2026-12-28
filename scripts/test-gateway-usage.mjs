#!/usr/bin/env node
// test-gateway-usage：钉住从 bridge.js 搬出来的计量/预算/留痕/惩罚器。
// 这些逻辑的特点都是「错得很安静」：不抛错，只是数字慢慢不对，或者把人挡在门外。
// 所以断言都对着这些安静的错写，而不是对着快乐路径写。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGatewayUsage, applyRepetitionPenalty } from '../src/gateway/gateway-usage.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gwusage-'));
let seq = 0;
const mk = (opts = {}) => {
  const dir = path.join(tmpRoot, `c${seq += 1}`);
  fs.mkdirSync(dir, { recursive: true });
  const usageFile = path.join(dir, 'gateway-usage.json');
  const decisionsFile = path.join(dir, 'gateway-decisions.jsonl');
  const u = createGatewayUsage({ usageFile, decisionsFile, stateDir: dir, ...opts });
  return { u, dir, usageFile, decisionsFile };
};
const day = (d) => () => new Date(`${d}T10:00:00Z`);

// ── 今日用量 ─────────────────────────────────────────────────────────
t('没有用量文件 → 当天空账（不是抛错）', () => {
  const { u } = mk({ now: day('2026-12-12') });
  assert.deepEqual(u.today(), { day: '2026-12-12', byKey: {} });
});

t('用量文件是坏 JSON → 当空账处理', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  fs.writeFileSync(usageFile, '{oops', 'utf8');
  assert.deepEqual(u.today(), { day: '2026-12-12', byKey: {} });
});

t('跨天 → 账本重置（昨天用满不影响今天）', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  fs.writeFileSync(usageFile, JSON.stringify({ day: '2026-12-11', byKey: { k: { requests: 99, tokens: 1 } } }), 'utf8');
  assert.deepEqual(u.today(), { day: '2026-12-12', byKey: {} });
});

t('同一天 → 原样读回', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  fs.writeFileSync(usageFile, JSON.stringify({ day: '2026-12-12', byKey: { k: { requests: 3, tokens: 40 } } }), 'utf8');
  assert.deepEqual(u.today().byKey.k, { requests: 3, tokens: 40 });
});

// ── 预算闸 ───────────────────────────────────────────────────────────
t('两个限额都是 0 → 直接放行，连文件都不读', () => {
  const { u } = mk({ now: day('2026-12-12'), fs: { readFileSync: () => { throw new Error('不该读文件'); } } });
  assert.deepEqual(u.budgetAllows({ keyName: 'k', dailyRequestLimit: 0, dailyTokenLimit: 0 }), { ok: true });
});

t('请求数达到上限 → 429 requests，并带回 used/limit', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  fs.writeFileSync(usageFile, JSON.stringify({ day: '2026-12-12', byKey: { k: { requests: 5, tokens: 0 } } }), 'utf8');
  assert.deepEqual(u.budgetAllows({ keyName: 'k', dailyRequestLimit: 5, dailyTokenLimit: 0 }), { ok: false, kind: 'requests', used: 5, limit: 5 });
});

t('请求数差一个 → 放行（边界是 >=，不是 >）', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  fs.writeFileSync(usageFile, JSON.stringify({ day: '2026-12-12', byKey: { k: { requests: 4, tokens: 0 } } }), 'utf8');
  assert.equal(u.budgetAllows({ keyName: 'k', dailyRequestLimit: 5, dailyTokenLimit: 0 }).ok, true);
});

t('token 达到上限 → 429 tokens', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  fs.writeFileSync(usageFile, JSON.stringify({ day: '2026-12-12', byKey: { k: { requests: 1, tokens: 100 } } }), 'utf8');
  const r = u.budgetAllows({ keyName: 'k', dailyRequestLimit: 0, dailyTokenLimit: 100 });
  assert.deepEqual(r, { ok: false, kind: 'tokens', used: 100, limit: 100 });
});

t('账本里没有这个 key → 放行（首次调用不该被挡）', () => {
  const { u } = mk({ now: day('2026-12-12') });
  assert.equal(u.budgetAllows({ keyName: 'newbie', dailyRequestLimit: 3, dailyTokenLimit: 9 }).ok, true);
});

t('这两个值都是 0 以外的假值（null/"") → 视为不限', () => {
  const { u } = mk({ now: day('2026-12-12') });
  assert.equal(u.budgetAllows({ keyName: 'k', dailyRequestLimit: null, dailyTokenLimit: '' }).ok, true);
});

// ── 计数 ─────────────────────────────────────────────────────────────
t('bump 累加请求与 token，并落盘', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  u.bump({ keyName: 'k' }, 30);
  u.bump({ keyName: 'k' }, 12);
  const doc = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
  assert.equal(doc.day, '2026-12-12');
  assert.deepEqual(doc.byKey.k, { requests: 2, tokens: 42 });
});

t('bump 的 token 传负数/NaN → 按 0 计（不能把累计值减回去）', () => {
  const { u, usageFile } = mk({ now: day('2026-12-12') });
  u.bump({ keyName: 'k' }, 10);
  u.bump({ keyName: 'k' }, -5);
  u.bump({ keyName: 'k' }, 'abc');
  const row = JSON.parse(fs.readFileSync(usageFile, 'utf8')).byKey.k;
  assert.deepEqual(row, { requests: 3, tokens: 10 });
});

t('bump 写盘失败不影响转发（不抛）', () => {
  const { u } = mk({ now: day('2026-12-12'), fs: { readFileSync: () => null, mkdirSync: () => { throw new Error('EACCES'); }, writeFileSync: () => { throw new Error('EACCES'); } } });
  assert.doesNotThrow(() => u.bump({ keyName: 'k' }, 1));
});

// ── 决策留痕 ─────────────────────────────────────────────────────────
t('decisions 追加一行 JSONL', () => {
  const { u, decisionsFile } = mk({ now: day('2026-12-12') });
  u.decisions({ alias: 'group', model: 'm1' });
  u.decisions({ alias: 'private', model: 'm2' });
  const lines = fs.readFileSync(decisionsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[1].model, 'm2');
});

t('超过阈值 → 只留最后 N 行（不是全清空）', () => {
  const { u, decisionsFile } = mk({ now: day('2026-12-12'), decisionsMaxBytes: 50, decisionsKeep: 3 });
  for (let i = 0; i < 40; i += 1) u.decisions({ i });
  const lines = fs.readFileSync(decisionsFile, 'utf8').trim().split('\n').filter(Boolean);
  // 轮转是"超阈值才截"，所以最后一次截断之后还会再追加几行：上限是 keep + 一条阈值内的增量
  assert.ok(lines.length <= 6, `应被截到个位数行，实际 ${lines.length}`);
  const nums = lines.map((l) => JSON.parse(l).i);
  assert.equal(nums[nums.length - 1], 39, '最后一条必须是最新写入的');
  assert.ok(nums[0] > 20, `老记录应被清掉，最早一条是 ${nums[0]}`);
});

t('decisions 写盘失败不抛', () => {
  const { u } = mk({ now: day('2026-12-12'), fs: { mkdirSync: () => { throw new Error('EACCES'); }, appendFileSync: () => { throw new Error('EACCES'); } } });
  assert.doesNotThrow(() => u.decisions({ a: 1 }));
});

// ── 复读惩罚器 ───────────────────────────────────────────────────────
const cfgWith = (rp) => ({ dsh: { gateway: { repetitionPenalty: rp } } });

t('没配 → 原样返回同一个对象（不复制）', () => {
  const p = { model: 'm' };
  assert.equal(applyRepetitionPenalty(p, 'group', {}), p);
  assert.equal(applyRepetitionPenalty(p, 'group', cfgWith({ enabled: false })), p);
});

t('别名不在名单 → 原样返回（杂活/摘要不加惩罚）', () => {
  const p = { model: 'm' };
  assert.equal(applyRepetitionPenalty(p, 'auto', cfgWith({ frequency: 0.3 })), p);
});

t('默认名单是 private/group/scripts', () => {
  for (const alias of ['private', 'group', 'scripts']) {
    const out = applyRepetitionPenalty({ model: 'm' }, alias, cfgWith({ frequency: 0.3, presence: 0.2 }));
    assert.equal(out.frequency_penalty, 0.3, `${alias} 应加惩罚`);
  }
  assert.equal(applyRepetitionPenalty({ model: 'm' }, 'vision', cfgWith({ frequency: 0.3 })).frequency_penalty, undefined);
});

t('调用方显式传 0 → 不覆盖（他自己关掉了这一项）', () => {
  const out = applyRepetitionPenalty({ model: 'm', frequency_penalty: 0 }, 'group', cfgWith({ frequency: 0.3, presence: 0.2 }));
  assert.equal(out.frequency_penalty, 0);
  assert.equal(out.presence_penalty, 0.2);
});

t('配置里 0 或非数字 → 不加（0 表示不改行为，不是"设成 0"）', () => {
  const a = applyRepetitionPenalty({ model: 'm' }, 'group', cfgWith({ frequency: 0, presence: 'x' }));
  assert.equal(a.frequency_penalty, undefined);
  assert.equal(a.presence_penalty, undefined);
});

t('自定义 aliases 生效', () => {
  const cfg = cfgWith({ frequency: 0.5, aliases: ['auto'] });
  assert.equal(applyRepetitionPenalty({ model: 'm' }, 'auto', cfg).frequency_penalty, 0.5);
  assert.equal(applyRepetitionPenalty({ model: 'm' }, 'group', cfg).frequency_penalty, undefined);
});

t('cfg 取属性就抛错 → 原样返回（惩罚器不该让请求失败）', () => {
  const boom = { get dsh() { throw new Error('boom'); } };
  const p = { model: 'm' };
  assert.equal(applyRepetitionPenalty(p, 'group', boom), p);
});

t('不修改入参 payload', () => {
  const p = { model: 'm' };
  const out = applyRepetitionPenalty(p, 'group', cfgWith({ frequency: 0.3, presence: 0.2 }));
  assert.equal(p.frequency_penalty, undefined);
  assert.notEqual(out, p);
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`\n${process.exitCode ? '❌' : '✅'} ${pass} 条断言通过`);