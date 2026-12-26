// 整函数搬出：compactionGuardCfg（11 行，原 src/bridge.js L12090~L12100）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCompactionGuardCfg(deps) {
  const cfg = deps.cfg;
  const COMPACTION_GUARD_DEFAULTS = deps.COMPACTION_GUARD_DEFAULTS;

  function compactionGuardCfg() {
    const raw = cfg.compactionGuard && typeof cfg.compactionGuard === 'object' ? cfg.compactionGuard : {};
    const num = (k) => { const n = Number(raw[k]); return Number.isFinite(n) && n > 0 ? n : COMPACTION_GUARD_DEFAULTS[k]; };
    // 2026-12-24：上限原来是 0.99，把 12-15 想要表达的 1.05 悄悄吞成 0.99（阈值 97K），
    // 而压缩引擎实际没跑（state/compactions.jsonl 不存在），于是变成「贴着触发点每 5 分钟拆一次本子」。
    // 上限放到 1.6：允许阈值落在触发点之后，前提是档位窗口装得下（2026-11-11 的硬上限分支仍会兜底）。
    const clamp = (n) => Math.min(1.6, Math.max(0.5, n));
    const ratio = clamp(num('ratio'));
    // 私聊单独一档：私聊窗口 200K（可装约 154K），群聊 140K（可装约 108K），
    // 用同一个比例会把私聊的可用余量白白扔掉一半。非法/缺省的 ratioPrivate 一律回落 ratio，
    // 不能落成 NaN（下游拿它算阈值，NaN 比较恒 false，私聊压缩判断会失效）。
    const privateNum = Number(raw.ratioPrivate);
    const ratioPrivate = Number.isFinite(privateNum) && privateNum > 0 ? clamp(privateNum) : ratio;
    return {
      enabled: raw.enabled !== false,
      ratio,
      ratioPrivate,
      minContext: num('minContext'),
      minIntervalMs: num('minIntervalMs'),
      includePrivate: raw.includePrivate === true,
    };
  }

  return compactionGuardCfg;
}
