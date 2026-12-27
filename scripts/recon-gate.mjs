#!/usr/bin/env node
/**
 * recon-gate.mjs — 开工调研记录闸（2026-12-22；2026-12-24 由"验签字"改"验笔迹"）
 *
 * 倒逼开工前先查本地现状 + 社区口径。提交闸校验本单代码改动是否有一份
 * 新鲜、真抓过、能自证的调研记录；缺则拒交。
 *
 * 2026-12-24 为什么重写校验（老大问「每轮还是不去查社区」）：
 *   旧版只验 community.finding/source 非空。实测手打「社区口径：MDN 说该走外部 src」
 *   + source「MDN」就能过 —— 那是编的，MDN 那页没这句。闸拦得住「忘写」，拦不住「编」。
 *   现在改为：来源必须由 recon-record.mjs 真抓一次、正文落盘，闸自己拿 quote
 *   去正文里 grep（剥标签后归一比对），对不上就拒。全程不联网。
 *   社区依据：olostep 的 ID→Quote→Support 三层 / framers citation-check
 *   「words stand on its page」/ DEV.to「never let the model write a reference
 *   it did not get from a tool」。
 *
 * 口径：
 *   · 只对代码/脚本/钩子校验；纯文档、配置（.md/.txt/.json/.toml/.yaml/.lock 等）豁免。
 *   · 记录落 state/recon/*.json，必须含 community{quote(≥20字), source, bodyFile, fetched}。
 *   · 本单【每个】代码文件都要被某条记录覆盖（every，不是 some）。
 *   · 新鲜度：at 在 2h 内（RECON_WINDOW_MS 可调）。
 */
import fs from 'node:fs';
import path from 'node:path';

export const RECON_DIR = 'state/recon';
export const WINDOW_MS = Number(process.env.RECON_WINDOW_MS || 2 * 60 * 60 * 1000);
export const MIN_QUOTE = 20;
/**
 * 同一条引文(来源+原句)全库最多被多少条记录用过。
 *
 * 2026-12-26 为什么加（老大反复问「为什么做任务还是不怎么去查社区」）：
 *   闸从 12-24 起能拦「编造」——quote 必须能在落盘的正文里 grep 到。但它拦不住「敷衍」：
 *   实测 state/recon/ 469 条记录里，`https://nodejs.org/api/assert.html` 的
 *   「Tests for deep equality…」这一句被用了 **40 次**，而它跟改钩子、改隐私基线、改工具面
 *   全都无关；315 个不同 source / 469 条记录，30% 是「同一来源 + 同一原句」复用。
 *   也就是说：闸验的是「引用真实存在」，不是「这次真的去查了」。
 *   所以补这条上限——同一句原句只服务 1 个任务，第 2 次起必须换来源或换一句真的对得上本次改动的。
 *   阈值可调，但**不建议调高**：调高等于默认允许敷衍。
 *
 * 2026-12-26 从 3 收紧到 1：当晚审计 521 条记录，超 3 次的组合有 11 组，最大一组仍是这句
 *   assert.html 的「Tests for deep equality…」，**40 次**（首次 12-25 17:52，最近 12-26 07:12）。
 *   上限 3 只把它从「无限次」压到「3 次」，压不住它继续给互不相关的改动充数：同一句引文出现在
 *   第二个互不相关的改动里，本身就是凑数，没必要留两次的余量。真要复用，换同一文档里的另一句即可。
 *
 * 2026-12-26 审查回执 e0eb1e23 的三条（都是真问题，本笔一起收）：
 *   ① `RECON_MAX_REUSE=abc` 时 Number() 得 NaN，`reuse > NaN` 恒 false —— 上限被静默关掉。
 *      改成：只有有限且 ≥1 的数才认，否则回默认值（下限当时是 3，当晚收紧为 1，见上面那段）。
 *   ② 统计口径是「记录条数」，注释写的却是「任务」。一次改动拆两条记录重落、或提交被打回后重落，
 *      都会被误判成敷衍。改成按 task 去重：同一个 task 用同一句只算一次。
 *   ③ 同一页写不同写法（`#锚点`、末尾斜杠、http/https）会算出不同的键，加个锚点就能把 40 次算成 1 次。
 *      改成 source 先归一化再当键。
 */
/** 解析复用上限环境变量：有限且 ≥1 才采纳，否则回默认 1。抽纯函数便于进程内直测。 */
export function resolveMaxReuse(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}
export const MAX_QUOTE_REUSE = resolveMaxReuse(process.env.RECON_MAX_REUSE);

// 与 handoff.mjs CODE_EXT 同一口径；.githooks/ 与钩子文件名另算。
const CODE_EXT = /\.(mjs|cjs|js|ts|jsx|tsx|sh|bash|zsh|ps1|psm1|cmd|bat|py|pyi)$/i;
const HOOK_NAME = /[\\/](pre-commit|post-commit|pre-push|pre-rebase|prepare-commit-msg|commit-msg|post-merge|post-checkout)$/;

/** 这个文件是否属于"需要开工调研"的代码/脚本/钩子。 */
export function needsRecon(file) {
  const f = String(file || '').replace(/\\/g, '/');
  if (CODE_EXT.test(f)) return true;
  if (f.includes('/.githooks/')) return true;
  return HOOK_NAME.test(f);
}

/** 与 recon-record.mjs 的 norm 同一口径：剥 HTML 标签、压空白、转小写。 */
export function norm(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** 读本仓全部调研记录；坏 JSON 跳过。 */
export function loadRecords(root) {
  const dir = path.join(root, RECON_DIR);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const n of names) {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
    // 内容为 null / 原始值（数字/字符串/布尔）的坏记录同样跳过：fresh 过滤访问 r.at 会抛 TypeError。
    if (parsed == null || typeof parsed !== 'object') continue;
    out.push(parsed);
  }
  return out;
}

/** 记录是否与本单代码文件有交集（含相对路径尾缀匹配）。 */
function recordCovers(record, codeFile) {
  const files = (record.files || []).map((f) => String(f).replace(/\\/g, '/'));
  if (!files.length) return false;
  const f = String(codeFile).replace(/\\/g, '/');
  return files.includes(f) || files.some((x) => f.endsWith(x));
}

/** 一条记录的"笔迹"是否自洽：quote 够长、正文文件在、quote 真能在正文里找到。 */
function evidenceOk(root, record) {
  const c = record.community || {};
  const rawQuote = String(c.quote || '').trim();
  const quote = norm(rawQuote);
  if (quote.length < MIN_QUOTE) return { ok: false, why: `quote 剥掉标签/实体后只剩 ${quote.length} 字（要 ≥${MIN_QUOTE}），原始 ${rawQuote.length} 字` };
  const src = String(c.source || '').trim();
  if (!src) return { ok: false, why: '缺 source' };
  const bodyFile = String(c.bodyFile || '').trim();
  if (!bodyFile) return { ok: false, why: '缺 bodyFile（来源正文没落盘，闸无法复核）' };
  const abs = path.join(root, bodyFile);
  let body = '';
  try { body = fs.readFileSync(abs, 'utf8'); } catch { return { ok: false, why: `正文文件读不到：${bodyFile}` }; }
  if (!body.trim()) return { ok: false, why: `正文是空的：${bodyFile}` };
  if (!norm(body).includes(quote)) {
    return { ok: false, why: `quote 在正文里找不到（${bodyFile}）。这条来源要么摘错了，要么是编的` };
  }
  const st = c.fetched && Number(c.fetched.status);
  if (Number.isFinite(st) && (st < 200 || st >= 300)) return { ok: false, why: `来源取回 HTTP ${st}，不算查到` };
  return { ok: true };
}

/**
 * 来源归一化：同一页的 `#锚点`、末尾斜杠、http/https 三种写法算同一个页。
 * 不剥 query（`?id=123` 这种在同一站点上常是不同内容，剥了会把不同页合并）。
 */
export function normSource(src) {
  return String(src || '')
    .trim()
    .toLowerCase()
    .replace(/#.*$/, '')
    .replace(/^http:\/\//, 'https://')
    .replace(/\/+$/, '');
}

/**
 * 引文指纹：归一化来源 + 归一化原句。复用上限按这个键统计。
 * 空来源或空句子返回空串，由调用方跳过——那种记录本来就该被 evidenceOk 拦。
 */
export function quoteKey(record) {
  const c = (record && record.community) || {};
  const src = normSource(c.source);
  const q = norm(c.quote || '');
  if (!src || !q) return '';
  return `${src} || ${q}`;
}

/**
 * 预聚合：一次遍历把「键 → 用过它的任务集合」建好。
 * 口径是**任务**不是记录：一次改动拆成几条记录重落、或提交被打回后重落，不该算两次敷衍。
 * 没写 task 的记录各自算一个任务（无信息可合并，宁可算多不算少）。
 * @returns {Map<string, {tasks: Set<string>, noTask: number}>}
 */
export function buildReuseIndex(records) {
  const index = new Map();
  for (const r of records || []) {
    const k = quoteKey(r);
    if (!k) continue;
    let e = index.get(k);
    if (!e) { e = { tasks: new Set(), noTask: 0 }; index.set(k, e); }
    const t = String((r && r.task) || '').trim();
    if (t) e.tasks.add(t); else e.noTask++;
  }
  return index;
}

/**
 * 这条引文被几个不同任务用过（含自己）。
 * 用全库而不是只算新鲜窗：一个句子昨天用 39 次、今天再用第 40 次，也还是敷衍。
 */
export function countFromIndex(index, record) {
  const k = quoteKey(record);
  if (!k) return 0;
  const e = index.get(k);
  if (!e) return 0;
  return e.tasks.size + e.noTask;
}

/** 便捷版：临时建索引再数一次（gate 内部走 buildReuseIndex 复用，不调这个）。 */
export function reuseCount(allRecords, record) {
  return countFromIndex(buildReuseIndex(allRecords), record);
}

/**
 * 调研闸校验。
 * @param {{root:string, todo:string[], message:string, now?:number}} o
 * @returns {{ok:boolean, skip?:string, reason?:string, record?:object}}
 */
export function checkRecon({ root, todo, message, now = Date.now() }) {
  const codeFiles = (todo || []).filter(needsRecon);
  if (!codeFiles.length) return { ok: true, skip: '纯文档/配置改动，豁免调研闸' };

  const all = loadRecords(root);
  const fresh = all.filter((r) => {
    const t = Date.parse(r.at);
    return Number.isFinite(t) && now - t <= WINDOW_MS && now - t > -5 * 60 * 1000;
  });

  // 【硬】每个代码文件都要被覆盖。旧版用 some()，一笔 4 文件只覆盖 1 个就整单放行。
  // 覆盖谓词只写一份（covers）：uncovered 与 hits 必须用同一判据，否则「没覆盖」和「命中了」会对不上账。
  // message 的 trim 提到外面只算一次：一条记录最多要被 4 个候选文件各问一次，没必要每次都重算。
  const msgTrimmed = String(message || '').trim();
  const covers = (r, f) => recordCovers(r, f)
    || (String(r.task || '').trim() && String(r.task || '').trim() === msgTrimmed);
  const uncovered = codeFiles.filter((f) => !fresh.some((r) => covers(r, f)));
  if (uncovered.length) {
    return { ok: false, reason: `开工调研记录缺失：这些代码文件没有被任何时间窗内（≤2h）的记录覆盖 → ${uncovered.slice(0, 6).join(', ')}${uncovered.length > 6 ? ` 等 ${uncovered.length} 个` : ''}。开工前先落：node scripts/recon-record.mjs --files=… --local=… --community=… --source=<URL 或本机文档> --quote=<从来源原样摘的一句>` };
  }

  const hits = fresh.filter((r) => codeFiles.some((f) => covers(r, f)));
  const reuseIndex = buildReuseIndex(all); // 一次遍历，别在循环里每条 hit 都重扫全库
  const bad = [];
  for (const r of hits) {
    const localFinding = String((r.local && r.local.finding) || '').trim();
    if (!localFinding) { bad.push({ r, why: '缺 local.finding（本机查到什么）' }); continue; }
    const reuse = countFromIndex(reuseIndex, r);
    if (reuse > MAX_QUOTE_REUSE) {
      bad.push({
        r,
        why: `这条引文全库已经有 ${reuse} 个任务用过（上限 ${MAX_QUOTE_REUSE}）：${String((r.community || {}).source || '').slice(0, 80)}`
          + `\n  同一句原句服务不了这么多不同的改动 —— 换一个真正对得上本次改动的来源，或换同页里另一句贴近本次的话`,
      });
      continue;
    }
    const ev = evidenceOk(root, r);
    if (!ev.ok) bad.push({ r, why: ev.why });
  }
  const good = hits.find((r) => !bad.some((b) => b.r === r));
  if (!good) {
    const first = bad[0];
    return { ok: false, reason: `调研记录不合格：${first ? first.why : '没有可用记录'}。重落：node scripts/recon-record.mjs --files=… --local=… --community=… --source=… --quote=…` };
  }
  return { ok: true, record: good };
}

// CLI 单跑：node scripts/recon-gate.mjs --files=a.mjs,b.mjs --message="fix(x): ..."
if (process.argv[1] && path.basename(process.argv[1]) === 'recon-gate.mjs') {
  const root = process.env.RECON_ROOT || process.cwd();
  const files = (process.argv.find((a) => a.startsWith('--files=')) || '').slice(8).split(',').filter(Boolean);
  const message = (process.argv.find((a) => a.startsWith('--message=')) || '').slice(10);
  const res = checkRecon({ root, todo: files, message });
  if (!res.ok) { console.error('✗ ' + res.reason); process.exit(1); }
  console.log('✓ 调研闸通过：' + (res.skip || '记录笔迹自洽（quote 已在来源正文中核对）'));
  process.exit(0);
}
