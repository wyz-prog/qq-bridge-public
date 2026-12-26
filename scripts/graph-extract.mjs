#!/usr/bin/env node
// 经验图建图（2026-12-13，ADR-0046）：把"技术类知识"抽成实体→实体的边，落 state/graph.db。
//
// 用法：
//   node scripts/graph-extract.mjs --dry-run            # 只报计划
//   node scripts/graph-extract.mjs --source=case --limit=6   # 只抽案例，先试水
//   node scripts/graph-extract.mjs                      # 经验 + 案例全量（已入图的自动跳过）
//   node scripts/graph-extract.mjs --state=<dir>
//
// 为什么同时抽案例（2026-12-13 第一次试水的结论）：
//   经验库 196 条里，技术类只有 9 条——其余是"他撒娇要第一筷子时""他熬夜还嘴硬时"这类社交/人格经验。
//   拿这些去抽三元组，抽出来全是"转绘不是换皮 --不是--> 换皮"的垃圾边。
//   真正的技术实体在 knowledge-base/cases（244 篇复盘）里：文件名、命令、报错码都在。
//   所以图索引"技术经验 + 案例"，人设/社交经验一律不进图——这既是质量，也是边界。
//
// 规矩：
//   · 只索引技术经验与案例，不碰人设/私料/知识库正文以外的东西。
//   · 抽不出边的就留在图外——不拿 tags 或关键词凑数。
//   · 断点续跑：item_entity 里已有记录的跳过，重跑不重复花钱。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExperiences } from '../src/experience/experience-store.js';
import { resolveExperienceConfig } from '../src/experience/experience-core.js';
import { openGraph, ingestItem, graphStats, parseTriples, planMerges, planKeyMigrations, mergeEntity, demoteBadFileKinds } from '../src/experience/experience-graph.js';
import { bailianChat } from '../src/bailian-api.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const has = (n) => args.includes(`--${n}`);
const flag = (n, d) => {
  const hit = args.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};

const STATE = flag('state', path.join(ROOT, 'state'));
const LIMIT = Number(flag('limit', 0)) || 0;
const DRY = has('dry-run');
const SOURCE = flag('source', 'both');

// 技术指纹：经验里只有带这些词的才算"技术知识"，其余（撒娇/嘴硬/情绪）不进图。
const TECH = /\.(js|mjs|cjs|db|json|md|yml|yaml|txt)\b|npm |node |sqlite|git |curl|api|接口|端口|进程|日志|备份|超时|报错|部署|重启|内存|磁盘|配置|脚本|仓库|提交|索引|缓存/i;

function ecfgOf() {
  try {
    const raw = fs.existsSync(path.join(ROOT, 'config.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')) : {};
    return resolveExperienceConfig(raw);
  } catch { return resolveExperienceConfig({}); }
}

/** 案例正文：frontmatter 里的 title/symptom + 正文前 1100 字。不解析 YAML，只取需要的几行。 */
function caseText(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const fm = m ? m[1] : '';
  const body = m ? raw.slice(m[0].length) : raw;
  const title = (fm.match(/^title:\s*(.+)$/m) || [])[1] || '';
  const sym = (fm.match(/^symptom:\s*(.+)$/m) || [])[1] || '';
  return { text: `${title}\n症状：${sym}\n${body.slice(0, 1100)}`, title: title.trim() };
}

/** 案例 frontmatter 里的 anchors（人工标的文件路径）——不花 token 的高质量实体。 */
function caseAnchors(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const fm = (raw.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
  const block = (fm.match(/^anchors:\s*\r?\n((?:[ \t]+-.*\r?\n?)+)/m) || [])[1] || '';
  const out = [];
  for (const line of block.split(/\r?\n/)) {
    const v = (line.match(/^\s*-\s*["']?(.+?)["']?\s*$/) || [])[1];
    if (v && v.trim()) out.push(v.trim());
  }
  return out;
}

function buildTasks() {
  const tasks = [];
  if (SOURCE === 'exp' || SOURCE === 'both') {
    const { items } = loadExperiences(STATE, ecfgOf());
    for (const it of items) {
      if (!it?.id) continue;
      const text = `${it.scene || ''} ${it.action || ''} ${it.evidence || ''}`;
      if (!TECH.test(text)) continue;
      tasks.push({ id: it.id, at: Number(it.createdAt) || Date.now(), text: `${it.scene || ''}\n做法：${it.action || ''}\n${it.evidence ? `证据：${String(it.evidence).slice(0, 300)}` : ''}`, kind: 'exp' });
    }
  }
  if (SOURCE === 'case' || SOURCE === 'both') {
    const dir = path.join(ROOT, 'knowledge-base', 'cases');
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.md'))) {
        const full = path.join(dir, f);
        const { text, title } = caseText(full);
        tasks.push({ id: `case:${f.replace(/\.md$/, '')}`, at: Date.now(), text, kind: 'case', title, anchors: caseAnchors(full) });
      }
    }
  }
  return tasks;
}

const SYSTEM = [
  '你在把一份"技术排障记录"抽成知识图的三元组。',
  '硬约束（违反就是废边）：',
  '1) 端点必须是**不超过 20 个字的专名或名词短语**：文件名、库名、命令、工具、项目名、报错码、具体概念。',
  '   —— 禁止把一整句话当端点；禁止把句子片段当端点。',
  '2) 端点必须是原文里原样出现过的词，不许改写、不许翻译。',
  '3) rel 必须是 2 到 6 个字的中文动宾：导致、依赖、修复、绕过、受限于、落在、跑在、替代。',
  '   —— 禁止用"是""不是""得""没""按"这类词当关系。',
  '4) 抽不出具体实体就返回 {"triples":[]}，宁可 0 条也不编。',
  '5) kind 取 file/cmd/tool/concept/project/other 之一，描述 from 的类型。',
  '',
  '正例：场景"emotion.db 的 WAL 涨到 4 MB 比主库还大" →',
  '{"triples":[{"from":"emotion.db-wal","to":"emotion.db","rel":"膨胀超过","kind":"file"},{"from":"wal-maintain.mjs","to":"emotion.db-wal","rel":"回收","kind":"file"}]}',
  '反例：{"from":"转绘不是换皮，敢按原片呼吸才算数","to":"换皮","rel":"不是"} ← 整句当端点、rel 是"不是"，整条作废。',
  '只输出 JSON：{"triples":[...]}'
].join('\n');

async function extractOne(task) {
  const res = await bailianChat({ system: SYSTEM, prompt: task.text, maxTokens: 400, temperature: 0, timeoutMs: 30000 });
  const text = typeof res === 'string' ? res : res?.text;
  return { triples: parseTriples(text || ''), usage: res?.usage || null };
}

// 锚点边（2026-12-13）：anchors 是案例 frontmatter 里人工标的文件路径，
// 不花 token 且比模型抽的准。多篇案例涉及同一个文件，自然就通过它连起来了。
// 影子评估显示只靠模型抽取时 85% 的案例连不出去——锚点就是补这个洞的。
function anchorTriples(task) {
  if (task.kind !== 'case' || !Array.isArray(task.anchors) || !task.anchors.length) return [];
  const titleKey = String(task.title || '').replace(/\s*[（(]\d{4}.*$/, '').trim();
  if (!titleKey) return [];
  return task.anchors.slice(0, 6).map((a) => ({ from: a, to: titleKey, rel: '涉及', kind: 'file' }));
}

// 正文里的专名：路径与命令，正则捞，零 token。只认"看起来就是代码"的形态——
// 带扩展名的相对路径，或 node/npm/git/pwsh 开头的命令；中文句子里的普通词一概不碰。
const BODY_FILE_RE = /(?:^|[\s`"'（()])((?:[a-z0-9_.-]+\/)*[a-z0-9_.-]+\.(?:js|mjs|cjs|json|md|db|yml|yaml|html|py))(?=$|[\s`"')），。、；;:：])/gi;
const BODY_CMD_RE = /(?:^|[\s`"'])((?:node|npm|git|python|pwsh|powershell)\s+[a-z0-9_:./-]{2,40})/gi;
function bodyTriples(task) {
  if (task.kind !== 'case' || !task.text) return [];
  const titleKey = String(task.title || '').replace(/\s*[（(]\d{4}.*$/, '').trim();
  if (!titleKey) return [];
  const seen = new Set();
  const out = [];
  const add = (name, kind) => {
    const v = String(name || '').replace(/^[./]+/, '').trim();
    if (v.length < 4 || v.length > 60 || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    out.push({ from: v, to: titleKey, rel: '涉及', kind });
  };
  for (const m of String(task.text).matchAll(BODY_FILE_RE)) {
    const v = m[1];
    // 纯版本号/域名（1.2.3、example.com）会误命中，要求路径里至少有一个 `/` 或是已知目录名
    if (!v.includes('/') && !/^(bridge|index|package|config|verify|memory-)\./.test(v)) continue;
    add(v, 'file');
  }
  for (const m of String(task.text).matchAll(BODY_CMD_RE)) add(m[1].replace(/\s+/g, ' '), 'cmd');
  return out.slice(0, 8);
}

(async () => {
  const dbPath = path.join(STATE, 'graph.db');
  const db = openGraph(dbPath);

  // 只补锚点边：零 token、可反复跑，用来修"模型抽取时漏掉人工标注"的历史账。
  if (has('anchors-only')) {
    let n = 0; let e = 0;
    for (const task of buildTasks()) {
      const triples = anchorTriples(task);
      if (!triples.length) continue;
      const r = ingestItem(db, { id: task.id }, triples, { at: task.at, confidence: 0.9 });
      if (r.ok) { n += 1; e += r.edges; }
    }
    const s = graphStats(db);
    console.log(`[graph] 锚点补写：${n} 篇 · ${e} 条边 · 图规模 ${s.entities} 实体 / ${s.edges} 边 / ${s.items} 条知识`);
    db.close();
    return;
  }

  // 正文捞专名（2026-12-13，ADR-0047）：实测 89 篇里 43 篇模型一条边都抽不出——
  // 它们的正文里明明写着 `src/xxx.js`、`node scripts/xxx.mjs`，只是没写进 frontmatter 的 anchors。
  // 这些是零 token 可捡的证据，正则捞一遍就能把覆盖率从 82% 往上抬，不必再花一次模型钱。
  if (has('body-only')) {
    let n = 0; let e = 0;
    for (const task of buildTasks()) {
      const triples = bodyTriples(task);
      if (!triples.length) continue;
      const r = ingestItem(db, { id: task.id }, triples, { at: task.at, confidence: 0.7 });
      if (r.ok) { n += 1; e += r.edges; }
    }
    let merged = 0;
    for (const r of planKeyMigrations(db)) if (mergeEntity(db, r.from, r.to).ok) merged += 1;
    for (const m of planMerges(db).merges) if (mergeEntity(db, m.from, m.to).ok) merged += 1;
    const s = graphStats(db);
    console.log(`[graph] 正文专名补写：${n} 篇 · ${e} 条边 · 自动消歧 ${merged} 个 · 图规模 ${s.entities} 实体 / ${s.edges} 边 / ${s.items} 条知识`);
    db.close();
    return;
  }

  const done = new Set(db.prepare('SELECT DISTINCT item_id FROM item_entity').all().map((r) => r.item_id));
  const all = buildTasks();
  const pending = all.filter((t) => !done.has(t.id));

  if (DRY) {
    const exp = pending.filter((t) => t.kind === 'exp').length;
    const cas = pending.length - exp;
    console.log(`[graph] 技术经验 ${exp} 条 + 案例 ${cas} 篇 · 已入图 ${done.size} · 待抽 ${pending.length}`);
    console.log(`[graph] 预计输入约 ${pending.length * 700} token（qwen-flash 量级，几毛钱）；--limit=N 试水`);
    console.log(`[graph] 目标 ${dbPath}`);
    db.close();
    return;
  }

  const todo = LIMIT ? pending.slice(0, LIMIT) : pending;
  let ok = 0; let empty = 0; let failed = 0; let tokens = 0;
  for (const [i, task] of todo.entries()) {
    try {
      const { triples, usage } = await extractOne(task);
      tokens += Number(usage?.total_tokens) || 0;
      const all = [...triples, ...anchorTriples(task)];
      if (LIMIT) console.log(`  · ${task.kind} ${task.id.slice(0, 22)} 边 ${triples.length}+锚点${all.length - triples.length}`);
      if (!all.length) { empty += 1; continue; }
      const r = ingestItem(db, { id: task.id }, all, { at: task.at, confidence: task.kind === 'case' ? 0.6 : 0.5 });
      if (r.ok) ok += 1; else failed += 1;
    } catch (err) {
      failed += 1;
      if (failed <= 3) console.log(`[graph] 失败 ${task.id}: ${String(err?.message || err).slice(0, 120)}`);
    }
    if ((i + 1) % 20 === 0) console.log(`[graph] ${i + 1}/${todo.length} · 入图 ${ok} · 空 ${empty} · 失败 ${failed}`);
  }
  // 抽完自己收拾干净（2026-12-13，ADR-0047）：新抽进来的条目会带只写文件名的实体，
  // 不并就会让同一个文件又变两个节点。原来靠人记得跑 graph-dedup，实测一跑就忘——
  // 所以并入每次抽图收尾，跑完图必是消歧态，门禁 --check 也就不会因为数据增长而红。
  let merged = 0;
  for (const r of planKeyMigrations(db)) if (mergeEntity(db, r.from, r.to).ok) merged += 1;
  for (const m of planMerges(db).merges) if (mergeEntity(db, m.from, m.to).ok) merged += 1;
  if (merged) console.log(`[graph] 自动消歧：合并 ${merged} 个同义节点`);
  // 再顺手把"句子碎片当文件名"的节点降级（2026-12-13，ADR-0052）：真库里 955 个 file
  // 类实体有 445 个不是路径，它们参与 1 跳扩展，会给任何两篇案例留一条假桥。
  const fixed = demoteBadFileKinds(db);
  if (fixed.demoted) console.log(`[graph] 专名净化：${fixed.demoted}/${fixed.scanned} 个 file 节点降级为 concept`);
  const s = graphStats(db);
  console.log(`\n[graph] 本轮 ${todo.length} 条 → 入图 ${ok} · 抽不出边 ${empty} · 失败 ${failed} · 约 ${tokens} token`);
  console.log(`[graph] 图规模：${s.entities} 实体 · ${s.edges} 边 · ${s.items} 条知识（${dbPath}）`);
  db.close();
  if (failed && !ok) process.exit(1);
})().catch((err) => { console.error(`[graph] 建图中断：${String(err?.message || err)}`); process.exit(1); });