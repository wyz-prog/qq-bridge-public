// 基线「按文件配额」认（2026-12-20）
//
// 为什么要这一层：`empty-catch` / `hardcoded-node` 这类闸的基线，长期按 `文件:行号` 当身份。
// 行号不是身份——文件上方多删两行，整文件的历史存量就全部变成「新增违规」。
// 2026-12-20 CI 上就吃了两次：
//   · `check-empty-catch`：470 处、基线 471，却报「13 处基线外新增」——因为这 13 条只是行号挪了；
//   · `check-hardcoded-node`：`poc-mem/discover-tools2.mjs:6` 的行号在 CI 上是 9。
// 那是把「谁在上面动过手」误判成「谁新增了违规」，一旦红，第一反应都是去查代码，其实是查台账。
//
// 口径：基线里同一个文件记了几处，就允许这个文件有几处；多处的那几条才算新增。
// 不放松：同一个文件里塞进第二处违规，仍然红；整文件不再豁免。
// 基线 JSON 结构保持原样（entries[{file,line}]，line 退化成"最后一次记录的落点"，只供人看）。

/**
 * @param {{entries?: Array<{file: string, line?: number}>}} baselineJson
 * @returns {Map<string, number>} 文件 → 允许条数
 */
export function quotaOf(baselineJson) {
  const q = new Map();
  for (const e of baselineJson?.entries || []) {
    if (!e || !e.file) continue;
    q.set(e.file, (q.get(e.file) || 0) + 1);
  }
  return q;
}

/** 基线里允许的条数合计（用于「基线内 N」这种展示） */
export function quotaTotal(quota) {
  let n = 0;
  for (const v of quota.values()) n += v;
  return n;
}

/**
 * 按配额把命中拆成「基线内」与「基线外新增」。
 * 同一文件内的顺序按行号从小到大，确保稳定（先到的算存量）。
 * @param {Array<{file: string, line: number}>} hits
 * @param {Map<string, number>} quota
 */
export function splitByQuota(hits, quota) {
  const used = new Map();
  const known = [];
  const fresh = [];
  const sorted = [...hits].sort((a, b) => String(a.file).localeCompare(String(b.file)) || (a.line || 0) - (b.line || 0));
  for (const h of sorted) {
    const cap = quota.get(h.file) || 0;
    const n = used.get(h.file) || 0;
    used.set(h.file, n + 1);
    if (n < cap) known.push(h);
    else fresh.push(h);
  }
  return { known, fresh };
}
