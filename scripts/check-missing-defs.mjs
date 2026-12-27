// 静态自检：找出「被调用、却没定义」的内部函数。
//
// 为什么需要这个：2026-10-31 晚，`speakInLobby` 里调了 `waitTurnOrCancel`，
// 但函数定义在一次编辑里被整段替换掉了。`node --check` 只查语法，不查未定义引用，
// 于是桥接照常启动、界面照常能点 —— 一点「让他们聊会儿」，整场在第一句之前就抛
// `waitTurnOrCancel is not defined`，表现是「刚开就自己关了」，而且只有点下去才暴露。
//
// 做法：把源码里的注释/字符串粗剥掉，取所有 `标识符(` 形态的调用，去掉方法调用、
// 关键字、全局内置、import 进来的名字，剩下的必须能在文件里找到定义（function/const/let/var）。
// 有噪音就加到 IGNORE 里 —— 宁可白名单长一点，也别让它因为误报被关掉。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

// 关键字 + 全局内置 + 本项目从别处 import 的名字（不在本文件定义是正常的）
const IGNORE = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'typeof', 'await', 'new',
  'do', 'else', 'try', 'finally', 'throw', 'delete', 'void', 'in', 'of', 'instanceof',
  'constructor', 'super', 'import', 'require', 'yield', 'case', 'break', 'continue',
  'Promise', 'Number', 'String', 'Boolean', 'Object', 'Array', 'JSON', 'Math', 'Date',
  'Set', 'Map', 'WeakMap', 'WeakSet', 'Error', 'TypeError', 'RegExp', 'Buffer', 'Symbol',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'structuredClone',
  'console', 'fetch', 'URL', 'URLSearchParams', 'AbortController', 'TextDecoder', 'TextEncoder',
  'BigInt', 'Intl', 'process', 'globalThis', 'queueMicrotask', 'atob', 'btoa',
  // typed array 构造器 & 内建对象：出现在 `new XXX(...)` 里，不是内部函数
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'WeakRef', 'Proxy',
  // 关键词/语法片段被正则误当成标识符的
  'async', 'clear', 'delegated', 'support', 'unsupported',
  // 占位符字符串里的片段（`\u0000URL…`）
  'u0000URL'
]);

// 这些前缀是"工具名出现在字符串/日志里"，永远不会是本文件的函数定义。
const IGNORE_PREFIX = ['qq_', 'mcp__'];

/**
 * 剥注释。
 *
 * 这里刻意**不碰字符串**：上一版写了完整的词法扫描（连模板串插值都递归处理），
 * 结果在 2 万行的 bridge.js 上踩到一处未闭合的引号，整份文件被吞掉一半，
 * 于是报出 95 个"缺失函数"——全是假的，比漏报更糟。现在只按行/块剥注释：
 * 宁可让字符串里的 `foo(` 冒出来当噪音（中文日志里基本没有），也不冒险吞代码。
 */
function strip(code) {
  const out = [];
  let inBlock = false;
  for (const line of code.split('\n')) {
    const t = line.trimStart();
    if (inBlock) {
      if (t.includes('*/')) inBlock = false;
      out.push('');
      continue;
    }
    // 只有"行首正好是块注释"才算注释：避免把字符串/正则里的 `/*` 当成注释开头
    // （上一版用 /\/\*[\s\S]*?\*\//g 全局替换，就是被这种形态吞掉了 6000 行）。
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true;
      out.push('');
      continue;
    }
    if (t.startsWith('//') || t.startsWith('*')) { out.push(''); continue; }
    out.push(line);
  }
  return out.join('\n');
}

const files = process.argv.slice(2);
const targets = files.length ? files : ['src/bridge.js', 'src/outbound/outbound-guard.js'];

let problems = 0;
for (const rel of targets) {
  const abs = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
  const raw = fs.readFileSync(abs, 'utf8');
  const code = strip(raw);

  // 本文件里所有定义（函数声明 / 变量赋值 / 对象字面量里的同名属性 / import 的本地名）
  const defined = new Set();
  for (const m of code.matchAll(/(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) defined.add(m[1]);
  // 声明（含 `let sendResolve;` 这种先声明后赋值的，以及 `let a, b;` 多声明）
  for (const m of code.matchAll(/(?:const|let|var)\s+([^;=\n]+)(?=[;=])/g)) {
    for (const id of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) defined.add(id[0]);
  }
  for (const m of code.matchAll(/(?:const|let|var)\s+\{([^}]*)\}\s*=/g)) {
    for (const part of m[1].split(',')) {
      const nm = part.split(':').pop().trim().split(/\s+as\s+/).pop();
      if (/^[A-Za-z_$][\w$]*$/.test(nm)) defined.add(nm);
    }
  }
  for (const m of code.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:function|\()/g)) defined.add(m[1]);
  for (const m of code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) defined.add(m[1]);
  // import 进来的名字（含 `import { a as b }`）当然不在本文件定义
  for (const m of code.matchAll(/import\s+([^;]*?)\s+from\s/g)) {
    const spec = m[1];
    const def = spec.match(/^([A-Za-z_$][\w$]*)/);
    if (def) defined.add(def[1]);
    const named = spec.match(/\{([^}]*)\}/);
    if (named) {
      for (const part of named[1].split(',')) {
        const nm = part.trim().split(/\s+as\s+/).pop().trim();
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) defined.add(nm);
      }
    }
    if (/\*\s+as\s+([A-Za-z_$][\w$]*)/.test(spec)) defined.add(spec.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)[1]);
  }
  // 形参也是"已定义"：`function f({ personName })` 里的 personName 不是缺失。
  // 只收括号里出现的裸标识符，默认值里的表达式可能出现函数名 —— 少报比误报强。
  // 允许一层嵌套括号：`({random = Math.random} = {})` 里的 `Date.now()` 会把
  // `[^)]*` 截断，截断点之后的形参就漏了。
  for (const m of code.matchAll(/(?:function\s*[A-Za-z_$\w]*\s*|\(\s*[A-Za-z_$\w]*\s*)\(((?:[^()]|\([^()]*\))*)\)/g)) {
    for (const id of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) defined.add(id[0]);
  }
  // 箭头函数 / 回调的形参：`(resolveSend, rejectSend) => …`
  for (const m of code.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const id of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) defined.add(id[0]);
  }

  const missing = new Map();
  for (const m of code.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[2];
    if (IGNORE.has(name) || defined.has(name)) continue;
    if (IGNORE_PREFIX.some((p) => name.startsWith(p))) continue;
    if (!missing.has(name)) {
      const line = code.slice(0, m.index + m[0].length).split('\n').length;
      missing.set(name, line);
    }
  }
  if (missing.size) {
    problems += missing.size;
    console.log(`${rel}: ${missing.size} 个调用找不到定义`);
    for (const [name, line] of [...missing].sort((a, b) => a[1] - b[1])) {
      console.log(`  · ${name}  (首次出现在第 ${line} 行附近)`);
    }
  } else {
    console.log(`${rel}: 无缺失`);
  }
}

console.log(problems ? `\n共 ${problems} 处可疑，逐个确认后要么补定义、要么加进 IGNORE` : '\n全部通过');
process.exit(problems ? 1 : 0);
