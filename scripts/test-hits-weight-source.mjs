// 真实权重源判据：δ 必须来自真实 interest-seeds.json 的 hits，不编造。
// TDD 先红：当前 resolveInterestConfig 不认字符串源名，weightSource 恒为 emptyWeightSource → δ 空。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = await import('../src/autonomous/autonomous-interest-lib.js').catch(() => null);
const { A2Runner } = await import('../src/autonomous/autonomous-a2-exec-lib.js').catch(() => ({}));
const {
  resolveInterestConfig, buildEpisode, recordInterestDelta,
  listDeltas, readEpisodes, aggregateWeights
} = mod ?? {};

const T0 = Date.parse('2026-12-05T14:00:00+08:00');
const AWAY = { state: 'AWAY', idleMs: 30 * 60000 };

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hits-weight-'));
  fs.mkdirSync(path.join(d, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(d, 'state', 'autonomous'), { recursive: true });
  return d;
}
function seeds(root, ranking) {
  const f = path.join(root, 'state', 'interest-seeds.json');
  fs.writeFileSync(f, JSON.stringify({ _ranking: ranking }), 'utf8');
  return f;
}
// 真实 12 主题命中（total=172），与 state/interest-seeds.json 一致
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

// ① 字符串源名被识别为真实源，δ 来自真实 hits 归一化
test('W① weightSource="hits-normalized" → 真实源，δ=本次选中主题的真实 hits 归一化', () => {
  assert.ok(mod);
  const root = tmp();
  seeds(root, RANK);
  const c = { autonomous: { interest: { enabled: true, weightSource: 'hits-normalized', seedsFile: 'state/interest-seeds.json' } } };
  const r = resolveInterestConfig(c, root);
  assert.equal(typeof r.weightSource, 'function');
  const raw = r.weightSource({ id: 'ep-00000001', outcome: 'ok', decision_reason: 'x', theme: { text: '锅局记账' } });
  assert.deepEqual(Object.keys(raw), ['锅局记账'], '只强化本次选中主题');
  assert.equal(raw['锅局记账'], 0.2791, '48/172=0.2791，来自真实 hits');
  assert.equal(raw['鲸鱼娘身份'], undefined, '未选中主题不强化');
});

// ② 无 seeds 文件 → 空，不编造
test('W② 无 interest-seeds.json → 真实源返回空，不编造主题', () => {
  assert.ok(mod);
  const root = tmp();
  const c = { autonomous: { interest: { enabled: true, weightSource: 'hits-normalized' } } };
  const r = resolveInterestConfig(c, root);
  assert.deepEqual(r.weightSource({ id: 'ep-00000002', outcome: 'ok', decision_reason: 'x' }), {});
});

// ③ 生产 A2Runner：δ 落盘、关联 ep-id、来自真实 hits
test('W③ A2Runner 开真实源 → episode.interest_delta 非空且可追溯', () => {
  assert.ok(A2Runner);
  const root = tmp();
  const sf = seeds(root, RANK);
  const c = {
    autonomous: {
      enabled: true,
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      egress: { send_message: false, upload: false, delete_file: false },
      interest: { enabled: true, weightSource: 'hits-normalized', seedsFile: sf }
    }
  };
  const runner = new A2Runner({ root, cfg: c });
  const out = runner.runOnce({ presence: AWAY, at: T0 });
  assert.equal(out.execution.outcome, 'ok');
  const eps = readEpisodes(root);
  assert.equal(eps.length, 1);
  assert.ok(Object.keys(eps[0].interest_delta).length > 0, 'δ 非空');
  assert.equal(eps[0].interest_delta['锅局记账'], 0.2791);
  const deltas = listDeltas(root);
  assert.equal(deltas.length, 1, '只强化本次选中主题');
  assert.equal(deltas[0].episodeId, eps[0].id, 'δ 关联 ep-id');
});

// ④ δ 合法：非零、有限、|δ|<=0.5
test('W④ 真实源 δ 全部合法（cleanDelta 约束）', () => {
  assert.ok(mod);
  const root = tmp();
  seeds(root, RANK);
  const c = { autonomous: { interest: { enabled: true, weightSource: 'hits-normalized' } } };
  const raw = resolveInterestConfig(c, root).weightSource({ id: 'ep-00000003', outcome: 'ok', decision_reason: 'x', theme: { text: '锅局记账' } });
  assert.equal(Object.keys(raw).length, 1);
  for (const v of Object.values(raw)) {
    assert.equal(typeof v, 'number');
    assert.ok(Number.isFinite(v));
    assert.notEqual(v, 0);
    assert.ok(Math.abs(v) <= 0.5);
  }
});

// ⑤ 失败经历不留 δ
test('W⑤ 执行失败 → 无 δ（无经历不编造）', () => {
  assert.ok(mod);
  const root = tmp();
  seeds(root, RANK);
  const c = { autonomous: { interest: { enabled: true, weightSource: 'hits-normalized' } } };
  const ep = buildEpisode({
    intent: { reason: 'x' }, execution: { outcome: 'failed' }, at: T0,
    weightSource: resolveInterestConfig(c, root).weightSource
  });
  assert.deepEqual(ep.interest_delta, {});
});

// ⑥ 权重累积接口
test('W⑥ aggregateWeights 从真实经历累积权重', () => {
  assert.ok(typeof aggregateWeights === 'function', 'aggregateWeights 必须导出');
  const root = tmp();
  seeds(root, RANK);
  const c = { autonomous: { interest: { enabled: true, weightSource: 'hits-normalized' } } };
  recordInterestDelta(root, {
    intent: { reason: 'x' }, execution: { outcome: 'ok' }, at: T0, cfg: c,
    theme: { text: '锅局记账' }
  });
  // 2026-12-15：aggregateWeights 在 2026-12-08 加了时间衰减（半衰期 7 天，见 decayFactor），
  // 而 T0 是 12-05 的固定时刻，拿默认 at=now 去比 0.2791 会随天数漂移（实测已掉到 0.109）。
  // 判据本意是「累积来自真实 hits」，所以锁 at=T0 与 halfLifeDays:0 两个口径各断一次；
  // 再补一条 7 天后恰好减半，证明衰减是按半衰期算的，不是随手乘系数。
  const w = aggregateWeights(root, c, undefined, { at: T0 });
  assert.equal(w['锅局记账'], 0.2791, '累积来自真实经历（同刻无衰减）');
  const noDecay = aggregateWeights(root, c, undefined, { halfLifeDays: 0 });
  assert.equal(noDecay['锅局记账'], 0.2791, 'halfLifeDays=0 关闭衰减（旧行为）');
  const afterOneHalfLife = aggregateWeights(root, c, undefined, { at: T0 + 7 * 86400000 });
  assert.equal(afterOneHalfLife['锅局记账'], 0.13955, '一个半衰期后减半（0.2791 / 2）');
});
