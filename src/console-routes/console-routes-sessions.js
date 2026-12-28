// createSessionsRoutes：由 AST 切段器从 bridge.js 搬出的端点族（'/api/sessions' / '/api/session/bind' / '/api/session/retire' / '/api/sessions/tidy' / '/api/sessions/sweep-orphans' / '/api/sessions/purge-slang-agent'）
// 依赖全部走 deps.*（按引用注入；let 状态请传 getter）；返回 { 'METHOD /path': handler }，命中即已处理。

export function createSessionsRoutes(deps) {
  return {
    'GET /api/sessions': (ctx) => H0(deps, ctx),
    'POST /api/session/bind': (ctx) => H1(deps, ctx),
    'POST /api/session/retire': (ctx) => H2(deps, ctx),
    'GET /api/sessions/tidy': (ctx) => H3(deps, ctx),
    'GET /api/sessions/sweep-orphans': (ctx) => H4(deps, ctx),
    'GET /api/sessions/purge-slang-agent': (ctx) => H5(deps, ctx),
  };
}

const H0 = async (deps, ctx) => {
  const list = [];
  for (const [key, sessionId] of Object.entries(deps.state.sessions)) {
    list.push({ key, sessionId, owner: key === `private:${String(deps.cfg.ownerQQ ?? '')}` });
  }
  deps.sendJson({ sessions: list });
  return;
};

const H1 = async (deps, ctx) => {
  const body = await deps.readBody();
  const key = String(body.key ?? '').trim();
  const sessionId = String(body.sessionId ?? '').trim();
  if (!/^(group|private):\d+$/.test(key) || !/^session-[0-9a-f-]{36}$/.test(sessionId)) {
    deps.sendJson({ ok: false, error: 'key 需形如 group:123 / private:456，sessionId 需形如 session-<uuid>' }, 400);
    return;
  }
  const prev = deps.state.sessions?.[key] || null;
  deps.state.sessions[key] = sessionId;
  if (deps.state.retiredSessions && Array.isArray(deps.state.retiredSessions[key])) {
    deps.state.retiredSessions[key] = deps.state.retiredSessions[key].filter((id) => id !== sessionId);
  }
  deps.saveState();
  deps.log(`控制台：会话回绑 ${key}：${prev || '无'} → ${sessionId}`);
  deps.sendJson({ ok: true, key, sessionId, prev });
  return;
};

const H2 = async (deps, ctx) => {
  const body = await deps.readBody();
  const key = String(body.key ?? '').trim();
  if (!/^(group|private):\d+$/.test(key)) { deps.sendJson({ ok: false, error: 'key 需形如 group:123 或 private:456' }, 400); return; }
  const before = deps.state.sessions?.[key] || null;
  try {
    deps.retireSession(key);
    deps.log(`控制台：手动退役会话 ${key}（原 ${before || '无映射'}），下一条消息重建`);
    deps.sendJson({ ok: true, key, retired: before });
  } catch (error) {
    deps.sendJson({ ok: false, error: `退役失败: ${error?.message ?? error}` }, 500);
  }
  return;
};

const H3 = async (deps, ctx) => {
  const { url } = ctx;
  const apply = url.searchParams.get('apply') === '1';
  const wantTitles = url.searchParams.get('titles') !== '0';
  const wantSup = url.searchParams.get('superseded') !== '0';
  const num2 = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  try {
    const sup = wantSup
      ? await deps.sweepSupersededBridgeSessions({ apply, minAgeMs: num2(url.searchParams.get('minAgeMs'), 0) || undefined, limit: num2(url.searchParams.get('limit'), 50) })
      : null;
    const titles = wantTitles
      ? await deps.reconcileSessionTitles({ force: url.searchParams.get('force') === '1' })
      : null;
    if (apply && sup?.count) deps.log(`控制台：自建会话清扫 → 命中 ${sup.count} 个，归档 ${sup.archived} 个`);
    deps.sendJson({ ok: true, superseded: sup, titles });
  } catch (e) {
    deps.sendJson({ ok: false, error: e?.message ?? String(e) });
  }
  return;
};

const H4 = async (deps, ctx) => {
  const { url } = ctx;
  const apply = url.searchParams.get('apply') === '1';
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  try {
    const result = await deps.sweepOrphanMachineSessions({
      apply,
      minAgeMs: num(url.searchParams.get('minAgeMs'), 6 * 3600 * 1000),
      limit: num(url.searchParams.get('limit'), 200),
    });
    deps.log(`控制台：孤儿会话清扫 ${apply ? '已执行' : '试运行'} → 命中 ${result.count} 个${apply ? `，归档 ${result.archived} 个` : ''}`);
    deps.sendJson(result);
  } catch (e) {
    deps.sendJson({ ok: false, error: e?.message ?? String(e) });
  }
  return;
};

const H5 = async (deps, ctx) => {
  const { url } = ctx;
  const apply = url.searchParams.get('apply') === '1';
  const num2 = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  try {
    const r = await deps.summarizeAndPurgeSlangSessions({
      apply,
      minAgeMs: num2(url.searchParams.get('minAgeMs'), 2 * 3600 * 1000),
      limit: num2(url.searchParams.get('limit'), 50),
    });
    deps.log(`控制台：黑话会话清理 ${apply ? '已执行（先摘要后删除）' : '试运行'} → 命中 ${r.count}，摘要入库 ${r.summarized}${apply ? `，已删 ${r.purged}` : ''}`);
    deps.sendJson(r);
  } catch (e) { deps.sendJson({ ok: false, error: e?.message ?? String(e) }); }
  return;
};

export const __deps = ["cfg","log","readBody","reconcileSessionTitles","retireSession","saveState","sendJson","state","summarizeAndPurgeSlangSessions","sweepOrphanMachineSessions","sweepSupersededBridgeSessions"];
