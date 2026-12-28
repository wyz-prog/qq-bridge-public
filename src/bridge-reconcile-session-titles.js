// 整函数搬出：reconcileSessionTitles（31 行，原 src/bridge.js L14203~L14233）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReconcileSessionTitles(deps) {
  const unwrap = deps.unwrap;
  const log = deps.log;
  const resolveSessionTitle = deps.resolveSessionTitle;
  const applySessionTitle = deps.applySessionTitle;
  const dshReady = deps.dshReady;
  const api = deps.api;
  const DSH_AUTO_TITLE_RE = deps.DSH_AUTO_TITLE_RE;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;
  const state = deps.state;

  async function reconcileSessionTitles({ force = false } = {}) {
    if (!dshReady) return { ok: false, skipped: 'dsh-not-ready' };
    let items = [];
    try {
      const value = unwrap(await withTimeout(api.sessions.list({}), DSH_CONTROL_TIMEOUT_MS, 'sessions.list'), 'session.list');
      items = Array.isArray(value?.items) ? value.items : [];
    } catch (error) {
      log(`会话标题对账跳过：读不到会话列表（${error?.message ?? error}）`);
      return { ok: false, skipped: 'list-failed' };
    }
    const byId = new Map();
    for (const item of items) if (item?.sessionId) byId.set(item.sessionId, item);
    let renamed = 0;
    let checked = 0;
    for (const [key, sessionId] of Object.entries(state.sessions || {})) {
      if (!sessionId) continue;
      const item = byId.get(sessionId);
      if (!item) continue; // DSH 侧已经没有这个会话，交给 ensureSession 退役重建
      checked += 1;
      const current = String(item.title ?? item.name ?? '');
      const desired = await resolveSessionTitle(key);
      if (!desired || current === desired) continue;
      const applied = state.sessionTitleApplied?.[key];
      const lookAuto = !current || DSH_AUTO_TITLE_RE.test(current) || (applied && current === applied);
      if (!force && !lookAuto) continue; // 人工改过的标题不动
      const okTitle = await applySessionTitle(sessionId, key);
      if (okTitle) renamed += 1;
    }
    if (renamed) log(`会话标题对账：检查 ${checked} 个活跃会话，改正 ${renamed} 个`);
    // 2026-12-27：把「DSH 认可的 sessionId 全集」一并交回去。
    // 为什么在这里：本函数拿到的 items 就是宿主会话清单的权威真值，零额外请求。
    // 消费者是 scripts/prune-dsh-sessions.mjs —— 它必须靠「DSH 认不认这个 id」判无主，
    // 不能靠猜目录（老版写死 ~/.dsh/sessions 目录形态，DSH 换成 storages/session_projcache
    // 单文件之后 dry-run 恒命中 0，日志照旧说跑过了，2524 个文件一直堆着）。
    const ids = items.map((it) => String(it?.sessionId ?? '')).filter(Boolean);
    return { ok: true, checked, renamed, ids };
  }

  return reconcileSessionTitles;
}
