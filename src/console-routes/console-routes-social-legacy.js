// 仿真群友（social，一代）配置与状态：控制台「社交」页那一组端点。
//
// 2026-12-15 第 65 刀从 startConsoleServer 整段搬出，逻辑零改动：
// 返回 true = 已处理，false = 未命中，交给下游端点。
//
// 五条端点：
//   GET  /api/social          读配置 + 待汇总计数 + 各会话阶段
//   POST /api/social          写配置（一大段 clamp，见下）
//   POST /api/social/state    手动把某会话设为活跃/观望
//   POST /api/social/flush    立刻把待汇总刷掉
//   GET  /api/relations       关系网只读投影
//
// POST /api/social 的 clamp 不是洁癖，是防手滑：控制台是给老大手填数字的，
// 概率填成 5 或 min>max 都会让社交引擎按错的方式跑，而且错得很安静。
// 各段顺序有意义 —— 先删废弃字段，再统一转数字，再分别 clamp，最后交换 min/max。

export function createSocialLegacyRoutes({
  sendJson,
  readBody,
  cfg,
  ROOT,
  path,
  readConfigObject,
  atomicWriteJson,
  log,
  social,
  enterActive,
  leaveActive,
  flushSummaries,
  buildRelationsGraph,
  tierStore,
  axesStore,
  affinityStore
}) {
  // 已废弃字段：新分句逻辑不再使用，保存时统一清掉，避免旧配置残留
  const DEPRECATED_KEYS = [
    'burstProbability', 'burstMaxMessages', 'followUpEnabled', 'followUpProbability',
    'followUpDelayMinMs', 'followUpDelayMaxMs', 'followUpCooldownMs'
  ];
  // 必须是有限非负数
  const NUMERIC_KEYS = [
    'triggerProbability', 'activeCheckMinMs', 'activeCheckMaxMs', 'activeReplyDelayMinMs',
    'activeReplyDelayMaxMs', 'activeDurationMinMs', 'activeDurationMaxMs', 'idleWindowMs',
    'idleRetryProbability', 'idleRetryWaitMs', 'proactiveIdleThresholdMs', 'proactiveCheckMinMs',
    'proactiveCheckMaxMs', 'proactiveProbability', 'maxReplyChars', 'contextWindow',
    'burstIntervalMinMs', 'burstIntervalMaxMs', 'longGapMinMs', 'longGapMaxMs'
  ];
  const NONNEG_KEYS = ['burstIntervalMinMs', 'burstIntervalMaxMs', 'longGapMinMs', 'longGapMaxMs'];
  const PROB_KEYS = [
    'triggerProbability', 'idleRetryProbability', 'proactiveProbability',
    'skipProbability', 'surrenderProbability', 'longGapProbability'
  ];
  const BOOL_KEYS = ['activeDurationEnabled', 'proactiveEnabled', 'burstEnabled'];
  const RANGE_PAIRS = [
    ['activeCheckMinMs', 'activeCheckMaxMs'],
    ['activeReplyDelayMinMs', 'activeReplyDelayMaxMs'],
    ['activeDurationMinMs', 'activeDurationMaxMs'],
    ['proactiveCheckMinMs', 'proactiveCheckMaxMs'],
    ['burstIntervalMinMs', 'burstIntervalMaxMs'],
    ['longGapMinMs', 'longGapMaxMs']
  ];

  return function handleSocialLegacy({ req, url }) {
    // ── GET /api/social ───────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/social') {
      const stats = {};
      for (const [k, e] of social.pendingSummaries.entries()) stats[k] = e.items.length;
      const states = {};
      const keys = new Set([...social.states.keys(), ...social.recentMessages.keys()]);
      for (const k of keys) {
        const st = social.states.get(k);
        states[k] = { phase: st?.phase ?? 'idle' };
      }
      sendJson({ config: cfg.social, pendingSummaries: stats, states });
      return true;
    }

    // ── POST /api/social ──────────────────────────────────────────────
    if (req.method === 'POST' && url.pathname === '/api/social') {
      return (async () => {
        const body = await readBody();
        const configFile = path.join(ROOT, 'config.json');
        // fail-fast：配置文件损坏时这里直接抛，被外层 catch 收走，绝不会走到 atomicWriteJson。
        // 这就是「配置损坏绝不回写」的实现方式，不额外包 try（加了就是行为变更）。
        const file = readConfigObject(configFile);
        const merged = { ...(file.social ?? {}), ...body };
        for (const k of DEPRECATED_KEYS) delete merged[k];
        for (const k of NUMERIC_KEYS) {
          if (merged[k] !== undefined) {
            const n = Number(merged[k]);
            if (Number.isFinite(n) && n >= 0) merged[k] = n;
          }
        }
        // 分条间隔 clamp 到非负
        for (const k of NONNEG_KEYS) {
          if (merged[k] !== undefined) merged[k] = Math.max(0, Number(merged[k]) || 0);
        }
        // 概率字段 clamp 到 0~1
        for (const k of PROB_KEYS) {
          if (merged[k] !== undefined) merged[k] = Math.min(1, Math.max(0, Number(merged[k])));
        }
        // contextWindow 限制 1~100
        if (merged.contextWindow !== undefined) {
          merged.contextWindow = Math.min(100, Math.max(1, Math.round(Number(merged.contextWindow))));
        }
        // 布尔字段
        for (const k of BOOL_KEYS) {
          if (merged[k] !== undefined) merged[k] = Boolean(merged[k]);
        }
        // 范围字段保证 min <= max
        for (const [minK, maxK] of RANGE_PAIRS) {
          if (merged[minK] !== undefined && merged[maxK] !== undefined && Number(merged[minK]) > Number(merged[maxK])) {
            [merged[minK], merged[maxK]] = [merged[maxK], merged[minK]];
          }
        }
        if (Array.isArray(body.mustReplyKeywords)) merged.mustReplyKeywords = body.mustReplyKeywords.map(String);
        file.social = merged;
        atomicWriteJson(configFile, file);
        cfg.social = { ...cfg.social, ...merged };
        log('控制台：社交配置已更新');
        sendJson({ ok: true, config: cfg.social });
        return true;
      })();
    }

    // ── POST /api/social/state ────────────────────────────────────────
    if (req.method === 'POST' && url.pathname === '/api/social/state') {
      return (async () => {
        const body = await readBody();
        const key = String(body.key ?? '').trim();
        if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
        const phase = body.phase;
        if (phase === 'active') {
          // 手动进入活跃：相当于第四种触发方式，之后按正常活跃流程跑
          enterActive(key);
          log(`控制台：手动将 ${key} 设为活跃`);
          sendJson({ ok: true, key, phase: 'active' });
        } else if (phase === 'idle') {
          leaveActive(key);
          log(`控制台：手动将 ${key} 设为观望`);
          sendJson({ ok: true, key, phase: 'idle' });
        } else {
          sendJson({ ok: false, error: 'phase 必须是 active 或 idle' }, 400);
        }
        return true;
      })();
    }

    // ── POST /api/social/flush ────────────────────────────────────────
    if (req.method === 'POST' && url.pathname === '/api/social/flush') {
      return (async () => {
        const body = await readBody();
        await flushSummaries(body.key || null);
        sendJson({ ok: true });
        return true;
      })();
    }

    // ── GET /api/relations（只读投影，不写库）──────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/relations') {
      try {
        const limit = Number(url.searchParams.get('limit')) || 400;
        sendJson(buildRelationsGraph({
          limit,
          tiers: (() => { try { return tierStore.snapshot(); } catch { return []; } })(),
          axes: (() => { try { return axesStore.snapshot(); } catch { return []; } })(),
          affinity: (() => { try { return affinityStore.snapshot().people; } catch { return {}; } })()
        }));
      } catch (error) {
        sendJson({ ok: false, error: `关系网构建失败: ${error?.message ?? error}` }, 500);
      }
      return true;
    }

    return false;
  };
}