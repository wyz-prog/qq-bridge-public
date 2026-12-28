#!/usr/bin/env node
/**
 * 冗余待查清单（2026-11-19）
 *
 * 老大要的：「系统里堆了一堆没用甚至有害的东西，帮我查明清理；以后监察系统能查
 * 哪个东西造出来用得少，就把它打进冗余待查清单，到时候我好处理」。
 *
 * 所以这个脚本只做三件事：
 *   1. 扫描「用了多少」——不是拍脑袋，而是拿现成证据打分：
 *        · 静态引用：package.json / src / scripts / docs / 规则文档里有没有提到它；
 *        · 运行痕迹：桥日志 / 管家报告 / 备份清理日志里有没有出现过它的名字；
 *        · 被检索次数：知识库案例直接读 kb 的 .state/library-hits.json（图书馆自己的命中账）。
 *   2. 把可疑项写进 state/redundancy-queue.json（冗余待查清单），带证据与建议；
 *   3. 绝不删除、绝不移动任何被扫文件。删不删由人在控制台「冗余待查」页签里决定。
 *
 * 检测类别（kind）：
 *   backup-overflow  同目录同类备份超过保留份数（沿用「只留最近 3 份」规则）
 *   corrupt-snapshot .broken-* 这类写坏的配置快照，留着只会误导恢复
 *   staging-temp     tmp/ 下 backup-stage-* 打包暂存目录（打完包就该没了）
 *   state-residue    state/ 下运行残留（*.tmp、调试 dump、测试音频/图片）
 *   unused-script    零引用、零日志痕迹、且 7 天以上没动过的脚本
 *   stale-report     qq-bridge 根目录的一次性报告 md（零引用、7 天以上没动）
 *   kb-test-residue  知识库 .state 下的测试残留（_orphan-quarantine、t1-*、*-selftest）
 *   low-usage-case   知识库案例：从未被检索命中，或近 30 天命中 ≤2 次
 *   conflict         与现状冲突：npm 脚本指向不存在的文件、文档提到已删脚本、空目录
 *   duplicate-bundle 备份包里内容完全相同的重复包
 *   waste            明显浪费且未轮转的大日志
 *
 * 用法：
 *   node scripts/redundancy-scan.mjs                # 扫描并打印摘要
 *   node scripts/redundancy-scan.mjs --json         # 输出完整清单 JSON
 *   node scripts/redundancy-scan.mjs --if-due       # 当天已扫过就跳过（管家每次巡检调用）
 *   node scripts/redundancy-scan.mjs list           # 看现有清单（不重扫）
 *   node scripts/redundancy-scan.mjs mark <id> kept|ignored --note="..."
 *
 * 人工标记（kept / ignored）会按 id 保留，重扫不会覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const QUEUE_FILE = path.join(STATE, 'redundancy-queue.json');
const STAMP_FILE = path.join(STATE, 'redundancy-scan.stamp');
const HOME = os.homedir();
const KB_DIR = path.join(HOME, '.workbuddy', 'kb');
const KB_STATE = path.join(KB_DIR, '.state');
const KB_HITS = path.join(KB_STATE, 'library-hits.json');
const KB_INVOCATIONS = path.join(KB_DIR, 'invocations.log');
const KB_CASE_INDEX = path.join(ROOT, 'knowledge-base', 'index.json');

const KEEP_BACKUPS = 3;        // 与 backup-prune.mjs 的默认保持同一口径
const SCRIPT_MIN_AGE = 7;      // 脚本至少 7 天没动、且零痕迹，才进待查
// 一次性补丁 / 临时探针脚本（2026-11-27）：文件名以 _patch / _probe / patch- 开头的，
// 是把某次迁移或实验落到磁盘的存档——执行完就该留在原地当「改过什么」的证据，
// 不是待清理的死代码。放进白名单，免得每轮扫描都把它们端到人面前。真要删仍可手动处理。
const ONE_OFF_SCRIPT_RE = /^(?:_patch|_probe|patch-)/i;
const REPORT_MIN_AGE = 7;      // 一次性报告同理
const CASE_MIN_AGE = 14;       // 新案例给 14 天观察期，别刚写完就判死
const CASE_LOW_HITS = 2;       // 「用得少」阈值：近 30 天 ≤2 次
const CASE_LOW_DAYS = 30;
const MAX_TEXT = 1024 * 1024;  // 单文件读取上限，防止把大日志读爆

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'backups', 'tmp', '.trash', '.archives', 'logs',
  'coverage', '.cache', 'state', 'assets', 'audio', 'bin', 'files', 'public',
]);
const REF_EXTS = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml', '.bat', '.cmd', '.vbs', '.ps1', '.sh']);
const SCRIPT_EXTS = new Set(['.mjs', '.js', '.cjs']);
const ROOT_DOC_ALLOW = new Set(['README.md', 'README.en.md', 'AGENTS.md', 'RULES.md', 'HANDOFF.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md']);

function findLibraryRoot() {
  try {
    const base = path.join(HOME, '.workbuddy');
    const dirs = fs.readdirSync(base).filter((n) => /^user-.*-personal$/.test(n));
    if (dirs.length) return path.join(base, dirs[0], 'knowledge');
  } catch { /* 找不到就不扫这块 */ }
  return null;
}
const LIB_ROOT = findLibraryRoot();

const now = Date.now();
const p2 = (n) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const daysOf = (ms) => Math.max(0, Math.round(((now - Number(ms) || now) / 86400000) * 10) / 10);
const mb = (b) => Math.round((Number(b) / 1048576) * 10) / 10;
const kb = (b) => Math.round(Number(b) / 1024);
const rel = (p) => {
  const abs = path.resolve(p);
  const roots = [[ROOT, '.'], [KB_DIR, '~/.workbuddy/kb'], [LIB_ROOT, '~/knowledge']].filter(([r]) => r);
  for (const [r, label] of roots) {
    if (abs.toLowerCase().startsWith(path.resolve(r).toLowerCase() + path.sep)) {
      return path.join(label, path.relative(r, abs)).replace(/\\/g, '/');
    }
  }
  return abs.replace(/\\/g, '/');
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function statSafe(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function readText(p, cap = MAX_TEXT) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return null;
    if (st.size <= cap) return fs.readFileSync(p, 'utf8');
    // 超限只读尾部：日志痕迹一般在最近
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(cap);
      fs.readSync(fd, buf, 0, cap, Math.max(0, st.size - cap));
      return buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

function walk(dir, found, opts = {}, depth = 0) {
  const { skipDirs = SKIP_DIRS, exts = null, maxDepth = 8 } = opts;
  if (depth > maxDepth) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) {
      if (skipDirs.has(ent.name.toLowerCase())) continue;
      walk(full, found, opts, depth + 1);
      continue;
    }
    if (!ent.isFile()) continue;
    if (exts && !exts.has(path.extname(ent.name).toLowerCase())) continue;
    found.push(full);
  }
}

function dirSize(dir, depth = 0) {
  if (depth > 10) return 0;
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) total += dirSize(full, depth + 1);
    else { const st = statSafe(full); if (st) total += st.size; }
  }
  return total;
}

function countEntries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).length; } catch { return -1; }
}

// ── 引用统计：拿「这个文件被谁提到过」当使用证据 ────────────────────────────
function collectRefSources() {
  const sources = [];
  const push = (p) => {
    if (!p) return;
    const t = readText(p);
    if (t) sources.push({ file: p, text: t });
  };
  // qq-bridge 自己：只扫代码/配置/文档，不扫备份与知识库正文（正文会互相提到，污染计数）
  const files = [];
  walk(ROOT, files, { exts: REF_EXTS });
  for (const f of files) {
    const relPath = path.relative(ROOT, f).replace(/\\/g, '/');
    if (/\.bak|\.broken|\.backup/i.test(path.basename(f))) continue;
    if (relPath.startsWith('knowledge-base/cases/')) continue;
    if (relPath === 'state/redundancy-queue.json') continue;
    push(f);
  }
  // workbuddy 钩子配置：判断 kb 脚本是否还挂在钩子上
  push(path.join(HOME, '.workbuddy', 'settings.json'));
  // 规则/知识库文档：脚本常被写进操作手册里
  if (LIB_ROOT) {
    const md = [];
    walk(LIB_ROOT, md, { exts: new Set(['.md']) });
    for (const f of md) push(f);
  }
  return sources;
}

function buildRefRegex(names) {
  const list = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length).map(escapeRe);
  return list.length ? new RegExp(list.join('|'), 'g') : null;
}

function countMatches(re, text, counts) {
  if (!re) return;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    counts[m[0]] = (counts[m[0]] || 0) + 1;
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
}

// ── 各类扫描 ───────────────────────────────────────────────────────────────

function scanBackups() {
  const items = [];
  const groups = new Map();
  const roots = [ROOT, KB_DIR, LIB_ROOT].filter(Boolean);
  for (const root of roots) {
    const files = [];
    walk(root, files, { skipDirs: new Set([...SKIP_DIRS, '.state']) });
    for (const full of files) {
      const name = path.basename(full);
      const m = /^(.*?)\.(bak|backup|broken)(?:$|[-._])/i.exec(name);
      if (!m) continue;
      const st = statSafe(full);
      if (!st) continue;
      const rec = { full, base: m[1], kind: m[2].toLowerCase(), mtimeMs: st.mtimeMs, size: st.size };
      if (rec.kind === 'broken') {
        items.push(makeItem('corrupt-snapshot', full, {
          size: st.size, ageDays: daysOf(st.mtimeMs),
          evidence: `写坏时自动保存的 ${m[2]} 快照，恢复时容易被误当成可用配置`,
          recommendation: '核对后移入回收站；保留最近一份即可',
        }));
        continue;
      }
      const key = `${path.dirname(full).toLowerCase()}::${m[1].toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(rec);
    }
  }
  for (const list of groups.values()) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const f of list.slice(KEEP_BACKUPS)) {
      items.push(makeItem('backup-overflow', f.full, {
        size: f.size, ageDays: daysOf(f.mtimeMs),
        evidence: `${path.basename(f.base)} 同类备份共 ${list.length} 份，规则只留最近 ${KEEP_BACKUPS} 份，这份排第 ${list.indexOf(f) + 1}`,
        recommendation: '移入回收站；回滚点保留最近 3 份足够',
      }));
    }
  }
  return items;
}

function scanStaging() {
  const items = [];
  const tmp = path.join(ROOT, 'tmp');
  let entries = [];
  try { entries = fs.readdirSync(tmp, { withFileTypes: true }); } catch { /* 无 tmp 就跳过 */ }
  for (const ent of entries) {
    if (!ent.isDirectory() || !ent.name.startsWith('backup-stage-')) continue;
    const full = path.join(tmp, ent.name);
    const st = statSafe(full);
    items.push(makeItem('staging-temp', full, {
      size: dirSize(full), ageDays: daysOf(st?.mtimeMs || now),
      evidence: `backup.mjs 打包用的暂存目录，打包结束应自删；残留 ${countEntries(full)} 项`,
      recommendation: '确认对应备份包存在后移入回收站（tmp 里其它资料不要动）',
    }));
  }
  const dotTmp = path.join(ROOT, '.tmp');
  if (fs.existsSync(dotTmp)) {
    const files = [];
    walk(dotTmp, files, { skipDirs: new Set() });
    if (files.length) {
      items.push(makeItem('staging-temp', dotTmp, {
        size: dirSize(dotTmp), ageDays: daysOf(statSafe(dotTmp)?.mtimeMs || now),
        evidence: `工程根目录 .tmp 下 ${files.length} 个文件`,
        recommendation: '确认无引用后移入回收站',
      }));
    }
  }
  return items;
}

function scanStateResidue() {
  const items = [];
  let entries = [];
  try { entries = fs.readdirSync(STATE, { withFileTypes: true }); } catch { return items; }
  const pat = /(\.tmp$|\.tmp\.|^_sess-dump|^demo-|^probe-record|^token-usage\.jsonl\.\d+\.)/i;
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!pat.test(ent.name)) continue;
    const full = path.join(STATE, ent.name);
    const st = statSafe(full);
    if (!st) continue;
    items.push(makeItem('state-residue', full, {
      size: st.size, ageDays: daysOf(st.mtimeMs),
      evidence: '运行期临时/调试文件，不是桥读取的正式状态',
      recommendation: '移入回收站（若 bridge 正在运行，先确认对应进程已经拉起完成）',
    }));
  }
  return items;
}

function scanScripts(refCounts, logCounts) {
  const items = [];
  const dir = path.join(ROOT, 'scripts');
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return items; }
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!SCRIPT_EXTS.has(path.extname(ent.name).toLowerCase())) continue;
    if (/\.bak|\.broken|\.backup/i.test(ent.name)) continue;
    if (ONE_OFF_SCRIPT_RE.test(ent.name)) continue; // 一次性补丁/探针，不按死代码处理
    const full = path.join(dir, ent.name);
    const st = statSafe(full);
    if (!st) continue;
    const age = daysOf(st.mtimeMs);
    const refs = refCounts[ent.name] || 0;
    const logs = logCounts[ent.name] || 0;
    if (refs > 0 || logs > 0 || age < SCRIPT_MIN_AGE) continue;
    items.push(makeItem('unused-script', full, {
      size: st.size, ageDays: age, refs, logMentions: logs,
      evidence: `${age} 天未改动；package.json/代码/文档零引用；日志里从未出现`,
      recommendation: '先确认不是手动一次性工具，再移入回收站',
    }));
  }
  return items;
}

function scanRootReports(refCounts) {
  const items = [];
  let entries = [];
  try { entries = fs.readdirSync(ROOT, { withFileTypes: true }); } catch { return items; }
  for (const ent of entries) {
    if (!ent.isFile() || !/\.md$/i.test(ent.name)) continue;
    if (ROOT_DOC_ALLOW.has(ent.name)) continue;
    const full = path.join(ROOT, ent.name);
    const st = statSafe(full);
    if (!st) continue;
    const age = daysOf(st.mtimeMs);
    const refs = refCounts[ent.name] || 0;
    if (refs > 0 || age < REPORT_MIN_AGE) continue;
    items.push(makeItem('stale-report', full, {
      size: st.size, ageDays: age, refs,
      evidence: `${age} 天未改动，且没有任何文档/代码引用它（多为一次性交付报告）`,
      recommendation: '归档到 .archives 或移入回收站',
    }));
  }
  return items;
}

function scanKbResidue() {
  const items = [];
  const stack = [KB_STATE];
  const dirPat = /^(_orphan-quarantine|_test-residue)/i;
  const filePat = /(^t\d+-.*\.json$|^zz-|\.tmp-|\.tmp$|-selftest.*\.json$|^lib-smoke|^bonus-gate-selftest|^daily-brief-selftest|^checkin-selftest)/i;
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (dirPat.test(ent.name)) {
          const st = statSafe(full);
          items.push(makeItem('kb-test-residue', full, {
            size: dirSize(full), ageDays: daysOf(st?.mtimeMs || now),
            evidence: `知识库测试隔离目录，${countEntries(full)} 项，非正式状态`,
            recommendation: '确认无排查用途后移入回收站',
          }));
        } else if (ent.name.startsWith('refine-requests') || ent.name.startsWith('shorten-drafts') || ent.name.startsWith('evidence')) {
          continue; // 正常的草稿/证据目录，不扫
        } else {
          stack.push(full);
        }
        continue;
      }
      if (!filePat.test(ent.name)) continue;
      const st = statSafe(full);
      if (!st) continue;
      items.push(makeItem('kb-test-residue', full, {
        size: st.size, ageDays: daysOf(st.mtimeMs),
        evidence: '测试/自检留下的一次性状态文件',
        recommendation: '移入回收站',
      }));
    }
  }
  return items;
}

function scanCases() {
  const items = [];
  let index;
  try { index = JSON.parse(fs.readFileSync(KB_CASE_INDEX, 'utf8')); } catch { return items; }
  let hits = {};
  try { hits = JSON.parse(fs.readFileSync(KB_HITS, 'utf8')); } catch { /* 没有命中账就全按 0 */ }
  const cases = Array.isArray(index?.cases) ? index.cases : [];
  for (const c of cases) {
    const file = path.join(ROOT, 'knowledge-base', String(c.file || 'cases/' + c.id + '.md'));
    const st = statSafe(file);
    const age = st ? daysOf(st.mtimeMs) : daysOf(Date.parse(c.date || ''));
    if (age < CASE_MIN_AGE) continue;
    const rec = hits[c.id] || null;
    const n = Number(rec?.hits) || 0;
    const last = Number(rec?.last) || 0;
    if (n === 0) {
      items.push(makeItem('low-usage-case', file, {
        size: st?.size || 0, ageDays: age, hits: 0,
        evidence: `写入 ${age} 天，检索命中 0 次`,
        recommendation: '看它是否已被新案例/项目卡覆盖；过期就归档，缺 symptom 就补',
      }));
      continue;
    }
    const idleDays = last ? daysOf(last) : age;
    if (n <= CASE_LOW_HITS && idleDays >= CASE_LOW_DAYS) {
      items.push(makeItem('low-usage-case', file, {
        size: st?.size || 0, ageDays: age, hits: n,
        evidence: `累计命中 ${n} 次，最近一次在 ${idleDays} 天前`,
        recommendation: '观察；若与其它案例重复，合并到主案例',
      }));
    }
  }
  return items;
}

function scanConflicts(refCounts) {
  const items = [];
  // ① package.json 指向不存在的脚本
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    for (const [name, cmd] of Object.entries(pkg?.scripts || {})) {
      const re = /scripts\/[\w.-]+\.(?:mjs|js|cjs)(?![A-Za-z0-9_])/g;
      let m;
      while ((m = re.exec(String(cmd)))) {
        const target = path.join(ROOT, m[0].split('/').join(path.sep));
        if (!fs.existsSync(target)) {
          items.push(makeItem('conflict', target, {
            size: 0, ageDays: 0,
            evidence: `package.json 的 "${name}" 仍指向 ${m[0]}，但文件不存在`,
            recommendation: '删掉这条 npm 命令，或补回脚本',
          }));
        }
      }
    }
  } catch { /* package.json 坏了有别的巡检管 */ }
  // ② 文档里提到但已不存在的脚本
  // 只查「现役文档」：AGENTS/README/RULES/HANDOFF、docs/guides、docs/README。
  // 刻意排除 docs/FOLDER_MAP.md 与根目录一次性报告——前者本身就在记录「哪些脚本已废弃」，
  // 后者是历史交付物，把它们算成失效引用只会制造噪音。
  const missing = new Map();
  const mdFiles = [];
  for (const name of ['AGENTS.md', 'README.md', 'RULES.md', 'HANDOFF.md']) {
    const p = path.join(ROOT, name);
    if (fs.existsSync(p)) mdFiles.push(p);
  }
  const guides = path.join(ROOT, 'docs', 'guides');
  walk(guides, mdFiles, { exts: new Set(['.md']) });
  const docsReadme = path.join(ROOT, 'docs', 'README.md');
  if (fs.existsSync(docsReadme)) mdFiles.push(docsReadme);
  for (const f of mdFiles) {
    const text = readText(f);
    if (!text) continue;
    const re = /scripts\/[\w.-]+\.(?:mjs|js|cjs)(?![A-Za-z0-9_])/g;
    let m;
    while ((m = re.exec(text))) {
      const target = path.join(ROOT, m[0].split('/').join(path.sep));
      if (fs.existsSync(target)) continue;
      if (!missing.has(m[0])) missing.set(m[0], []);
      missing.get(m[0]).push(rel(f));
    }
  }
  for (const [name, where] of missing) {
    items.push(makeItem('conflict', path.join(ROOT, name.split('/').join(path.sep)), {
      size: 0, ageDays: 0,
      evidence: `${where.length} 处文档提到 ${name}，文件已不存在（如 ${where.slice(0, 2).join('、')}）`,
      recommendation: '改文档指向新脚本，或标注已废弃',
    }));
  }
  // ③ 空目录（顶层 + 常见子目录）
  const dirsToCheck = [];
  try {
    for (const ent of fs.readdirSync(ROOT, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (SKIP_DIRS.has(ent.name.toLowerCase())) continue;
      dirsToCheck.push(path.join(ROOT, ent.name));
    }
  } catch { /* ignore */ }
  for (const d of dirsToCheck) {
    if (countEntries(d) === 0) {
      items.push(makeItem('conflict', d, {
        size: 0, ageDays: daysOf(statSafe(d)?.mtimeMs || now),
        evidence: '空目录：没有任何文件，代码里也没引用它的路径内容',
        recommendation: '确认不是挂载点/预留目录后移入回收站',
      }));
    }
  }
  return items;
}

function scanDuplicateBundles() {
  const items = [];
  const dir = path.join(ROOT, 'backups');
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return items; }
  const bySize = new Map();
  for (const ent of entries) {
    if (!ent.isFile() || !/\.zip$/i.test(ent.name)) continue;
    const full = path.join(dir, ent.name);
    const st = statSafe(full);
    if (!st) continue;
    // 2026-11-27：日包与小时包改为硬链接（同一份数据两个名字），删任何一个都不释放空间。
    // 继续报「重复包」只会让人白删一次，nlink>1 直接跳过。
    if (st.nlink > 1) continue;
    if (!bySize.has(st.size)) bySize.set(st.size, []);
    bySize.get(st.size).push({ full, st });
  }
  for (const list of bySize.values()) {
    if (list.length < 2) continue;
    const hashed = [];
    for (const f of list) {
      try {
        const buf = fs.readFileSync(f.full);
        const h = crypto.createHash('sha1').update(buf).digest('hex');
        hashed.push({ ...f, hash: h });
      } catch { /* 读不动就跳过 */ }
    }
    const byHash = new Map();
    for (const f of hashed) {
      if (!byHash.has(f.hash)) byHash.set(f.hash, []);
      byHash.get(f.hash).push(f);
    }
    for (const same of byHash.values()) {
      if (same.length < 2) continue;
      same.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
      for (const dup of same.slice(1)) {
        items.push(makeItem('duplicate-bundle', dup.full, {
          size: dup.st.size, ageDays: daysOf(dup.st.mtimeMs),
          evidence: `与 ${path.basename(same[0].full)} 内容完全相同（同一份数据打了两遍）`,
          recommendation: '保留一份，其余移入回收站',
        }));
      }
    }
  }
  return items;
}

function scanWaste() {
  const items = [];
  const logs = ['bridge-stdout.log', 'bridge-daemon.log', 'bridge.log', 'wake-guard.log'];
  for (const name of logs) {
    const full = path.join(STATE, name);
    const st = statSafe(full);
    if (!st) continue;
    if (st.size < 10 * 1048576) continue;
    items.push(makeItem('waste', full, {
      size: st.size, ageDays: daysOf(st.mtimeMs),
      evidence: `${mb(st.size)}MB 且没有轮转上限，长期只涨不降`,
      recommendation: '给出轮转策略（按 10MB 切、留 3 份），别直接删——正在写',
    }));
  }
  return items;
}

// ── 条目与队列 ─────────────────────────────────────────────────────────────

function makeItem(kind, file, extra = {}) {
  const abs = path.resolve(file);
  const id = crypto.createHash('sha1').update(`${kind}|${abs.toLowerCase()}`).digest('hex').slice(0, 10);
  return {
    id,
    kind,
    path: rel(abs),
    absPath: abs,
    size: Number(extra.size) || 0,
    ageDays: extra.ageDays ?? null,
    refs: extra.refs ?? null,
    logMentions: extra.logMentions ?? null,
    hits: extra.hits ?? null,
    evidence: String(extra.evidence || ''),
    recommendation: String(extra.recommendation || ''),
    status: 'candidate',
    firstSeenAt: new Date(now).toISOString(),
    lastScanAt: new Date(now).toISOString(),
    note: '',
  };
}

function loadQueue(file = QUEUE_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && Array.isArray(j.items) ? j : { version: 1, items: [] };
  } catch {
    return { version: 1, items: [] };
  }
}

function saveQueue(queue, file = QUEUE_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(queue, null, 1), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

const KIND_ORDER = ['staging-temp', 'state-residue', 'backup-overflow', 'corrupt-snapshot', 'kb-test-residue', 'waste', 'conflict', 'duplicate-bundle', 'unused-script', 'stale-report', 'low-usage-case'];
const KIND_LABEL = {
  'backup-overflow': '备份超量',
  'corrupt-snapshot': '写坏快照',
  'staging-temp': '暂存残留',
  'state-residue': '运行残留',
  'unused-script': '零引用脚本',
  'stale-report': '过期报告',
  'kb-test-residue': '测试残留',
  'low-usage-case': '低命中案例',
  'conflict': '冲突/失效引用',
  'duplicate-bundle': '重复备份包',
  'waste': '浪费',
};

export function scan({ file = QUEUE_FILE } = {}) {
  const started = Date.now();
  const prev = loadQueue(file);
  const prevById = new Map((prev.items || []).map((i) => [i.id, i]));

  const scripts = [];
  try {
    for (const ent of fs.readdirSync(path.join(ROOT, 'scripts'), { withFileTypes: true })) {
      if (!ent.isFile() || /\.bak|\.broken|\.backup/i.test(ent.name)) continue;
      scripts.push(ent.name);
    }
  } catch { /* scripts 目录都没有就没什么可扫 */ }
  const watchNames = [...scripts, ...fs.readdirSync(ROOT).filter((n) => /\.(md|bat|cmd|vbs)$/i.test(n))];
  const re = buildRefRegex(watchNames);

  const refCounts = {};
  for (const src of collectRefSources()) {
    countMatches(re, src.text, refCounts);
  }
  // 候选文件自己的名字会出现在自己内部（如 usage 注释），不算引用：按自身出现次数扣掉
  for (const name of watchNames) {
    const self = readText(path.join(ROOT, 'scripts', name)) || readText(path.join(ROOT, name));
    if (!self) continue;
    const n = (self.match(new RegExp(escapeRe(name), 'g')) || []).length;
    refCounts[name] = Math.max(0, (refCounts[name] || 0) - n);
  }

  // 日志痕迹：只读最近一段，避免把 20MB 日志全读进内存
  const logTexts = [];
  for (const p of [
    path.join(STATE, 'bridge.log'),
    path.join(STATE, 'bridge-daemon.log'),
    path.join(STATE, 'bridge-stdout.log'),
    path.join(STATE, 'backup-prune.log'),
    path.join(ROOT, 'state', 'butler', 'latest.md'),
    path.join(ROOT, 'state', 'butler', 'latest.json'),
    KB_INVOCATIONS,
  ]) {
    const t = readText(p, 512 * 1024);
    if (t) logTexts.push(t);
  }
  const logCounts = {};
  for (const t of logTexts) countMatches(re, t, logCounts);

  const collected = [
    ...scanStaging(),
    ...scanStateResidue(),
    ...scanBackups(),
    ...scanKbResidue(),
    ...scanWaste(),
    ...scanConflicts(refCounts),
    ...scanDuplicateBundles(),
    ...scanScripts(refCounts, logCounts),
    ...scanRootReports(refCounts),
    ...scanCases(),
  ];

  // 合并去重（同 id 只留一条），并继承上次的人工标记
  const merged = new Map();
  for (const item of collected) {
    if (merged.has(item.id)) continue;
    const old = prevById.get(item.id);
    if (old) {
      item.status = old.status === 'kept' || old.status === 'ignored' ? old.status : 'candidate';
      item.firstSeenAt = old.firstSeenAt || item.firstSeenAt;
      item.note = old.note || '';
    }
    merged.set(item.id, item);
  }

  const items = [...merged.values()].sort((a, b) =>
    (KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)) || (b.size - a.size));
  const byKind = {};
  for (const i of items) {
    if (!byKind[i.kind]) byKind[i.kind] = { count: 0, bytes: 0, candidates: 0 };
    byKind[i.kind].count += 1;
    byKind[i.kind].bytes += i.size;
    if (i.status === 'candidate') byKind[i.kind].candidates += 1;
  }
  const summary = {
    total: items.length,
    candidate: items.filter((i) => i.status === 'candidate').length,
    kept: items.filter((i) => i.status === 'kept').length,
    ignored: items.filter((i) => i.status === 'ignored').length,
    bytes: items.filter((i) => i.status === 'candidate').reduce((n, i) => n + i.size, 0),
    byKind,
    scanMs: Date.now() - started,
  };
  const queue = {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    roots: [rel(ROOT), rel(KB_DIR), LIB_ROOT ? rel(LIB_ROOT) : null].filter(Boolean),
    summary,
    items,
  };
  saveQueue(queue, file);
  try { fs.writeFileSync(STAMP_FILE, localDate() + '\n', 'utf8'); } catch { /* 戳写不进不影响结果 */ }
  return queue;
}

export function setMark(id, status, note = '', { file = QUEUE_FILE } = {}) {
  if (status !== 'kept' && status !== 'ignored' && status !== 'candidate') {
    return { ok: false, error: '状态只能是 kept / ignored / candidate' };
  }
  const queue = loadQueue(file);
  const item = (queue.items || []).find((i) => String(i.id) === String(id));
  if (!item) return { ok: false, error: '清单里没有这一条' };
  item.status = status;
  item.note = String(note || '').slice(0, 300);
  item.markedAt = new Date().toISOString();
  return saveQueue(queue, file) ? { ok: true, item } : { ok: false, error: '清单写入失败' };
}

export function buildSnapshot({ file = QUEUE_FILE } = {}) {
  const queue = loadQueue(file);
  return {
    ok: true,
    generatedAt: queue.generatedAt || null,
    summary: queue.summary || null,
    items: Array.isArray(queue.items) ? queue.items : [],
  };
}

// ── CLI ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { _: [] };
  for (const a of argv) {
    const m = /^--([^=]+)=?(.*)$/.exec(a);
    if (m) out[m[1]] = m[2] === '' ? true : m[2];
    else out._.push(a);
  }
  return out;
}

function printQueue(queue) {
  const s = queue.summary || {};
  console.log(`冗余待查：${s.candidate ?? 0} 项待查 · 可释放 ${mb(s.bytes || 0)}MB · 已保留 ${s.kept || 0} · 已忽略 ${s.ignored || 0} · 耗时 ${((s.scanMs || 0) / 1000).toFixed(1)}s`);
  const kinds = Object.entries(s.byKind || {}).sort((a, b) => b[1].bytes - a[1].bytes);
  for (const [kind, v] of kinds) {
    console.log(`  ${(KIND_LABEL[kind] || kind).padEnd(8, ' ')} ${String(v.count).padStart(4)} 条 / ${mb(v.bytes)}MB（待查 ${v.candidates}）`);
  }
  console.log('');
  for (const i of queue.items.filter((x) => x.status === 'candidate').slice(0, 30)) {
    console.log(`  [${KIND_LABEL[i.kind] || i.kind}] ${i.path}  ${mb(i.size)}MB  ${i.ageDays ?? '—'}天  ${i.id}`);
    console.log(`      ${i.evidence}`);
  }
  if ((s.candidate ?? 0) > 30) console.log(`  …还有 ${(s.candidate ?? 0) - 30} 条，用 list 或 --json 看全量`);
}

async function main() {
  const argv = process.argv.slice(2);
  // 允许把 --json / --if-due 直接跟在脚本后面（不写 scan 子命令）
  const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'scan';
  const args = parseArgs(argv[0] && !argv[0].startsWith('--') ? argv.slice(1) : argv);
  if (cmd === 'list') {
    printQueue(loadQueue());
    return;
  }
  if (cmd === 'mark') {
    const r = setMark(args._[0], args._[1], args.note);
    if (!r.ok) { console.error(`失败：${r.error}`); process.exitCode = 1; return; }
    console.log(`已标记 ${r.item.id} → ${r.item.status}`);
    return;
  }
  if ((!cmd || cmd === 'scan') && args['if-due']) {
    let stamped = '';
    try { stamped = fs.readFileSync(STAMP_FILE, 'utf8').trim(); } catch { /* 没戳就扫 */ }
    if (stamped === localDate()) {
      console.log(`[redundancy] ${stamped} 已经扫过，跳过。`);
      return;
    }
  }
  const queue = scan();
  if (args.json) console.log(JSON.stringify(queue, null, 1));
  else printQueue(queue);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
