#!/usr/bin/env node
// test-affinity-axes.mjs — 五轴账本的回归测试（2026-11-26）
//
// 口径出处：waifustack 五轴（Trust/Affection/Respect/Excitement/Devotion，各 1~10，
// Affinity=平均(Trust,Affection)）+ virtualship（单次封顶·附理由·回中）
// + 拨测网（非对称衰减）+ misskey-bot（阻力机制·近重复去重）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAxesStore, extractAxisSignals, stageOf, AXIS_KEYS } from '../src/affinity/affinity-axes.js';
import { classifyMessage } from '../src/affinity/affinity-lib.js';

let pass = 0;
function ok(name, fn) {
  try { fn(); pass += 1; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; }
}

const NOW = Date.now();
// 每个用例一份独立临时账本：共用文件会让上一条用例的分数串到下一条（第一版就踩了这个坑）。
function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aff-axes-'));
  return createAxesStore(path.join(dir, 'affinity-axes.json'), path.join(dir, 'affinity-axes-history.jsonl'), { log: () => {} });
}
const verdict = (t) => classifyMessage(t);

console.log('好感度·多轴账本');

ok('新人五轴都是 5（陌生人）', () => {
  const s = fresh();
  const r = s.read('group:x', '新人');
  assert.equal(r, null, '没打过交道的人不该有账');
  s.recordMessage('group:x', '新人', '今天天气不错', { wordVerdict: verdict('今天天气不错') }, NOW);
  const r2 = s.read('group:x', '新人');
  for (const a of AXIS_KEYS) assert.equal(r2.axes[a], 5, a + ' 应还是 5');
});

ok('被骂：好感 −1、尊重 −1（单次封顶 ±1）', () => {
  const s = fresh();
  const t = '你这蠢货真笨';
  s.recordMessage('group:x', '甲', t, { wordVerdict: verdict(t) }, NOW);
  const r = s.read('group:x', '甲');
  assert.equal(r.axes.affection, 4);
  assert.equal(r.axes.respect, 4);
  assert.equal(r.axes.trust, 5, '骂人不该动信任轴');
});

ok('被夸：好感 +1、尊重 +1', () => {
  const s = fresh();
  const t = '你真可爱，谢谢你';
  s.recordMessage('group:x', '甲', t, { wordVerdict: verdict(t) }, NOW);
  const r = s.read('group:x', '甲');
  assert.equal(r.axes.affection, 6);
  assert.equal(r.axes.respect, 6);
});

ok('守信/认错：信任 +1；失约：信任 −1', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '说好的我改好了', { wordVerdict: verdict('说好的我改好了') }, NOW);
  assert.equal(s.read('group:x', '甲').axes.trust, 6, '守信应加信任');
  s.recordMessage('group:x', '乙', '我忘了说好的那事', { wordVerdict: verdict('我忘了说好的那事') }, NOW);
  assert.equal(s.read('group:x', '乙').axes.trust, 4, '失约应减信任');
});

ok('有趣互动：兴奋 +1；灌水不加', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '哈哈哈哈笑死我了', { wordVerdict: verdict('哈哈哈哈笑死我了') }, NOW);
  assert.equal(s.read('group:x', '甲').axes.excitement, 6);
  s.recordMessage('group:x', '乙', '沙发', { wordVerdict: verdict('沙发') }, NOW);
  assert.equal(s.read('group:x', '乙').axes.excitement, 5, '灌水不该加分');
});

ok('主动关心 / 私聊 / 深夜：投入 +1', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '早点睡，别熬夜', { wordVerdict: verdict('早点睡，别熬夜') }, NOW);
  assert.equal(s.read('group:x', '甲').axes.devotion, 6, '主动关心应加投入');
  s.recordMessage('private:x', '乙', '在吗', { wordVerdict: verdict('在吗'), isPrivate: true }, NOW);
  assert.equal(s.read('private:x', '乙').axes.devotion, 6, '私聊应加投入');
  s.recordMessage('group:x', '丙', '随便聊聊', { wordVerdict: verdict('随便聊聊'), hour: 2 }, NOW);
  assert.equal(s.read('group:x', '丙').axes.devotion, 6, '深夜应加投入');
});

ok('每日封顶：同一天多次同类正向只加 1 分', () => {
  const s = fresh();
  for (let i = 0; i < 5; i += 1) {
    s.recordMessage('group:x', '甲', '你真可爱' + i, { wordVerdict: verdict('你真可爱' + i) }, NOW + i * 1000);
  }
  assert.equal(s.read('group:x', '甲').axes.affection, 6, '一天最多涨 1 分');
});

ok('近重复去重：30 分钟内同一句不重复计分', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW);
  s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW + 60 * 1000);
  assert.equal(s.read('group:x', '甲').axes.affection, 6, '重复句不该再加分');
});

ok('取值不越界 1~10', () => {
  const s = fresh();
  for (let day = 0; day < 20; day += 1) {
    s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW + day * 86400_000);
  }
  assert.ok(s.read('group:x', '甲').axes.affection <= 10, '不能超过 10');
  assert.ok(s.read('group:x', '甲').axes.affection >= 1, '不能低于 1');
});

ok('Affinity = 平均(信任, 好感)；阶段闸按里程碑', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '说好的我改好了', { wordVerdict: verdict('说好的我改好了') }, NOW);
  s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW);
  const r = s.read('group:x', '甲');
  assert.equal(r.affinity, 6, '平均(信任6, 好感6)=6');
  assert.equal(r.stage.key, 'comfort', '好感 6 应进「舒适区」（解冻=4，舒适区=5 起）');
  assert.equal(stageOf({ affection: 4, trust: 4 }).key, 'thaw', '好感 4 应是「解冻」');
  assert.equal(stageOf({ affection: 6, trust: 8 }).key, 'secret', 'Affinity≥7 应是「秘密」');
});

ok('长时间没互动：轴值缓慢回中（不回满也不回零）', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW);
  const later = NOW + 10 * 86400_000;
  s.recordMessage('group:x', '甲', '嗯', { wordVerdict: verdict('嗯') }, later);
  const a = s.read('group:x', '甲').axes.affection;
  assert.ok(a > 5 && a < 6, '回中应介于中位与原值之间，实际 ' + a);
});

ok('双线：base 与 dyn 分开记（动态项快涨慢落）', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW);
  const r = s.read('group:x', '甲');
  assert.ok(r.lines.affection, '要同时给出 base/dyn');
  assert.equal(r.lines.affection.base, 5, 'base 还没被合并');
  assert.equal(r.lines.affection.dyn, 1, '涨的先落在动态项');
  assert.equal(r.axes.affection, 6, '有效值 = base + dyn');
});

ok('非对称合并：正 7% 并进基线，负 15% 更快固化', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW);
  s.recordMessage('group:x', '甲', '嗯', { wordVerdict: verdict('嗯') }, NOW + 86400_000);
  const up = s.read('group:x', '甲').lines.affection;
  assert.ok(up.base > 5, '正向应并进 base，实际 ' + up.base);
  const s2 = fresh();
  s2.recordMessage('group:x', '乙', '你这蠢货', { wordVerdict: verdict('你这蠢货') }, NOW);
  s2.recordMessage('group:x', '乙', '嗯', { wordVerdict: verdict('嗯') }, NOW + 86400_000);
  const down = s2.read('group:x', '乙').lines.affection;
  assert.ok(down.base < 5, '负向应并进 base，实际 ' + down.base);
  assert.ok((5 - down.base) > (up.base - 5), '负向应比正向更快固化（非对称）');
});

ok('阻力机制：高位时正向要连来两次才生效', () => {
  const s = fresh();
  // 先把好感轴推到高位：每天一次正向，连续 4 天
  for (let d = 0; d < 4; d += 1) {
    s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW + d * 86400_000);
  }
  // 第 5 天：先用一条无信号消息触发跨天结算，再取基准值（结算本身会动分，不能混进来比）
  const day5 = NOW + 5 * 86400_000;
  s.recordMessage('group:x', '甲', '嗯', { wordVerdict: verdict('嗯') }, day5);
  const base5 = s.read('group:x', '甲').axes.affection;
  assert.ok(base5 >= 7, '应已到高位区，实际 ' + base5);
  // 高位正向：第一次被阻力挡住
  s.recordMessage('group:x', '甲', '你真棒', { wordVerdict: verdict('你真棒') }, day5 + 1000);
  const after1 = s.read('group:x', '甲').axes.affection;
  assert.equal(after1, base5, '高位第一次正向应被阻力挡住');
  // 第二次才生效（换一句同样被认成夸的，避免被近重复去重吃掉）
  s.recordMessage('group:x', '甲', '你真棒呀', { wordVerdict: verdict('你真棒呀') }, day5 + 2000);
  const after2 = s.read('group:x', '甲').axes.affection;
  assert.ok(after2 > after1, '高位第二次正向应生效，实际 ' + after1 + '→' + after2);
});

ok('Levenshtein 近重复：改一个字也算同一句', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '你今天真可爱呀', { wordVerdict: verdict('你今天真可爱呀') }, NOW);
  s.recordMessage('group:x', '甲', '你今天真可爱哇', { wordVerdict: verdict('你今天真可爱哇') }, NOW + 60 * 1000);
  assert.equal(s.read('group:x', '甲').axes.affection, 6, '近似重复不该再加分');
});

ok('艾宾浩斯：动态项先快后慢衰减', () => {
  const s = fresh();
  s.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW);
  s.recordMessage('group:x', '甲', '嗯', { wordVerdict: verdict('嗯') }, NOW + 86400_000);
  const d1 = s.read('group:x', '甲').lines.affection.dyn;
  const s2 = fresh();
  s2.recordMessage('group:x', '甲', '你真可爱', { wordVerdict: verdict('你真可爱') }, NOW);
  s2.recordMessage('group:x', '甲', '嗯', { wordVerdict: verdict('嗯') }, NOW + 5 * 86400_000);
  const d5 = s2.read('group:x', '甲').lines.affection.dyn;
  assert.ok(d1 > d5, '时间越久动态项衰减越多（先快后慢），1天=' + d1 + ' 5天=' + d5);
  assert.ok(d5 >= 0 && d5 < d1, '动态项不能变负');
});

ok('变动流水带依据与原话', () => {
  const s = fresh();
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'aff-axes-hist-'));
  const s2 = createAxesStore(path.join(dir2, 'a.json'), path.join(dir2, 'a.jsonl'), { log: () => {} });
  s2.recordMessage('group:x', '甲', '我改好了', { wordVerdict: verdict('我改好了') }, NOW);
  const lines = fs.readFileSync(path.join(dir2, 'a.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(lines.length >= 1);
  assert.ok(lines[0].reason && lines[0].reason.length > 0, '要有理由');
  assert.ok(lines[0].snippet && lines[0].snippet.length > 0, '要有原话');
  assert.equal(lines[0].axis, 'trust');
});

ok('信号抽取：肯定不凭空加分', () => {
  const sigs = extractAxisSignals('今天天气不错', { wordVerdict: verdict('今天天气不错') });
  assert.equal(sigs.length, 0);
});
