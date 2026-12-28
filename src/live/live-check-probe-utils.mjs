// live-check 探针共用的两个小工具（2026-12-17 从 src/live-check.mjs 抽出）。
// readAllSrc 让「-wired」类探针扫全 src：bridge.js 拆成模块后，只在 bridge.js 里搜接线会假红。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
// 本族已迁入 src/live/：源码根在 HERE 的上一层，readAllSrc 要扫到整个 src/。
export const SRC_ROOT = path.join(HERE, '..');

// 【2026-12-19】必须递归：P1 迁族把 console-routes-*/autonomous-* 搬进了子目录，
// 非递归只扫顶层 → 「steer-wired / self-said-wired / diary-*-wired」这类接线探针全部假红
// （实测 6 项「不在线」，代码明明在 src/console-routes/、src/autonomous/ 下）。
// 跳过备份/回收/依赖目录：那些是副本，拿来证明「接线在」等于自己骗自己。
const SKIP_DIR = /^(node_modules|\.git|archive|\.trash|backup|tmp|\.bak)/i;

export function readAllSrc(dir = SRC_ROOT, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (SKIP_DIR.test(e.name)) continue;
      readAllSrc(path.join(dir, e.name), out);
    } else if (e.name.endsWith('.js') && !/\.bak/.test(e.name)) {
      out.push(fs.readFileSync(path.join(dir, e.name), 'utf8'));
    }
  }
  return out.join('\n');
}
