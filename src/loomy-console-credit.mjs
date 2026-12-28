// Loomy 真实积分 → 控制台账号总览行（只读映射，不碰网络）。
//
// 背景（2026-12-06）：账号总览里 Loomy 分组只显示「每日自动赠送」，`credits` 字段恒 -1，
// 读不到真实余额；而 scripts/loomy-credits-fetch.mjs 能实时拉到三个 key 的余额并写盘到
// state/loomy-balances.json。这个模块把写盘结果映射成前端能直接显示的 detail 文案。
//
// 设计：纯函数、无副作用。数据源是当天写盘文件，跨天/坏文件一律标「未采集」，绝不编造数字。
// 不打印完整凭据 key（文件里本身就是掩码 d1656e…b5fc）。

/** 本地日期 YYYY-MM-DD（与 loomy-credits-fetch.mjs 的 localToday 同口径）。 */
export function todayLocal(at = Date.now()) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 把余额文件映射成控制台行。
 * @param {string[]} uids  账号 uid 列表（key-1 / key-2 / key-3）
 * @param {object|null} doc  loomy-balances.json 解析结果
 * @param {string} today  今天本地日期
 * @returns {Array<{uid, available, detail}>}
 */
export function loomyCreditRows(uids, doc, today = todayLocal()) {
  const list = Array.isArray(uids) ? uids : [];
  const balances = doc && typeof doc === 'object' && doc.balances && typeof doc.balances === 'object'
    ? doc.balances : null;
  const detail = doc && typeof doc === 'object' && doc.detail && typeof doc.detail === 'object'
    ? doc.detail : null;
  const fresh = !!(doc && doc.date === today && balances);

  return list.map((uid) => {
    const u = String(uid || '');
    if (!fresh) {
      return { uid: u, available: null, detail: '真实积分未采集（今日未拉取）' };
    }
    const available = Number((balances || {})[u]);
    const d = detail && detail[u] ? detail[u] : {};
    if (!Number.isFinite(available)) {
      return { uid: u, available: null, detail: '真实积分未采集（该号无读数）' };
    }
    const permanent = Number(d.permanent);
    const daily = Number(d.daily);
    const parts = [`可用 ${available} 分`];
    if (Number.isFinite(permanent) || Number.isFinite(daily)) {
      parts.push(`永久 ${Number.isFinite(permanent) ? permanent : 0} + 每日 ${Number.isFinite(daily) ? daily : 0}`);
    }
    if (d.ok === false) parts.push(`读取失败 ${String(d.code || d.desc || d.error || '').slice(0, 24)}`);
    parts.push(`拉取 ${String(doc.at || '').slice(11, 16)}`);
    return { uid: u, available, detail: parts.join(' · ') };
  });
}

export default { loomyCreditRows, todayLocal };
