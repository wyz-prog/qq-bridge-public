#!/usr/bin/env node
// 相对导入解析体检（本地零依赖版 import/no-unresolved）。
//
// 为什么需要它：2026-12-19 几轮目录迁移后，plan-shadow.js 报 ERR_MODULE_NOT_FOUND，
// 找 src/plan/autonomous/... —— 相对路径随目录层级上跳没改对。node --check 只查语法，
// 陈旧引用闸只扫 'src/x.js' 绝对串，都抓不到 './x.js' / '../x.js' 这类相对断链。
// 本闸把每个相对 specifier 按 importer 目录解析到盘上文件，解析不到就报红，
// 搬家/改名当场暴露，不等运行时加载。
//
// 跳过的噪声（实测分类）：
//   - 模板串 `${...}`（无法静态解析）；非模块扩展（.json/.jsonl/.bak/.log）；
//   - 注释里的路径示例；scripts/patches/ 与 patch-dsh-world-*（DSH 插件补丁内容，目标不在本仓）；
//   - test-*.mjs 里内联字符串拼出来的假源码（夹具），只认语句位的真实 import/require。
//
// 用法：node scripts/check-import-resolution.mjs [根目录]
// 退出码：0 全解析到 / 1 有断链
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { findBadNamedImports } from './lib/import-exports.mjs';

const ROOT = path.resolve(process.argv[2] || process.cwd());

// 入库核对（2026-12-20）：本地存在、但没 `git add` 的文件，干净检出（CI）上根本不存在。
// 13:19 那次 CI 就栽在这里 —— src/dsh/dsh-health-check.js 引的 probe-failure-classify.mjs
// 从没入过库，本地全绿、CI 断链。只核对 src/scripts 下的目标，git 不可用时降级跳过。
function loadGitSets() {
  try {
    const list = (args) => new Set(
      execSync(`git ls-files ${args} -z -- src scripts plugins`, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
        .toString().split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/')),
    );
    const staged = new Set(
      execSync('git diff --cached --name-only -z -- src scripts plugins', { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
        .toString().split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/')),
    );
    return {
      tracked: list(''),
      untracked: list('--others --exclude-standard'),
      staged,
    };
  } catch {
    return null;
  }
}
const GIT = loadGitSets();
const SCAN_DIRS = ['src', 'scripts'].map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d));
const SKIP = new Set(['check-import-resolution.mjs']);
const EXTS = ['.js', '.mjs', '.cjs'];
const DATA_EXT = /\.(json|jsonl|bak|log|txt|md|yml|yaml)$/i;

const NOISE = /(^|\/)([abcxyz]\.js|tool\.js|gone\.js|xxx\.m?js|test-x\.mjs|test-a\.mjs|test-b\.mjs|in-main\.mjs|in-alt\.mjs|not-there\.mjs|somebody-else\.mjs|__[a-z_]+__)$/i;

// 语句位真实导入（普通文件）：行首 import/export-from / const=require / require() / new URL()
// 锚定行首，避免把 guard-check 串、codemod 待插入文本、anchor 常量里的假源码当导入。
const RE_STMT = /^\s*(?:import\s+['"`](\.\.?\/[^'"`]+)['"`]|import\s+[^'"\n]+?\s+from\s+['"`](\.\.?\/[^'"`]+)['"`]|export\s+[^'"\n]+?\s+from\s+['"`](\.\.?\/[^'"`]+)['"`]|const\s+\w+\s*=\s*require\s*\(\s*['"`](\.\.?\/[^'"`]+)['"`]|require\s*\(\s*['"`](\.\.?\/[^'"`]+)['"`]|new URL\(\s*['"`](\.\.?\/[^'"`]+)['"`])/gm;
// 测试夹具串里的假源码不查，只认行首 import/export/require
const RE_TEST = /^\s*(?:import\s|export\s|const\s+\w+\s*=\s*require\()['"`](\.\.?\/[^'"`]+)['"`]/gm;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (EXTS.includes(path.extname(e.name))) out.push(p);
  }
  return out;
}

// 剥掉块注释与行注释，避免把注释示例当导入（先去行尾 \r，否则 .* 被 CRLF 卡住）
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => l.replace(/\r$/, '').replace(/\/\/.*$/, ''))
    .join('\n');
}

function resolveSpec(fromDir, spec) {
  const base = path.join(fromDir, spec);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of EXTS) {
    if (fs.existsSync(base + ext)) return base + ext;
  }
  for (const ext of EXTS) {
    if (fs.existsSync(path.join(base, 'index' + ext))) return path.join(base, 'index' + ext);
  }
  return null;
}

// 逐段核对真实目录项名（2026-12-20）：
// Windows 的 existsSync 大小写不敏感，`./Bridge-X.js` 能解析到磁盘上的 bridge-x.js，
// Linux CI 却直接 ERR_MODULE_NOT_FOUND —— 本地全绿、CI 必红整整差了 2 分钟才发现。
// 这里按「目录里到底有没有这个名字」的原文逐段比，两个平台口径就一致了。
const DIR_CACHE = new Map();
function listDir(dir) {
  if (!DIR_CACHE.has(dir)) {
    try { DIR_CACHE.set(dir, new Set(fs.readdirSync(dir))); } catch { DIR_CACHE.set(dir, null); }
  }
  return DIR_CACHE.get(dir);
}
function exactPathExists(abs) {
  const relParts = path.relative(ROOT, abs).split(path.sep).filter(Boolean);
  if (relParts.some((p) => p === '..')) return false;
  let cur = ROOT;
  for (const part of relParts) {
    const names = listDir(cur);
    if (!names || !names.has(part)) return false;
    cur = path.join(cur, part);
  }
  return true;
}

const broken = [];
const sketchy = [];
let scanned = 0;
let skippedOthers = 0;
const scannedRels = [];
// 2026-12-26：目录树只走一遍。原来主循环 walk 一次、第二维建 knownFiles 又 walk 一次，
// 2593 个文件等于把 src/scripts 全树逐层 readdirSync 两遍。这里一次收表，两处共用。
const walkCache = new Map();
for (const dir of SCAN_DIRS) walkCache.set(dir, walk(dir));
for (const dir of SCAN_DIRS) {
  for (const file of walkCache.get(dir)) {
    if (SKIP.has(path.basename(file))) continue;
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    if (rel.startsWith('scripts/patches/')) continue;
    if (/^patch-dsh-world-/.test(path.basename(file))) continue;
    // 2026-12-26：别人的文件不读全文。上面那条判据（L126-139）的结论是「不在本笔暂存区 = 只提示
    // 不拦」，但为了得出这个结论，原实现仍把 2589 个文件逐一 readFileSync + 正则扫（实测读盘
    // 2724ms、正则 800ms，占这道闸 8.9 秒的四成），扫完只把结果丢进「提示」——白烧。
    // 现在直接跳过：本笔改了 src/scripts（staged.size>0）时只解析本笔的文件；手工运行(!GIT)
    // 与纯文档提交(staged.size===0)仍走全量，宁红不绿的初衷不变。
    if (GIT && GIT.staged.size > 0 && !GIT.staged.has(rel)) { skippedOthers += 1; continue; }
    scanned += 1;
    scannedRels.push(rel);
    // 2026-12-20 加：只判「这一笔真要入库的文件」。
    // 起因：并行会话在两个文件上捣鼓（scripts/lib-patrol.mjs 未 add；scripts/restart-dsh-when-idle.mjs
    // 改了但没暂存、引用了同样没入库的新模块），而这道闸扫的是整个工作树，于是**任何人**提交都被挡，
    // 我连那几个文件都没碰过。判据回到本意：干净检出（这次提交的内容）会不会断链。
    // 所以只有「已暂存的文件」身上的问题才算断链，其余降级成提示；没有暂存集（如 commit -a 之前的
    // 手工运行）就退回全量判定，宁红不绿的初衷不变。
    const selfUntracked = GIT && GIT.untracked.has(rel);
    // 2026-12-26 修：原来写的是 `!GIT || GIT.staged.size === 0 || GIT.staged.has(rel)`，
    // 那句 size===0 的兜底是给「没走 git 的手工运行」留的，但它连带把一种常见情形判成了硬红：
    // 本笔是纯文档提交（暂存区里一个 src/scripts/plugins 文件都没有）时 staged.size===0 恒成立，
    // 于是**别的会话留在工作树里的半成品**全被算成本笔的断链——实测 19:1x 邻会话在拆 MCP 工具，
    // 新建的 src/mcp/mcp-snowluma-tools-v2.mjs 还没入库，直接把我两笔纯文档提交挡在门外。
    // 判据回到本意：干净检出 = 这次提交的内容，别人的工作树不在里面。
    // 所以只要 git 可用，就只看「这个文件本身在不在本笔暂存区」；手工运行(!GIT)才退回全量。
    const inThisCommit = !GIT || GIT.staged.has(rel);
    const softOnly = selfUntracked || !inThisCommit;
    const clean = stripComments(fs.readFileSync(file, 'utf8'));
    const isTest = /(^|\/)test-[^/]+\.(mjs|cjs|js)$/.test(rel);
    const re = isTest ? RE_TEST : RE_STMT;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(clean))) {
      const spec = m[1] || m[2] || m[3] || m[4] || m[5] || m[6];
      if (!spec || spec.includes('${')) continue;
      if (DATA_EXT.test(spec)) continue;
      if (NOISE.test(spec)) continue;
      const target = resolveSpec(path.dirname(file), spec);
      const line = clean.slice(0, m.index).split('\n').length;
      const push = (why) => (softOnly ? sketchy.push({ file: rel, line, spec, why }) : broken.push({ file: rel, line, spec, why }));
      if (!target) {
        push('解析不到目标文件');
      } else if (!exactPathExists(target)) {
        push('大小写/名字与磁盘不一致（Windows 能过，Linux CI 会断链）');
      } else if (GIT) {
        const relTarget = path.relative(ROOT, target).replace(/\\/g, '/');
        // 只报「没入库且没被 .gitignore 排除」的：真被 ignore 的文件本来就不会进仓库，
        // 那不是断链而是这条 import 本身该改。两类分开，免得闸自己制造假红。
        if (GIT.untracked.has(relTarget)) {
          // 2026-12-20：这条卡过好几轮，原因都是「新模块还在工作树里没进索引」，而提示只说
          // 「目标文件没入库」——得自己去想是哪个文件、该跑什么。把该执行的命令直接印出来。
          push(`目标文件没入库（本地有、干净检出没有 → CI 必断链）；修法：git add ${relTarget}`);
        }
      }
    }
  }
}

// ── 第二维：导出的名字对不对（2026-12-21）────────────────────────────────
// 起因：远端 CI 红在
//   `SyntaxError: The requested module '../scripts/setup-dsh.mjs' does not provide an export named 'mcpEntries'`
// —— 用例 scripts/test-setup-mcp-entries.mjs 早已入库，被测模块那一侧只把
// `function mcpEntries()` 改成 `export function mcpEntries()` 留在了工作树。
// 路径这一段查不出这种错（文件在、名字缺），而模块加载期就抛，整条核心测试步骤红。
// 这里用 acorn 真 AST 对账导入名与目标模块的导出面（正则版实测在字符类含反引号的代码上误报 149 条）。
const knownFiles = new Set();
// 复用上面那张表，不再 walk 第二遍。SKIP 里的文件照样收进来：它虽不参与扫描，
// 但可能被别的模块 import 成目标，漏掉会让「目标不存在」误判。
for (const dir of SCAN_DIRS) for (const f of walkCache.get(dir)) knownFiles.add(path.relative(ROOT, f).replace(/\\/g, '/'));
const readRel = (p) => {
  try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch { return null; }
};
let namedChecked = 0;
const namedProblems = findBadNamedImports({
  files: scannedRels,
  read: readRel,
  known: knownFiles,
  skip: (rel) => {
    if (SKIP.has(path.basename(rel))) return true;
    const text = readRel(rel);
    return text == null || text.includes('import-exports-gate: self-fixtures');
  },
});
for (const p of namedProblems) {
  namedChecked += 1;
  const softOnly = (GIT && GIT.untracked.has(p.file)) || (GIT && GIT.staged.size > 0 && !GIT.staged.has(p.file));
  const why = p.kind === 'parse'
    ? p.detail
    : p.kind === 'default'
      ? `目标 ${p.dep} 没有 default 导出（干净检出加载期就抛 SyntaxError）`
      : `目标 ${p.dep} 没有导出 ${p.name}（干净检出加载期就抛 SyntaxError）`;
  (softOnly ? sketchy : broken).push({ file: p.file, line: 0, spec: p.spec || '', why });
}

const where = (b) => (b.line ? `${b.file}:${b.line}` : b.file);

if (!broken.length) {
  console.log(`相对导入解析体检：0 处断链（扫 ${scanned} 个文件${skippedOthers ? `，跳过 ${skippedOthers} 个不在本笔的文件` : ''}）`);
  console.log(`导出名对账：0 处对不上（同类问题 ${namedChecked} 处在未入库/不在本笔的文件里，不拦）`);
  if (sketchy.length) {
    console.log(`  提示：${sketchy.length} 处在未入库/不在本笔的文件里（它们还没进检出，不拦提交；add 之后就必须修好）：`);
    for (const b of sketchy.slice(0, 10)) console.log(`    ${where(b)}  →  ${b.spec}  〔${b.why}〕`);
  }
  process.exit(0);
}
console.log(`相对导入解析体检：${broken.length} 处有问题：`);
for (const b of broken.slice(0, 50)) console.log(`  ${where(b)}  →  ${b.spec}  〔${b.why}〕`);
if (broken.length > 50) console.log(`  … 其余 ${broken.length - 50} 处略`);
process.exit(1);
