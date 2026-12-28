// 用量补账（2026-12-16）：把「注入之后她到底用没用上」从离线对话档里补出来。
//
// 为什么需要：judgeTurn 的正反馈（repeat）判据是「用户后话与注入 scene 的 bigram 重合」。
// 2026-12-12 把 scene 改写成「对方在…时」这类通用句式后，用户后话几乎不可能与它重合，
// repeat 恒为 0 → candidate 永远升不到 strategy（strategyRepeats=2）。4 条新候选
// 在 usage.jsonl 里 0 行，就是这么来的。
//
// 社区依据：
//   · MemUse（arXiv 2611.01718「Delivered, not used」）：只看命中率会骗人，必须逐条判
//     「这条被投喂的记忆有没有改变后续行为」，而且**用了不一定提到**（行为变了才算）。
//   · 本机 2026-12-15 的教训：任何命中率都必须带随机基线（BoR），否则量到的是库密度红利。
//
// 落地判据（两档，先字面后语义）：
//   · 字面：注入条 action 的实义 bigram 在她的回复里覆盖 ≥15% —— 2026-12-16 实测无效
//     （action 均 82 字 / 回复均 24 字，988 次里 917 次覆盖为 0），只作兜底。
//   · 语义（默认）：action 与她这条回复的余弦 ≥ minSem（0.55，2026-12-17 定版；
//     0.50 档 BoR 5.25 < 0.55 档 8.29，命中的是库密度红利，不得作为调参依据），
//     且必须同时高于随机 action 的相似度，才算「用上了」。
//
// 边界：只读对话档 + 注入账本 + policy；默认 dry 不写盘，--apply 才追加 usage 行。
// 不打印任何聊天原文，只打印计数与比例。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { bailianEmbed, cosine } from '../src/bailian-api.js';
import { writeFileAtomic } from '../src/atomic-write.js';

const args = process.argv.slice(2);
const argVal = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : dflt;
};
const STATE = argVal('--state', 'D:/qq-bridge/state');
const DAYS = Number(argVal('--days', 3));
const MAX_ROUNDS = Number(argVal('--max', 400));
const APPLY = args.includes('--apply');
const SEM = !args.includes('--literal');
const MIN_SEM = Number(argVal('--min', 0.55));
const WIN_MS = 120_000;
const MIN_COVER = 0.15;
const ECHO_SIM = 0.9;
const RAND_PER_ROUND = 3;
const SEED = Number(argVal('--seed', 20261216));

const expDir = path.join(STATE, 'experience');

// 低内存预检（2026-12-23 夜）：本机 15.8GB 物理内存，可用长期 0~2GB。补账要把
// .backfill-vecs.json（现 49MB / 2371 条向量）整份读进内存再批量 align，峰值几百 MB；
// 在内存已经见底的窗口里跑它，等于自己往换页里再加一把柴——那一小时里每轮注入都会被拖到几十秒
// （线上实测 seg.recall 183 秒、cpu 只 0.3 秒）。所以内存不够就先不跑：脚本本来就幂等、
// 只补最近 N 天，下一次定时再补得上，跳过不会丢数据。
// 阈值可用 USAGE_BACKFILL_MIN_FREE_MB 覆盖。默认 0 = 关（2026-12-24 改）：
// 补账是每 4 小时的固定任务（补 usage 读数，直接决定记忆线数据是否连续），
// 为了省内存让它自己跳过，等于拿「数据完整性」换「一时不卡」——不合算。
// 真要顶一下，显式传 USAGE_BACKFILL_MIN_FREE_MB=600。
const MIN_FREE_MB = Number(process.env.USAGE_BACKFILL_MIN_FREE_MB ?? 0);
const freeMbNow = Math.round((os.freemem() || 0) / 1048576);
if (Number.isFinite(MIN_FREE_MB) && MIN_FREE_MB > 0 && freeMbNow < MIN_FREE_MB) {
  // 审查 4d0a1f93 两条都修了：
  // ① 写盘走 writeFileAtomic（原来直接 writeFileSync 截断重写，中途被打断会留半截 JSON，
  //    下次读不出来就 prev=null，上一份补账状态整份丢）。
  // ② dry 模式（不带 --apply）是只读约定，不能因为"跳过"就写状态文件——只在 APPLY 时留痕。
  // 2026-12-25（建议 4d0a1f9 第 2 条）：跳过记录改写到独立的 backfill-skip.json。
  // 原来它往 backfill-last.json 里塞 at/skipped —— 那份文件的语义是「最近一次补账的读数」，
  // 面板（memory-upkeep 的 out.lastBackfill）直接读它显示对齐率；被跳过记录一盖，
  // 就成了「新时间 + 旧对齐率」，等于给面板喂了一口假数据。跳过一次算一次，写在自己的文件里。
  const skipPath = path.join(expDir, 'backfill-skip.json');
  if (APPLY) {
    await writeFileAtomic(skipPath, `${JSON.stringify({
      at: Date.now(),
      skipped: 'lowmem',
      freeMb: freeMbNow,
      minFreeMb: MIN_FREE_MB,
      note: `可用内存 ${freeMbNow}MB < ${MIN_FREE_MB}MB，本次不补账（幂等，下次定时仍会补）`,
    }, null, 2)}\n`, {});
  }
  console.log(`[补账] 跳过：可用内存 ${freeMbNow}MB < 阈值 ${MIN_FREE_MB}MB（USAGE_BACKFILL_MIN_FREE_MB 可调，0=关闭）${APPLY ? '，已留痕' : '，dry 模式不写盘'}`);
  process.exit(0);
}
const STOP = new Set(['用', '的', '了', '和', '与', '别', '就', '是', '在', '这', '那', '她', '他', '你', '我', '们', '个', '一', '不', '要', '会', '能', '很', '语气', '暗示', '一下', '继续', '可以', '如果', '然后']);

function bigrams(text) {
  const s = String(text || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
  const out = new Set();
  for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2));
  return out;
}
function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / a.size;
}
function interestingBigrams(action) {
  const out = new Set();
  for (const bg of bigrams(action)) if (!STOP.has(bg)) out.add(bg);
  return out;
}
// 固定种子 LCG：随机基线要可复现
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const injectPath = path.join(expDir, 'inject-stats.jsonl');
if (!fs.existsSync(injectPath)) { console.log('注入账本不存在：' + injectPath); process.exit(1); }
const injects = fs.readFileSync(injectPath, 'utf8').split('\n').filter(Boolean).map((l) => {
  try { return JSON.parse(l); } catch { return null; }
}).filter(Boolean).filter((r) => Array.isArray(r.expIds) && r.expIds.length && r.key && r.at);

const policy = JSON.parse(fs.readFileSync(path.join(expDir, 'policy.json'), 'utf8'));
const items = policy.items || [];
const byId = new Map(items.map((i) => [i.id, i]));
const actionPool = items.filter((i) => String(i.action || '').trim().length >= 4);

const chatDir = path.join(STATE, 'chat-days');
const dayFiles = fs.existsSync(chatDir)
  ? fs.readdirSync(chatDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-DAYS)
  : [];
const chats = [];
for (const f of dayFiles) {
  for (const l of fs.readFileSync(path.join(chatDir, f), 'utf8').split('\n').filter(Boolean)) {
    try { chats.push(JSON.parse(l)); } catch { /* 坏行跳过 */ }
  }
}

const usagePath = path.join(expDir, 'usage.jsonl');
const seen = new Set();
if (fs.existsSync(usagePath)) {
  for (const l of fs.readFileSync(usagePath, 'utf8').split('\n').filter(Boolean)) {
    try {
      const o = JSON.parse(l);
      if (o && Array.isArray(o.ids)) seen.add(`${o.at}|${o.ids.join(',')}`);
    } catch { /* 坏行跳过 */ }
  }
}

const SELF_WHO = new Set(['self', '白米饭味小鲸鱼']);
const chatByKey = new Map();
for (const r of chats) {
  if (!SELF_WHO.has(String(r.who)) || !r.key || !r.t) continue;
  const k = String(r.key);
  if (!chatByKey.has(k)) chatByKey.set(k, []);
  chatByKey.get(k).push(r);
}
for (const [, arr] of chatByKey) arr.sort((a, b) => a.t - b.t);

// ① 对齐（2026-12-16 改：120 秒单条 → credit window）
// MemUse（arXiv 2611.01718 §3.3）的 credit window：窗口从第一次注入起，到同一条被
// 重新注入（新 span 接管 credit）为止，窗口内发生的动作才算「被这条记忆 credit」；
// 原文实测「51.8% 的用上发生在第一个消费步之后」，只看紧接那一条回复必然漏掉一半。
const MAX_WIN_MS = 30 * 60 * 1000;
const MIN_WIN_MS = 60 * 1000;
const injByKey = new Map();
for (const inj of injects) {
  const k = String(inj.key);
  if (!injByKey.has(k)) injByKey.set(k, []);
  injByKey.get(k).push(inj);
}
for (const [, arr] of injByKey) arr.sort((a, b) => a.at - b.at);
const nextInjectAt = (inj) => {
  const arr = injByKey.get(String(inj.key)) || [];
  const i = arr.indexOf(inj);
  return (i >= 0 && i + 1 < arr.length) ? arr[i + 1].at : Infinity;
};

const rounds = [];
for (const inj of injects) {
  const winEnd = Math.min(inj.at + MAX_WIN_MS, Math.max(inj.at + MIN_WIN_MS, nextInjectAt(inj)));
  const replies = (chatByKey.get(String(inj.key)) || []).filter((r) => r.t >= inj.at && r.t <= winEnd);
  if (!replies.length) continue;
  const ids = inj.expIds.filter((id) => byId.get(id) && String(byId.get(id).action || '').length >= 4);
  if (!ids.length) continue;
  rounds.push({ inj, replies, ids });
}
const useRounds = rounds.slice(-MAX_ROUNDS);

const stat = { injectRows: injects.length, aligned: rounds.length, usedRounds: 0, silentRounds: 0, judged: 0, newRows: 0, semOk: 0, echoSkip: 0 };
const pending = [];
const idRepeat = {};

// ② 语义判定
if (SEM) {
  const texts = [];
  const replyIdx = new Map(); // round -> [{ ti, t, text }]：credit window 内她的多条发言
  const actIdx = new Map();
  const textDedup = new Map();
  for (const r of useRounds) {
    const list = [];
    for (const rep of r.replies) {
      const rt = String(rep.text || '').slice(0, 200);
      if (!rt.trim()) continue;
      let ti = textDedup.get(rt);
      if (ti === undefined) { ti = texts.length; texts.push(rt); textDedup.set(rt, ti); }
      list.push({ ti, t: rep.t, text: rt });
    }
    if (list.length) replyIdx.set(r, list);
    for (const id of r.ids) {
      const at = String(byId.get(id).action).slice(0, 160);
      if (!actIdx.has(id)) { actIdx.set(id, texts.length); texts.push(at); }
    }
  }
  // 随机基线池：库内随机 action 文本（固定抽样，每轮 3 条）
  const rnd = lcg(SEED);
  const randIds = [];
  for (let i = 0; i < RAND_PER_ROUND; i++) {
    const pick = actionPool[Math.floor(rnd() * actionPool.length)];
    if (pick) { if (!actIdx.has(pick.id)) { actIdx.set(pick.id, texts.length); texts.push(String(pick.action).slice(0, 160)); } randIds.push(pick.id); }
  }

  // 向量缓存：同一段文本不重复 embed（每天重跑补账时只花增量那点钱）
  const cachePath = path.join(expDir, '.backfill-vecs.json');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cachePath, 'utf8')) || {}; } catch { cache = {}; }
  const sha = (t) => crypto.createHash('sha1').update(t).digest('hex').slice(0, 16);
  const vecs = new Array(texts.length);
  const miss = [];
  texts.forEach((t, i) => {
    const k = sha(t);
    if (Array.isArray(cache[k]) && cache[k].length) vecs[i] = cache[k];
    else miss.push(i);
  });

  const batchSize = 10;
  let embedFailed = false;
  for (let i = 0; i < miss.length; i += batchSize) {
    const idxs = miss.slice(i, i + batchSize);
    const batch = idxs.map((n) => texts[n]);
    let out = null;
    try { out = await bailianEmbed({ input: batch, timeoutMs: 20000 }); } catch { out = null; }
    if (out && Array.isArray(out.vectors) && out.vectors.length === batch.length) {
      idxs.forEach((n, k) => { vecs[n] = out.vectors[k]; cache[sha(texts[n])] = out.vectors[k]; });
      continue;
    }
    // 整批失败就逐条重试：定位不到哪条脏数据，但能保住其余样本
    let got = 0;
    for (let k = 0; k < idxs.length; k++) {
      let one = null;
      try { one = await bailianEmbed({ input: [texts[idxs[k]]], timeoutMs: 12000 }); } catch { one = null; }
      if (one && one.vectors && one.vectors[0]) { vecs[idxs[k]] = one.vectors[0]; cache[sha(texts[idxs[k]])] = one.vectors[0]; got++; }
    }
    if (!got) { embedFailed = true; break; }
  }
  // 缓存落盘（限 4000 条，超了从头丢最老的键）
  try {
    const keys = Object.keys(cache);
    if (keys.length > 4000) { for (const k of keys.slice(0, keys.length - 4000)) delete cache[k]; }
    fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');
  } catch { /* 缓存写失败不影响补账 */ }
  if (embedFailed || vecs.filter(Boolean).length !== texts.length) {
    console.log(`语义通道部分失败（已得 ${vecs.filter(Boolean).length}/${texts.length} 条向量），未判定。`);
    process.exit(2);
  }


  const cosOf = (a, b) => cosine(a, b);
  const randIdx = randIds.map((id) => actIdx.get(id)).filter((i) => i !== undefined);

  // 一个阈值下的判定：obs 命中率 / 随机基线 / BoR / 待写行
  const judgeAt = (minSem) => {
    let obsHit = 0, obsAll = 0, randHit = 0, randAll = 0;
    let usedRounds = 0;
    const plan = [];
    const repeats = {};
    const latencies = [];
    // 同一轮里她可能连发几条：credit window 内任一条命中即算用上，并记首次命中延迟
    for (const r of useRounds) {
      const ris = replyIdx.get(r);
      if (!ris || !ris.length) continue;
      let best = 0;
      const used = [];
      for (const id of r.ids) {
        const ai = actIdx.get(id);
        if (ai === undefined) continue;
        obsAll++;
        let c = 0, cAt = null, cText = '';
        for (const e of ris) {
          const v = cosOf(vecs[e.ti], vecs[ai]);
          if (v > c) { c = v; cAt = e.t; cText = e.text; }
        }
        if (c >= minSem) obsHit++;
        if (c > best) best = c;
        // 回声过滤：她基本在复读这条 action 的原文时不算「用上」
        if (c >= minSem && overlap(bigrams(byId.get(id).action), bigrams(cText)) >= ECHO_SIM) continue;
        if (c >= minSem) used.push({ id, c, at: cAt });
      }
      for (const e of ris) {
        for (const ai of randIdx) {
          randAll++;
          if (cosOf(vecs[e.ti], vecs[ai]) >= minSem) randHit++;
        }
      }
      if (used.length) {
        usedRounds++;
        for (const u of used) repeats[u.id] = (repeats[u.id] || 0) + 1;
        const lats = used.map((u) => (u.at ? u.at - r.inj.at : 0)).sort((a, b) => a - b);
        if (lats.length) latencies.push(lats[0]);
        plan.push({ at: r.inj.at, key: r.inj.key, ids: used.map((u) => u.id), signal: 'repeat', strict: true, attribution: 'reply-semantic', sim: Number(Math.max(...used.map((u) => u.c)).toFixed(3)), reason: `reply-sem:${used.length}/${r.ids.length}/lat=${Math.round(lats[0] / 1000)}s` });
      } else {
        plan.push({ at: r.inj.at, key: r.inj.key, ids: r.ids, signal: 'silent', strict: false, attribution: 'none', sim: Number(best.toFixed(3)), reason: `reply-sem:0/best=${best.toFixed(2)}` });
      }
    }
    const pObs = obsAll ? obsHit / obsAll : 0;
    const pRand = randAll ? randHit / randAll : 0;
    const bor = pObs > 0 && pRand > 0 ? Math.log2(pObs / pRand) : (pObs > 0 ? 99 : 0);
    return { minSem, usedRounds, plan, repeats, latencies, obsHit, obsAll, randHit, randAll, pObs, pRand, bor };
  };

  // 阈值扫描：库密度红利最怕阈值太松（随便一条 action 都跟她的话像）
  const sweep = [MIN_SEM, 0.5, 0.55, 0.6, 0.65].filter((v, i, a) => a.indexOf(v) === i);
  console.log('阈值扫描（按 minSem 分档）：');
  for (const t of sweep) {
    const s = judgeAt(t);
    // 低于定版那一档要自己说明自己，不然半年后又有人拿它的"命中率高"去降阈值
    const note = t === MIN_SEM ? '  ← 定版' : (t < MIN_SEM ? '  ← 低于定版，量到的是库密度红利' : '');
    console.log(`  minSem=${t.toFixed(2)} · 用上 ${s.usedRounds}/${useRounds.length} 轮 · obs ${(s.pObs * 100).toFixed(1)}% · 随机 ${(s.pRand * 100).toFixed(1)}% · BoR ${s.bor.toFixed(2)}${note}`);
  }

  const chosen = judgeAt(MIN_SEM);
  stat.judged = chosen.obsAll;
  stat.usedRounds = chosen.usedRounds;
  stat.silentRounds = useRounds.length - chosen.usedRounds;
  Object.assign(idRepeat, chosen.repeats);
  for (const p of chosen.plan) {
    const sigKey = `${p.at}|${p.ids.join(',')}`;
    if (!seen.has(sigKey)) { pending.push(p); seen.add(sigKey); }
  }
  const pObs = chosen.pObs, pRand = chosen.pRand, bor = chosen.bor;
  const lats = chosen.latencies || [];
  const medLat = lats.length ? lats.slice().sort((a, b) => a - b)[Math.floor(lats.length / 2)] : null;
  const lateShare = lats.length ? lats.filter((x) => x > WIN_MS).length / lats.length : 0;

  console.log(`用量补账（${APPLY ? 'apply' : 'dry'} · 语义 · 阈值 ${MIN_SEM} · credit window）· 对话档 ${dayFiles.length} 天`);
  console.log(`注入轮 ${stat.injectRows} · 对齐 ${stat.aligned}（${stat.injectRows ? Math.round((stat.aligned / stat.injectRows) * 100) : 0}%）· 本轮判定 ${useRounds.length} 轮 / 逐条 ${stat.judged} 次`);
  console.log(`判「用上了」 ${stat.usedRounds} 轮 · 判 silent ${stat.silentRounds} 轮 · 回声跳过 ${stat.echoSkip} · 待写 ${pending.length} 行`);
  console.log(`语义：obs 命中 ${(pObs * 100).toFixed(1)}%（${chosen.obsHit}/${chosen.obsAll}）· 随机基线 ${(pRand * 100).toFixed(1)}%（${chosen.randHit}/${chosen.randAll}）· BoR ${bor.toFixed(2)} bit`);
  if (medLat != null) console.log(`首次用上延迟：中位 ${Math.round(medLat / 1000)}s · 超过 2 分钟的占 ${(lateShare * 100).toFixed(0)}%（MemUse 实测 51.8%，只用 120s 窗口会漏掉这部分）`);
  const topUsed = Object.entries(idRepeat).sort((a, b) => b[1] - a[1]).slice(0, 8);
  console.log('被用上的条目 top：' + (topUsed.length ? topUsed.map(([id, n]) => `${id.slice(0, 6)}×${n}`).join(' ') : '无'));
  const cand = items.filter((i) => i.layer === 'candidate');
  console.log(`候选层 ${cand.length} 条被记正：` + (cand.map((c) => `${c.id.slice(0, 6)}×${idRepeat[c.id] || 0}`).join(' ') || '无'));
  stat.newRows = pending.length;
  // 落一份读数给面板（2026-12-17）：对齐率只有补账算得出（要 inject-stats 与对话档配对），
  // 面板重算必然跑偏，所以这里落盘、memory-upkeep 只读。
  try {
    fs.writeFileSync(path.join(expDir, 'backfill-last.json'), JSON.stringify({
      at: Date.now(), apply: APPLY, days: dayFiles.length, minSem: MIN_SEM,
      injectRows: stat.injectRows, aligned: stat.aligned,
      alignPct: stat.injectRows ? Math.round((stat.aligned / stat.injectRows) * 100) : 0,
      usedRounds: stat.usedRounds, bor: Math.round(bor * 100) / 100,
      pObsPct: Math.round(pObs * 1000) / 10, pRandPct: Math.round(pRand * 1000) / 10,
      medLatS: medLat == null ? null : Math.round(medLat / 1000),
      latePct: Math.round(lateShare * 100), newRows: pending.length,
    }), 'utf8');
  } catch {}
} else {
  // ③ 字面兜底（2026-12-16 实测无效，保留作对照）
  const rb = (t) => bigrams(t);
  for (const r of useRounds) {
    const replyB = rb(r.reply.text);
    const hitIds = [];
    for (const id of r.ids) {
      stat.judged++;
      const it = byId.get(id);
      const keyB = interestingBigrams(it.action);
      if (!keyB.size) continue;
      const cover = overlap(keyB, replyB);
      const echo = overlap(bigrams(it.action), replyB);
      if (cover >= MIN_COVER && echo < ECHO_SIM) hitIds.push(id);
    }
    const sigKey = `${r.inj.at}|${r.inj.expIds.join(',')}`;
    if (hitIds.length) { stat.usedRounds++; if (!seen.has(sigKey)) { pending.push({ at: r.inj.at, key: r.inj.key, ids: hitIds, signal: 'repeat', strict: true, attribution: 'reply-cover', sim: 0, reason: `reply-cover:${hitIds.length}/${r.ids.length}` }); seen.add(sigKey); } }
    else { stat.silentRounds++; if (!seen.has(sigKey)) { pending.push({ at: r.inj.at, key: r.inj.key, ids: r.ids, signal: 'silent', strict: false, attribution: 'none', sim: 0, reason: 'reply-cover:0' }); seen.add(sigKey); } }
  }
  console.log(`用量补账（${APPLY ? 'apply' : 'dry'} · 字面兜底）· 对齐 ${stat.aligned} · 逐条 ${stat.judged} · 判用上 ${stat.usedRounds} 轮 · 待写 ${pending.length} 行`);
  stat.newRows = pending.length;
}

if (APPLY && pending.length) {
  const withSilent = args.includes('--with-silent');
  const rows = withSilent ? pending : pending.filter((o) => o.signal === 'repeat');
  if (!rows.length) {
    console.log('没有可写的正反馈行。');
  } else {
    const lines = rows.map((o) => JSON.stringify({ ...o, injectedAt: o.at, writtenAt: Date.now(), by: 'usage-backfill' }));
    fs.appendFileSync(usagePath, lines.join('\n') + '\n', 'utf8');
    console.log(`已追加 ${lines.length} 行到 usage.jsonl（repeat ${rows.filter((o) => o.signal === 'repeat').length} / silent ${rows.filter((o) => o.signal === 'silent').length}）`);
  }
} else if (!APPLY) {
  console.log('dry：未写盘。确认判据（尤其 BoR）后加 --apply。');
}
