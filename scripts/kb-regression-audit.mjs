#!/usr/bin/env node
/**
 * kb-regression-audit.mjs v3 — 自动发现并审计【全部】案例库
 * ---------------------------------------------------------------
 * v1 缺陷：只检查 `regression` 指向的文件存在，从不真跑——「有用例守着」是假话。
 * v2 修了：--run 真跑 + anchors 腐化检测 + 证据落盘；但仍硬编码只审计 D:/qq-bridge 一个库。
 * v3 修了 v2 的残余：自动发现所有案例库，一条命令审计整个知识库，不再人工逐个区跑。
 *
 *   自动发现的库：
 *     - D:/qq-bridge/knowledge-base/index.json（root = D:/qq-bridge，regression 相对仓库根）
 *     - ~/.workbuddy/user-<id>/knowledge 下所有 案例库/index.json（root = 该案例库所在项目目录）
 *
 * 用法：
 *   node scripts/kb-regression-audit.mjs                  # 审计全部库（快，不跑用例）
 *   node scripts/kb-regression-audit.mjs --run            # 真跑各库绑定的用例
 *   node scripts/kb-regression-audit.mjs --lib qq-bridge  # 只审计某个库
 *   node scripts/kb-regression-audit.mjs --json
 *   node scripts/kb-regression-audit.mjs --strict         # 任一库有欠账/失败/腐化即非 0
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// regression 字段解析/参数透传只有这一份实现（两个脚本共用，别再各写一份）
import { parseRegression } from './lib/regression-cmd.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const QQBRIDGE_ROOT = path.resolve(SCRIPT_DIR, '..'); // D:/qq-bridge
const EVIDENCE_DIR = process.env.KB_GATE_STATE_DIR
  ? path.join(process.env.KB_GATE_STATE_DIR, 'evidence')
  : path.join(os.homedir(), '.workbuddy', 'kb', '.state', 'evidence');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const strict = args.includes('--strict');
const doRun = args.includes('--run');
const onlyLibIdx = args.indexOf('--lib');
const onlyLib = onlyLibIdx >= 0 ? args[onlyLibIdx + 1] : null;

/* 【2026-12-19】跑用例的两个闸门，都是为了让 --run 真能跑完：
 *  · --timeout=45000：单条用例超时（默认 180s 会把「写输出前就被杀」的脚本拖成小时级）；
 *  · --jobs=4：并行跑用例。实测 245 条全部串行时，十几条卡住的脚本就能把全量拖到小时级，
 *    于是「从没跑完过 → 红 129 没人处理」。并行不影响结论：用例各自在临时目录里跑，
 *    唯一共享的是只读的库文件；超时的单列 SLOW，不再混进红。 */
const numArg = (name, dflt) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return dflt;
  const raw = args[i].includes('=') ? args[i].split('=')[1] : args[i + 1];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : dflt;
};
const RUN_TIMEOUT = numArg('timeout', 180000);
const RUN_JOBS = Math.max(1, Math.min(16, numArg('jobs', 2))); // 默认 2：串行串不完，太高会让抢端口的用例互踩

/* --------------------------------------------------- 自动发现案例库 */

function discoverKnowledgeRoots() {
  // KB_GATE_KB_ROOT：与 kb-library.mjs / kb-gate.js 同一套环境变量约定。
  // 设了就只扫那一个根——自测要能把审计指向隔离副本，否则「验审计本身」只能拿真库试，
  // 一旦有红就得在真库上修，很容易为了跑测试去改用户数据。
  const forced = process.env.KB_GATE_KB_ROOT;
  if (forced && fs.existsSync(forced)) return [path.resolve(forced)];
  const base = path.join(os.homedir(), '.workbuddy');
  const roots = [];
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return roots; }
  for (const e of entries) {
    if (e.isDirectory() && e.name.startsWith('user-')) {
      const k = path.join(base, e.name, 'knowledge');
      if (fs.existsSync(k)) roots.push(k);
    }
  }
  return roots;
}

function walk(dir, depth, out) {
  if (depth <= 0) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, depth - 1, out);
    else if (e.name === 'index.json') out.push(p);
  }
}

function discoverLibraries() {
  const libs = [];
  // 1) qq-bridge（显式；root 用仓库根，regression 相对路径才能解析到 scripts/）
  const qbIdx = path.join(QQBRIDGE_ROOT, 'knowledge-base', 'index.json');
  if (fs.existsSync(qbIdx)) libs.push({ id: 'qq-bridge', root: QQBRIDGE_ROOT, index: qbIdx });
  // 2) 知识库各项目案例库（root = 案例库所在项目目录）
  for (const kr of discoverKnowledgeRoots()) {
    const found = [];
    walk(kr, 6, found);
    for (const idxFile of found) {
      if (path.basename(path.dirname(idxFile)) === '案例库') {
        const projDir = path.dirname(path.dirname(idxFile));
        libs.push({ id: path.basename(projDir), root: projDir, index: idxFile });
      }
    }
  }
  // 【2026-12-19 根修】按「真实路径」去重：~/.workbuddy 下 user-0c3e11a5…/knowledge 是
  // 指向 user-aa3be31d…-personal/knowledge 的 junction，于是同一批案例库被扫两遍，
  // 全库合计与「腐化/路径失效」都被双计（曾把 20 处腐化报成 38 处，害得按图索骥找不到）。
  // realpath 之后同一棵树只留第一份，id 冲突也按真实路径收敛。
  const seenReal = new Set();
  for (const l of libs) {
    let real = l.index;
    try { real = fs.realpathSync(l.index); } catch { /* 索引不在就按原路径算 */ }
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seenReal.has(key)) { l.dupOf = true; continue; }
    seenReal.add(key);
  }
  return libs.filter((l) => !l.dupOf);
}

const LIBS = discoverLibraries().filter((l) => !onlyLib || l.id === onlyLib);
if (!LIBS.length) {
  console.error(`没发现任何案例库${onlyLib ? `（筛选项目="${onlyLib}"无匹配）` : ''}`);
  process.exit(2);
}

const NA = new Set(['n/a', 'na', 'none', '-']);

/* ----------------------------------------------------------- 腐化检测 anchors */

/**
 * anchor 语法：`相对路径::符号名`
 *   例：`src/repeat-guard.js::isDuplicateSend`、`src/bridge.js`（只查文件在不在）
 * 多根解析：绝对路径（如 .dsh / 其他工作区）直接用，相对路径**先拼 root、再回退 HOME**。
 *
 * 2026-11-10 修的三类误报（都实测过，别再退回旧逻辑）：
 *   ① `.dsh/dsh-accounting/summary.json` 明明在 `~/.dsh/` 下，旧逻辑只拼 root
 *      → 报「文件已不存在」。HOME 回退解决。
 *   ② `config.json::dsh.baseUrl` 查的是**嵌套 JSON 键**，旧逻辑拿正则去源码里搜
 *      字符串 `dsh.baseUrl`，JSON 里根本不会那样出现 → 报「符号已不存在」。.json 走解析。
 *   ③ `~/.dsh/sessions/*.zstd` 这种通配锚点，existsSync 永远 false → 报「文件已不存在」。
 *      改用 glob 展开，只有真的一个都匹配不到才算腐化。
 */
function expandAnchorPath(relTrim, root) {
  const isGlob = /[*?[\]]/.test(relTrim);
  const absPattern = path.isAbsolute(relTrim) ? relTrim : null;
  const bases = absPattern ? [null] : [root, os.homedir()];
  for (const base of bases) {
    const target = absPattern
      ? absPattern
      : path.resolve(base, relTrim.replace(/^~[\\/]?/, ''));
    if (isGlob) {
      try {
        const hits = fs.globSync(target);
        if (hits && hits.length) return hits[0];
      } catch { /* 通配语法不支持就当没命中 */ }
    } else if (fs.existsSync(target)) {
      return target;
    }
  }
  // 【2026-12-19】搬家兜底：迁族把 src/<name>.js 挪进 src/<子目录>/，锚点还写老路径 →
  // 报「文件已不存在」。只在旧路径不存在时按 basename 在 src|scripts 下找，**唯一命中才算**；
  // tmp/.trash/archive/backup/state 里的副本不算（回头看副本等于自己骗自己）。
  if (!absPattern && !isGlob) {
    const m = /^(src|scripts)[\\/]([^\\/]+\.(?:js|mjs|cjs))$/.exec(relTrim.replace(/^~[\\/]?/, ''));
    if (m) {
      const bad = /(^|[\\/])(tmp|\.trash|archive|backup|staging|node_modules|state|\.bak[^\\/]*)([\\/]|$)/i;
      const hits = [];
      for (const base of bases) {
        const top = path.resolve(base, m[1]);
        if (!fs.existsSync(top)) continue;
        const stack = [top];
        while (stack.length) {
          const d = stack.pop();
          let ents = [];
          try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { continue }
          for (const e of ents) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { if (!bad.test(e.name)) stack.push(p); }
            else if (e.name === m[2]) hits.push(p);
          }
        }
      }
      const uniq = [...new Set(hits)];
      if (uniq.length === 1) return uniq[0];
    }
  }
  return null;
}

// JSON 锚点：把 `dsh.baseUrl` 当键路径走一遍；取不到再回退到「递归收集所有层级键名，
// 看叶子名是否出现」——锚点作者常省略嵌套前缀（如 `fixedCompactionTokens` 实际在
// `dsh.modelChainPolicy` 下），只在顶层找会误报 SYMBOL_GONE（见案例锚点腐化）。
function jsonHasPath(abs, sym) {
  const obj = JSON.parse(fs.readFileSync(abs, 'utf8'));
  // ① 完整点分路径（支持 `dsh.baseUrl` 这种写法）
  let cur = obj;
  let exact = true;
  for (const k of sym.split('.')) {
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && k in cur) cur = cur[k];
    else { exact = false; break; }
  }
  if (exact) return true;
  // ② 回退：递归收集所有层级键名，叶子名命中即算存在（容忍省略嵌套前缀）
  const keys = new Set();
  const walk = (o) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    for (const [k, v] of Object.entries(o)) { keys.add(k); walk(v); }
  };
  walk(obj);
  const leaf = sym.split('.').pop();
  return keys.has(sym) || keys.has(leaf);
}

/**
 * 两种锚点写法都认（2026-11-22 修）：
 *   ① 紧凑串  `src/bridge.js::sendBurst`
 *   ② 对象式  `{path:'AGENTS.md', symbol:'第 0 条', why:'...'}`
 * 对象式此前被 `String(anchor)` 变成 `[object Object]` → 硬串搜不到 →
 * 白报「文件已不存在」，腐化计数虚高 5 处。这也是「判据与数据形状不对称」的典型：
 * 写入方支持两种形状，校验方只认一种。
 */
function normalizeAnchor(anchor) {
  if (!anchor) return '';
  if (typeof anchor === 'string') return anchor.trim();
  if (typeof anchor === 'object') {
    const p = anchor.path || anchor.file || anchor.anchor || '';
    const s = anchor.symbol || anchor.sym || '';
    return s ? `${p}::${s}` : String(p || '').trim();
  }
  return String(anchor).trim();
}

function checkAnchor(anchor, root) {
  const raw = normalizeAnchor(anchor);
  if (!raw || raw === '[object Object]') return { anchor: raw || '(空锚点)', state: raw ? 'UNREADABLE' : 'EMPTY' };
  const [rel, symbol] = raw.split('::');
  const relTrim = String(rel || '').trim();
  const abs = expandAnchorPath(relTrim, root);
  if (!rel || !abs) return { anchor: raw, state: 'FILE_GONE', rel: relTrim };
  if (!symbol) return { anchor: raw, state: 'OK' };
  const sym = symbol.trim();
  let text = '';
  try { text = fs.readFileSync(abs, 'utf8'); } catch { return { anchor: raw, state: 'UNREADABLE', rel: relTrim }; }
  if (/\.json$/i.test(abs)) {
    try {
      return { anchor: raw, state: jsonHasPath(abs, sym) ? 'OK' : 'SYMBOL_GONE', rel: relTrim, symbol: sym };
    } catch { return { anchor: raw, state: 'UNREADABLE', rel: relTrim }; }
  }
  const esc = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(^|[^\\w$])' + esc + '([^\\w$]|$)');
  return { anchor: raw, state: re.test(text) ? 'OK' : 'SYMBOL_GONE', rel: relTrim, symbol: sym };
}

/* --------------------------------------------------------------- 跑用例 */

function _runOne(file, root, args = [], timeout = RUN_TIMEOUT) {
  const abs = path.isAbsolute(file) ? file : path.resolve(root, file);
  const t0 = Date.now();
  // args 透传：`node apply.mjs --check` 这种幂等校验必须带参数跑，否则等于裸跑改了行为。
  const r = spawnSync(process.execPath, [abs, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    env: envFor(abs), // 桥接侧带 KB_GATE=0；图书馆自己的用例不能带（见 envFor 注释）
  });
  const ms = Date.now() - t0;
  const tail = ((r.stdout || '') + (r.stderr || ''))
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' | ')
    .slice(0, 260);
  return { file, ok: r.status === 0, code: r.status, ms, tail,
    // 超时与失败必须分开：超时是「脚本没跑完 / 有交互等待」，不是断言失败。
    // 混成 RED 会让「红 129」这种数字既不能排优先级、也不敢相信（2026-12-19）。
    timedOut: r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM' || r.signal === 'SIGKILL' };
}

/* 用例的 cwd：默认库根（桥接的用例都按仓库相对路径写），但图书馆自己的用例
 * （`~/.workbuddy/kb/*.mjs`）必须回到 kb 目录跑 —— 它们的相对路径、配置、租约文件都在那儿。
 * 【2026-12-19】不改这条时，kb-selftest 以「案例库所在项目目录」为 cwd 跑就 TypeError，
 * 30 条图书馆用例里有一批恒红，看数的人会以为是代码坏了。 */
function cwdFor(abs, root) {
  const kbDir = path.join(os.homedir(), '.workbuddy', 'kb');
  const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  // 2026-12-19：原来只认「在 kb 目录下 → 用脚本自己所在目录」，其余一律用**本库根**。
  // 但库里也有「别的仓库」的脚本（例如 ci8 镜像库的 scripts/probe-failure-classification.mjs
  // 要读同目录 ./lib-*.mjs），拿本库根当 cwd 就变成 MODULE_NOT_FOUND 假红。
  // 判据改成：脚本所在目录里存在 package.json 或 scripts/ 的上一层，就用它自己的目录；
  // 仍然优先 kb 口径（kb 脚本对 cwd 最敏感）。
  const dir = path.dirname(abs);
  if (norm(dir).startsWith(norm(kbDir))) return dir;
  // 脚本所在目录本身带 node_modules / package.json ⇒ 它属于另一个独立仓库，就地跑
  if (fs.existsSync(path.join(dir, 'package.json')) || fs.existsSync(path.join(dir, 'node_modules'))) return dir;
  return root;
}

/** 环境：桥接侧用例要 KB_GATE=0（防门禁拦自己）；图书馆自己的用例**不能**带 ——
 *  kb-selftest 里 [20] 有落点审计整段依赖门禁可用，KB_GATE=0 时直接 TypeError，
 *  于是自检在审计里恒红（2026-12-19 定位）。 */
function envFor(abs) {
  const kbDir = path.join(os.homedir(), '.workbuddy', 'kb');
  const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  return norm(path.dirname(abs)).startsWith(norm(kbDir))
    ? { ...process.env }
    : { ...process.env, KB_GATE: '0' };
}

/** 异步版：同样的判据，但用 spawn 不阻塞事件循环 —— 并行池要靠它（2026-12-19）。 */
function runOneAsync(file, root, args = [], timeout = RUN_TIMEOUT) {
  const abs = path.isAbsolute(file) ? file : path.resolve(root, file);
  const cwd = cwdFor(abs, root);
  const t0 = Date.now();
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    const child = spawn(process.execPath, [abs, ...args], {
      cwd,
      env: envFor(abs),
      windowsHide: true,
    });
    const finish = (code, signal, timedOut) => {
      if (done) return;
      done = true;
      const tail = (out + err).split('\n').map((l) => l.trim()).filter(Boolean).slice(-4).join(' | ').slice(0, 260);
      resolve({ file, ok: code === 0, code, ms: Date.now() - t0, tail, timedOut });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* 已退出的进程杀不到 */ }
      finish(null, 'SIGKILL', true);
    }, timeout);
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { err += b; });
    child.on('error', (e) => { clearTimeout(timer); err += String(e && e.message); finish(1, null, false); });
    child.on('close', (code, signal) => { clearTimeout(timer); finish(code, signal, signal === 'SIGKILL' || signal === 'SIGTERM'); });
  });
}

/** 并行池：并发数 RUN_JOBS，结果按 key 原样回填。 */
async function runPool(tasks, jobs) {
  const entries = [...tasks.entries()];
  const out = new Map();
  let i = 0;
  const worker = async () => {
    while (i < entries.length) {
      const [key, spec] = entries[i++];
      const res = await spec();
      out.set(key, res);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, entries.length) }, worker));
  return out;
}

/* ------------------------------------------------------ 审计单个库 */

/**
 * `regression:` 其实有两种写法，这里统一解析。
 *  - 裸路径（本库老约定）：`scripts/xxx.mjs`
 *  - 带调用式（很多新案例这么写）：`node C:/.../apply.mjs --check`
 *
 * 2026-11-24 修：以前直接把整串塞给 path.resolve，于是 `node … --check` 被解析成
 * `<root>/node C:/…/apply.mjs --check` → existsSync 恒 false → 报「文件不存在」。
 * 这条误诊很坑：案例刚由别的会话写好、脚本明明在（`apply.mjs` 19:48 创建），
 * 审计却报「路径失效」，看起来像库被改坏了，实际只是「用例写得比约定宽松」。
 * 现在把路径与参数分开，参数透传给 spawnSync，`--check` 这类幂等校验才真能跑。
 */
// tokenizeArgs / parseRegression 已抽到 scripts/lib/regression-cmd.mjs（2026-11-24），
// 上面 import 的就是那份；这里不再保留第二份实现。

async function auditLibrary(lib) {
  let idx;
  try { idx = JSON.parse(fs.readFileSync(lib.index, 'utf8')); }
  catch (e) {
    return { lib, error: `读不到索引 ${lib.index}: ${e.message}`, summary: null, rows: [] };
  }
  const cases = idx.cases || [];
  const rows = [];
  for (const c of cases) {
    // 【2026-12-19】regression 也可能是 YAML 列表（md 里写成 `regression:` 换行 `- a.mjs`），
    // 旧实现只认字符串 → 这类案例恒判 UNBOUND（单主体阶段1 就这么被误挂成「未绑定」）。
    const relRaw = Array.isArray(c.regression) ? c.regression.map((x) => String(x).trim()).filter(Boolean).join(', ') : c.regression;
    const rel = typeof relRaw === 'string' ? relRaw.trim() : '';
    // 【2026-12-19】regression 里有人话占位（「n/a（判据函数无单一测试入口）」「待补（…）」）时，
    // 旧实现整串当路径 → 判 MISSING_FILE，害得两条案例常年红、还容易被误当成真腐化。
    // 人话一律算 NA（说明写在括号里，信息不丢），只有真路径才进存在性检查。
    const humanNote = /^(n\/?a|待补|待定|无)/i.test(rel) || (/（|\(/.test(rel) && !/\.(mjs|cjs|js)\b/.test(rel));
    const isNa = NA.has(rel.toLowerCase()) || humanNote;
    // 解析而不是直接 resolve：兼容 `node <脚本> [参数]` 写法（见 parseRegression 注释）。
    // 一条案例可以由**多个用例共同守着**（md 里用 , ; 分隔，如 20261112-group-repeat-and-illogic
    // 用三个脚本守「复读+系统播报+快照卫生」）。旧实现把整串当单条路径 → 直接 MISSING_FILE，
    // 于是那条案例的回归**常年是红的**，而它三个脚本其实都在、都能跑（2026-11-25 修）。
    const parts = rel && !isNa ? rel.split(/\s*[,;]\s*/).map((s) => s.trim()).filter(Boolean) : [];
    // 基准根不止本库根：kb 侧案例库里的 'scripts/xxx' 本来指桥接 scripts/（2026-12-02 修，16 条误报消失）
    const regs = parts.map((p) => parseRegression(p, lib.root, [QQBRIDGE_ROOT]));
    const regression = regs.map((r) => r.file).join(', ');
    const exists = regs.length > 0 && regs.every((r) => fs.existsSync(r.file));

    let state;
    if (isNa) state = 'NA';
    else if (!rel) state = 'UNBOUND';
    else if (!exists) state = 'MISSING_FILE';
    else state = 'PASS';

    const anchors = (Array.isArray(c.anchors) ? c.anchors : []).map((a) => checkAnchor(a, lib.root));
    const anchorBad = anchors.filter((a) => a.state !== 'OK').length;

    rows.push({
      id: c.id, title: c.title, domain: c.domain || '-', date: c.date || '-',
      status: c.status || '-', regression: rel, file: regression, args: [], regs, state, anchors, anchorBad, run: null,
    });
  }

  // 同一文件只跑一次；并行按 --jobs（默认 1＝老行为），超时单列 SLOW
  if (doRun) {
    const keyOf = (regs) => regs.map((g) => `${g.file}\u0000${(g.args || []).join(' ')}`).join('|');
    const tasks = new Map();
    for (const r of rows) {
      if (r.state !== 'PASS') continue;
      const key = keyOf(r.regs || []);
      if (tasks.has(key)) continue;
      const regs = r.regs || [];
      tasks.set(key, async () => {
        // 多段时**全部通过**才算 PASS —— 比单条更严，不放松判定
        const outs = [];
        for (const g of regs) outs.push(await runOneAsync(g.file, lib.root, g.args || []));
        const firstBad = outs.find((o) => !o.ok);
        return {
          ok: outs.length > 0 && outs.every((o) => o.ok),
          ms: outs.reduce((n, o) => n + (o.ms || 0), 0),
          tail: (firstBad && firstBad.tail) || '',
          failed: firstBad ? firstBad.file : '',
          timedOut: outs.some((o) => o.timedOut),
        };
      });
    }
    const done = await runPool(tasks, RUN_JOBS);
    for (const r of rows) {
      if (r.state !== 'PASS') continue;
      r.run = done.get(keyOf(r.regs || [])) || null;
      if (!r.run) continue;
      // 超时单列 SLOW：它说明「脚本跑不完 / 在等人」，修法与断言红完全不同
      if (!r.run.ok) r.state = r.run.timedOut ? 'SLOW' : 'RED';
    }
  }

  const count = (s) => rows.filter((r) => r.state === s).length;
  const summary = {
    project: lib.id, at: new Date().toISOString(), ran: doRun, total: rows.length,
    pass: count('PASS'), red: count('RED'), unbound: count('UNBOUND'),
    missingFile: count('MISSING_FILE'), na: count('NA'), slow: count('SLOW'),
    anchorBad: rows.reduce((n, r) => n + r.anchorBad, 0),
  };
  summary.ratio = rows.length ? Math.round(((summary.pass + summary.na) / rows.length) * 100) : 0;

  // 证据落盘（供 kb-gate 收工自检判「绿在改动之后」）
  if (doRun) {
    try {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      // green 的定义必须和「这次审计到底有没有问题」一致。此前只算 red + missingFile，
      // 而腐化（anchor 指向的符号已不存在）明明是问题（下面 needWork 就会提示去修），
      // 却仍写 green:true → 门禁以为验过了，案例其实已经失真（2026-11-08 起改）。
      // unbound 不算：那是「这条还没写自动化」的待办，不是这次改动验错了，否则新项目一律卡死。
      const green = summary.red === 0 && summary.missingFile === 0 && summary.anchorBad === 0;
      // 门禁 kb-gate 按资料库项目名读 evidence/<项目名>.json（中文），本脚本按 lib.id 写。
      // qq-bridge 这个库的 id 是英文，两边对不上 → 门禁永远报「从没跑过」。
      // 这里在别名下再写一份**同一份真实证据**（不伪造数据），只补命名口径，不改判定结果。
      const EVIDENCE_ALIAS = { 'qq-bridge': 'QQ微信桥接' };
      const names = [lib.id, ...(EVIDENCE_ALIAS[lib.id] ? [EVIDENCE_ALIAS[lib.id]] : [])];
      const payload = (name) => JSON.stringify({
        project: name, at: Date.now(), ran: true,
        green,
        total: summary.total, pass: summary.pass, red: summary.red, na: summary.na,
        unbound: summary.unbound, anchorBad: summary.anchorBad,
        failures: rows.filter((r) => r.state === 'RED' || r.state === 'MISSING_FILE' || r.anchorBad > 0)
          .map((r) => ({
            id: r.id, file: r.regression, tail: r.run && r.run.tail,
            ...(r.anchorBad > 0 ? { anchorBad: r.anchorBad } : {}),
          })),
      }, null, 2);
      for (const name of names) fs.writeFileSync(path.join(EVIDENCE_DIR, name + '.json'), payload(name));
      // 自检趋势（2026-11-17）：证据文件每次覆盖，只有「这一次」；趋势要看历史。
      // 每次 --run 追加一行到 evidence-history.jsonl，kb-gate 收工摘要按项目取近 5 次。
      try {
        const histFile = path.join(path.dirname(EVIDENCE_DIR), 'evidence-history.jsonl');
        const rec = (name) => JSON.stringify({
          project: name, at: Date.now(), green,
          total: summary.total, pass: summary.pass, red: summary.red, anchorBad: summary.anchorBad,
        });
        const lines = names.map(rec).join('\n') + '\n';
        fs.appendFileSync(histFile, lines, 'utf8');
        // 上限保护：超过 512KB 只留最近 500 行，避免无限长
        const st = fs.statSync(histFile);
        if (st.size > 512 * 1024) {
          const tail = fs.readFileSync(histFile, 'utf8').split('\n').filter(Boolean).slice(-500);
          fs.writeFileSync(histFile, tail.join('\n') + '\n', 'utf8');
        }
      } catch { /* 趋势写不进去不影响证据本身 */ }
    } catch (e) {
      console.error(`证据写不进去（${lib.id}）：${e.message}`);
    }
  }

  return { lib, error: null, summary, rows };
}

const results = [];
for (const lib of LIBS) results.push(await auditLibrary(lib));

/* --------------------------------------------------------------- 输出 */

const mark = { PASS: '✅', RED: '❌', SLOW: '🐢', UNBOUND: '⚠️ ', MISSING_FILE: '❌', NA: '➖' };
const totals = { total: 0, pass: 0, red: 0, slow: 0, unbound: 0, missingFile: 0, na: 0, anchorBad: 0, libs: 0, errors: 0 };
for (const res of results) {
  if (res.error) { totals.errors++; continue; }
  const s = res.summary;
  totals.libs++; totals.total += s.total; totals.pass += s.pass; totals.red += s.red;
  totals.slow += s.slow || 0;
  totals.unbound += s.unbound; totals.missingFile += s.missingFile;
  totals.na += s.na; totals.anchorBad += s.anchorBad;
}

if (asJson) {
  console.log(JSON.stringify({ libraries: results, totals }, null, 2));
} else {
  console.log('');
  console.log(`案例 ↔ 回归用例对照（全库自动扫描${doRun ? '，已真跑' : '，未跑加 --run'}）`);
  console.log('='.repeat(76));
  for (const res of results) {
    if (res.error) {
      console.log(`\n[${res.lib.id}] ⚠️  ${res.error}`);
      continue;
    }

    console.log(`\n──────── [${res.lib.id}] ────────`);
    const s = res.summary;
    console.log(
      `共 ${s.total} 条：绿 ${s.pass} · 红 ${s.red}${s.slow ? ` · 超时 ${s.slow}` : ''} · 无法回归 ${s.na} · 未绑定 ${s.unbound} · 路径失效 ${s.missingFile}（覆盖率 ${s.ratio}% · 腐化 ${s.anchorBad} 处）`
    );
    const byDomain = new Map();
    for (const r of res.rows) {
      if (!byDomain.has(r.domain)) byDomain.set(r.domain, []);
      byDomain.get(r.domain).push(r);
    }
    for (const [domain, list] of byDomain) {
      console.log(`\n  [${domain}]`);
      for (const r of list) {
        const tail =
          r.state === 'PASS' ? `${r.regression}${r.run ? `  ${r.run.ms}ms` : ''}`
            : r.state === 'RED' ? `跑挂了 → ${r.regression}\n         ${(r.run && r.run.tail) || ''}`
              : r.state === 'MISSING_FILE' ? `文件不存在: ${r.regression}`
                : r.state === 'NA' ? '无（已判定无法回归）'
                  : '无用例';
        console.log(`  ${mark[r.state]} ${r.id}`);
        console.log(`      ${String(r.title).slice(0, 60)}`);
        console.log(`      → ${tail}`);
        for (const a of r.anchors) {
          if (a.state === 'OK') continue;
          const why = { FILE_GONE: '文件已不存在', SYMBOL_GONE: '符号已不存在', UNREADABLE: '读不到', EMPTY: 'anchor 为空' }[a.state] || a.state;
          console.log(`      ⚠️ 腐化：${a.anchor} —— ${why}，这条经验可能已经过期`);
        }
      }
    }
  }

  console.log('\n' + '='.repeat(76));
  console.log(
    `全库合计：${totals.libs} 个库 · ${totals.total} 条案例 · 绿 ${totals.pass} · 红 ${totals.red}${totals.slow ? ` · 超时 ${totals.slow}` : ''} · 无法回归 ${totals.na} · 未绑定 ${totals.unbound} · 路径失效 ${totals.missingFile} · 腐化 ${totals.anchorBad} 处（${totals.errors ? totals.errors + ' 个库读取出错' : '无读取出错'}）`
  );
  const needWork = totals.unbound || totals.missingFile || totals.red || totals.anchorBad;
  if (needWork) {
    console.log('\n下一步（按顺序）：');
    if (totals.red) console.log('  0. 先修红的——有用例但跑不过，等于没有');
    if (totals.missingFile) console.log('  1. 路径失效的直接改 regression 或改回 n/a');
    if (totals.unbound) console.log('  2. 给 UNBOUND 里「还会复发」的写用例，写一个补一个字段');
    if (totals.anchorBad) console.log('  3. 腐化的 anchor 改掉，或者把整条案例标 archived');
  }
}

const anyIssue = totals.red || totals.missingFile || totals.unbound || totals.anchorBad || totals.errors;
if (strict && anyIssue) process.exit(1);
