// 整函数搬出：maintainPoolLedger（59 行，原 src/bridge.js L13084~L13142）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMaintainPoolLedger(deps) {
  const parseExpireAt = deps.parseExpireAt;
  const applyLedgerSpend = deps.applyLedgerSpend;
  const applyLedgerTopUp = deps.applyLedgerTopUp;
  const fs = deps.fs;
  const log = deps.log;
  const liveCreditOf = deps.liveCreditOf;
  const POOL_LEDGER_FILE = deps.POOL_LEDGER_FILE;
  const setPoolLedgerCache = deps.setPoolLedgerCache;
  const atomicWriteJson = deps.atomicWriteJson;

  function maintainPoolLedger(ledger, now = Date.now(), why = '重算') {    if (!ledger || !ledger.pools || typeof ledger.pools !== 'object') return ledger;
    const before = JSON.stringify(ledger.pools);
    const notes = [];
    for (const [provider, pool] of Object.entries(ledger.pools)) {
      if (!pool || typeof pool !== 'object') continue;
      // ① 过期批次：不删会一直挂在 ops pools 里，用户还得记着手动清。
      if (Array.isArray(pool.batches) && pool.batches.length) {
        const kept = [];
        for (const b of pool.batches) {
          const exp = parseExpireAt(b?.expiresAt);
          if (!exp || exp <= now) { notes.push(`${provider} 批次 ${b?.amount ?? '?'} 已过期自动核销`); continue; }
          if (Number(b?.amount) <= 0) { notes.push(`${provider} 批次已销完自动移除`); continue; }
          kept.push(b);
        }
        if (kept.length !== pool.batches.length) pool.batches = kept;
      }
      const live = liveCreditOf(provider);
      const liveBalance = live && Number.isFinite(live.balance) ? live.balance : null;
      if (liveBalance == null) continue;
      const lastSeen = Number(pool._lastSeenBalance);
      pool.balance = liveBalance;
      pool._lastSeenBalance = liveBalance;
      pool.balanceAt = new Date(now).toISOString();
      // 2026-11-17 19:1x：探针带了分组批次（果办「每日签到有礼」当天 23:59 清零）就以探针为准
      // 整组覆盖台账。否则台账只有池级 2027-02-12，促销永远看不到“今天到期的 42 分”。
      // 覆盖后不再按余额差扣减/登记（批次已经是探针的实时真值），避免同一笔消费扣两次。
      const probeBatches = Array.isArray(live?.batches) && live.batches.length ? live.batches : null;
      if (probeBatches) {
        const shot = probeBatches
          .map((b) => ({ amount: Math.round((Number(b.amount) || 0) * 100) / 100, expiresAt: String(b.expiresAt), auto: true, note: '探针分组批次自动同步' }))
          .filter((b) => b.amount > 0 && b.expiresAt);
        const sig = (list) => JSON.stringify(list.map((b) => [b.amount, b.expiresAt]));
        if (shot.length && sig(shot) !== sig(Array.isArray(pool.batches) ? pool.batches : [])) {
          pool.batches = shot;
          const soon = shot.slice().sort((a, b) => parseExpireAt(a.expiresAt) - parseExpireAt(b.expiresAt))[0];
          notes.push(`${provider} 分组批次同步 ${shot.length} 笔（最近 ${soon.expiresAt.slice(0, 10)} 到期剩 ${soon.amount}）`);
        }
      } else if (Number.isFinite(lastSeen) && lastSeen > liveBalance) {
        // ③ 只认「上一轮 → 这一轮」的真实下降；充值走 ④，首次接管不臆造消费。
        const gone = applyLedgerSpend(pool, lastSeen - liveBalance);
        for (const exp of gone) notes.push(`${provider} 批次销完（到期 ${exp}）自动移除`);
      } else if (Number.isFinite(lastSeen) && liveBalance > lastSeen + 0.5) {
        // ④ 新积分到账：自动补一条批次记录，免得「到账了但没人登记」导致临期又漏销。
        if (applyLedgerTopUp(pool, liveBalance - lastSeen, now)) {
          notes.push(`${provider} 新增 ${Math.round((liveBalance - lastSeen) * 100) / 100} 分已自动登记批次`);
        }
      }
    }
    if (JSON.stringify(ledger.pools) === before) return ledger;
    ledger.updatedAt = new Date(now).toLocaleString('sv-SE').slice(0, 16);
    try {
      atomicWriteJson(POOL_LEDGER_FILE, ledger);
      setPoolLedgerCache({ mtime: fs.statSync(POOL_LEDGER_FILE).mtimeMs, data: ledger });
      log(`[modelChain] 🧾 台账自动对账（${why}）：${notes.join('；') || '余额已同步'}`);
    } catch (e) {
      log('⚠️ 台账自动对账写盘失败（本轮沿用内存）：' + (e?.message ?? e));
    }
    return ledger;
  }

  return maintainPoolLedger;
}
