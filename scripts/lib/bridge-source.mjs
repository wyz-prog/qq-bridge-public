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

export { readBridgeSource as bridgeSource };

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