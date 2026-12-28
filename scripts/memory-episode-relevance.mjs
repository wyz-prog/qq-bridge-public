#!/usr/bin/env node
/**
 * episode 命中「有没有被用上」（下游信号版，2026-12-18）
 *
 * 为什么不用 AUC：试着拿经验库 scene 当正例、库内随机句当负例算 AUC，量出来 0.114 ~ 0.178，
 * 方向还是反的。查下来是两类混杂压着——①正例是概括句、负例是原句，跟库里原句的天然距离
 * 本来就不一样；②负例就出自库里，自命中先占满（剔掉同段与同句后负例分数仍更高）。
 * 也就是说「原句检索准不准」在没有相关性标注时，离线影子这套指标测不出来，硬调只会自欺。
 *
 * 改测下游信号：影子开了以后每轮都记了命中的那一句（inject-stats.epShadow = {id,score,sentence}）。
 * 那就回头看她当轮/窗口内的回复有没有真的把这句话的说法用上——用了，说明命中的是相关句；
 * 没用，说明是撞上的。用她自己的话来当弱标签，不用人工标。
 *
 * 对照：同一批时刻，从库里抽同样长度的随机句，看她那段时间的回复是否同样"复述"了它。
 * 两者之差（复述率之比取 log2）才是这套检索的真实选择性。
 *
 * 用法：node scripts/memory-episode-relevance.mjs [--days=3] [--win=1800] [--json]
 * 只读，不写盘、不注入。
 */
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const STATE = path.join(ROOT, 'state');
const EXP = path.join(STATE, 'experience');
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const DAYS = Math.max(1, Number(flag('days', 3)) || 3);
const WIN_MS = Math.max(60, Number(flag('win', 1800)) || 1800) * 1000;
const MIN_SENT = 8;   // 太短的句子重叠全是口水，不参与
const MIN_OVERLAP = 3; // 至少共享 3 个 bigram 才算"复述"
const SELF_WHO = new Set(['self', '白米饭味小鲸鱼']);

const bigrams = (s) => {
  const t = String(s || '').replace(/\s+/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2));
  return out;
};
/** 回复里出现该句说法的程度：共享 bigram 数 / 句子的 bigram 数（只认短句那侧的覆盖）。 */
function coverOf(sent, reply) {
  const a = bigrams(sent);
  const b = bigrams(reply);
  if (!a.size || !b.size) return { ratio: 0, shared: 0 };
  let shared = 0;
  for (const x of a) if (b.has(x)) shared += 1;
  return { ratio: shared / a.size, shared };
}

// ① 读影子命中记录（带时刻）
const injects = [];
try {
  for (const l of fs.readFileSync(path.join(EXP, 'inject-stats.jsonl'), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let j = null;
    try { j = JSON.parse(l); } catch { continue; }
    if (!j.epShadow || !j.epShadow.sentence) continue;
    injects.push({ at: Number(j.at) || 0, key: String(j.key || ''), sentence: String(j.epShadow.sentence), score: Number(j.epShadow.score) || 0 });
  }
} catch (e) {
  console.log(`读不到 inject-stats：${e.message}`);
  process.exit(1);
}

// ② 读对话档里她的话
const chatDir = path.join(STATE, 'chat-days');
const dayFiles = fs.existsSync(chatDir)
  ? fs.readdirSync(chatDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-DAYS)
  : [];
const hers = new Map(); // key -> [{t, text}]
for (const f of dayFiles) {
  for (const l of fs.readFileSync(path.join(chatDir, f), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let r = null;
    try { r = JSON.parse(l); } catch { continue; }
    if (!SELF_WHO.has(String(r.who)) || !r.key || !r.t) continue;
    const k = String(r.key);
    if (!hers.has(k)) hers.set(k, []);
    hers.get(k).push({ t: Number(r.t), text: String(r.text || '') });
  }
}
for (const [, arr] of hers) arr.sort((a, b) => a.t - b.t);

const fileSpan = dayFiles.length ? [dayFiles[0], dayFiles[dayFiles.length - 1]] : ['-', '-'];

/** 窗口内她的所有发言里，与这句话最像的那条。 */
function bestCover(rec) {
  const arr = hers.get(rec.key) || [];
  let best = { ratio: 0, shared: 0 };
  for (const r of arr) {
    if (r.t < rec.at || r.t > rec.at + WIN_MS) continue;
    const c = coverOf(rec.sentence, r.text);
    if (c.shared > best.shared || (c.shared === best.shared && c.ratio > best.ratio)) best = c;
  }
  return best;
}

// ③ 正样本：窗口内有她说话的影子命中
const hitRows = injects
  .filter((x) => String(x.sentence).length >= MIN_SENT)
  .filter((x) => (hers.get(x.key) || []).some((r) => r.t >= x.at && r.t <= x.at + WIN_MS));

const pos = hitRows.map((x) => ({ ...x, ...bestCover(x) })).map((x) => ({ ...x, used: x.shared >= MIN_OVERLAP }));

// ④ 对照：同一批时刻，换一句随机原句（长度接近），看她会不会也"用上"
const libSent = [];
try {
  for (const l of fs.readFileSync(path.join(EXP, 'episodes.jsonl'), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let r = null;
    try { r = JSON.parse(l); } catch { continue; }
    for (const s of r.sentences || []) {
      const t = String(s).trim();
      if (t.length >= MIN_SENT) libSent.push(t);
    }
  }
} catch { /* 库读不到就只报正样本 */ }

let lcg = 20261218 % 2147483648;
const rand01 = () => { lcg = (lcg * 1103515245 + 12345) % 2147483648; return lcg / 2147483648; };
const ctrl = [];
if (libSent.length) {
  for (const x of pos) {
    const len = String(x.sentence).length;
    let pick = null;
    for (let i = 0; i < 30; i += 1) {
      const c = libSent[Math.floor(rand01() * libSent.length)];
      if (c && Math.abs(c.length - len) <= Math.max(4, len * 0.4)) { pick = c; break; }
    }
    if (!pick) continue;
    const c = bestCover({ ...x, sentence: pick });
    ctrl.push({ ...x, sentence: pick, ...c, used: c.shared >= MIN_OVERLAP });
  }
}

const rate = (arr) => (arr.length ? arr.filter((x) => x.used).length / arr.length : 0);
const pPos = rate(pos);
const pCtrl = rate(ctrl);
const bor = pPos > 0 && pCtrl > 0 ? Math.log2(pPos / pCtrl) : null;
const medShared = (arr) => {
  const s = arr.map((x) => x.shared).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

const out = {
  window: fileSpan.join('~'),
  shadowRows: injects.length,
  judged: pos.length,
  used: pos.filter((x) => x.used).length,
  usedRate: Number((pPos * 100).toFixed(1)),
  ctrlRows: ctrl.length,
  ctrlUsed: ctrl.filter((x) => x.used).length,
  ctrlUsedRate: Number((pCtrl * 100).toFixed(1)),
  bor: bor === null ? null : Number(bor.toFixed(2)),
  posMedianShared: medShared(pos),
  ctrlMedianShared: medShared(ctrl),
};

if (argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`episode 命中被用上：判 ${out.judged} 轮（影子 ${out.shadowRows} 行中窗口内有她发言的）· 复述 ${out.used}（${out.usedRate}%）· 共享 bigram 中位 ${out.posMedianShared}`);
  console.log(`对照（同时刻换成库内随机句）：${out.ctrlRows} 轮 · 复述 ${out.ctrlUsed}（${out.ctrlUsedRate}%）· 中位 ${out.ctrlMedianShared}`);
  console.log(`选择性 BoR ${out.bor === null ? '—（分母为 0）' : `${out.bor} bit`}${out.bor !== null && out.bor >= 0.5 ? ' ← 命中句确实比随机句更容易被她用上' : ' ← 差距不足，命中主要靠库密度'}`);
  console.log(`窗口 ${out.window} · 判据：共享 ≥${MIN_OVERLAP} 个 bigram 才算复述 · 句长 ≥${MIN_SENT} 字`);
}
