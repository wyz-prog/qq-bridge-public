// 权重→行为判据：累积的真实经历权重必须改变下一次主题选择；δ 只强化本次选中主题。
// TDD 先红：当前 pickTheme 只看静态 hits、weightSource 强化全部 12 主题 → 行为不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = await import('../src/autonomous/autonomous-interest-lib.js').catch(() => null);
const { A2Runner } = await import('../src/autonomous/autonomous-a2-exec-lib.js').catch(() => ({}));
const {
  resolveInterestConfig, recordInterestDelta,
  readEpisodes, aggregateWeights, pickTheme
} = mod ?? {};

const T0 = Date.parse('2026-12-05T14:00:00+08:00');
const AWAY = { state: 'AWAY', idleMs: 30 * 60000 };

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-behavior-'));
  fs.mkdirSync(path.join(d, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(d, 'state', 'autonomous'), { recursive: true });
  return d;
}
function seeds(root, ranking) {
  const f = path.join(root, 'state', 'interest-seeds.json');
  fs.writeFileSync(f, JSON.stringify({ _ranking: ranking }), 'utf8');
  return f;
}
// 真实 12 主题（total=172），与 state/interest-seeds.json 一致
const RANK = [
  { seed: '锅局记账', hits: 48 },
  { seed: '鲸鱼娘身份', hits: 24 },
  { seed: '抖音听声音', hits: 18 },
  { seed: '群里的人和锅巴', hits: 15 },
  { seed: '点歌和练歌', hits: 14 },
  { seed: '写日记', hits: 14 },
  { seed: '核实数字从日志读原值', hits: 9 },
  { seed: '分诊器分类逻辑', hits: 9 },
  { seed: '白饭和额度', hits: 8 },
  { seed: '房间与自己的时间', hits: 6 },
  { seed: '琢磨没想通的事', hits: 4 },
  { seed: '鉴宝视频里的青花瓷', hits: 3 }
];
function cfg(root, sf, extra = {}) {
  return {
    autonomous: {
      enabled: true,
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      egress: { send_message: false, upload: false, delete_file: false },
      interest: {
        enabled: true,
        weightSource: 'hits-normalized',
        seedsFile: sf,
        weightDriven: true,
        // 老判据锁死「无衰减 + 不探索」的旧语义，新语义由 B⑦/B⑧ 单独验。
        decayHalfLifeDays: 0,
        exploreRate: 0,
        ...extra
      }
    }
  };
}

// ① 累积权重改变选择：无经历选锅局记账，被强化后换鲸鱼娘身份
test('B① weightDriven 开：累积权重改变 pickTheme 选择', () => {
  assert.ok(mod);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = cfg(root, sf);
  assert.equal(pickTheme(root, c, undefined, { at: T0 }).text, '锅局记账', '无经历时按 hits 最高');
  recordInterestDelta(root, {
    intent: { reason: 'x' }, execution: { outcome: 'ok' }, at: T0, cfg: c,
    theme: { text: '锅局记账' }
  });
  const t2 = pickTheme(root, c, undefined, { at: T0 });
  assert.equal(t2.text, '鲸鱼娘身份', '锅局记账被强化后，改选次活跃主题');
});

// ② 权重源只强化本次选中主题，不强化全部；无 theme 不强化
test('B② 权重源只强化本次经历选中的主题', () => {
  assert.ok(mod);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = cfg(root, sf);
  const ws = resolveInterestConfig(c, root).weightSource;
  const raw = ws({ id: 'ep-x', outcome: 'ok', theme: { text: '锅局记账' } });
  assert.deepEqual(Object.keys(raw), ['锅局记账'], '只有选中主题有 δ');
  assert.equal(raw['锅局记账'], 0.2791);
  assert.deepEqual(ws({ id: 'ep-y', outcome: 'ok' }), {}, '无 theme 不强化，不编造');
});

// ③ A2Runner 两次执行主题轮转，各带单主题 δ
test('B③ A2Runner 两次执行主题轮转，各带单主题 δ', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = cfg(root, sf);
  const r1 = new A2Runner({ root, cfg: c }).runOnce({ presence: AWAY, at: T0 });
  const r2 = new A2Runner({ root, cfg: c }).runOnce({ presence: AWAY, at: T0 + 30 * 60000 });
  assert.equal(r1.execution.outcome, 'ok');
  assert.equal(r2.execution.outcome, 'ok');
  const b1 = fs.readFileSync(r1.execution.target, 'utf8');
  const b2 = fs.readFileSync(r2.execution.target, 'utf8');
  assert.match(b1, /锅局记账/, '第一次按 hits 最高');
  assert.match(b2, /鲸鱼娘身份/, '第二次主题轮转，不再重复');
  const eps = readEpisodes(root);
  assert.equal(eps.length, 2);
  assert.deepEqual(Object.keys(eps[0].interest_delta), ['锅局记账'], '第一次只强化锅局记账');
  assert.deepEqual(Object.keys(eps[1].interest_delta), ['鲸鱼娘身份'], '第二次只强化鲸鱼娘身份');
});

// ④ 累积权重反映真实经历，下一次选下一个未强化主题
test('B④ aggregateWeights 闭环：经历累积后选下一个主题', () => {
  assert.ok(mod);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = cfg(root, sf);
  for (let i = 0; i < 3; i++) {
    new A2Runner({ root, cfg: c }).runOnce({ presence: AWAY, at: T0 + i * 30 * 60000 });
  }
  const w = aggregateWeights(root, c, undefined, { at: T0 + 2 * 30 * 60000 });
  assert.equal(w['锅局记账'], 0.2791);
  assert.equal(w['鲸鱼娘身份'], 0.1395);
  assert.equal(w['抖音听声音'], 0.1047);
  assert.equal(pickTheme(root, c, undefined, { at: T0 + 2 * 30 * 60000 }).text, '群里的人和锅巴', '前三个被强化后选第四个');
});

// ⑤ 无 seeds → 留空，不编造
test('B⑤ 无 interest-seeds.json → pickTheme 返回 null', () => {
  assert.ok(mod);
  const root = tmp();
  assert.equal(pickTheme(root, {}), null);
});

// ⑥ weightDriven 关 → 兼容旧行为（仍按 hits 最高）
test('B⑥ weightDriven 关闭 → 保持静态 hits 选择', () => {
  assert.ok(mod);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = cfg(root, sf, { weightDriven: false });
  recordInterestDelta(root, {
    intent: { reason: 'x' }, execution: { outcome: 'ok' }, at: T0, cfg: c,
    theme: { text: '锅局记账' }
  });
  assert.equal(pickTheme(root, c, undefined, { at: T0 }).text, '锅局记账', '关掉开关后行为不变');
});

// ⑦ 时间衰减：δ 不是只加不减，30 天前的强化按 7 天半衰期只剩约 5%
test('B⑦ 时间衰减：旧经历权重按半衰期衰减，不是永久压着', () => {
  assert.ok(mod);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = cfg(root, sf, { decayHalfLifeDays: 7 });
  const T1 = T0 + 30 * 86400000;
  recordInterestDelta(root, { intent: { reason: 'old' }, execution: { outcome: 'ok' }, at: T0, cfg: c, theme: { text: '锅局记账' } });
  recordInterestDelta(root, { intent: { reason: 'new' }, execution: { outcome: 'ok' }, at: T1, cfg: c, theme: { text: '锅局记账' } });
  const raw = aggregateWeights(root, c, undefined, { at: T1, halfLifeDays: 0 });
  const dec = aggregateWeights(root, c, undefined, { at: T1 });
  assert.ok(Math.abs(raw['锅局记账'] - 0.5582) < 1e-6, '不衰减时是两次 δ 之和');
  const factor = Math.pow(0.5, 30 / 7);
  assert.ok(Math.abs(dec['锅局记账'] - (0.2791 * factor + 0.2791)) < 1e-3, '旧经历按半衰期衰减后只剩约 5%');
  assert.ok(dec['锅局记账'] < raw['锅局记账'], '衰减必须让累积权重变小');
});

// ⑧ 真探索：exploreRate 概率跳开当前最优，同 at 可复现（不是确定性轮转）
test('B⑧ 真探索：exploreRate 触发时不选最优，且同 at 必同结果', () => {
  assert.ok(mod);
  const root = tmp();
  const sf = seeds(root, RANK);
  const cExplore = cfg(root, sf, { exploreRate: 1 });
  const cGreedy = cfg(root, sf, { exploreRate: 0 });
  recordInterestDelta(root, { intent: { reason: 'x' }, execution: { outcome: 'ok' }, at: T0, cfg: cExplore, theme: { text: '锅局记账' } });
  const at = T0 + 60000;
  const greedy = pickTheme(root, cGreedy, undefined, { at });
  assert.equal(greedy.text, '鲸鱼娘身份', 'exploreRate=0 时按分数选次优（原轮转语义）');
  assert.equal(greedy.explored, false);
  const a = pickTheme(root, cExplore, undefined, { at });
  const b = pickTheme(root, cExplore, undefined, { at });
  assert.equal(a.explored, true, 'exploreRate=1 必走探索');
  assert.notEqual(a.text, greedy.text, '探索轮不选当前最优');
  assert.equal(a.text, b.text, '同 at 必得同结果，判据可复现');
});

// ⑨ 旧经历账无 theme：不强化、不编主题（历史行留空是诚实，不是缺陷）
test('B⑨ 旧经历账没有 theme → 不强化、不编造', () => {
  assert.ok(mod);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = cfg(root, sf);
  fs.appendFileSync(path.join(root, 'state', 'autonomous', 'episodic.jsonl'), JSON.stringify({
    id: 'ep-aaaaaaaa',
    ts: new Date(T0).toISOString(),
    kind: 'autonomous',
    action: 'write_playground',
    target: 'legacy.md',
    decision_reason: '早期经历（未记主题）',
    outcome: 'ok',
    theme: '',
    interest_delta: {},
    consolidated: false
  }) + '\n', 'utf8');
  const w = aggregateWeights(root, c, undefined, { at: T0 });
  assert.deepEqual(w, {}, '无主题的旧经历不产生权重');
  const t = pickTheme(root, c, undefined, { at: T0 });
  assert.equal(t.text, '锅局记账', '仍按真实 hits 最高，不现场编主题');
  assert.equal(t.explored, false);
});
