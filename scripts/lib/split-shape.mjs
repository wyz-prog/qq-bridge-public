// 拆分形态统计：只扫 src/bridge-*.js（排除 -lib.js 这类同名无关模块），
// 统计某个函数名的「总声明数 / 懒装配薄包装数 / 分布」，供 test-batch-14x 系列断言用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');

export function countFnDecls(fnName) {
  const files = fs.readdirSync(SRC)
    .filter((f) => f.startsWith('bridge-') && f.endsWith('.js') && !/-lib\.js$/.test(f));
  let total = 0;
  let thin = 0;
  const where = [];
  for (const f of files) {
    const s = fs.readFileSync(path.join(SRC, f), 'utf8');
    const n = (s.match(new RegExp(`function ${fnName}\\(`, 'g')) || []).length;
    const t = (s.match(new RegExp(`function ${fnName}\\(\\s*\\.\\.\\.args`, 'g')) || []).length;
    if (n) where.push(`${f}:${n}`);
    total += n;
    thin += t;
  }
  return { total, thin, where };
}

// 括号平衡地抓 fnName( ... ) 的实参文本（允许跨行、字符串里的括号不计数）。
// 拆分后装配调用可能被搬到 stage 模块且跨多行，粗暴的 /\(\{([^}]*)\}\)/ 会在第一个 } 处截断。
export function grabCallArgs(src, fnName) {
  const out = [];
  const re = new RegExp(`${fnName}\\(`, 'g');
  let m = re.exec(src);
  while (m) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    let inStr = null;
    for (; i < src.length && depth > 0; i += 1) {
      const c = src[i];
      if (inStr) {
        if (c === '\\') i += 1;
        else if (c === inStr) inStr = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') inStr = c;
      else if (c === '(' || c === '{' || c === '[') depth += 1;
      else if (c === ')' || c === '}' || c === ']') depth -= 1;
    }
    out.push(src.slice(start, i - 1));
    m = re.exec(src);
  }
  return out;
}