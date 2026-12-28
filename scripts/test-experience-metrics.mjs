#!/usr/bin/env node
// 记忆面板（2026-12-11 晚）：离线验证，不打网络、不依赖真实账本。
//
// 判的不是"数字好不好看"，而是三件事：
//   ① 分母对不对（覆盖率 / 复查命中率 / 主动查询率各有各的分母，不能混）；
//   ② 埋点有没有重复计数（同一次注入召回被记成两行，主动查询率就虚高一倍）；
//   ③ 阈值告警是不是真能报出来（样本太薄时不许乱报）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { semanticRecall, _clearQueryCache } from '../src/experience/experience-semantic.js';
import { recordRecall, memoryMetrics, healthOf, formatMetrics, recallLogPath, SLOW_RECALL_MS } from '../src/experience/experience-metrics.js';

let pass = 0;
let fail = 0;
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' —— ' + extra : ''}`); }
}

function tmpState() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-metrics-'));
  fs.mkdirSync(path.join(d, 'experience'), { recursive: true });
  return d;
}

function seedPolicy(dir, items) {
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'),
    JSON.stringify({ version: 1, updatedAt: Date.now(), items }), 'utf8');
}

function appendRows(dir, name, rows) {
  const f = path.join(dir, 'experience', name);
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

const ITEM = {
  id: 'x1', scene: '用户问群为什么回得慢', action: '先看家宽上行再怀疑服务端',
  outcome: 'ok', weight: 0.7, conf: 0.6, createdAt: 1, updatedAt: 1,
  source: { kind: 'self', ref: '', trust: 0.9 }
};

// ── ① 空库：不许抛，率值必须是 null 而不是 0（0 会被误读成"算过且为零"）──
{
  const dir = tmpState();
  const m = memoryMetrics(dir);
  ok(m.inject.rounds === 0 && m.inject.coverage === null, '空库：覆盖率为 null 而不是 0');
  ok(m.usage.conversion === null && m.proactive.hitRate === null, '空库：命中率为 null');
  ok(m.inject.avgChars === 0, '空库：平均注入 0 字');
  const h = healthOf(m);
  ok(h.level === 'info' && h.alerts.some((a) => a.code === 'sample-thin'), '空库：只报"样本太薄"，不算病');
}

// ── ② 三个率各有分母 ─────────────────────────────────────────────
{
  const dir = tmpState();
  appendRows(dir, 'inject-stats.jsonl', [
    { expHits: 2, expChars: 300 }, { expHits: 0, expChars: 0 },
    { expHits: 1, expChars: 200 }, { expHits: 0, expChars: 0, overBudget: true }
  ]);
  appendRows(dir, 'usage.jsonl', [
    { ids: ['x1'], signal: 'repeat' }, { ids: ['x1'], signal: 'repeat' },
    { ids: ['x1'], signal: 'bad', strict: true }, { ids: ['x1'], signal: 'silent' },
    { ids: ['x1'], signal: 'silent' }, { ids: ['x1'], signal: 'silent' }
  ]);
  for (let i = 0; i < 6; i++) recordRecall(dir, { via: 'tool', n: i < 3 ? 2 : 0 });
  const m = memoryMetrics(dir);
  ok(m.inject.coverage === 0.5, '覆盖率 = 有命中轮/总轮 = 2/4', String(m.inject.coverage));
  ok(m.usage.conversion === 0.333, '复查命中率 = repeat/(repeat+bad+silent) = 2/6', String(m.usage.conversion));
  ok(m.usage.wrongRate === 0.167, '判错率 = bad/有效判定 = 1/6', String(m.usage.wrongRate));
  ok(m.proactive.calls === 6 && m.proactive.hitRate === 0.5, '主动查询 6 次、命中 3 次');
  ok(m.proactive.perHundredRounds === 150, '主动查询每百轮 = 6/4*100', String(m.proactive.perHundredRounds));
  ok(m.inject.overBudget === 1, '超预算轮次被记下');
  ok(m.top[0].id === 'x1' && m.top[0].score === 1, '单条净分 = repeat - bad = 1');
  ok(formatMetrics(m, healthOf(m)).includes('复查命中率 33.3%'), '面板文案可读');
}

// ── ③ 注入侧埋点只记一行（不许和主动查询混）──────────────────────
{
  const dir = tmpState();
  seedPolicy(dir, [ITEM]);
  _clearQueryCache();
  const fake = async ({ input }) => ({ vectors: input.map(() => [1, 0, 0, 0, 0, 0, 0, 0]) });
  const sem = { enabled: true, model: 'fake', dim: 8, admitGate: 0.55, weight: 0.25, timeoutMs: 500, maxPerRun: 100, batch: 5 };
  // 先补一次向量，让语义通道真的跑起来（第一轮只做保温，必然降级）
  await semanticRecall(dir, '群为什么回得慢', { sem, embed: fake, warm: true });
  await new Promise((r) => setTimeout(r, 60));
  await semanticRecall(dir, '群为什么回得慢', { sem, embed: fake });
  const m1 = memoryMetrics(dir);
  ok(m1.semantic.injectCalls === 2, '两次注入召回记两行', String(m1.semantic.injectCalls));
  ok(m1.proactive.calls === 0, '注入召回不计入主动查询');
  const rows = fs.readFileSync(recallLogPath(dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  ok(rows[0].via === 'inject' && rows[0].degrade === true, '第一轮无向量：记成降级');
  ok(rows[1].via === 'inject' && rows[1].sem === true, '第二轮：记成 via=inject 且 sem=true');
}

// ── ④ 语义降级可被看见（没有向量缓存 → degrade）───────────────────
{
  const dir = tmpState();
  seedPolicy(dir, [ITEM]);
  _clearQueryCache();
  const sem = { enabled: true, model: 'fake', dim: 8, admitGate: 0.55, weight: 0.25, timeoutMs: 500, maxPerRun: 100, batch: 5 };
  await semanticRecall(dir, '群为什么回得慢', { sem, embed: async () => ({ vectors: [] }), warm: false });
  const m = memoryMetrics(dir);
  ok(m.semantic.degraded === 1 && m.semantic.withSem === 0, '降级被记下，不算"语义在跑"');
}

// ── ⑤ 主动查询埋点：via='tool' 才写，不传就不写 ───────────────────
{
  const dir = tmpState();
  seedPolicy(dir, [ITEM]);
  recallExperiences(dir, '群为什么回得慢', { limit: 5 });
  ok(!fs.existsSync(recallLogPath(dir)), '不传 via：一个字都不写盘');
  const got = recallExperiences(dir, '群为什么回得慢', { limit: 5, via: 'tool' });
  const rows = fs.readFileSync(recallLogPath(dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  ok(rows.length === 1 && rows[0].via === 'tool' && rows[0].n === got.length, 'via=tool：记一行且条数一致');
}

// ── ⑥ 阈值告警：够了样本才报 ─────────────────────────────────────
{
  const dir = tmpState();
  appendRows(dir, 'inject-stats.jsonl', Array.from({ length: 60 }, (_, i) => ({ expHits: i % 2, expChars: 100 })));
  appendRows(dir, 'usage.jsonl', Array.from({ length: 40 }, (_, i) => ({
    ids: ['x1'], signal: i < 4 ? 'repeat' : i < 14 ? 'bad' : 'silent',
    strict: i < 14 ? true : undefined
  })));
  const h = healthOf(memoryMetrics(dir));
  ok(h.level === 'warn', '60 轮样本：能升到 warn');
  ok(h.alerts.some((a) => a.code === 'low-conversion'), '报"复查命中率低"');
  ok(h.alerts.some((a) => a.code === 'no-occasion'), '没量到现查场面 → 报 no-occasion（info），不再直接 warn 她不查');
  ok(!h.alerts.some((a) => a.code === 'no-proactive'), '没有分母时不扣"不肯查"的帽子');
  ok(h.alerts.some((a) => a.code === 'high-wrong'), '报"判错率高"');
}

// ── ⑥b 口径修正（2026-12-12）：口水否定不进判错率，只留痕 ────────────
{
  const dir = tmpState();
  appendRows(dir, 'inject-stats.jsonl', Array.from({ length: 60 }, (_, i) => ({ expHits: i % 2, expChars: 100 })));
  // 20 条"群里有人说了句不对"（strict:false）+ 2 条真同题否定（strict:true）
  appendRows(dir, 'usage.jsonl', Array.from({ length: 40 }, (_, i) => ({
    ids: ['x1'], signal: i < 2 ? 'bad' : i < 22 ? 'bad' : 'silent', strict: i < 2
  })));
  const m = memoryMetrics(dir);
  ok(m.usage.bad === 2, '只有 strict:true 的 2 条算判错', String(m.usage.bad));
  ok(m.usage.badLoose === 20, '20 条口水否定单独计数', String(m.usage.badLoose));
  ok(formatMetrics(m, healthOf(m)).includes('口水否定 20 条不计'), '面板把口水否定标出来');
  const h = healthOf(m);
  ok(h.alerts.some((a) => a.code === 'loose-negation'), '口水否定有独立的 info 告警');
  ok(!h.alerts.some((a) => a.code === 'high-wrong'), '口水否定不再触发"判错率高"');
}

// ── ⑦ 有界：recall.jsonl 不会无限长 ──────────────────────────────
{
  const dir = tmpState();
  for (let i = 0; i < 12; i++) recordRecall(dir, { via: 'tool', n: 1 }, { keep: 200 });
  const n = fs.readFileSync(recallLogPath(dir), 'utf8').split('\n').filter(Boolean).length;
  ok(n === 12, 'keep=200 时 12 行全留（上限是保底，不是截断）');
  for (let i = 0; i < 260; i++) recordRecall(dir, { via: 'tool', n: 1 }, { keep: 200 });
  const n2 = fs.readFileSync(recallLogPath(dir), 'utf8').split('\n').filter(Boolean).length;
  ok(n2 === 200, '超过上限后收敛到 200 行', String(n2));
}

// ── ⑧ 成本侧（2026-12-12）：延迟分位数 + 每轮注入 token ──────────────
{
  const dir = tmpState();
  // 注入侧：ms = 10…290 十个样本；主动查询侧：只有 4 个样本。
  // 杂两行 ms=0 的老账本行，它们必须被排除在分位数之外（"没量"≠"0 毫秒"）。
  appendRows(dir, 'inject-stats.jsonl', Array.from({ length: 10 }, () => ({ expHits: 0, expChars: 30 })));
  for (let i = 1; i <= 10; i++) recordRecall(dir, { via: 'inject', n: 0, ms: i * 30 });
  recordRecall(dir, { via: 'inject', n: 0 }); // 没量的一行
  for (const ms of [5, 15, 25, 100]) recordRecall(dir, { via: 'tool', n: 1, ms });
  const m = memoryMetrics(dir, { ecfg: { injectMaxChars: 400 } });
  ok(m.cost.inject.n === 10, 'ms=0 的行不计入样本', String(m.cost.inject.n));
  ok(m.cost.inject.p50 === 180, '注入侧 p50 = 180ms（10 个样本取第 6 个）', String(m.cost.inject.p50));
  ok(m.cost.inject.p95 === 300, '注入侧 p95 = 300ms（最近邻取值）', String(m.cost.inject.p95));
  ok(m.cost.inject.max === 300, '注入侧 max = 300ms', String(m.cost.inject.max));
  ok(m.cost.tool.n === 4 && m.cost.tool.p50 === 25, '主动查询侧单独统计', `${m.cost.tool.n}/${m.cost.tool.p50}`);
  ok(m.cost.tokensPerRound === 30, '每轮注入 token 估算 = 平均注入字数', String(m.cost.tokensPerRound));
  ok(m.cost.tokensBudget === 400, '预算折成 token 一起报（不传就是 null）');
  ok(memoryMetrics(tmpState()).cost.tokensBudget === null, 'ecfg 没给 injectMaxChars 时预算为 null，不印 0');

  // 阈值：样本 ≥20 且 p95 > 1200 才报慢；样本薄时不许喊。
  // 2026-12-20 跟着口径改：src/experience/experience-metrics.js 把这条线从 300ms 提到 1200ms
  // （远端 embed 单次下限就 243ms，300 线在真实链路上不可能通过），这里的样本也得越过新线，
  // 否则断言测的是旧阈值、代码已是新阈值，永远红。
  const thin = healthOf(m);
  ok(!thin.alerts.some((a) => a.code === 'slow-recall'), '样本只有 10 条时不报"召回慢"');
  const dir2 = tmpState();
  appendRows(dir2, 'inject-stats.jsonl', Array.from({ length: 40 }, () => ({ expHits: 1, expChars: 300 })));
  for (let i = 0; i < 40; i++) recordRecall(dir2, { via: 'inject', n: 1, ms: SLOW_RECALL_MS + 100 + i * 10 });
  const slow = healthOf(memoryMetrics(dir2, { ecfg: { injectMaxChars: 400 } }));
  ok(slow.alerts.some((a) => a.code === 'slow-recall'), '40 条样本 p95 超 ' + SLOW_RECALL_MS + 'ms → 报 slow-recall');
  ok(slow.alerts.some((a) => a.code === 'heavy-inject'), '每轮 token 过半预算 → 报 heavy-inject');
  const printed = String(formatMetrics(memoryMetrics(dir2, { ecfg: { injectMaxChars: 400 } }), slow));
  ok(/成本：注入侧 p50 \d+ms \/ p95 \d+ms/.test(printed), '面板印出成本行', printed.split('\n').find((l) => l.startsWith('成本')) || '无');

  // 来源独立性行（ADR-0045）：传了才印，全单来源时把话说明白
  const allSingle = String(formatMetrics(memoryMetrics(dir2, { ecfg: { injectMaxChars: 400 }, corroboration: { total: 10, singleHighTrust: 10, ratio: 1 } }), slow));
  ok(/来源独立性：单来源却高信任 10\/10 条（100%）——全部单来源/.test(allSingle), '面板印出来源独立性行（全单来源时点名）', allSingle.split('\n').find((l) => l.startsWith('来源独立性')) || '无');
  const half = String(formatMetrics(memoryMetrics(dir2, { ecfg: { injectMaxChars: 400 }, corroboration: { total: 10, singleHighTrust: 5, ratio: 0.5 } }), slow));
  ok(/50%/.test(half) && !/全部单来源/.test(half), '有第二个来源时不喊号', '');
  const none = String(formatMetrics(memoryMetrics(dir2, { ecfg: { injectMaxChars: 400 } }), slow));
  ok(!/来源独立性/.test(none), '没传就不印（内核侧调用不多一行 0）', '');
}

console.log(`\n记忆面板：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
