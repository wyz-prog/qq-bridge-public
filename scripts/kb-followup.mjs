// 资料库自动跟进 v1（2026-11-22）
//
// 老大要的：「资料库的资料能自动跟进」。
//
// 三件事曾被混成一件事，先分清：
//   ① 新鲜度（该不该写）—— 早有：kb-gate 收工前拦「改了代码没写案例」。
//   ② 完整性（写得全不全）—— 没有：65 条 git 跟踪的案例里 17 条无 frontmatter、
//      5 条无 status、1 条 open 挂了 23 天。这是「欠账」。
//   ③ 过期（写完以后世界变了）—— 完全没有：案例锚定的函数被改名/删了、
//      绑的回归红了、状态写 resolved 但其实早被推翻。这才是「跟进」。
//
// 本脚本做 ③ + ②的记账，**绝不改案例文件**。
//
// ── 判据 ──────────────────────────────────────────────────────────────────
//   STALE-ANCHOR   锚点符号在源码里找不到            P1  案例在撒谎
//   BROKEN-GATE    绑定的回归脚本缺失/跑红           P0/P1 护栏断了
//   ZOMBIE-OPEN    status=open/active 长期没动       P2  挂着没人管
//   NO-FRONTMATTER 无 frontmatter                    P2  索引只能占位兜底，口语检索会漏
//   ORPHAN         磁盘有、索引无                    P2  检索永远命中不到
//   UNBOUND        无 regression 绑定                P3  欠账，不能自动验证
//   RECHECK-DUE    内容 30 天没被确认过               P3  内容签名没变但很久没看
//
// ── 为什么这么设计（社区依据，2026-11-22 四次检索）─────────────────────────
// 1. **「只增不减的时间戳不可靠」**：mtime / git commit 都会被「改一个错别字」刷新。
//    Mintlify《documentation review》原话：一个 last-updated 日期「在作者编辑页面却
//    没更新读者看到的字段时会变得不可信」，并建议由 Git 派生。本机更糟：知识库常被
//    批量重写，23 个文件 mtime 全卡在同一秒——按 mtime 算年龄等于全都在骗人。
//    → 用「实质内容签名」（剥掉空白/标点的正文 sha256）当指纹。文本没真改 → 签名不变
//      → 不重置时钟；这正是 Vincent Schmalbach 说的「记录内容被确认，而不是记录格式被改」。
// 2. **符号级漂移是唯一能自动化的「过期」信号**：DOCER 论文（TSE 2024）扫 3000+ 仓库，
//    28.9% 的热门项目文档里至少引用一个**已不存在的代码元素**，平均错 4.7 年。
//    这类腐化「沉默」——链接检查器、prose linter 全绿也能骗人。
//    → 本脚本把 anchors（`file::symbol`）逐个回源码校验，就是 DOCER 的轻量版。
// 3. **告警必须有正例对照**：社区明确要求「定期给漂移检测器做一次阳性对照——故意留一个
//    已知过期的引用，确认流水线真能抓到。一个从没被观察到失败的检查不算被证明有效」。
//    → `--selftest` 就干这个：临时造一个假锚点，断言脚本必须报 P1，否则自己判 FAIL。
//    这是 11-22 那次「恒真的告警等于零信息」留下的硬规矩。
// 4. **限流别刷屏**：批量欠账（17 条无 frontmatter、57 条无回归）一次性列 74 条只会被无视。
//    → 同类问题合并成一组（× N），P3 只计数不铺开；外部/未知一律 skip 不误报。
//
// 用法：
//   node scripts/kb-followup.mjs                 # 体检 + 落账（只读源码，不改案例）
//   node scripts/kb-followup.mjs --json          # 机器可读
//   node scripts/kb-followup.mjs --lib qq-bridge # 只查一个库
//   node scripts/kb-followup.mjs --no-write      # 只打印不落账
//   node scripts/kb-followup.mjs --brief         # 只打一行（给 ops status / 管家用）
//   node scripts/kb-followup.mjs --run           # 真跑回归绑定（慢，约 1~3 分钟）
//   node scripts/kb-followup.mjs --selftest      # 阳性对照：断言检测器真能报错
//   node scripts/kb-followup.mjs --confirm <id>  # 人确认「这条内容仍然正确」→ 记签名+时间
//
// 纯函数 assessCase / checkAnchor / contentSignature 单独导出，供
// scripts/test-kb-followup.mjs 离线单测。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
// regression 字段解析/参数透传与 kb-regression-audit 共用同一份实现（见该文件头注释）：
// 整串当路径会把 `node x.mjs --check` 判成「文件不存在」→ 误报 P0「护栏指向空气」。
import { parseRegression } from './lib/regression-cmd.mjs';
import { createRequire } from 'node:module';

// 回归欠账判据复用官方单一真源 kb-case-rules.cjs（kb-gate 写入门禁同用它）：
// 它已内建「2026-11-21 前存量不追溯 + 脏日期不当新案例 + n/a 必须带分类+理由」。
// 原先这里只看「reg 为空 + 挂了 7 天」，把门槛前 52 条存量全报成 P3 欠账——
// 而 kb-gate 明确写「存量案例不追溯」，两套判据打架，P3 变成永不消失的噪音。
const _require = createRequire(import.meta.url);
let caseRules = null;
const RULES_MODULE = path.join(process.env.USERPROFILE || process.env.HOME || '', '.workbuddy', 'kb', 'kb-case-rules.cjs');
try { caseRules = _require(RULES_MODULE); } catch { caseRules = null; }
if (!caseRules && process.env.KB_FOLLOWUP_STRICT === '1') {
  // 门禁环境显式要求严格：规则模块缺失就直接失败，绝不静默放行。
  throw new Error(`回归判据模块缺失：${RULES_MODULE}（kb-gate 同源规则不可用，拒绝生成假绿报告）`);
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
export const REPORT_FILE = path.join(REPO_ROOT, 'state', 'kb-followup-report.json');
export const REVIEW_FILE = path.join(REPO_ROOT, 'state', 'kb-review-ledger.json');

/** 判定阈值。 */
export const RULES = {
  /** open/active 挂多久算僵尸（天） */
  zombieDays: 14,
  /** 无 regression 绑定多久后再提醒（天）——老案例批量欠账，催一次就够 */
  gatelogDays: 7,
  /** 内容签名每多少天该被重新确认（社区口径：troubleshooting 月度、概念类季度） */
  reverifyDays: 30,
  /** 内联条目（图书馆 index.json，无 .md、无 file）多久没被确认就算「没人再看过」 */
  inlineReviewDays: 90,
  /** 单个库最多校验多少个锚点（防扫描卡死） */
  maxAnchorChecks: 400,
};

const LEVEL_ORDER = { P0: 0, P1: 1, P2: 2, P3: 3 };

/* ────────────────────────────────── 内容签名：区分「真改了」与「只改了格式」── */

/**
 * 实质内容指纹：剥掉 frontmatter、空白、标点后取 sha256 前 16 位。
 * 只改错别字/调格式 → 签名不变 → 不重置「上次确认」时钟（否则永远催不到）。
 */
export function contentSignature(text) {
  const body = String(text || '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---/, '') // frontmatter 不是内容
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？「」『』（）《》〈〉“”‘’—…·,.;:!?<>"'()[\]{}*_`#>\-|/\\~]/g, '');
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}

export function loadReviewLedger(file = REVIEW_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && j.items && typeof j.items === 'object' ? j : { version: 1, items: {} };
  } catch { return { version: 1, items: {} }; }
}

export function saveReviewLedger(l, file = REVIEW_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(l, null, 1), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/* ────────────────────────────────── 锚点校验：DOCER 的轻量版 ── */

const SRC_CACHE = new Map();
function readSrc(abs) {
  if (SRC_CACHE.has(abs)) return SRC_CACHE.get(abs);
  let t = '';
  try { t = fs.readFileSync(abs, 'utf8'); } catch { t = ''; }
  SRC_CACHE.set(abs, t);
  return t;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 已知的「不是源码符号」的锚点写法：路由、JSON 路径、目录、通配符 —— 判 skip 而不是 bad。 */
function isNonSymbol(sym) {
  const s = String(sym || '');
  if (!s) return true;
  if (s.startsWith('/')) return true;                 // src/bridge.js::/api/console/context
  if (/[*?\[\]{}]/.test(s)) return true;              // 通配/占位
  if (/\.(json|yml|yaml|md|txt|log|ps1|bat|vbs)$/i.test(s)) return true; // state/xxx.json 这类数据文件
  return false;
}

/**
 * 校验一个锚点。返回 { state: 'ok'|'bad'|'skip', reason?, anchor }。
 *
 * 保守原则：拿不准就 skip（0 信息），不猜 bad（假报会把真腐化淹掉——
 * 「恒真的告警和恒假的告警一样是零信息」）。
 */
export function checkAnchor(anchor, root, opts = {}) {
  const raw = String(anchor || '').trim();
  if (!raw || raw === 'n/a' || /^https?:/i.test(raw)) return { state: 'skip', anchor: raw };
  const repoRoot = opts.repoRoot || process.env.QQBRIDGE_ROOT || 'D:/qq-bridge';
  const [filePart, ...symRest] = raw.split('::');
  let rel = filePart.trim();
  let abs;
  if (/^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith('/')) {
    // 绝对锚点：**绝不能**拿当前库的 root 去 resolve。
    // 图书馆各库的 root 是它们自己的案例库目录，硬拼必然「文件不存在」——
    // 2026-11-22 首跑就因此一口气报了 20 条假 P1 腐化。
    const norm = rel.replace(/\\/g, '/');
    const MARK = '/qq-bridge/';
    const i = norm.toLowerCase().indexOf(MARK);
    if (i >= 0) {
      // qq-bridge 自家文件：按 repoRoot 重定位（允许仓库搬家/别的机器 clone）
      abs = path.join(repoRoot.replace(/\\/g, '/'), norm.slice(i + MARK.length));
    } else {
      // 库外绝对路径：**本机真实路径，直接查**。
      // 早先这里一律 skip，结果图书馆自己引用的 D:/agent-data/.workbuddy/kb/kb-library.mjs、
      // ~/.dsh/profiles/desktop/cordis.patch.yml 等 39 条锚点全成了检查盲区——
      // 「资料说它在引用某个文件」这件事恰恰是最该自动跟进的，跳过等于没做。
      abs = norm;
    }
  } else {
    abs = path.resolve(root, rel);
  }
  // 文件段本身是通配/占位（src/*.js、D:/x/<profile>/y）→ 无从校验，skip 而不是 bad。
  // 2026-11-21 阳性对照抓到的洞：isNonSymbol 只管符号段，文件段漏判会报假 P1。
  if (/[*?\[\]{}]|<\S+>/.test(rel)) return { state: 'skip', anchor: raw, reason: '通配/占位路径' };
  if (!fs.existsSync(abs)) return { state: 'bad', reason: '文件不存在', anchor: raw };
  const sym = symRest.join('::').trim();
  if (!sym || isNonSymbol(sym)) return { state: 'ok', anchor: raw };
  const src = readSrc(abs);
  if (!src) return { state: 'skip', anchor: raw, reason: '读不到源码' };
  // `A::b::c` 链式锚点：只校验最后一段符号
  const last = sym.split('::').pop().trim();
  if (!last) return { state: 'ok', anchor: raw };
  const hit = new RegExp(`(?:^|[^A-Za-z0-9_$])${escapeRe(last)}(?:[^A-Za-z0-9_$]|$)`).test(src);
  return hit ? { state: 'ok', anchor: raw } : { state: 'bad', reason: '符号不在源码里', anchor: raw };
}

/* ────────────────────────────────── 纯函数：单条案例判定 ── */

function parseDateMs(v) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(v || ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : 0;
}

/**
 * 给一条案例挑刺。纯函数：所有「已验证的事实」由调用方喂进来，方便离线单测。
 *
 * @param {object} c 案例（索引条目，可带 lastTouchedAt / contentChangedAt / confirmedAt）
 * @param {object} ctx { anchors:{bad:string[]}, gate:{state,detail}, now, noFrontmatter,
 *                       regressionAgedDays, staleMs, reverifyMs }
 */
export function assessCase(c, ctx = {}) {
  const now = Number(ctx.now) || Date.now();
  const staleMs = Number(ctx.staleMs) || RULES.zombieDays * 86400000;
  const reverifyMs = Number(ctx.reverifyMs) || RULES.reverifyDays * 86400000;
  const issues = [];
  const id = String(c?.id || c?.file || '(unknown)');

  // ① 锚点腐化
  for (const a of (ctx.anchors?.bad || []).slice(0, 6)) {
    issues.push({ type: 'STALE-ANCHOR', level: 'P1', detail: String(a).slice(0, 160) });
  }

  // ② 回归绑定断了
  if (ctx.gate?.state === 'red') issues.push({ type: 'BROKEN-GATE', level: 'P1', detail: String(ctx.gate.detail || '回归跑红').slice(0, 160) });
  if (ctx.gate?.state === 'missing') issues.push({ type: 'BROKEN-GATE', level: 'P0', detail: `绑定的脚本不存在：${String(ctx.gate.detail || '').slice(0, 100)}（护栏指向空气）` });

  // ③ 僵尸：状态说还没结，可它很久没人动
  const status = String(c?.status || '').toLowerCase();
  const touched = Number(c?.lastTouchedAt) || parseDateMs(c?.date);
  if ((status === 'open' || status === 'active') && touched > 0 && now - touched > staleMs) {
    issues.push({
      type: 'ZOMBIE-OPEN', level: 'P2',
      detail: `status=${status} 已 ${Math.round((now - touched) / 86400000)} 天没动——做掉，或改 resolved 并写清为什么不做了`,
    });
  }

  // ④ 结构缺失
  if (ctx.noFrontmatter) issues.push({ type: 'NO-FRONTMATTER', level: 'P2', detail: 'md 无 frontmatter：symptom/tags 只能靠索引占位，口语检索会漏' });

  // ⑤ 欠账：无回归绑定
  // 2026-11-26 根修：改用官方 caseRules.caseNeedsRegression() 判据——
  // 门槛（REGRESSION_REQUIRED_FROM=2026-11-21）前的存量不追溯、脏日期不当新案例；
  // 与 kb-gate 写入门禁同源，避免「门禁说存量合规、体检说欠账」的假红。
  // 规则模块缺失时回退到原判据（保守，继续报），绝不放行成假绿。
  const reg = String(c?.regression || '').trim();
  const needs = caseRules && typeof caseRules.caseNeedsRegression === 'function'
    ? caseRules.caseNeedsRegression(c)
    : ((!reg || reg === 'n/a') && !c?.regression_exempt);
  if (needs && Number(ctx.regressionAgedDays) > RULES.gatelogDays) {
    issues.push({ type: 'UNBOUND', level: 'P3', detail: '新案例无回归绑定：没法自动验证还成不成立（补用例，或标 regression_exempt 写原因）' });
  }

  // ⑥ 该重新确认了：内容没变，但上次确认已超期
  if (Number(c?.confirmedAt) > 0 && now - Number(c.confirmedAt) > reverifyMs && status === 'resolved') {
    issues.push({
      type: 'RECHECK-DUE', level: 'P3',
      detail: `内容 ${Math.round((now - Number(c.confirmedAt)) / 86400000)} 天前确认过——抽空核一遍，对就 \`--confirm ${id}\``,
    });
  }

  // ⑦ 内联条目：图书馆的案例是**写在 index.json 里的**，没有 .md、没有 file、没有 status，
  //    于是 ③⑥ 两条判据全都落空——74 条资料永远判「干净」，等于那六个库没被跟进过。
  //    这是本脚本最大的一个假绿（2026-11-21 查出来的）：它不报错，只是永远不说话。
  //    内联条目的「内容」就是条目自身，所以直接拿条目 JSON 算签名；日期用 date 字段。
  const isInline = !c?.file;
  if (isInline) {
    const inlineAgeBase = Number(c?.confirmedAt) || parseDateMs(c?.date);
    const limitDays = Number(ctx.inlineReviewDays) || RULES.inlineReviewDays;
    if (inlineAgeBase > 0 && now - inlineAgeBase > limitDays * 86400000) {
      issues.push({
        type: 'NEVER-REVIEWED', level: 'P3',
        detail: `${Math.round((now - inlineAgeBase) / 86400000)} 天没被确认过（阈值 ${limitDays} 天）——按这条资料去复现一遍，对就 \`--confirm ${id}\``,
      });
    }
    if (Number(ctx.inlineChangedAt) > 0) {
      issues.push({
        type: 'CHANGED-SINCE-REVIEW', level: 'P3',
        detail: `条目在上次确认后又改过——确认改动没让结论失效，对就 \`--confirm ${id}\``,
      });
    }
  }

  issues.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  return { id, issues, worst: issues.length ? issues[0].level : null };
}

/* ────────────────────────────────── 库发现 ── */

/**
 * 找所有「案例库」：有 index.json 且 cases 非空。
 * 口径与 kb-regression-audit.mjs 一致，避免两套脚本各看一半。
 */
export function discoverLibraries({ qqRoot = REPO_ROOT, home = os.homedir() } = {}) {
  const out = [];
  const push = (dir, root, name) => {
    const idx = path.join(dir, 'index.json');
    if (!fs.existsSync(idx)) return;
    let j;
    try { j = JSON.parse(fs.readFileSync(idx, 'utf8')); } catch { return; }
    if (!Array.isArray(j?.cases) || !j.cases.length) return;
    // 同一目录被两次发现时只留一份
    if (out.some((l) => l.dir === dir)) return;
    out.push({ name: name || path.basename(dir), dir, root, cases: j.cases });
  };
  push(path.join(qqRoot, 'knowledge-base'), qqRoot, 'qq-bridge');
  const usersDir = path.join(home, '.workbuddy');
  let users = [];
  try { users = fs.readdirSync(usersDir).filter((d) => d.startsWith('user-')); } catch { users = []; }
  for (const u of users) walkLibs(path.join(usersDir, u, 'knowledge'), push, 0);
  return out;
}

function walkLibs(dir, push, depth) {
  if (depth > 3) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const sub = path.join(dir, e.name);
    if (e.name.endsWith('案例库')) { push(sub, sub, `图书馆·${path.basename(path.dirname(sub))}`); continue; }
    walkLibs(sub, push, depth + 1);
  }
}

/* ────────────────────────────────── 回归绑定（只有 --run 才真跑）── */

function runGate(scriptRel, root, cache, doRun) {
  // 2026-12-01 修（同一类误诊，audit 修过、本脚本漏了）：
  // 一条案例可以由**多个脚本共同守**，索引里用 `,` / `;` 分隔（如 20261201-person-model-layer
  // 用 test-person-model + test-person-model-access 两个脚本守）。旧实现把整串当单条路径
  // → 恒判 missing，报 P0「护栏指向空气」，而两个脚本都在、都能跑。
  const relAll = String(scriptRel || '').trim();
  const parts = relAll ? relAll.split(/\s*[,;]\s*/).map((s) => s.trim()).filter(Boolean) : [];
  if (parts.length > 1) {
    const subs = parts.map((p) => runGate(p, root, cache, doRun));
    const missing = subs.filter((s) => s.state === 'missing');
    if (missing.length) return { state: 'missing', detail: missing.map((s) => s.detail).join(' / ').slice(0, 160) };
    const red = subs.filter((s) => s.state === 'red');
    if (red.length) return { state: 'red', detail: red.map((s) => s.detail).join(' | ').slice(0, 200) };
    return subs[0];
  }
  // 2026-11-24 修（与 kb-regression-audit 同源误诊）：regression 可能是
  // `node xxx.mjs --check` 或 `C:/.../apply.mjs --check`，整串 path.resolve 恒判不存在。
  // 必须分词，并且**参数要透传**——apply.mjs 裸跑是「应用补丁」（有副作用），--check 才只读。
  const parsed = parseRegression(scriptRel, root);
  const key = `${parsed.file}\u0000${parsed.args.join('\u0000')}`;
  if (cache.has(key)) return cache.get(key);
  let res;
  if (!parsed.file || !fs.existsSync(parsed.file)) {
    res = { state: 'missing', detail: scriptRel };
  } else if (!doRun) {
    res = { state: 'ok', detail: 'exists（未真跑）' };
  } else {
    const r = spawnSync(process.execPath, [parsed.file, ...parsed.args], {
      cwd: root, timeout: 180000, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
    });
    const tail = String(r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' ').slice(0, 140);
    res = r.status === 0 ? { state: 'ok', detail: 'pass' } : { state: 'red', detail: `exit ${r.status} ${tail}` };
  }
  cache.set(key, res);
  return res;
}

/* ────────────────────────────────── 主流程 ── */

export async function buildReport({ doRun = false, only = null, qqRoot = REPO_ROOT } = {}) {
  const review = loadReviewLedger();
  const libs = discoverLibraries({ qqRoot }).filter((l) => !only || l.name === only || l.name.includes(only));
  const gateCache = new Map();
  const results = [];
  for (const lib of libs) {
    const rows = [];
    let anchorBudget = RULES.maxAnchorChecks;
    for (const c of lib.cases) {
      const abs = c.file ? path.resolve(lib.root, c.file) : '';
      const onDisk = !!abs && fs.existsSync(abs);
      let noFrontmatter = false;
      let lastTouchedAt = 0;
      let sig = '';
      let confirmedAt = 0;
      let contentChangedAt = 0;
      let inlineChangedAt = 0;
      if (onDisk) {
        try {
          const raw = fs.readFileSync(abs, 'utf8');
          noFrontmatter = !/^---\r?\n/.test(raw);
          lastTouchedAt = fs.statSync(abs).mtimeMs;
          sig = contentSignature(raw);
        } catch { /* 读失败就当无 fm，不当腐化 */ }
      } else if (!c.file) {
        // 内联条目：内容就是索引里的这条 JSON，签名也算在它身上
        sig = contentSignature(JSON.stringify({
          t: c.title, s: c.symptom, r: c.root, f: c.fix, rc: c.recurrence, a: c.anchors,
        }));
      }
      {
        const led = review.items?.[String(c.id || c.file)];
        if (led) {
          confirmedAt = Number(led.confirmedAt) || 0;
          // 签名与上次确认时不同 → 内容真变了，以「变的那一刻」当起点
          if (led.sig && led.sig !== sig) {
            contentChangedAt = Number(led.changedAt) || lastTouchedAt;
            if (!c.file) inlineChangedAt = contentChangedAt;
          }
        }
      }
      // 锚点
      const bad = [];
      for (const a of (Array.isArray(c.anchors) ? c.anchors : []).slice(0, 12)) {
        if (anchorBudget <= 0) break;
        anchorBudget -= 1;
        const r = checkAnchor(a, lib.root, { repoRoot: qqRoot });
        if (r.state === 'bad') bad.push(`${r.anchor}（${r.reason}）`);
      }
      const reg = String(c.regression || '').trim();
      const gate = reg && reg !== 'n/a' ? runGate(reg, lib.root, gateCache, doRun) : null;
      const regAgeBase = Number(c.confirmedAt) || lastTouchedAt || parseDateMs(c.date);
      const a = assessCase(
        { ...c, lastTouchedAt: contentChangedAt || lastTouchedAt, confirmedAt },
        {
          anchors: { bad }, gate, now: Date.now(), noFrontmatter, inlineChangedAt,
          regressionAgedDays: regAgeBase ? (Date.now() - regAgeBase) / 86400000 : 999,
        },
      );
      rows.push({
        id: a.id,
        title: String(c.title || '').slice(0, 100),
        level: a.worst,
        issues: a.issues,
        lastTouchedAt: lastTouchedAt ? new Date(lastTouchedAt).toISOString() : null,
        confirmedAt: confirmedAt ? new Date(confirmedAt).toISOString() : null,
        sig,
      });
    }
    // 孤儿：磁盘上 .md 存在但索引没有——检索永远命中不到
    //
    // 坑（2026-11-21 踩，117 条假 ORPHAN）：索引里的 `file` 是**相对索引所在目录**
    // 写的（qq-bridge 写成 `cases/xxx.md`，而 cases 目录下的索引写 `xxx.md`），
    // 跟「相对某根目录算出来的路径」永远对不上。别去比字符串，统一 resolve 成绝对路径再比。
    // 富索引（knowledge-base/index.json）故意不收 guides/README/_template——那些是
    // 「不是案例的 md」，不该算孤儿，所以只在 lib.cases 已声明的 `cases/` 子树里扫。
    const idxAbs = new Set(
      lib.cases.map((c) => path.resolve(lib.dir, String(c.file || '')).replace(/\\/g, '/')).filter(Boolean),
    );
    const idxBase = new Set(lib.cases.map((c) => path.basename(String(c.file || ''))));
    const caseDirs = [...new Set(
      lib.cases.map((c) => path.dirname(String(c.file || ''))).filter((d) => d && d !== '.'),
    )];
    const scanRoots = caseDirs.length
      ? caseDirs.map((d) => path.join(lib.dir, d))
      : [lib.dir];
    const walkMd = (d, acc) => {
      let es = [];
      try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return acc; }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!e.name.startsWith('.')) walkMd(p, acc); }
        else if (e.name.endsWith('.md') && !e.name.startsWith('_')) acc.push(p);
      }
      return acc;
    };
    for (const sr of scanRoots) {
      for (const p of walkMd(sr, [])) {
        const absP = path.resolve(p).replace(/\\/g, '/');
        if (idxAbs.has(absP) || idxBase.has(path.basename(p))) continue;
        const f = path.relative(lib.dir, p).replace(/\\/g, '/');
        rows.push({
          id: f, title: '(未入索引)', level: 'P2', lastTouchedAt: null, confirmedAt: null,
          issues: [{ type: 'ORPHAN', level: 'P2', detail: `${f} 在磁盘上但索引里没有——检索永远命中不到` }],
        });
      }
    }
    const count = (lv) => rows.filter((r) => r.level === lv).length;
    // 同类问题合并：74 条同病相怜分开列只是噪音，人要做的是「批量补 frontmatter」这种一次清一批
    const groups = {};
    for (const r of rows) {
      for (const it of r.issues) {
        if (it.level === 'P3') continue; // 欠账单列，不进问题组
        const g = (groups[it.type] ||= { type: it.type, level: it.level, ids: [], samples: [] });
        g.ids.push(r.id);
        if (g.samples.length < 3) g.samples.push(`${r.id} — ${it.detail}`);
        if (LEVEL_ORDER[it.level] < LEVEL_ORDER[g.level]) g.level = it.level;
      }
    }
    results.push({
      name: lib.name,
      root: lib.root,
      total: lib.cases.length,
      byLevel: { P0: count('P0'), P1: count('P1'), P2: count('P2'), P3: count('P3') },
      clean: rows.filter((r) => !r.level).length,
      groups: Object.values(groups).sort((x, y) => LEVEL_ORDER[x.level] - LEVEL_ORDER[y.level]),
      rows: rows.filter((r) => r.level).sort((x, y) => LEVEL_ORDER[x.level] - LEVEL_ORDER[y.level]),
    });
  }
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    ran: doRun,
    libraries: results,
    totals: results.reduce((t, l) => ({
      P0: t.P0 + l.byLevel.P0, P1: t.P1 + l.byLevel.P1, P2: t.P2 + l.byLevel.P2, P3: t.P3 + l.byLevel.P3,
    }), { P0: 0, P1: 0, P2: 0, P3: 0 }),
  };
}

export function saveReport(rep, file = REPORT_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rep, null, 1), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/**
 * 人确认「这条内容仍然正确」：记下当前签名 + 确认时间。
 * 之后只有内容**真变了**（签名不同）才会重置时钟——这是社区说的
 * 「a confirmation that the page is still correct is a valid review」。
 */
export function confirmCase(id, { libRoot = path.join(REPO_ROOT, 'knowledge-base'), now = Date.now() } = {}) {
  const libs = discoverLibraries({ qqRoot: REPO_ROOT });
  const lib = libs.find((l) => path.resolve(l.dir) === path.resolve(libRoot)) || libs[0];
  const c = lib?.cases.find((x) => String(x.id) === String(id) || String(x.file || '').endsWith(String(id)));
  if (!c) return { ok: false, error: `找不到案例 ${id}` };
  // file 是相对「索引所在目录」写的（第 3 次踩同一个坑）：qq-bridge 的 index.json 在
  // knowledge-base/，条目写 `cases/xxx.md`；拿 lib.root（=仓库根）去拼会多一层，读不到。
  // 内联条目（图书馆）没有 file，确认时也不该去找 .md —— 签名直接对条目 JSON 算。
  let sig = '';
  if (c.file) {
    const abs = path.resolve(lib.dir, c.file);
    let raw = '';
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { return { ok: false, error: `读不到案例文件：${abs}` }; }
    sig = contentSignature(raw);
  } else {
    sig = contentSignature(JSON.stringify({
      t: c.title, s: c.symptom, r: c.root, f: c.fix, rc: c.recurrence, a: c.anchors,
    }));
  }
  const led = loadReviewLedger();
  led.items = led.items || {};
  led.items[String(c.id || c.file)] = {
    sig, confirmedAt: now, changedAt: now, file: c.file || '', reviewedBy: 'user',
  };
  return saveReviewLedger(led) ? { ok: true, id: c.id, confirmedAt: new Date(now).toISOString() } : { ok: false, error: '台账写入失败' };
}

/* ────────────────────────────────── 阳性对照 ── */

/**
 * 自检：故意造一个**一定该被判坏**的锚点，断言检测器真报 bad。
 * 社区硬要求：从没被观察到失败的检查不算被证明有效。
 * 返回 { ok, checks:[{name,pass,detail}] }。
 */
export function selftest() {
  const checks = [];
  const add = (name, pass, detail = '') => checks.push({ name, pass, detail });
  const fs0 = path.join(REPO_ROOT, 'scripts', 'kb-followup.mjs');
  const rel = path.relative(REPO_ROOT, fs0).replace(/\\/g, '/');

  // 1) 存在的符号 → ok
  const ok1 = checkAnchor(`${rel}::assessCase`, REPO_ROOT, { repoRoot: REPO_ROOT });
  add('真符号判 ok', ok1.state === 'ok', ok1.state);
  // 2) 不存在的符号 → bad（阳性对照本体）
  const bad1 = checkAnchor(`${rel}::thisSymbolDoesNotExist_${Date.now()}`, REPO_ROOT, { repoRoot: REPO_ROOT });
  add('假符号判 bad（阳性对照）', bad1.state === 'bad', bad1.state);
  // 3) 不存在的文件 → bad
  const bad2 = checkAnchor('scripts/__no_such_file__.mjs::x', REPO_ROOT, { repoRoot: REPO_ROOT });
  add('缺文件判 bad', bad2.state === 'bad', bad2.state);
  // 4) 路由样式 → skip（不误报）
  const sk1 = checkAnchor(`${rel}::/api/something`, REPO_ROOT, { repoRoot: REPO_ROOT });
  add('路由样式判 skip 不误报', sk1.state === 'ok', sk1.state);
  // 5) 绝对路径锚点走 qq-bridge 重定位 → ok（11-22 假腐化回归守门）
  const abs1 = checkAnchor(`D:/qq-bridge/${rel}::assessCase`, path.join(os.homedir(), 'nope'), { repoRoot: REPO_ROOT });
  add('绝对锚点不按库 root 拼（防 20 条假腐化复发）', abs1.state === 'ok', abs1.state);
  // 5b) 库外绝对路径必须**真查**，不能一律 skip（图书馆 39 条锚点曾整体成盲区）
  const outReal = checkAnchor('D:/agent-data/.workbuddy/kb/kb-library.mjs::search', REPO_ROOT, { repoRoot: REPO_ROOT });
  add('库外真实路径判 ok（不再是盲区）', outReal.state === 'ok', `${outReal.state} ${outReal.reason || ''}`.trim());
  const outGhost = checkAnchor(`D:/agent-data/.workbuddy/kb/__ghost_${Date.now()}__.mjs::x`, REPO_ROOT, { repoRoot: REPO_ROOT });
  add('库外不存在路径判 bad（阳性对照）', outGhost.state === 'bad', outGhost.state);
  // 5c) 通配/占位路径 → skip（文件段也要判，别只判符号段）
  const glob1 = checkAnchor('src/*.js', REPO_ROOT, { repoRoot: REPO_ROOT });
  add('通配路径判 skip 不误报', glob1.state === 'skip', glob1.state);
  // 6) 签名：只改标点不换签名；真改文本换签名
  const t1 = '## 现象\n老大说：发不出去。';
  const t2 = '## 现象\n老大说, 发不出去';
  const t3 = '## 现象\n老大说：完全发不出去。';
  add('只改标点 → 签名不变', contentSignature(t1) === contentSignature(t2));
  add('真改文本 → 签名变', contentSignature(t1) !== contentSignature(t3));
  // 7) assessCase 能报 P1 / 僵尸 / 不误报
  const now = Date.UTC(2026, 10, 22);
  const r1 = assessCase({ id: 'x', status: 'resolved' }, { anchors: { bad: ['a::b'] }, now });
  add('有坏锚点 → P1', r1.worst === 'P1', String(r1.worst));
  const r2 = assessCase({ id: 'y', status: 'resolved' }, { now });
  add('干净案例 → 无问题', r2.worst === null, String(r2.worst));
  const r3 = assessCase({ id: 'z', status: 'open', lastTouchedAt: now - 30 * 86400000 }, { now });
  add('open 30 天 → 僵尸 P2', r3.issues.some((i) => i.type === 'ZOMBIE-OPEN'), JSON.stringify(r3.issues.map((i) => i.type)));

  // 8) 孤儿判定的路径口径：索引 `file` 是相对「索引所在目录」的，磁盘扫出来的
  //    也是相对同一目录的——两边 resolve 成绝对路径必须一致。
  //    这条守的是 117 条假 ORPHAN（拿 lib.root 和 lib.dir 混着算路径）。
  {
    const libDir = path.join(REPO_ROOT, 'knowledge-base');
    const c = discoverLibraries({ qqRoot: REPO_ROOT }).find((l) => path.resolve(l.dir) === path.resolve(libDir));
    const idxAbs = new Set((c?.cases || []).map((x) => path.resolve(libDir, String(x.file || '')).replace(/\\/g, '/')));
    const anyHit = (c?.cases || []).some((x) => idxAbs.has(path.resolve(libDir, String(x.file || '')).replace(/\\/g, '/')));
    add('索引 file 能 resolve 回自身绝对路径（防假 ORPHAN）', !!c && c.cases.length > 0 && anyHit, `${c?.cases.length ?? 0} 条`);
    const casesHit = (c?.cases || []).filter((x) => fs.existsSync(path.resolve(libDir, String(x.file || '')))).length;
    add('索引 file 大部分能在磁盘上找到', casesHit >= Math.floor((c?.cases.length ?? 0) * 0.95), `${casesHit}/${c?.cases.length ?? 0}`);
  }

  // 9) 内联条目（图书馆：写在 index.json 里、没有 .md、没有 status）
  //    守的是「74 条资料永远判干净」这个最隐蔽的假绿——它不报错，只是永远不说话。
  {
    const base = { id: 'inline-probe', title: 'x', symptom: ['s'], date: '2026-03-01', regression: 'n/a', regression_exempt: 'x' };
    const old = assessCase(base, { now });
    add('内联条目久未确认 → NEVER-REVIEWED', old.issues.some((i) => i.type === 'NEVER-REVIEWED'),
      JSON.stringify(old.issues.map((i) => i.type)));
    const fresh = assessCase({ ...base, confirmedAt: now - 10 * 86400000 }, { now });
    add('内联条目刚确认过 → 不催', fresh.worst === null, String(fresh.worst));
    const changed = assessCase({ ...base, confirmedAt: now - 86400000 }, { now, inlineChangedAt: now - 3600000 });
    add('内联条目确认后又改 → CHANGED-SINCE-REVIEW',
      changed.issues.some((i) => i.type === 'CHANGED-SINCE-REVIEW'), JSON.stringify(changed.issues.map((i) => i.type)));
    // 反向验证：阈值调大就闭嘴 —— 证明是这条判据在起作用，不是别的分支顺手报的
    const loose = assessCase(base, { now, inlineReviewDays: 9999 });
    add('反向验证：阈值调大 → 内联不再报', loose.worst === null, String(loose.worst));
  }

  return { ok: checks.every((c) => c.pass), checks };
}

/* ────────────────────────────────── CLI ── */

// 只在「本文件被直接执行」时跑主流程。
// 注意别用 `argv[1].endsWith('kb-followup.mjs')`——test-kb-followup.mjs 同样以它结尾，
// 于是单测一 import 就会**顺带跑一遍全量体检并落账**（2026-11-21 实测踩到：
// 测试输出里混进一整份报告）。必须用 basename 精确相等。
const isMain = (() => {
  const a = process.argv[1];
  if (!a) return false;
  const norm = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
  try {
    if (import.meta.url === `file://${norm(a)}`) return true;
    if (path.basename(a).toLowerCase() === 'kb-followup.mjs'
      && path.dirname(norm(a)) === path.dirname(norm(fileURLToPath(import.meta.url)))) return true;
  } catch { /* 比不出来就当不是主程序，宁可不跑也别误跑 */ }
  return false;
})();
if (isMain) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const brief = args.includes('--brief');
  const noWrite = args.includes('--no-write');
  const doRun = args.includes('--run');
  const i = args.indexOf('--lib');
  const only = i >= 0 ? args[i + 1] : null;

  if (args.includes('--selftest')) {
    const r = selftest();
    for (const c of r.checks) console.log(`  ${c.pass ? '✓' : '✗'} ${c.name}${c.detail && !c.pass ? `  (${c.detail})` : ''}`);
    console.log(r.ok ? '\n阳性对照通过：检测器确实会报错，不是恒绿装饰' : '\n阳性对照失败：检测器坏了，别信它的绿');
    process.exit(r.ok ? 0 : 1);
  }

  const ci = args.indexOf('--confirm');
  if (ci >= 0) {
    const r = confirmCase(args[ci + 1]);
    console.log(r.ok ? `已确认：${r.id}（${r.confirmedAt}）` : `失败：${r.error}`);
    process.exit(r.ok ? 0 : 1);
  }

  const rep = await buildReport({ doRun, only });
  if (!noWrite) saveReport(rep);
  if (asJson) {
    console.log(JSON.stringify(rep, null, 1));
  } else if (brief) {
    const t = rep.totals;
    const bad = t.P0 + t.P1;
    console.log(bad
      ? `资料库跟进：${t.P0} 致命 · ${t.P1} 断链 · ${t.P2} 待理 · ${t.P3} 欠账`
      : `资料库跟进：无断链（${t.P2} 待理 · ${t.P3} 欠账）`);
  } else {
    console.log(`\n资料库自动跟进 · ${rep.generatedAt}${rep.ran ? '（已真跑回归）' : '（未跑回归，加 --run 真跑）'}`);
    for (const lib of rep.libraries) {
      const b = lib.byLevel;
      const flag = lib.groups.length ? '' : '✓ ';
      console.log(`\n${flag}■ ${lib.name}  ${lib.total} 条 · 干净 ${lib.clean} · P0 ${b.P0} / P1 ${b.P1} / P2 ${b.P2} · 欠账 ${b.P3}`);
      for (const g of lib.groups) {
        console.log(`  [${g.level}] ${g.type} × ${g.ids.length}`);
        for (const s of g.samples) console.log(`        ${s.slice(0, 150)}`);
        if (g.ids.length > g.samples.length) console.log(`        …另 ${g.ids.length - g.samples.length} 条`);
      }
    }
    const t = rep.totals;
    console.log(`\n合计：P0 ${t.P0} · P1 ${t.P1} · P2 ${t.P2} · P3 ${t.P3}${noWrite ? '（未落账）' : `｜账：${REPORT_FILE}`}`);
  }
  if (rep.totals.P0 > 0) process.exit(2);
}
