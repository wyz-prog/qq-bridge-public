// src 目录统一列举器：递归走子目录，返回绝对路径数组。
// 背景：src 已按域分目录（autonomous/ console-routes/ …），任何 readdirSync(SRC) 平铺
// 都会漏掉子目录模块，造成静态核对「假红」。全仓列举 src 必须走这里，不许再平铺 readdir。
import fs from 'node:fs';
import path from 'node:path';

export function listSrcFiles(srcDir, acc = []) {
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const p = path.join(srcDir, ent.name);
    if (ent.isDirectory()) listSrcFiles(p, acc);
    else if (ent.name.endsWith('.js') || ent.name.endsWith('.mjs')) acc.push(p);
  }
  return acc;
}
