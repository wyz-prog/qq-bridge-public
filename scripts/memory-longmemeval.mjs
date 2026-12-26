#!/usr/bin/env node
// 公开基准 · LongMemEval evidence-level 检索保真（2026-12-13，ADR-0058 草稿）
//
// 为什么加这个脚本：2026-12-13 用社区资料复核时发现两件事——
//   1. 社区的公开分已经集中到 LongMemEval（500 题多会话）与 BEAM（10M token）上，
//      Hindsight 2026-08 的对比文直接说"LongMemEval 上多数严肃系统都在 90 分档"；
//      我们只有更短更旧的 LoCoMo，没有 LongMemEval 的数。
//   2. arXiv 2606.24775 指出现有基准只量端到端成功，不隔离"evidence-level 检索保真"。
//      这条恰好是最便宜就能补的：只 embed 不生成、不调裁判——
//      量的问题是"每题的证据会话，有没有被检索链路捞进 top-k"。
//
// 口径（写清楚，避免对外比时被人抓）：
//   · 候选池 = 该题 oracle 版 3 个会话的全部对话轮（LongMemEval-s 版会带干扰会话，
//     以后要对外报数必须换 s 版，本脚本 --data= 可切）；
//   · 每条候选的文本 = "[日期] 角色: 原文"，喂进 experience 检索引的 scene 槽；
//   · 检索走桥接现役链路 semanticRecall（字面 + 语义加权 + 去冗余），不额外调参；
//   · 指标是"证据轮命中"，不是答对率；端到端要另跑生成+裁判（见脚本尾注释）。
//
// 用法：
//   node scripts/memory-longmemeval.mjs --dry                 # 只统计规模与预估 token
//   node scripts/memory-longmemeval.mjs --sample=30 --k=10    # 真跑（会调 embedding 接口）
//   --data=<path>  --offset=<n>  --sample=<n>  --k=<n>
import fs from 'node:fs';
import path from 'node:path';
import { syncItemVectors, semanticRecall, SEMANTIC_DEFAULTS } from '../src/experience/experience-semantic.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { bailianChat } from '../src/bailian-api.js';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const arg = (name, dflt) => {
  const p = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return p ? p.slice(name.length + 3) : dflt;
};
const hasFlag = (name) => process.argv.slice(2).includes(`--${name}`);
// --preset=final（2026-12-14）：把对外口径固定成一条命令，不再手拼 flag。
// final = 定稿提示（--cot --spoken）+ 端到端判卷（--qa）+ k=10 + s 版数据；
// 其他开关（--extract/--grouped/--countmode/--blockcount）一律不带，避免复跑口径漂移。
const PRESET = arg('preset', '');
const FINAL = PRESET === 'final';
const DATA = path.resolve(arg('data', FINAL ? path.join(ROOT, 'tmp', 'bench', 'longmemeval_s.json') : path.join(ROOT, 'tmp', 'bench', 'longmemeval_oracle.json')));
const SAMPLE = Math.max(1, Number(arg('sample', 30)));
const OFFSET = Math.max(0, Number(arg('offset', 0)));
const K = Math.max(1, Number(arg('k', 10)));
const DRY = hasFlag('dry');
// --qa：端到端（召回 → 生成 → 裁判）。默认只量检索，不花钱。
const QA = hasFlag('qa') || FINAL;
// --extract：抽取式写入（模拟 mem0 的抽取层）。每题先把会话压成事实句再进池，
// 结果缓存在 tmp/lme-work/<id>/facts.json，重跑同一题不再花钱。这是"最小抽取通道"的实验。
const EXTRACT = hasFlag('extract');
// --grouped：按会话成组注入（2026-12-13 晚实验）。k=5 的槽位被同族句占满，multi-session
// 每题只覆盖 1/4 证据会话——先多取候选，再轮转取"每个会话先给 1 句"，保证跨会话覆盖。
const GROUPED = hasFlag('grouped');
// --cot：先逐条列举证据、再给答案（2026-12-13 晚实验）。失败集中在计数漏数、日期自算错、
// 偏好题答"不知道"三类，都是生成侧推理问题；覆盖已到 89% 仍只答对 1 题，改提示而非改召回。
const COT = hasFlag('cot') || FINAL;
// --silent：分步只在心里做、不输出过程（线上聊天的等价形态），maxTokens 回到 200
const SILENT = hasFlag('silent');
// --spoken：口语化分步（线上聊天的真实形态），可以边数边说，不用"答案："答题格式
const SPOKEN = hasFlag('spoken') || FINAL;
// --countmode：计数/求和类问题走"穷举召回"（社区共识：计数是穷举任务，排序式 top-k 天生不够）。
// 检测到计数问句就把召回放大到 30 条并全部注入，不做"只取前 K 条"的排序截断。
const COUNTMODE = hasFlag('countmode');
// --blockcount：按会话分解计数（Compass v0.9 / MIT，multi-session +8pts 的做法：
// "decompose into per-session sub-counts before aggregating"）。把"总共几个"
// 拆成每个会话单独回答"这里几个"，再做整数加法——加法不靠模型推理。
const BLOCKCOUNT = hasFlag('blockcount');
const TYPE_FILTER = arg('type', '');
const isCountQuestion = (t) => /几(次|个|样|位|件|种|回)|多少(次|个|样|位|件|种|回)?|how many|how often|how long/i.test(String(t || ''));
// 穷举模式的词条抽取：去掉疑问词/虚词后取实词。英文按词，中文按 2-4 字片段并剔疑问词。
const EN_STOP = new Set(['how', 'many', 'much', 'times', 'time', 'often', 'long', 'did', 'do', 'does', 'you', 'your', 'i', 'my', 'me', 'we', 'what', 'which', 'when', 'where', 'who', 'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had', 'this', 'that', 'these', 'those', 'there', 'it', 'its', 'from', 'with', 'about', 'after', 'before', 'so', 'if', 'can', 'could', 'would', 'should']);
const ZH_STOP = /^(几次|几个|几样|几位|几件|几种|多少|什么|哪个|哪些|哪个|时候|多久|怎么|怎样|是否|有没有)$/;
function keyTerms(question) {
  const q = String(question || '');
  const en = (q.match(/[A-Za-z][A-Za-z'-]{2,}/g) || []).filter((w) => !EN_STOP.has(w.toLowerCase()));
  const zh = (q.match(/[\u4e00-\u9fa5]{2,4}/g) || []).filter((w) => !ZH_STOP.test(w));
  return [...new Set([...en, ...zh])].slice(0, 8);
}
// 计数题先抓"数什么"：how many <X> did / 几个 <X>。抓不到再退回泛词条——
// 第一版直接拿全句实词，命中的 430 条里全是 need/pick/return 这类动词噪声，等于没穷举。
function countEntity(question) {
  const q = String(question || '');
  const en = q.match(/how many\s+(?:different\s+|total\s+|other\s+|new\s+)?(.+?)\s*(?:did|do|does|have|has|had|was|were|are|is|will|would|,|\.|\?|$)/i);
  if (en && en[1]) return en[1].trim();
  const zh = q.match(/(?:几|多少)(?:次|个|样|种|位|件|回)?\s*([\u4e00-\u9fa5]{2,8})/);
  return zh && zh[1] ? zh[1].trim() : '';
}
function countTerms(question) {
  const ent = countEntity(question);
  if (!ent) return keyTerms(question);
  const words = ent.split(/\s+/)
    .map((w) => w.replace(/^[^A-Za-z\u4e00-\u9fa5]+|[^A-Za-z\u4e00-\u9fa5]+$/g, ''))
    .filter((w) => w && !EN_STOP.has(w.toLowerCase()) && !/^(different|total|other|new|items?|things?)$/i.test(w));
  return words.length ? [...new Set(words)].slice(0, 4) : keyTerms(question);
}
const CTX_LIMIT = COT ? 8000 : 5000;
// --cot 输出可能带列举过程，只取最后"答案："之后的部分交给裁判
function extractAnswer(text) {
  const s = String(text || '').trim();
  if (!s) return s;
  const m = [...s.matchAll(/答案[:：]\s*(.+)$/gm)].pop();
  return m ? m[1].trim() : s;
}
const EXTRACT_MODEL = arg('extract-model', 'qwen-flash');
const CHAT_MODEL = arg('chat-model', 'qwen-flash');
const JUDGE_MODEL = arg('judge-model', 'qwen-flash');
const WORK = path.join(ROOT, 'tmp', 'lme-work');

function loadQuestions() {
  if (!fs.existsSync(DATA)) {
    console.error(`找不到数据：${DATA}\n先下载：curl -sL -o tmp/bench/longmemeval_oracle.json https://hf-mirror.com/datasets/xiaowu0162/longmemeval/resolve/main/longmemeval_oracle`);
    process.exit(3);
  }
  const all = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  // 数据集是按题型分块排的（前 30 题全是 temporal-reasoning），简单切片等于只测一类。
  // 分层抽样：每种题型平均分名额，余数从前往后补。
  const types = [...new Set(all.map((q) => q.question_type))];
  const per = Math.floor(SAMPLE / types.length);
  let extra = SAMPLE - per * types.length;
  const picked = [];
  for (const t of types) {
    const take = per + (extra > 0 ? 1 : 0);
    if (extra > 0) extra -= 1;
    picked.push(...all.filter((q) => q.question_type === t).slice(OFFSET, OFFSET + take));
  }
  return picked.slice(0, SAMPLE);
}

// 每题一个临时 stateDir：向量落盘可复用，重跑同一题不再花钱
//
// 切句而不是整轮入池（2026-12-13 踩的坑）：第一版把 400 字的整轮当一条 scene，
// 30 题 hit@10 全 0——因为这套检索的 scene 槽本来是给"一句短策略"设计的，
// 长文本把 bigram 相似度稀释到过不了 minSim 闸。改成句子级切分（社区常见的 chunking），
// 一条子句 = 一条候选，日期前缀保留（LongMemEval 的 temporal 题要靠它）。
function splitSentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+|(?<=[。！？])/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
}

// "2023/04/10 (Mon) 17:50" → 毫秒时间戳。解析不了就给 1（"很久以前存在"，只为过 liveAt 闸）。
// 为什么要真时间：knowledge-update 类题考的就是"同一事实有新旧两版，要拿最新的"，
// 所有条目 createdAt 都给 1 等于把双时态关掉，这类题注定答错。
function tsOf(dateStr) {
  const m = /(\d{4})\/(\d{2})\/(\d{2}).*?(\d{2}):(\d{2})/.exec(String(dateStr || ''));
  if (!m) return 1;
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`);
  return Number.isFinite(t) ? t : 1;
}

// ── 抽取式写入（2026-12-13 实验）────────────────────────────────────
// 为什么试：30 题对照里 k=5→10 准确率 33%→17%，差额全被噪声吃掉。mem0 的做法是
// 先把轮次压成事实句、再按事实检索，每轮注入 ~6.9K token 但信噪比高。我们缺这一层。
// 做法：每 6 个会话一次 chat 调用，只抽"值得长期记住的事实"，解析 JSON；解析失败那批
// 退回原文按轮切（不静默丢数据，宁可脏也不缺）。结果按题缓存，重跑不重复花钱。
async function extractFacts(q) {
  const extDir = path.join(WORK, `${q.question_id}-ext`);
  fs.mkdirSync(extDir, { recursive: true });
  const cachePath = path.join(extDir, 'facts.json');
  try { return JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch { /* 没缓存就抽 */ }
  const sess = q.haystack_sessions.map((turns, si) => ({
    si,
    date: q.haystack_dates?.[si] || '',
    sid: q.haystack_session_ids?.[si] || `s${si}`,
    turns
  }));
  const out = [];
  const B = 6;
  for (let i = 0; i < sess.length; i += B) {
    const group = sess.slice(i, i + B);
    const body = group.map((g, gi) => `会话${gi + 1}（${g.date}）：\n${g.turns.map((t) => `${t.role}: ${String(t.content || '').replace(/\s+/g, ' ')}`).join('\n')}`).join('\n\n');
    const r = await bailianChat({
      model: EXTRACT_MODEL,
      system: '你是记忆压缩器。从对话里只抽"值得长期记住的事实"：用户是谁、做过什么、偏好什么、有什么计划、关键数字与时间点。寒暄、语气词、重复提问不要。每条一句话，自带关键名词和数字，不要用"他/它/那个"这类代词。',
      prompt: `下面 ${group.length} 段对话有编号。只输出 JSON 数组，不要解释、不要 markdown：\n[{"s":编号,"fact":"一句话事实"}]\n\n${body}`,
      maxTokens: 1500
    });
    let arr = [];
    try {
      const m = /\[[\s\S]*\]/.exec(r?.text || '');
      arr = m ? JSON.parse(m[0]) : [];
    } catch { arr = []; }
    if (!Array.isArray(arr) || !arr.length) {
      // 降级：这批按原文轮次入池，别让"抽取失败"变成"数据消失"
      for (const g of group) g.turns.forEach((t, ti) => out.push({ fact: `${t.role}: ${String(t.content || '').replace(/\s+/g, ' ').slice(0, 200)}`, date: g.date, sid: g.sid, si: g.si, ti }));
      continue;
    }
    for (const f of arr) {
      const g = group[Number(f.s) - 1];
      if (!g || !f || !f.fact) continue;
      out.push({ fact: String(f.fact).slice(0, 240), date: g.date, sid: g.sid, si: g.si, ti: null });
    }
  }
  fs.writeFileSync(cachePath, JSON.stringify(out));
  return out;
}

// ── 计数题两段压缩（2026-12-13 晚）────────────────────────────────
// 全扫能把 181 条命中找齐，但 8000 字注入预算只装得下几十条，模型就答"只有 1 个"。
// 社区（REM Labs 94.6%）的解法是"召回优先管线"：先把命中的同类对象列成名单，再数名单。
// map 段：每批 25 条命中 → 只抽"不同的对象名"，不计数不判断；reduce 段按名字去重合并。
async function collectCountEntities(hitItems, terms, batch = 25) {
  const out = [];
  for (let i = 0; i < hitItems.length; i += batch) {
    const part = hitItems.slice(i, i + batch);
    const body = part.map((x, j) => `${j + 1}. ${String(x.it.scene || '').replace(/\s+/g, ' ').slice(0, 120)}`).join('\n');
    const r = await bailianChat({
      model: EXTRACT_MODEL,
      system: `你是实体清单器。从下面记忆句子里找出属于「${terms.join(' / ')}」的具体不同对象的名字（例如具体店名、型号、项目名、地点名）。同一对象只报一次，保留原句里的写法；不要计数、不要解释、不要下结论。只输出 JSON 数组：[{"s":句子编号,"name":"对象名"}]，没有就输出 []。`,
      prompt: body,
      maxTokens: Math.min(900, 40 + batch * 12)
    });
    let arr = [];
    try {
      const m = /\[[\s\S]*\]/.exec(r?.text || '');
      arr = m ? JSON.parse(m[0]) : [];
    } catch { arr = []; }
    if (!Array.isArray(arr)) continue;
    for (const a of arr) {
      const name = String((a && a.name) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!name) continue;
      const idx = Math.max(0, Math.min(part.length - 1, Number(a.s) - 1));
      out.push({ name, evidence: String(part[idx]?.it?.scene || '').replace(/\s+/g, ' ').slice(0, 150) });
    }
  }
  // reduce：规范化名字去重（去冠词/标点/复数尾），保留首次出现的写法
  const seen = new Set();
  const ded = [];
  for (const e of out) {
    const k = e.name.toLowerCase().replace(/^(the|a|an)\s+/, '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/e?s$/, '').trim();
    if (k.length < 2 || seen.has(k)) continue;
    seen.add(k);
    ded.push(e);
  }
  return ded;
}

// ── 按会话分解计数（2026-12-13 夜，--blockcount）────────────────────
// 社区实证（Compass v0.9，MIT）：multi-session 题"5 个以上会话平铺注入时模型必数错"，
// 解法是让模型先逐会话给"这段里几个"，再把这些数字相加——加法是确定性运算，
// 不依赖模型整体扫一遍再数。与 v4（抽名单）的差别：map 段输出数字不是名字，
// reduce 段是求和不是再数一遍。
async function blockCount(list, question, maxSessions = 15) {
  const buckets = new Map();
  for (const x of list) {
    const it = x?.it || x;
    const si = it?.lmeSessIdx;
    if (si == null) continue;
    const line = String(it?.scene || '').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (!buckets.has(si)) buckets.set(si, []);
    buckets.get(si).push(line);
  }
  const sess = [...buckets.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, maxSessions);
  let total = 0;
  const parts = [];
  for (const [si, lines] of sess) {
    const body = lines.slice(0, 12).join('\n').slice(0, 1100);
    const r = await bailianChat({
      model: CHAT_MODEL,
      system: '你在做分块计数。只针对给出的这一段对话回答：其中一共涉及几个不同的相关对象/事件次数？同一件事的不同说法按 1 个算；这段里没有相关内容就答 0。只输出一个阿拉伯数字，不要别的字。',
      prompt: `问题：${question}\n\n这一段对话：\n${body}`,
      maxTokens: 8
    });
    const m = String(r?.text || '').match(/\d+/);
    const n = m ? Number.parseInt(m[0], 10) : 0;
    parts.push(`s${si}=${n}`);
    total += Number.isFinite(n) ? n : 0;
  }
  console.log(`      [block] ${sess.length} 个会话 → ${parts.join(' ')} ｜合计 ${total}`);
  return total;
}

function buildStore(q, facts = null) {
  // 抽取模式用独立目录：同一题目录被 facts 版 policy 覆盖后，原句版的向量缓存
  // 会因为 hash 对不上全部重算——2026-12-13 实测 30 题从 8 秒变 5 分钟，就是这个。
  const dir = path.join(WORK, facts ? `${q.question_id}-ext` : q.question_id);
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  const ev = new Set(q.answer_session_ids || []);
  const items = [];
  if (facts && facts.length) {
    // 抽取模式：一条事实 = 一条候选，来源会话仍记录，用于 evidence 判定
    facts.forEach((f, k) => {
      items.push({
        id: `${f.sid}#f${k}`,
        scene: `[${f.date}] ${f.fact}`,
        action: '',
        layer: 'candidate',
        conf: 0.6,
        hitCount: 1,
        source: 'self',
        createdAt: tsOf(f.date),
        tags: ['lme'],
        lmeSession: f.sid,
        lmeSessIdx: f.si,
        lmeTurnIdx: f.ti,
        lmeEvidence: ev.has(f.sid) ? 1 : 0
      });
    });
  } else q.haystack_sessions.forEach((turns, sIdx) => {
    const sid = q.haystack_session_ids?.[sIdx] || `s${sIdx}`;
    const date = q.haystack_dates?.[sIdx] || '';
    turns.forEach((t, i) => {
      const chunks = splitSentences(t.content);
      const list = chunks.length ? chunks : [String(t.content || '').slice(0, 200)];
      list.forEach((c, j) => {
        items.push({
          id: `${sid}#${i}.${j}`,
          scene: `[${date}] ${t.role}: ${c.slice(0, 240)}`,
          action: '',
          // 层不能写 observe：召回明确跳过 observe（那是只攒证据的草稿层，不进提示词）。
          // 第一版就是栽在这——30 题一条都捞不出来，误以为是相似度闸门太严。
          layer: 'candidate',
          conf: 0.6,
          hitCount: 1,
          source: 'self',
          // 双时态判据 liveAt 要求"知道它从什么时候开始存在"，缺 createdAt 的对象一律不念
          // （不是"从 1970 年算数"，是"不知道它算什么"）。这是第二个坑：光改层还不够。
          // 用会话真实日期而不是常数 1——knowledge-update 题要靠它区分新旧事实。
          createdAt: tsOf(date),
          tags: ['lme'],
          lmeSession: sid,
          lmeSessIdx: sIdx,
          lmeTurnIdx: i,
          lmeEvidence: ev.has(sid) ? 1 : 0
        });
      });
    });
  });
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ items }, null, 0));
  return { dir, items, evSessions: ev };
}

function shape(list) {
  // recallExperiences 的返回结构在不同版本换过（{it,score} / {id,...}），这里容错取 id 与 session
  return list.map((x) => {
    const it = x?.it || x;
    return { id: it?.id || x?.id || '', session: it?.lmeSession || '', evidence: Number(it?.lmeEvidence || 0) };
  });
}

// 轮转取会话：先每会话一句（取各自最高分），再第二轮每会话第二句。
// 目的不是提高单句质量，是保证"多个会话都有代表"——multi-session 题的答案常在别的会话里。
function groupBySession(list, want) {
  const byS = new Map();
  const order = [];
  for (const x of list) {
    const it = x?.it || x;
    const s = it?.lmeSession || '?';
    if (!byS.has(s)) { byS.set(s, []); order.push(s); }
    byS.get(s).push(x);
  }
  const out = [];
  for (let round = 0; round < 2 && out.length < want; round += 1) {
    for (const s of order) {
      const arr = byS.get(s);
      if (arr[round]) out.push(arr[round]);
      if (out.length >= want) break;
    }
  }
  return out;
}

async function main() {
  const all = loadQuestions();
  // --type：只看某一题型（调试 multi-session 这类单类实验，不必整批跑）
  const qs = TYPE_FILTER ? all.filter((q) => q.question_type === TYPE_FILTER) : all;
  const totalTurns = qs.reduce((s, q) => s + q.haystack_sessions.reduce((a, t) => a + t.length, 0), 0);
  const totalChars = qs.reduce((s, q) => s + q.question.length, 0);
  console.log(`LongMemEval · 数据 ${path.basename(DATA)} · 抽 ${qs.length} 题（offset ${OFFSET}）· 候选 ${totalTurns} 轮 · 问题 ${totalChars} 字${FINAL ? ' · preset=final（定稿提示+端到端）' : ''}`);
  if (DRY) {
    console.log(`DRY：将调用 embedding 约 ${Math.ceil(totalTurns / SEMANTIC_DEFAULTS.batch)} 批（每批 ${SEMANTIC_DEFAULTS.batch} 条）+ ${qs.length} 次查询向量；不生成、不调裁判。`);
    const types = {};
    qs.forEach((q) => { types[q.question_type] = (types[q.question_type] || 0) + 1; });
    console.log(`题型分布：${Object.entries(types).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
    return;
  }

  const rows = [];
  const t0 = Date.now();
  for (let qi = 0; qi < qs.length; qi += 1) {
    const q = qs[qi];
    const facts = EXTRACT ? await extractFacts(q) : null;
    const { dir, items, evSessions } = buildStore(q, facts);
    // 一个题的库有 100+ 条子句，超过 SEMANTIC_DEFAULTS.maxPerRun(64) 会只补一半向量、
    // 语义通道直接降级成纯字面——量出来的是"没跑起来"的分数，不是能力分。
    // s 版（每题约 500 会话）单题候选上千条，单轮 400 条补不完，必须循环补到 pending=0。
    const sem = { ...SEMANTIC_DEFAULTS, maxPerRun: 400 };
    let syn = await syncItemVectors(dir, { sem });
    for (let round = 0; syn.ok && syn.pending > 0 && round < 12; round += 1) {
      syn = await syncItemVectors(dir, { sem });
    }
    if (!syn.ok) { console.error(`[${q.question_id}] 向量同步失败：${syn.error || 'unknown'}`); process.exitCode = 4; continue; }
    if (syn.pending) console.error(`[${q.question_id}] 警告：${syn.pending} 条向量未补齐`);
    const countQ = COUNTMODE && isCountQuestion(q.question);
    let raw;
    if (countQ) {
      // 穷举模式（2026-12-13 晚，社区共识）：计数是"全库找同类"，不是"排序取更多"。
      // 实测 top-30 只占全库 3%，而每题全库 1000+ 条——直接字面全扫，命中即注入。
      const terms = countTerms(q.question);
      const lowered = items.map((it) => ({ it, s: String(it.scene || '').toLowerCase() }));
      // 前缀匹配：词条去复数尾后，"restaurant" 也能命中 "restaurants"。
      const hitItems = terms.length
        ? lowered.filter((x) => terms.some((t) => {
          const stem = t.toLowerCase().replace(/e?s$/i, '').slice(0, 6);
          return stem.length >= 3 && x.s.includes(stem);
        }))
        : [];
      raw = hitItems.map((x) => ({ it: x.it, score: 0 }));
      console.log(`      [count] 词条 ${terms.join('/') || '（无）'} → 全库命中 ${raw.length}/${items.length}`);
    } else {
      const recallLimit = GROUPED ? Math.max(20, K * 4) : K;
      // 阈值扫参（2026-12-14）：拒答基准查出一条"单靠『起不来』两个字过闸"的误召回，
      // 要判断提高 minSim 伤不伤真召回，只能拿本题集量。env 覆盖，默认仍用 EXPERIENCE_DEFAULTS。
      const numEnv = (k) => (Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : null);
      const nearCfg = { ...EXPERIENCE_DEFAULTS };
      if (numEnv('EXPERIENCE_MIN_SIM') !== null) nearCfg.minSim = numEnv('EXPERIENCE_MIN_SIM');
      if (numEnv('EXPERIENCE_MIN_HITS') !== null) nearCfg.minHits = numEnv('EXPERIENCE_MIN_HITS');
      raw = await semanticRecall(dir, q.question, {
        limit: recallLimit,
        trace: false,   // 基准不许写线上账本（ADR-0023 踩过的坑）
        warm: false,
        sem,
        ecfg: nearCfg
      });
    }
    const list = countQ ? raw : (GROUPED ? groupBySession(raw, K) : raw);
    const got = shape(list);
    const hit1 = got.slice(0, 1).some((g) => evSessions.has(g.session));
    const hit5 = got.slice(0, 5).some((g) => evSessions.has(g.session));
    const hitK = got.some((g) => evSessions.has(g.session));
    // session 覆盖率：证据会话里有几个至少被捞到一条
    const gotSessions = new Set(got.filter((g) => evSessions.has(g.session)).map((g) => g.session));
    let qa = null;
    if (QA) {
      if (BLOCKCOUNT && countQ) {
        // 分块计数：不把 hundreds 条塞进一次注入，逐会话问数字再相加
        const n = await blockCount(list, q.question);
        const pred = String(n);
        const judge = await bailianChat({
          model: JUDGE_MODEL,
          system: '你是严格的判卷人。判断"模型答案"与"标准答案"是不是同一个事实：措辞不同但指同一件事算对；只对一部分、含糊、答非所问算错。只输出一个字：对 或 错。',
          prompt: `问题：${q.question}\n标准答案：${q.answer}\n模型答案：${pred}`,
          maxTokens: 16
        });
        const verdict = (judge?.text || '').trim();
        const correct = /^对/.test(verdict) || /^(yes|true|correct)/i.test(verdict);
        qa = { pred, verdict: verdict.slice(0, 8), correct };
        console.log(`      分块生成：${pred} | 判 ${verdict.slice(0, 6)} ${correct ? '✓' : '✗'} ｜标准：${String(q.answer).slice(0, 60)}`);
      } else {
      // 端到端：只用召回回来的 top-k 句子作答（模拟线上"注入 5 条就闭嘴"的预算）。
      // 但按"整轮"展开而不是只给那一句（2026-12-13 实测）：只喂单句时 multi-session 的
      // 计数题必错——"我买了一双靴子"进上下文，但"还买了另外两件"在别的句里，
      // 模型无从聚合。命中任一句就把整轮带上，并按日期倒序，冲突事实以最新为准。
      let ctx;
      if (EXTRACT) {
        // 抽取模式：候选本身就是压缩过的事实句（带日期前缀），直接按召回顺序拼
        ctx = list.map((x) => (x?.it || x)?.scene || '').filter(Boolean).join('\n').slice(0, 4000);
      } else if (countQ && raw.length > 60) {
        // 第二段压缩：命中装不进注入预算时，先压成"不同对象名单"再作答（社区召回优先管线）
        const terms = countTerms(q.question);
        const names = await collectCountEntities(raw, terms);
        ctx = `下面是从全部记忆里扫出来的「${terms.join(' / ')}」候选名单（已按名字去重，共 ${names.length} 项）：\n`
          + names.map((n, i) => `${i + 1}. ${n.name}（出处：${n.evidence}）`).join('\n')
          + '\n\n问“几个/几次/几样”时，按上面名单的项数来数；同一件事的两种写法按 1 个算。';
        console.log(`      [count] 名单压缩 ${raw.length} 条 → ${names.length} 项`);
      } else {
      const ctxTurns = new Map();
      for (const x of list) {
        const it = x?.it || x;
        const si = it?.lmeSessIdx;
        const ti = it?.lmeTurnIdx;
        if (si == null || ti == null) continue;
        const t = q.haystack_sessions[si]?.[ti];
        if (!t) continue;
        ctxTurns.set(`${si}#${ti}`, { date: q.haystack_dates?.[si] || '', role: t.role || '', content: String(t.content || '') });
      }
      const ordered = [...ctxTurns.values()].sort((a, b) => tsOf(b.date) - tsOf(a.date)); // 最新在前
      ctx = ordered.map((o) => `[${o.date}] ${o.role}: ${o.content}`).join('\n').slice(0, CTX_LIMIT);
      }
      const gen = await bailianChat({
        model: CHAT_MODEL,
        system: COT
          ? (SILENT
            ? '你只能依据记忆回答。作答前先在内部逐条核对相关项（同类物品/事件全数、日期用记忆里的绝对日期相减），不要输出核对过程。最后只输出一行：<短语或数字>。记忆里确实没有才答不知道；"偏好/喜欢什么"类问题按记忆推断，不许答不知道。'
            : SPOKEN
              ? '你只能依据记忆回答，用日常口语、像跟朋友说话。相关的东西可以边数边说（"我数数啊：靴子、雨衣、帐篷，三样"），涉及日期就算清天数再说，不要用"答案："这种答题格式，也不要长篇分析。记忆里前后说法不一样时，按日期最新的算、旧的不算；记忆里确实没有才说不知道；"偏好/喜欢什么"类问题按记忆推断，别答不知道。'
              : '你只能依据记忆回答。分三步：① 先在记忆里逐条列出与问题相关的项（同类物品/事件必须全列，写清日期）；② 涉及日期差就用记忆里的绝对日期相减；③ 最后单独一行输出"答案：<短语或数字>"。记忆里确实没有才答不知道；"偏好/喜欢什么"类问题要按记忆推断，不许答不知道。')
          : '你只能依据下面给出的记忆回答。答案要短：一个短语或一句话；记忆里找不到就回答"不知道"，不要编。若多条记忆说法冲突，以日期最新的为准；若是计数题，把记忆里提到的同类项目全部数进去。',
        prompt: `记忆（按时间倒序，最新在最上面）：\n${ctx}\n\n问题：${q.question}\n今天是：${q.question_date || ''}`,
        maxTokens: COT && !SILENT ? 500 : 200
      });
      const pred = COT && !SILENT ? extractAnswer(gen?.text) : (gen?.text || '').trim();
      const judge = await bailianChat({
        model: JUDGE_MODEL,
        system: '你是严格的判卷人。判断"模型答案"与"标准答案"是不是同一个事实：措辞不同但指同一件事算对；只对一部分、含糊、答非所问算错。只输出一个字：对 或 错。',
        prompt: `问题：${q.question}\n标准答案：${q.answer}\n模型答案：${pred || '（空）'}`,
        maxTokens: 16
      });
      const verdict = (judge?.text || '').trim();
      const correct = /^对/.test(verdict) || /^(yes|true|correct)/i.test(verdict);
      qa = { pred, verdict: verdict.slice(0, 8), correct };
      console.log(`      生成：${pred.slice(0, 70)} | 判 ${verdict.slice(0, 6)} ${correct ? '✓' : '✗'} ｜标准：${String(q.answer).slice(0, 60)}`);
      }
    }
    rows.push({
      id: q.question_id, type: q.question_type, n: items.length, top: got.length,
      hit1, hit5, hitK, sessCover: evSessions.size ? gotSessions.size / evSessions.size : 0, qa
    });
    console.log(`  [${qi + 1}/${qs.length}] ${q.question_type.padEnd(18)} top${K}=${got.length} 证据会话 ${gotSessions.size}/${evSessions.size} ${hitK ? 'HIT' : 'miss'}`);
  }

  const rate = (f) => rows.length ? rows.filter(f).length / rows.length : 0;
  const byType = {};
  for (const r of rows) {
    const b = (byType[r.type] ||= { n: 0, h1: 0, h5: 0, hK: 0, acc: 0, accN: 0 });
    b.n += 1; b.h1 += r.hit1 ? 1 : 0; b.h5 += r.hit5 ? 1 : 0; b.hK += r.hitK ? 1 : 0;
    if (r.qa) { b.accN += 1; b.acc += r.qa.correct ? 1 : 0; }
  }
  const qaRows = rows.filter((r) => r.qa);
  const summary = {
    bench: QA ? 'LongMemEval end-to-end QA' : 'LongMemEval evidence-level recall',
    data: path.basename(DATA), sample: rows.length, k: K,
    hitAt1: +rate((r) => r.hit1).toFixed(4), hitAt5: +rate((r) => r.hit5).toFixed(4), hitAtK: +rate((r) => r.hitK).toFixed(4),
    sessCover: +(rows.reduce((s, r) => s + r.sessCover, 0) / (rows.length || 1)).toFixed(4),
    ...(qaRows.length ? { accuracy: +(qaRows.filter((r) => r.qa.correct).length / qaRows.length).toFixed(4), chatModel: CHAT_MODEL, judgeModel: JUDGE_MODEL } : {}),
    byType, ms: Date.now() - t0, at: new Date().toISOString()
  };
  console.log(`\n题数 ${summary.sample} · hit@1 ${(summary.hitAt1 * 100).toFixed(1)}% · hit@5 ${(summary.hitAt5 * 100).toFixed(1)}% · hit@${K} ${(summary.hitAtK * 100).toFixed(1)}% · 证据会话覆盖 ${(summary.sessCover * 100).toFixed(1)}% · ${summary.ms} ms`);
  if (summary.accuracy != null) console.log(`端到端准确率 ${(summary.accuracy * 100).toFixed(1)}%（生成 ${CHAT_MODEL} / 裁判 ${JUDGE_MODEL} / k=${K}）`);
  for (const [t, b] of Object.entries(byType)) console.log(`  ${t.padEnd(20)} n=${b.n}  hit@1 ${(b.h1 / b.n * 100).toFixed(1)}%  hit@${K} ${(b.hK / b.n * 100).toFixed(1)}%${b.accN ? `  答对 ${(b.acc / b.accN * 100).toFixed(1)}%` : ''}`);
  fs.mkdirSync(path.join(ROOT, 'state', 'experience'), { recursive: true });
  fs.appendFileSync(path.join(ROOT, 'state', 'experience', 'longmemeval.jsonl'), `${JSON.stringify(summary)}\n`);
  console.log(`\n已追加 state/experience/longmemeval.jsonl`);
  // 端到端（生成 + 裁判）走 --qa：每题一次生成 + 一次判卷，默认关着，只量检索不花钱。
  // 判卷模型默认 qwen-flash（最便宜），要对外报数请用 --judge-model=qwen-plus，
  // 并在结论里注明裁判档次——社区那批 90 分用的是 GPT-4o 裁判，档次不同不可直接比。
}

main().catch((e) => { console.error(e); process.exit(1); });
