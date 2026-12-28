#!/usr/bin/env node
// recompute-affinity-history.mjs — 按新规则重算全部历史账（2026-11-26）
//
// 为什么要有这个脚本：
//   旧账本是「旧规则逐条扣出来的」——当时把玩梗/昵称/自嘲全算成骂她，
//   于是林雨汐 -60、是一只小梦欣呀 -60 凭空背了一身债，她的「记仇」提示就一直对着他们摆冷脸。
//   洗账不能只把旧扣分按新词表再过一遍（那只是换一把同样钝的刀）：
//   实测新词表仍会把「豆包那张嘴见谁都判肥胖，顾沫曦你可别往心里去」算成骂她。
//   所以口径是：**候选召回靠词表，定罪靠语义仲裁**（双模型交叉，见 arbitrate-history-attacks.mjs）。
//
// 口径（逐条对应生产代码 / 仲裁结果）：
//   1. 候选：旧规则(P0 前)或新词表判为攻击/哄的消息，且身份在现有账本里（17 个）。
//      账本外的人不新建账；没被任何规则召回的消息不产生账目（召回不足是已知取舍）。
//   2. 定罪：data/affinity-eval/history-arbitration.json 的双模型共识结果；
//      人工仲裁的结论放在 history-arbitration-overrides.json（优先级最高）。
//      判为 attack 且指向 her → 扣分（脏话 -26，其余 -14）；判为 praise 且指向 her → +2（每日上限 6）。
//   3. 身份：会话+昵称（key::sender）。旧格式语料（conv 为空）归群门槛（--legacy-conv 可改）。
//   4. 重演：从 base(=60) 按时间顺序回放，低于基线每天自然回 1 分，下限 minScore=-60。
//   5. display 直接对齐 score：重算＝重新起账，当前值不再从旧的平滑值往上爬。
//
// 用法：
//   node scripts/recompute-affinity-history.mjs                       # dry-run，出差异表
//   node scripts/recompute-affinity-history.mjs --mode=words          # 只用词表（对照用）
//   node scripts/recompute-affinity-history.mjs --write               # 备份 + 写盘（必须先停桥接）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyMessage, applyAttack, applyKindness, resolveAffinityConfig } from '../src/affinity/affinity-lib.js';
import { ROAST_TARGET_WORDS, ROAST_TARGET_RE } from '../src/roast-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = path.join(ROOT, 'state', 'affinity.json');
const HISTORY = path.join(ROOT, 'state', 'affinity-history.jsonl');
const CORPUS = path.join(ROOT, 'data', 'affinity-eval', 'corpus-raw.jsonl');
const ARB = path.join(ROOT, 'data', 'affinity-eval', 'history-arbitration.json');
const OVR = path.join(ROOT, 'data', 'affinity-eval', 'history-arbitration-overrides.json');
const CONFIG = path.join(ROOT, 'config.json');

const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : dflt;
};
const WRITE = process.argv.includes('--write');
const MODE = argOf('--mode', 'semantic');           // semantic | words
const LEGACY_CONV = argOf('--legacy-conv', 'group:<group-id>');
const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;

const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const acfg = resolveAffinityConfig(cfg);
const todayKey = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const isTargeted = (text) => {
  const raw = String(text || '').toLowerCase();
  return ROAST_TARGET_WORDS.some((w) => raw.includes(w)) || ROAST_TARGET_RE.test(raw);
};
const finalDrift = (rec) => {
  if (!Number.isFinite(rec.score) || rec.score >= acfg.base || acfg.driftPerDay <= 0) return;
  const days = Math.floor(Math.max(0, NOW - Number(rec.lastTouch || NOW)) / DAY_MS);
  if (days < 1) return;
  const gain = Math.min(acfg.base - rec.score, Math.floor(days * acfg.driftPerDay));
  if (gain > 0) rec.score += gain;
};

const ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8'));
const people = ledger.people || {};
const oldIds = Object.keys(people);

// ── 语料按时间排序，构造上下文 ────────────────────────────────────────────
const rows = fs.readFileSync(CORPUS, 'utf8').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter(Boolean)
  .sort((a, b) => (Number(a.eventTs) || 0) - (Number(b.eventTs) || 0));

// ── 仲裁结果 ──────────────────────────────────────────────────────────────
const arb = fs.existsSync(ARB) ? JSON.parse(fs.readFileSync(ARB, 'utf8')) : { items: [] };
const ovr = fs.existsSync(OVR) ? JSON.parse(fs.readFileSync(OVR, 'utf8')) : {};
const arbById = new Map((arb.items || []).map((it) => [it.id, it]));
const arbMiss = [];
const items_all = arb.items || [];

const events = new Map();   // 身份 id -> 事件数组
let counted = 0, skippedNoIdentity = 0, legacyCount = 0;

for (const r of rows) {
  const conv = String(r.conv || '').trim();
  const key = conv || LEGACY_CONV;
  if (!conv) legacyCount += 1;
  const sender = String(r.sender || '未知');
  const id = `${key}::${sender}`;
  if (!people[id]) { skippedNoIdentity += 1; continue; }
  const verdict = classifyMessage(r.text);
  const isGroup = key.startsWith('group:');
  const groupOk = !isGroup || verdict.dirty || isTargeted(r.text);
  if (!groupOk) continue;

  let ev = null;
  if (MODE === 'semantic') {
    const aid = `${id}#${r.seq}`;
    const item = arbById.get(aid);
    const over = ovr[aid];
    if (!item && !over) continue;                 // 没进候选集 → 不记账（召回不足，取舍已知）
    if (!item) arbMiss.push(aid);
    const finalLabel = over?.label || (item?.consensus ? 'attack' : (item ? (labelOf(item) ) : null));
    const target = over?.target || item?.a?.target || 'none';
    if (finalLabel === 'attack' && target === 'her') {
      ev = { ts: Number(r.eventTs) || NOW, attack: true, dirty: !!verdict.dirty || /脏|傻逼|nmsl|操你/.test(String(r.text || '')),
        reason: `语义仲裁判为真攻击（${over ? '人工' : '双模型共识'}）：${(item?.a?.reason || over?.reason || '').slice(0, 80)}`,
        snippet: String(r.text || '').replace(/\s+/g, ' ').slice(0, 120) };
    } else if (finalLabel === 'praise' && target === 'her') {
      ev = { ts: Number(r.eventTs) || NOW, attack: false,
        reason: '语义仲裁判为夸谢', snippet: String(r.text || '').replace(/\s+/g, ' ').slice(0, 120) };
    }
  } else {
    if (!verdict.attack && !verdict.kind) continue;
    ev = {
      ts: Number(r.eventTs) || NOW,
      attack: !!verdict.attack,
      dirty: !!verdict.dirty,
      reason: verdict.attack
        ? `${verdict.types.join('/')} 命中：${(verdict.attackWords || []).slice(0, 3).join('、')}`
        : `被哄：${(verdict.kindKinds || []).join('/')} 命中：${(verdict.kindWords || []).slice(0, 3).join('、')}`,
      snippet: String(r.text || '').replace(/\s+/g, ' ').slice(0, 120)
    };
  }
  if (!ev) continue;
  if (!events.has(id)) events.set(id, []);
  events.get(id).push(ev);
  counted += 1;
}
function labelOf(item) {
  // 双模型一致且都指向 her → 攻击；都指向 her 且判 praise → 夸；其余为非攻击。
  const a = item?.a?.label, b = item?.b?.label;
  if (a && a === b) return a;
  return null;
}

// ── 重演 ──────────────────────────────────────────────────────────────────
const newPeople = {};
const newHistory = [];
for (const id of oldIds) {
  const sep = id.indexOf('::');
  const key = sep < 0 ? '' : id.slice(0, sep);
  const sender = sep < 0 ? id : id.slice(sep + 2);
  const old = people[id] || {};
  const list = (events.get(id) || []).slice().sort((a, b) => a.ts - b.ts);
  const rec = {
    score: acfg.base, display: acfg.base, displayAt: NOW,
    lastTouch: 0, lastAttack: 0, lastKind: 0, attackTotal: 0, kindTotal: 0,
    dayGain: { date: todayKey(NOW), gain: 0 }
  };
  let todayGain = 0;
  for (const ev of list) {
    if (ev.attack) {
      const before = rec.score;
      const delta = -applyAttack(rec, { dirty: ev.dirty }, acfg, ev.ts);
      newHistory.push({ at: ev.ts, key, sender, type: 'target', from: Math.round(before * 10) / 10, to: Math.round(rec.score * 10) / 10, cause: ev.dirty ? 'attack-dirty' : 'attack', reason: ev.reason, snippet: ev.snippet });
    } else {
      const before = rec.score;
      const gain = applyKindness(rec, acfg, ev.ts);
      if (gain) newHistory.push({ at: ev.ts, key, sender, type: 'target', from: Math.round(before * 10) / 10, to: Math.round(rec.score * 10) / 10, cause: 'kind', reason: ev.reason, snippet: ev.snippet });
      if (todayKey(ev.ts) === todayKey(NOW)) todayGain += gain;
    }
  }
  finalDrift(rec);
  rec.display = rec.score;
  rec.displayAt = NOW;
  rec.dayGain = { date: todayKey(NOW), gain: todayGain };
  newPeople[id] = rec;
  newHistory.push({ at: NOW, key, sender, type: 'display', from: Math.round(Number(old.display ?? old.score) * 10) / 10, to: Math.round(rec.score * 10) / 10, cause: 'recompute' });
}

// ── 差异表 ────────────────────────────────────────────────────────────────
const pad = (s, n) => String(s).padEnd(n, ' ');
const padL = (s, n) => String(s).padStart(n, ' ');
console.log(`[重算] 模式=${MODE}｜语料 ${rows.length} 条（旧格式归群 ${legacyCount}）｜未入账身份跳过 ${skippedNoIdentity}｜计入事件 ${counted}`);
if (MODE === 'semantic') console.log(`[重算] 仲裁条目 ${arbById.size} 条，人工覆盖 ${Object.keys(ovr).length} 条`);
console.log('');
console.log([pad('身份', 22), padL('旧分', 7), padL('新分', 7), padL('旧骂', 5), padL('新骂', 5), padL('旧夸', 5), padL('新夸', 5), padL('事件', 6)].join(''));
console.log('-'.repeat(90));
for (const id of oldIds) {
  const sep = id.indexOf('::');
  const sender = sep < 0 ? id : id.slice(sep + 2);
  const o = people[id] || {};
  const n = newPeople[id] || {};
  const list = events.get(id) || [];
  console.log([
    pad(sender, 22),
    padL(Math.round(Number(o.score ?? 0)), 7),
    padL(Math.round(Number(n.score ?? 0)), 7),
    padL(o.attackTotal || 0, 5),
    padL(n.attackTotal || 0, 5),
    padL(o.kindTotal || 0, 5),
    padL(n.kindTotal || 0, 5),
    padL(list.length, 6)
  ].join(''));
}
const atkList = [];
for (const [id, list] of events) for (const ev of list) if (ev.attack) atkList.push({ sender: id.split('::').slice(1).join('::'), ...ev });
console.log('');
console.log(`[重算] 判为真攻击 ${atkList.length} 条：`);
for (const a of atkList) console.log('   - ' + a.sender + ' :: ' + a.snippet.slice(0, 70) + '  ｜ ' + a.reason.slice(0, 60));

if (!WRITE) {
  console.log('');
  console.log('[重算] dry-run：未写盘。加 --write 才落盘（需先停桥接，避免内存旧账覆盖）。');
  process.exit(0);
}
const stamp = new Date(NOW).toISOString().replace(/[:.]/g, '-').slice(0, 19);
// 洗账报告：给控制台具现化用（判定口径 + 仲裁统计 + 洗账前后对比）。
const report = {
  at: NOW,
  atText: new Date(NOW).toLocaleString('zh-CN'),
  mode: MODE,
  policy: [
    '① 召回层：旧规则(P0 前)与新词表任一命中即进候选（只负责"值得看"）',
    '② 定罪层：双模型交叉（qwen-plus + deepseek-v4.1-flash）都判 attack 且指向她才记账',
    '③ 灰区处理：判不出/有分歧 → 人工仲裁；宁可漏记不可误记',
    '④ 重演口径：从基线 60 重放（脏话 -26 / 其余 -14 / 夸 +2 每日上限 6），下限 -60'
  ],
  arbitration: {
    candidates: arbById.size,
    consensusAttack: items_all.filter((i) => i.consensus).length,
    consensusPraise: items_all.filter((i) => i.a?.label === 'praise' && i.b?.label === 'praise' && i.a?.target === 'her').length,
    manual: Object.keys(ovr).length,
    unresolved: items_all.filter((i) => !i.a?.label || !i.b?.label).length,
    chargedAttacks: oldIds.reduce((n, id) => n + (newPeople[id]?.attackTotal || 0), 0),
    chargedPraise: oldIds.reduce((n, id) => n + (newPeople[id]?.kindTotal || 0), 0),
    note: 'consensusAttack 是双模型共识数；其中被人工判为打闹豁免的不会记账，实际扣分条数看 chargedAttacks。'
  },
  before: oldIds.map((id) => ({
    id, sender: id.split('::').slice(1).join('::'),
    score: Math.round(Number(people[id]?.score ?? 0)), attackTotal: people[id]?.attackTotal || 0, kindTotal: people[id]?.kindTotal || 0
  })),
  after: oldIds.map((id) => ({
    id, sender: id.split('::').slice(1).join('::'),
    score: Math.round(Number(newPeople[id]?.score ?? 0)), attackTotal: newPeople[id]?.attackTotal || 0, kindTotal: newPeople[id]?.kindTotal || 0
  }))
};
fs.writeFileSync(path.join(ROOT, 'state', 'affinity-recompute-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log('[重算] 洗账报告：state/affinity-recompute-report.json');
const bakLedger = `${LEDGER}.bak-recompute-${stamp}`;
const bakHistory = `${HISTORY}.bak-recompute-${stamp}`;
fs.copyFileSync(LEDGER, bakLedger);
if (fs.existsSync(HISTORY)) fs.copyFileSync(HISTORY, bakHistory);
fs.writeFileSync(LEDGER, JSON.stringify({ version: 1, people: newPeople }, null, 2), 'utf8');
fs.writeFileSync(HISTORY, newHistory.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
console.log('');
console.log(`[重算] 已写盘：${LEDGER}`);
console.log(`[重算] 备份：${bakLedger}`);
console.log(`[重算] 备份：${bakHistory}`);
