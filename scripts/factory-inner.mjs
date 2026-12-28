#!/usr/bin/env node
/**
 * 切刀工厂 · 第三把刀：切「巨型函数的内部段落」（2026-12-18）。
 *
 * 前两把刀都要求「块在文件顶层」：第一把搬顶层声明，第二把搬顶层步骤块。
 * 但真正超标最难啃的是第三种形态——一个函数自己就 700 行：
 *   audit-bridge-harness.mjs 的 bridgeHarness（L421-L1162，742 行，其中 context 字面量独占 308 行）
 *   dsh-guard / restart-dsh-when-idle / watchlist 也都是这种。
 * 把它们按顶层切，只是把一个大文件换成两个大文件，复杂度一点没降。
 *
 * 这把刀的切法：把函数体内一段连续语句搬进新模块，导出一个纯函数，
 * 该段在函数里声明的东西通过返回值带回，用到的外部名字通过 env 传进去。
 *
 *   export function buildHarnessContext(env) {
 *     const { config, fs, path, ... } = env;
 *     const context = vm.createContext({ ... 原块逐字 ... });
 *     return { context };
 *   }
 *   主文件：const { context } = buildHarnessContext({ config, fs, path, ... });
 *
 * 硬约束（每条都对应一种「不会报错、只会行为悄悄变」的事）：
 *   1. 区间必须与函数体语句边界严格对齐；跨出去或切半句都拒。
 *   2. 区间内声明的名字，只要在区间外还被读 → 必须列进 --returns，否则拒。
 *   3. 区间内给「区间外声明的名字」赋值（`x = 1` / `x++`）→ 拒（写回语义要人定义，工具不猜）。
 *   4. 区间用到的名字必须在区间之前就已经绑定；只在区间之后才声明的 → 拒（调用时会 TDZ / undefined）。
 *   5. 认不出的名字（不在本文件任何声明里、也不是全局）→ 拒，不做「大概是全局吧」的放行。
 *
 * 与第二把刀的区别：块原文逐字搬运、缩进不变（块本来就在函数里缩了 2 格），
 * 所以「与 HEAD 同区间逐行对拍」是**零差异**，翻车空间比前两把更小。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import { scanFile, walk, collectBoundNames, readNames } from './factory-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GLOBALS = new Set(['console', 'process', 'require', 'module', 'exports', 'globalThis', 'Buffer', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Promise', 'JSON', 'Math', 'Date', 'Object', 'Array', 'String', 'Number', 'Boolean', 'RegExp', 'Error', 'TypeError', 'RangeError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'structuredClone', 'fetch', 'AbortController', 'queueMicrotask', 'undefined', 'NaN', 'Infinity', 'Intl', 'BigInt', 'Proxy', 'Reflect', 'decodeURIComponent', 'encodeURIComponent', 'atob', 'btoa', 'performance', 'crypto', 'setImmediate', 'clearImmediate', 'AbortSignal', 'Event', 'EventTarget', 'MessageChannel', 'MessagePort', 'Blob', 'File', 'FormData', 'Headers', 'Request', 'Response', 'DOMException', 'ReadableStream', 'WritableStream', 'TransformStream', 'BroadcastChannel', 'WebSocket', 'navigator']);

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const has = (k) => argv.includes(k);

const file = opt('--file');
const fnName = opt('--in');
const range = opt('--range');
const name = opt('--name');
const apply = has('--apply');
if (!file || !fnName || !range || !name) {
  console.error('用法：node scripts/factory-inner.mjs --file <源文件> --in <函数名> --range L1-L2 --name <buildXxx> [--returns a,b] [--to 模块名] [--verify-cmd "cmd"] [--apply] [--skip-verify]');
  process.exit(2);
}
if (process.env.FACTORY_CUT_DEPTH) { console.error('✗ 检测到递归调用（FACTORY_CUT_DEPTH 已置位），拒绝执行'); process.exit(1); }

const m = range.match(/^L?(\d+)\s*-\s*L?(\d+)$/);
if (!m) { console.error('✗ --range 格式应为 L774-L1081'); process.exit(2); }
const L1 = Number(m[1]);
const L2 = Number(m[2]);
const returns = (opt('--returns') || '').split(',').map((s) => s.trim()).filter(Boolean);

const srcAbs = path.resolve(ROOT, file);
const sc = scanFile(srcAbs);
if (sc.error) { console.error(`✗ ${sc.error}`); process.exit(1); }
const lines = sc.linesArr;
const eol = sc.eol;
const lineOf = (pos) => sc.raw.slice(0, pos).split('\n').length;
const say = (s) => console.log(s);

// ── 1. 找函数 + 对齐语句边界 ──────────────────────────────
const ast = acorn.parse(sc.raw, { ecmaVersion: 'latest', sourceType: 'module', ranges: true, allowAwaitOutsideFunction: true, allowHashBang: true });
const findFn = (n) => {
  if (!n || typeof n !== 'object') return null;
  if ((n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression') && n.id && n.id.name === fnName) return n;
  for (const k of Object.keys(n)) {
    if (k === 'loc' || k === 'start' || k === 'end') continue;
    const v = n[k];
    if (Array.isArray(v)) { for (const c of v) { const r = findFn(c); if (r) return r; } }
    else if (v && typeof v === 'object' && typeof v.type === 'string') { const r = findFn(v); if (r) return r; }
  }
  return null;
};
const fn = findFn(ast);
if (!fn) { console.error(`✗ 文件里没有名为 ${fnName} 的函数`); process.exit(1); }
const fnStart = lineOf(fn.start);
const fnEnd = lineOf(fn.end);
if (L1 < fnStart || L2 > fnEnd) {
  console.error(`✗ 区间 L${L1}-L${L2} 不在 ${fnName}（L${fnStart}-L${fnEnd}）体内`);
  process.exit(1);
}
const body = fn.body.body;
const stmts = body.map((st) => ({ node: st, startLine: lineOf(st.start), endLine: lineOf(st.end) }));
const cross = stmts.filter((s) => (s.startLine < L1 && s.endLine >= L1) || (s.startLine <= L2 && s.endLine > L2) || (s.startLine < L1 && s.endLine > L2));
if (cross.length) {
  console.error(`✗ 区间切断了函数体内的语句：${cross.map((s) => `${s.node.type}(L${s.startLine}-L${s.endLine})`).join(', ')}；请对齐到语句边界`);
  process.exit(1);
}
const inside = stmts.filter((s) => s.startLine >= L1 && s.endLine <= L2);
if (!inside.length) { console.error('✗ 区间内没有完整语句'); process.exit(1); }

// ── 2. 区间内绑定 / 读取 ──────────────────────────────────
const boundInRange = new Set();
const assignedOuter = [];
for (const s of inside) {
  walk(s.node, (n) => {
    if (n.type === 'FunctionDeclaration' && n.id) boundInRange.add(n.id.name);
    if (n.type === 'FunctionExpression' && n.id) boundInRange.add(n.id.name);
    if (n.type === 'VariableDeclarator') { const b = new Set(); collectBoundNames(n.id, b); for (const x of b) boundInRange.add(x); }
    if (n.type === 'ClassDeclaration' && n.id) boundInRange.add(n.id.name);
    if (n.type === 'CatchClause' && n.param) { const b = new Set(); collectBoundNames(n.param, b); for (const x of b) boundInRange.add(x); }
    if ((n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression')) {
      for (const p of n.params) { const b = new Set(); collectBoundNames(p, b); for (const x of b) boundInRange.add(x); }
    }
    if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier') assignedOuter.push(n.left.name);
    if (n.type === 'UpdateExpression' && n.argument.type === 'Identifier') assignedOuter.push(n.argument.name);
  });
}
const refsInRange = new Set();
for (const s of inside) for (const n of readNames(s.node)) refsInRange.add(n);
const deps = [...refsInRange].filter((n) => !boundInRange.has(n)).sort();
const assignBad = [...new Set(assignedOuter)].filter((n) => !boundInRange.has(n));
if (assignBad.length) {
  console.error(`✗ 区间里给区间外声明的名字赋值（${assignBad.join(', ')}）：搬进新函数会变成写局部变量，写回语义要人定，工具不猜`);
  process.exit(1);
}

// ── 3. 依赖必须在区间之前就存在 ───────────────────────────
// 绑定位置表：模块顶层（含 import）与函数体内每条语句的起始行
const boundAt = new Map(); // name -> 最早绑定行
const mark = (n, line) => { if (!boundAt.has(n) || boundAt.get(n) > line) boundAt.set(n, line); };
for (const st of ast.body) {
  const at = lineOf(st.start);
  if (st.type === 'ImportDeclaration') { for (const sp of st.specifiers) mark(sp.local.name, at); continue; }
  const decl = st.type === 'ExportNamedDeclaration' && st.declaration ? st.declaration : st;
  // 只看顶层语句自己声明的名字，绝不能 walk 进去——walk 会钻进函数体，
  // 把函数里的局部变量记成「在函数开头那一行就绑定了」，于是「依赖在后面才声明」
  // 这条判据对函数内一律失效（实测 mmm 被记成 L2，L7 的块就漏过了）。
  if (decl.type === 'FunctionDeclaration' && decl.id) { mark(decl.id.name, at); continue; }
  if (decl.type === 'ClassDeclaration' && decl.id) { mark(decl.id.name, at); continue; }
  if (decl.type === 'VariableDeclaration') {
    for (const d of decl.declarations) { const b = new Set(); collectBoundNames(d.id, b); for (const x of b) mark(x, at); }
  }
}
for (const p of fn.params) { const b = new Set(); collectBoundNames(p, b); for (const x of b) mark(x, fnStart); }
// 函数体内：只看「这条语句自己会绑定的名字」，遇到嵌套函数就停——嵌套函数里的局部变量
// 在外面根本读不到，把它记成「这条语句那一行就绑定了」只会让晚声明判据失效。
const markDeclsNoFn = (node, line) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) markDeclsNoFn(x, line); return; }
  if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
    if (node.type === 'FunctionDeclaration' && node.id) mark(node.id.name, line);
    return;
  }
  if (node.type === 'VariableDeclarator') { const b = new Set(); collectBoundNames(node.id, b); for (const x of b) mark(x, line); }
  if (node.type === 'ClassDeclaration' && node.id) mark(node.id.name, line);
  for (const k of Object.keys(node)) {
    if (k === 'start' || k === 'end' || k === 'range' || k === 'loc') continue;
    const v = node[k];
    if (v && typeof v === 'object') markDeclsNoFn(v, line);
  }
};
for (const s of stmts) markDeclsNoFn(s.node, s.startLine);
const late = deps.filter((n) => boundAt.has(n) && boundAt.get(n) > L1);
const unknown = deps.filter((n) => !boundAt.has(n) && !GLOBALS.has(n));
if (late.length) {
  console.error(`✗ 依赖在区间之后才声明（${late.map((n) => `${n}@L${boundAt.get(n)}`).join(', ')}）：调用时会 TDZ / undefined，先把声明挪上来`);
  process.exit(1);
}
if (unknown.length) {
  console.error(`✗ 有 ${unknown.length} 个名字来源不明（${unknown.join(', ')}）：不在任何声明里也不是全局，工具不猜`);
  process.exit(1);
}
const envNames = deps.filter((n) => boundAt.has(n));

// ── 4. 区间声明的名字：去哪了 ─────────────────────────────
const usedOutside = new Set();
const outsideStmts = [];
for (const st of ast.body) outsideStmts.push(st);
for (const s of stmts) if (!inside.includes(s)) outsideStmts.push(s.node);
for (const s of [fn]) { void s; }
for (const st of outsideStmts) for (const n of readNames(st)) usedOutside.add(n);
// 函数自身的返回值/尾调用也算「区间外读取」
const tailStmts = stmts.filter((s) => s.startLine > L2).map((s) => s.node);
for (const st of tailStmts) for (const n of readNames(st)) usedOutside.add(n);
const escaping = [...boundInRange].filter((n) => usedOutside.has(n));
const missingReturns = escaping.filter((n) => !returns.includes(n));
if (missingReturns.length) {
  console.error(`✗ 区间声明的名字在区间外还被用，但没列进 --returns：${missingReturns.join(', ')}`);
  process.exit(1);
}
if (returns.some((n) => !boundInRange.has(n))) {
  console.error(`✗ --returns 里有区间没声明的名字：${returns.filter((n) => !boundInRange.has(n)).join(', ')}`);
  process.exit(1);
}

// ── 5. 生成 ───────────────────────────────────────────────
const hasAwait = (() => {
  let found = false;
  const rec = (n, inFn) => {
    if (!n || typeof n !== 'object' || found) return;
    if (Array.isArray(n)) { for (const x of n) rec(x, inFn); return; }
    if (n.type === 'AwaitExpression' && !inFn) { found = true; return; }
    const isFn = n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
    for (const k of Object.keys(n)) {
      if (k === 'start' || k === 'end' || k === 'range' || k === 'loc') continue;
      const v = n[k];
      if (v && typeof v === 'object') rec(v, isFn || inFn);
    }
  };
  for (const s of inside) rec(s.node, false);
  return found;
})();

const segText = lines.slice(L1 - 1, L2).join(eol);
// 依赖可能上百个（harness 的桩世界就是这样），一行铺开会变成两三千字符的巨行，
// 所以按 8 个一行折开——不改变语义，只让 diff 能看、lint 不炸。
const wrapNames = (arr, per = 8, indent = '  ') => {
  if (!arr.length) return [];
  const out = [];
  for (let i = 0; i < arr.length; i += per) out.push(indent + arr.slice(i, i + per).join(', ') + (i + per < arr.length ? ',' : ''));
  return out;
};
const destructure = envNames.length ? ['  const {', ...wrapNames(envNames, 8, '    '), '  } = env;'] : [];
const returnStmt = returns.length === 1 ? `  return ${returns[0]};` : returns.length ? `  return { ${returns.join(', ')} };` : '';
const srcBase = path.basename(srcAbs, path.extname(srcAbs));
const ext = path.extname(srcAbs);
const toName = opt('--to') || `${srcBase}-${name.replace(/^build/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase() || 'inner'}${ext}`;
const toAbs = path.resolve(path.dirname(srcAbs), toName);

const newFileText = [
  '/**',
  ` * 从 ${srcBase}${ext} 的 ${fnName} 里切出的段落（L${L1}-L${L2}，${L2 - L1 + 1} 行）。`,
  ' * 由 scripts/factory-inner.mjs 生成：块原文逐字搬运（函数体内缩进保持 2 格不变），',
  ' * 依赖全部经 env 传入，本模块不 import 任何东西，保证只有一份来源。',
  ' */',
  `export ${hasAwait ? 'async ' : ''}function ${name}(env) {`,
  ...(destructure.length ? [...destructure, ''] : []),
  segText,
  ...(returnStmt ? ['', returnStmt] : []),
  '}',
  '',
].join(eol);

const callHead = `${hasAwait ? 'await ' : ''}${name}(`;
const callArgs = envNames.length ? ['{', ...wrapNames(envNames, 8, '  '), '}'] : ['{}'];
const assignTo = returns.length ? (returns.length === 1 ? `${returns[0]} = ` : `{ ${returns.join(', ')} } = `) : '';
const callStmt = returns.length || envNames.length
  ? [`const ${assignTo}${callHead}`, ...callArgs.map((l, i) => (i === callArgs.length - 1 ? l + ');' : l))].join(eol)
  : `${callHead});`;

say(`■ 搬 ${path.basename(srcAbs)} 的 ${fnName} 内 L${L1}-L${L2}（${inside.length} 条语句，${L2 - L1 + 1} 行）→ ${toName}`);
say(`  env 依赖 ${envNames.length} 个：${envNames.join(', ') || '(无)'}`);
say(`  带回：${returns.join(', ') || '(无)'}${hasAwait ? '；块内有 await → async' : ''}`);
say(`  主文件 ${sc.lines} 行 → 约 ${sc.lines - (L2 - L1 + 1) + 2} 行`);

say('\n── 新模块（前 10 行）──');
say(newFileText.split(eol).slice(0, 10).join('\n'));
say(`\n── 主文件改动 ──\n  删 L${L1}-L${L2}（${L2 - L1 + 1} 行）\n  原位置插：${callStmt}`);

const verifyCmd = opt('--verify-cmd');
const shellRun = (cmd) => spawnSync(cmd, { cwd: ROOT, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, FACTORY_CUT_DEPTH: '1' } });
let baseRun = null;
if (apply && verifyCmd) {
  baseRun = shellRun(verifyCmd);
  say(`  基线：${verifyCmd} → exit ${baseRun.status}，输出 ${((baseRun.stdout || '') + (baseRun.stderr || '')).length} 字符`);
}

if (!apply) { say('\n（预演，未写盘。确认无误加 --apply）'); process.exit(0); }

// ── 6. 写盘 + 关 ─────────────────────────────────────────
const bakMain = sc.raw;
const existed = fs.existsSync(toAbs);
const head = lines.slice(0, L1 - 1).join(eol);
const tail = lines.slice(L2).join(eol);
// import 插在文件头部 import 区之后（新函数的调用发生在函数体内，不受 TDZ 影响）
let insertAt = 0;
for (const imp of sc.importStatements) {
  const pos = head.indexOf(imp.text);
  if (pos >= 0) insertAt = Math.max(insertAt, pos + imp.text.length);
}
if (!insertAt && head.startsWith('#!')) insertAt = head.indexOf(String.fromCharCode(10)) + 1;
const beforeLink = head.slice(0, insertAt);
const afterLink = head.slice(insertAt);
const sep = beforeLink === '' || beforeLink.endsWith(eol) ? '' : eol;
const headWithImport = beforeLink + sep + `import { ${name} } from './${toName}';` + eol + afterLink;
const mainText = (headWithImport + eol + callStmt + eol + tail).replace(new RegExp(`(${eol === '\r\n' ? '\\r\\n' : '\\n'}){3,}`, 'g'), `${eol}${eol}`);

fs.writeFileSync(toAbs, newFileText, 'utf8');
fs.writeFileSync(srcAbs, mainText, 'utf8');
say('\n✓ 已写盘');

const gate = [];
const rollback = (why) => {
  fs.writeFileSync(srcAbs, bakMain, 'utf8');
  if (!existed) fs.rmSync(toAbs, { force: true });
  console.error(`\n✗ ${why}，已回滚两处文件。`);
};

try {
  const syn1 = spawnSync(process.execPath, ['--check', path.relative(ROOT, toAbs)], { cwd: ROOT, encoding: 'utf8' });
  gate.push({ name: '语法（新模块）', ok: syn1.status === 0, out: (syn1.stderr || '').trim().slice(0, 300) });
  const syn2 = spawnSync(process.execPath, ['--check', path.relative(ROOT, srcAbs)], { cwd: ROOT, encoding: 'utf8' });
  gate.push({ name: '语法（主文件）', ok: syn2.status === 0, out: (syn2.stderr || '').trim().slice(0, 300) });

  // 逐行对拍的对象是「写盘前的工作区原文」而不是 HEAD：
  // HEAD 可能落后（同一文件上还有未提交的上一刀，import 插到顶部会让行号整体偏移，
  // 于是拿 HEAD 的同区间去比会报一个假的不一致）。对拍要证明的是「搬走的块逐字没变」，
  // 参照物就该是刚刚搬走的那份文本。
  const oldLines = bakMain.split(/\r?\n/).slice(L1 - 1, L2);
  {
    const nl = fs.readFileSync(toAbs, 'utf8').split(/\r?\n/);
    const fnIdx = nl.findIndex((l) => new RegExp(`export (async )?function ${name}\\b`).test(l));
    // 跳过多行解构（`const {` … `} = env;` 与空行），从块的第一行开始对拍
    let startIdx = fnIdx + 1;
    if (/^\s*const \{$/.test(nl[startIdx] || '')) {
      while (startIdx < nl.length && !/^\s*\} = env;$/.test(nl[startIdx])) startIdx++;
      startIdx++;
    }
    while (startIdx < nl.length && nl[startIdx].trim() === '') startIdx++;
    // 按长度取而不是找 `  return`：块里可能嵌着带缩进的源码模板字符串（harness 的 source 替换就是这样），
    // 模板里 `  return ...` 会让「找 return 行」把块截断成 29 行，报一个假的不一致。
    const blockLines = nl.slice(startIdx, startIdx + oldLines.length);
    const norm = (arr) => arr.map((l) => l.replace(/\s+$/, '').replace(/^\n/, '')).filter((l) => l !== '').join('\n');
    const same = norm(oldLines) === norm(blockLines);
    gate.push({ name: '与切前原文同区间逐行对拍', ok: same, out: same ? `逐字一致（${oldLines.length} 行，缩进不变）` : `不一致：旧 ${oldLines.length} 行 / 新 ${blockLines.length} 行` });
  }

  if (verifyCmd && baseRun) {
    const after = shellRun(verifyCmd);
    const outBase = `${baseRun.stdout || ''}${baseRun.stderr || ''}`;
    const outAfter = `${after.stdout || ''}${after.stderr || ''}`;
    const badWord = /(is not defined|ReferenceError|TypeError|Cannot read propert|before initialization)/.test(outAfter);
    const sameCode = after.status === baseRun.status;
    const notCollapsed = outAfter.length >= outBase.length * 0.8;
    gate.push({
      name: `功能校验 ${verifyCmd}`,
      ok: sameCode && !badWord && notCollapsed,
      out: `exit ${baseRun.status}→${after.status} / 输出 ${outBase.length}→${outAfter.length} 字符${badWord ? ' / 含未定义或类型错误' : ''}`,
    });
  }

  const red = gate.filter((g) => !g.ok);
  say('\n── 验证 ──');
  for (const g of gate) say(`  ${g.ok ? '✓' : '✗'} ${g.name}${g.out ? '：' + g.out : ''}`);
  if (red.length) { rollback(`有 ${red.length} 关没过`); process.exit(1); }
  say('\n✓ 全过。');
} catch (err) {
  rollback(`验证过程自己崩了（${err && err.message}）`);
  process.exit(1);
}