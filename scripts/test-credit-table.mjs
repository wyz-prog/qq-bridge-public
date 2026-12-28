#!/usr/bin/env node
/** credit-table.mjs 解析单测：用真实日报行样本，防止格式漂移后表格静默空白。 */
import assert from 'node:assert/strict';
import { parseCreditTable, snapshotOf, applyYesterday, prevDay } from '../src/credit-table.mjs';

let pass = 0;
const test = (name, fn) => {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
};

const REAL_LINES = [
  '回归：2026-11-24 实跑 79 PASS / 0 FAIL ✅',
  '签到｜果办 未领到｜MiniMax 152（余 710.6） · 131（余 6718.9） · 192（余 6600）｜Qoder 1/1 号已签（余 181）｜Trae 3/3 号已签（余 5191）｜灵犀 未跑',
  '积分余量｜浣熊 6281 7391 · 6591 7500 · 8212 4200 分（读数 11 小时前）｜天翼 152 1200 · 192 1200 分 · 到期日未公开',
  '临期｜7 天内：百度 3000 分 12-06',
  '探针｜昨日 123 次 · 今日 27/120 次',
];

test('真实样本：解析出各平台账号与余额', () => {
  const rows = parseCreditTable(REAL_LINES);
  const find = (p, a) => rows.find((r) => r.platform === p && r.account === a);
  assert.equal(find('MiniMax', '152').balance, 710.6);
  assert.equal(find('MiniMax', '131').balance, 6718.9);
  assert.equal(find('Qoder', '合计').balance, 181);
  assert.equal(find('Trae', '合计').balance, 5191);
  assert.equal(find('浣熊', '6281').balance, 7391);
  assert.equal(find('浣熊', '8212').balance, 4200);
  assert.equal(find('天翼', '152').balance, 1200);
  assert.equal(find('果办', '—').signin, '未领到');
  assert.equal(find('灵犀', '—').signin, '未跑');
  assert.equal(find('百度', '—').expiring, '12-06');
});

test('果办余额由后端补入', () => {
  const rows = parseCreditTable(REAL_LINES, { guanguanBalance: 4550 });
  assert.equal(rows.find((r) => r.platform === '果办').balance, 4550);
});

test('浣熊同余额合并格式「7391 分（3 号）」', () => {
  const rows = parseCreditTable(['积分余量｜浣熊 7391 分（3 号）']);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].account, '合计');
  assert.equal(rows[0].balance, 7391);
});

test('老 fixture / 空 lines 不抛错', () => {
  assert.deepEqual(parseCreditTable(null), []);
  assert.deepEqual(parseCreditTable([]), []);
  assert.deepEqual(parseCreditTable(['签到｜']), []);
  assert.deepEqual(parseCreditTable(['随便一行']), []);
});

test('快照与较昨日：跨月正确', () => {
  assert.equal(prevDay('2026-12-01'), '2026-11-30');
  assert.equal(prevDay('2026-01-01'), '2025-12-31');
  const rows = parseCreditTable(REAL_LINES);
  const snaps = { '2026-12-01': snapshotOf(rows, '2026-12-01') };
  snaps['2026-12-01'].accounts['MiniMax:152'] = 800; // 故意用老格式（纯数字），验证兼容
  delete snaps['2026-12-01'].accounts['MiniMax:131']; // 造一个「昨天没记到」的账号
  applyYesterday(rows, snaps, '2026-12-02');
  assert.equal(rows.find((r) => r.platform === 'MiniMax' && r.account === '152').delta, -89.4);
  assert.equal(rows.find((r) => r.platform === 'MiniMax' && r.account === '131').delta, null);
  assert.equal(rows.find((r) => r.platform === '浣熊' && r.account === '6281').delta, 0);
});

test('每日刷新供应商（loomy/魔塔）由后端注入并进快照', () => {
  const rows = parseCreditTable(REAL_LINES, { dailyRefresh: [
    { platform: 'loomy', account: '合计', balance: 0, signin: '每日刷新', note: '每日赠送积分，不探针' },
    { platform: '魔塔', account: '号1', balance: 182, signin: '每日刷新' },
    { platform: '魔塔', account: '号2', balance: 296, signin: '每日刷新' },
  ] });
  assert.equal(rows.find((r) => r.platform === 'loomy').balance, 0);
  assert.equal(rows.find((r) => r.platform === '魔塔' && r.account === '号2').balance, 296);
  const snap = snapshotOf(rows, '2026-12-02');
  assert.deepEqual(snap.accounts['loomy:合计'], { balance: 0, signin: '每日刷新' });
  assert.deepEqual(snap.accounts['魔塔:号1'], { balance: 182, signin: '每日刷新' });
});

test('快照记签到状态，昨未签→今已签可对照', () => {
  const todayRows = parseCreditTable(REAL_LINES);
  const snap = snapshotOf(todayRows, '2026-12-02');
  assert.deepEqual(snap.accounts['MiniMax:152'], { balance: 710.6, signin: '已签' });
  assert.deepEqual(snap.accounts['浣熊:6281'], { balance: 7391, signin: '—' });

  // 造昨日快照：MiniMax 152 昨天未签且余额更低；其余用新格式
  const prevRows = parseCreditTable(REAL_LINES).map((r) => ({ ...r, signin: r.platform === 'MiniMax' ? '未签' : r.signin, balance: r.balance - 100 }));
  const snaps = { '2026-12-01': snapshotOf(prevRows, '2026-12-01') };
  const rows2 = parseCreditTable(REAL_LINES);
  applyYesterday(rows2, snaps, '2026-12-02');
  const mm = rows2.find((r) => r.platform === 'MiniMax' && r.account === '152');
  assert.equal(mm.prevSignin, '未签');
  assert.equal(mm.delta, 100);
  assert.equal(rows2.find((r) => r.platform === '浣熊' && r.account === '6281').prevSignin, '—');
});

// 2026-12-05：新加的非数字账号名（MiniMax new / 天翼 user_3）必须进表格。
// 用户报「账号积分余额没根据新加的账号更新」——根因是账号正则只认 \d{2,5}。
const NEW_ACCT_LINES = [
  '签到｜MiniMax 152（余 1800） · 131（余 1400） · 192（余 400） · new（余 400）｜Trae 3/3 号已签（余 6364）',
  '积分余量｜浣熊 6281 7377 · 6591 7427 分｜天翼 152 1500 · 192 1500 · user_3 400 · 138 6273 分 · 到期日未公开',
];

test('非数字账号名（new / user_3）必须解析进表格', () => {
  const rows = parseCreditTable(NEW_ACCT_LINES);
  const find = (p, a) => rows.find((r) => r.platform === p && r.account === a);
  const mmNew = find('MiniMax', 'new');
  const tyUser3 = find('天翼', 'user_3');
  assert.ok(mmNew, 'MiniMax 的 new 账号应被解析');
  assert.equal(mmNew.balance, 400);
  assert.equal(mmNew.signin, '已签');
  assert.ok(tyUser3, '天翼的 user_3 账号应被解析');
  assert.equal(tyUser3.balance, 400);
  assert.ok(find('MiniMax', '152'), '老的数字账号不能回归丢失');
  assert.ok(find('天翼', '138'), '老的数字账号不能回归丢失');
});

test('灵犀「合计 X」格式要读成余额（不是「余 X」）', () => {
  const rows = parseCreditTable(['签到｜灵犀 4/4 号已签（910 / 275 / 900 / 734，合计 2819）']);
  const hit = rows.find((r) => r.platform === '灵犀');
  assert.ok(hit, '灵犀行应存在');
  assert.equal(hit.balance, 2819, '合计余额应被读到');
  assert.equal(hit.signin, '4/4 已签');
});

test('快照 key 用非数字账号名也能跨日对账', () => {
  const rows = parseCreditTable(NEW_ACCT_LINES);
  const snap = snapshotOf(rows, '2026-12-04');
  assert.ok(snap.accounts['MiniMax:new'], '快照要记 new 账号');
  assert.equal(snap.accounts['天翼:user_3'].balance, 400);
  const rows2 = parseCreditTable(NEW_ACCT_LINES);
  applyYesterday(rows2, { '2026-12-04': snap }, '2026-12-05');
  assert.equal(rows2.find((r) => r.platform === '天翼' && r.account === 'user_3').delta, 0);
});

if (!process.exitCode) console.log(`\n${pass}/${pass} PASS`);
