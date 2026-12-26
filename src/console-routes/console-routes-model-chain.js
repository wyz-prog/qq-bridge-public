// createModelChainRoutes：由 AST 切段器从 bridge.js 搬出的端点族（'/api/model-health' / '/api/model-picker' / '/api/model-chain/clear-quarantine' / '/api/model-chain/quarantine' / '/api/model-chain' / '/api/persona-train' / '/api/persona-train/run' / '/api/diagnostics/hfapi-models'）
// 依赖全部走 deps.*（按引用注入）；返回 { 'METHOD /path': handler }，命中即已处理。
// 唯一一处被改写的语句：原文 modelSelectionEpoch += 1（bridge 里 main() 作用域的 let）改成
// deps.bumpModelSelectionEpoch()，由 bridge 传入 () => { modelSelectionEpoch += 1; }，语义不变。
// 等价性由 D:/agent-data/verify-all.mjs 逐行校验（含这处替换）。

export function createModelChainRoutes(deps) {
  return {
    'GET /api/model-health': (ctx) => H0(deps, ctx),
    'GET /api/model-picker': (ctx) => H1(deps, ctx),
    'POST /api/model-chain/clear-quarantine': (ctx) => H2(deps, ctx),
    'POST /api/model-chain/quarantine': (ctx) => H3(deps, ctx),
    'GET /api/model-chain': (ctx) => H4(deps, ctx),
    'GET /api/persona-train': (ctx) => H5(deps, ctx),
    'POST /api/persona-train/run': (ctx) => H6(deps, ctx),
    'GET /api/diagnostics/hfapi-models': (ctx) => H7(deps, ctx),
  };
}

const H0 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  // concurrency 是 2026-11-07 加的并发视图（每档上限 / 当前占用 / 是否满员 / 惩罚到期时间），
  // 让「模型不够分」这件事能直接看出来，而不是只能从 1302 日志里猜。
  deps.sendJson({ ...deps.healthSnapshot(), concurrency: deps.concurrencySnapshot(), rate: deps.chainRate.snapshot({ cfg: deps.cfg }) });
  return;
};

const H1 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  deps.sendJson(deps.modelPickerSnapshot());
  return;
};

// H2（clear-quarantine）与 H3（quarantine）共用：读 JSON body + 取 tier/provider。
// 为什么单独一份：两处逐字相同，克隆门禁会点名；改一处忘另一处就是「手动隔离能设不能解」。
const readQuarantineBody = async (req) => {
  let rawBody = '';
  for await (const chunk of req) rawBody += chunk;
  let payload = {};
  try { payload = JSON.parse(rawBody || '{}'); } catch { payload = {}; }
  return {
    payload,
    wantTier: String(payload.tier || '').trim(),
    wantProvider: String(payload.provider || '').trim(),
  };
};

const H2 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return;
  const { wantTier, wantProvider } = await readQuarantineBody(req);
  if (!wantTier && !wantProvider) {
    deps.sendJson({ ok: false, error: '需要 tier 或 provider' }, 400);
    return;
  }
  const hit = (t) => (wantTier ? t === wantTier : deps.providerOf(t) === wantProvider);
  const cleared = { tiers: [], providers: [], cooldowns: [] };
  for (const t of [...deps.modelTierQuarantine.keys()]) {
    if (!hit(t)) continue;
    deps.modelTierQuarantine.delete(t); deps.tierQuotaStrikes.delete(t); deps.modelTierFailAt.delete(t);
    cleared.tiers.push(t);
  }
  for (const t of [...deps.modelTierCooldown.keys()]) {
    if (!hit(t)) continue;
    deps.modelTierCooldown.delete(t);
    cleared.cooldowns.push(t);
  }
  for (const p of [...deps.modelProviderQuarantine.keys()]) {
    if (wantProvider && p !== wantProvider) continue;
    if (wantTier && deps.providerOf(wantTier) !== p) continue;
    deps.modelProviderQuarantine.delete(p);
    cleared.providers.push(p);
  }
  deps.saveModelChainState();
  deps.bumpModelSelectionEpoch();
  deps.log(`[modelChain] 手动解除隔离：档位 ${cleared.tiers.join(',') || '—'}｜厂商 ${cleared.providers.join(',') || '—'}｜冷却 ${cleared.cooldowns.length} 个（来源 ${String(req.headers['x-restart-source'] || 'console')}）`);
  deps.sendJson({ ok: true, cleared });
  return;
};

const H3 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return;
  const { payload, wantTier, wantProvider } = await readQuarantineBody(req);
  const mins = Number(payload.minutes) || 0;
  const why = String(payload.reason || '手动置隔离').slice(0, 160);
  if ((!wantTier && !wantProvider) || mins <= 0) {
    deps.sendJson({ ok: false, error: '需要 tier 或 provider，且 minutes > 0' }, 400);
    return;
  }
  const until = Date.now() + mins * 60_000;

  const tiers = wantTier
    ? [wantTier]
    : [...new Set(deps.tiersOfProvider(wantProvider).map((s) => s.tier))];
  for (const t of tiers) {
    deps.modelTierQuarantine.set(t, until);
    deps.tierQuotaStrikes.set(t, (deps.tierQuotaStrikes.get(t) || 0) + 1);
    deps.modelTierCooldown.delete(t);
  }
  deps.saveModelChainState();
  deps.bumpModelSelectionEpoch();
  deps.log(`[modelChain] 手动置隔离 ${Math.round(mins)} 分钟（至 ${new Date(until).toLocaleString('zh-CN')}）：${tiers.join(', ') || '—'}｜原因 ${why}`);
  deps.sendJson({ ok: true, tiers, until });
  return;
};

const H4 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  try {
    const now = Date.now();
    const chainState = deps.readJsonSafe(deps.MODEL_CHAIN_STATE_PATH, {}) || {};
    const quotaState = deps.readJsonSafe(deps.QUOTA_MONITOR_PATH, {}) || {};
    const quotaTiers = quotaState.tiers && typeof quotaState.tiers === 'object' ? quotaState.tiers : {};
    // 健康分复用 /api/model-health 的同一份快照，避免两处口径漂移。
    let healthMap = new Map();
    try {
      const snap = deps.healthSnapshot();
      healthMap = new Map((snap.tiers || []).map((t) => [t.tier, t]));
    } catch { /* 健康快照异常不影响额度与链信息 */ }
    const tierInfo = (tier) => {
      const q = quotaTiers[tier] || {};
      const h = healthMap.get(tier) || {};
      const until = Math.max(Number(deps.modelTierQuarantine.get(tier) || 0), Number(deps.modelTierCooldown.get(tier) || 0));
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
      return {
        tier,
        kind: q.kind || '',
        detail: q.detail || '',
        ratio: num(q.ratio),
        reqUsed: num(q.reqUsed),
        reqLimit: num(q.reqLimit),
        // 2026-11-15：能查到余额/积分的档位，把数字一并给前端，
        // 让「模型链」写「积分余额 900」而不是「可用」。
        balance: num(q.balance),
        balanceTotal: num(q.balanceTotal),
        balanceUnit: String(q.balanceUnit || ''),
        balanceExpireAt: String(q.balanceExpireAt || ''),
        // 2026-11-17：果办这类「每日签到当天清零」的池，余额是分组批次的，
        // 只存一个总余额会让促销以为「没有临期积分」。批次清单一起落盘。
        ...(Array.isArray(q.balanceBatches) && q.balanceBatches.length ? { balanceBatches: q.balanceBatches } : {}),
        // 2026-11-15：积分数字的新鲜度（实时 / 缓存时间），前端据此标「缓存 12 分钟前」。
        balanceLive: !!q.balanceLive,
        balanceCacheAt: Number(q.balanceCacheAt) || 0,
        probedAt: Number(q.at) || 0,
        score: num(h.score),
        streakOk: Number(h.streakOk) || 0,
        streakBad: Number(h.streakBad) || 0,
        blocked: typeof deps.isTierBlocked === 'function' ? !!deps.isTierBlocked(tier) : until > now,
        blockedUntil: until > now ? until : 0,
      };
    };
    const chainRows = (chain) => (Array.isArray(chain) ? chain : []).map((e, i) => ({
      index: i,
      ...tierInfo(`${e.provider}/${e.model}`),
    }));
    // 1) 实际在用的会话：state.sessions 是权威映射；model-chain-state.json 的 keys
    //    只有「降过级/被显式设过光标」的会话，两者取并集才不会漏掉停在链头的会话。
    const keySet = new Set(Object.keys(deps.state?.sessions || {}));
    for (const k of Object.keys(chainState.keys || {})) keySet.add(k);
    const sessions = [...keySet].sort().map((key) => {
      let chain = [];
      try { chain = deps.resolveModelChain(key); } catch { chain = []; }
      const idx = typeof deps.modelChainIndexOf === 'function' ? deps.modelChainIndexOf(key) : 0;
      const cur = chain[idx];
      const rec = chainState.keys?.[key] || {};
      return {
        key,
        index: idx,
        chainLength: chain.length,
        currentTier: cur ? `${cur.provider}/${cur.model}` : '',
        demotedAt: Number(rec.demotedAt) || 0,
      };
    });
    // 2) 链结构：群聊 / 私聊 / 内部任务 / 杂活，各取一条代表 key 走真实解析函数。
    const profiles = [
      { id: 'group', label: '群聊链', probeKey: 'group:0' },
      { id: 'private', label: '私聊链', probeKey: `private:${String(deps.cfg.ownerQQ ?? '') || '0'}` },
      { id: 'internal', label: '内部任务链', probeKey: 'internal:0' },
    ].map((p) => {
      let chain = [];
      try { chain = deps.resolveModelChain(p.probeKey); } catch { chain = []; }
      const used = sessions.filter((s) => String(s.key).split(':')[0] === p.id);
      const curSet = new Set(used.map((s) => Number(s.index)));
      const curIdx = used.length ? Math.min(...curSet) : null;
      return {
        id: p.id,
        label: p.label,
        currentIndex: curIdx,
        sessionCount: used.length,
        currentIndexes: [...curSet].sort((a, b) => a - b),
        tiers: chainRows(chain).map((t) => ({
          ...t,
          current: curSet.has(t.index),
          // 这一档此刻被哪些会话占着（视频里「sk-…32ac 回答中」那层语义，
          // 桥接能诚实给出的粒度是会话级，不是 DSH 内部的 Key 级）。
          currentKeys: used.filter((s) => Number(s.index) === t.index).map((s) => s.key),
        })),
      };
    });
    try {
      const hk = Array.isArray(deps.cfg.dsh?.housekeepingChain) ? deps.cfg.dsh.housekeepingChain : [];
      if (hk.length) {
        profiles.push({
          id: 'housekeeping',
          label: '杂活链',
          currentIndex: null,
          sessionCount: 0,
          currentIndexes: [],
          tiers: chainRows(hk.map((e) => ({ provider: String(e.provider), model: String(e.model) })))
            .map((t) => ({ ...t, current: false, currentKeys: [] })),
        });
      }
    } catch { /* 没配杂活链就不显示 */ }
    // 3) 健康摘要：只要「哪几档有问题」，页面一眼看出红点在哪；正常时不堆数字。
    const allTiers = new Map();
    for (const p of profiles) {
      for (const t of p.tiers || []) if (!allTiers.has(t.tier)) allTiers.set(t.tier, t);
    }
    const issues = [...allTiers.values()]
      .filter((t) => t.blocked || t.kind === 'quota' || t.kind === 'hard' || t.kind === 'fail' || Number(t.streakBad) >= 2)
      .map((t) => ({
        tier: t.tier,
        kind: t.kind,
        blocked: !!t.blocked,
        blockedUntil: Number(t.blockedUntil) || 0,
        streakBad: Number(t.streakBad) || 0,
      }));
    const stats = { sessions: sessions.length, issues };
    deps.sendJson({
      ok: true,
      at: now,
      stats,
      profiles,
      sources: {
        chainSavedAt: Number(chainState.savedAt) || 0,
        quotaProbeAt: Number(quotaState.lastRunAt) || 0,
      },
    });
  } catch (e) {
    deps.sendJson({ ok: false, error: `模型链快照读取失败：${e?.message ?? e}` }, 500);
  }
  return;
};

const H5 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  try {
    const mod = await deps.loadPersonaTrain();
    deps.sendJson(mod.buildDashboard());
  } catch (error) {
    deps.sendJson({ ok: false, error: String((error && error.message) || error) }, 500);
  }
  return;
};

const H6 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return;
  try {
    const script = deps.path.resolve(deps.__dirname, '..', 'scripts', 'persona-train.mjs');
    if (!deps.fs.existsSync(script)) { deps.sendJson({ ok: false, error: '训练脚本不存在' }, 500); return; }
    const child = deps.spawn(process.execPath, [script, 'daily', '--force'], {
      cwd: deps.path.resolve(deps.__dirname, '..'),
      detached: true, stdio: 'ignore', windowsHide: true
    });
    child.unref();
    deps.log('[persona-train] 控制台手动触发一次跑批');
    deps.sendJson({ ok: true, started: true, pid: child.pid ?? null });
  } catch (error) {
    deps.sendJson({ ok: false, error: String((error && error.message) || error) }, 500);
  }
  return;
};

const H7 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  // 只读诊断：用桥接进程内持有的 HFAPI_API_KEY 拉 /v1/models，只回模型元数据，绝不回显 key。
  // 用途：HFAPI 控制台菜单没有「模型」入口，新模型只能走 API；浏览器侧只有 cookie 鉴权、
  // 调 /v1/models 缺 Bearer，所以由桥接（持有 key 的进程）代拉。这同时是「模型自动探测」的基础能力。
  const key = deps.readCredential('HFAPI_API_KEY');
  if (!key) { deps.sendJson({ ok: false, error: '桥接未持有 HFAPI_API_KEY（进程环境变量与 ~/.dsh/.credentials.yaml 均无）' }, 502); return; }
  try {
    const ac = new deps.AbortController();
    const t = setTimeout(() => ac.abort(), 15000);
    const r = await deps.fetch('https://hfapi.cloud/v1/models', {
      headers: { Authorization: 'Bearer ' + key, accept: 'application/json' },
      signal: ac.signal,
    });
    clearTimeout(t);
    const txt = await r.text();
    let arr = [];
    try {
      const j = JSON.parse(txt);
      arr = Array.isArray(j.data) ? j.data
        : Array.isArray(j.models) ? j.models
        : Array.isArray(j) ? j : [];
    } catch { /* 非 JSON 时按空处理，下面会把 RAW 透出 */ }
    const models = arr
      .map((m) => ({ id: m?.id, owned_by: m?.owned_by, object: m?.object, credits: m?.credits ?? m?.pricing }))
      .filter((m) => m.id);
    deps.sendJson({
      ok: true,
      httpStatus: r.status,
      count: models.length,
      models,
      rawPreview: arr.length ? undefined : txt.slice(0, 800),
    });
  } catch (e) {
    deps.sendJson({ ok: false, error: String(e?.message ?? e) }, 502);
  }
  return;
};

export const __deps = ["AbortController","MODEL_CHAIN_STATE_PATH","QUOTA_MONITOR_PATH","__dirname","cfg","chainRate","concurrencySnapshot","fetch","fs","healthSnapshot","isTierBlocked","loadPersonaTrain","log","modelChainIndexOf","modelPickerSnapshot","modelProviderQuarantine","bumpModelSelectionEpoch","modelTierCooldown","modelTierFailAt","modelTierQuarantine","path","providerOf","readCredential","readJsonSafe","resolveModelChain","saveModelChainState","sendJson","spawn","state","tierQuotaStrikes","tiersOfProvider"];
