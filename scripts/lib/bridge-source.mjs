// 统一源码定位器：拆分之后，代码可能已从 src/bridge.js 搬到 src/*.js。
// 断言「某实现存在 / 函数体长什么样」的测试应读 readBridgeSource()，
// 它把 bridge.js 与全部 src 模块按稳定顺序拼起来，代码搬到哪都找得到。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSrcFiles } from './src-files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'src');

let cache = null;

export function listSourceFiles() {
  return listSrcFiles(SRC)
    .sort((a, b) => {
      const an = path.basename(a), bn = path.basename(b);
      if (an === 'bridge.js') return -1;
      if (bn === 'bridge.js') return 1;
      const byName = an.localeCompare(bn);
      return byName !== 0 ? byName : a.localeCompare(b);
    });
}

// bridge.js 在前，其余模块按文件名排序；每个文件带一段分节注释，便于报错时看出在哪。
export function readBridgeSource() {
  if (cache !== null) return cache;
  const parts = [];
  for (const f of listSourceFiles()) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    parts.push(`\n// ══ ${rel} ══\n`, fs.readFileSync(f, 'utf8'));
  }
  cache = parts.join('');
  return cache;
}

// 只要 bridge.js 本体（少数测试就是要守「主文件里已搬空」）
export function readMainOnly() {
  return fs.readFileSync(path.join(SRC, 'bridge.js'), 'utf8');
}

// 接线校验专用：工厂调用现在落在 console-route-table.js（bridge.js 早已搬空）。
// 注意不能用 readBridgeSource() 拼全 src 再喂 acorn/espree 整文件 parse——十几个模块
// 各自重复 `import path from 'node:path'`，拼成一个文件后顶层重复声明直接 SyntaxError。
// 这里只返回「调用表」一个文件，可被整文件解析。
export function readRouteTable() {
  const sub = path.join(SRC, 'console-routes', 'console-route-table.js');
  const root = path.join(SRC, 'console-route-table.js');
  return fs.readFileSync(fs.existsSync(sub) ? sub : root, 'utf8');
}

// 2026-12-27：785 行派发壳被切成 17 段、按语义落到 console-route-dispatch-{static,admin,social,tail}.js，
// 调用表本身只剩 import + 派发循环。于是「某工厂有没有接上」这类静态断言不能再只读调用表。
// readRouteChain() 把调用表与四个派发模块按派发顺序拼起来，并剥掉每份的 import 行：
// 剥掉是必须的（各模块各自 import 同一批符号，拼起来会撞顶层声明），剥完仍是合法 ESM 主体，可喂 acorn。
// 派发链的文件顺序：调用表在前，四个 dispatch 模块按派发先后。单独导出给「逐个文件量体量」
// 这类断言用（审查建议 47a1796:18 收中：只量调用表 31 行会漏掉真正的胖文件）。
export const ROUTE_CHAIN_FILES = ['console-route-table.js',
  'console-route-dispatch-static.js', 'console-route-dispatch-admin.js',
  'console-route-dispatch-social.js', 'console-route-dispatch-tail.js'];

// fileNames 可传：只为让「缺文件就抛」这条有直测（不传就是真实派发链）。
export function readRouteChain(fileNames = ROUTE_CHAIN_FILES) {
  const dir = path.join(SRC, 'console-routes');
  const order = fileNames;
  const files = order.map((f) => path.join(dir, f));
  // 缺文件直接抛：静默少拼一个模块会让「接线断言」变成假绿（那正是它要防的事）。
  const missing = files.filter((f) => !fs.existsSync(f));
  if (missing.length) {
    throw new Error(`readRouteChain 缺文件：${missing.map((f) => path.relative(ROOT, f)).join(', ')}`);
  }
  const stripImports = (code) => code.split('\n')
    .filter((line) => !/^\s*import\s/.test(line) && !/^\s*\}\s*from\s+['"]/.test(line))
    .join('\n');
  return files.map((f) => stripImports(fs.readFileSync(f, 'utf8'))).join('\n');
}

export { readBridgeSource as bridgeSource };

// 「这行是不是在 import 主文件 src/bridge.js」——单源判据，别各处各写一份。
// 2026-12-27：arch-gate 与 test-batch-156/157/158 原来各写一条，四条口径还各不相同
// （宽前缀会把 her-inject-bridge.js 误判成主文件；窄前缀又漏 '../src/bridge.js'）。
// 口径：四种写法全覆盖（from / require() / 动态 import() / 裸 import），
// 且要求路径最后一段**就是** bridge.js（前缀必须是 ./ 或 ../ 或任意目录 + 斜杠）。
//
// 2026-12-27 收审查建议（2fbd1c5:241）：裸 import 那支原来是 `import\s+`，要求后面至少有
// 一个空白；但 `import'./bridge.js'`（引号紧跟 import、无空格）是合法的 ESM 写法，会漏判。
// 改成 `import\s*` 后两种写法都认。`from\s+` 这支刻意保留空白要求：`from` 前面必须断开
// （典型是 `import { x } from './y.js'`），放宽成 `\s*` 只会让它更容易命中标识符尾巴上的字符。
export const RE_IMPORTS_BRIDGE_MAIN =
  /(?:from\s+|require\s*\(\s*|import\s*\(\s*|import\s*)['"](?:[^'"]*\/)?bridge\.js['"]/;

export function importsBridgeMain(line) {
  return RE_IMPORTS_BRIDGE_MAIN.test(String(line || ''));
}

// 从任意一段源码里抠出「function 名(...) { ... }」的完整函数体（含大括号配对）
export function cutFunction(src, name, kind = 'any') {
  const pats = kind === 'arrow'
    ? [new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?\\(`)]
    : [new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`), new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?\\(`)];
  for (const re of pats) {
    const call = re.exec(src);
    if (!call) continue;
    let i = src.indexOf('{', call.index + call[0].length);
    if (i < 0) continue;
    let depth = 0;
    let end = -1;
    for (let j = i; j < src.length; j += 1) {
      const c = src[j];
      if (c === '{') depth += 1;
      else if (c === '}') { depth -= 1; if (depth === 0) { end = j + 1; break; } }
    }
    if (end < 0) continue;
    return src.slice(call.index, end);
  }
  return null;
}