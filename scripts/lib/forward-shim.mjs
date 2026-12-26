// 转发垫片判定（单一真相源，2026-12-20）。
//
// 背景：代码分族搬迁时，外部插件（例如 dsh-world）会写死旧路径 import。搬进 src/<域>/ 之后，
// 旧路径必须留一个只有一行 `export * from './<域>/同名文件.js'` 的垫片，否则插件整块不加载。
// 这种文件没有实现，却被两道闸误判：
//   · arch-gate 的「同名重复」——判成两份各写各的；
//   · check-placement 的「新文件平铺」——判成又往 src 根目录堆新模块。
// 判据收在这里一处，两道闸都从这里取，免得以后各写一份正则、口径再漂。
import fs from 'node:fs';

const SHIM_RE = /^\s*(export\s+\*\s+from|export\s*\{[^}]*\}\s*from|module\.exports\s*=\s*require\()/m;

/** 去掉注释与空行后有效代码 ≤2 行、且每行都是转发语句 → 是垫片不是实现。 */
export function isForwardShim(absPath) {
  let text = '';
  try {
    text = fs.readFileSync(absPath, 'utf8');
  } catch {
    return false;
  }
  const code = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter((l) => l && !l.startsWith('/*') && !l.startsWith('*'));
  if (!code.length || code.length > 2) return false;
  return code.every((l) => SHIM_RE.test(l));
}
