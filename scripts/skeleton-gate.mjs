#!/usr/bin/env node
/**
 * skeleton-gate.mjs —— 整机就绪闸（2026-12-28）
 *
 * 解决的是「每个模块都做完了，整机接不上」这一类问题：
 *   - 新写的模块没人引用 → 它是孤儿，说明新路径没接上骨架；
 *   - 改名的旧路径没同步引用 → 悬空 import，运行到那一行才炸；
 *   - 整个项目没有任何一条端到端可执行路径 → 没人证明过整机能跑。
 *
 * 判据（全部机器可判，不打分，只列红项）：
 *   A 入口存在：package.json 的 main/bin/scripts 里点名的文件、或 src/index|bridge|main、根 index/app
 *   B 可达图：从入口 BFS 静态 import/require/动态 import，相对路径必须解析到磁盘（解析不到=红）
 *   C 孤儿模块：src 下不在可达图里的 .js/.mjs（= 旧路径没注销，或新路径没接线）
 *       处置：scripts/entry-registry.json 的 knownOrphans（每条必须写 verdict + evidence + deleteBy，
 *             过 deleteBy 仍不删 = 红）；或文件内 `@legacy-ok` / `DELETE BY`
 *   D 端到端证据：package.json 有 e2e/smoke 脚本，或存在 e2e/smoke 测试文件；一条都没有=红
 *   E 交付边界：只看 git 已跟踪的文件（别人写一半、还没 add 的不算骨架）；不是 git 仓则全量查
 *
 * 装到新项目：node scripts/skeleton-gate-init.mjs --target=/srv/新项目（新系统开工第一天就装）
 *
 * 为什么是登记表而不是白名单：本仓是入口驱动 + 动态 import + scripts 当入口 + 外部拉起 MCP，
 * 纯静态图必有误报（arch-gate 2026-12-15 实测：34 条「死代码」几乎全误报）。
 * 白名单是个黑洞，进就永远看不见；登记表强制每条回答「谁点名它 / 为什么还在 / 哪天删」，
 * deleteBy 一过就判红 —— 这就是 strangler 的删除截止日。
 *
 * 用法：
 *   node scripts/skeleton-gate.mjs                  # 人类输出，退出码 0/1/2
 *   node scripts/skeleton-gate.mjs --root=/srv/xxx    # 检查任意项目（拿去做新系统自检）
 *   node scripts/skeleton-gate.mjs --json           # 机器读
 *   node scripts/skeleton-gate.mjs --baseline-update# 把当前孤儿写进基线（棘轮只降不升）
 *   node scripts/skeleton-gate.mjs --self-test      # 临时目录造 3 个样例，证明能红能绿
 *   node scripts/skeleton-gate.mjs --allow=src/x.js # 临时豁免（可多次）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return dflt;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const allow = argv.filter((a) => a.startsWith('--allow=')).map((a) => a.slice(8));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..');
const ROOT = path.resolve(String(flag('root', DEFAULT_ROOT)));

// 注意必须相对「被检查的 root」，不能相对模块所在的仓：2026-12-28 实测过 --
// 写死 ROOT 时，`--root=/srv/另一个项目` 扫出来的孤儿全变成 '../tmp/xxx/src/a.js'，
// 登记表一条都匹配不上，--root 复用能力等于是坏的。
const rel = (root, f) => path.relative(root, f).split(path.sep).join('/');
const exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
const isDir = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

/**
 * 该 root 下 git 已跟踪的文件集合（相对 root、正斜杠口径）；不是 git 仓 / git 不可用 → null（=不过滤）。
 *
 * 为什么要过滤：本闸是「整机就绪」判据，管的是「我们交付的骨架」，不是「此刻磁盘上有什么」。
 * 别人写到一半、还没 git add 的半成品如果被算进来，会有两个假红：
 *   ① scripts/ 顶层任何未跟踪脚本都会被 collectEntries 当入口，它 import 了个还没写的文件 → 判 B 悬空；
 *   ② src/ 下未跟踪的新模块 → 判 C 孤儿（人家正在写，还没接线）。
 * 2026-12-28 实测：唯一红项就是隔壁会话留下的 scripts/patch-dsh-world-sleep-tools.mjs，
 * 功能本体早已入库（ef1f169c），只剩这个一次性补丁脚本挂在磁盘上没跟踪。
 * 用 git 的「已跟踪」当交付边界，正好对上提交前的验收时机；未跟踪的等 add 之后立刻会被扫到，不会漏。
 * 必须带 -z：不带的话 core.quotePath 会把中文路径转成 \346\226\207 这种八进制，一匹配一个不中。
 */
export function gitTracked(root) {
  try {
    const env = { ...process.env };
    // 被别的 git 命令（钩子、rebase、verify-head 的干净检出）带脏的这几个变量会让 -C 失效，先摘掉
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY']) delete env[k];
    const r = spawnSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', env, timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status !== 0 || !r.stdout) return null;
    const set = new Set(r.stdout.split('\u0000').filter(Boolean).map((p) => p.split(/[\\/]+/).join('/')));
    return set.size ? set : null;
  } catch { return null; }
}

/**
 * 把源码净化成「只剩代码」：注释丢弃、字符串/模板/正则内容原样保留（spec 还要读）。
 *
 * 它得是一台完整的词法状态机，不能靠"看到引号就当字符串"：
 *   ① 行注释必须先于块注释判断——注释里写 `/api/send/*` 这类路径时，`/*` 会被当成块注释开头，
 *      一路吞到文件后面那个星号斜杠（块注释结束符）为止，中间的 import 全消失（2026-12-28 实测：
 *      reply-quality.js:16 吞掉 18-19 行两个真 import，被 import 的模块因此被判孤儿）。
 *   ② 必须认正则字面量。文案里落单的 ASCII 引号（当分隔符用）一旦被当成字符串开头，
 *      会一路吞几百行，把后面的真 import 也变成"字符串内容"（同日实测：reply-quality.js:386
 *      一个落单双引号吞到 586，reply-text-format.js 被判孤儿）。正则里的 `'` `"` `` ` `` 也归这类。
 *   ③ 单/双引号不能跨行（跨行只能靠 \ 续行），所以换行还没闭合就直接收手，坏引号最多毁一行。
 * 只遮模板内容、不遮别的字符串，是因为 import 的 spec 本身写在引号里；模板字符串里的
 * `import ... from './x'` 是要写进别人包的代码模板，由 maskTemplateStrings 单独遮掉。
 */
const REGEX_PREV_CHARS = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^', '\n']);
const REGEX_PREV_WORDS = new Set(['return', 'typeof', 'instanceof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await']);

export function stripBlockComments(src) {
  const s = String(src);
  let out = '';
  let i = 0;
  let state = 'code';
  let quote = '';
  let prev = ''; // 最后一个非空白字符
  let word = ''; // 最后一个完整标识符（判 return /typeof 后跟的是正则而不是除号）
  let inClass = false; // 正则里的 [...] 字符类，里面的 / 不结束正则
  while (i < s.length) {
    const c = s[i];
    const d = s[i + 1];
    if (state === 'code') {
      if (c === '/' && d === '/') {
        const nl = s.indexOf('\n', i);
        if (nl === -1) return out;
        out += '\n'; // 保留换行，调用方按行 split
        i = nl + 1;
        prev = '\n';
        word = '';
        continue;
      }
      if (c === '/' && d === '*') { state = 'block'; i += 2; continue; }
      if (c === '"' || c === "'") { state = 'single'; quote = c; out += c; i += 1; prev = c; word = ''; continue; }
      if (c === '`') { state = 'template'; out += c; i += 1; prev = c; word = ''; continue; }
      if (c === '/' && (REGEX_PREV_CHARS.has(prev) || REGEX_PREV_WORDS.has(word))) {
        state = 'regex'; inClass = false; out += c; i += 1; continue;
      }
      out += c;
      if (/[A-Za-z_$0-9]/.test(c)) { word += c; prev = c; } else if (!/\s/.test(c)) { prev = c; word = ''; }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && d === '/') { state = 'code'; i += 2; } else { if (c === '\n') out += '\n'; i += 1; }
      continue;
    }
    if (state === 'single') {
      if (c === '\\') { out += c + (d || ''); i += 2; continue; }
      if (c === quote) { state = 'code'; out += c; i += 1; prev = c; word = ''; continue; }
      if (c === '\n') { state = 'code'; out += c; i += 1; prev = '\n'; word = ''; continue; }
      out += c; i += 1;
      continue;
    }
    if (state === 'template') {
      // 模板内容整体遮成空格（保留换行）：里面的 `import ... from './x'` 是"要写进别人包的代码模板"，
      // 不是本仓依赖。2026-12-28 实测：patch-dsh-world-sleep-tools.mjs:89 那段模板里写着
      // ./sleepBridge.js，被判成悬空引用，成了整机就绪闸唯一的红项。
      if (c === '\\') { out += '  '; i += 2; continue; }
      if (c === '`') { state = 'code'; out += c; i += 1; prev = c; continue; }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    // state === 'regex'
    if (c === '\\') { out += c + (d || ''); i += 2; continue; }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) { state = 'code'; out += c; i += 1; prev = c; word = ''; continue; }
    out += c;
    i += 1;
  }
  return out;
}

/** 去行注释（字符串里的 `//` 不算注释，例如 URL）。 */
export function stripLineComment(line) {
  let i = 0;
  let q = '';
  while (i < line.length) {
    const c = line[i];
    if (q) {
      if (c === '\\') { i += 2; continue; }
      if (c === q) q = '';
      i += 1; continue;
    }
    if (c === '"' || c === "'" || c === '`') { q = c; i += 1; continue; }
    if (c === '/' && line[i + 1] === '/') return line.slice(0, i);
    i += 1;
  }
  return line;
}

/** 这个位置是否在字符串字面量里（用来排除测试夹具里“写成字符串的假 import”）。 */
export function insideString(line, idx) {
  let q = '';
  for (let i = 0; i < idx; i += 1) {
    const c = line[i];
    if (q) {
      if (c === '\\') { i += 1; continue; }
      if (c === q) q = '';
    } else if (c === '"' || c === "'" || c === '`') q = c;
  }
  return Boolean(q);
}

const IMPORT_RES = [
  /(?:^|[\s;{}()])(?:import|export)\s+(?:[^'"\n]*?\sfrom\s*)?['"]([^'"\n]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
];

/** 只收相对 import；裸模块（react / node:fs）与动态拼接（`../${x}` / `./*`）不归本闸管。 */
export function parseImports(text) {
  const out = [];
  const push = (spec) => {
    if (!spec) return;
    if (!(spec.startsWith('./') || spec.startsWith('../'))) return;
    if (/[$*{}]/.test(spec)) return; // 模板字符串/通配：静态解析不到，不算悬空
    out.push(spec.replace(/[?#].*$/, ''));
  };
  const lines = stripBlockComments(text).split('\n').map(stripLineComment);
  for (const line of lines) {
    for (const re of IMPORT_RES) {
      re.lastIndex = 0;
      for (const m of line.matchAll(re)) {
        if (insideString(line, m.index)) continue;
        push(m[1]);
      }
    }
  }
  return [...new Set(out)];
}

/** 相对 spec → 磁盘上的真实文件；TS/ESM 的省略扩展名都试一遍。 */
export function resolveSpec(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const cands = [base, base + '.js', base + '.mjs', base + '.cjs', base + '.ts',
    path.join(base, 'index.js'), path.join(base, 'index.mjs'), path.join(base, 'index.ts')];
  for (const c of cands) if (exists(c)) return c;
  return null;
}

function walk(dir, exts) {
  const out = [];
  if (!isDir(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'build' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, exts));
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

/** 入口：配置点名的文件优先，其次约定俗成的几个名字。 */
export function collectEntries(root) {
  const out = [];
  const add = (p) => { const a = path.resolve(root, p); if (exists(a) && !out.includes(a)) out.push(a); };
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* 没 package.json 也要能跑 */ }
  if (typeof pkg.main === 'string') add(pkg.main);
  if (pkg.bin && typeof pkg.bin === 'object') for (const v of Object.values(pkg.bin)) if (typeof v === 'string') add(v);
  for (const v of Object.values(pkg.scripts || {})) {
    for (const m of String(v).matchAll(/(?:node|tsx|ts-node)\s+([\w./\\-]+\.(?:js|mjs|cjs|ts))/g)) add(m[1]);
  }
  for (const p of ['src/index.js', 'src/index.mjs', 'index.js', 'app.js', 'src/bridge.js', 'src/main.js']) add(p);
  // scripts 顶层本身就是入口目录：定时任务、体检、手动运维脚本都从这里拉起（arch-gate 同口径）。
  if (isDir(path.join(root, 'scripts'))) {
    for (const e of fs.readdirSync(path.join(root, 'scripts'), { withFileTypes: true })) {
      if (e.isFile() && /\.(?:mjs|js|cjs)$/.test(e.name) && !/^test-/.test(e.name)) add(path.join('scripts', e.name));
    }
  }
  return out;
}

/** 第三方目录（node_modules/dist/build）不归本闸管：不解析、不判悬空。 */
const isThirdParty = (p) => /[\\/](?:node_modules|dist|build)[\\/]/.test(p);

/** BFS：返回 { visited:Set, dangling:[{from,spec}] } */
export function buildGraph(entries, root = ROOT) {
  const visited = new Set();
  const dangling = [];
  const queue = [...entries];
  while (queue.length) {
    const f = queue.shift();
    if (visited.has(f)) continue;
    visited.add(f);
    if (isThirdParty(f)) continue;
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const spec of parseImports(text)) {
      const r = resolveSpec(f, spec);
      if (!r) { dangling.push({ from: rel(root, f), spec }); continue; }
      if (!visited.has(r)) queue.push(r);
    }
  }
  return { visited, dangling };
}

// 入口登记表（scripts/entry-registry.json）。两类内容：
//   entries      = import 之外的真入口（MCP server、外部 spawn、定时任务），并入可达图
//   knownOrphans = 已定性但生产仍不可达的模块，带 verdict + evidence + deleteBy
// 为什么不用「白名单」：白名单是个黑洞，进了就永远看不到。这里每条都必须回答
// 「谁点名它 / 为什么还在 / 哪天删」，deleteBy 一过就判红 —— strangler 的删除截止日机器化。
export function loadRegistry(root = ROOT) {
  const p = path.join(root, 'scripts', 'entry-registry.json');
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { path: p, entries: j.entries || [], known: j.knownOrphans || [], raw: j, found: true };
  } catch {
    return { path: p, entries: [], known: [], raw: { note: '自动生成', updated: new Date().toISOString().slice(0, 10), entries: [], knownOrphans: [] }, found: false };
  }
}

export function check(root = ROOT, opts = {}) {
  // 2026-12-28 实测：--root 指向一个不存在的路径（/srv/qq-bridge-split 早就没 checkout 到磁盘）
  // 时，collectEntries / gitTracked 全部静默返回空，输出「入口 0 ｜ 模块 0」——把「路径打错」
  // 伪装成「这个项目是空壳」，人看到只会去怀疑项目，不会去怀疑自己敲的路径。
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return {
      root, entries: [], visited: 0, srcFiles: 0, dangling: [], orphans: [], debt: 0, debtList: [],
      promoted: [], expired: [], registryFound: false, hasE2E: false, trackedScope: false,
      untrackedSkipped: [], notes: [], fatal: true,
      reds: [`A 根目录：不存在或不是目录 —— ${root}（--root 打错了？扫别的项目要先确认路径真实存在且在 git 里）`],
    };
  }
  const reg = loadRegistry(root);
  // 登记表里的路径可能写成 Windows 反斜杠；allOrphans 一律是 rel() 的正斜杠口径，
  // 两边不归一会静默匹配不上（已定性的模块被误报成新增孤儿）。entries 和 knownOrphans 同一套归一。
  const norm = (p) => String(p).split(/[\\/]+/).join('/');
  const knownPaths = new Set(reg.known.map((k) => norm(k.path)));
  const allowList = new Set([...knownPaths, ...(opts.allow || []).map(norm)]);

  // 交付边界 = git 已跟踪（理由见 gitTracked 上方注释）：别人没 add 的半成品不算我们的骨架，
  // 否则「隔壁会话写到一半的脚本」会把闸一直判红，闸就变成噪音源没人看。
  const tracked = 'tracked' in opts ? opts.tracked : gitTracked(root);
  const isTracked = (f) => !tracked || tracked.has(rel(root, f));

  const baseEntries = opts.entries ? opts.entries.map((p) => path.resolve(root, p)) : collectEntries(root);
  // 登记表里的路径可能写成 Windows 反斜杠，统一成 rel() 的正斜杠口径再解析，否则匹配不上
  const regEntries = reg.entries.map((e) => path.resolve(root, String(e.path).split(/[\\/]+/).join(path.sep)));
  const allEntries = [...new Set([...baseEntries, ...regEntries])];
  const notes = [];
  let entries = allEntries.filter(isTracked);
  const untrackedEntries = allEntries.filter((f) => !isTracked(f));
  if (tracked && !entries.length && allEntries.length) {
    // 入口全是未跟踪（新项目刚写完还没 add）：退回全量查，别静默全绿
    entries = allEntries;
    notes.push(`入口 ${allEntries.length} 个全是未跟踪文件，本次按磁盘全量检查 —— 先 git add 才是真实结果`);
  }
  const { visited } = buildGraph(entries, root);

  const srcDiskFiles = walk(path.join(root, 'src'), ['.js', '.mjs', '.cjs'])
    .filter((f) => !/(^|[\\/])(test-|.*\.test\.|.*\.spec\.)/.test(rel(root, f)));
  const srcFiles = srcDiskFiles.filter(isTracked);
  const untrackedSrc = srcDiskFiles.filter((f) => !isTracked(f));
  if (tracked && srcDiskFiles.length && !srcFiles.length) {
    notes.push(`src 下 ${srcDiskFiles.length} 个模块全是未跟踪状态，孤儿判据这次没有输入 —— 先 git add`);
  }

  // 悬空引用要对「所有 src 文件 + 入口」扫，不能只扫可达文件：
  // 孤儿文件里的坏 import 恰恰是最容易藏住的一类（2026-12-28 首跑实证：
  // src/intelligent/intelligent-session-integration.mjs:443 写了 ../src/... 这类不存在的路径）。
  const dangling = [];
  const seen = new Set();
  for (const f of new Set([...srcFiles, ...entries])) {
    if (isThirdParty(f)) continue;
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const spec of parseImports(text)) {
      if (resolveSpec(f, spec)) continue;
      const key = `${rel(root, f)}|${spec}`;
      if (seen.has(key)) continue;
      seen.add(key);
      dangling.push({ from: rel(root, f), spec });
    }
  }

  const allOrphans = [];
  for (const f of srcFiles) {
    if (visited.has(f)) continue;
    const r = rel(root, f);
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { /* 读不到就按孤儿算 */ }
    if (/@legacy-ok|DELETE BY/.test(text)) continue;
    allOrphans.push(r);
  }
  const orphans = allOrphans.filter((r) => !allowList.has(r));
  // 已定性、但仍不可达 = 历史债（不判红，但看得见）
  const debtList = allOrphans.filter((r) => knownPaths.has(r));
  // 登记表的三类异常必须分开报，否则文案会张冠李戴（审查 2026-12-28 提过）：
  //   gone     = 登记了但文件已不在磁盘 → 该把这行删掉
  //   promoted = 文件还在、也已经能到达 → 该转正（棘轮只许减）
  //   expired  = 文件还在、仍不可达、deleteBy 已过 → 该删
  const exists = (p) => fs.existsSync(path.join(root, norm(p)));
  // 复用 239 行已建好的 knownPaths（同样按 norm 归一、保持登记顺序），不再各遍历一遍
  const normedKnown = [...knownPaths];
  const gone = normedKnown.filter((p) => !exists(p));
  const promoted = normedKnown.filter((p) => exists(p) && !allOrphans.includes(p));
  const today = new Date().toISOString().slice(0, 10);
  const expired = reg.known
    .filter((k) => exists(norm(k.path)) && k.deleteBy && k.deleteBy < today && allOrphans.includes(norm(k.path)))
    .map((k) => ({ path: norm(k.path), deleteBy: k.deleteBy, verdict: k.verdict }));

  // 端到端证据：脚本名或测试文件名里出现 e2e / smoke / acceptance
  const pkgText = (() => { try { return fs.readFileSync(path.join(root, 'package.json'), 'utf8'); } catch { return ''; } })();
  const hasE2EScript = /"(?:[^"]*(?:e2e|smoke|acceptance)[^"]*)"\s*:/.test(pkgText);
  const hasE2EFile = walk(path.join(root, 'scripts'), ['.mjs', '.js', '.ts'])
    .concat(walk(path.join(root, 'test'), ['.mjs', '.js', '.ts']))
    .some((f) => /(e2e|smoke|acceptance)/i.test(path.basename(f)));

  const reds = [];
  if (!entries.length) reds.push('A 入口：找不到任何入口文件（package.json main/bin/scripts 与常见约定名都没命中）');
  for (const d of dangling) reds.push(`B 悬空引用：${d.from} → ${d.spec}（解析不到磁盘）`);
  for (const o of orphans) reds.push(`C 孤儿模块：${o}（不在任何入口可达路径上，也没标 @legacy-ok / DELETE BY）`);
  for (const e of expired) reds.push(`C 退役到期：${e.path}（${e.verdict}）deleteBy=${e.deleteBy} 已过，文件还在 —— 该删就删，要留就改 deleteBy 并写清原因`);
  for (const p of promoted) reds.push(`C 登记表转正：${p} 已能到达，请从 scripts/entry-registry.json 的 knownOrphans 删掉（棘轮只许减）`);
  for (const p of gone) reds.push(`C 登记表残留：${p} 已不在磁盘上，请把这一行从 scripts/entry-registry.json 删掉`);
  // 登记表缺失不判红：没有外部入口（MCP/定时任务）的项目本来就不需要它；
  // 真有外部入口的话，那些文件照样会以孤儿身份红出来，跑 --baseline-update 就会生成登记表。
  if (!hasE2EScript && !hasE2EFile) reds.push('D 端到端：全项目没有一条 e2e/smoke 可执行证据（脚本或测试文件都没有）');

  return {
    root, entries: entries.map((f) => rel(root, f)), visited: visited.size, srcFiles: srcFiles.length,
    dangling, orphans, debt: debtList.length, debtList, promoted, expired, registryFound: reg.found,
    hasE2E: hasE2EScript || hasE2EFile, reds,
    trackedScope: Boolean(tracked),
    untrackedSkipped: [...untrackedEntries, ...untrackedSrc].map((f) => rel(root, f)),
    notes,
  };
}

function writeRegistry(root, orphans) {
  const reg = loadRegistry(root);
  const knownPaths = new Set(reg.known.map((k) => k.path));
  let added = 0;
  for (const o of orphans) {
    if (knownPaths.has(o)) continue;
    reg.known.push({ path: o, verdict: 'unclassified', evidence: '由 --baseline-update 自动登记，需人工补 verdict 与证据', deleteBy: '2027-03-31' });
    knownPaths.add(o);
    added++;
  }
  reg.raw.knownOrphans = reg.known;
  reg.raw.updated = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(path.dirname(reg.path), { recursive: true });
  fs.writeFileSync(reg.path, JSON.stringify(reg.raw, null, 2) + '\n', 'utf8');
  return { added, total: reg.known.length, path: reg.path };
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skeleton-'));
  const mk = (dir, files) => {
    const d = path.join(tmp, dir);
    for (const [name, body] of Object.entries(files)) {
      const p = path.join(d, name);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body, 'utf8');
    }
    return d;
  };
  const green = mk('green', {
    'package.json': JSON.stringify({ main: 'src/index.js', scripts: { 'test:e2e': 'node scripts/t-e2e.mjs' } }),
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
  });
  const orphan = mk('orphan', {
    'package.json': JSON.stringify({ main: 'src/index.js', scripts: { 'test:e2e': 'node scripts/t-e2e.mjs' } }),
    'src/index.js': "import './a.js';\n",
    'src/a.js': 'export const a = 1;\n',
    'src/never-wired.js': 'export const b = 2;\n', // stale-ref-ok: selfTest 在 os.tmpdir 造的夹具，仓里没有这个文件
  });
  const dangling = mk('dangling', {
    'package.json': JSON.stringify({ main: 'src/index.js', scripts: { start: 'node src/index.js' } }),
    'src/index.js': "import './missing.js';\n",
  });

  const g = check(green), o = check(orphan), d = check(dangling);
  const cases = [
    ['绿样例应无红项', g.reds.length === 0],
    ['孤儿样例应报 C', o.reds.some((r) => r.startsWith('C 孤儿模块') && r.includes('never-wired.js'))],
    ['悬空样例应报 B', d.reds.some((r) => r.startsWith('B 悬空引用') && r.includes('missing.js'))],
    ['无 e2e 也应报 D', d.reds.some((r) => r.startsWith('D 端到端'))],
  ];
  let bad = 0;
  for (const [name, ok] of cases) {
    console.log(`${ok ? '✓' : '✗'} ${name}`);
    if (!ok) bad++;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(bad ? `自测 ${cases.length - bad}/${cases.length} 通过` : `自测 ${cases.length}/${cases.length} 通过`);
  process.exit(bad ? 1 : 0);
}

// ---------- CLI（只在直接运行时执行；被 test-*.mjs import 时不跑） ----------
const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (IS_MAIN) {
  if (flag('self-test')) selfTest();

  if (flag('baseline-update')) {
    const r = check(ROOT, { allow });
    const w = writeRegistry(ROOT, r.orphans);
    console.log(`登记表已更新：${rel(ROOT, w.path)}（新增 ${w.added} 条 unclassified，共 ${w.total} 条；棘轮只许再减）`);
    if (w.added) console.log('  下一步：给新增条目补 verdict（test-only / retired / dead / needs-review）、evidence、deleteBy');
    process.exit(0);
  }

  const r = check(ROOT, { allow });
  if (flag('json')) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    console.log(`整机就绪检查：${r.root}`);
    // fatal（根目录打错）时那一串「入口 0 ｜ 模块 0」全是噪音，只会让人以为项目是空壳，故不打
    if (!r.fatal) {
      console.log(`  入口 ${r.entries.length} 个 ｜ 可达文件 ${r.visited} ｜ src 模块 ${r.srcFiles} ｜ 新增孤儿 ${r.orphans.length} ｜ 历史债 ${r.debt} ｜ 到期未删 ${r.expired.length} ｜ 悬空 ${r.dangling.length} ｜ e2e ${r.hasE2E ? '有' : '无'}`);
      for (const n of r.notes) console.log(`  ! ${n}`);
      if (r.untrackedSkipped.length) {
        const head = r.untrackedSkipped.slice(0, 8).join(', ');
        console.log(`  未跟踪已跳过 ${r.untrackedSkipped.length} 个（git 没跟踪的不算交付骨架）：${head}${r.untrackedSkipped.length > 8 ? ' …' : ''}`);
      }
    }
    if (!r.reds.length) console.log('✓ 全绿：入口可达、引用不悬空、没有未接线的模块、有 e2e 证据');
    else {
      console.log(`✗ ${r.reds.length} 条红项：`);
      for (const line of r.reds.slice(0, 30)) console.log('  - ' + line);
      if (r.reds.length > 30) console.log(`  …还有 ${r.reds.length - 30} 条（--json 看全量）`);
      if (!r.fatal) console.log('  修法：孤儿要么接进某条入口路径，要么标 @legacy-ok；历史债跑 --baseline-update 只记不判');
    }
  }
  process.exit(r.reds.length ? 1 : 0);
}
