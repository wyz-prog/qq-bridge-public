// 整函数搬出：planStableDedup（22 行，原 src/bridge.js L15375~L15396）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPlanStableDedup(deps) {
  const crypto = deps.crypto;
  const canonStableForHash = deps.canonStableForHash;
  const log = deps.log;
  const STABLE_MAX_ROUNDS = deps.STABLE_MAX_ROUNDS;

  function planStableDedup(key, st, parts, opts = {}) {
    // rawText 只用于日志里报「省了多少字」，hash 必须算在归一化后的 canon 上，
    // 否则「3 分钟前 → 4 分钟前」这种钟表噪声会把轮次永远打回 1（见 canonStableForHash）。
    const rawText = parts.map((p) => String(p ?? '')).join('\u0000');
    const hash = crypto.createHash('sha1').update(canonStableForHash(rawText)).digest('hex').slice(0, 16);
    const prev = (st && st.stableInject && typeof st.stableInject === 'object') ? st.stableInject : null;
    const prevRound = Number(prev?.round) || 0;
    const dirty = prev?.dirty === true;
    const same = !!prev && prev.hash === hash;
    // bootstrap 轮必须全量（那是她刚接进来，什么都该完整给一遍），并重置计数。
    const skip = !opts.force
      && same
      && !dirty
      && prevRound < STABLE_MAX_ROUNDS
      && parts.some((p) => String(p ?? '').length > 0);
    const round = skip ? prevRound + 1 : 1;
    if (st) {
      st.stableInject = { hash, round, dirty: false };
    }
    if (skip) log(`[stable-dedup] ${key} 第 ${round} 轮沿用上次记忆段，省 ${rawText.length} 字`);
    return { skip, round };
  }

  return planStableDedup;
}
