// 整函数搬出：officeAceLiveCredits（34 行，原 src/bridge.js L12754~L12787）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createOfficeAceLiveCredits(deps) {
  const officeAceLocalGet = deps.officeAceLocalGet;
  const huaweiCachedCredits = deps.huaweiCachedCredits;
  const officeAceSessionValue = deps.officeAceSessionValue;

  async function officeAceLiveCredits() {
    const sid = await officeAceSessionValue();
    if (!sid) return null;
    for (const port of [3004, 3003]) {
      try {
        const body = await officeAceLocalGet(port, sid);
        const total = Number(body?.totalCredits);
        if (!Number.isFinite(total)) continue;
        const used = Number(body?.usedCredits);
        const remain = Math.round(total - (Number.isFinite(used) ? used : 0));
        const plan = String(body?.planName || '');
        const exp = String(body?.expiresAt || '');
        const day = exp ? exp.slice(5, 10) : '';
        // 2026-11-17：/api/subscription/current 只给总余额，不给分组批次；而「每日签到 100 分
        // 当天 23:59 清零」只存在于插件缓存的 groups 里。客户端开着时（走这里）也要把批次带上，
        // 否则促销在「实时直读」路径上仍然瞎。只认 2 小时内的缓存，避免拿旧批次误促销。
        const cached = huaweiCachedCredits('officeace');
        const freshBatches = cached && Number(cached.balanceCacheAt || 0) > Date.now() - 2 * 3600_000
          && Array.isArray(cached.balanceBatches) ? cached.balanceBatches : [];
        return {
          kind: 'skip',
          detail: `积分 ${remain} / ${Math.round(total)}（实时${plan ? ` · ${plan}` : ''}${day ? `，${day} 到期` : ''}${freshBatches.length ? `，签到批次 ${freshBatches[freshBatches.length - 1].amount}` : ''}）`,
          balance: remain,
          balanceTotal: Math.round(total),
          balanceUnit: '积分',
          balanceExpireAt: exp,
          ...(freshBatches.length ? { balanceBatches: freshBatches } : {}),
          // 2026-11-15：读的是本机客户端控制面 → 数字是此刻的真实值，面板标「实时」。
          balanceLive: true,
        };
      } catch { /* 换下一个端口 */ }
    }
    return null;
  }

  return officeAceLiveCredits;
}
