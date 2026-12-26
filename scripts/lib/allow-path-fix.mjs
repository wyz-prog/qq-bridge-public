// 搬家后修 mutation-allow.json 的 module 路径。
// 背景：白名单按 module 字符串匹配，文件一搬（src/console-routes-x.js → src/console-routes/x.js）
// 条目就全部静默失效；2026-12-19 18 条豁免这么丢过一次，分数从 100% 悄悄掉到 91.7%。
// 这里只做「按同名文件重新定位」，不做语义判断：改完必须跑 mutation-smoke 复核。
export function buildBasenameIndex(paths) {
  const idx = new Map();
  for (const p of paths) {
    const base = p.split('/').pop();
    if (!idx.has(base)) idx.set(base, []);
    idx.get(base).push(p);
  }
  return idx;
}

// entries: [{module, ...}]；exists(p) → boolean；index: Map<basename, paths[]>
export function planAllowFixes(entries, { index, exists }) {
  const ok = [];
  const fixes = [];
  const ambiguous = [];
  const missing = [];
  for (const e of entries) {
    if (exists(e.module)) { ok.push(e.module); continue; }
    const base = e.module.split('/').pop();
    const cands = index.get(base) || [];
    if (cands.length === 1) fixes.push({ from: e.module, to: cands[0] });
    else if (cands.length > 1) ambiguous.push({ module: e.module, cands });
    else missing.push({ module: e.module });
  }
  return { ok, fixes, ambiguous, missing };
}

// 只替换 module 字符串，文件其余格式一字不动（整篇 JSON.stringify 会把别人的改动挪位）
export function rewriteModules(text, fixes) {
  let out = text;
  for (const f of fixes) {
    out = out.split(`"module": "${f.from}"`).join(`"module": "${f.to}"`);
  }
  return out;
}