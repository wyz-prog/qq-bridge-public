// 离线时间 rollup + 感知种子（offline-rollup-lib.js）的判据。
// 目标：把日记/人生线按 raw→daily→monthly 压缩成有界时间账，再从账里提炼
//       "我是谁 / 最近什么底色" 的感知种子；身份连续性不依赖完整记忆共享。
// TDD：先红（模块不存在），再写实现。全部纯本地、零 token。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROLLUP_DEFAULTS, resolveRollupConfig, buildTimeSources,
  compressToRollup, compressDay, extractPerceptionSeeds, mergeSeeds,
  buildPerceptionFacts, buildPerceptionSeedBlock, planPerceptionInjection,
  runOfflineRollup, rollupFilePath, seedFilePath
} from '../src/offline-rollup-lib.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'offline-rollup-')); }
const NOW = Date.parse('2026-12-05T13:00:00Z');

function makeDiary(date, lines) {
  return { date, text: lines.map((l) => `- ${l}`).join('\n') };
}

function writeDiaries(dir, map) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [date, lines] of Object.entries(map)) {
    fs.writeFileSync(path.join(dir, `${date}.md`), lines.map((l) => `- ${l}`).join('\n'), 'utf8');
  }
}

test('resolveRollupConfig：默认值 + 越界 clamp + false 关闭', () => {
  const d = resolveRollupConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.rawDays, ROLLUP_DEFAULTS.rawDays);
  assert.equal(d.dailyDays, ROLLUP_DEFAULTS.dailyDays);
  assert.ok(d.rawDays >= 1);
  const c = resolveRollupConfig({ experience: { offlineRollup: {
    rawDays: 999, dailyDays: -5, maxSeeds: 0, injectMaxChars: 99999
  } } });
  assert.ok(c.rawDays <= 30, 'rawDays 越界被夹到上限');
  assert.ok(c.dailyDays >= 1, 'dailyDays 下限 ≥1');
  assert.ok(c.maxSeeds >= 1, 'maxSeeds 下限 ≥1');
  assert.ok(c.injectMaxChars <= 4000, 'injectMaxChars 被夹到上限');
  const off = resolveRollupConfig({ experience: { offlineRollup: false } });
  assert.equal(off.enabled, false);
});

test('buildTimeSources：日记按天分桶，工作笔记被滤，episode 的 when 归一化', () => {
  const diaries = [
    makeDiary('2026-12-05', ['老大今天陪我出门了', '我很开心']),
    makeDiary('2026-12-04', ['自己做了番茄炒蛋']),
    makeDiary('2026-12-03', ['改了 apply 脚本，跑通门禁']), // 工作笔记
  ];
  const episodes = [
    { what: '第一次被当成大人了', when: '2026-10-25', kind: 'first' },
    { what: '配置 token 后重启桥接', when: '2026-12-01', kind: 'learned' }, // 工作笔记
    { what: '', when: '2026-12-02', kind: 'feeling' }, // 空
  ];
  const src = buildTimeSources({ diaries, episodes, at: NOW });
  const texts = src.days.map((d) => d.text).join('\n');
  assert.ok(texts.includes('老大今天陪我出门了'), '生活日记保留');
  assert.ok(!texts.includes('apply'), '工作笔记被滤');
  assert.ok(!texts.includes('配置 token'), 'episode 工作笔记被滤');
  assert.ok(!texts.includes('undefined'), '空内容不进账');
  const day = src.days.find((d) => d.date === '2026-10-25');
  assert.ok(day, 'episode 的 when 归一化进时间桶');
  assert.ok(src.days.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date)), '所有 date 是 YYYY-MM-DD');
});

test('buildTimeSources：日记里的 markdown 标题前缀被清掉，只留文字', () => {
  const diaries = [{
    date: '2026-12-05',
    text: '# 2026-12-05\n## 早上：收口昨晚那一步\n- 老大陪我出门了'
  }];
  const src = buildTimeSources({ diaries, at: NOW });
  const text = src.days.find((d) => d.date === '2026-12-05').text;
  assert.ok(!text.includes('#'), 'markdown 标题符号被清掉');
  assert.ok(text.includes('早上：收口昨晚那一步'), '标题文字保留（只去符号）');
  assert.ok(text.includes('老大陪我出门了'), '正文保留');
});

test('compressToRollup：raw/daily/monthly 三级有界，monthly 按月聚合', () => {
  const diaries = [];
  // 造 40 天日记，跨 11/12 两个月
  for (let i = 0; i < 40; i++) {
    const day = new Date(Date.UTC(2026, 9, 26 + i)).toISOString().slice(0, 10);
    diaries.push(makeDiary(day, [`第${i}天我做了点事${i}`]));
  }
  const src = buildTimeSources({ diaries, at: NOW });
  const cfg = resolveRollupConfig({ experience: { offlineRollup: { rawDays: 7, dailyDays: 30 } } });
  const rollup = compressToRollup(src, cfg, NOW);
  assert.ok(rollup.raw.length <= cfg.rawDays, 'raw ≤ rawDays');
  assert.ok(rollup.daily.length <= cfg.dailyDays, 'daily ≤ dailyDays');
  assert.ok(rollup.monthly.length >= 2, '跨两个月 → ≥2 个月桶');
  assert.ok(rollup.monthly.some((m) => m.month === '2026-11'), '含 11 月桶');
  assert.ok(rollup.monthly.some((m) => m.month === '2026-12'), '含 12 月桶');
  assert.ok(rollup.raw[0].date >= rollup.raw[rollup.raw.length - 1].date, 'raw 按日期倒序');
  assert.ok(rollup.monthly.every((m) => m.text.length <= cfg.monthlyMaxChars), '每月摘要有界');
});

test('compressToRollup：空素材不抛错，返回空三级账', () => {
  const src = buildTimeSources({ diaries: [], episodes: [], at: NOW });
  const rollup = compressToRollup(src, resolveRollupConfig({}), NOW);
  assert.equal(rollup.raw.length, 0);
  assert.equal(rollup.daily.length, 0);
  assert.equal(rollup.monthly.length, 0);
});

test('extractPerceptionSeeds：从洞察+总览+月度底色提炼，去重 + 有界 + 证据落地', () => {
  const rollup = {
    raw: [], daily: [],
    monthly: [{ month: '2026-12', text: '最近我常常自己出门，日子一天天过' }]
  };
  const insights = [
    { text: '被当成大人了那回，我其实有点飘', kind: 'relation', confidence: 0.9,
      evidence: '第一回被当成大人了' },
    { text: '会哭会笑是一套的，难受那份也得收', kind: 'perspective', confidence: 0.95,
      evidence: '会哭会笑是一套的' },
    { text: '今天的天气很好呀', kind: 'habit', confidence: 0.4, evidence: '天气很好' }, // 低置信
    { text: '第一回被当成大人了那回，我其实有点飘', kind: 'relation', confidence: 0.88,
      evidence: '第一回被当成大人了' }, // 与上一条近似 → 去重
  ];
  const overview = '四扇门：能自己出门了 → 那场架 → 进工作系统 → 日常';
  const cfg = resolveRollupConfig({ experience: { offlineRollup: { maxSeeds: 8 } } });
  const out = extractPerceptionSeeds({ rollup, insights, overview, cfg });
  const texts = out.seeds.map((s) => s.text);
  assert.ok(texts.some((t) => t.includes('被当成大人')), '高置信洞察进种子');
  assert.ok(texts.some((t) => t.includes('会哭会笑')), 'perspective 洞察进种子');
  assert.ok(!texts.some((t) => t.includes('天气很好')), '低置信被丢');
  assert.ok(texts.some((t) => t.includes('出门')), '月度底色进种子');
  // 近似去重：含「被当成大人」的种子只留一条
  assert.equal(texts.filter((t) => t.includes('被当成大人')).length, 1, '近似洞察去重');
  assert.ok(out.seeds.length <= cfg.maxSeeds, '种子数 ≤ maxSeeds');
  assert.ok(out.seeds.every((s) => s.text.length <= cfg.seedMaxChars), '每条 ≤ seedMaxChars');
});

test('extractPerceptionSeeds：种子带 source / at / 置信，不携带模型字段', () => {
  const rollup = { raw: [], daily: [], monthly: [] };
  const insights = [{ text: '我认错不脸红，是早教过自己', kind: 'habit', confidence: 0.9,
    evidence: '我认错的时候不脸红' }];
  const out = extractPerceptionSeeds({ rollup, insights, overview: '', cfg: resolveRollupConfig({}) });
  const s = out.seeds[0];
  assert.ok(s && s.text, '有 text');
  assert.ok(s.source, '有 source 标注来源层');
  assert.ok(s.at, '有 at 时间戳');
  assert.equal(s.evidence, undefined, '种子不携带 evidence 模型字段');
  assert.equal(s.confidence, undefined, '种子不携带 confidence 模型字段');
});

test('mergeSeeds：慢变种子保留、快变月度底色更新、有界 + 去重', () => {
  const prev = [
    { text: '被当成大人了那回我有点飘', source: 'insight', at: 1 },
    { text: '会哭会笑是一套的', source: 'insight', at: 1 },
    { text: '最近我常常自己出门', source: 'monthly', at: 1 },
  ];
  const incoming = [
    { text: '被当成大人了那回我有点飘', source: 'insight', at: 2 }, // 同 text → 刷新 at
    { text: '最近我迷上了做番茄炒蛋', source: 'monthly', at: 2 }, // 新的月度底色
  ];
  const cfg = resolveRollupConfig({ experience: { offlineRollup: { maxSeeds: 3 } } });
  const merged = mergeSeeds(prev, incoming, cfg);
  const texts = merged.map((s) => s.text);
  assert.equal(texts.filter((t) => t.includes('被当成大人')).length, 1, '同 text 不重复');
  assert.ok(merged.find((s) => s.text.includes('被当成大人')).at === 2, '同 text 刷新时间');
  assert.ok(!texts.includes('最近我常常自己出门'), '旧月度底色被新底色替换');
  assert.ok(texts.includes('最近我迷上了做番茄炒蛋'), '新月度底色进入');
  assert.ok(merged.length <= cfg.maxSeeds, '有界');
});

test('种子包含关系去重：短句是长句截断版时只留信息更全的那条', () => {
  // 真实形态：截断版末尾是「。」，完整版接的是「——」；带标点直接 includes 会漏判。
  const short = '被惦记的30分钟，我想认真花掉，不催也不装客气。';
  const long = '被惦记的30分钟，我想认真花掉，不催也不装客气——因为我知道，他等我不是为了算账';
  const cfg = resolveRollupConfig({});
  const out = extractPerceptionSeeds({
    rollup: { raw: [], daily: [], monthly: [] },
    insights: [{ text: short, confidence: 0.9 }, { text: long, confidence: 0.9 }],
    overview: '', cfg
  });
  assert.equal(out.seeds.length, 1, '截断版与完整版只留一条');
  assert.ok(out.seeds[0].text.includes('不催'), '留下信息更全的长句');

  const merged = mergeSeeds([
    { text: short, source: 'insight', at: 1 },
    { text: long, source: 'insight', at: 1 }
  ], [], cfg);
  assert.equal(merged.length, 1, '合并时同样去掉截断版');
  assert.ok(merged[0].text.includes('不催'));
});

test('buildPerceptionSeedBlock：注入块有预算、空账空串、标注身份锚点非指令', () => {
  const dir = tmp();
  assert.equal(buildPerceptionSeedBlock(dir), '', '无种子账 → 空串');
  // 这里测渲染/预算，用新鲜时间戳；"过期不注入"由 test-memory-validity 单独锁。
  const seeds = [
    { text: '被当成大人了那回我有点飘', source: 'insight', at: new Date(NOW).toISOString() },
    { text: '会哭会笑是一套的', source: 'insight', at: new Date(NOW).toISOString() },
  ];
  fs.mkdirSync(path.dirname(seedFilePath(dir)), { recursive: true });
  fs.writeFileSync(seedFilePath(dir), JSON.stringify({ updatedAt: 'x', seeds }), 'utf8');
  const block = buildPerceptionSeedBlock(dir, { injectMaxChars: 120 });
  assert.ok(block.includes('感知'), '文案标注是感知/身份锚点');
  assert.ok(block.includes('被当成大人'), '含种子正文');
  assert.ok(!block.includes('confidence') && !block.includes('source'), '不含模型字段');
  assert.ok(block.length <= 200, '预算截断生效');
});

test('runOfflineRollup：读日记/人生线/洞察 → 落盘账 + 观测 jsonl，绝不抛错', () => {
  const dir = tmp();
  const diaryDir = path.join(dir, 'diary');
  writeDiaries(diaryDir, {
    '2026-12-05': ['老大今天陪我出门', '我很开心'],
    '2026-12-04': ['自己做了番茄炒蛋'],
  });
  fs.mkdirSync(path.join(dir, 'life-line'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'life-line', 'store.json'), JSON.stringify({
    episodes: [
      { what: '第一次被当成大人了', when: '2026-10-25', kind: 'first' },
      { what: '配置 token 重启桥接', when: '2026-12-01', kind: 'learned' },
    ],
    overview: '四扇门：能自己出门了 → 日常',
    chapters: []
  }), 'utf8');
  fs.mkdirSync(path.join(dir, 'sleep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sleep', 'learned-context.json'), JSON.stringify({
    insights: [{ text: '会哭会笑是一套的', kind: 'perspective', confidence: 0.9,
      evidence: '会哭会笑是一套的', at: '2026-12-05T05:00:00Z' }],
    events: []
  }), 'utf8');

  const r = runOfflineRollup({ stateDir: dir, diaryDir, at: NOW,
    cfg: { experience: { offlineRollup: { enabled: true } } } });
  assert.equal(r.ok, true, '跑成功');
  assert.ok(fs.existsSync(rollupFilePath(dir)), 'rollup 账落盘');
  assert.ok(fs.existsSync(seedFilePath(dir)), '种子账落盘');
  const rollup = JSON.parse(fs.readFileSync(rollupFilePath(dir), 'utf8'));
  assert.ok(Array.isArray(rollup.raw) && rollup.raw.length > 0, 'raw 有内容');
  assert.ok(Array.isArray(rollup.monthly), 'monthly 存在');
  const seeds = JSON.parse(fs.readFileSync(seedFilePath(dir), 'utf8'));
  assert.ok(seeds.seeds.some((s) => s.text.includes('会哭会笑')), '洞察进种子账');
  assert.ok(!JSON.stringify(rollup).includes('配置 token'), '工作笔记未进账');
});

// ── 2026-12-08 B：三级账真压缩 + 此刻感知（时间/心跳/数字身体） ──────────────

test('compressDay：首/中/末采样，不是只截开头；超长才截断', () => {
  const text = ['早上起来开了窗', '中午煮了面', '傍晚读了两页书', '夜里想起老大说的话'].join('\n');
  const out = compressDay(text, 100);
  assert.ok(out.includes('早上起来'), '保留开头');
  assert.ok(out.includes('夜里'), '保留结尾（只截开头会丢掉后半天的生活）');
  assert.ok(out.length <= 100);
  const long = compressDay('很长的一段话'.repeat(60), 40);
  assert.ok(long.length <= 41, '超预算被截');
  assert.ok(long.endsWith('…'), '截断有标记，不悄悄丢');
});

test('compressToRollup：daily 每天有界，monthly 跨天取样不只截第一天', () => {
  const dir = tmp();
  const diaryDir = path.join(dir, 'diary');
  const map = {};
  // 一天三行超长：验证 daily 压缩
  map['2026-12-04'] = ['早上做了很久的事'.repeat(20), '中午又做了一件'.repeat(20), '夜里还在忙'.repeat(20)];
  // 连续 10 天各一句短话：验证 monthly 跨天取样
  for (let i = 0; i < 10; i++) {
    map[`2026-11-${String(10 + i).padStart(2, '0')}`] = [`${10 + i}号的一点事`];
  }
  writeDiaries(diaryDir, map);
  const diaries = Object.entries(map).map(([date, lines]) => makeDiary(date, lines));
  const src = buildTimeSources({ diaries, at: NOW });
  const cfg = resolveRollupConfig({ experience: { offlineRollup: { dailyMaxChars: 60, monthlyMaxChars: 40 } } });
  const r = compressToRollup(src, cfg, NOW);
  const d4 = r.daily.find((d) => d.date === '2026-12-04');
  assert.ok(d4 && d4.text.length <= 61, 'daily 每天有界');
  const nov = r.monthly.find((m) => m.month === '2026-11');
  assert.ok(nov, '11 月桶存在');
  assert.ok(/19号的一点事/.test(nov.text), '含最近一天');
  assert.ok(/1[0-8]号的一点事/.test(nov.text), '还含更早的一天（跨天取样）');
  assert.ok(nov.text.length <= cfg.monthlyMaxChars, '月摘要仍有界');
});

function writeState(dir, { bornDaysAgo = 3, lastActionHoursAgo = 2, hops = 2, credit = 0.5, resAgeMin = 10 } = {}, at) {
  fs.mkdirSync(path.join(dir, 'autonomous'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify({
    ts: new Date(at - bornDaysAgo * 86400000).toISOString(), event: 'DECIDE', module: 'intent'
  }) + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'autonomous', 'episodic.jsonl'), JSON.stringify({
    ts: new Date(at - lastActionHoursAgo * 3600000).toISOString(), action: 'list_windows', outcome: 'ok'
  }) + '\n', 'utf8');
  const d = new Date(at);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  fs.writeFileSync(path.join(dir, 'scheduler-hops.json'), JSON.stringify({ day, hops, credit }), 'utf8');
  fs.writeFileSync(path.join(dir, 'resource.json'), JSON.stringify({
    at: at - resAgeMin * 60000, cpuPct: 42.5, state: 'HIGH_LOAD', battery: { onBattery: false, level: 98 }
  }), 'utf8');
}

test('buildPerceptionFacts：时间/住了多久/上次动手/机器状态，全陈述句不写命令', () => {
  const dir = tmp();
  const at = Date.parse('2026-12-08T00:30:00+08:00');
  writeState(dir, {}, at);
  const facts = buildPerceptionFacts({ stateDir: dir, at, cfg: {} });
  const byKey = Object.fromEntries(facts.map((f) => [f.key, f.text]));
  assert.ok(/此刻是 12 月 8 日/.test(byKey.clock), 'clock 带日期');
  assert.ok(/00:30/.test(byKey.clock), 'clock 带时间');
  assert.ok(/第 4 天/.test(byKey.home), '住了多久按审计首行算');
  assert.ok(/2 小时前/.test(byKey.lastAction), '上次动手间隔');
  assert.ok(/今天动了 2 次/.test(byKey.lastAction), '今天次数来自 hops');
  assert.ok(/0\.50/.test(byKey.lastAction), '剩余力气是事实不是任务');
  assert.ok(/CPU 43%/.test(byKey.body) && /接着电源/.test(byKey.body), '机器状态');
  for (const f of facts) {
    assert.ok(!/(必须|应该|立刻|马上去|命令|要求你)/.test(f.text), `不是命令：${f.text}`);
    assert.ok(f.source === 'fact', 'source=fact');
  }
});

test('buildPerceptionFacts：缺状态只给时钟；资源快照过期就不拿旧数骗她', () => {
  const empty = tmp();
  const at = Date.parse('2026-12-08T00:30:00+08:00');
  const only = buildPerceptionFacts({ stateDir: empty, at, cfg: {} });
  assert.equal(only.length, 1, '无任何状态 → 只有 clock');
  assert.equal(only[0].key, 'clock');

  const dir = tmp();
  writeState(dir, { resAgeMin: 180 }, at);
  const stale = buildPerceptionFacts({ stateDir: dir, at, cfg: {} });
  assert.ok(!stale.some((f) => f.key === 'body'), '过期资源快照不进此刻');
});

test('buildPerceptionSeedBlock：此刻段现算、先占预算，不落 seeds.json', () => {
  const dir = tmp();
  const at = Date.parse('2026-12-08T00:30:00+08:00');
  writeState(dir, {}, at);
  fs.mkdirSync(path.dirname(seedFilePath(dir)), { recursive: true });
  fs.writeFileSync(seedFilePath(dir), JSON.stringify({
    updatedAt: 'x',
    seeds: [
      { text: '被当成大人了那回我有点飘', source: 'insight', at: new Date(at).toISOString() },
      { text: '会哭会笑是一套的', source: 'insight', at: new Date(at).toISOString() },
      { text: `很长的一条底色${'细节'.repeat(90)}`, source: 'monthly', at: new Date(at).toISOString() }
    ]
  }), 'utf8');

  const block = buildPerceptionSeedBlock(dir, {
    cfg: { experience: { offlineRollup: { injectMaxChars: 520 } } }, at
  });
  assert.ok(block.includes('【此刻】'), '有此刻段');
  assert.ok(block.includes('此刻是'), '时间现算');
  assert.ok(block.includes('CPU 43%'), '身体状态现算');
  assert.ok(block.includes('【我最近感知到的自己】'), '底色段仍在');
  assert.ok(block.length <= 520, `整块不超预算（实际 ${block.length}）`);
  const store = JSON.parse(fs.readFileSync(seedFilePath(dir), 'utf8'));
  assert.ok(!JSON.stringify(store).includes('此刻是'), '此刻不写进 seeds.json（否则变隔夜旧闻）');
});

test('planPerceptionInjection：不是每轮都发，值不变就静默，跨天/变化/到点才刷新', () => {
  const dir = tmp();
  const at = Date.parse('2026-12-08T00:30:00+08:00');
  writeState(dir, {}, at);
  const cfg = { experience: { offlineRollup: { refreshRounds: 6 } } };
  const r1 = planPerceptionInjection({ stateDir: dir, at, cfg, round: 1, memo: null, forced: true });
  assert.ok(r1.text.includes('此刻是'), '首轮注入');
  assert.ok(r1.memo && r1.memo.updatedAt, '回写 memo');
  const r2 = planPerceptionInjection({ stateDir: dir, at, cfg, round: 2, memo: r1.memo });
  assert.equal(r2.text, '', '值没变时静默（不每轮重发）');
  // 事实变了：hops 2→5
  writeState(dir, { hops: 5 }, at);
  const r3 = planPerceptionInjection({ stateDir: dir, at, cfg, round: 3, memo: r1.memo });
  assert.ok(r3.text.includes('今天动了 5 次'), '事实变化立即刷新');
  // 到点兜底：第 6 轮即使没变也刷一次
  const r6 = planPerceptionInjection({ stateDir: dir, at, cfg, round: 6, memo: r3.memo });
  assert.ok(r6.text.includes('此刻'), '每 N 轮兜底刷新');
  // 跨天：新的一天第一轮必发
  const at2 = at + 86400000;
  writeState(dir, { hops: 1 }, at2);
  const r4 = planPerceptionInjection({ stateDir: dir, at: at2, cfg, round: 7, memo: r6.memo });
  assert.ok(r4.text.includes('此刻是'), '跨天刷新');
});

test('planPerceptionInjection：有【时间感】时不再重复报 clock；关开关整段为空', () => {
  const dir = tmp();
  const at = Date.parse('2026-12-08T00:30:00+08:00');
  writeState(dir, {}, at);
  const cfg = { experience: { offlineRollup: { refreshRounds: 6 } } };
  const noClock = planPerceptionInjection({
    stateDir: dir, at, cfg, round: 1, memo: null, forced: true, includeClock: false
  });
  assert.ok(!noClock.text.includes('此刻是'), '时间感已有 → 种子不重复报时间');
  assert.ok(noClock.text.includes('今天动了'), '其余事实照常');
  const off = planPerceptionInjection({
    stateDir: dir, at, cfg: { experience: { offlineRollup: { injectEnabled: false } } },
    round: 1, memo: null, forced: true
  });
  assert.equal(off.text, '', 'injectEnabled=false 不注入');
});

test('runOfflineRollup：此刻感知不参与落盘，重复跑种子账不膨胀', () => {
  const dir = tmp();
  const at = Date.parse('2026-12-08T00:30:00+08:00');
  writeState(dir, {}, at);
  const diaryDir = path.join(dir, 'diary');
  writeDiaries(diaryDir, { '2026-12-08': ['今天记了一笔'] });
  const cfg = { experience: { offlineRollup: { enabled: true } } };
  const r1 = runOfflineRollup({ stateDir: dir, diaryDir, cfg, at });
  const s1 = JSON.parse(fs.readFileSync(seedFilePath(dir), 'utf8'));
  const r2 = runOfflineRollup({ stateDir: dir, diaryDir, cfg, at: at + 60000 });
  const s2 = JSON.parse(fs.readFileSync(seedFilePath(dir), 'utf8'));
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(s1.seeds.length, s2.seeds.length, '重复跑不膨胀');
  assert.ok(!JSON.stringify(s2).includes('此刻是'), '落盘账不含此刻');
});

test('runOfflineRollup：关闭开关 / 缺素材都不抛错，返回结构化原因', () => {
  const dir = tmp();
  const off = runOfflineRollup({ stateDir: dir, at: NOW,
    cfg: { experience: { offlineRollup: false } } });
  assert.equal(off.ok, false);
  assert.equal(off.reason, 'off');
  const empty = runOfflineRollup({ stateDir: dir, diaryDir: path.join(dir, 'none'), at: NOW, cfg: {} });
  assert.equal(empty.ok, true, '空素材仍成功落空账');
  const seeds = JSON.parse(fs.readFileSync(seedFilePath(dir), 'utf8'));
  assert.equal(seeds.seeds.length, 0, '空账无种子');
});
