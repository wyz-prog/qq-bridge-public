#!/usr/bin/env node
/**
 * snapshot-wit-training-sources.mjs —— 接话训练例句的「取证快照」
 *
 * 背景（2026-11-14 修 A25c 假红）：
 * A25c 断言「训练例句逐字来自真实已发消息」，取证源是 `state/ai-sent.json`。
 * 但那个 ledger 是**滚动窗口**（MAX_ENTRIES=1200，超了就把最旧的挤掉），
 * 而训练例句是 2026-11-08 挑的、当时真实存在的老消息 —— 窗口一滚动，
 * 证据就没了，断言跟着假红（实测：4 条例句只剩 1 条还查得到）。
 *
 * 这不是「例句编造了」，是**取证方式本身有保质期**。
 *
 * 修法：把「例句 + 当时的真实发送记录」固化成一份长期快照
 * （`state/wit-training-sources.json`），断言改成查这份快照。
 * 快照一旦生成就不再变化（它是历史事实的固化，不是活动状态）。
 *
 * 用法:
 *   node scripts/snapshot-wit-training-sources.mjs            # 干跑，看看能取到什么证
 *   node scripts/snapshot-wit-training-sources.mjs --apply    # 写入快照
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const CONFIG = path.join(ROOT, 'config.json');
const LEDGER = path.join(ROOT, 'state', 'ai-sent.json');
const OUT = path.join(ROOT, 'state', 'wit-training-sources.json');
const APPLY = process.argv.includes('--apply');

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

const cfg = readJson(CONFIG) || {};
const hint = String(cfg?.socialV2?.wit?.hint ?? '');
const quotes = [...hint.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
if (!quotes.length) {
  console.error('config.json 里没找到训练例句（socialV2.wit.hint 无「」引用）');
  process.exit(1);
}

const ledger = readJson(LEDGER);
const entries = ledger?.entries || [];

// 取证源候选：当前 ledger + 会话转储（_sess-dump.jsonl 存着当时的完整 prompt，
// 里面含原样例句 —— 那是 2026-11-12 的真实注入记录，同样是「确实用过」的证据）
const dumpFile = path.join(ROOT, 'state', '_sess-dump.jsonl');
const dumpRaw = fs.existsSync(dumpFile) ? fs.readFileSync(dumpFile, 'utf8') : '';

const ledgerHits = new Map();
for (const e of entries) {
  const t = String(e?.t ?? '');
  for (const q of quotes) {
    if (t.includes(q) && !ledgerHits.has(q)) {
      ledgerHits.set(q, { at: e.at, k: e.k, text: t });
    }
  }
}

const dumpHits = new Map();
for (const q of quotes) {
  if (dumpRaw.includes(q) && !ledgerHits.has(q)) {
    // 在转储里找一条含该例句的记录，取时间戳
    const lines = dumpRaw.split('\n').filter(Boolean);
    for (const line of lines) {
      if (!line.includes(q)) continue;
      try {
        const o = JSON.parse(line);
        dumpHits.set(q, { at: o.time ?? null, type: o.type ?? 'unknown' });
      } catch { /* 跳过坏行 */ }
      break;
    }
  }
}

const sources = quotes.map((q) => ({
  quote: q,
  evidence: ledgerHits.get(q)
    ? { kind: 'ai-sent', at: ledgerHits.get(q).at, key: ledgerHits.get(q).k, text: ledgerHits.get(q).text }
    : dumpHits.get(q)
      ? { kind: 'sess-dump', at: dumpHits.get(q).at, type: dumpHits.get(q).type, note: '当时的完整 prompt 注入记录' }
      : { kind: 'unverified', note: '当前 ledger 与会话转储里都查不到（证据已随 1200 条窗口滚动消失）' },
}));

const withLedger = sources.filter((s) => s.evidence.kind === 'ai-sent').length;
const withDump = sources.filter((s) => s.evidence.kind === 'sess-dump').length;
const unverified = sources.filter((s) => s.evidence.kind === 'unverified').length;

console.log(`训练例句 ${quotes.length} 条｜取证：ledger ${withLedger} / 会话转储 ${withDump} / 无证 ${unverified}`);
for (const s of sources) {
  console.log(`  [${s.evidence.kind.padEnd(11)}] ${s.quote}`);
}

if (!APPLY) { console.log('\n[dry-run] 加 --apply 写入快照'); process.exit(0); }

// 已存在就不覆盖：快照是历史事实的固化，不是活动状态
if (fs.existsSync(OUT)) {
  const prev = readJson(OUT);
  if (prev && Array.isArray(prev.sources) && prev.sources.length === sources.length) {
    console.log(`\n快照已存在且条数一致（${prev.sources.length} 条），不覆盖。`);
    console.log('如需重建请先手动删除 ' + OUT);
    process.exit(0);
  }
}

const out = {
  version: 1,
  createdAt: new Date().toISOString(),
  note: '接话训练例句的取证快照（历史事实固化，不再变化）。A25c 断言查这里，不再查会滚动的 ai-sent.json 窗口。',
  sources,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`\n✅ 已写入 ${OUT}（${sources.length} 条）`);
