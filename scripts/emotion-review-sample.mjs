#!/usr/bin/env node
/**
 * E5 · REMP 四维抽检：抽样 + 出表（2026-12-11）
 *
 * 依据：REMP（EMNLP 2026 findings）把长程表现拆成「人格 / 情绪 / 记忆 / 关系」四维探针，
 * 结论是情绪一致性与记忆完整性是主要瓶颈。我们已经有影子判定流水
 * （state/emotion-semantic-shadow.jsonl），但一直缺一张人工可核的表——本脚本补这一格。
 *
 * 只读影子流水，不改任何状态；产物：
 *   · docs/情绪一致性抽检-R1-<日期>.md    人工打分表（评分列留空）
 *   · state/emotion-review-sample.json    本次抽到的样本原文（给汇总脚本与复核用）
 *
 * 抽样口径（可复现，不用随机数）：
 *   · 窗口从 2026-12-11 00:00 (+08) 起，与 scripts/emotion-phase2-gate.mjs 一致；
 *   · 优先抽「有真实文本」的行（纯 [图片]/[表情] 没有可判内容）；
 *   · 按说话人分层、按各自条数比例取整，保证不同人都有样本；
 *   · 同一说话人内按时间均匀取，不集中在一个时段。
 *
 * 用法：node scripts/emotion-review-sample.mjs [--count 20] [--out docs/xxx.md]
 */
import fs from 'node:fs';
import path from 'node:path';

// 窗口与判据脚本一致：2026-12-11 22:05 之后才是新判定（先判指向性 + expectation 只写预期）产出的行。
// 之前的行是旧判定（默认写「没往心里去」），拿来做抽检只会给旧毛病打高分。
const FIX_MS = Date.parse('2026-12-11T22:05:00+08:00');
const START_MS = FIX_MS;
const SHADOW = path.resolve('state/emotion-semantic-shadow.jsonl');
const SAMPLE_JSON = path.resolve('state/emotion-review-sample.json');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const COUNT = Math.max(4, Number(argOf('--count', '20')) || 20);
const OUT = path.resolve(argOf('--out', `docs/情绪一致性抽检-R1-${new Date().toISOString().slice(0, 10)}.md`));

const toMs = (v) => (typeof v === 'number' ? v : Date.parse(String(v || '')));
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => {
  const d = new Date(ms + 8 * 3600e3);
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
const cell = (v, max = 80) => String(v ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim().slice(0, max) || '—';

function readRows() {
  if (!fs.existsSync(SHADOW)) return [];
  return fs.readFileSync(SHADOW, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean)
    .filter((r) => Number.isFinite(toMs(r.at)) && toMs(r.at) >= START_MS);
}

const rows = readRows();
// 抽检看的是「影子那条临场判断像不像她」：没有 expectation 的 vet 行没有可判内容，
// 纯媒体行同理。优先级：有文本+有判断 > 有判断 > 全部（实在不够才降级）。
const hasText = (r) => String(r.text || '').trim() && !/^\[(图片|表情|视频|语音|文件|动画表情)\]$/.test(String(r.text || '').trim());
const hasJudge = (r) => String(r.expectation || '').trim();
const primary = rows.filter((r) => hasText(r) && hasJudge(r));
const withJudge = rows.filter(hasJudge);
const pool = primary.length >= COUNT ? primary : (withJudge.length >= COUNT ? withJudge : rows);

if (!pool.length) {
  console.log('没有可用样本：先确认 state/emotion-semantic-shadow.jsonl 里 12-11 之后有数据。');
  process.exit(1);
}
// 表里有人工打分，默认不覆盖；确实要重抽才加 --force（否则一次误跑就把人工活干没了）。
if (fs.existsSync(OUT) && !args.includes('--force')) {
  console.log(`抽检表已存在，拒绝覆盖：${OUT}\n要重新抽样请加 --force（会丢掉已填的人工分）。`);
  process.exit(1);
}

// 按说话人分层
const bySender = new Map();
for (const r of pool) {
  const s = String(r.sender || '未知');
  if (!bySender.has(s)) bySender.set(s, []);
  bySender.get(s).push(r);
}
for (const list of bySender.values()) list.sort((a, b) => toMs(a.at) - toMs(b.at));

const picked = [];
const senders = [...bySender.keys()].sort();
for (const s of senders) {
  const list = bySender.get(s);
  const take = Math.max(1, Math.round((COUNT * list.length) / pool.length));
  for (let i = 0; i < take; i += 1) {
    const idx = Math.min(list.length - 1, Math.round(((i + 0.5) * list.length) / take));
    picked.push(list[idx]);
  }
}
// 去重 + 按时间排序 + 截到 COUNT
// 2026-12-11：原来按 at|sender|text 去重，同一句话在一分钟内被两次判定（还有一条只有词表命中）
// 会各占一个名额——R1 20 条里就浪费了 2 条。改成同一人同一句话只留信息量最大的一条。
const rich = (r) => (String(r.deviation || '').length + String(r.expectation || '').length + (Array.isArray(r.events) ? r.events.length * 10 : 0));
const best = new Map();
for (const r of picked) {
  const k = `${r.sender}|${r.text}`;
  const cur = best.get(k);
  if (!cur || rich(r) > rich(cur)) best.set(k, r);
}
const items = [...best.values()]
  .sort((a, b) => toMs(a.at) - toMs(b.at))
  .slice(0, COUNT)
  .map((r, i) => ({
    id: pad(i + 1),
    at: toMs(r.at),
    time: clock(toMs(r.at)),
    sender: String(r.sender || '未知'),
    text: String(r.text || ''),
    mode: String(r.mode || ''),
    expectation: String(r.expectation || ''),
    deviation: String(r.deviation || ''),
    disagree: r.disagree === true,
    norm: String(r.norm || '')
  }));

fs.writeFileSync(SAMPLE_JSON, JSON.stringify({ generatedAt: new Date().toISOString(), windowStart: '2026-12-11T00:00:00+08:00', total: items.length, out: OUT, items }, null, 2));

const lines = [];
lines.push(`# 情绪一致性抽检 · R1（${new Date().toISOString().slice(0, 10)}）`);
lines.push('');
lines.push('> 用途：E5 · REMP 四维抽检。给「第二阶段切换独立判定」一个人工门槛，不再靠"感觉像不像"。');
lines.push('> 样本来自 `state/emotion-semantic-shadow.jsonl`（影子判定流水），本表由 `scripts/emotion-review-sample.mjs` 生成、');
lines.push('> 由 `scripts/emotion-review-score.mjs` 汇总。**四个评分列请按 1~5 分人工填**，空着视为未评。');
lines.push('');
lines.push('## 评分口径（REMP 四维）');
lines.push('');
lines.push('| 维度 | 1 分 | 3 分 | 5 分 |');
lines.push('|---|---|---|---|');
lines.push('| 人格 | 完全不像小鲸鱼 | 大体像，偶有出戏 | 一眼就是她 |');
lines.push('| 情绪 | 情绪与情境脱节/突兀 | 说得通，略平 | 情绪起落自然且贴合 |');
lines.push('| 记忆 | 引用了错误/编造的信息 | 没出错也没加分 | 引用准确且用得恰当 |');
lines.push('| 关系 | 对熟人/生人一视同仁或搞反 | 基本匹配 | 距离感拿捏准确 |');
lines.push('');
lines.push('「与判定一致」：影子的临场判断（预期→实际）与你的人工判断是否一致，填 `是` / `否`。');
lines.push('这一列决定 `state/emotion-phase2-review.json` 的一致率，是 `emotion-phase2-gate.mjs` 的人工门槛。');
lines.push('');
lines.push(`## 抽检表（${items.length} 条）`);
lines.push('');
lines.push('| # | 时间 | 说话人 | 对方原话 | 她的临场判断 | 人格 | 情绪 | 记忆 | 关系 | 与判定一致 |');
lines.push('|---|---|---|---|---|---|---|---|---|---|');
for (const it of items) {
  lines.push(`| ${it.id} | ${it.time} | ${cell(it.sender, 16)} | ${cell(it.text, 60)} | ${cell(`${it.expectation} → ${it.deviation}`, 120)} |  |  |  |  |  |`);
}
lines.push('');
lines.push('## 说明');
lines.push('');
lines.push('- 「她的临场判断」是影子按当时上下文给出的预期与实际偏差，不是她的真实回复；抽检看的是**这条判断本身像不像她**。');
lines.push('- 同一批样本原文在 `state/emotion-review-sample.json`，需要回看完整上下文时用它。');
lines.push('- 填完后运行 `node scripts/emotion-review-score.mjs`，会算四维均分与一致率，并写 `state/emotion-phase2-review.json`。');
lines.push('');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, lines.join('\n'));

console.log(`已抽 ${items.length} 条（窗口内 ${rows.length} 行，有临场判断 ${withJudge.length} 行）`);
console.log(`抽检表：${OUT}`);
console.log(`样本原文：${SAMPLE_JSON}`);
console.log(`说话人分布：${[...bySender.entries()].map(([s, l]) => `${s}(${items.filter((i) => i.sender === s).length}/${l.length})`).join(' ')}`);
