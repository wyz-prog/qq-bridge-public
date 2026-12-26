// probeQoderOnce：查 qoder 全部账号的实时余额，合并成一条台账读数。
//
// 2026-12-17 15:02 重写（上一版是「只取第一个 pt- PAT」的旧代码）：
//   现场：state/quota-monitor.json 的 qoder 停在 `积分 0 / 1400`，闸门每轮按「额度已用 ≥90%」跳过，
//   但实测两个号是 #0（nick 打码）= 0/1400（花光了）、#1（昵称哈希 15a61ce4）= 287/300 + 1400/1400 = 1687 分，
//   且 #1 当晚 18:29 到期。旧代码用 .find() 只读第一个 PAT（正好是 0 分那个），
//   于是 1687 分躺在池成员号上没人看见、也没人花。
//   根因是 2026-12-16 的「多 PAT 遍历求和」修复在 bridge.js 拆分时没搬过来，
//   拆分搬的是旧版（文件头写着「函数体逐字保留」，逐字保留的就是那一版）。
//
// 口径（与 12-16 定的一致）：
//   · 遍历全部 pt- PAT，各自 PAT → jobToken → /me/usage，余额求和、总额求和；
//   · 到期时间取**真实到期日里最早的那个**（9999-12-31 哨兵不算），因为它最紧急——
//     宁可提前提醒别浪费，也不要被哨兵哄成「永不过期」；
//   · 任一号取不到不影响其他号入账；全部取不到才退回本地签到记录。
export function createProbeQoderOnce(deps) {
  const readQoderJson = deps.readQoderJson;
  const qoderLocalCheckin = deps.qoderLocalCheckin;

  // 9999-12-31T00:00:00Z —— 上游用它表示「这笔额度不会过期」。
  const SENTINEL_REFRESH_AT = 253402214400000;

  async function usageOfOne(pat) {
    const ex = await fetch('https://openapi.qoder.com.cn/api/v1/jobToken/exchange', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ personal_token: pat }),
      signal: AbortSignal.timeout(15000),
    });
    if (ex.status !== 200) return null;
    const token = JSON.parse(await ex.text())?.token;
    if (!token) return null;
    const us = await fetch('https://openapi.qoder.com.cn/sash/api/v2/me/usage', {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (us.status !== 200) return null;
    const u = JSON.parse(await us.text())?.qoderUsage || {};
    const plan = Number(u?.userQuota?.remaining) || 0;
    const addOn = Number(u?.addOnQuota?.remaining) || 0;
    // 2026-11-16：上游其实给了总额（userQuota.total / addOnQuota.total），
    // 此前只取 remaining → 算不出「已用比例」，额度闸门对 qoder 永远不亮。
    const planTotal = Number(u?.userQuota?.total) || 0;
    const addOnTotal = Number(u?.addOnQuota?.total) || 0;
    return {
      plan,
      addOn,
      planTotal,
      addOnTotal,
      total: plan + addOn,
      capTotal: planTotal + addOnTotal,
      refreshAt: Number(u.refreshAt) || 0,
      hasPlan: Number.isFinite(Number(u?.userQuota?.remaining)),
      hasAddOn: Number.isFinite(Number(u?.addOnQuota?.remaining)),
    };
  }

  function fmtExpire(refreshAt) {
    if (!refreshAt || refreshAt >= SENTINEL_REFRESH_AT) return '不过期';
    const d = new Date(refreshAt);
    const mm = d.getMonth() + 1;
    const dd = d.getDate();
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `至${mm}-${dd} ${hh}:${mi}`;
  }

  async function probeQoderOnce() {
    const accounts = readQoderJson('.qoder-accounts.cn.json')?.accounts;
    const pats = Array.isArray(accounts)
      ? accounts.map((a) => String(a?.pat || '')).filter((p) => p.startsWith('pt-'))
      : [];

    const got = [];
    for (const pat of pats) {
      try {
        const one = await usageOfOne(pat);
        if (one) got.push(one);
      } catch { /* 单个号网络失败不影响其他号入账 */ }
    }

    if (got.length > 0) {
      const total = got.reduce((s, x) => s + x.total, 0);
      const capTotal = got.reduce((s, x) => s + x.capTotal, 0);
      // 真实到期日（排除哨兵）里取最早的那个：最紧急的先提醒。
      const realExpiries = got
        .map((x) => x.refreshAt)
        .filter((t) => t && t < SENTINEL_REFRESH_AT);
      const expireAt = realExpiries.length ? Math.min(...realExpiries) : 0;

      const parts = got.map((x, i) => {
        const bits = [];
        if (x.hasPlan) bits.push(`套餐 ${x.plan}${x.planTotal > 0 ? `/${x.planTotal}` : ''}`);
        if (x.hasAddOn) bits.push(`加油包 ${x.addOn}${x.addOnTotal > 0 ? `/${x.addOnTotal}` : ''}`);
        return `#${i + 1} ${bits.join('+') || '无额度'}(${fmtExpire(x.refreshAt)})`;
      });

      return {
        kind: total > 0 ? 'ok' : 'quota',
        detail: `积分 ${total}${capTotal > 0 ? ` / ${capTotal}` : ''}（${parts.join('；')}）`,
        balance: total,
        ...(capTotal > 0 ? { balanceTotal: capTotal } : {}),
        balanceUnit: '积分',
        balanceExpireAt: expireAt ? new Date(expireAt).toISOString() : '',
        // 上游 usage 是实时查的（PAT → jt- → usage），不是本地缓存。
        balanceLive: true,
      };
    }

    const local = qoderLocalCheckin();
    if (!local) return { kind: 'skip', detail: '上游取不到、本地也没有 qoder 账号/签到记录' };
    const d = local.nearest ? new Date(local.nearest) : null;
    const expTxt = d ? `${d.getMonth() + 1}-${d.getDate()} 到期` : '';
    return {
      kind: local.total > 0 ? 'ok' : 'skip',
      detail: local.total > 0
        ? `签到积分 ${local.total}（上游未取到${expTxt ? `，${expTxt}` : ''}）`
        : '签到积分已全部过期（等下次签到）',
      ...(local.total > 0 ? {
        balance: local.total,
        balanceUnit: '积分',
        balanceExpireAt: d ? d.toISOString() : '',
      } : {}),
    };
  }

  return probeQoderOnce;
}