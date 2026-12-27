#!/usr/bin/env node
/**
 * lib-sink-proposals.mjs —— 回归提案草案生成器（2026-12-02）
 *
 * 干什么：把「够格但没绑真测试」的条目逐条配上**候选回归脚本**，输出成一份可审阅的草案。
 *
 * 为什么只出草案、不写库：
 *   提案一旦写进 .regression-suggest.json，案例就会绑到那个测试。绑错测试 = 回归「假绿」
 *   （用例跑了，但测的不是这件事），比不绑更危险 —— 面板上的「可入库」会变成一句假话。
 *   所以候选是机器猜的，必须人核过再落库。本脚本默认**不写** .regression-suggest.json。
 *
 * 候选池按**项目代码根**取（2026-12-02 实测）：
 *   · QQ 侧项目的真回归脚本在 /srv/qq-bridge\scripts\test-*.mjs → 候选可直接落提案；
 *   · kb 侧项目（00-图书馆自身，代码根 ~/.workbuddy/kb）的真回归脚本在**代码根本身**
 *     （test-kb-*.mjs），而提案机制只会把值写成 scripts/xxx → 机制上绑不上。
 *     草案照样给候选（那才是对的文件），但明确标注「机制不支持直接绑」。
 *
 * 打分口径：复用检索评测那一套（kb-eval-lib.cjs 的 bigrams + coverage），不另造相似度；
 *   先剔掉「在太多脚本里出现过」的通用 2-gram（df > 5% 的候选数），再算覆盖率。
 *
 * 用法：
 *   node scripts/lib-sink-proposals.mjs                  # 打印草案（并写 state/ 下的草案文件）
 *   node scripts/lib-sink-proposals.mjs --out=<file.md>  # 指定草案文件位置
 *   node scripts/lib-sink-proposals.mjs --no-out         # 只打印不落文件
 *   node scripts/lib-sink-proposals.mjs --json           # 机读
 *   node scripts/lib-sink-proposals.mjs --pool=<dir>     # 覆盖候选池（默认按项目代码根取）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { auditSink, findProjectDirs, KNOWLEDGE_ROOT, projectCodeRoot } from './lib-sink-cases.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require2 = createRequire(import.meta.url);

/** 相似度判据的唯一真源（kb 侧 kb-eval-lib.cjs）；读不到就退回本地同式实现。 */
function loadEvalLib() {
  for (const p of [
    process.env.KB_EVAL_LIB,
    '/home/user/.workbuddy/kb/kb-eval-lib.cjs',
    'D:/agent-data/.workbuddy/kb/kb-eval-lib.cjs',
  ].filter(Boolean)) {
    try { return require2(p); } catch { /* 试下一个 */ }
  }
  return null;
}

export function makeScorer() {
  const lib = loadEvalLib();
  const bigrams = lib && typeof lib.bigrams === 'function'
    ? lib.bigrams
    : (t) => { const s = String(t || '').replace(/\s+/g, '').toLowerCase(); const out = new Set(); for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2)); return out; };
  const coverage = lib && typeof lib.coverage === 'function'
    ? lib.coverage
    : (a, b) => { let inter = 0; for (const x of a) if (b.has(x)) inter++; return a.size ? inter / a.size : 0; };
  return { bigrams, coverage, fromLib: !!(lib && lib.bigrams) };
}

/** 候选脚本池：只认 test-*.mjs/js/cjs（绑不存在的脚本 = 假绑定，宁可没有） */
export function listCandidates(pool) {
  let names = [];
  try { names = fs.readdirSync(pool); } catch { return []; }
  // test- 后面至少要有一个字符：光秃秃的「test-.mjs」不是测试脚本，收进来等于给了个假候选
  return names.filter((f) => /^test-.+\.(mjs|js|cjs)$/.test(f)).sort();
}

/** 项目代码根（从项目卡的 **代码** 字段读）—— 判据真源在 lib-sink-cases.mjs，这里只转出别名，
 *  免得同一份正则抄两遍（抄两遍就会一头改一头不改）。 */
export const projectRootOf = projectCodeRoot;

/**
 * 候选池：按项目代码根取（2026-12-02 修：代码根可能是**文件**，也可能要往上找一层）。
 *   · <代码根>/scripts 存在 → 用它（QQ 侧项目：真回归脚本都在这儿）
 *   · 代码根是文件（如 config.json / src/xxx.js）→ 取它的目录，再往上找 3 层看有没有 scripts/
 *   · 都没有 → 用代码根本身（kb 侧项目：test-kb-*.mjs 直接躺根下）
 * bindable 的真判据：**候选文件所在目录 == 桥接 scripts/ 目录**，因为提案机制只认那儿的脚本名。
 */
export const BRIDGE_SCRIPTS = path.join(ROOT, 'scripts');

export function poolFor(root) {
  const fallback = { dir: BRIDGE_SCRIPTS, mode: 'scripts', bindable: true, note: '卡里没写代码根 → 退回桥接 scripts/' };
  if (!root) return fallback;
  let base = root;
  try {
    if (!fs.existsSync(base)) return { ...fallback, note: '代码根不存在 → 退回桥接 scripts/' };
    if (fs.statSync(base).isFile()) base = path.dirname(base);
  } catch { return fallback; }
  let cur = base, depth = 0, found = '';
  while (cur && depth < 3) {
    const s = path.join(cur, 'scripts');
    try { if (fs.statSync(s).isDirectory()) { found = s; break; } } catch { /* 继续往上找 */ }
    cur = path.dirname(cur); depth += 1;
  }
  const dir = found || base;
  const bindable = path.resolve(dir).toLowerCase() === path.resolve(BRIDGE_SCRIPTS).toLowerCase();
  const mode = path.basename(dir).toLowerCase() === 'scripts' ? 'scripts' : 'root';
  return { dir, mode, bindable, note: found ? '代码根往上找到的 scripts/' : (mode === 'root' ? '代码根本身（没有 scripts/ 子目录）' : '') };
}

/**
 * 给一条待绑条目找候选脚本（覆盖率口径，与检索评测同式）。
 * 关键：**先把通用词剔掉**（2026-12-02 实测）：
 *   原版拿全部 2-gram 去比，通用中文 2-gram（「时候」「的关」…）在几百个脚本里到处都有，
 *   于是谁都能拿 0.10 的分 —— 草案全是噪音，人根本没法用。
 *   修法：算每个词的文档频次，只保留**有区分度且候选池里真出现过**的词
 *   （1 ≤ df ≤ max(3, 5% × 候选数)）再算覆盖率。df=0 的词留着只会稀释分，df 太大的词是噪音。
 *   打分公式仍是 kb-eval-lib 的 coverage（不另造相似度），只是把噪音词从查询侧去掉。
 */
export function candidatesFor(queryText, poolFiles, tokensOf, coverage, top, df) {
  const all = tokensOf(queryText);
  if (!all.size) return [];
  const n = poolFiles.length || 1;
  const dfLimit = Math.max(3, Math.ceil(n * 0.05));
  const q = new Set();
  for (const t of all) {
    if (!df || !df.get) { q.add(t); continue; }
    const d = df.get(t) || 0;
    // df = 0 的词（候选池里压根没出现过的词）只会稀释覆盖率 —— 留着只会让分变低，不代表相关
    // df > 上限的词是通用词，谁都能命中 —— 剔掉
    if (d >= 1 && d <= dfLimit) q.add(t);
  }
  if (!q.size) return [];
  const scored = [];
  for (const f of poolFiles) {
    const s = coverage(q, f.tokens);
    if (s > 0) scored.push({ file: f.name, score: Number(s.toFixed(3)) });
  }
  scored.sort((a, b) => (b.score - a.score) || a.file.localeCompare(b.file));
  return scored.slice(0, top || 3);
}

/** 读案例库旁的回归提案文件（现有提案，用来提示「状态不对」那类） */
function readSuggest(file) {
  const out = {};
  try {
    const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const x of (Array.isArray(arr) ? arr : [])) out[String(x.id)] = x;
  } catch { /* 没有或坏了：当作没有提案 */ }
  return out;
}

/** 生成草案（只读：不写 .regression-suggest.json） */
export async function buildDraft(opts) {
  const o = opts || {};
  const root = o.root || KNOWLEDGE_ROOT;
  const top = o.top || 3;
  const scorer = makeScorer();
  const poolCache = new Map();
  const poolForDir = (dir) => {
    if (poolCache.has(dir)) return poolCache.get(dir);
    const info = o.pool ? { dir: o.pool, mode: 'forced', bindable: true } : poolFor(projectRootOf(dir));
    const names = listCandidates(info.dir);
    const files = names.map((name) => {
      let head = '';
      try { head = fs.readFileSync(path.join(info.dir, name), 'utf8').slice(0, 2000); } catch { head = ''; }
      return { name, tokens: scorer.bigrams(name + '\n' + head) };
    });
    const df = new Map();
    for (const f of files) for (const t of f.tokens) df.set(t, (df.get(t) || 0) + 1);
    const val = { info, names, files, df };
    poolCache.set(dir, val);
    return val;
  };
  const dirs = await findProjectDirs(root);
  const projects = [];
  for (const dir of dirs) {
    const pool = poolForDir(dir);
    // 绑定判定必须跟面板**同一个池**（桥接 scripts/），否则草案的「待绑条数」和面板对不上
    // （2026-12-02 实测：草案 58 vs 面板 42）。候选池只用来「猜脚本」，不参与判定。
    const a = await auditSink(dir).catch(() => null);
    if (!a || !Array.isArray(a.unboundList) || !a.unboundList.length) continue;
    const suggestFile = path.join(path.dirname(a.indexFile || ''), '.regression-suggest.json');
    const suggest = readSuggest(suggestFile);
    const ownNames = new Set(pool.names);
    const items = a.unboundList.map((u) => ({
      id: u.id,
      title: u.title,
      symptom: u.symptom || '',
      reason: u.reason,
      detail: u.detail,
      existing: suggest[u.id] || null,
      // 提案里指名的脚本是不是**在项目自己的代码根下真实存在**？
      // 存在但不在桥接 scripts/ → 不是「脚本不存在」，是「机制认不到那个池」（kb 侧项目典型）。
      ownHasScript: (() => {
        const s = suggest[u.id];
        if (!s) return false;
        const cand = s.status === 'propose' ? s.primary : s.status === 'keep' ? s.existing : '';
        if (!cand) return false;
        return ownNames.has(path.basename(String(cand)));
      })(),
      candidates: candidatesFor(u.title + ' ' + (u.symptom || ''), pool.files, scorer.bigrams, scorer.coverage, top, pool.df),
    }));
    projects.push({
      project: path.basename(dir),
      codeRoot: projectRootOf(dir),
      poolDir: pool.info.dir,
      poolMode: pool.info.mode,
      poolNote: pool.info.note || '',
      poolCount: pool.names.length,
      bindable: pool.info.bindable,
      indexFile: a.indexFile,
      suggestFile,
      count: items.length,
      items,
    });
  }
  return {
    at: new Date().toISOString(),
    scorerFromLib: scorer.fromLib,
    projects,
    total: projects.reduce((n, p) => n + p.count, 0),
  };
}

const REASON_CN = { 'no-proposal': '缺回归提案', 'script-missing': '提案脚本不存在', 'bad-status': '提案状态不对' };
const WEAK = 0.25;   // 最高分低于它就算弱候选（机器猜的，宁可说没把握）

export function draftMarkdown(d) {
  const L = [];
  L.push('# 回归提案草案（机器猜，必须人核）');
  L.push('');
  L.push('- 生成：' + String(d.at).slice(0, 16).replace('T', ' '));
  L.push('- 打分：条目「标题+症状」的 2-gram 被「脚本名 + 正文前 2000 字」的 2-gram 覆盖的比例（与检索评测同一套 kb-eval-lib，已剔掉在 5% 以上脚本里都出现的通用词）');
  L.push('- 待绑条目总数：' + d.total + '（' + d.projects.length + ' 个项目）');
  L.push('- 最高分 < ' + WEAK + ' 的算**弱候选**：宁可说没把握，也不给一个像样的错答案');
  L.push('');
  L.push('> ⚠ **这些候选是机器猜的。** 提案写进 .regression-suggest.json 后，案例就会绑到那个测试；');
  L.push('> 绑错测试 = 回归「假绿」（用例跑了，但测的不是这件事），比不绑更危险。**落库前逐条人核。**');
  L.push('> 本脚本**不写** .regression-suggest.json，只出草案。');
  L.push('');
  for (const p of d.projects) {
    L.push('## ' + p.project + '（' + p.count + ' 条待绑）');
    L.push('');
    L.push('- 代码根：' + (p.codeRoot || '（卡里没写）') + '｜候选池：' + p.poolDir + '（' + p.poolMode + '）' + (p.poolNote ? '｜' + p.poolNote : ''));
    L.push('- 候选池里的 test-* 脚本：' + (p.poolCount || 0) + ' 个');
    if (!p.bindable) {
      L.push('- ℹ **这个项目的候选脚本不在桥接 `' + BRIDGE_SCRIPTS + '` 里** —— 机制已支持跨根：只要脚本在本项目卡 **代码** 根下真实存在，就能绑上（记绝对路径）。');
    }
    L.push('- 提案文件：`' + p.suggestFile + '`');
    L.push('');
    L.push('| 提案 id | 条目 | 缺什么 | 候选脚本（覆盖分） |');
    L.push('|---|---|---|---|');
    for (const it of p.items) {
      const top1 = it.candidates.length ? it.candidates[0].score : 0;
      const cands = !it.candidates.length
        ? (p.poolCount ? '（没找到候选，得自己指定）' : '（候选池里没有 test-* 文件，绑不了）')
        : (top1 < WEAK ? '⚠ 弱候选 ' : '') + it.candidates.map((c) => c.file + ' (' + c.score + ')').join(' · ');
      let why = (REASON_CN[it.reason] || it.reason) + (it.existing ? '（现提案 status=' + (it.existing.status || '空') + '）' : '');
      if (it.ownHasScript) why += '｜提案脚本在本项目代码根下**真实存在**，但机制只认桥接 scripts/ → 绑不上的是机制，不是脚本';
      L.push('| ' + it.id + ' | ' + String(it.title).replace(/\|/g, '／') + ' | ' + why + ' | ' + cands + ' |');
    }
    L.push('');
  }
  L.push('## 怎么落库');
  L.push('');
  L.push('逐条挑一个候选（或自己指定脚本名），往对应案例库旁的 `.regression-suggest.json` 里加一条：');
  L.push('');
  L.push('> ℹ **机制已支持跨根（2026-12-02）**：提案值如果在本项目卡 **代码** 根下真实存在，也能绑上（脚本记绝对路径）。');
  L.push('> 所以「机制绑不上」现在只表示「那个池不在机制认的池里」，**不代表写不了提案** —— 写上人核过的脚本即可。');
  L.push('> 注意：跨根解析只在项目卡声明的代码根内生效，根外的路径一律不认（越界 = 假绑定）。');
  L.push('');
  L.push('```json');
  L.push('{ "id": "<提案 id>", "status": "propose", "primary": "<脚本名，不带 scripts/>", "proposedBy": "2026-12-02 提案草案（人确认）" }');
  L.push('```');
  L.push('');
  L.push('落完干跑验证：`node scripts/lib-sink-cases.mjs --project <项目名>`，看绑上的条数是否变多。');
  L.push('（脚本名必须是候选池里**真实存在**的文件，绑不存在的脚本等于假绑定。）');
  return L.join('\n');
}

const isMain = (function () {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { try { return fs.realpathSync(p); } catch { return path.resolve(p); } } };
  return real(argv1) === real(fileURLToPath(import.meta.url));
})();

if (isMain) {
  const argv = process.argv.slice(2);
  const argOf = (name, dflt) => {
    const hit = argv.find((a) => a.startsWith('--' + name + '='));
    return hit ? hit.slice(name.length + 3) : dflt;
  };
  const d = await buildDraft({ pool: argOf('pool', '') || undefined });
  const md = draftMarkdown(d);
  if (argv.includes('--json')) console.log(JSON.stringify(d, null, 2));
  else console.log(md);
  if (!argv.includes('--no-out')) {
    const outFile = argOf('out', path.join(ROOT, 'state', 'regression-proposals-draft.md'));
    try {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, md, 'utf8');
      console.error('[proposals] 草案已写：' + outFile);
    } catch (e) {
      console.error('[proposals] 草案写不了：' + String((e && e.message) || e));
    }
  }
}
