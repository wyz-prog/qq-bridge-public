#!/usr/bin/env node
/**
 * 切刀工厂 · 共用件（2026-12-18）。
 *
 * 为什么把逻辑抽出来：scan（找切点）与 cut（执行搬运）必须用同一套「段/依赖/风险」口径，
 * 否则会出现「扫描说零依赖、切下去发现少 import」这种只有人手才发现的问题。
 * acorn 真解析，不靠正则猜段边界。
 *
 * 导出的东西：
 *   scanFile(abs)              扫一个文件，返回段表 + 候选 + 依赖
 *   findTextAssertions(name)   全仓找「按源码文本断言这个符号」的地方（搬走会假红的那些测试）
 *   CAP                        本仓两条线：src 800 / scripts 1200
 */
import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';

export const CAP = { src: 800, scripts: 1200 };

export const GLOBALS = new Set(['console', 'process', 'require', 'module', 'exports', 'globalThis', 'Buffer', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Promise', 'JSON', 'Math', 'Date', 'Object', 'Array', 'String', 'Number', 'Boolean', 'RegExp', 'Error', 'TypeError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'structuredClone', 'fetch', 'AbortController', 'queueMicrotask', 'undefined', 'NaN', 'Infinity', 'arguments', 'this', 'await', 'async', 'yield', 'Intl', 'BigInt', 'Proxy', 'Reflect']);

/** 递归遍历 AST（acorn 不自带 walk） */
export function walk(node, cb) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const n of node) walk(n, cb); return; }
  if (typeof node.type === 'string') cb(node);
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'range' || k === 'start' || k === 'end') continue;
    const v = node[k];
    if (v && typeof v === 'object') walk(v, cb);
  }
}

/** 声明位上的名字（参数、变量名、函数名、解构）不算读取 */
export function collectBoundNames(node, out) {
  if (!node) return;
  if (node.type === 'Identifier') { out.add(node.name); return; }
  if (node.type === 'ObjectPattern') { for (const p of node.properties) collectBoundNames(p.value || p.argument, out); return; }
  if (node.type === 'ArrayPattern') { for (const e of node.elements) collectBoundNames(e, out); return; }
  if (node.type === 'AssignmentPattern') { collectBoundNames(node.left, out); return; }
  if (node.type === 'RestElement') { collectBoundNames(node.argument, out); return; }
}

/** 段内「读取」的名字（跳过声明位、键名、成员属性名） */
export function readNames(stmt) {
  const reads = new Map();
  const skip = new Set();
  const bound = new Set();
  walk(stmt, (n) => {
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
      if (n.id) { bound.add(n.id.name); skip.add(n.id); }
      for (const p of n.params) { const b = new Set(); collectBoundNames(p, b); for (const x of b) bound.add(x); }
      return;
    }
    if (n.type === 'VariableDeclarator') { const b = new Set(); collectBoundNames(n.id, b); for (const x of b) bound.add(x); }
    if (n.type === 'ClassDeclaration' && n.id) { bound.add(n.id.name); skip.add(n.id); }
    if (n.type === 'ImportDefaultSpecifier' || n.type === 'ImportSpecifier' || n.type === 'ImportNamespaceSpecifier') {
      bound.add(n.local.name); skip.add(n.local);
    }
    if (n.type === 'CatchClause' && n.param) { const b = new Set(); collectBoundNames(n.param, b); for (const x of b) bound.add(x); }
    if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier') skip.add(n.property);
    if (n.type === 'Property' && !n.computed && n.key.type === 'Identifier') skip.add(n.key);
    if (n.type === 'MethodDefinition' && !n.computed && n.key.type === 'Identifier') skip.add(n.key);
    if (n.type === 'PropertyDefinition' && !n.computed && n.key.type === 'Identifier') skip.add(n.key);
    if (n.type === 'LabeledStatement') skip.add(n.label);
    if ((n.type === 'BreakStatement' || n.type === 'ContinueStatement') && n.label) skip.add(n.label);
  });
  walk(stmt, (n) => {
    if (n.type !== 'Identifier' || skip.has(n) || bound.has(n.name)) return;
    if (!reads.has(n.name)) reads.set(n.name, n.start);
  });
  return [...reads.keys()];
}

/** 扫一个文件：段表 + 依赖分类 + 风险 */
export function scanFile(abs) {
  const raw = fs.readFileSync(abs, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let ast;
  try {
    ast = acorn.parse(raw, { ecmaVersion: 'latest', sourceType: 'module', ranges: true, allowAwaitOutsideFunction: true, allowHashBang: true });
  } catch (e) {
    return { file: abs, lines: lines.length, error: `解析失败：${e.message}`, segments: [], candidates: [], eol };
  }

  const localNames = new Set();
  const importMap = new Map();
  const importStatements = []; // 原文的 import 语句，cut 时复用
  const segments = [];
  for (const st of ast.body) {
    if (st.type === 'ImportDeclaration') {
      importStatements.push({ source: st.source.value, text: raw.slice(st.start, st.end) });
      for (const sp of st.specifiers) {
        importMap.set(sp.local.name, {
          source: st.source.value,
          imported: sp.imported ? (sp.imported.name || sp.imported.value) : '*default*',
          namespace: sp.type === 'ImportNamespaceSpecifier',
          kind: sp.type,
        });
      }
      continue;
    }
    if (st.type === 'FunctionDeclaration' && st.id) { localNames.add(st.id.name); segments.push({ kind: 'function', name: st.id.name, node: st, exported: false }); continue; }
    if (st.type === 'ClassDeclaration' && st.id) { localNames.add(st.id.name); segments.push({ kind: 'class', name: st.id.name, node: st, exported: false }); continue; }
    if (st.type === 'ExportNamedDeclaration' && st.declaration) {
      const d = st.declaration;
      if (d.type === 'FunctionDeclaration' && d.id) { localNames.add(d.id.name); segments.push({ kind: 'function', name: d.id.name, node: st, exported: true }); continue; }
      if (d.type === 'ClassDeclaration' && d.id) { localNames.add(d.id.name); segments.push({ kind: 'class', name: d.id.name, node: st, exported: true }); continue; }
      if (d.type === 'VariableDeclaration' && d.declarations.length === 1 && d.declarations[0].id.type === 'Identifier') {
        const name = d.declarations[0].id.name; localNames.add(name);
        segments.push({ kind: 'const', name, node: st, exported: true }); continue;
      }
    }
    if (st.type === 'VariableDeclaration' && st.declarations.length === 1 && st.declarations[0].id.type === 'Identifier') {
      const name = st.declarations[0].id.name; localNames.add(name);
      segments.push({ kind: 'const', name, node: st, exported: false });
      continue;
    }
    if (st.type === 'VariableDeclaration') for (const d of st.declarations) if (d.id.type === 'Identifier') localNames.add(d.id.name);
    segments.push({ kind: st.type, name: `<${st.type}@L${raw.slice(0, st.start).split(/\n/).length}>`, node: st, notMovable: true, exported: false });
  }

  const info = segments.map((s) => {
    const startLine = raw.slice(0, s.node.start).split(/\n/).length;
    const endLine = raw.slice(0, s.node.end).split(/\n/).length;
    // 语句块也算读取集合：第二把刀（步骤段）要靠它算「这块要带哪些 env 进去」
    const reads = readNames(s.node);
    return {
      ...s, startLine, endLine, lines: endLine - startLine + 1, reads,
      depsLocal: reads.filter((n) => localNames.has(n) && n !== s.name),
      depsImport: reads.filter((n) => importMap.has(n)),
      depsGlobal: reads.filter((n) => GLOBALS.has(n)),
      depsUnknown: reads.filter((n) => !localNames.has(n) && !importMap.has(n) && !GLOBALS.has(n)),
    };
  });

  for (const s of info) {
    s.usedBy = s.notMovable ? [] : info.filter((o) => o !== s && !o.notMovable && o.reads.includes(s.name)).map((o) => o.name);
    if (s.notMovable) { s.movable = false; s.risk = 'n/a'; s.riskScore = 999; s.reason = '不是声明（语句块），搬走会改变执行顺序，需按「步骤段」另行处理'; continue; }
    const reasons = [];
    let risk = 0;
    if (s.depsLocal.length) { risk += s.depsLocal.length * 3; reasons.push(`依赖本文件 ${s.depsLocal.length} 个顶层符号（${s.depsLocal.slice(0, 4).join('/')}${s.depsLocal.length > 4 ? '…' : ''}）`); }
    if (s.depsUnknown.length) { risk += 10; reasons.push(`有 ${s.depsUnknown.length} 个名字来源不明（${s.depsUnknown.slice(0, 4).join('/')}），要人工确认`); }
    if (s.usedBy.length) risk += 1;
    if (s.lines < 20) { risk += 5; reasons.push('段太小（<20 行），不值得搬'); }
    s.riskScore = risk;
    s.risk = risk <= 3 ? 'low' : risk <= 10 ? 'med' : 'high';
    s.reason = reasons.join('；') || '零本文件依赖，有 import/全局依赖，可机械搬运';
    s.movable = s.lines >= 20;
  }

  const cap = abs.includes(`${path.sep}src${path.sep}`) ? CAP.src : CAP.scripts;
  return {
    file: abs, rel: path.relative(process.cwd(), abs).replace(/\\/g, '/'),
    lines: lines.length, cap, over: lines.length - cap, eol, raw, linesArr: lines,
    importStatements, importMap: Object.fromEntries(importMap), localNames: [...localNames],
    segments: info, candidates: info.filter((s) => s.movable).sort((a, b) => b.lines - a.lines),
  };
}

/**
 * 给「巨型函数」提切点（第三把刀的形态：函数自己就几百行，顶层没东西可搬）。
 *
 * 为什么要有：前面几种形态都能靠 scan 报「建议先切哪个段」，但一个函数 700 行的时候，
 * scan 只会说「没有 low 风险段」，人还得自己一行行看从哪断——判断这一步没机械化，
 * 人力就还是在堆。这里把「哪几行到哪几行能整块搬走」算出来，连命令一起给。
 *
 * 判据（与 factory-inner 的硬拒绝对齐，宁可少提也不提错的）：
 *   - 依赖都得在块之前就已经绑定（块内声明的不算依赖）
 *   - 块内声明但块外还要用的名字 ≤ maxReturns 个（多了说明这块切不干净）
 *   - 块里不许有 return/break/continue/throw：搬进新函数会改控制流，工具不猜
 *   - 块行数 ≥ minBlockLines 才值得提
 */
export function planInnerCuts(abs, { minFnLines = 150, minBlockLines = 50, maxEnv = 90, maxReturns = 3 } = {}) {
  let raw;
  try { raw = fs.readFileSync(abs, 'utf8'); } catch { return { proposals: [], skipped: [] }; }
  let ast;
  try { ast = acorn.parse(raw, { ecmaVersion: 'latest', sourceType: 'module', ranges: true, allowAwaitOutsideFunction: true, allowHashBang: true }); } catch { return { proposals: [], skipped: [] }; }
  const lineOf = (pos) => raw.slice(0, pos).split('\n').length;
  const out = [];
  const skipped = [];
  const MODULE_NAMES = new Set();
  for (const st of ast.body) {
    if (st.type === 'ImportDeclaration') for (const sp of st.specifiers) MODULE_NAMES.add(sp.local.name);
    if (st.type === 'FunctionDeclaration' && st.id) MODULE_NAMES.add(st.id.name);
    if (st.type === 'ClassDeclaration' && st.id) MODULE_NAMES.add(st.id.name);
    if (st.type === 'VariableDeclaration') for (const d of st.declarations) { const b = new Set(); collectBoundNames(d.id, b); for (const x of b) MODULE_NAMES.add(x); }
    if ((st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration) {
      const d = st.declaration;
      if (d.id && d.id.name) MODULE_NAMES.add(d.id.name);
      if (d.type === 'VariableDeclaration') for (const v of d.declarations) { const b = new Set(); collectBoundNames(v.id, b); for (const x of b) MODULE_NAMES.add(x); }
    }
  }
  const fnNodes = [];
  // 模块顶层读到的名字（含 export 出去再被别人用的），与刀同一口径算作「区间外读取」
  const MODULE_READS = new Set();
  for (const st of ast.body) for (const n of readNames(st)) MODULE_READS.add(n);
  walk(ast, (n) => {
    if ((n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression') && n.body && n.body.type === 'BlockStatement') fnNodes.push(n);
  });
  for (const fn of fnNodes) {
    const name = fn.id ? fn.id.name : '<anonymous>';
    const fnLines = lineOf(fn.end) - lineOf(fn.start) + 1;
    if (fnLines < minFnLines) continue;
    const stmts = fn.body.body.map((st) => {
      const bound = new Set();
      const writes = new Set();
      let flow = false;
      const visitNode = (n, inFn) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { for (const x of n) visitNode(x, inFn); return; }
        if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier') writes.add(n.left.name);
        if (n.type === 'UpdateExpression' && n.argument.type === 'Identifier') writes.add(n.argument.name);
        if (n.type === 'VariableDeclarator') { const b = new Set(); collectBoundNames(n.id, b); for (const x of b) bound.add(x); }
        if ((n.type === 'FunctionDeclaration') && n.id) bound.add(n.id.name);
        if (n.type === 'ClassDeclaration' && n.id) bound.add(n.id.name);
        if (n.type === 'CatchClause' && n.param) { const b = new Set(); collectBoundNames(n.param, b); for (const x of b) bound.add(x); }
        if ((n.type === 'ReturnStatement' || n.type === 'BreakStatement' || n.type === 'ContinueStatement' || n.type === 'ThrowStatement') && !inFn) flow = true;
        const isFn = n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
        if (isFn && n.params) for (const p of n.params) { const b = new Set(); collectBoundNames(p, b); for (const x of b) bound.add(x); }
        for (const k of Object.keys(n)) {
          if (k === 'start' || k === 'end' || k === 'range' || k === 'loc') continue;
          const v = n[k];
          if (v && typeof v === 'object') visitNode(v, inFn || isFn);
        }
      };
      visitNode(st, false);
      return { node: st, startLine: lineOf(st.start), endLine: lineOf(st.end), lines: lineOf(st.end) - lineOf(st.start) + 1, bound, writes, reads: readNames(st), flow };
    });
    const paramNames = new Set();
    for (const p of fn.params) { const b = new Set(); collectBoundNames(p, b); for (const x of b) paramNames.add(x); }
    const boundBefore = [];
    let acc = new Set(paramNames);
    for (const s of stmts) { boundBefore.push(new Set(acc)); for (const x of s.bound) acc.add(x); }
    // 块外读取集合：块之后（以及块之外任意位置）读到的名字
    const allStmtReadsAfter = (j) => {
      const r = new Set();
      for (let k = j + 1; k < stmts.length; k++) for (const x of stmts[k].reads) r.add(x);
      return r;
    };
    let best = null;
    for (let i = 0; i < stmts.length; i++) {
      const reads = new Set();
      const boundIn = new Set();
      const writesIn = new Set();
      let flow = false;
      for (let j = i; j < stmts.length; j++) {
        const s = stmts[j];
        // 行数按「区间跨度」算，跟刀切走的行数一致（语句之间还有空行和注释，累加语句行会少算）
        const lines = s.endLine - stmts[i].startLine + 1;
        flow = flow || s.flow;
        for (const x of s.bound) boundIn.add(x);
        for (const x of s.writes) writesIn.add(x);
        for (const x of s.reads) reads.add(x);
        if (lines > 260) break;
        if (flow) break;
        if (lines < minBlockLines) continue;
        // 模块级名字（import / 顶层 const / 顶层函数）在任何函数被调用时都已就绪，算可用
        const avail = (x) => boundBefore[i].has(x) || MODULE_NAMES.has(x) || GLOBALS.has(x);
        const env = [...reads].filter((x) => !boundIn.has(x) && boundBefore[i].has(x));
        const unknown = [...reads].filter((x) => !boundIn.has(x) && !avail(x));
        // 与刀的同一道闸：块里给块外声明的名字赋值 → 搬走就变成写局部变量
        const dirty = [...writesIn].filter((x) => !boundIn.has(x));
        const after = allStmtReadsAfter(j);
        const before = new Set();
        for (let k = 0; k < i; k++) for (const x of stmts[k].reads) before.add(x);
        // 区间外（函数内前/后 + 模块顶层）读到的块内名字，都必须 --returns 带回
        const escaping = [...boundIn].filter((x) => after.has(x) || before.has(x) || MODULE_READS.has(x));
        if (unknown.length || dirty.length || env.length > maxEnv || escaping.length > maxReturns) continue;
        const candidate = { fn: name, fnLines, startLine: stmts[i].startLine, endLine: s.endLine, lines, env: env.length + [...reads].filter((x) => !boundIn.has(x) && !boundBefore[i].has(x)).length, innerEnv: env.length, returns: escaping };
        if (!best || candidate.lines > best.lines) best = candidate;
      }
    }
    if (best) {
      const rel = path.relative(process.cwd(), abs).replace(/\\/g, '/');
      const suffix = best.returns.length ? best.returns.join(',') : 'block';
      const modName = `${(fn.id ? fn.id.name : 'fn').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}-${suffix.split(',')[0].replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}.mjs`;
      const cmd = `node scripts/factory-inner.mjs --file ${rel} --in ${best.fn} --range L${best.startLine}-L${best.endLine}`
        + ` --name build${best.fn.charAt(0).toUpperCase()}${best.fn.slice(1)}Part`
        + (best.returns.length ? ` --returns ${best.returns.join(',')}` : '')
        + ` --to ${modName}`;
      out.push({ ...best, command: cmd, modName });
    } else {
      skipped.push({ fn: name, fnLines, reason: '没有可以整块搬的区间：块里含 return/break/continue，或依赖要到块之后才声明 —— 这种只能人重构' });
    }
  }
  return { proposals: out.sort((a, b) => b.lines - a.lines).slice(0, 3), skipped };
}

/**
 * 从 file-cap-gate 的失败输出里抠出超线文件清单。
 * 格式来源有两个，别只认一个：
 *   `  · <路径> <行数> 行 > 上限 <上限>（...）`   「快到线了」提醒段
 *   `  ✗ <路径> <行数> 行 > 上限 <上限>（...）`   「必须处理」段（真正判红的那些）
 * 原来只认 `·`，于是真红了反而抠不出文件——报警里写着「有文件超线」，清单却是空的。
 * 抠不出来就返回空数组——调用方必须把「红但没抠到文件」也当红报，不许静默当绿。
 */
export function parseCapFailures(text) {
  const out = [];
  const re = /^\s*[·✗*]\s+(\S+)\s+(\d+)\s*行\s*>\s*上限\s*(\d+)/gm;
  let m;
  while ((m = re.exec(text))) out.push({ file: m[1], lines: Number(m[2]), cap: Number(m[3]), over: Number(m[2]) - Number(m[3]) });
  return out;
}

/**
 * 给巡逻报警拼"切点方案"段落：报警不能只说"超线了"，还要说"从哪切"，
 * 否则人还得再花二十分钟扫一遍——那正是这件事要消灭的人力。
 */
export function renderPlanSection(plans) {
  if (!plans.length) return ['## 切点方案', '', '_没有文件可以被工厂识别（可能不是声明型文件，需人工定族）。_', ''];
  const out = ['## 切点方案（`node scripts/factory-scan.mjs <文件>` 的真实输出）', ''];
  for (const p of plans) {
    out.push(`### ${p.file}  ${p.lines}/${p.cap}（超 ${p.over} 行）`, '', '```', p.report.trim(), '```', '');
    if (p.suggest) {
      out.push(`可执行：\`node scripts/factory-cut.mjs --file ${p.file} --name ${p.suggest} --apply\`（先去掉 --apply 预演）`, '');
    }
  }
  return out;
}
 /**
 * 全仓找「按源码文本断言这个符号」的地方。
 * 为什么必须有这一步：这个仓库的回归是字符串匹配式的（`bridge.includes('function xxx(')`），
 * 代码一搬，断言就假红——test-learn-nudge 与 regression-check 都踩过，且前者红了半个月没人发现。
 * 判据：文件里出现该符号名的字符串字面量，并且该文件读了目标文件的源码（路径字符串或 read(...) 变量）。
 */
export function findTextAssertions(symbol, files, ROOT, hint = null) {
  const hits = [];
  const symRe = new RegExp(`['"\`][^'"\`\\n]*\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[^'"\`\\n]*['"\`]`);
  const hintBase = hint ? path.basename(hint) : null;
  // 判据：文件读过目标文件（路径字符串命中）+ 符号名以字符串字面量形式出现在该文件里。
  // 为什么不加「必须在同一行附近」：本仓的断言最常见形态是长 markers 数组，
  // 路径写在数组上方，符号分散在几十行里——按行就近判会大面积漏报（mergeShortBubbles 就漏过）。
  // 误报风险由调用方处理：扫的候选集要排除工厂自身的测试文件（它们必然同时提到路径和名字）。
  for (const abs of files) {
    let src;
    try { src = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (!symRe.test(src)) continue;
    if (hint && !(src.includes(hint) || src.includes(hintBase))) continue;
    const lines = src.split(/\r?\n/);
    const where = [];
    lines.forEach((l, i) => { if (symRe.test(l)) where.push({ line: i + 1, text: l.trim().slice(0, 140) }); });
    hits.push({ file: path.relative(ROOT, abs).replace(/\\/g, '/'), where });
  }
  return hits;
}