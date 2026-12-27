// createAutonomousRoutes：由 AST 切段器从 bridge.js 搬出的端点族（autonomous 只读观测七端点：view / artifact / permissions(GET+POST) / diary / resource / gate / regression）
// 依赖全部走 deps.*（按引用注入）；返回 { 'METHOD /path': handler }，命中即已处理。
// 全族只读：不写 audit.jsonl、不碰总闸、不触发自主动作（view / resource 异常一律降级返回，不 500）。

export function createAutonomousRoutes(deps) {
  return {
    'GET /api/autonomous/view': (ctx) => H0(deps, ctx),
    'GET /api/autonomous/artifact': (ctx) => H1(deps, ctx),
    'GET /api/autonomous/permissions': (ctx) => H2(deps, ctx),
    'POST /api/autonomous/permissions': (ctx) => H3(deps, ctx),
    'GET /api/autonomous/diary': (ctx) => H4(deps, ctx),
    'GET /api/autonomous/resource': (ctx) => H5(deps, ctx),
    'GET /api/autonomous/gate': (ctx) => H6(deps, ctx),
    'GET /api/autonomous/regression': (ctx) => H7(deps, ctx),
    'GET /api/autonomous/capabilities': (ctx) => H8(deps, ctx),
  };
}

const H0 = async (deps, ctx) => {
  try {
    const vcfg = deps.resolveViewConfig(deps.cfg);
    const view = deps.buildView(deps.STATE_DIR, deps.cfg);
    deps.sendJson({
      ok: true,
      enabled: vcfg.enabled,
      generatedAt: view.generatedAt,
      timeline: view.timeline,
      memory: view.memory,
      memoryCards: view.memoryCards,
      reasons: view.reasons,
      weights: view.weights,
      homecoming: view.homecoming,
      resource: view.resource,
      counts: { timeline: view.timeline.length, memory: view.memory.length, memoryCards: view.memoryCards.length, reasons: view.reasons.length, weights: view.weights.length, homecoming: view.homecoming.eventCount, resource: deps.RESOURCE_STATES.includes(view.resource.state) ? 1 : 0 }
    });
  } catch (e) {
    // 投影层任何异常都不影响桥接，返回空视图而非 500。
    deps.sendJson({ ok: true, enabled: false, timeline: [], memory: [], memoryCards: [], reasons: [], weights: [], homecoming: { at: null, seq: null, line: null, windowMs: 5000, eventCount: 0, isClaim: false }, resource: deps.buildResourceView(null), counts: { timeline: 0, memory: 0, memoryCards: 0, reasons: 0, weights: 0, homecoming: 0, resource: 0 }, degraded: String(e?.message ?? e) });
  }
  return;
};

const H1 = async (deps, ctx) => {
  const { url } = ctx;
  try {
    const art = deps.readArtifact(url.searchParams.get('path'));
    deps.sendJson({ ok: true, ...art });
  } catch (e) {
    const code = e?.code || 'EFAIL';
    const msg = code === 'EDENY' ? (e.message || '只允许读时间线产物目录里的文件')
      : (code === 'EACCES' || code === 'EPERM') ? '这个文件在 DSH 私有目录，当前账号读不到（链接没坏，是权限边界）'
      : code === 'ENOENT' ? '文件已不在了'
      : code === 'ETOOLARGE' ? e.message
      : `读取失败：${e?.message ?? e}`;
    deps.sendJson({ ok: false, code, error: msg }, code === 'EDENY' ? 403 : 200);
  }
  return;
};

const H2 = async (deps, ctx) => {
  const q = deps.readPermissionQueue(deps.STATE_DIR);
  deps.sendJson({
    ok: true,
    pending: Object.values(q.pending).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)),
    grants: q.grants.slice(-50),
    rejects: q.rejects.slice(-50)
  });
  return;
};

const H3 = async (deps, ctx) => {
  const body = await deps.readBody();
  const key = String(body?.key ?? '');
  const decision = body?.decision === 'grant' ? 'grant' : body?.decision === 'reject' ? 'reject' : '';
  if (!key || !decision) {
    deps.sendJson({ ok: false, error: '缺少 key 或 decision（grant / reject）' }, 400);
    return;
  }
  const r = deps.decidePermission(deps.STATE_DIR, key, decision);
  deps.sendJson(r, r.ok ? 200 : 404);
  return;
};

const H4 = async (deps, ctx) => {
  try {
    deps.sendJson({ ok: true, ...deps.latestDiaryFile() });
  } catch (e) {
    deps.sendJson({ ok: false, code: e?.code || 'EFAIL', error: e?.code === 'ENOENT' ? '还没写过日记' : `读取失败：${e?.message ?? e}` });
  }
  return;
};

const H5 = async (deps, ctx) => {
  const { url } = ctx;
  const demo = url.searchParams.get('demo');
  const DEMO_SIGNALS = {
    NORMAL: { battery: { onBattery: false, level: 90 }, cpuPct: 8 },
    ON_BATTERY: { battery: { onBattery: true, level: 62 }, cpuPct: 8 },
    HIGH_LOAD: { battery: { onBattery: false, level: 90 }, cpuPct: 42 },
    SIGNAL_MISSING: { battery: null, cpuPct: null },
    FOREGROUND: { battery: { onBattery: false, level: 90 }, cpuPct: 8, foregroundInput: true }
  };
  try {
    if (demo && DEMO_SIGNALS[demo]) {
      const r = deps.classifyResource({ signals: { ...DEMO_SIGNALS[demo], consoleViewing: true }, cfg: deps.cfg, at: Date.now() });
      deps.sendJson({ ok: true, demo, resource: deps.buildResourceView(r) });
    } else {
      deps.sendJson({ ok: true, demo: null, resource: deps.buildResourceView(deps.readResourceSnapshot(deps.STATE_DIR)) });
    }
  } catch (e) {
    deps.sendJson({ ok: true, demo, resource: deps.buildResourceView(null), degraded: String(e?.message ?? e) });
  }
  return;
};

const H6 = async (deps, ctx) => {
  try {
    const a = deps.cfg?.autonomous;
    const auditFile = deps.path.join(deps.STATE_DIR, 'audit.jsonl');
    let lines = 0;
    try { lines = deps.fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).length; } catch { /* 无文件=0 */ }
    const viewDir = deps.path.join(deps.STATE_DIR, 'view');
    const viewCount = (name) => {
      try {
        const j = JSON.parse(deps.fs.readFileSync(deps.path.join(viewDir, `${name}.json`), 'utf8'));
        return Array.isArray(j?.items) ? j.items.length : (Array.isArray(j) ? j.length : 0);
      } catch { return 0; }
    };
    deps.sendJson({
      ok: true,
      enabled: a?.enabled === true,
      configPresent: !!a,
      sandbox: a?.sandbox?.mode ?? null,
      interest: {
        enabled: a?.interest?.enabled === true,
        weightSource: a?.interest?.weightSource ?? null,
        weightDriven: a?.interest?.weightDriven === true
      },
      scheduler: {
        enabled: a?.scheduler?.enabled === true,
        heartbeatMs: a?.scheduler?.heartbeatMs ?? null
      },
      boundary: {
        playground: a?.sandbox?.playground ?? null,
        workdirDenied: a?.sandbox?.workdirDenied ?? null,
        whitelistRoots: Array.isArray(a?.whitelist?.roots) ? a.whitelist.roots : [],
        egress: a?.egress ?? null
      },
      auditLines: lines,
      view: { timeline: viewCount('timeline'), reasons: viewCount('reasons'), weights: viewCount('weights'), memory: viewCount('memory') },
      at: new Date().toISOString()
    });
  } catch (e) {
    deps.sendJson({ ok: false, error: String(e?.message ?? e) });
  }
  return;
};

const H7 = async (deps, ctx) => {
  try {
    const cachedFile = deps.path.join(deps.STATE_DIR, 'regression.json');
    let report = null;
    let cached = false;
    if (deps.fs.existsSync(cachedFile)) {
      try {
        const j = JSON.parse(deps.fs.readFileSync(cachedFile, 'utf8'));
        if (j && Array.isArray(j.layers) && (Date.now() - Date.parse(j.at)) < 5 * 60_000) {
          report = j;
          cached = true;
        }
      } catch { /* 坏缓存当没有，实时重跑 */ }
    }
    if (!report) report = deps.runLayeredRegression({ stateDir: deps.STATE_DIR, root: deps.ROOT, cfg: deps.cfg });
    deps.sendJson({ ok: true, cached, ...report });
  } catch (e) {
    deps.sendJson({ ok: true, cached: false, degraded: String(e?.message ?? e), layers: [], summary: '分层回归读取失败' });
  }
  return;
};

// H8：能力清单只读聚合（小吉会做什么、每样上次成没成）。
// 只读：只经 autonomous-capability-lib.js 读 state/autonomous/capabilities.json，不写 state、不写 audit、不触发任何自主动作。
// 该 lib 可能此刻还没落盘（另一 agent 在建）：动态 import + try/catch，导入失败或读盘失败一律降级返回 {ok:false,items:[],error} + HTTP 200，绝不让控制台 500。
const H8 = async (deps, ctx) => {
  const generatedAt = Date.now();
  try {
    // 2026-12-15：import 做成可注入（deps.importCapabilityLib）。理由：原来写死动态 import，
    // 「库还没落盘 / 导入抛错」这条降级分支（下面的 catch）永远测不到 —— 而它正是控制台 500 的唯一防线。
    const loadLib = deps.importCapabilityLib ?? (() => import('../autonomous/autonomous-capability-lib.js'));
    const lib = await loadLib();
    let summary = null;
    if (typeof lib.capabilitySummary === 'function') {
      summary = await lib.capabilitySummary({ root: deps.ROOT, cfg: deps.cfg });
    } else if (typeof lib.loadCapabilities === 'function') {
      const loaded = await lib.loadCapabilities({ root: deps.ROOT, cfg: deps.cfg });
      const list = Object.values(loaded?.items ?? {});
      summary = { kinds: new Set(list.map((i) => i?.can)).size, total: list.length, updatedAt: loaded?.updatedAt, items: list };
    }
    const raw = Array.isArray(summary?.items) ? summary.items : [];
    const items = raw.map((it) => {
      const ok = Number(it?.ok ?? 0) || 0;
      const failed = Number(it?.failed ?? 0) || 0;
      const denied = Number(it?.denied ?? 0) || 0;
      const denom = ok + failed + denied;
      const successRate = denom > 0 ? Math.round((ok / denom) * 100) / 100 : null;
      return {
        action: it?.action ?? null,
        name: it?.name ?? null,
        can: it?.can ?? null,
        limits: it?.limits ?? null,
        lastAt: it?.lastAt ?? null,
        lastOutcome: it?.lastOutcome ?? null,
        lastMs: it?.lastMs ?? null,
        ok, failed, denied,
        consecFails: Number(it?.consecFails ?? 0) || 0,
        successRate
      };
    }).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
    deps.sendJson({
      ok: true,
      generatedAt,
      updatedAt: summary?.updatedAt ?? generatedAt,
      kinds: Number(summary?.kinds) || items.length,
      items
    });
  } catch (e) {
    deps.sendJson({ ok: false, items: [], error: String(e?.message ?? e) }, 200);
  }
  return;
};

export const __deps = ["RESOURCE_STATES","ROOT","STATE_DIR","buildResourceView","buildView","cfg","classifyResource","decidePermission","fs","latestDiaryFile","path","readArtifact","readBody","readPermissionQueue","readResourceSnapshot","resolveViewConfig","runLayeredRegression","sendJson"];
