/**
 * 案例 regression 字段的统一解析器（2026-11-24 抽出来，防止第三次各写一份）
 *
 * 为什么要有这个文件：
 * `regression:` 字段有三种真实写法，早期两个脚本各自实现、各错一次：
 *   1. `scripts/test-x.mjs`                     —— 裸路径
 *   2. `node scripts/x.mjs --check`              —— node 前缀 + 参数（多数新案例这么写）
 *   3. `C:/绝对路径/apply.mjs --check`           —— 绝对路径 + 参数
 * 如果整串当路径去 path.resolve + existsSync：
 *   · 第 2/3 种恒判「文件不存在」→ 审计报「路径失效」、跟进报 P0「护栏指向空气」，
 *     而文件其实好好的（2026-11-10 第四类误诊、2026-11-24 又一次）。
 * 更危险的是**修好存在性却不透传参数**：`apply.mjs` 裸跑是「应用补丁」（有副作用），
 * `apply.mjs --check` 才是只读 —— 只修存在性会让审计去改别人的线上文件。
 *
 * 所以：解析和透传必须是同一份代码、同一个地方。
 * 新脚本要用 regression 字段时请 import 这里，不要再内联一份。
 */
import path from 'node:path';
import os from 'node:os';
import { existsSync } from 'node:fs';

export function tokenizeArgs(s) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * 相对路径的**基准根可能不止一个**（2026-12-02 修）：
 * 案例的 regression 字段写成 `scripts/xxx.mjs` 时，基准是**桥接根**（D:/qq-bridge），
 * 但这条案例可能住在 kb 侧的案例库里 —— 审计器拿「本库根」去拼，就拼出
 * <知识库>/00-图书馆自身/scripts/xxx.mjs → 明明文件在桥接 scripts/ 里，却被判「文件不存在」。
 * 后果：16 条案例一次性变红（收工自证也判红），而脚本其实好好在那儿。
 * 修法：**候选根依次试，第一个真实存在的胜出**；一个都不存在时仍返回主根拼法（照旧报缺失）。
 * 代价（已知并接受）：同名文件存在于别的根时会误判为「有效引用」—— 但只要脚本真能跑，就算有效引用。
 *
 * @returns {{file: string, args: string[]}} file 为绝对路径（空串表示这行没写脚本）
 */
export function parseRegression(rel, root, altRoots) {
  const raw = String(rel || '').trim();
  if (!raw) return { file: '', args: [] };
  const roots = [root, ...(Array.isArray(altRoots) ? altRoots : altRoots ? [altRoots] : [])].filter(Boolean);
  const resolveIn = (p) => {
    // `~/.workbuddy/...` 这类写法：~ 指用户家目录，不是库根（2026-12-11：kb 侧 10 条案例
    // 全被判 MISSING_FILE，根因就是这里没展开）。去掉 ~ 后追加 homedir 作候选根。
    const homePrefix = /^~[\\/]/.test(p);
    const effectiveRoots = homePrefix ? [os.homedir(), ...roots] : roots;
    const rel = homePrefix ? p.replace(/^~[\\/]/, '') : p;
    const cands = effectiveRoots.map((r) => (path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(r, rel)));
    for (const c of cands) { try { if (existsSync(c)) return c; } catch { /* 换下一个根 */ } }
    return cands[0] || '';
  };
  const tokens = tokenizeArgs(raw);
  // 只有一个 token：就是路径（含空格的老写法也走这条，保持向后兼容）。
  if (tokens.length === 1) {
    const one = tokens[0];
    return { file: resolveIn(one), args: [] };
  }
  const head = path.basename(tokens[0]).toLowerCase();
  if (head === 'node' || head === 'node.exe') {
    const f = tokens[1] || '';
    return { file: f ? resolveIn(f) : '', args: tokens.slice(2) };
  }
  // 首 token 既不是 node 也不是明显路径：按老行为当成「带空格的整串路径」。
  return { file: resolveIn(raw), args: [] };
}
