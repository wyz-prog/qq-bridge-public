#!/usr/bin/env node
// 技术经验池的线上影子记账（2026-12-13，ADR-0049）
//
// 目的：回答"把 235 篇技术案例做成注入候选，接到真实流量上会不会常常命中"。
// 做法刻意不碰注入链路：只拿群里最近的真实消息当 query，对技术池算一遍余弦，
// 记账到 state/experience/tech-shadow.jsonl；桥接本身一条都不改。
//
// 两条线分开报，不许混：
//   · 全体消息命中率：群里大多是闲聊（"录好了正在剪视频"），拿全体去判技术池是自欺；
//   · 含技术词消息命中率：这才是技术池该负责的那部分。
//
// 用法：node scripts/tech-shadow.mjs [--limit=200] [--gate=0.6] [--state=<dir>]
// 判据（ADR-0049）：累计 ≥200 条**含技术词**消息、强命中率 ≥30% → 可切 on，待用户决定。
// 本脚本只报数，不自己拍板。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { bailianEmbed, cosine } from '../src/bailian-api.js';
import { SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const num = (n, d) => {
  const hit = args.find((a) => a.startsWith(`--${n}=`));
  return hit ? Number(hit.slice(n.length + 3)) : d;
};
const STATE = (args.find((a) => a.startsWith('--state=')) || '').slice(8) || path.join(ROOT, 'state');
const LIMIT = num('limit', 400);
const GATE = num('gate', 0.6);
const TECH_POOL = path.join(STATE, 'experience', 'tech-policy.json');
const LEDGER = path.join(STATE, 'experience', 'tech-shadow.jsonl');
const VCACHE = path.join(STATE, 'experience', 'vectors-tech.json');
const SOCIAL = path.join(STATE, 'social-v2.json');

const TECH_RE = /[\w.-]+\.(?:js|mjs|cjs|ts|json|md|yml|yaml|db|html|css|txt|ps1|py)|\b(?:node|npm|npx|pnpm|git|python|python3|pwsh|powershell|sqlite3?|redis|ollama|curl|API|token|报错|崩|死锁|重启|端口|日志)\b/i;
const h = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

if (!fs.existsSync(TECH_POOL)) {
  console.log('[tech-shadow] 还没有 tech-policy.json，先跑 node scripts/tech-sync.mjs');
  process.exit(0);
}
const pool = JSON.parse(fs.readFileSync(TECH_POOL, 'utf8')).items || [];
if (!pool.length) { console.log('[tech-shadow] 技术池为空'); process.exit(0); }

const semi = { ...SEMANTIC_DEFAULTS, maxPerRun: 400 };
const cache = (() => { try { return JSON.parse(fs.readFileSync(VCACHE, 'utf8')); } catch { return { model: '', dim: 0, items: {} }; } })();
cache.items ||= {};
const textOf = (it) => `${it.scene || ''} ${it.action || ''}`.trim();
const need = pool.filter((it) => {
  const cur = cache.items[it.id];
  return !cur || cur.h !== h(textOf(it));
});
if (need.length) {
  const before = Object.keys(cache.items).length;
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    const r = await bailianEmbed({ input: batch.map(textOf), model: semi.model, dimensions: semi.dim, timeoutMs: 8000 });
    if (!r?.vectors) { console.log('[tech-shadow] 建向量失败，本次跳过'); process.exit(0); }
    batch.forEach((it, k) => { cache.items[it.id] = { h: h(textOf(it)), v: r.vectors[k] }; });
  }
  cache.model = semi.model; cache.dim = semi.dim;
  fs.writeFileSync(VCACHE, JSON.stringify(cache), 'utf8');
  console.log(`[tech-shadow] 技术池向量 +${need.length}（共 ${Object.keys(cache.items).length}，之前 ${before}）`);
}
const vecs = pool.map((it) => ({ id: it.id, v: cache.items[it.id]?.v })).filter((x) => Array.isArray(x.v));

// 真实 query：各会话 recentMessages 里不是她自己发的
let msgs = [];
try {
  const d = JSON.parse(fs.readFileSync(SOCIAL, 'utf8'));
  for (const [sid, c] of Object.entries(d.conversations || {})) {
    for (const m of (c.recentMessages || [])) {
      if (m.isSelf || m.isOwner === false && false) continue;
      const t = String(m.text || '').trim();
      if (t.length < 4 || t.length > 200) continue;
      msgs.push({ sid, text: t, at: Number(m.time) || 0 });
    }
  }
} catch { /* 没状态就空跑 */ }
msgs.sort((a, b) => b.at - a.at);
msgs = msgs.slice(0, LIMIT);

const seen = new Set();
const prev = new Set();
try {
  for (const l of fs.readFileSync(LEDGER, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { prev.add(JSON.parse(l).k); } catch { /* 坏行跳过 */ }
  }
} catch { /* 首次跑没有账本 */ }

const fresh = [];
for (const m of msgs) {
  const k = h(m.text);
  if (seen.has(k) || prev.has(k)) continue;
  seen.add(k);
  fresh.push({ ...m, k });
}

let rows = [];
if (fresh.length) {
  const out = [];
  for (let i = 0; i < fresh.length; i += 10) {
    const batch = fresh.slice(i, i + 10);
    const r = await bailianEmbed({ input: batch.map((m) => m.text), model: semi.model, dimensions: semi.dim, timeoutMs: 8000 });
    if (!r?.vectors) break;
    batch.forEach((m, k) => {
      const qv = r.vectors[k];
      let best = 0; let bestId = '';
      for (const x of vecs) {
        const c = cosine(qv, x.v);
        if (c > best) { best = c; bestId = x.id; }
      }
      out.push({ at: Date.now(), k: m.k, sid: h(m.sid), tech: TECH_RE.test(m.text) ? 1 : 0, cos: Number(best.toFixed(3)), top: bestId, len: m.text.length });
    });
  }
  fs.appendFileSync(LEDGER, out.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  rows = out;
}

// 累计统计（本次新账 + 历史账）
const all = [];
try {
  for (const l of fs.readFileSync(LEDGER, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { all.push(JSON.parse(l)); } catch { /* 坏行跳过 */ }
  }
} catch { /* 空 */ }
const techRows = all.filter((r) => r.tech);
const n = techRows.length;
const strong = techRows.filter((r) => r.cos >= GATE).length;
const weak = techRows.filter((r) => r.cos >= SEMANTIC_DEFAULTS.admitGate).length;
const rate = n ? strong / n : 0;
const p50 = techRows.length ? techRows.map((r) => r.cos).sort((a, b) => a - b)[Math.floor(n * 0.5)] : 0;
// 噪声线：闲聊 query 也会在技术池里找到 0.5~0.6 的"像"。如果这个比例高，接 on 就是把技术名词
// 塞进日常对话。所以判据必须两条同时成立：技术 query 命中够高 **且** 闲聊 query 命中够低。
const chatRows = all.filter((r) => !r.tech);
const chatNoise = chatRows.length ? chatRows.filter((r) => r.cos >= GATE).length / chatRows.length : 0;

console.log(`[tech-shadow] 本次新记 ${rows.length} 条（全体累计 ${all.length}）`);
console.log(`[tech-shadow] 含技术词累计 ${n}/20 条 · 强命中（cos≥${GATE}）${strong} 条（${(rate * 100).toFixed(1)}%）· 弱命中（≥${SEMANTIC_DEFAULTS.admitGate}）${weak}（${n ? ((weak / n) * 100).toFixed(1) : 0}%）· 余弦 p50 ${p50}`);
console.log(`[tech-shadow] 噪声线：闲聊 query 强命中 ${(chatNoise * 100).toFixed(1)}%（${chatRows.length} 条抽样，线 15%）`);
const needMore = Math.max(0, 20 - n);
if (n >= 20 && rate >= 0.5 && chatNoise <= 0.15) console.log(`[tech-shadow] 判据达标（技术 ${n} 条 / ${(rate * 100).toFixed(1)}%，闲聊噪声 ${(chatNoise * 100).toFixed(1)}%）——技术经验池可切 on，待你决定`);
else if (n >= 20 && (rate < 0.5 || chatNoise > 0.15)) console.log(`[tech-shadow] 攒够 ${n} 条但判据不达标（技术命中 ${(rate * 100).toFixed(1)}% / 闲聊噪声 ${(chatNoise * 100).toFixed(1)}%）——不建议切，维持 shadow`);
else if (chatRows.length >= 400 && n === 0) console.log(`[tech-shadow] 看了 ${chatRows.length} 条真实消息，含技术词 0 条——这个群近期不聊技术，这条通路可能不值得切，等你拍板`);
else console.log(`[tech-shadow] 还差 ${needMore} 条含技术词消息，明天继续攒`);

