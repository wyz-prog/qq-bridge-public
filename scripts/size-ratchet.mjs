#!/usr/bin/env node
// 函数体量棘轮的纯判定层（2026-12-19 从 size-gate.mjs 抽出）。
//
// 为什么单独一层：判定要用集合差，而集合差是可以直测的纯函数；CLI 那层跑一遍全树代价
// 十几秒，测试不该依赖它。放这里以后，size-gate 只负责读树、比对、打印、写基线。
//
// 口径与社区一致：有效行（去空行、去纯注释）≥ 100 / 300 / 800 三档，第三档 800 是文件级红线。

export const TIERS = [100, 300, 800];

/** 跨线函数名单：按 file::name 排序，同一文件里的同名函数各自占一项。 */
export function keysOf(profileLike, tier) {
  return (profileLike?.all || [])
    .filter((f) => Number(f.effective) >= tier)
    .map((f) => `${f.file}::${f.name}`)
    .sort();
}

/** 多重集差：返回 cur 比 base 多出来的条目（同名函数出现两次也能分开算）。 */
export function diffKeys(cur, base) {
  const cnt = new Map();
  for (const k of base) cnt.set(k, (cnt.get(k) || 0) + 1);
  const added = [];
  for (const k of cur) {
    const n = cnt.get(k) || 0;
    if (n > 0) cnt.set(k, n - 1);
    else added.push(k);
  }
  const removed = [];
  for (const [k, n] of cnt) for (let i = 0; i < n; i += 1) removed.push(k);
  return { added, removed };
}

/**
 * 一次比对：返回逐档的计数变化、名单增减。
 * 基线有 functions 时按名单判（新增即红）；只有 counts 时按计数判，并标记 stale。
 */
export function compare(base, curFns, curCounts) {
  const hasSet = Boolean(base?.functions) && TIERS.every((t) => Array.isArray(base.functions[t]));
  const worse = [];
  const better = [];
  const added = {};
  const removed = {};
  for (const t of TIERS) {
    const cur = curCounts[t];
    const old = base?.counts?.[t] ?? cur;
    if (cur > old) worse.push(`有效行 ≥${t} 的函数 ${old} → ${cur}（多了 ${cur - old} 个）`);
    if (cur < old) better.push(`有效行 ≥${t} 的函数 ${old} → ${cur}（少了 ${old - cur} 个，可 --update 收紧）`);
    if (!hasSet) continue;
    const d = diffKeys(curFns[t], base.functions[t]);
    added[t] = d.added;
    removed[t] = d.removed;
    if (d.added.length) worse.push(`≥${t} 新增跨线函数 ${d.added.length} 个：${d.added.slice(0, 6).join('、')}${d.added.length > 6 ? ' …' : ''}`);
    if (d.removed.length) better.push(`≥${t} 出了线 ${d.removed.length} 个：${d.removed.slice(0, 4).join('、')}${d.removed.length > 4 ? ' …' : ''}`);
  }
  return { hasSet, worse, better, added, removed, stale: !hasSet && worse.length > 0 };
}