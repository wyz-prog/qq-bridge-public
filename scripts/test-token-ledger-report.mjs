#!/usr/bin/env node
// token 账本「报表层」金样本测试（2026-12-12）
//
// 为什么要它：summary / conversation / series / recent / stats 是控制台与面板的唯一数据源，
// 而它们都活在 createTokenLedger 的闭包里，读的是同一份内存 Map。要拆文件就得把这些函数搬出去，
// 搬的规矩是"只搬不改"——但报表最容易出现"看起来一样、数字差一点"的错（峰谷档、去重键、存活口径）。
//
// 所以先钉一份金样本：固定时钟 + 固定事件 + 固定 resolveKey，把这五个函数的输出整体序列化。
// 拆分前后必须逐字节一致；`--update` 只在**确认是有意改动**时用于重建基线。
//
// 用法：node scripts/test-token-ledger-report.mjs [--update]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FIXTURE = path.join(ROOT, 'scripts', 'fixtures', 'token-ledger-report.json');
const UPDATE = process.argv.includes('--update');
const { createTokenLedger } = await import(pathToFileURL(path.join(ROOT, 'src', 'token/token-ledger.js')).href);

// 价表必须完全钉死（2026-12-12 修）：DEFAULT_PRICE_TABLE 在进程启动时会合并"学到的价格"和
// config.pricing，别的会话一写，同一份代码两次跑出来的字节就不同——实测出过 14795 / 15154 / 15935
// 三种大小的金样本，于是这条用例时红时绿。这里**连 fallbackModel 和单价都写成字面量**，
// 只从默认表借结构字段（峰谷时段），不再借任何会变的数值。
//
// 2026-12-12 第二次修：上一版只借了 currency/peakWeekdays/peakHours 三个结构字段，结果
// `peakHours` 这个键在默认表里**根本不存在**（真实名是 peakWindows），且 unit/peakMultiplier/
// symbol 全没借 → `rates.unit` 为 undefined → tokens/undefined = NaN，成本整列变 NaN，
// 金样本里存的就是字符串 "NaN"。教训：钉死的表必须是**完整可用的表**，少一个结构字段
// 不会报错，只会静默算错。下面全部写字面量，且把测试时钟那天（2026-12-07）标成节假日，
// 让峰谷档恒为"空闲"，单价只取 off 值，不再依赖 peakMultiplier 的乘法结果。
const PRICE_TABLE = {
  version: 'golden-test',
  currency: 'CNY',
  symbol: '¥',
  unit: 1e6,
  peakMultiplier: 2,
  peakWindows: [[9, 12], [14, 18]],
  peakWeekdays: [1, 2, 3, 4, 5],
  holidays: ['2026-12-07', '2026-12-08', '2026-12-09'],
  fallbackModel: 'deepseek-pro',
  models: {
    'deepseek-pro': { label: 'deepseek-pro(测试钉死)', off: { cacheHit: 0.15, cacheMiss: 4.5, cacheWrite: 4.5, output: 13.5 } }
  }
};

// 固定时钟：不给 now() 的话，账本会拿"跑测试的那一刻"，落在峰谷档上结果就随时辰变。
const T0 = Date.UTC(2026, 11, 7, 4, 0, 0); // 2026-12-07 12:00 (UTC+8)
const NOW = T0 + 3 * 3600 * 1000;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-golden-'));
const file = path.join(dir, 'token-usage.jsonl');

const usage = (inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0) =>
  ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
const evMsg = (seq, turn, step, u, extra = {}) =>
  ({ seq, time: T0 + seq * 1000, type: 'assistant/message', data: { turn, step, usage: u, ...extra } });
const evRetry = (seq, turn, step, retry) =>
  ({ seq, time: T0 + seq * 1000, type: 'llm/retry-started', data: { turn, step, retry } });

const ledger = createTokenLedger({
  file,
  log: () => {},
  now: () => NOW,
  // 价表必须钉死（2026-12-12）：DEFAULT_PRICE_TABLE 在进程启动时会合并"学到的价格"，
  // 别的会话一写，同一份代码两次跑出来的字节就不同——实测同一块代码出过 14795 / 15154 / 15935
  // 三种大小的金样本，于是这条用例时红时绿，红习惯了就没人再看。金样本的输入必须是常量。
  priceTable: PRICE_TABLE,
  resolveKey: (sid) => (sid === 's1' ? 'group:100' : sid === 's2' ? 'group:200' : undefined)
});

// 一段有代表性的流水：流式采样被结算覆盖、同回合多 step、重试轴、重连重放、更旧快照被拒。
ledger.ingestEvent({ sessionId: 's1', event: { seq: 1, time: T0 + 1000, type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [{ usage: usage(1000, 50) }] } } });
ledger.ingestEvent({ sessionId: 's1', event: evMsg(2, 1, 1, usage(1200, 80, 4000)) });
ledger.ingestEvent({ sessionId: 's1', event: evMsg(3, 1, 2, usage(300, 20, 100), { model: 'deepseek-pro' }) });
ledger.ingestEvent({ sessionId: 's1', event: evRetry(4, 2, 1, 2) });
ledger.ingestEvent({ sessionId: 's1', event: evMsg(5, 2, 1, usage(800, 40, 2000)) });
ledger.ingestEvent({ sessionId: 's1', event: evMsg(2, 1, 1, usage(1200, 80, 4000)) }); // 重放
ledger.ingestEvent({ sessionId: 's1', event: evMsg(0, 1, 1, usage(1, 1)) });            // 更旧，应被拒
ledger.ingestEvent({ sessionId: 's2', event: evMsg(10, 1, 1, usage(5000, 200, 8000)) });
ledger.ingestEvent({ sessionId: 's2', event: evMsg(11, 1, 2, usage(120, 10), { model: 'gpt-mini' }) });
ledger.ingestEvent({ sessionId: 's3', event: evMsg(20, 1, 1, usage(60, 6)) });           // 没有 resolveKey

// Set 要稳定成数组，浮点统一保留 6 位，临时目录抹掉，避免"路径变了就红"
// 2026-12-12 CI 教训：只抹目录还不够——Windows 下 `dir\file.jsonl` 抹完剩 `<TMP>\file.jsonl`，
// Linux 下是 `<TMP>/file.jsonl`，同一个字段两个值。所以抹完统一把分隔符归一成 `/`。
const norm = (value, seen = new WeakSet()) => {
  if (value instanceof Set) return [...value].map((x) => String(x)).sort();
  if (value instanceof Map) return [...value.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : String(value);
  if (typeof value === 'string') {
    const cut = value.split(dir).join('<TMP>').split(dir.replace(/\\/g, '/')).join('<TMP>');
    return cut.includes('<TMP>') ? cut.replace(/\\/g, '/') : cut;
  }
  if (Array.isArray(value)) return value.map((v) => norm(v, seen));
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '<CYCLE>';
    seen.add(value);
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = norm(value[k], seen);
    return out;
  }
  return value;
};

const snapshot = norm({
  summary: ledger.summary({ limit: 50 }),
  conversation: ledger.conversation('group:100'),
  series: ledger.series({ hours: 12, maxBuckets: 6, at: T0 + 2 * 3600 * 1000 }),
  recent: ledger.recent(20),
  stats: ledger.stats()
});

const text = `${JSON.stringify(snapshot, null, 2)}\n`;
fs.rmSync(dir, { recursive: true, force: true });

if (UPDATE) {
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  fs.writeFileSync(FIXTURE, text, 'utf8');
  console.log(`已重建金样本：${path.relative(ROOT, FIXTURE)}（${text.length} 字节）`);
  process.exit(0);
}

let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) console.log(`  ✓ ${label}`); else { fail += 1; console.log(`  ✗ ${label} ${extra}`); }
};

console.log('\n【token 账本报表金样本】');
if (!fs.existsSync(FIXTURE)) {
  console.log(`  ✗ 金样本不存在：先跑一次 node scripts/test-token-ledger-report.mjs --update`);
  process.exit(1);
}
const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

// 分块比，红了能一眼看出是哪一个报表变了
for (const key of ['summary', 'conversation', 'series', 'recent', 'stats']) {
  const a = JSON.stringify(snapshot[key]);
  const b = JSON.stringify(expected[key]);
  ok(`${key} 与金样本逐字节一致`, a === b, a === b ? '' : `\n      实际: ${a.slice(0, 300)}\n      期望: ${b.slice(0, 300)}`);
}

// 顺手断两条语义，防"整块一起漂移"也被判成一致
const totalCost = Number(snapshot?.summary?.totals?.cost ?? 0);
ok('summary 有成本且大于 0', totalCost > 0, String(totalCost));
ok('conversation 恰好 2 轮（重放与更旧快照都没造成额外轮次）', snapshot?.conversation?.turns?.length === 2, JSON.stringify(snapshot?.conversation?.turns?.length));
ok('逐轮 steps 合计 3（turn1 两个 step + turn2 一个）', (snapshot?.conversation?.turns || []).reduce((s, t) => s + (Number(t.steps) || 0), 0) === 3, JSON.stringify((snapshot?.conversation?.turns || []).map((t) => t.steps)));

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${fail ? `${fail} 项不一致` : '报表输出与金样本完全一致'}`);
process.exit(fail ? 1 : 0);