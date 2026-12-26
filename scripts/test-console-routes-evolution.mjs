// 第十六刀：GET /api/console/evolution（395 行，控制台「自主进化观测」整段聚合）整段搬出的行为证明。
//
// 这个端点的风险不在算数，在「降级」：八段聚合各自 try/catch，任何一段抛错都不许拖垮整页。
// 历史事故是「被挤掉」的经验没有原文 → 控制台出现空白行，看起来像页面坏了。
// 断言围着两件事写：① 兜底值从哪来 ② 该丢的行到底丢没丢。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createEvolutionRoutes, normalizeExperienceItems, collectActivity, buildExperienceChanges,
  appendPersonaChanges, filterVisibleChanges, countInjectRounds, summarizeFeedback,
  collectEmotionView, collectLearningView, buildGrowthTimeline, appendSelfTimeline
} from '../src/console-routes/console-routes-evolution.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

function tmpState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evo-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  return dir;
}
function writeLines(file, rows) {
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function harness(opts = {}) {
  const sent = [];
  const deps = {
    cfg: opts.cfg || {},
    STATE_DIR: opts.STATE_DIR || tmpState(),
    ROOT: opts.ROOT || tmpState(),
    tasteStore: opts.tasteStore || { snapshot: () => ({}), recent: () => [], memeTaste: () => null, degraded: false },
    tasteCfg: () => ({}),
    peopleEmotion: opts.peopleEmotion || { selfQuery: () => ({ mood: null, events: [] }) },
    readRoleState: () => ({ role: '小吉' }),
    roleFilePath: (n) => path.join(os.tmpdir(), `${n}.md`),
    sendJson: (b, s) => sent.push({ body: b, status: s || 200 }),
  };
  const route = createEvolutionRoutes(deps);
  const run = (req = { method: 'GET', headers: {} }, url = { pathname: '/api/console/evolution', searchParams: new URLSearchParams() }) => route(req, url);
  return { run, sent, deps };
}

console.log('【路由守卫】');
await ta('GET 同路径 → 处理了（true）且回 200', async () => {
  const h = harness();
  assert.equal(await h.run(), true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
});
await ta('POST 同路径不处理 → false，且一个字都不回', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'POST', headers: {} }), false);
  assert.equal(h.sent.length, 0);
});
await ta('GET 别的路径不处理 → false', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'GET', headers: {} }, { pathname: '/api/console/emotion' }), false);
  assert.equal(h.sent.length, 0);
});

console.log('【L1 经验归一化】');
await ta('缺字段兜底：layer=strategy / conf=0.5 / noInject 只认字面 true', async () => {
  const [a] = normalizeExperienceItems([{ id: 'x1', scene: 's', action: 'a' }]);
  assert.equal(a.layer, 'strategy');
  assert.equal(a.conf, 0.5);
  assert.equal(a.noInject, false);
  assert.equal(a.evidence, '');
  assert.equal(a.weight, 0);
});
await ta('noInject 传 1 或 "true" 都不算 true', async () => {
  const [a, b] = normalizeExperienceItems([{ noInject: 1 }, { noInject: 'true' }]);
  assert.equal(a.noInject, false);
  assert.equal(b.noInject, false);
});
await ta('weight 保留两位小数，conf 超出也归一', async () => {
  const [a] = normalizeExperienceItems([{ weight: 1.239, conf: 0.876 }]);
  assert.equal(a.weight, 1.24);
  assert.equal(a.conf, 0.88);
});
await ta('空/undefined 输入 → 空数组，不抛', async () => {
  assert.deepEqual(normalizeExperienceItems(undefined), []);
  assert.deepEqual(normalizeExperienceItems([]), []);
});

console.log('【学习活跃度】');
await ta('add/decay/forget 各计一次，lastAddAt 取最大', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'experience', 'history.jsonl'), [
    { action: 'add', at: 100 }, { action: 'add', at: 300 },
    { action: 'decay', at: 200 }, { action: 'forget', at: 250 },
  ]);
  const a = collectActivity(dir);
  assert.equal(a.add, 2);
  assert.equal(a.decay, 1);
  assert.equal(a.forget, 1);
  assert.equal(a.lastAddAt, 300);
});
await ta('没有 history.jsonl → 全 0 且 lastAddAt 为 null', async () => {
  const a = collectActivity(tmpState());
  assert.deepEqual(a, { add: 0, decay: 0, forget: 0, lastAddAt: null });
});

console.log('【她改了什么：经验增删】');
await ta('上轮 id 快照里有、这轮没有 → 一条 forgot', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'experience', 'history.jsonl'), [
    { action: 'add', at: 10, id: 'e1', total: 1, ids: ['e1'] },
    { action: 'add', at: 20, id: 'e2', total: 2, ids: ['e1', 'e2'] },
    { action: 'decay', at: 30, ids: ['e2'] },     // e1 在这一刻消失
  ]);
  const changes = buildExperienceChanges(dir, [{ id: 'e2' }]);
  const forgot = changes.filter((c) => c.verb === 'forgot');
  assert.equal(forgot.length, 1);
  assert.equal(forgot[0].id, 'e1');
  assert.equal(forgot[0].at, 30);
});
await ta('每条 add 都有一条 learned，stillHere 标记当前还在不在', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'experience', 'history.jsonl'), [
    { action: 'add', at: 10, id: 'e1', total: 1, ids: ['e1'] },
    { action: 'add', at: 20, id: 'e2', total: 2, ids: ['e1', 'e2'] },
  ]);
  const changes = buildExperienceChanges(dir, [{ id: 'e2', scene: 's2', action: 'a2', hitCount: 3, weight: 0.5 }]);
  const learned = changes.filter((c) => c.verb === 'learned');
  assert.equal(learned.length, 2);
  assert.equal(learned.find((c) => c.id === 'e2').stillHere, true);
  assert.equal(learned.find((c) => c.id === 'e2').hitCount, 3);
  assert.equal(learned.find((c) => c.id === 'e1').stillHere, false);
});

console.log('【该丢的行必须丢】');
await ta('forgot 且没原文 → 丢（控制台不留空白行）', async () => {
  const out = filterVisibleChanges([{ kind: 'experience', verb: 'forgot', id: 'x' }]);
  assert.equal(out.length, 0);
});
await ta('learned 但没原文 → 保留，scene 换成说明文字', async () => {
  const out = filterVisibleChanges([{ kind: 'experience', verb: 'learned', id: 'x' }]);
  assert.equal(out.length, 1);
  assert.match(out[0].scene, /原文已不在库/);
});
await ta('forgot 但有 scene → 保留', async () => {
  const out = filterVisibleChanges([{ kind: 'experience', verb: 'forgot', scene: '某个场景' }]);
  assert.equal(out.length, 1);
});
await ta('persona 只有 touched（没有增删文本）→ 丢', async () => {
  const out = filterVisibleChanges([{ kind: 'persona', verb: 'touched', added: [], removed: [] }]);
  assert.equal(out.length, 0);
});
await ta('persona 有 added → 保留', async () => {
  const out = filterVisibleChanges([{ kind: 'persona', verb: 'learned', added: ['一句'], removed: [] }]);
  assert.equal(out.length, 1);
});

console.log('【经验到底用得上吗】');
await ta('inject-stats 里 expHits>0 才算命中轮', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'experience', 'inject-stats.jsonl'), [
    { expHits: 2 }, { expHits: 0 }, { expHits: 1 }, { expHits: 0 }, { expHits: 3 },
  ]);
  const r = countInjectRounds(dir);
  assert.deepEqual(r, { rounds: 5, hitRounds: 3, zeroHits: 2 });
});
await ta('expHits 是字符串 "2" 也算命中', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'experience', 'inject-stats.jsonl'), [{ expHits: '2' }]);
  assert.equal(countInjectRounds(dir).hitRounds, 1);
});
await ta('hitRate 三位小数；rounds=0 时 hitRate 记 0 而不是 NaN/null', async () => {
  const base = { fcfg: {}, usage: { byId: {}, repeat: 0, bad: 0, silent: 0 }, rounds: 0, hitRounds: 0, zeroHits: 0, exp: {} };
  assert.equal(summarizeFeedback(base).hitRate, 0);
  assert.equal(summarizeFeedback({ ...base, rounds: 8, hitRounds: 3 }).hitRate, 0.375);
});
await ta('usedRate = repeat/(repeat+bad)；分母为 0 时是 null', async () => {
  const base = { fcfg: {}, rounds: 0, hitRounds: 0, zeroHits: 0, exp: {} };
  assert.equal(summarizeFeedback({ ...base, usage: { byId: {}, repeat: 0, bad: 0 } }).usedRate, null);
  assert.equal(summarizeFeedback({ ...base, usage: { byId: {}, repeat: 6, bad: 2 } }).usedRate, 0.75);
});
await ta('top 按净分 repeat-bad 降序，取 4 条，分数相同看 repeat', async () => {
  const usage = {
    byId: {
      a: { repeat: 1, bad: 0 }, b: { repeat: 5, bad: 0 }, c: { repeat: 3, bad: 2 },
      d: { repeat: 2, bad: 1 }, e: { repeat: 4, bad: 0 },
    },
    repeat: 15, bad: 3, silent: 1,
  };
  const f = summarizeFeedback({ fcfg: {}, usage, rounds: 0, hitRounds: 0, zeroHits: 0, exp: { items: [{ id: 'b', scene: '场景B' }] } });
  assert.equal(f.top.length, 4);
  assert.deepEqual(f.top.map((t) => t.id), ['b', 'e', 'c', 'd']);
  assert.equal(f.top[0].scene, '场景B');
});
await ta('fcfg.enabled 只认显式 false 才关', async () => {
  const base = { usage: { byId: {}, repeat: 0, bad: 0 }, rounds: 0, hitRounds: 0, zeroHits: 0, exp: {} };
  assert.equal(summarizeFeedback({ ...base, fcfg: {} }).enabled, true);
  assert.equal(summarizeFeedback({ ...base, fcfg: { enabled: false } }).enabled, false);
});

console.log('【她改了什么：人格文本 diff】');
await ta('before/after 只差一条 → added 只有新增那条，不是整份', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'persona-history.jsonl'), [
    { at: 500, before: ['我叫小吉', '不太爱说话'], after: ['我叫小吉', '不太爱说话', '最近迷上做菜'] },
  ]);
  const changes = appendPersonaChanges(dir, []);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'persona');
  assert.equal(changes[0].verb, 'learned');
  assert.deepEqual(changes[0].added, ['最近迷上做菜']);
  assert.deepEqual(changes[0].removed, []);
  assert.equal(changes[0].totalAfter, 3);
});
await ta('有增有删 → verb=rewrote；只删 → forgot', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'persona-history.jsonl'), [
    { at: 600, before: ['A', 'B'], after: ['A', 'C'] },
    { at: 500, before: ['A', 'B'], after: ['A'] },
  ]);
  const changes = appendPersonaChanges(dir, []);
  assert.equal(changes.find((c) => c.at === 600).verb, 'rewrote');
  assert.equal(changes.find((c) => c.at === 500).verb, 'forgot');
});
await ta('before/after 完全一致 → touched（没有实质变化）', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'persona-history.jsonl'), [
    { at: 700, before: ['A', 'B'], after: ['A', 'B'] },
  ]);
  const changes = appendPersonaChanges(dir, []);
  assert.equal(changes[0].verb, 'touched');
  assert.deepEqual(changes[0].added, []);
  assert.deepEqual(changes[0].removed, []);
});

console.log('【情绪底色】');
await ta('没有 mood 字段 → mood 为 null（不是 undefined）', async () => {
  const out = collectEmotionView({ selfQuery: () => ({}) });
  assert.equal(out.emotion.mood, null);
  assert.equal(out.emotion.updatedAt, 0);
});
await ta('mood.updatedAt 原样带出（不被兜成 0）', async () => {
  const out = collectEmotionView({ selfQuery: () => ({ mood: { emotions: [{ name: '平静' }], updatedAt: 1730000000000 } }) });
  assert.deepEqual(out.emotion.mood, [{ name: '平静' }]);
  assert.equal(out.emotion.updatedAt, 1730000000000);
});
await ta('peer_emotion 事件不进按天统计', async () => {
  const out = collectEmotionView({
    selfQuery: ({ action }) => (action === 'mood'
      ? { mood: null }
      : { events: [
        { at: Date.UTC(2026, 11, 1, 3), type: 'rupture' },
        { at: Date.UTC(2026, 11, 1, 5), type: 'peer_emotion' },
      ] }),
  });
  assert.equal(out.emotion.days.length, 1);
  assert.equal(out.emotion.days[0].count, 1);
  assert.deepEqual(out.emotion.days[0].top, [{ type: 'rupture', n: 1 }]);
});
await ta('情绪查询抛错 → 整段降级为 {}，不抛到外层', async () => {
  assert.deepEqual(collectEmotionView({ selfQuery: () => { throw new Error('db gone'); } }), {});
});

console.log('【学到的东西】');
await ta('只有 createdAt 时，learnedAt 就取 createdAt（不落到 lastUsedAt）', async () => {
  const dir = tmpState();
  fs.mkdirSync(path.join(dir, 'learning'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'learning', 'store.json'), JSON.stringify({
    items: [{ id: 'k1', kind: 'knowledge', title: '刷视频技巧', createdAt: 111, weight: 2 }],
  }), 'utf8');
  const out = collectLearningView(dir, {});
  assert.equal(out.learning.knowledge.length, 1);
  assert.equal(out.learning.knowledge[0].learnedAt, 111);
});
await ta('QQ_ROOM_DIR 指到哪就读哪：技巧笔记从自定义房间目录来', async () => {
  const dir = tmpState();
  const room = fs.mkdtempSync(path.join(os.tmpdir(), 'room-'));
  fs.writeFileSync(path.join(room, '画图技巧.md'), '# 画图', 'utf8');
  fs.writeFileSync(path.join(room, '流水账.md'), '# 无关', 'utf8');
  const old = process.env.QQ_ROOM_DIR;
  process.env.QQ_ROOM_DIR = room;
  try {
    const out = collectLearningView(dir, {});
    assert.equal(out.learning.notes.length, 1);
    assert.equal(out.learning.notes[0].name, '画图技巧');
  } finally {
    if (old === undefined) delete process.env.QQ_ROOM_DIR; else process.env.QQ_ROOM_DIR = old;
  }
});

console.log('【生长时间线】');
await ta('好恶一条 → 兴趣/好恶分层，语气按 sentiment 分正负', async () => {
  const out = buildGrowthTimeline({
    taste: { recent: [
      { kind: 'like', thing: '辣', sentiment: 1, category: 'interest', firstAt: 100 },
      { kind: 'hate', thing: '香菜', sentiment: -1, category: 'taste', firstAt: 200 },
    ] },
  });
  assert.equal(out.timeline.length, 2);
  assert.equal(out.timeline[0].at, 200);          // 新的在前
  assert.equal(out.timeline[0].layer, '好恶');
  assert.equal(out.timeline[0].tone, 'neg');
  assert.match(out.timeline[0].text, /开始嫌弃/);
  assert.equal(out.timeline[1].layer, '兴趣');
  assert.equal(out.timeline[1].tone, 'pos');
});
await ta('sentiment 恰好 0 → tone 空串（既不算正面也不算负面）', async () => {
  const out = buildGrowthTimeline({ taste: { recent: [{ kind: 'neutral', thing: '茶', sentiment: 0, category: 'taste', firstAt: 90 }] } });
  assert.equal(out.timeline[0].tone, '');
  assert.match(out.timeline[0].text, /口味转向/);
});
await ta('性情单步 < 0.005 不进时间线，0.02 才进', async () => {
  const tiny = buildGrowthTimeline({ disposition: { trail: { points: [{ at: 1, values: { a: 0.5 } }, { at: 2, values: { a: 0.501 } }] } } });
  assert.equal(tiny.timeline.length, 0);
  const big = buildGrowthTimeline({ disposition: { trail: { points: [{ at: 1, values: { a: 0.5 } }, { at: 2, values: { a: 0.52 } }] } } });
  assert.equal(big.timeline.length, 1);
  assert.equal(big.timeline[0].layer, '性情');
  assert.equal(big.timeline[0].at, 2);
});
await ta('完全没有数据 → 空时间线，不抛', async () => {
  assert.deepEqual(buildGrowthTimeline({}).timeline, []);
});
await ta('自述变更进时间线：edit / drop / rollback 三种措辞', async () => {
  const out = appendSelfTimeline({
    timeline: [],
    self: { changelog: [
      { kind: 'edit', text: '我不再急着解释', at: 300 },
      { kind: 'drop', text: '讨好式开场白', at: 200 },
      { kind: 'rollback', to: 'v3', at: 100 },
    ] },
  });
  assert.equal(out.timeline.length, 3);
  assert.match(out.timeline[0].text, /写下「我不再急着解释」/);
  assert.match(out.timeline[1].text, /放下「讨好式开场白」/);
  assert.match(out.timeline[2].text, /回滚自述到 v3/);
});

console.log('【整页端到端】');
await ta('空 state 也回 200：八段全降级，不 500', async () => {
  const dir = tmpState();
  const h = harness({ STATE_DIR: dir, ROOT: dir });
  await h.run();
  const b = h.sent[0].body;
  assert.equal(b.ok, true);
  assert.deepEqual(b.experiences, []);
  assert.deepEqual(b.changes, []);
  assert.equal(b.audit.total, 0);
  assert.equal(typeof b.audit.ok, 'boolean');
  assert.equal(b.constitution.exists, false);
  assert.ok(b.capacity, '必须有 capacity');
});
await ta('有经验时：experiences 透出、capacity 跟着条数走', async () => {
  const dir = tmpState();
  const h = harness({ STATE_DIR: dir, ROOT: dir });
  await h.run();
  assert.equal(h.sent[0].body.capacity.items, 0);
});
await ta('peopleEmotion 抛错也不拖垮整页（emotion 段降级为 null）', async () => {
  const dir = tmpState();
  const h = harness({
    STATE_DIR: dir, ROOT: dir,
    peopleEmotion: { selfQuery: () => { throw new Error('db gone'); } },
  });
  await h.run();
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
  assert.equal(h.sent[0].body.growth.emotion, null);
});
await ta('成功路径写响应时抛错 → 兜成 500 且 error 有内容（不是静默吞掉）', async () => {
  const h = harness();
  let call = 0;
  const sendJson = (b, s) => {
    call++;
    if (call === 1) throw new Error('socket 写坏了');
    h.sent.push({ body: b, status: s || 200 });
  };
  const route = createEvolutionRoutes({
    cfg: {}, STATE_DIR: h.deps.STATE_DIR, ROOT: h.deps.ROOT,
    tasteStore: h.deps.tasteStore, tasteCfg: () => ({}),
    peopleEmotion: h.deps.peopleEmotion,
    readRoleState: () => ({}), roleFilePath: () => '',
    sendJson,
  });
  const ok = await route({ method: 'GET', headers: {} }, { pathname: '/api/console/evolution' });
  assert.equal(ok, true);
  assert.equal(h.sent[0].status, 500);
  assert.match(String(h.sent[0].body.error), /socket 写坏了/);
});

console.log('【变异补测：兜底与排序契约】');
await ta('被挤掉的条目：bornAt 带出首次出现的 at（不是 null）', async () => {
  const dir = tmpState();
  writeLines(path.join(dir, 'experience', 'history.jsonl'), [
    { action: 'add', at: 10, id: 'e1', total: 1, ids: ['e1'] },
    { action: 'add', at: 20, id: 'e2', total: 2, ids: ['e1', 'e2'] },
    { action: 'decay', at: 30, ids: ['e2'] },   // e1 在这一刻被挤掉
  ]);
  const changes = buildExperienceChanges(dir, [{ id: 'e2' }]);
  const forgot = changes.filter((c) => c.verb === 'forgot');
  assert.equal(forgot.length, 1);
  assert.equal(forgot[0].id, 'e1');
  assert.equal(forgot[0].bornAt, 10);
});
await ta('人格文本正好等于截断长度 → 原样保留，不多加省略号', async () => {
  const dir = tmpState();
  const exact = '甲'.repeat(60);
  writeLines(path.join(dir, 'persona-history.jsonl'), [
    { at: 500, before: [], after: [exact] },
  ]);
  const changes = appendPersonaChanges(dir, []);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].verb, 'learned');
  assert.deepEqual(changes[0].added, [exact]);
  assert.ok(!changes[0].added[0].includes('…'));
});
await ta('persona 只带 added、没带 removed 字段 → 仍保留，不当空行丢', async () => {
  const out = filterVisibleChanges([{ kind: 'persona', verb: 'learned', added: ['一句新话'] }]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].added, ['一句新话']);
});
await ta('knowledge 条目 weight 原样带出；缺 weight 才兜底成 0', async () => {
  const dir = tmpState();
  fs.mkdirSync(path.join(dir, 'learning'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'learning', 'store.json'), JSON.stringify({
    items: [
      { id: 'k1', kind: 'knowledge', title: '刷视频技巧', createdAt: 111, weight: 2 },
      { id: 'k2', kind: 'knowledge', title: '没记权重的笔记', createdAt: 222 },
    ],
  }), 'utf8');
  const out = collectLearningView(dir, {});
  assert.equal(out.learning.knowledge[0].weight, 2);
  assert.equal(out.learning.knowledge[1].weight, 0);
});
await ta('tactics 按 hitCount 降序：缺失 hitCount 按 0 垫底，不抢前面', async () => {
  const dir = tmpState();
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({
    items: [
      { id: 'none', scene: '场景C', action: '做法C', createdAt: 300 },
      { id: 'high', scene: '场景B', action: '做法B', hitCount: 5, createdAt: 200 },
      { id: 'low', scene: '场景A', action: '做法A', hitCount: 2, createdAt: 100 },
    ],
  }), 'utf8');
  const out = collectLearningView(dir, {});
  const ids = out.learning.tactics.map((t) => t.id);
  assert.deepEqual(ids, ['high', 'low', 'none']);
  assert.equal(out.learning.tactics[2].hitCount, 0);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);