#!/usr/bin/env node
// test-person-model.mjs — 对人画像层回归（2026-12-01 建）
// 判据：改 person-model 任何一处，先跑这个，绿了再说。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = path.join(os.tmpdir(), 'pm-test-' + Date.now());
process.env.PERSON_MODEL_DIR = TMP;
process.env.OWNER_QQ = '10001';

const L = await import('../src/person-model-lib.mjs');
let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); }
};
const eq = (a, b, msg = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} 期望 ${JSON.stringify(b)} 实得 ${JSON.stringify(a)}`); };
const ok = (c, msg = '断言失败') => { if (!c) throw new Error(msg); };

// 北京时间 2026-12-01 00:30 的 UTC 表示
const BJ_0030 = Date.parse('2026-11-30T16:30:00Z');
const BJ_2100 = Date.parse('2026-12-01T13:00:00Z');

console.log('【时区】');
t('occurredAt 是 UTC，转北京小时不能偏 8 小时', () => {
  eq(L.localHour(BJ_0030), 0, '00:30 北京');
  eq(L.localHour(BJ_2100), 21, '21:00 北京');
  eq(L.localDay(BJ_0030), '2026-12-01', '跨日边界');
});

console.log('【节律统计】');
t('空样本不炸，返回 empty', () => {
  const r = L.buildRhythm([]);
  eq(r.empty, true); eq(r.samples, 0);
});
t('同一晚聊 50 句只算 1 天（按天去重）', () => {
  const ts = Array.from({ length: 50 }, (_, i) => BJ_0030 + i * 60000);
  const r = L.buildRhythm(ts);
  eq(r.sampleDays, 1, '天数'); eq(r.samples, 50, '样本数');
  eq(r.nightRate, 1, '深夜率按天算=1');
});
t('深夜率：3 天里 2 天有 0-3 点活动 → 0.67', () => {
  const ts = [BJ_0030, BJ_0030 - 86400000, BJ_2100 - 2 * 86400000];
  const r = L.buildRhythm(ts);
  eq(r.sampleDays, 3); eq(r.nightRate, 0.67);
});
t('峰值窗口能合并相邻小时', () => {
  const ts = [];
  for (let d = 0; d < 5; d++) for (const h of [20, 21, 22, 9]) ts.push(BJ_2100 + d * 86400000 + (h - 21) * 3600000);
  const r = L.buildRhythm(ts);
  ok(r.peakWindows.some((w) => w.includes('20') && w.includes('22')), '应合并出 20-22时，实得 ' + r.peakWindows.join(','));
});
t('趋势用小时比，不能算出天文数字', () => {
  const now = BJ_2100 + 10 * 86400000;
  const ts = [];
  for (let d = 0; d < 20; d++) ts.push(BJ_2100 - d * 86400000);
  for (let d = 0; d < 6; d++) ts.push(now - d * 86400000 + 3 * 3600000);
  const r = L.buildRhythm(ts, { now });
  ok(!/亿|e\+/.test(r.trend), '趋势文本异常：' + r.trend);
  ok(/稳定|往后漂 [1-6] 小时|往前挪 [1-6] 小时/.test(r.trend), '趋势应是人话：' + r.trend);
});
t('样本不足时不硬给趋势结论', () => {
  const r = L.buildRhythm([BJ_0030, BJ_0030 + 60000], { now: BJ_0030 });
  eq(r.trend, '样本不足');
});

console.log('【证据计数：攒够才显形】');
t('note 必须带 source，否则拒收', () => {
  const p = L.emptyProfile('10001');
  let threw = false;
  try { L.noteFact(p, { key: '饮食', text: '爱吃辣' }); } catch { threw = true; }
  ok(threw, '没来源应抛错');
});
t('1 次证据不进注入，3 次才进', () => {
  const p = L.emptyProfile('10001');
  L.noteFact(p, { key: '饮食', text: '爱吃辣', source: 'm1' });
  ok(!L.renderForPrompt(p).includes('爱吃辣'), '1 次不该注入');
  L.noteFact(p, { key: '饮食', text: '爱吃辣', source: 'm2' });
  ok(!L.renderForPrompt(p).includes('爱吃辣'), '2 次不该注入');
  L.noteFact(p, { key: '饮食', text: '爱吃辣', source: 'm3' });
  ok(L.renderForPrompt(p).includes('爱吃辣'), '3 次应注入');
  eq(p.stable[0].evidence, 3);
});
t('近似文本算同一条（补强而非新增）', () => {
  const p = L.emptyProfile('10001');
  L.noteFact(p, { key: '饮食', text: '爱吃辣', source: 'a' });
  const r = L.noteFact(p, { key: '饮食', text: '爱吃辣的', source: 'b' });
  eq(r.action, 'reinforce'); eq(p.stable.length, 1);
});
t('同 key 不同说法存冲突，不覆盖旧结论', () => {
  const p = L.emptyProfile('10001');
  L.noteFact(p, { key: '饮食', text: '爱吃辣', source: 'a' });
  const r = L.noteFact(p, { key: '饮食', text: '最近戒辣了', source: 'b' });
  eq(r.action, 'conflict');
  eq(p.stable[0].text, '爱吃辣', '旧结论不能被覆盖');
  eq(p.stable[0].conflict.length, 1);
});

console.log('【失效与衰减】');
t('过期的不进注入', () => {
  const p = L.emptyProfile('10001');
  for (let i = 0; i < 3; i++) L.noteFact(p, { key: '饮食', text: '爱吃辣', source: 's' + i });
  p.stable[0].validUntil = new Date(Date.now() - 86400000).toISOString();
  ok(!L.renderForPrompt(p).includes('爱吃辣'), '过期应剔除');
});
t('30 天没确认过就降权', () => {
  const p = L.emptyProfile('10001');
  const old = Date.now() - 100 * 86400000;
  for (let i = 0; i < 3; i++) L.noteFact(p, { key: '饮食', text: '爱吃辣', source: 's' + i, now: old });
  L.decayStable(p, Date.now());
  ok((p.stable[0].decayFactor ?? 1) < 1, '应有衰减因子，实得 ' + p.stable[0].decayFactor);
});
t('recent 过期自动清掉', () => {
  const p = L.emptyProfile('10001');
  p.recent = [{ text: '在写作业', expiresAt: new Date(Date.now() - 1000).toISOString() }];
  L.pruneRecent(p);
  eq(p.recent.length, 0);
});

console.log('【写盘与回滚】');
t('saveProfile 先备份再写，ops 留痕', () => {
  const p = L.emptyProfile('10001');
  p.name = '测试';
  L.saveProfile(p, { reason: '第一次' });
  p.name = '改过';
  L.saveProfile(p, { reason: '第二次' });
  const dir = path.dirname(L.profilePath('10001'));
  const baks = fs.readdirSync(dir).filter((f) => f.includes('.bak-'));
  ok(baks.length >= 1, '应至少一份备份');
  ok(fs.existsSync(path.join(dir, 'ops.jsonl')), 'ops.jsonl 应存在');
  const ops = fs.readFileSync(path.join(dir, 'ops.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  eq(ops.length, 2); eq(ops[1].reason, '第二次');
});
t('画像文件坏了不炸，返回空画像并留痕', () => {
  fs.writeFileSync(L.profilePath('10002'), '{坏 json', 'utf8');
  const p = L.loadProfile('10002');
  eq(p.stable.length, 0);
  ok(fs.readFileSync(path.join(path.dirname(L.profilePath('10002')), 'ops.jsonl'), 'utf8').includes('load-failed'));
});

console.log('【注入文本】');
t('没数据时不输出任何字符（零 token）', () => {
  eq(L.renderForPrompt(L.emptyProfile('10003')), '');
});
t('节律样本太少不给结论（<3 天）', () => {
  const p = L.emptyProfile('10003');
  p.rhythm = { ...L.buildRhythm([BJ_0030, BJ_2100]), sampleDays: 1 };
  ok(!L.renderForPrompt(p).includes('作息'), '样本不足不该说作息');
});

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
