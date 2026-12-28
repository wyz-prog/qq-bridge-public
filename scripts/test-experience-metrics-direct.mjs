// 经验面板指标直测（2026-12-17）—— node --test scripts/test-experience-metrics-direct.mjs
//
// 为什么补这一份：`experience-metrics.js` 413 行，是"经验层到底有没有用"的唯一读数，
// 但覆盖率里行 13.8%、函数 0% —— 之前只有 `memory-metrics.mjs` 这个 CLI 顺带跑过一遍默认路径，
// 分支判断（样本不足、兜底过多、降级分因、延迟分位、宽松否定）基本没被走过。
// 这里从 JSONL 账本造数据，把每条判据都钉住。
//
// 全部 mkdtemp 隔离，不联网，不碰真实 state。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  recallLogPath, recordRecall, memoryMetrics, healthOf, formatMetrics, _paths, SLOW_RECALL_MS, reuseUncomputable,
} from '../src/experience/experience-metrics.js';

const MIN = 60_000;
const now = 1_760_000_000_000;

function stateDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-metrics-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  return dir;
}

function writeJsonl(file, rows) {
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8');
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

test('recordRecall：白名单字段一个不漏，非法值一律回落', () => {
  const dir = stateDir();
  const r = recordRecall(dir, {
    at: now, via: 'inject', n: 3, sem: true, degrade: true, degradeWhy: 'timeout',
    vec: 120, items: 200, qlen: 8, ms: 42.6, fallback: true,
    ids: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], qh: 'abc123', qm: 'bge-m3',
    nearId: 'x1', nearCos: 0.51,
  });
  assert.deepEqual(r, { ok: true });
  const [row] = readJsonl(recallLogPath(dir));
  assert.equal(row.via, 'inject');
  assert.equal(row.ms, 43, '毫秒要四舍五入成整数');
  assert.equal(row.ids.length, 8, 'ids 最多留 8 个，防账本变胖');
  assert.equal(row.dw, 'timeout');
  assert.equal(row.fb, true);
  assert.equal(row.qh, 'abc123');
  assert.equal(row.nearCos, 0.51);

  // 非法输入：via 只认 inject，其余归 tool；负数毫秒归 0；ids 非数组给空
  recordRecall(dir, { via: 'whatever', ms: -5, ids: 'not-an-array' });
  const rows = readJsonl(recallLogPath(dir));
  assert.equal(rows[1].via, 'tool');
  assert.equal(rows[1].ms, 0);
  assert.deepEqual(rows[1].ids, []);
});

test('recordRecall：超过 keep 上限时只留最近的那些', () => {
  const dir = stateDir();
  for (let i = 0; i < 260; i += 1) recordRecall(dir, { via: 'tool', n: i }, { keep: 200 });
  const rows = readJsonl(recallLogPath(dir));
  assert.equal(rows.length, 200);
  assert.equal(rows.at(-1).n, 259, '留下的是尾巴，不是头');
});

test('memoryMetrics：注入侧覆盖率、超预算、平均字数', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [
    { expHits: 2, expChars: 100, overBudget: false, squeezed: false },
    { expHits: 0, expChars: 300, overBudget: true, squeezed: true },
    { expHits: 1, expChars: 200, overBudget: false, squeezed: false },
  ]);
  const m = memoryMetrics(dir);
  assert.equal(m.inject.rounds, 3);
  assert.equal(m.inject.hitRounds, 2);
  assert.equal(m.inject.coverage, 0.667);
  assert.equal(m.inject.overBudget, 1);
  assert.equal(m.inject.squeezed, 1);
  assert.equal(m.inject.avgChars, 200);
});

test('memoryMetrics：回流三分（repeat/bad/silent）与严格/宽松 bad', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).usage, [
    { signal: 'repeat', ids: ['e1', 'e2'] },
    { signal: 'repeat', ids: ['e1'] },
    { signal: 'bad', strict: true, ids: ['e1'] },
    { signal: 'bad', strict: false, ids: ['e3'] },
    { signal: 'silent', ids: [] },
    { signal: 'irrelevant' },
  ]);
  const m = memoryMetrics(dir);
  assert.equal(m.usage.repeat, 2);
  assert.equal(m.usage.bad, 1);
  assert.equal(m.usage.badLoose, 1, '宽松 bad 只留痕，不并入判错');
  assert.equal(m.usage.silent, 1);
  assert.equal(m.usage.judged, 4);
  assert.equal(m.usage.conversion, 0.5);
  assert.equal(m.usage.wrongRate, 0.25);
  // 排行：e1 repeat2 - bad1 = 1 分，排第一
  assert.equal(m.top[0].id, 'e1');
  assert.equal(m.top[0].score, 1);
});

test('memoryMetrics：主动查询命中率、占比与百轮频率', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, Array.from({ length: 4 }, () => ({ expHits: 1, expChars: 50 })));
  writeJsonl(_paths(dir).recall, [
    { via: 'tool', n: 2, at: now },
    { via: 'tool', n: 0, at: now },
    { via: 'inject', n: 3, sem: true, vec: 10, items: 40, at: now },
  ]);
  const m = memoryMetrics(dir);
  assert.equal(m.proactive.calls, 2);
  assert.equal(m.proactive.hitCalls, 1);
  assert.equal(m.proactive.hitRate, 0.5);
  assert.equal(m.proactive.perHundredRounds, 50, '4 轮里查 2 次 = 50 次/百轮');
  assert.equal(m.proactive.ratio, 0.667);
  assert.equal(m.semantic.injectCalls, 1);
  assert.equal(m.semantic.withSem, 1);
  assert.equal(m.semantic.vectorCoverage, 0.25, '覆盖率 = 带向量 10 / 库内 40，按比例不是按条数');
});

test('memoryMetrics：现查提示的转化只认 15 分钟内的查询，被节流的行算分母不算提示', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [{ expHits: 1, expChars: 10 }]);
  writeJsonl(_paths(dir).recall, [
    { via: 'tool', n: 1, at: now + 5 * MIN },    // 提示后 5 分钟查了 → 算转化
    { via: 'tool', n: 1, at: now + 40 * MIN },   // 40 分钟后才查 → 不算
  ]);
  writeJsonl(path.join(dir, 'experience', 'recall-nudge.jsonl'), [
    { fired: true, at: now },
    { fired: false, at: now + MIN },
  ]);
  const m = memoryMetrics(dir);
  assert.equal(m.nudge.fired, 1);
  assert.equal(m.nudge.converted, 1);
  assert.equal(m.nudge.rate, 1);
  assert.equal(m.nudge.eligible, 2);
  assert.equal(m.nudge.suppressed, 1);
});

test('memoryMetrics：语义去冗余按"删/候选"算，没删过的行不进分母', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [{ expHits: 1, expChars: 10 }]);
  writeJsonl(_paths(dir).recall, [
    { via: 'inject', n: 3, dd: 2, at: now },
    { via: 'inject', n: 5, dd: 0, at: now },
  ]);
  const m = memoryMetrics(dir);
  assert.equal(m.inject.dedupe.rows, 1);
  assert.equal(m.inject.dedupe.dropped, 2);
  assert.equal(m.inject.dedupe.cands, 5);
  assert.equal(m.inject.dedupe.rate, 0.4);
});

test('memoryMetrics：延迟分位只在有 ms 的样本上算，没量不算 0 毫秒', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [{ expHits: 1, expChars: 100 }, { expHits: 0, expChars: 300 }]);
  writeJsonl(_paths(dir).recall, [
    { via: 'inject', n: 1, ms: 10, at: now },
    { via: 'inject', n: 1, ms: 20, at: now },
    { via: 'inject', n: 1, ms: 0, at: now },   // 没量
    { via: 'tool', n: 1, ms: 90, at: now },
  ]);
  const m = memoryMetrics(dir);
  assert.equal(m.cost.inject.n, 2, 'ms=0 的行不进分位样本');
  // 分位是"最近邻取值、不插值"：两项 [10,20] 的 p50 取 to 下标 1（上偏），不是平均成 15
  assert.equal(m.cost.inject.p50, 20);
  assert.equal(m.cost.tool.p95, 90);
  assert.equal(m.cost.tokensPerRound, 200, '(100+300)/2');
  assert.equal(m.cost.tokensBudget, null);
  const withBudget = memoryMetrics(dir, { ecfg: { injectMaxChars: 800 } });
  assert.equal(withBudget.cost.tokensBudget, 800);
});

test('healthOf：样本太薄只报 info，不当结论', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [{ expHits: 1, expChars: 10 }]);
  const h = healthOf(memoryMetrics(dir));
  assert.equal(h.level, 'info');
  assert.ok(h.alerts.some((a) => a.code === 'sample-thin'));
});

test('healthOf：判错率高 + 兜底过多 + 降级分因，三条 warn 一起报', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, Array.from({ length: 25 }, () => ({ expHits: 1, expChars: 10 })));
  writeJsonl(_paths(dir).usage, [
    ...Array.from({ length: 8 }, () => ({ signal: 'bad', strict: true, ids: ['e'] })),
    ...Array.from({ length: 2 }, () => ({ signal: 'repeat', ids: ['e'] })),
    // 判错率的门槛是 judged >= 20，silent 也进分母（"没再碰上"不等于没判错）
    ...Array.from({ length: 10 }, () => ({ signal: 'silent', ids: [] })),
  ]);
  writeJsonl(_paths(dir).recall, [
    ...Array.from({ length: 20 }, () => ({ via: 'inject', n: 1, fb: true, degrade: true, dw: 'timeout', ms: SLOW_RECALL_MS + 200, at: now })),
    ...Array.from({ length: 20 }, () => ({ via: 'inject', n: 1, ms: SLOW_RECALL_MS + 200, at: now })),
  ]);
  const h = healthOf(memoryMetrics(dir), { ecfg: { injectMaxChars: 100 } });
  const codes = h.alerts.map((a) => a.code);
  assert.equal(h.level, 'warn');
  assert.ok(codes.includes('high-wrong'), `应有判错率高：${codes.join(',')}`);
  assert.ok(codes.includes('fallback-heavy'), `应有兜底过多：${codes.join(',')}`);
  assert.ok(codes.includes('semantic-degrade'));
  assert.ok(codes.includes('slow-recall'), `p95 超 ${SLOW_RECALL_MS}ms 要报`);
  const degrade = h.alerts.find((a) => a.code === 'semantic-degrade');
  assert.match(degrade.msg, /超时|主动/, '降级要分清是我们放弃还是接口坏');
});

test('healthOf：经验层被关掉要直接 warn', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [{ expHits: 1, expChars: 10 }]);
  const h = healthOf(memoryMetrics(dir), { ecfg: { enabled: false } });
  assert.equal(h.level, 'warn');
  assert.ok(h.alerts.some((a) => a.code === 'disabled'));
});

test('formatMetrics：一行一句，没量写成"没量"，不印不存在的段落', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [{ expHits: 1, expChars: 120 }]);
  writeJsonl(_paths(dir).recall, [{ via: 'tool', n: 1, ms: 50, at: now }]);
  const m = memoryMetrics(dir);
  const text = formatMetrics(m, healthOf(m));
  assert.match(text, /唤醒轮 1/);
  assert.match(text, /主动查询 1 次/);
  assert.match(text, /主动查 p50 50ms/);
  assert.match(text, /注入侧 没量（n=0）/, '注入侧没量就写没量，不能印成 0ms');
  assert.doesNotMatch(text, /信任复核/, '没传 trust 就不该凭空多一行');
  assert.doesNotMatch(text, /来源独立性/);
});
test('整链延迟与「召回用上率不可算」口径（2026-12-27）', () => {
  const dir = stateDir();
  writeJsonl(_paths(dir).inject, [
    { expHits: 1, expChars: 100, recallMs: 120 },
    { expHits: 1, expChars: 100, recallMs: 200 },
    { expHits: 0, expChars: 0, recallMs: 4200 },
  ]);
  writeJsonl(_paths(dir).recall, [{ via: 'inject', n: 2, ms: 90, at: now }]);
  const m = memoryMetrics(dir, {
    reuse: { withIds: 0, batchesUsed: 0, empty: 0, batchRate: null, itemRate: null, opened: 0, itemTotal: 0, itemUsed: 0, total: 0 }
  });
  assert.equal(m.cost.chain.n, 3, '整链样本取 inject-stats 的 recallMs');
  assert.equal(m.cost.chain.p50, 200);
  assert.equal(m.cost.chain.p95, 4200);
  assert.equal(m.cost.chain.slow3s, 0.333, '>3s 占比 = 1/3');
  const h = healthOf(m);
  assert.ok(h.alerts.some((a) => a.code === 'reuse-no-ledger'), '主动查询 0 次时要说清这个率不可算');
  const text = formatMetrics(m, h);
  assert.match(text, /整链 p50 200ms \/ p95 4200ms（n 3）（>3s 33.3%）/);
  assert.match(text, /不可算：recall-use 只在主动查询/, '面板自己解释 0/0 不是结账坏');
  assert.match(text, /注入侧 p50 90ms/, '检索段口径保持原样，不被整链覆盖');
  // 新增导出 reuseUncomputable（审查 a5a82c7 建议去重）：healthOf 与 formatMetrics 共用一处判据。
  assert.equal(reuseUncomputable(m), true, '主动查询 0 次 + 0 批记账 → 判为不可算');
  assert.equal(reuseUncomputable({ proactive: { calls: 3, reuse: { withIds: 0 } } }), false, '有主动查询就不是不可算');
  assert.equal(reuseUncomputable({ proactive: { calls: 0 } }), false, '没有 reuse 段（账本不存在）时不擅自判不可算');
});

