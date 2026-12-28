#!/usr/bin/env node
/**
 * 经验 → 案例 沉淀器（2026-11-16）
 *
 * 背景：这两天的经验都写进了各项目的 经验.md（共 179 条），但控制台「案例沉淀」只数
 * 案例库/index.json（停在 11-05 的 88 条），于是"明明在积累，面板却不动"。
 *
 * 老大定的口径：**经验必须能复用、足够精炼、不要什么都往里写**。
 * 所以这里不是无脑导入，而是一道闸门：
 *   · 必须有 根因 + 解法 + 复发条件（缺一条就不算可复用）
 *   · 标题 6~50 字；三段各自压成一句 ≤ 200 字
 *   · 标题/正文出现「待验证 / 疑似 / 暂缓 / 观察期 / 未复现」→ 跳过（还没定论的不算案例）
 *   · 与已有案例标题重复、或症状开头高度重复 → 跳过
 *
 * 用法：
 *   node scripts/lib-sink-cases.mjs            # 只看会写什么（默认 dry-run）
 *   node scripts/lib-sink-cases.mjs --apply    # 真写，写前自动备份 index.json
 *   node scripts/lib-sink-cases.mjs --project QQ微信桥接 --apply
 *   node scripts/lib-sink-cases.mjs --json     # 只吐机器可读摘要（2026-12-03 加）
 *
 * --json（2026-12-03）：人读的输出有 30 行/库的滚动明细，人工判断「该补哪一样」时
 * 要翻长文。本模式把所有人类可读输出静音，只在末尾吐一份 JSON：
 *   可沉淀条数 / 跳过原因分布 / 绑不到测试的条数与逐条清单（title + reason + detail）。
 * 好处：面板、脚本、另一个 agent 都能直接消费，不用再从长文里数数
 * （上一轮 28 vs 34 两个数并存就是这么来的）。
 */
import { readFile, writeFile, readdir, stat, mkdir, copyFile } from 'node:fs/promises';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { createRequire } from 'node:module';
const require2 = createRequire(import.meta.url);
/* 2026-12-02：闸门体检的经验条目判据要与 kb 侧同一份（kb-exp-lib.cjs）。
   以前这里是「有 经验/ 分片就只读分片」→ 经验.md 里直接写的内联条目整体被忽略，
   于是控制台「闸门够格 / 可入库」比实际少（用户报「没跟上」）。
   现在复用 kb 侧的 inlineEntries()（已排除月份分组与索引指针行），
   再交给本文件的 parseExperience 抽字段 —— 字段口径仍是这一份，不另造。 */
/** kb 侧的案例规则（锚点豁免的受控分类）—— 判据单一真源，不在本文件另抄一份。 */
function kbCaseRulesCandidates() {
  /* 惰性求值：KNOWLEDGE_ROOT 在下面才定义，模块顶层直接引用会 TDZ 报错 */
  return [
    process.env.KB_CASE_RULES,
    path.resolve(KNOWLEDGE_ROOT, '..', '..', 'kb', 'kb-case-rules.cjs'),
    '/home/user/.workbuddy/kb/kb-case-rules.cjs',
    'D:/agent-data/.workbuddy/kb/kb-case-rules.cjs',
  ].filter(Boolean);
}
function loadCaseRules() {
  for (const p of kbCaseRulesCandidates()) {
    try { const m = require2(p); if (m && typeof m.suggestExemptKind === 'function') return m; } catch { /* 试下一个 */ }
  }
  return null;
}

function kbExpLibCandidates() {
  /* 惰性求值：KNOWLEDGE_ROOT 在下面才定义，模块顶层直接引用会 TDZ 报错 */
  return [
    process.env.KB_EXP_LIB,
    path.resolve(KNOWLEDGE_ROOT, '..', '..', 'kb', 'kb-exp-lib.cjs'),
    '/home/user/.workbuddy/kb/kb-exp-lib.cjs',
    'D:/agent-data/.workbuddy/kb/kb-exp-lib.cjs',
  ].filter(Boolean);
}
function loadKbExpLib() {
  for (const p of kbExpLibCandidates()) {
    try {
      /* require 缓存同样是进程级、永不过期：改了 kb-exp-lib.cjs 不重启桥接就还是旧判据
         （这一层是「内联条目判据」的来源，判据变了控制台的数就得跟着变）。
         做法：按 mtime 判定 —— 没变就复用缓存，变了才清缓存重 require。
         平时零成本（一次 stat + 一次查表），改完立即生效。 */
      const resolved = require2.resolve(p);
      let stamp = 0;
      try { stamp = require2('node:fs').statSync(resolved).mtimeMs; } catch {}
      const cached = require2.cache && require2.cache[resolved];
      if (cached && cached.exports && cached.exports.__kbExpLibStamp === stamp) return cached.exports;
      if (cached) delete require2.cache[resolved];
      const mod = require2(resolved);
      try { Object.defineProperty(mod, '__kbExpLibStamp', { value: stamp, enumerable: false, configurable: true }); } catch {}
      return mod;
    } catch { /* 试下一个 */ }
  }
  return null;
}
/** 经验.md 里的内联条目（真条目；指针行与月份分组不算） */
function inlineExperienceEntries(expMd) {
  const lib = loadKbExpLib();
  if (!lib || typeof lib.inlineEntries !== 'function') return [];
  let list = [];
  try { list = lib.inlineEntries(String(expMd || '')) || []; } catch { return []; }
  if (!list.length) return [];
  /* 转成 parseExperience 的输入形态，字段抽取复用既有正则（同一套口径） */
  const md = list.map((e) => {
    const body = String(e.body || '').split('\n').slice(1).join('\n');
    return '## ' + e.title + '\n\n' + body;
  }).join('\n\n');
  return parseExperience(md);
}
// 知识库根：默认真库；KB_SINK_ROOT 可指向隔离目录（测试写入路径用，不碰真库）。
export const KNOWLEDGE_ROOT = process.env.KB_SINK_ROOT
  || '/home/user/.workbuddy/user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal/knowledge';
const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
// --json（2026-12-03）：只吐机器可读摘要，人读的明细全部静音。
const JSON_OUT = argv.includes('--json');
const ONLY = (() => {
  const i = argv.indexOf('--project');
  return i >= 0 ? argv[i + 1] : '';
})();

const MAX_TITLE = 50;
const MAX_FIELD = 200;
const MIN_TITLE = 6;
const SKIP_RE = /(待验证|疑似|暂缓|观察期|未复现|不确定)/;
const FIELD_KEYS = ['症状', '根因', '解法', '复发条件'];
// 同义写法：老条目里有「原因 / 改法 / 何时再犯」这类，不能因为换个词就漏掉。
const FIELD_ALIASES = {
  '症状': ['症状', '现象', '表现'],
  '根因': ['根因', '原因', '根因分析'],
  '解法': ['解法', '改法', '修复', '解决办法'],
  '复发条件': ['复发条件', '复发', '何时再犯', '注意'],
};

/** 把多行/多级的项目压成一句：去掉 markdown 装饰、只留第一句（。；），超长截断。 */
function squeeze(text, max = MAX_FIELD) {
  let s = String(text || '')
    .replace(/^\s*[-*•]\s*/gm, '')
    .replace(/\*\*/g, '')
    .replace(/^\s*\*+\s*/gm, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  const firstSentence = s.split(/(?<=[。；;])/)[0] || s;
  s = firstSentence.trim();
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s;
}

/** 从 经验.md 里切出条目：以 `## ` 开头的块，首行是「日期 · 标题」。 */
export function parseExperience(md) {
  const blocks = String(md || '').split(/^## /m).slice(1);
  const out = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const head = (lines[0] || '').trim();
    const m = /^(\d{4}-\d{2}-\d{2})(?:\s+\d{1,2}:\d{2})?\s*[·\-—]\s*(.+)$/.exec(head);
    const title = String((m ? m[2] : head) || '').trim();
    const date = m ? m[1] : '';
    const body = lines.slice(1).join('\n');
    // 按「- **字段**：」切段（含同义写法）
    const fields = {};
    for (const key of FIELD_KEYS) {
      for (const alias of (FIELD_ALIASES[key] || [key])) {
        if (fields[key]) break;
        const re = new RegExp(`\\*\\*${alias}\\*\\*[:：]([\\s\\S]*?)(?=\\n\\s*-\\s*\\*\\*|\\n---|$)`);
        const hit = re.exec(body);
        if (hit) fields[key] = hit[1];
      }
    }
    out.push({ date, title, raw: fields });
  }
  return out;
}

/**
 * 索引制分片解析（2026-11-28 修）。
 * 背景：11-25 把 经验.md 改成索引页（只留一行摘要 + 指针，正文搬到同目录 经验/*.md），
 * 老 parseExperience 仍按 `## ` 切索引页 → 全库只认出 1 条，闸门形同虚设。
 * 这里读分片目录：一片 = 一条经验，H1 是标题（尾部可带「（2026-11-27）」），
 * `## 症状/根因/解法/复发条件`（含同义写法）是可选字段。老函数保留给未分片的旧项目。
 * 字段抽取沿用 parseExperience 的正则与别名，不另造口径。
 */
export async function parseExperienceDir(expFile, entries) {
  const dir = path.join(path.dirname(expFile), '经验');
  let files = [];
  try { files = (await readdir(dir)).filter((f) => f.endsWith('.md')); } catch { return entries; }
  for (const f of files) {
    let md = '';
    try { md = await readFile(path.join(dir, f), 'utf8'); } catch { continue; }
    // 分片有两种历史格式（2026-11-28 实测 73 片：3 片有 H1，70 片是 H2 标题 + 粗体字段）：
    //   A. `# 标题（2026-11-27）` + `## 症状/根因/解法/复发条件`
    //   B. `## 2026-11-03 · 标题` + `- **症状**：...`
    // 抽取范围必须限定在「标题块」内，否则同目录其他经验/社区参考段会串味。
    const h1 = /^#\s+(.+)$/m.exec(md);
    const h2 = /^##\s+(\d{4}-\d{2}-\d{2})\s*[·\-—]\s*(.+)$/m.exec(md);
    let head = '';
    let date = '';
    let scope = md;
    if (h1 && !h1[1].startsWith('分片自')) {
      head = h1[1].trim(); scope = md.slice(h1.index);
      const dm = /[（(](\d{4}-\d{2}-\d{2})[^)）]*[)）]\s*$/.exec(head) || /[·\-—]\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(head);
      if (dm) { date = dm[1]; head = head.slice(0, dm.index).trim(); }
    } else if (h2) {
      date = h2[1]; head = h2[2].trim();
      const start = h2.index;
      const next = md.indexOf('\n## ', start + 3);
      scope = next >= 0 ? md.slice(start, next) : md.slice(start);
    } else continue;
    // 2026-11-28 补：不少分片标题行不带日期，日期只在文件名里（2026-11-28-xxx.md）。
    // 提案 id = 日期+slug(标题)，缺日期会让提案永远对不上 → 用文件名兜底。
    if (!date) { const fm = /^(\d{4}-\d{2}-\d{2})[-_]/.exec(f); if (fm) date = fm[1]; }
    if (!head || head.startsWith('分片自')) continue;
    const fields = {};
    for (const key of FIELD_KEYS) {
      for (const alias of (FIELD_ALIASES[key] || [key])) {
        if (fields[key]) break;
        const re = new RegExp(`##\\s+${alias}[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|$)`, 'm');
        const hit = re.exec(scope);
        if (hit && hit[1].trim()) { fields[key] = hit[1]; break; }
        const re2 = new RegExp(`\\*\\*${alias}\\*\\*[:：]([\\s\\S]*?)(?=\\n\\s*-\\s*\\*\\*|\\n---|$)`, 'm');
        const hit2 = re2.exec(scope);
        if (hit2 && hit2[1].trim()) fields[key] = hit2[1];
      }
    }
    entries.push({ date, title: head, raw: fields, file: f });
  }
  return entries;
}

/**
 * 挑「信息量最大的一句」而不是机械取第一句（2026-11-16 优化）。
 * 起因：原实现取首句，很多条目的首句是代码片段（`discoverProjects() 里 if (!roots.length) continue;`），
 * 读起来像摘录而不是根因。这里按「中文字数 + 是否含因果词 − 代码片段惩罚」打分。
 */
function pickSentence(text, max = 140) {
  const s = squeeze(text, Infinity);
  if (!s) return '';
  const parts = s.split(/(?<=[。；;！？!?])/).map((x) => x.trim()).filter(Boolean);
  const score = (x) => {
    const cn = (x.match(/[\u4e00-\u9fa5]/g) || []).length;
    const causal = /(因为|由于|导致|所以|才|只|没|把|必须|不要|改成|改为|需要)/.test(x) ? 6 : 0;
    const asciiRatio = ((x.match(/[\x00-\x7F]/g) || []).length) / Math.max(1, x.length);
    // 代码片段（ASCII 占比过半，或以标识符/括号开头）一律压到底
    const codey = asciiRatio > 0.65 ? 30 : (/^[a-zA-Z_$)\]]/.test(x) ? 12 : 0);
    return cn + causal - codey;
  };
  const best = parts.slice().sort((a, b) => score(b) - score(a))[0] || s;
  // 半截代码（ASCII 占比 > 0.7 且几乎没有中文）宁可留空，让上层按"信息量不足"跳过，
  // 也不把 `roots.length) continue;` 这种碎片当根因写进案例库。
  const asciiRatio = ((best.match(/[\x00-\x7F]/g) || []).length) / Math.max(1, best.length);
  const cnCount = (best.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (asciiRatio > 0.7 && cnCount < 8) return '';
  return best.length > max ? best.slice(0, max - 1) + '…' : best;
}

/**
 * 症状词：从原文里取「用户会说出口」的短片段（≤12 字），不是整句摘要。
 *
 * 为什么（2026-12-03 修）：原来这里是 squeeze(症状, 120) —— 把整段症状压成一句长话
 * 存进 symptom 数组。检索侧是整串包含匹配（said.includes(症状词)），
 * 用户不会复述我们写的总结句 → 这类 symptom 永远命中不了，
 * 而它又「有值、不报错、lint 只报过长」→ 案例看着在库、实际搜不到。
 * 本轮 --apply 写进 00 库的那批 50/60/73/103 字症状就是这么来的。
 *
 * 取法（不改写、不翻译、不造词）：
 *   ① 引号里的原话优先（「…」『…』“…”）——那才是用户真说过的句子；
 *   ② 再按标点/空格切句段，取长度 2~12 的片段；
 *   ③ 都取不到 → 退回整句（宁可长也别造词），由 lint 如实报「过长」等人核。
 */
const SYMPTOM_MAX_LEN = 12;   // 与 kb-case-lint.mjs 的 MAX_LEN 对齐
// 叙述词黑名单：这些是我们写摘要时的措辞，不是用户说出口的话 → 不收进症状词。
const NARRATIVE_WORDS = /(老大|小吉|用户|我们)(突然)?(说|反馈|描述|提到)|举了|导致|结果|说明|发现|看到|复现|表现为|症状是|原话|案例库|索引/;
export function symptomPhrases(raw) {
  const s = String(raw || '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const out = [];
  const push = (v) => {
    const x = String(v || '').trim();
    if (x.length >= 2 && x.length <= SYMPTOM_MAX_LEN && !out.includes(x)) out.push(x);
  };
  // ① **只在引号里取**（「…」『…』“…”）——引号里是用户真说过的句子。
  //    引号内容再按中文标点切（不按空格切：空格会把 `config.json` / `R@8` 切成代码碎片）。
  for (const m of s.matchAll(/[「『“"']([^「」『』“”"']{2,})[」』”"']/g)) {
    for (const seg of m[1].split(/[，。；;、!！?？：:]+/)) push(seg);
  }
  // ② 没有引号时：整句本身就当用户原话收（前提是它已经够短）。
  //    **不按标点乱切叙述句**——切出来的是「可库里搜不到标题为」这类我们的摘要残渣，不是用户的话。
  //    整句太长就交给 lint 如实报「过长」等人核，宁可长也别造词。
  if (!out.length) {
    const whole = s.trim();
    if (whole.length <= SYMPTOM_MAX_LEN && !NARRATIVE_WORDS.test(whole)) push(whole);
  }
  return out;
}

/**
 * 生成一条案例的 md（含 YAML frontmatter）。
 *
 * frontmatter 必须带 symptom（2026-12-03 手册新规）：md 没有它，索引条目的症状词
 * 只能靠「继承旧索引」，一旦索引被全量 rebuild 就又变哑条目（永远搜不到也不报错）。
 * symptom 逐条列进 frontmatter，与索引侧同源（同一份数组）。
 *
 * 提成导出函数是为了能被测试直接断言：拼出来的 frontmatter 必须能被 js-yaml 解析，
 * 且 symptom 是数组（不是字符串）。模板在函数里跑过一次才算数。
 */
export function buildCaseMd(id, c, domain, project) {
  const symLines = (c.symptom || []).map((s) => `  - ${JSON.stringify(String(s))}`).join('\n');
  const head = [
    '---',
    `id: ${id}`,
    `title: ${JSON.stringify(String(c.title || ''))}`,
    `domain: ${domain}`,
    `tags: [${project}]`,
    `date: ${c.date}`,
    'status: resolved',
    'related: []',
    'symptom:',
    symLines,
    '---',
  ].join('\n');
  const body = [
    '',
    '## 现象',
    `- ${(c.symptom || []).join(' / ')}`,
    '',
    '## 根因',
    `- ${c.root}`,
    '',
    '## 修复 / 规范',
    `- ${c.fix}`,
    '',
    '## 注意 / 后续',
    `- ${c.recurrence}`,
    '',
  ].join('\n');
  return head + body;
}

/** 条目收集（唯一口径）的对外导出：与 collectEntries 同源（分片 + 经验.md 内联）。 */
export async function collectEntriesPublic(dir) { return collectEntries(dir); }

/** 闸门：只留"下次能照着用"的。返回 {ok, reason, item}。 */
export function toCase(entry) {
  const title = String(entry.title || '').replace(/\s+/g, ' ').trim();
  const symptom = squeeze(entry.raw?.['症状'] || '', 120);
  // 症状词数组：优先用原话短片段；没有可取片段时退回整句（长句由 lint 如实报出来）。
  const phrases = symptomPhrases(entry.raw?.['症状'] || '');
  const symptomList = phrases.length ? phrases : [symptom];
  const root = pickSentence(entry.raw?.['根因'] || '');
  const fix = pickSentence(entry.raw?.['解法'] || '');
  const recurrence = pickSentence(entry.raw?.['复发条件'] || '');
  if (title.length < MIN_TITLE) return { ok: false, reason: '标题太短' };
  if (title.length > MAX_TITLE) return { ok: false, reason: '标题太长' };
  if (!root || !fix) return { ok: false, reason: '缺根因/解法' };
  if (!recurrence) return { ok: false, reason: '缺复发条件（不可复用）' };
  if (!symptom) return { ok: false, reason: '缺症状' };
  if (SKIP_RE.test(title + symptom + root)) return { ok: false, reason: '还没定论' };
  // 「不要什么都往里写」的第二道尺子：信息量不够的（根因/解法一句话都写不清）不收。
  if (root.length < 15 || fix.length < 15) return { ok: false, reason: '信息量不足' };
  if (/^(补记|记录|小结|待办)/.test(title)) return { ok: false, reason: '不是案例' };
  return {
    ok: true,
    item: { id: `${entry.date || 'undated'}-${slug(title)}`, date: entry.date || '', title, symptom: symptomList, root, fix, recurrence },
  };
}

function slug(title) {
  const ascii = String(title).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '');
  return ascii.slice(0, 40) || 'case';
}

/** 项目 → 案例域（沿用既有 domain 取值：ops / model / bridge / voice / kb）。 */
function DOMAIN_OF(project) {
  const p = String(project || '');
  if (/语音|合成|RVC|音频/.test(p)) return 'voice';
  if (/模型|路由|图文/.test(p)) return 'model';
  if (/图书馆/.test(p)) return 'kb';
  return 'bridge';
}

async function readJson(p, fallback) {
  try { return JSON.parse(await readFile(p, 'utf8')); } catch { return fallback; }
}

export async function findProjectDirs(root, acc = []) {
  let entries = [];
  try { entries = await readdir(root, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    const files = await readdir(dir).catch(() => []);
    if (files.includes('项目卡.md') && files.includes('经验.md')) acc.push(dir);
    else await findProjectDirs(dir, acc);
  }
  return acc;
}

/**
 * 标题归一（去重判据）。**引号族必须一起归一**（2026-12-02 实测）：
 * 同一条内容在经验条目里写 `「潜水/沉睡/收尾」`、在案例库里写 `"潜水/沉睡/收尾"`，
 * 只归一空白与标点就判不出是同一条 → 写入路径把第二条追加进去 → 同库出现两条同 id 案例
 * → 向量库按 cid 去重（索引只存一份）→ 覆盖率永远缺 N、连带把护栏测试拉红。
 */
function normTitle(s) {
  return String(s || '')
    .replace(/[\s·\-—:：,，。.]/g, '')
    .replace(/[「」“”"'‘’《》【】（）()]/g, '')
    .slice(0, 24);
}

// ── regression 绑定（2026-11-21 修）──────────────────────────────────────────
// 老问题：这里原来把 `regression` 无条件填成 `'n/a'`。`n/a` 的含义是「人判断过，
// 这件事没法用测试守住」，属于结论；机械沉淀没有资格替人下这个结论。
// 后果是 11-21 新加的门槛（n/a 必须带 regression_exempt 理由）被这条默认值绕过，
// 库里的「可回归率」被人为做低，而且看不出是谁欠的。
// 现在的口径：能用现成分析结果绑到真测试就绑；绑不到就**不写这条**，并列出待人工声明，
// 宁可数字少一条，也不留假 n/a。
async function loadRegressionSuggest(indexFile) {
  const p = path.join(path.dirname(indexFile), '.regression-suggest.json');
  const arr = await readJson(p, []);
  return new Map((Array.isArray(arr) ? arr : []).map((x) => [String(x.id), x]));
}

/**
 * 绑定判定 + **为什么没绑上**（2026-12-02）。
 * 为什么要给理由：面板只给「待绑 44 条」这个数，人没法干活 ——
 * 给出「缺回归提案 / 提案指向的脚本不存在 / 提案状态不对」，才知道该补哪一样。
 * 候选脚本必须真的存在，否则宁可不绑（假绑定比没绑定更坏）。
 */
/**
 * 项目代码根（项目卡里的 **代码** 字段）—— 判据单一真源，提案草案器也复用这一份。
 * 同步实现：提案草案器要在建池时同步拿代码根，不能等 async。
 */
export function projectCodeRoot(dir) {
  let md = '';
  try { md = readFileSync(path.join(dir, '项目卡.md'), 'utf8'); } catch { return ''; }
  const m = /\*\*代码\*\*[：:]\s*`([^`]+)`/.exec(md);
  return m ? m[1].replace(/\\/g, '/') : '';
}

/**
 * 跨根兜底（2026-12-02 新增）：提案值如果在本项目**自己的代码根**下真实存在，也算绑上。
 * 为什么需要：提案机制原本只认桥接 scripts/，而 kb 侧项目的真回归脚本躺在
 * ~/.workbuddy/kb 根下（test-kb-*.mjs）—— 机制上绑不上，那 25 条 kb 侧待绑永远绑不了。
 * 收紧在哪：只在项目卡声明的代码根内解析；文件必须真实存在；其它地方一律不认。
 * 绑不上时仍然报 script-missing，不放宽成「大概在」。
 */
function withinRoot(p, root) {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveInCodeRoot(cand, codeRoot) {
  if (!cand || !codeRoot) return '';
  const raw = String(cand);
  const rootAbs = path.resolve(codeRoot);
  const tries = [];
  if (path.isAbsolute(raw)) {
    // 绝对路径也一样：必须在代码根内，否则「别的根一律不认」就是空话
    if (!withinRoot(raw, rootAbs)) return '';
    tries.push(raw);
  } else {
    tries.push(path.join(rootAbs, raw));
    tries.push(path.join(rootAbs, 'scripts', raw));
  }
  for (const p of tries) {
    if (!withinRoot(p, rootAbs)) continue;   // 相对路径里带 .. 走出去的，同样不认
    try { if (existsSync(p) && statSync(p).isFile()) return p.replace(/\\/g, '/'); } catch { /* 不存在就换下一个 */ }
  }
  return '';
}

function regressionBinding(suggest, c, available, codeRoot) {
  // 提案 id 有两套形状（历史原因）：日期**去横线**（提案机制产出的）与日期**带横线**（toCase 生成的案例 id）。
  // 此前只认一种 → 另一形状的存量案例永远「缺回归提案」，提案也绑不上它（2026-12-02 修）。
  // 两种都试，兼容存量；新写入的案例统一用提案那套形状（见写库路径）。
  const base = slug(c.title);
  const raw = String(c.date || '');
  const ids = [`${raw.replace(/-/g, '')}-${base}`, `${raw}-${base}`];
  const s = ids.map((x) => suggest.get(x)).find(Boolean);
  if (!s) return { script: '', reason: 'no-proposal', detail: '案例库旁没有这条的回归提案（.regression-suggest.json）' };
  const cand = s.status === 'propose' ? s.primary : s.status === 'keep' ? s.existing : '';
  if (!cand) return { script: '', reason: 'bad-status', detail: '提案 status=' + (s.status || '(空)') + '（要 propose 或 keep）' };
  const rel = String(cand).startsWith('scripts/') ? String(cand) : `scripts/${cand}`;
  if (!available.has(path.basename(rel))) {
    const alt = resolveInCodeRoot(cand, codeRoot);
    if (alt) return { script: alt, reason: 'bound', detail: alt + '（项目代码根）' };
    return { script: '', reason: 'script-missing', detail: rel + ' 在 scripts/ 里不存在' };
  }
  return { script: rel, reason: 'bound', detail: rel };
}

/** 老接口保留：只要绑上的脚本名，没绑上给空串。 */
async function resolveRegression(suggest, c, available) {
  return regressionBinding(suggest, c, available).script;
}

/**
 * 只读闸门体检（2026-11-28）：给控制台用，回答「这个项目有多少条经验够格沉淀、哪些缺件」。
 * 与 main() 共用同一套解析 + toCase + 去重口径，保证「控制台说的」和「真跑脚本说的」同源。
 * 不做 regression 绑定、不写库——绑定是 main() 的职责，体检只报闸门判定。
 */
/**
 * 条目收集（唯一口径，2026-12-02）：闸门体检（auditSink，给控制台）与干跑（main）必须用**同一份**。
 * 之前两边各写一遍，结果两头都错：
 *   · 无分片项目：面板把内联条目计了两次（parseExperience 已经含内联，又 concat 了一次）
 *     → 跨机交付适配 / 语义判定与评测 / 防渗透防御 / 抖音屏幕读取 / 60e / DSH世界记忆 / GPT语音
 *       这 7 个项目的「条目数」与「够格数」全部翻倍（实测 2 条 → 报 4 条）。
 *   · 有分片项目：干跑（main）只读分片，把 经验.md 里的内联条目整批漏掉
 *     → 面板说 344 条、干跑说 319 条，同一库两个数。
 * 现在统一成：分片（有就读）+ 经验.md 内联条目（走 kb-exp-lib 的 inlineEntries，
 * 已排除月份分组与索引指针行），**任何一条都不重复计**。
 */
async function collectEntries(dir) {
  const expFile = path.join(dir, '经验.md');
  const expMd = await readFile(expFile, 'utf8').catch(() => '');
  const shardDir = path.join(dir, '经验');
  const hasShards = await readdir(shardDir).then((xs) => xs.some((x) => x.endsWith('.md'))).catch(() => false);
  const shards = hasShards ? await parseExperienceDir(expFile, []) : [];
  return shards.concat(inlineExperienceEntries(expMd));
}

export async function auditSink(dir, available) {
  const entries = await collectEntries(dir);
  const card = await readFile(path.join(dir, '项目卡.md'), 'utf8').catch(() => '');
  const ref = /案例索引[^\n]*?`([^`]+index\.json)`/.exec(card);
  const indexFile = ref ? ref[1].replace(/\\/g, '/') : path.join(dir, '案例库', 'index.json');
  const index = await readJson(indexFile, null);
  const cases = Array.isArray(index?.cases) ? index.cases : [];
  const seen = new Set(cases.map((c) => normTitle(c.title)));
  // 2026-11-28 补：闸门过了不等于能入库——还要过 regression 绑定。复用 main() 同一套
  // loadRegressionSuggest + resolveRegression，让控制台报的「可入库」和真跑脚本一致。
  const pool = available || new Set(await readdir(path.join(ROOT, 'scripts')).catch(() => []));
  const codeRoot = projectCodeRoot(dir);
  const suggest = await loadRegressionSuggest(indexFile);
  const ready = [];
  const bound = [];
  const unbound = [];
  const missing = {};
  /* 「与已有案例重复」单列（2026-12-02）：它的语义是「这条已经是案例了」，
     不是「这条不合格」。混在 missing 里会让人以为库里有几十条经验写坏了。
     仍保留在 missing 里（不破坏既有消费方），另给 dup 供面板分开展示。 */
  let dup = 0;
  /* 待绑清单（2026-12-02）：不只给个数，给每条「为什么没绑上」——
     缺回归提案 / 提案指向的脚本不存在 / 提案状态不对，对应三种不同的补法。 */
  const boundList = [];
  const unboundList = [];
  for (const e of entries) {
    const r = toCase(e);
    if (!r.ok) { missing[r.reason] = (missing[r.reason] || 0) + 1; continue; }
    if (seen.has(normTitle(r.item.title))) { missing['与已有案例重复'] = (missing['与已有案例重复'] || 0) + 1; dup += 1; continue; }
    ready.push(r.item.title);
    const hit = await regressionBinding(suggest, r.item, pool, codeRoot);
    const id = `${(r.item.date || 'undated').replace(/-/g, '')}-${slug(r.item.title)}`;
    if (hit.script) {
      bound.push(r.item.title);
      boundList.push({ id, title: r.item.title, script: hit.script });
    } else {
      unbound.push(r.item.title);
      // 带 symptom：提案草案要靠症状词去找候选测试脚本（只有标题太窄）
      unboundList.push({ id, title: r.item.title, symptom: (r.item.symptom || [])[0] || '', reason: hit.reason, detail: hit.detail });
    }
  }
  const unboundReasons = {};
  for (const u of unboundList) unboundReasons[u.reason] = (unboundReasons[u.reason] || 0) + 1;
  return {
    // indexFile 也返回出来：提案文件的位置由它决定（案例库旁 .regression-suggest.json），
    // 提案草案生成器要靠它告诉人「往哪写」，自己重算一遍就会抄出第二份判据。
    indexFile,
    total: entries.length, ready: ready.length, readyTitles: ready.slice(0, 3), missing,
    dup,
    shardMode: entries.some((x) => x.file),
    bound: bound.length, unbound: unbound.length, unboundTitles: unbound.slice(0, 3),
    boundList, unboundList, unboundReasons,
  };
}

/**
 * --json 摘要（2026-12-03 加）：给人/给脚本一份「数 + 逐条清单」，
 * 避免从人读的滚动明细里数数（上一轮 28 vs 34 两个数并存就是这么来的）。
 */
function buildSummary(report, totalBound, totalUnbound) {
  const reasonCounts = {};
  const projects = report.map((r) => {
    const reasons = {};
    for (const u of (r.unboundWhy || [])) reasons[u.reason] = (reasons[u.reason] || 0) + 1;
    for (const [k, v] of Object.entries(reasons)) reasonCounts[k] = (reasonCounts[k] || 0) + v;
    return {
      project: r.project,
      entries: r.entries || 0,
      existing: r.existing || 0,
      fresh: (r.fresh || []).length,
      bound: (r.bound || []).length,
      unbound: (r.unbound || []).length,
      skipped: r.skipped || {},
      unboundReasons: reasons,
      unboundItems: (r.unboundWhy || []).map((u) => ({ title: u.title, reason: u.reason, detail: u.detail })),
      boundItems: (r.bound || []).map((c) => ({ title: c.title, date: c.date, regression: c.regression })),
    };
  });
  return {
    generatedAt: new Date().toISOString(),
    mode: APPLY ? 'apply' : 'dry-run',
    knowledgeRoot: KNOWLEDGE_ROOT,
    totals: {
      projects: report.length,
      entries: report.reduce((n, r) => n + (r.entries || 0), 0),
      existing: report.reduce((n, r) => n + (r.existing || 0), 0),
      fresh: report.reduce((n, r) => n + (r.fresh || []).length, 0),
      bound: totalBound,
      unbound: totalUnbound,
    },
    unboundReasons: reasonCounts,
    projects,
  };
}

async function main() {
  const dirs = await findProjectDirs(KNOWLEDGE_ROOT);
  // --json：人读的明细全部静音，末尾只吐 JSON（写入逻辑不变）。
  const humanLog = console.log;
  if (JSON_OUT) console.log = () => {};
  // 候选测试脚本白名单：绑定时必须能在 scripts/ 里真的看到，防「绑了一个不存在的脚本」。
  const available = new Set(await readdir(path.join(ROOT, 'scripts')).catch(() => []));
  const report = [];
  for (const dir of dirs) {
    const name = path.basename(dir);
    if (ONLY && name !== ONLY && !dir.includes(ONLY)) continue;
    // 条目口径与闸门体检完全一致（2026-12-02）：分片 + 经验.md 内联条目，不重复计、也不漏。
    const entries = await collectEntries(dir);
    const cardPath = path.join(dir, '项目卡.md');
    const card = await readFile(cardPath, 'utf8').catch(() => '');
    // 项目卡里可能写明了「案例索引」在库外（QQ桥接就指向 D:/qq-bridge/knowledge-base/index.json），
    // 按卡片说的走，绝不另建一份（卡上原话：别另建）。
    const ref = /案例索引[^\n]*?`([^`]+index\.json)`/.exec(card);
    const indexFile = ref ? ref[1].replace(/\\/g, '/') : path.join(dir, '案例库', 'index.json');
    const index = await readJson(indexFile, null);
    const mdSchema = Boolean(index && Array.isArray(index.cases) && index.cases.some((c) => c.file));
    const cases = Array.isArray(index?.cases) ? index.cases : [];
    const seen = new Set(cases.map((c) => normTitle(c.title)));
    const fresh = [];
    const skipped = {};
    for (const e of entries) {
      const r = toCase(e);
      if (!r.ok) { skipped[r.reason] = (skipped[r.reason] || 0) + 1; continue; }
      const key = normTitle(r.item.title);
      if (seen.has(key)) { skipped['与已有案例重复'] = (skipped['与已有案例重复'] || 0) + 1; continue; }
      seen.add(key);
      // regression 留空，不默认 n/a —— 由下游 resolveRegression 绑真测试或拒收（见函数注释）。
      fresh.push({ ...r.item, source: `经验.md · ${r.item.date || '无日期'}`, regression: '' });
    }
    report.push({ project: name, dir, indexFile, mdSchema, external: Boolean(ref), entries: entries.length, existing: cases.length, fresh, skipped, indexExists: Boolean(index) });
  }

  // 写案例前必须拿到 kb-case-rules 的豁免分类判据（单一真源）：读不到就不写，
  // 否则会批量写出「有理由没分类」的案例 → 门槛⑤ 全红（2026-12-02 实测：只有 anchor_exempt 不够）。
  const CASE_RULES = loadCaseRules();
  if (APPLY && !CASE_RULES) {
    console.error('⛔ 读不到 kb-case-rules.cjs（锚点豁免分类判据）→ 不写案例。可用 KB_CASE_RULES 指定真实路径。');
    return;
  }

  for (const r of report) {
    console.log(`\n=== ${r.project}  经验 ${r.entries} 条 / 已有案例 ${r.existing} 条 → 可沉淀 ${r.fresh.length} 条`);
    if (Object.keys(r.skipped).length) console.log('    跳过：' + Object.entries(r.skipped).map(([k, v]) => `${k} ${v}`).join(' · '));
    // 绑不到真测试的条目不写库：只有「绑上了」才算可回归，没绑上的要人来声明（或写 n/a + 理由）。
    const suggest = await loadRegressionSuggest(r.indexFile);
    const bound = [];
    const unbound = [];
    const unboundWhy = [];   // 每条为什么没绑上（2026-12-02）：面板与干跑都要给人「该补哪一样」
    for (const c of r.fresh) {
      const hit = regressionBinding(suggest, c, available, projectCodeRoot(r.dir));
      if (hit.script) bound.push({ ...c, regression: hit.script });
      else { unbound.push(c); unboundWhy.push({ title: c.title, reason: hit.reason, detail: hit.detail }); }
    }
    r.bound = bound;
    r.unbound = unbound;
    r.unboundWhy = unboundWhy;
    if (unbound.length) {
      console.log(`    ⚠ ${unbound.length} 条绑不到现成测试，本次不写（旧行为会填假 n/a）：`);
      const REASON_CN = { 'no-proposal': '缺回归提案', 'script-missing': '提案脚本不存在', 'bad-status': '提案状态不对' };
      const dist = {};
      for (const u of unboundWhy) dist[u.reason] = (dist[u.reason] || 0) + 1;
      console.log('      分布：' + Object.entries(dist).map(([k, v]) => (REASON_CN[k] || k) + ' ' + v).join(' · '));
      for (const u of unboundWhy.slice(0, 30)) console.log(`      · ${u.title} —— ${REASON_CN[u.reason] || u.reason}（${u.detail}）`);
      if (unboundWhy.length > 30) console.log(`      ……还有 ${unboundWhy.length - 30} 条`);
      console.log('      处理：给这些症状补一条 test-*.mjs，或在案例里写 n/a + regression_exempt 理由');
    }
    for (const c of bound.slice(0, 3)) {
      console.log(`    · [${c.date}] ${c.title}`);
      console.log(`      根因：${c.root.slice(0, 70)}`);
      console.log(`      复发：${c.recurrence.slice(0, 70)}`);
    }
    if (bound.length > 3) console.log(`    ……还有 ${bound.length - 3} 条可写`);
    if (!APPLY || !bound.length) continue;
    // 库外的索引（项目卡里指定的路径）如果不存在，不擅自新建；项目自带目录可以新建案例库。
    if (!r.indexExists && r.external) { console.log('    ! 卡片指定的库外索引不存在，跳过'); continue; }
    const stamp = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(new Date().getHours()).padStart(2, '0')}${String(new Date().getMinutes()).padStart(2, '0')}`;
    try { await copyFile(r.indexFile, `${r.indexFile}.bak-sink-${stamp}`); } catch {}
    await mkdir(path.dirname(r.indexFile), { recursive: true });
    const prev = await readJson(r.indexFile, null);
    let next;
    if (r.mdSchema) {
      // md 型案例库（QQ桥接）：每条写一个 cases/<id>.md，再往索引里加一行。
      const casesDir = path.join(path.dirname(r.indexFile), 'cases');
      await mkdir(casesDir, { recursive: true });
      const added = [];
      // 兜底去重（同 id 不重复进库）：标题归一漏了某种写法时，id 仍能拦住（2026-12-02 加）
      const existingIds = new Set((prev.cases || []).map((c) => String(c.id)));
      for (const c of r.bound) {
        const id = `${c.date.replace(/-/g, '')}-${slug(c.title)}`;
        if (existingIds.has(id)) { console.log(`    · 跳过（同 id 已在库）：${id}`); continue; }
        const file = `cases/${id}.md`;
        const md = buildCaseMd(id, c, DOMAIN_OF(r.project), r.project);
        await writeFile(path.join(casesDir, `${id}.md`), md, 'utf8');
        // 索引条目必须带 symptom（否则只能靠标题命中，等于半死）+ anchors 或 anchor_exempt
        // （2026-11-17 起的新案例无锚点即红线，见 kb-case-rules.cjs 的 caseNeedsAnchor）。
        // 机械沉淀的条目没有单点源码可指 → 写明 anchor_exempt 理由，不假装有锚点。
        added.push({
          id, title: c.title, domain: DOMAIN_OF(r.project), tags: [r.project],
          date: c.date, status: 'resolved', file, related: [],
          symptom: c.symptom,
          symptomSource: 'author',
          regression: c.regression,
          anchor_exempt: '由 lib-sink-cases 从经验条目机械沉淀，结论指向「怎么判/怎么做」而非某段源码；无可指的单点代码锚点。',
          // 豁免必须带受控分类（2026-11-21 起）：只有理由没有分类 = 门槛⑤ 仍判违规。
          // 分类由 kb-case-rules 的 suggestExemptKind 按内容建议（拿不准给 symbol，不放行豁免）。
          anchor_exempt_kind: CASE_RULES.suggestExemptKind(c),
        });
      }
      next = { ...prev, cases: [...prev.cases, ...added], updatedAt: new Date().toISOString() };
    } else {
      // 非 md 型案例库：toCase() 已带 symptom，但同样没有源码锚点 → 补 anchor_exempt 理由。
      const existingIds2 = new Set((prev && prev.cases ? prev.cases : []).map((c) => String(c.id)));
      const fresh = r.bound.filter((c) => {
        const id = `${String(c.date || '').replace(/-/g, '')}-${slug(c.title)}`;
        if (existingIds2.has(id)) { console.log(`    · 跳过（同 id 已在库）：${id}`); return false; }
        return true;
      }).map((c) => ({
        ...c,
        // 案例 id 统一用**提案那套形状**（日期去横线）→ 「提案 id == 案例 id」成立，按 id 就能反查案例。
        // toCase 给的 id 带横线，是历史另一形状（存量不动）。
        id: `${String(c.date || '').replace(/-/g, '')}-${slug(c.title)}`,
        symptomSource: 'author',
        anchor_exempt: '由 lib-sink-cases 从经验条目机械沉淀，结论指向「怎么判/怎么做」而非某段源码；无可指的单点代码锚点。',
        anchor_exempt_kind: CASE_RULES.suggestExemptKind(c),
      }));
      next = prev && Array.isArray(prev.cases)
        ? { ...prev, cases: [...prev.cases, ...fresh], updatedAt: new Date().toISOString() }
        : { project: r.project, created: new Date().toISOString().slice(0, 10), cases: fresh };
    }
    if (typeof next.count === 'number') next.count = next.cases.length;
    await writeFile(r.indexFile, JSON.stringify(next, null, 2) + '\n', 'utf8');
    console.log(`    ✓ 已写入 ${r.indexFile}（新增 ${r.bound.length}，合计 ${next.cases.length}）`);
  }

  const totalBound = report.reduce((n, r) => n + (r.bound?.length || 0), 0);
  const totalUnbound = report.reduce((n, r) => n + (r.unbound?.length || 0), 0);
  console.log(`\n合计可沉淀 ${totalBound} 条${APPLY ? '（已写入）' : '（dry-run，加 --apply 才写）'}${totalUnbound ? `；${totalUnbound} 条绑不到测试，未写（需人工声明）` : ''}`);
  if (JSON_OUT) {
    console.log = humanLog;
    console.log(JSON.stringify(buildSummary(report, totalBound, totalUnbound), null, 2));
  }
}

if (process.argv[1] && process.argv[1].endsWith('lib-sink-cases.mjs')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
