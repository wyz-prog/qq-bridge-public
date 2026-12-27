// stale-while-revalidate 通用包装（2026-12-27）。
//
// 为什么抽出来：图书馆索引 library-index.mjs 本来 1195 行、file-cap 上限 1200，
// 只够塞 5 行；把「过期先返回旧值、后台重建」的逻辑直接写进去会撞闸（实测 1217 行）。
// 而这段逻辑本身与图书馆无关，任何「重建一次要几秒、但页面每十几秒轮询一次」的重活都能用。
//
// 口径（三条，写死在这里，调用方不用再想）：
//   · 缓存新鲜 → 直接返回，不重建；
//   · 缓存过期 → 先返回旧值（毫秒级），重建丢后台；下一次调用自然拿到新的。
//     调用方不许因此白屏——旧值一定是完整结果，不是 undefined。
//   · force:true → 跳过缓存、当场重建并更新缓存（写库后复查、人工核对用）；
//     fresh:true → 也当场等这次重建完，但允许复用已经在跑的那次重建，不重复开。
export function makeSwr({ ttlMs, build, now = () => Date.now() }) {
  let cache = null;
  let at = 0;
  let pending = null;

  // 后台重建：并发进来只跑一次。失败不清缓存（旧值还能用）。
  function startRebuild() {
    if (!pending) {
      pending = Promise.resolve()
        .then(() => build())
        .then((r) => { cache = r; at = now(); return r; })
        .catch(() => undefined)
        .finally(() => { pending = null; });
    }
    return pending;
  }

  return async function load(opts) {
    const force = !!(opts && opts.force);
    const fresh = !!(opts && opts.fresh);
    const hit = cache && now() - at < ttlMs;

    if (!force && hit) return cache;

    if (!force && cache) {
      // 过期但手里有完整旧值：先给旧的，重建在后台。
      const p = startRebuild();
      if (!fresh) return cache;
      await p;
      return cache;
    }

    // 冷启动或 force：直接调 build，不复用后台那次在跑的重建
    // （force 的语义是「当场看一眼磁盘」，复用 31 秒前发起的那次等于没 force）。
    try {
      const r = await build();
      cache = r;
      at = now();
      return r;
    } catch (e) {
      // 冷启动失败没有旧值可退，必须抛出去；调用方不能拿到 null 再去读 .projects。
      if (!cache) throw e;
      return cache;
    }
  };
}
