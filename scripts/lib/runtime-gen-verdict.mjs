/**
 * R3 现网不变式的代次判据（2026-12-26 抽出，供闸与单测共用）。
 *
 * 为什么抽出来：同一个不变式在两处实现过——runtime-projection.mjs 的探针（有 baseline 豁免）
 * 和 runtime-write-side-check.mjs 的 R3（只做等值比较）。两边口径不一致时，探针说「一致」、
 * 闸说「漏写」，于是每次提交都被拦死，而且拦的理由是假的。
 *
 * 口径（与 runtime-projection.mjs 的 baseline 判定对齐）：
 *   cached === rebuilt                          → 'equal'    一致
 *   cached >  rebuilt 且 venue 相同             → 'baseline' 阶段3旁路前的历史代次，正常
 *   cached <  rebuilt                           → 'behind'   有写侧只 append 没写缓存，故障
 *
 * 方向是这条判据的关键：漏写缓存只会让缓存「落后」，不会让缓存「超前」。
 * 所以超前同 venue 不能按故障判；超前但 venue 不同说明缓存是另一条路的旧状态，仍按 behind 处理。
 */
export function verdictGeneration(cachedGen, cachedVenue, rebuiltGen, rebuiltVenue) {
  const c = Number(cachedGen);
  const r = Number(rebuiltGen);
  if (!Number.isFinite(c) || !Number.isFinite(r)) return 'unknown';
  if (c === r) return 'equal';
  const cV = cachedVenue == null ? '' : String(cachedVenue);
  const rV = rebuiltVenue == null ? '' : String(rebuiltVenue);
  // 两侧 venue 都有非空值且相等才算同 venue；任一缺失/空串（来源不明）不算同 venue，
  // 不能把超前缓存按 baseline 豁免——放过两侧都缺 venue 的来源不明旧状态。
  const sameVenue = cV !== '' && cV === rV;
  if (c > r && sameVenue) return 'baseline';
  return 'behind';
}
