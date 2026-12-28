#!/usr/bin/env node
/**
 * 图书馆索引（只读）
 * ------------------------------------------------------------------
 * 把 knowledge/ 下的项目卡解析成控制台「图书馆」面板需要的结构：
 *   · 做了哪些项目（名称 / 一句话描述 / 当前状态）
 *   · 高价值推进（项目卡「下一步」里还没完成的事）
 *   · 高风险未收尾（「已知问题」+ 正文里的 ⚠️ 警告）
 *
 * 设计取舍：不做关键词猜测式的「价值/风险打分」，只做**段落归位**。
 * 项目卡的段落是人工手写的现状，比任何启发式都准；宁可少列，不编造。
 * 纯只读：不写回任何文件，不给知识库加字段，不依赖 kb-library 内部状态。
 * 唯一例外（2026-11-17）：`state/library-followups.json` 待跟进台账——只记
 * 「每条第一次出现的时间」，用于「挂满 12h 没人动就浮到 ⏰ 待跟进」；以及
 * `state/library-manual-followups.json` 手动登记表（聊天里提过、没落卡的建议，
 * 在控制台一键补录）。它们不碰知识库，也不改任何卡片；文件删掉就等于重置。
 */
import { readFile, stat, readdir } from 'node:fs/promises';
import { statSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ageFollowups, followKey, loadLedger, loadManual, saveLedger } from './library-followups.mjs';
import { makeSwr } from './lib/swr-cache.mjs';
// 崩溃对账健康快照（2026-12-13）：重活由 crash-recon-snapshot.mjs 事件驱动落盘，
// 这里只读那个几百字节的小文件，绝不在 12 秒重绘链路里解析 500KB 的 social-v2。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECON_SNAPSHOT = path.join(REPO_ROOT, 'state', 'crash-recon-snapshot.json');
const CRASH_RECEIPT_LIB = path.join(REPO_ROOT, 'scripts', 'lib-crash-receipt.mjs');
const EXITS_LOG = path.join(REPO_ROOT, 'state', 'dsh-exits.jsonl');
const OWNER_TODO = path.join(REPO_ROOT, 'state', 'owner-todo.json');
// 2026-11-28：闸门体检复用 lib-sink-cases 的同一套解析 + toCase + 去重口径（同源，避免控制台说一套、脚本做一套）。
// 该文件有 argv[1] 守卫，import 不会触发写库的 main()。
//
// 2026-12-02：改成「按 mtime 热加载」（下面 loadSinkCases）。
// 坑（用户报「控制台闸门够格和可入库没跟上」）：桥接的 loadLibraryIndex() 只给
// **本文件本体**加了 ?v=mtime，但对 lib-sink-cases.mjs 是**静态 import** ——
// 动态 import() 的模块缓存是进程级、永不过期 → 改了 lib-sink-cases.mjs 不重启桥接
// 就永远跑旧口径（实测活桥吐 38/27，而脚本已是 71/31）。
// 现在按 mtime 带 ?v= 重新 import：改完刷新页面即生效，不用重启、不截断在途对话。
let __sinkMod = null;
let __sinkStamp = 0;
async function loadSinkCases() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib-sink-cases.mjs');
  let stamp = 0;
  try { stamp = statSync(file).mtimeMs; } catch {}
  if (__sinkMod && stamp && stamp === __sinkStamp) return __sinkMod;
  const href = pathToFileURL(file).href;
  __sinkMod = await import(stamp ? `${href}?v=${stamp}` : href);
  __sinkStamp = stamp;
  return __sinkMod;
}

const HOME = process.env.USERPROFILE || process.env.HOME;
export const KNOWLEDGE_ROOT = path.join(
  HOME, '.workbuddy', 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal', 'knowledge'
);
// skill 使用台账：由 ~/.workbuddy/kb/skill-usage.js（PreToolUse · matcher=Skill）追加写
const SKILL_LEDGER = path.join(HOME, '.workbuddy', 'kb', '.state', 'skill-usage.jsonl');
// 实际装到宿主的 skill 目录：索引没登记但确实能用的 skill 都在这
const SKILLS_DIR = path.join(HOME, '.workbuddy', 'skills');
// 重复性工作候选：由 ~/.workbuddy/kb/skill-candidates.mjs 跑出来，缺文件就当 0
const SKILL_CANDIDATES = path.join(HOME, '.workbuddy', 'kb', '.state', 'skill-candidates.json');
// 技能体检：由 ~/.workbuddy/kb/skill-health.mjs --fix 落盘（SessionStart 的 skill-reflect.mjs 会定期跑）
const SKILL_HEALTH = path.join(HOME, '.workbuddy', 'kb', '.state', 'skill-health.json');
// 案例命中台账：kb-library.mjs 每次注入相关案例自动记一笔（{id:{hits,first,last,via}}）
const CASE_HITS = path.join(HOME, '.workbuddy', 'kb', '.state', 'library-hits.json');

// ---------------------------------------------------------------- 解析工具

// ---------------------------------------------------------------- 3D 展厅的「业务域 → 项目 → 大分支」树
// 口径必须和 /api/library 的项目卡台账对齐，否则展厅 13 栋、指标格 22 个，管理者不知道信谁。
//   业务域 = knowledge/ 一级目录（13 个）
//   项目   = 任意一层里放着「项目卡.md」的目录（22 个，与 LIB.projects 一一对应）
//   大分支 = 该目录下的 副卡-*.md 与子目录（遇到项目卡就不再往下钻，避免父子项目重复）
//   案例   = 项目目录下所有以 YYYY-MM-DD 开头的 md

const TREE_SKIP = new Set(['.state']);
const TREE_CASE = /^\d{4}-\d{2}-\d{2}/;
const TREE_CARD = /^副卡-.*\.md$/;
const TREE_MAINCARD = '项目卡.md';

function _walkMd(dir, out = []) {
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!TREE_SKIP.has(e.name)) _walkMd(p, out);
    } else if (e.name.toLowerCase().endsWith('.md')) {
      out.push(p);
    }
  }
  return out;
}

function treePurpose(file) {
  let txt = '';
  try { txt = readFileSync(file, 'utf8'); } catch { return ''; }
  // 项目卡第一行多半是「> 一句话：xxx」，直接抓这句最准
  const one = /一句话[：:]\s*([^\n]+)/.exec(txt);
  if (one) return one[1].replace(/[*`]/g, '').replace(/[。；;]\s*$/, '').slice(0, 46);
  const SKIP_KEY = /^(代码|路径|归属|受保护路径|案例索引|目录|状态|最近更新|一句话)/;
  for (const line of txt.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('>') || t.startsWith('---') || t.startsWith('|') || t.startsWith('<!--')) continue;
    const clean = t.replace(/[*`]/g, '').replace(/^[-*]\s*/, '').trim();
    const kv = /^([^：:]{1,12})[：:]\s*(.+)$/.exec(clean);
    if (kv && SKIP_KEY.test(kv[1])) continue;
    const body = (kv ? kv[2] : clean).replace(/[：:]$/, '');
    if (body.length < 6) continue;
    return body.slice(0, 46);
  }
  return '';
}

function zoneLabel(dirName) {
  return dirName.replace(/^\d+[a-z]?-/, '');
}

/** 自顶向下收所有「放着项目卡.md 的目录」，允许嵌套（00c 下面还挂着一张专题卡）。 */
function findProjectDirs(dir, out) {
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  if (ents.some((e) => e.name === TREE_MAINCARD)) out.push(dir);
  for (const e of ents) {
    if (!e.isDirectory() || TREE_SKIP.has(e.name)) continue;
    findProjectDirs(path.join(dir, e.name), out);
  }
}

/** 本项目目录下的“自己的”文件：跳过嵌套的子项目目录，避免父卡把子卡的案例重复计一遍。 */
function walkOwnMd(dir, skipDirs, out = []) {
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (TREE_SKIP.has(e.name) || skipDirs.has(p)) continue;
      walkOwnMd(p, skipDirs, out);
    } else if (e.name.toLowerCase().endsWith('.md')) {
      out.push(p);
    }
  }
  return out;
}

// 2026-12-25：展厅项目树也加同样的 30 秒缓存。原来它完全不缓存，每次打开展厅都
// 重扫整棵知识库（readdir + 逐文件 stat + 读每张主卡），实测 1.3~1.8 秒；
// 而它正好是控制台首屏 5 个请求之一，等于一开页就先被它按住一秒多。
let _treeCache = null;
let _treeCacheAt = 0;

export function buildTree(opts) {
  const force = !!(opts && opts.force);
  if (!force && _treeCache && Date.now() - _treeCacheAt < LIB_CACHE_MS) return _treeCache;
  const zones = [];
  let top = [];
  try { top = readdirSync(KNOWLEDGE_ROOT, { withFileTypes: true }); } catch { return { generatedAt: Date.now(), zones: [], projects: [] }; }

  for (const ent of top) {
    if (!ent.isDirectory() || TREE_SKIP.has(ent.name)) continue;
    const zoneId = ent.name;
    const zoneDir = path.join(KNOWLEDGE_ROOT, zoneId);
    const zoneCode = (zoneId.match(/^(\d+[a-z]?)/) || [''])[1];

    const found = [];
    findProjectDirs(zoneDir, found);
    if (!found.length) continue;

    const projects = [];
    for (const dir of found) {
      const dirName = path.basename(dir);
      // 本目录的子项目目录（更深层）：统计时要把它们整个跳过去
      const nested = [];
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() && !TREE_SKIP.has(e.name)) findProjectDirs(path.join(dir, e.name), nested);
      }
      const files = walkOwnMd(dir, new Set(nested));

      const branches = [];
      let roots = [];
      try { roots = readdirSync(dir, { withFileTypes: true }); } catch { /* 目录刚被删就当空 */ }
      for (const e of roots) {
        const _p = path.join(dir, e.name);
        if (e.isDirectory() && !TREE_SKIP.has(e.name)) branches.push({ n: zoneLabel(e.name), k: 'dir' });
        else if (e.isFile() && TREE_CARD.test(e.name)) branches.push({ n: e.name.replace(/^副卡-/, '').replace(/\.md$/, ''), k: 'card' });
      }
      branches.sort((a, b) => a.n.localeCompare(b.n, 'zh'));

      let last = 0, bytes = 0;
      for (const f of files) {
        try {
          const st = statSync(f);
          if (st.mtimeMs > last) last = st.mtimeMs;
          bytes += st.size;
        } catch { /* 单个文件读不到不影响整体 */ }
      }

      const cardFile = path.join(dir, TREE_MAINCARD);
      let cardBytes = 0;
      try { cardBytes = statSync(cardFile).size; } catch { /* 只用于排序 */ }

      projects.push({
        id: dirName,
        name: zoneLabel(dirName),
        code: (dirName.match(/^(\d+[a-z]?)/) || [''])[1],
        zone: zoneId,
        zoneCode,
        purpose: treePurpose(cardFile),
        files: files.length,
        cases: files.filter((f) => TREE_CASE.test(path.basename(f))).length,
        branches,
        branchCount: branches.length,
        last,
        bytes,
        cardBytes,
      });
    }

    projects.sort((a, b) => (b.cardBytes - a.cardBytes) || a.id.localeCompare(b.id, 'en'));
    zones.push({
      id: zoneId,
      name: zoneLabel(zoneId),
      code: zoneCode,
      projectCount: projects.length,
      projects,
    });
  }

  zones.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  const projects = zones.flatMap((z) => z.projects);
  const out = {
    generatedAt: Date.now(),
    zones: zones.map((z) => ({ id: z.id, name: z.name, code: z.code, projects: z.projects.map((p) => p.id) })),
    projects,
  };
  _treeCache = out;
  _treeCacheAt = Date.now();
  return out;
}

/** 去掉 markdown 行内标记，压掉多余空白，便于单行展示。 */
function plain(s) {
  return String(s)
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/~~([^~]*)~~/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[-*·]\s+/, '')
    .replace(/^\s*\d+[.、]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 按二级标题切段，返回 { 标题原文: 正文 }。 */
function splitSections(md) {
  const out = {};
  const lines = md.split(/\r?\n/);
  let cur = null;
  let buf = [];
  const flush = () => {
    if (cur !== null) out[cur] = buf.join('\n');
  };
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) { flush(); cur = m[1]; buf = []; continue; }
    if (cur !== null) buf.push(line);
  }
  flush();
  return out;
}

/** 宽松取段：标题只要包含关键词就算命中（各卡写法：当前状态 / 现在什么状态（2026-11-05）/ 下一步 / 待观察）。 */
function pickSection(sections, ...keywords) {
  for (const [title, body] of Object.entries(sections)) {
    const t = plain(title);
    if (keywords.some((k) => t.includes(k))) return { title, body };
  }
  return null;
}

/**
 * 风险段专用取段：只看标题**主干**（去掉括号补充说明）。
 * 2026-11-26 实测：「## 接单前必问（缺一项就在报价里写风险）」被宽松匹配的「风险」
 * 命中，整段 10 条必问清单被当成「高风险未收尾」上报——清单不是风险。
 * 括号里写什么是修辞，段落归位只看主干（已知问题 / 未收尾 / 风险）。
 */
function pickIssueSection(sections) {
  for (const [title, body] of Object.entries(sections)) {
    const core = plain(title).replace(/[（(][^)）]*[)）]/g, '').trim();
    if (/已知问题|未收尾|风险/.test(core)) return { title, body };
  }
  return null;
}

/** 从一段正文里抽列表条目（1. / - / · 开头），顺带按行抽 ⚠️ 警告行。 */
function listItems(body, { maxLen = 150 } = {}) {
  const items = [];
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === '---') continue;
    // 引用块是卡片的元信息（口径说明 / 来源注），不是待办也不是问题
    if (line.startsWith('>')) continue;
    // 卡片尾部的「最近更新」是时间戳，不是一条待办
    if (/^[-*·]?\s*\**最近更新\**\s*[:：]/.test(line)) continue;
    const isItem = /^(\d+[.、]|[-*·])\s+/.test(line);
    const isWarn = line.startsWith('⚠️');
    if (!isItem && !isWarn) continue;
    // 已完成的一律不进「待推进」：✅、~~删除线~~、显式【已完成】，
    // 以及卡片里写明已关掉的假说（已关闭 / 已证伪 / 已作废 / 已修复）。
    // 2026-11-14：RVC 卡把 6 条被实测推翻的假说当普通列表项挂着，页面因此虚报 4 条高风险。
    const done = /✅|~~.*~~|【已完成】|已关闭|已证伪|已作废|已修复/.test(line);
    let text = plain(line).replace(/\s*→$/, '');
    if (!text || text.length < 4) continue;
    if (text.length > maxLen) text = text.slice(0, maxLen) + '…';
    items.push({ text, done, warn: isWarn, raw: line });
  }
  return items;
}

/**
 * 已交付段解析（2026-12-07）——「让查的人知道已经做了哪些东西」。
 *
 * 社区口径（Boardmix / ONES）：①「已完成」须有事先约定的完成条件 + 可查证据；
 * ②完成后保留交付证据和确认记录，不要一完成就删；③状态/里程碑/范围不能混成一段。
 * 所以这里只做**段落归位 + 完成标记筛**：段名必须是「已交付 / 做了什么 / 已完成」，
 * 行必须带 ✅ / ~~ / 【已完成】等完成标记；引用行（口径说明）自动跳过，不做全文关键词猜测。
 * 抹掉标记或改段名即归零（反向验证锁在 test-library-delivered.mjs）。
 */
export function parseDelivered(md) {
  const sections = splitSections(String(md || ''));
  const sec = pickSection(sections, '已交付', '做了什么', '已完成');
  if (!sec) return [];
  return listItems(sec.body).filter((i) => i.done).map((i) => i.text);
}

/**
 * 已交付聚合（2026-12-16）——修「分片后控制台显示 0 条」。
 *
 * 现场：项目卡超预算后，「已交付」逐条搬进同目录 `副卡-已交付…md`，主卡该段只剩
 * 一行指针（"13 条原文全在 `副卡-…md`｜12-10 自动分片搬出 11 条…"）。而 parseDelivered
 * 只认本段带 ✅ 的行 → 主卡归 0，控制台「已交付」从 13 掉到 0，看着像活没干过。
 * 分片是对的（预算硬限），读取侧就该跟上：主卡段里点名到的同目录副卡，一起算。
 * 边界：只认同目录、只认主卡该段里出现的 `副卡-*.md` 文件名；读失败退回主卡结果（宁可少显示）。
 */
export async function collectDelivered(cardPath, md) {
  const own = parseDelivered(md);
  const sec = pickSection(splitSections(String(md || '')), '已交付', '做了什么', '已完成');
  if (!sec) return own;
  const names = [...new Set([...String(sec.body).matchAll(/(副卡-[^`\s|]+?\.md)/g)].map((m) => m[1]))];
  const extra = [];
  const dir = path.dirname(cardPath);
  for (const n of names) {
    try { extra.push(...parseDelivered(await readFile(path.join(dir, n), 'utf8'))); } catch { /* 副卡不在就算了 */ }
  }
  return [...new Set([...own, ...extra])];
}

/** 取一段的第一句现状描述（跳过引用行、表格行、纯标题式短句、过期快照）。 */
function firstSentence(body, max = 160) {
  const isStale = (t) => /历史快照|非当前值|作废/.test(t);
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line === '---' || line.startsWith('>') || line.startsWith('|')) continue; // 表格行是数据不是概述
    if (/^#/.test(line)) continue;
    if (/^(\d+[.、]|[-*·])\s+/.test(line)) continue;
    const t = plain(line);
    if (t.length < 6 || isStale(t)) continue;
    return t.length > max ? t.slice(0, max) + '…' : t;
  }
  // 全是列表项的卡：退化为取第一条列表（同样跳过期快照）
  for (const it of listItems(body, { maxLen: max })) {
    if (isStale(it.text)) continue;
    return it.text;
  }
  return '';
}

const ALIAS = {
  'QQ微信桥接': 'QQ 桥接',
  'DSH世界记忆插件': '记忆与压缩',
  'DSH图文缺陷追踪': '图文缺陷',
  'DSH图文能力索引': '图文能力',
  'GPT语音合成': '语音合成',
  'RVC变声唱歌': '变声唱歌',
  '模型链与路由': '模型链',
  '00-图书馆自身': '图书馆自身',
  '90-本地数字生命': '本地生命',
};

/** 递归找所有项目卡。 */
async function findCards(dir, acc = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      await findCards(p, acc);
    } else if (e.name === '项目卡.md') {
      acc.push(p);
    }
  }
  return acc;
}

/** 递归找指定文件名的文件（项目卡 / 工作日志共用一套走法）。 */
async function findNamed(dir, name, acc = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      await findNamed(p, name, acc);
    } else if (e.name === name) {
      acc.push(p);
    }
  }
  return acc;
}

/**
 * 工作日志解析（2026-11-17）——「这条到底动过没有」的可验证证据。
 *
 * 日志是 append-only、带时间的：
 *   `## 2026-11-05`（日期头）+ ``- `02:35` 做了什么事``
 * 只认带时间的行：没时间的加粗待办分不清是哪一年的，不能拿来当「刚动过」的证据。
 *
 * @returns {{at:number, text:string, project:string}[]} 按时间升序
 */
export function parseWorkLog(md, defaultProject) {
  const out = [];
  let y = null; let mo = null; let d = null;
  for (const raw of String(md).split(/\r?\n/)) {
    const h = /^##\s+(\d{4})-(\d{2})-(\d{2})/.exec(raw);
    if (h) { y = +h[1]; mo = +h[2]; d = +h[3]; continue; }
    if (!y) continue;
    // `11-04 20:xx` / `02:35` / `2026-11-17 18:41`，允许外层加粗
    const m = /^[-*·]\s*(?:\*\*)?`?(?:(\d{4})-)?(?:(\d{1,2})-(\d{1,2})\s+)?(\d{1,2}):(\d{2}|xx)/.exec(raw);
    if (!m) continue;
    const yy = m[1] ? +m[1] : y;
    const mm = m[2] ? +m[2] : mo;
    const dd = m[3] ? +m[3] : d;
    const hh = Math.min(23, +m[4]);
    const mi = m[5] === 'xx' ? 0 : Math.min(59, +m[5]);
    const at = new Date(yy, mm - 1, dd, hh, mi).getTime();
    if (!Number.isFinite(at)) continue;
    // 时间去掉了再当正文：标题里带「18:50」既难看，也会让 `[待推进]` 没法按行首判断
    const rest = raw.slice(m.index + m[0].length).replace(/^[\s*`]+/, '');
    const text = plain(rest.replace(/\*\*/g, ''));
    if (text.length < 4) continue;
    out.push({ at, text, project: projectOf(text) || defaultProject || '' });
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

/**
 * 「动过」证据：日志里出现与标题连续 6 个字相同的片段 → 认为这条被碰过，年龄从那天重算。
 *
 * 为什么用 6 字连续片段而不是分词：待办标题是自然语句，分词器不好装也不稳，
 * 而「连续 6 个字一模一样」已经足够说明在说同一件事（如「尾巴加到30条」）；
 * 短于 6 字的标题（「重启 DSH」之类）宁可不算证据——漏判只是多提醒一次，
 * 误判会让该提醒的永远不提醒。
 *
 * @param {{project?:string,source?:string,title:string}[]} followItems
 * @param {{at:number,text:string,project:string}[]} logs
 * @returns {Record<string,{at:number,why:string}>} followKey → 最近一次证据
 */
export function buildTouches(followItems, logs) {
  const WIN = 6;
  const norm = (s) => String(s).toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, '');
  // 2026-12-18 性能修复：原版给每行日志的**每个偏移**都拼一个 `项目|窗口` 字符串塞进 Map。
  // 工作日志只会越写越长，cpuprofile 实测这个函数吃 600ms CPU + 250ms GC，
  // 而 /api/library 是 12 秒一轮的轮询接口 —— 等于每 12 秒把 Node 主线程按住半秒多。
  // 改成「项目 → 窗口」两级 Map（省掉每次拼接的临时字符串），并在同一行内先跳过重复窗口。
  // 语义不变：仍要求同项目、窗口仍是 6 字、模板句仍按「跨 3 个项目出现」过滤。
  const latest = new Map();       // 项目 → Map(窗口 → {at, why})
  const winProjects = new Map();  // 窗口 → Set(项目)
  for (const l of logs) {
    const t = norm(l.text);
    const p = l.project || '';
    let mine = latest.get(p);
    if (!mine) { mine = new Map(); latest.set(p, mine); }
    const seen = new Set();
    for (let i = 0; i + WIN <= t.length; i += 1) {
      const w = t.slice(i, i + WIN);
      if (seen.has(w)) continue;    // 同一行里重复出现的窗口只记一次（结论与逐次 set 相同）
      seen.add(w);
      const prev = mine.get(w);
      if (!prev || l.at > prev.at) mine.set(w, { at: l.at, why: String(l.text).slice(0, 100) });
      let set = winProjects.get(w);
      if (!set) { set = new Set(); winProjects.set(w, set); }
      set.add(p);
    }
  }
  const isBoilerplate = (w) => (winProjects.get(w)?.size || 0) >= 3;
  const out = {};
  for (const fi of followItems) {
    const t = norm(fi.title);
    if (t.length < WIN) continue;
    const mine = latest.get(fi.project || '');
    if (!mine) continue;
    let best = null;
    for (let i = 0; i + WIN <= t.length; i += 1) {
      const w = t.slice(i, i + WIN);
      if (isBoilerplate(w)) continue;   // 「控制台图书馆」这类跨项目模板句不能当动过证据
      const hit = mine.get(w);
      if (hit && (!best || hit.at > best.at)) best = hit;
    }
    if (best) out[followKey(fi)] = best;
  }
  return out;
}

/**
 * 案例条数。
 * 优先读项目卡里显式写的「案例索引」路径——桥接那 68 条案例库在 D:/qq-bridge，
 * 不在 knowledge/ 下，按同目录猜会漏掉最大的那块资产。
 */
async function caseCount(cardPath, md) {
  const candidates = [];
  const m = /案例索引[^\n]*?`([^`]+index\.json)`/.exec(md || '');
  if (m) candidates.push(m[1].replace(/\\/g, '/'));
  candidates.push(path.join(path.dirname(cardPath), '案例库', 'index.json'));
  for (const cand of candidates) {
    try {
      const j = JSON.parse(await readFile(cand, 'utf8'));
      const list = Array.isArray(j) ? j : (j.cases || j.items || []);
      // 2026-11-26：返回 {count, ids}，ids 给使用次数统计用，与条数同源。
      // 不用函数属性传 ids——项目解析可能并行，共享状态会串台（静默失败）。
      const ids = Array.isArray(list) ? list.map((x) => x && x.id).filter(Boolean) : [];
      if (typeof j.count === 'number') return { count: j.count, ids };
      if (Array.isArray(list)) return { count: list.length, ids };
    } catch { /* 换下一个候选 */ }
  }
  return { count: null, ids: [] };
}

/**
 * 案例使用次数（2026-11-26 老大要「案例沉淀那块也看使用次数」）。
 * 口径必须与上面的案例条数同源：以各项目案例索引里的 id 为准，去 library-hits.json 取 hits，
 * 不能拿台账总数当「案例沉淀」的命中——台账覆盖全库、索引按项目，两本账同屏会打架。
 * 只读容错：缺台账/坏索引一律返回 0，控制台少一格是小事，带崩整页是大事。
 */
async function readCaseUsage(projects) {
  try {
    const hits = JSON.parse(await readFile(CASE_HITS, 'utf8')) || {};
    let used = 0;
    let totalHits = 0;
    let tracked = 0;
    for (const p of projects) {
      for (const id of (p.caseIds || [])) {
        tracked += 1;
        const h = hits[id];
        if (h && Number(h.hits) > 0) { used += 1; totalHits += Number(h.hits); }
      }
    }
    return { used, totalHits, tracked, at: new Date().toISOString() };
  } catch { return { used: 0, totalHits: 0, tracked: 0, at: null }; }
}

/**
 * 经验条目数（2026-11-16）：数项目目录下 经验.md 里 ##/### 小标题。
 * 为什么要这个数：案例库/index.json 自 11-05 起就没人再生成，而这两天真正在写的是 经验.md
 * （桥接 30 条、模型链 37 条），面板只看案例库就会显示"什么都没沉淀"，与事实相反。
 */
async function experienceCount(cardPath) {
  try {
    const md = await readFile(path.join(path.dirname(cardPath), '经验.md'), 'utf8');
    return (md.match(/^#{2,3}\s+\S/gm) || []).length;
  } catch { return 0; }
}

/** 解析单张项目卡。 */
export async function parseCard(cardPath) {
  const md = await readFile(cardPath, 'utf8');
  const sections = splitSections(md);
  const dirName = path.basename(path.dirname(cardPath));

  const h1 = /^#\s+(.+)$/m.exec(md);
  const title = h1 ? plain(h1[1]) : dirName;
  // 「dsh-world-memory · 小吉的记忆与压缩」→ 代号 + 中文名
  const [codeRaw, ...rest] = title.split('·').map((s) => s.trim());
  const code = codeRaw || dirName;
  const subtitle = rest.join(' · ');

  // 一句话描述：第一个引用行
  let desc = '';
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('>')) continue;
    const t = plain(line.slice(1)).replace(/^一句话[:：]\s*/, '');
    if (t.length >= 8) { desc = t; break; }
  }

  const statusSec = pickSection(sections, '当前状态', '现在什么状态');
  const statusRaw = statusSec ? statusSec.body : '';
  const status = firstSentence(statusRaw) || '（卡片未写当前状态）';
  // 状态段里的 ⚠️ 只决定状态色。原来只看前 6 行，加一行说明就会让整卡判成告警，太脆；改为全段扫描。
  const statusWarn = /⚠️/.test(statusRaw);

  /**
   * 「状态段里的 ⚠️」不等于未收尾风险。
   * 写「剩余天花板 / 能力上限 / 已达边界」这类是**已量化的能力边界**，是正常进展的一部分；
   * 把它列进高风险会让风险数虚高、读者对风险脱敏（2026-11-14 第 6 条）。
   * 真故障（链路不通、数据错、跑不起来）不带这些词，仍会进风险区。
   */
  const STATUS_BOUNDARY_RE = /天花板|上限|受限|正常进展|能力边界|已达.{0,8}极|不是未收尾/;

  const nextSec = pickSection(sections, '下一步');
  const allNext = nextSec ? listItems(nextSec.body).filter((i) => !i.done) : [];
  // 已交付：与「待推进」互斥的独立段，同一 listItems 口径但只收完成标记的行。
  // 2026-12-16：分片后主卡只剩指针，改走聚合（主卡段 + 同目录副卡），否则面板显示 0 条。
  const delivered = await collectDelivered(cardPath, md);

  /**
   * 「等人拍板的决策」单独挑出来进风险区。
   * 这类事本身没做完、又卡在需要用户点头上——正是不收尾会一直悬着的风险，
   * 挂在「待推进」里会被当成普通待办，看不见代价。
   */
  const DECISION_RE = /待.{0,8}(确认|定夺|拍板|点头|决定)|需单独确认|勿自动|待用户/;
  const decisions = allNext.filter((i) => DECISION_RE.test(i.text));
  const nextItems = allNext.filter((i) => !DECISION_RE.test(i.text));

  const issueSec = pickIssueSection(sections);
  const issueItems = issueSec ? listItems(issueSec.body) : [];
  // 正文散落的 ⚠️（当前状态里的坑），去重后并入风险；能力边界类说明不算
  const warnItems = statusSec
    ? listItems(statusSec.body).filter((i) => i.warn && !STATUS_BOUNDARY_RE.test(i.text))
    : [];
  const risks = [
    ...issueItems.map((i) => ({ text: i.text, level: 'issue', label: '已知问题', done: i.done })),
    ...warnItems.map((i) => ({ text: i.text, level: 'warn', label: '状态告警', done: i.done })),
    ...decisions.map((i) => ({ text: i.text, level: 'decision', label: '待拍板', done: i.done })),
  ].filter((r) => !r.done);

  // 「最近更新」行 与 卡片 mtime 取较新的一天。
  // 2026-11-16 实据：RVC 卡 00:56 有写入，正文「最近更新」还写 11-14，面板就一直显示 11-14，
  // 看起来像"图书馆不动了"。另外 mtime 必须按**本地时区**取日期，用 toISOString 会把凌晨
  // 的写入算到前一天（东八区 00:56 → UTC 16:56）。
  const upd = /最近更新\**[:：]\s*(\d{4}-\d{2}-\d{2})/.exec(md);
  const bodyDate = upd ? upd[1] : null;
  let mtimeDate = null;
  // 卡片字节数（2026-12-18）：控制台 3D 视图的「楼高」用它，直接量磁盘上的真实字节，
  // 和闸门的 8192 硬顶同一把尺子。拿到 size 就不用再按文本重算一遍。
  let cardBytes = Buffer.byteLength(md, 'utf8');
  try {
    const st = await stat(cardPath);
    cardBytes = st.size;
    const d = st.mtime;
    mtimeDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  } catch {}
  const updatedAt = [bodyDate, mtimeDate].filter(Boolean).sort().pop() || null;
  const caseStats = await caseCount(cardPath, md);
  // 闸门体检（2026-11-28）：够格沉淀 / 缺件原因，与 lib-sink-cases 干跑同源。
  // 只读容错：任何异常都退化成「没体检」，绝不让一个分片坏文件带崩整个图书馆面板。
  const sink = await loadSinkCases().then((m) => m.auditSink(path.dirname(cardPath))).catch(() => null);

  return {
    id: dirName,
    name: ALIAS[dirName] || dirName,
    code,
    subtitle,
    desc,
    status,
    statusLevel: statusWarn ? 'warn' : 'ok',
    next: nextItems.slice(0, 4).map((i) => i.text),
    nextTotal: nextItems.length,
    done: delivered.slice(0, 8),
    doneTotal: delivered.length,
    risks: risks.slice(0, 6),
    riskTotal: risks.length,
    cases: caseStats.count,
    caseIds: caseStats.ids,
    experiences: await experienceCount(cardPath),
    sink,
    updatedAt,
    bytes: cardBytes,
    cardPath,
  };
}

/** 标题 → 项目（按关键词；认不出来就留空，不硬塞）。 */
const PROJECT_HINTS = [
  [/桥接|qq-bridge|QQ/i, 'QQ微信桥接'],
  [/模型链|路由|router|码道|deepseek/i, '模型链与路由'],
  [/RVC|变声/i, 'RVC变声唱歌'],
  [/语音合成|GPT-SoVITS|TTS/i, 'GPT语音合成'],
  [/记忆插件/, 'DSH世界记忆插件'],
  [/图文|图片生成|image/i, 'DSH图文缺陷追踪'],
  [/图书馆|门禁|kb-|rules-sync/i, '00-图书馆自身'],
  [/防渗透|注入/, '防渗透防御'],
];
function projectOf(text) {
  for (const [re, name] of PROJECT_HINTS) if (re.test(text)) return name;
  return '';
}

/**
 * 自动待推进（2026-11-16）：把「没做完的高风险/高价值事项」从两个地方捞出来，
 * 让它们出现在面板待推进里，而不是只躺在聊天记录和管家报告里。
 *   ① 杂项管家 `state/butler/latest.md`「待你拍板」的每一条（P0/P1 判级）
 *   ② 各项目 `经验.md` 里显式带 `[待推进]` 标记的行（老大口头说要修时落这个标记）
 * 仍遵守本文件"纯只读"的约定：只读不写，不改任何卡片或台账。
 */
async function collectAutoNext(projects) {
  const items = [];
  try {
    const md = await readFile('D:/qq-bridge/state/butler/latest.md', 'utf8');
    const at = (/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/.exec(md) || [''])[0];
    const sec = (md.split(/^## 待你拍板[^\n]*$/m)[1] || '').split(/^## /m)[0];
    for (const block of sec.split(/^\d+\.\s+/m).slice(1)) {
      const title = (block.split('\n')[0] || '').replace(/\*\*/g, '').trim();
      if (!title) continue;
      const p0 = /数据|密钥|凭据|不可逆|线上|丢失|泄漏|已发出/.test(title);
      items.push({ source: 'butler', severity: p0 ? 'P0' : 'P1', title: title.slice(0, 120), project: projectOf(title) || 'QQ微信桥接', at });
    }
  } catch {}
  for (const p of projects) {
    try {
      const md = await readFile(path.join(path.dirname(p.cardPath), '经验.md'), 'utf8');
      for (const line of md.split('\n')) {
        // 同日志口径：只认行首标记，正文里提到「[待推进] 这个机制」不算一条待办
        const m = /^(?:#+\s*|[-*·>]\s*)*\[待推进\]\s*(\S.*)$/.exec(line.trim());
        if (!m) continue;
        const title = plain(m[1]).slice(0, 120);
        if (title) items.push({ source: 'remark', severity: 'P1', title, project: p.id, at: '' });
      }
    } catch {}
  }
  // 去重（同项目同标题）
  const seen = new Set();
  return items.filter((i) => {
    const k = `${i.project}|${i.title}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * skill 使用台账（2026-11-24）：`~/.workbuddy/kb/.state/skill-usage.jsonl`，
 * 由 `~/.workbuddy/kb/skill-usage.js`（PreToolUse · matcher=Skill）机械写入。
 *
 * 为什么不写在 index.json 里：
 *   index.json 是「有什么 skill」，台账是「用过几次」——两种东西的写入者不同
 *   （人/脚本 vs 每次调用的 hook）。混在一份文件里，任何一方写都会覆盖另一方。
 *
 * 缺文件、坏行一律当 0 次：控制台显示 0 是小事，整页图书馆打不开是大事。
 */
async function readSkillCandidateCount() {
  try {
    const j = JSON.parse(await readFile(SKILL_CANDIDATES, 'utf8'));
    return Array.isArray(j.candidates) ? j.candidates.length : 0;
  } catch {
    return 0; // 没跑过挖掘脚本 = 0 条候选，不是错误
  }
}

/**
 * 技能体检结果（2026-11-24）：`skill-health.mjs` 扫出来的「照着跑会错」的技能。
 *
 * 这批数字要单独说，别和「候选/未使用」混在一起：
 *   候选 = 该新建；未使用 = 造了没用；失修 = 用了会错。三种毛病三种修法。
 *
 * 文件缺失 → 返回 null（不是 0）。控制台要能区分「检查过、零失修」和
 * 「压根没检查过」——后者显示 0 是假绿，社区口径同样要求「无法确认不得降级为没问题」。
 * @returns {Promise<null | {broken:number, pathDrift:number, generatedAt:string, stale:boolean}>}
 */
async function readSkillHealth() {
  try {
    const j = JSON.parse(await readFile(SKILL_HEALTH, 'utf8'));
    const t = j.totals || {};
    const at = String(j.generatedAt || '');
    // 超过 7 天没刷新 = 体检结果过期，前端提示「数据旧了」而不是当成当前状态
    const stale = !at || (Date.now() - Date.parse(at)) > 7 * 864e5;
    return {
      broken: Number(t.broken) || 0,
      pathDrift: Number(t.pathDrift) || 0,
      generatedAt: at,
      stale,
    };
  } catch {
    return null; // 从没跑过体检
  }
}

async function readSkillUsage() {
  const map = new Map();
  let txt = '';
  try {
    txt = await readFile(SKILL_LEDGER, 'utf8');
  } catch {
    return map;
  }
  for (const line of txt.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const name = String((r && r.skill) || '').trim();
    if (!name) continue;
    const cur = map.get(name) || { count: 0, last: '' };
    cur.count += 1;
    const t = String(r.t || '');
    // ISO 8601 字符串按字典序比较即等价于按时间比较，不必 Date 解析
    if (t > cur.last) cur.last = t;
    map.set(name, cur);
  }
  return map;
}

/**
 * 技能库：knowledge/00-图书馆自身/技能库/index.json（kb-library.mjs 的 skill-new 写的那份）。
 * 只读、缺文件当 0 条 —— 控制台少一个格子是小事，不能让一个坏索引把整页图书馆带崩。
 */
async function readSkills() {
  const dir = path.join(KNOWLEDGE_ROOT, '00-图书馆自身', '技能库');
  try {
    const j = JSON.parse(await readFile(path.join(dir, 'index.json'), 'utf8'));
    const list = Array.isArray(j && j.skills) ? j.skills.filter((s) => s && s.name) : [];
    const usage = await readSkillUsage();
    // ── 先扫宿主目录：算「装了没装」（2026-11-30）────────────────────────
    // 技能卡有两份副本：知识库 `技能库/<name>/`（卡片，未必装）与 `~/.workbuddy/skills/<dir>/`（装了才可能被调用）。
    // index.json 里 62 条含命令卡 / 规则卡，物理上不可能被模型加载；把它们的 0 次也算进「未用过」，
    // 那几条数字就永远不动，卡片上的「N 条未用过」也就不准了。这里先按 frontmatter 的真实 name 建已装集合。
    const dirSkills = [];
    const installedNames = new Set();
    let dirEntries = [];
    try { dirEntries = await readdir(SKILLS_DIR); } catch { dirEntries = []; }
    for (const entry of dirEntries) {
      if (!entry || entry.startsWith('.')) continue; // 跳过 .migration 状态文件
      let md = '';
      try { md = await readFile(path.join(SKILLS_DIR, entry, 'SKILL.md'), 'utf8'); } catch { continue; } // 没 SKILL.md 的目录不是 skill
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
      // 目录名可能带 `__skillhub` 之类后缀，真正对外的名字以 frontmatter 为准
      const fmName = fm ? (/^name:\s*["']?([^"'\r\n]+)/m.exec(fm[1]) || [])[1] : '';
      const name = String(fmName || entry).trim();
      if (!name) continue;
      installedNames.add(name);
      const desc = fm ? (/^description:\s*["']?([^\r\n]+)/m.exec(fm[1]) || [])[1] : '';
      dirSkills.push({
        name,
        when: String(desc || '').replace(/^["']/, '').slice(0, 200),
        body: md.replace(/^---[\s\S]*?---\s*/, '').trim(),
      });
    }
    const out = [];
    for (const s of list) {
      // 正文一起带上：控制台点开格子要看全文，多一次接口就多一处要维护的缓存
      let body = '';
      try {
        const md = await readFile(path.join(dir, String(s.name), 'SKILL.md'), 'utf8');
        body = md.replace(/^---[\s\S]*?---\s*/, '').trim(); // 去掉 frontmatter，只留人读的部分
      } catch { body = ''; }
      out.push({
        name: String(s.name),
        title: String(s.title || s.name),
        when: String(s.when || ''),
        covers: Array.isArray(s.covers) ? s.covers.map(String) : [],
        createdAt: String(s.createdAt || ''),
        // 使用次数：没记录的当 0（新写的 skill 天然是 0，不是错误）
        useCount: (usage.get(String(s.name)) || {}).count || 0,
        lastUsed: (usage.get(String(s.name)) || {}).last || '',
        // installed：这条卡在宿主 skills 目录里真的有文件吗？没有就是「登记了但没装」，永远不会被调用
        installed: installedNames.has(String(s.name)),
        source: 'index',
        body,
      });
    }
    // ── 补并集（2026-11-24）──────────────────────────────────────────────
    // 只读 index.json 会漏掉一大半：本机 skills 目录有 40+ 个，索引只登记了 19 个。
    // 漏掉的 skill 照样会被调用，但它的使用次数没地方挂 —— 用户要的是「每个 skill 用了几次」，
    // 少一条就少一条证据，所以这里把「目录里有、索引没登记」的也带出来，标 source=dir。
    const known = new Set(out.map((s) => s.name));
    // 复用上面那次扫描的结果，不再重复读 50 个 SKILL.md
    for (const d of dirSkills) {
      const name = d.name;
      if (!name || known.has(name)) continue;
      known.add(name);
      out.push({
        name,
        title: name,
        when: d.when,
        covers: [],
        createdAt: '',
        useCount: (usage.get(name) || {}).count || 0,
        lastUsed: (usage.get(name) || {}).last || '',
        installed: true,
        source: 'dir',
        body: d.body,
      });
    }
    // 用过的排前面：这一页要看的是「什么在干活」，不是按登记顺序念名单
    out.sort((a, b) => (b.useCount || 0) - (a.useCount || 0) || String(a.name).localeCompare(String(b.name)));
    return out;
  } catch {
    return [];
  }
}

/**
 * 机制健康三块（2026-12-13）：全部只读小文件 + statSync，绝不在 12 秒重绘里跑重活。
 * 任何异常都退化成 safe 默认值，绝不让一个坏文件带崩图书馆面板。
 */
async function readMechanismHealth() {
  const safe = {
    recon: { ok: false, pendingCount: null, total: 0, ageMin: null, pending: [] },
    codeFresh: { ok: false, stale: null, detail: '' },
    todoOpen: null,
  };
  // ① 对账快照：只读几百字节的快照文件；快照过期(>6h)标黄提示刷新，控制台不自己跑重活
  try {
    const raw = await readFile(RECON_SNAPSHOT, 'utf8');
    const j = JSON.parse(raw);
    const ageMin = Number.isFinite(j.at) ? Math.round((Date.now() - Number(j.at)) / 60000) : null;
    safe.recon = {
      ok: j.ok === true,
      pendingCount: Number.isFinite(j.pendingCount) ? j.pendingCount : null,
      total: Number.isFinite(j.total) ? j.total : 0,
      ageMin,
      stale: ageMin != null && ageMin > 360,
      pending: Array.isArray(j.pending) ? j.pending.slice(0, 8) : [],
      error: j.error || null,
    };
  } catch {}
  // ② 代码生效检测：崩溃留痕模块 mtime 晚于最后一次留痕 → 新代码没被运行中的守护加载过
  try {
    const libM = statSync(CRASH_RECEIPT_LIB).mtimeMs;
    let lastExitAt = 0;
    try {
      const lines = (await readFile(EXITS_LOG, 'utf8')).trim().split('\n');
      for (let i = lines.length - 1; i >= 0 && i >= lines.length - 5; i--) {
        try { const r = JSON.parse(lines[i]); if (Number.isFinite(r.at)) { lastExitAt = Number(r.at); break; } } catch {}
      }
    } catch {}
    const stale = lastExitAt > 0 && libM > lastExitAt;
    safe.codeFresh = {
      ok: true,
      stale,
      detail: stale
        ? '崩溃留痕模块已更新，但运行中的守护仍是旧代码——需重启 dsh-guard 才生效'
        : (lastExitAgeText(lastExitAt) || '留痕模块与守护版本一致'),
      libMtime: libM ? new Date(libM).toISOString() : null,
      lastExitAt: lastExitAt || null,
    };
  } catch {}
  // ③ 待拍板 open 数：台账全 done 时给 0，这个文件 47KB 直接读没事
  try {
    const j = JSON.parse(await readFile(OWNER_TODO, 'utf8'));
    const arr = Array.isArray(j) ? j : (j.items || j.todos || []);
    safe.todoOpen = arr.filter((x) => (x.status || x.state) === 'open').length;
  } catch {}
  return safe;
}

function lastIncomingAtText(ms) {
  if (!Number.isFinite(Number(ms)) || !Number(ms)) return '';
  const h = Math.round((Date.now() - Number(ms)) / 3600000);
  return h < 1 ? '刚刚' : `${h}h 前`;
}
function lastExitAgeText(at) {
  return Number.isFinite(Number(at)) && Number(at) > 0 ? lastIncomingAtText(Number(at)) : '';
}

/** 全量索引。 */
// 构建结果短缓存（2026-12-18）：见 buildLibrary 里的说明
// 2026-12-25：3 秒 → 30 秒（用户报「点开某一块要十几秒」）。3 秒合并窗口太短：
// 控制台一开有首屏预热 + 切页 + 12 秒轮询三处并发，人点一次面板平均间隔远超 3 秒，
// 于是几乎每次点击都实打实付一次 4.7 秒全量重建（1220 个 md、8.9 MB）。卡片是人手写的，
// 半分钟旧不影响核对；要强制看磁盘现状传 { force: true }。
const LIB_CACHE_MS = 30000;

/**
 * 项目管理成熟度（2026-12-19）：六维实测，算法在 ~/.workbuddy/kb/pm-maturity.mjs，
 * 分数由文件事实和阈值算出，不允许手工调（用户明确反对虚高打分）。
 * 单独 60 秒缓存：它要递归扫 21 张项目卡 + 3 个案例索引，别塞进 3 秒一次的库刷新里拖慢首屏。
 * 拿不到就返回 { total: null, error }，前端显示「未测」，不许当成 0 分骗人。
 */
let _pmCache = null;
let _pmAt = 0;
async function readMaturity() {
  if (_pmCache && Date.now() - _pmAt < 60000) return _pmCache;
  try {
    const file = path.join(HOME, '.workbuddy', 'kb', 'pm-maturity.mjs');
    // 2026-12-19：ESM 的 import 按 URL 缓存，改了 pm-maturity.mjs 这里仍旧拿旧模块
    // （实测控制台药丸一直显示 4.4/结构 3.8，命令行跑同一份文件却已是 4.5/4.7）。
    // 用 mtime 当 query 做 cache-bust：文件没改就复用，一改就换新实例。
    let stamp = 0;
    try { stamp = Math.floor(statSync(file).mtimeMs); } catch { /* 拿不到就按 0 走 */ }
    const mod = await import(pathToFileURL(file).href + '?m=' + stamp);
    _pmCache = mod.computeMaturity();
    _pmAt = Date.now();
    return _pmCache;
  } catch (e) {
    return { total: null, error: String((e && e.message) || e) };
  }
}

// 2026-12-27：缓存口径改由 scripts/lib/swr-cache.mjs 统一管（过期先返旧值、后台重建）。
// 现场证据：/api/library 实测 avg 2719ms、5/5 超 1 秒；本函数一次全量 3.4~4.7 秒，
// 前端 12 秒轮询、缓存只有 30 秒 —— 每 3 次轮询就撞一次冷启动。
// 缓存与并发合并都在 swr-cache 里：过期先返旧值、重建在后台，绝不并发重建；
// force:true 仍然绕过缓存当场重建（人工核对用）。
async function buildLibraryCore() {
  const cards = await findCards(KNOWLEDGE_ROOT);
  const skills = await readSkills();
  // 并行解析：每张卡要读卡 + 副卡 + 经验 + 案例索引，串行 21 张等于把 0.5 秒 IO 白等一遍
  const projects = await Promise.all(cards.map(async (c) => {
    try { return await parseCard(c); } catch (e) {
      return { id: path.basename(path.dirname(c)), name: path.basename(path.dirname(c)), error: String(e && e.message) };
    }
  }));
  // ── 稳定 ID + 一句话概述（kb-card-id.mjs 签发，登记在 .state/card-ids.json）──
  //    为什么：卡改名/搬家后靠路径认人必断；DITA 那套 topic @id 就是解决这个的。
  //    这里只**读**登记表，不写库；缺了就留空，前端自行降级。
  let idReg = {};
  try { idReg = JSON.parse(await readFile(path.join(KNOWLEDGE_ROOT, '.state', 'card-ids.json'), 'utf8')); } catch { /* 没登记过就用空表 */ }
  const idByRel = new Map();
  for (const [kid, v] of Object.entries(idReg)) {
    if (v && v.path) idByRel.set(String(v.path).replace(/\\/g, '/'), { id: kid, summary: String(v.summary || ''), title: String(v.title || '') });
  }
  for (const p of projects) {
    if (!p.cardPath) continue;
    const rel = path.relative(KNOWLEDGE_ROOT, p.cardPath).replace(/\\/g, '/');
    const hit = idByRel.get(rel);
    p.cardId = hit ? hit.id : '';
    p.blurb = hit && hit.summary && !/^（待补/.test(hit.summary) ? hit.summary : '';
  }
  const autoItems = await collectAutoNext(projects);
  // ── 工作日志（2026-11-17）：两件事都用它 ────────────────────────────────
  //   ① 捞 `[待推进]` 标记：agent 在日志里写下的「建议/待办」，没落卡也能进待跟进；
  //   ② 当「动过」证据：日志行提到某条待跟进 → 年龄从被提到那刻重新算。
  const nameByDir = new Map(projects.map((p) => [p.id, p.name]));
  const idByName = new Map(projects.map((p) => [p.name, p.id]));
  const logs = [];
  for (const wp of await findNamed(KNOWLEDGE_ROOT, '工作日志.md')) {
    const base = path.basename(path.dirname(wp));
    const proj = nameByDir.get(base) || base;
    try { logs.push(...parseWorkLog(await readFile(wp, 'utf8'), proj)); } catch { /* 单份坏掉不影响其它 */ }
  }
  for (const l of logs) {
    // 必须**行首**就是标记：日志正文里提到「[待推进] 这个机制」不算一条待办
    const mt = /^\[待推进\]\s*(\S.*)$/.exec(l.text);
    if (!mt) continue;
    const title = mt[1].trim().slice(0, 120);
    if (title.length >= 4) autoItems.push({ source: 'log-idea', severity: 'P1', title, project: l.project || '', at: '' });
  }
  for (const p of projects) {
    const mine = autoItems.filter((i) => i.project === p.name || i.project === p.id);
    p.autoNext = mine.length;
    p.autoItems = mine.slice(0, 6);
  }
  // ── 待跟进台账（2026-11-17）──────────────────────────────────────────────
  // 把「手动登记 / 待推进 / 风险 / 管家待拍板 / [待推进] 标记」统一登记，算出每条挂了多久。
  // 条目被完成（从卡上删掉）或改写 → key 变了/消失了，台账自然重置，不会被误报成「挂了很久」。
  const manualItems = (await loadManual())?.items || [];
  const raw = [];
  // 手动登记排最前：同一标题在卡上也挂着时，以用户自己登记的为准
  for (const m of manualItems) {
    raw.push({
      project: idByName.get(m.project) || m.project || '',
      source: 'manual',
      title: m.title,
      firstSeenAt: Number(m.createdAt) || undefined,
      // 监察组到期转来的：不等 12 小时门槛，登记即进「待跟进」
      forceStale: !!m.forceStale,
      watchId: m.watchId || undefined,
    });
  }
  for (const p of projects) {
    // project 一律用目录名（= 日志里的项目名）：卡片显示名是别名（「QQ 桥接」），
    // 拿别名去和日志比对永远对不上，「动过」证据会静默失效。
    for (const text of (p.next || [])) raw.push({ project: p.id || p.name, source: 'card-next', title: text });
    for (const r of (p.risks || [])) raw.push({ project: p.id || p.name, source: 'card-risk', title: r.text });
  }
  for (const i of autoItems) raw.push({ project: i.project, source: i.source, title: i.title });
  const pairSeen = new Set();
  const followItems = raw.filter((i) => {
    const k = `${i.project}|${String(i.title).trim()}`;
    if (pairSeen.has(k)) return false;   // 同一条从两个来源各捞一次，只留一条
    pairSeen.add(k);
    return true;
  });
  const touched = buildTouches(followItems, logs);
  const aged = ageFollowups({ items: followItems, ledger: await loadLedger(), touched });
  if (aged.changed) await saveLedger(aged.ledger);
  const followUps = aged.items
    .filter((i) => i.stale && !i.dismissed)
    .sort((a, b) => b.ageHours - a.ageHours)
    .slice(0, 12)
    .map((i) => ({
      key: i.key,
      project: nameByDir.get(i.project) || i.project,
      source: i.source,
      title: i.title,
      ageHours: i.ageHours,
      since: new Date(i.firstSeenAt).toISOString(),
    }));
  // 已处理的最近几条：面板给一个「恢复」出口，防止误点一下这条就永远静音
  const dismissedFollowUps = aged.items
    .filter((i) => i.dismissed)
    .sort((a, b) => (b.dismissedAt || 0) - (a.dismissedAt || 0))
    .slice(0, 8)
    .map((i) => ({
      key: i.key,
      project: nameByDir.get(i.project) || i.project,
      title: i.title,
      dismissedAt: i.dismissedAt ? new Date(i.dismissedAt).toISOString() : null,
    }));
  // 有风险/有下一步的排前面，其次按最近更新
  projects.sort((a, b) => {
    const score = (p) => (p.riskTotal ? 100 : 0) + (p.nextTotal ? 10 : 0);
    return score(b) - score(a) || String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
  // 技能体检先落地再算：totals 里要给出「失修几个」，控制台才不只会说「46 个技能」这种自夸数字
  const skillHealth = await readSkillHealth();
  // 案例使用次数：与各项目案例索引同源（caseIds 来自同一个 caseCount），不是 library-hits 的全局总数
  const caseUsage = await readCaseUsage(projects);
  // 机制健康三块（2026-12-13）：对账快照 / 代码生效 / 待拍板数，全是轻量只读
  const mechHealth = await readMechanismHealth();
  const result = {
    ok: true,
    generatedAt: new Date().toISOString(),
    root: KNOWLEDGE_ROOT,
    projects,
    skills,
    openItems: autoItems,
    followUps,
    dismissedFollowUps,
    totals: {
      projects: projects.length,
      risks: projects.reduce((n, p) => n + (p.riskTotal || 0), 0),
      pending: projects.reduce((n, p) => n + (p.nextTotal || 0), 0),
      // 已交付（2026-12-07）：项目卡「已交付」段里带完成标记的行数之和。
      // 与 pending/risks 同源同口径，不靠 anywhere 关键词猜，改段名即归零。
      delivered: projects.reduce((n, p) => n + (p.doneTotal || 0), 0),
      autoPending: autoItems.length,
      followUps: followUps.length,
      cases: projects.reduce((n, p) => n + (p.cases || 0), 0),
      // 案例使用：tracked=纳入统计的案例数，used=被用过的条数，totalHits=累计命中次数
      caseUses: caseUsage.totalHits,
      caseIdle: Math.max(0, caseUsage.tracked - caseUsage.used),
      caseTracked: caseUsage.tracked,
      experiences: projects.reduce((n, p) => n + (p.experiences || 0), 0),
      // 闸门体检（与 lib-sink-cases 同源）：够格可沉淀条数 / 因缺件被拦下的条数。
      sinkReady: projects.reduce((n, p) => n + (p.sink?.ready || 0), 0),
      sinkMissing: projects.reduce((n, p) => n + Object.values(p.sink?.missing || {}).reduce((a, b) => a + b, 0), 0),
      // 绑定态（11-28）：够格里有多少真绑到测试、能入库；多少还欠提案。
      sinkBound: projects.reduce((n, p) => n + (p.sink?.bound || 0), 0),
      // 闸门的分母（2026-12-02）：闸门实际审了多少条经验条目（分片 + 经验.md 内联）。
      // 没有这个数，面板只显示「够格 73」时人无法判断 73 是多还是少 ——
      // 而面板另一个数「经验原文」只数 经验.md 的 H2/H3 标题（多数项目 经验.md 只是索引页），
      // 两个数不是一个集合，并排放会自相矛盾（实测：00-图书馆自身「经验原文 25 · 闸门 98」）。
      sinkTotal: projects.reduce((n, p) => n + (p.sink?.total || 0), 0),
      // 已入库（与案例库标题重复）条数：语义是「这条已经是案例了」，不是「这条不合格」。
      sinkDup: projects.reduce((n, p) => n + (p.sink?.dup || 0), 0),
      sinkUnbound: projects.reduce((n, p) => n + (p.sink?.unbound || 0), 0),
      skills: skills.length,
      // 已装到宿主 skills 目录的条数：只有这些才可能被模型加载 / 被调用。
      // index.json 里的命令卡、规则卡是给人看的备忘，物理上不可能进模型，不能算进「未用过」。
      skillsInstalled: skills.filter((s) => s.installed).length,
      // 累计调用次数（跨所有 skill）与「从没被用过」的条数：一眼看出技能库有没有在干活
      skillUses: skills.reduce((n, s) => n + (s.useCount || 0), 0),
      // 未用过只统计「装了但没调用过」的，口径才对得上「装了等于没装」这个真问题
      skillsIdle: skills.filter((s) => s.installed && !s.useCount).length,
      // 重复性工作候选数：由 ~/.workbuddy/kb/skill-candidates.mjs 数出来，>0 才值得动手指固化
      skillCandidates: await readSkillCandidateCount(),
      // 失修技能数：skill-health.mjs 扫出「照着跑会出错」的条数。null = 从没检查过，
      // 和 0（检查过、全绿）是两回事，前端要分开显示，否则没检查会被当成没问题。
      skillBroken: skillHealth ? skillHealth.broken : null,
      skillPathDrift: skillHealth ? skillHealth.pathDrift : null,
      skillHealthAt: skillHealth ? skillHealth.generatedAt : null,
      skillHealthStale: skillHealth ? skillHealth.stale : null,
      // 机制健康（2026-12-13）：崩溃对账 / 代码生效 / 待拍板，给控制台「机制健康」面板
      mech: mechHealth,
      // 项目管理成熟度（2026-12-19）：六维实测 + 最短板，库页顶行显示
      pm: await readMaturity(),
    },
  };
  return result;
}

// 对外就是这一个入口：缓存口径全在 swr-cache 里（新鲜直返、过期先返旧值、force 当场重建）。
export const buildLibrary = makeSwr({ ttlMs: LIB_CACHE_MS, build: () => buildLibraryCore() });

// 直接运行时：打印 JSON（供人工核对 / 调试）
// argv[1] 在 `node -e "import(...)"` 里是 undefined，先兜住再比（2026-11-17 实测踩到）
if ((process.argv[1] && import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}`) ||
    process.argv[1]?.endsWith('library-index.mjs')) {
  const data = await buildLibrary();
  console.log(JSON.stringify(data, null, 2));
}
