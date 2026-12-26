// /api/socialV2/memory 族（2026-12-13 从 bridge.js 的 1 万行匿名处理器里搬出，第十刀）
//
// 六个端点：GET memory-stats / POST memory-append / POST memory-update / GET memory /
// POST memory-remove / POST memory-clear。
//
// 为什么挑这一族：
//   · 边界干净 —— 六个端点只碰 st 上的四块记忆（activeTopics / pendingThoughts /
//     memberImpressions / profile），业务算法（append/format/decay/reinforce）本来就在别的模块，
//     这里只剩「校验 → 改 st → 保存 → 回包」。
//   · 但错了照样静默 —— 记忆写重复了她会反复提同一件事，写丢了她会「忘了刚说过的话」，
//     而接口一律 200。所以每个校验分支的文案与状态码在这里逐一保留，不做「优化」。
//   · 有一处安全边界必须留在原地：memberImpressions 的 key 来自用户可控的名字，
//     '__proto__' / 'constructor' / 'prototype' 和「从 Object.prototype 继承来的名字」
//     都必须在写入前挡住（否则往函数对象上写 traits，JSON.stringify 静默丢掉 → 数据丢失）。
//
// 结构：每个端点一个顶层函数（都 <100 行，符合 ESLint 50 行 / godlint 100 行的口径），
// 工厂只做 method+path → 函数的分发。依赖全部由调用方注入，行为与搬出来之前逐字一致。

const CATEGORIES = ['activeTopic', 'pendingThought', 'memberImpression', 'profile'];
const CATEGORY_ERR = 'category 必须是 activeTopic / pendingThought / memberImpression / profile';
const BAD_NAMES = ['__proto__', 'constructor', 'prototype'];

/** 三道 AI 通道闸：token、模式允许范围、工具开关。控制台（无 token）一律放行。 */
function guardAgent(deps, req, key, tool) {
  const { sendJson, agentTokenOk, v2SessionAllowed, v2ToolEnabled } = deps;
  if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
  if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
  if (req.headers['x-agent-token'] && !v2ToolEnabled('memory')) { sendJson({ ok: false, error: `工具未启用：${tool}` }, 403); return true; }
  return false;
}

// ── 记忆区观测：库多大、每轮注进去多少、有没有被压 ─────────────
async function memoryStats(deps, req, url) {
  const { sendJson, agentTokenOk, experienceConfig, readInjectStats, loadExperiences, effectiveMaxItems, stateDir } = deps;
  const key = String(url.searchParams.get('key') ?? '').trim();
  if (key && req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  const ecfg = experienceConfig();
  const stats = readInjectStats(stateDir, { limit: Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50)) });
  const store = loadExperiences(stateDir, ecfg);
  sendJson({
    ok: true,
    capacity: {
      items: store.items.length,
      maxItems: effectiveMaxItems(stateDir, ecfg),
      configMaxItems: Number(ecfg.maxItems) || 0,
      hardCap: ecfg.maxItemsHardCap,
      floor: ecfg.minItemsFloor
    },
    inject: {
      budget: ecfg.memoryInjectBudgetChars,
      expBlockMax: ecfg.injectMaxChars,
      topN: ecfg.injectTopN,
      rounds: stats.count,
      avgExpChars: stats.avgExpChars,
      peakExpChars: stats.peakExpChars,
      avgMemChars: stats.avgMemChars,
      peakMemChars: stats.peakMemChars,
      avgTotalChars: stats.avgTotalChars,
      peakTotalChars: stats.peakTotalChars,
      squeezed: stats.squeezed,
      overBudget: stats.overBudget,
      recent: Array.isArray(stats.rows) ? stats.rows.slice(-10) : []
    }
  });
}

async function memoryAppend(deps, req) {
  const { sendJson, readBody, getSocialV2State, appendMemoryV2, formatMemoryV2 } = deps;
  const body = await readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  const content = String(body.content ?? '').trim();
  const extra = body.extra && typeof body.extra === 'object' ? body.extra : {};
  if (!key || !category || !content) { sendJson({ ok: false, error: 'key/category/content 不能为空' }, 400); return; }
  if (!CATEGORIES.includes(category)) { sendJson({ ok: false, error: CATEGORY_ERR }, 400); return; }
  if (category === 'memberImpression' && !String(extra.target || '').trim()) { sendJson({ ok: false, error: 'memberImpression 需要 extra.target 指定群友名字' }, 400); return; }
  if (guardAgent(deps, req, key, 'qq_memory_append')) return;
  const st = getSocialV2State(key);
  appendMemoryV2(st, category, content, extra);
  sendJson({ ok: true, key, category, content, memory: formatMemoryV2(st) });
}

// 四类记忆各自的「按原值编辑」语义；超过 50 条印象按 lastSeenAt 淘汰。
function applyMemoryUpdate(deps, st, ctx) {
  const { sendJson, splitTraitText } = deps;
  const { category, oldContent, newContent, cleanNewExtra } = ctx;
  if (category === 'activeTopic' && Array.isArray(st.activeTopics)) {
    const idx = st.activeTopics.findIndex((t) => String(t?.text ?? '') === oldContent);
    if (idx < 0) { sendJson({ ok: false, error: '找不到要编辑的 activeTopic' }, 404); return false; }
    if (newContent !== undefined) st.activeTopics[idx].text = newContent.slice(0, 200);
    if (cleanNewExtra.pendingQuestion !== undefined) st.activeTopics[idx].pendingQuestion = String(cleanNewExtra.pendingQuestion).slice(0, 200);
    if (Array.isArray(cleanNewExtra.participants)) st.activeTopics[idx].participants = cleanNewExtra.participants.map(String).slice(0, 10);
    return true;
  }
  if (category === 'pendingThought' && Array.isArray(st.pendingThoughts)) {
    const idx = st.pendingThoughts.findIndex((t) => String(t?.text ?? '') === oldContent);
    if (idx < 0) { sendJson({ ok: false, error: '找不到要编辑的 pendingThought' }, 404); return false; }
    if (newContent !== undefined) st.pendingThoughts[idx].text = newContent.slice(0, 200);
    if (cleanNewExtra.motivation !== undefined) st.pendingThoughts[idx].motivation = String(cleanNewExtra.motivation).slice(0, 50);
    if (cleanNewExtra.expiresAtMs !== undefined) st.pendingThoughts[idx].expiresAt = Date.now() + Math.max(0, Number(cleanNewExtra.expiresAtMs) || 0);
    return true;
  }
  if (category === 'memberImpression' && st.memberImpressions && typeof st.memberImpressions === 'object') {
    return applyImpressionUpdate(deps, st, ctx, splitTraitText);
  }
  if (category === 'profile' && st.profile && typeof st.profile === 'object') {
    // 档案编辑：按原值精确替换；不传 newContent 视为删除该条。
    const p = st.profile;
    const hitText = String(oldContent || '');
    let hit = false;
    for (const k of ['name', 'nickname', 'birthday', 'address']) {
      if (p[k] === hitText) {
        if (newContent !== undefined) p[k] = String(newContent).slice(0, 200); else delete p[k];
        hit = true;
      }
    }
    for (const k of ['likes', 'dislikes', 'facts']) {
      if (!Array.isArray(p[k])) continue;
      const i = p[k].indexOf(hitText);
      if (i >= 0) {
        if (newContent !== undefined) p[k][i] = String(newContent).slice(0, 200); else p[k].splice(i, 1);
        hit = true;
      }
    }
    if (!hit) { sendJson({ ok: false, error: '找不到要编辑的档案条目' }, 404); return false; }
    p.updatedAt = Date.now();
    return true;
  }
  return true;
}

function applyImpressionUpdate(deps, st, ctx, splitTraitText) {
  const { sendJson } = deps;
  const { newContent, cleanNewExtra, target: oldTarget } = ctx;
  if (BAD_NAMES.includes(oldTarget)) { sendJson({ ok: false, error: '非法的群友名字' }, 400); return false; }
  // 必须命中**已有**条目（own property）：否则任意 target 都能凭空建一条，
  // 而 'toString'/'valueOf' 这类名字会从 Object.prototype 上取到继承来的函数，
  // 往函数对象上写 traits —— JSON.stringify 又会把它整个丢掉（静默数据丢失）。
  if (!Object.prototype.hasOwnProperty.call(st.memberImpressions, oldTarget)) {
    sendJson({ ok: false, error: '找不到要编辑的群友印象（新印象请用 qq_memory_append 添加）' }, 404);
    return false;
  }
  const im = st.memberImpressions[oldTarget];
  const newTarget = String(cleanNewExtra.target || oldTarget).trim().slice(0, 64);
  if (!newTarget || BAD_NAMES.includes(newTarget)) { sendJson({ ok: false, error: '非法的群友名字' }, 400); return false; }
  if (newContent !== undefined) {
    // C10：人工编辑视为高置信（conf=3），解析在 impression-trait 模块里。
    im.traits = splitTraitText(newContent);
  }
  if (cleanNewExtra.interactionCount !== undefined) im.interactionCount = Math.max(0, Number(cleanNewExtra.interactionCount) || 0);
  if (newTarget !== oldTarget) delete st.memberImpressions[oldTarget];
  st.memberImpressions[newTarget] = im;
  // 与控制台/AI 的 append 路径保持一致：条目数上限 50，超了按 lastSeenAt 淘汰最旧，
  // 否则 memory-update 能无限塞名字（每次 1MB 请求 → 状态文件与每轮 prompt 一起膨胀）。
  const impressionEntries = Object.entries(st.memberImpressions);
  if (impressionEntries.length > 50) {
    impressionEntries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0));
    for (let i = 0; i < impressionEntries.length - 50; i += 1) delete st.memberImpressions[impressionEntries[i][0]];
  }
  return true;
}

async function memoryUpdate(deps, req) {
  const { sendJson, readBody, getSocialV2State, saveSocialV2State, formatMemoryV2, redactKnownTokensOnly } = deps;
  const body = await readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  const oldContent = String(body.oldContent ?? '').trim();
  const target = redactKnownTokensOnly(String(body.target ?? '').trim());
  const newContent = body.newContent !== undefined && body.newContent !== null ? redactKnownTokensOnly(String(body.newContent).trim()) : undefined;
  const newExtra = body.newExtra && typeof body.newExtra === 'object' && !Array.isArray(body.newExtra) ? body.newExtra : {};
  const redactExtra = (v) => redactKnownTokensOnly(String(v ?? '')).trim();
  const cleanNewExtra = {
    ...newExtra,
    pendingQuestion: newExtra.pendingQuestion !== undefined ? redactExtra(newExtra.pendingQuestion) : undefined,
    participants: Array.isArray(newExtra.participants) ? newExtra.participants.map((p) => redactExtra(p)) : undefined,
    motivation: newExtra.motivation !== undefined ? redactExtra(newExtra.motivation) : undefined,
    target: newExtra.target !== undefined ? redactExtra(newExtra.target) : undefined
  };
  if (!key || !category) { sendJson({ ok: false, error: 'key/category 不能为空' }, 400); return; }
  if (!CATEGORIES.includes(category)) { sendJson({ ok: false, error: CATEGORY_ERR }, 400); return; }
  if (category === 'memberImpression' && !target) { sendJson({ ok: false, error: 'memberImpression 需要 target 指定原群友名字' }, 400); return; }
  if (category !== 'memberImpression' && !oldContent) { sendJson({ ok: false, error: '该类别需要 oldContent 指定要编辑的记忆内容' }, 400); return; }
  if (guardAgent(deps, req, key, 'qq_memory_*')) return;
  const st = getSocialV2State(key);
  if (!applyMemoryUpdate(deps, st, { category, oldContent, newContent, cleanNewExtra, target })) return;
  saveSocialV2State();
  sendJson({ ok: true, key, category, memory: formatMemoryV2(st) });
}

async function memoryQuery(deps, req, url) {
  const { sendJson, getSocialV2State, saveSocialV2State, formatMemoryV2, forgetConfig,
    decayTopics, decayImpressions, reinforceMemory, isImpressionDueForReinforcement } = deps;
  const key = String(url.searchParams.get('key') ?? '').trim();
  const category = String(url.searchParams.get('category') ?? '').trim();
  if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (guardAgent(deps, req, key, 'qq_memory_query')) return;
  const st = getSocialV2State(key);
  // 遗忘机制：主动查询 = 「认真回想」，被查到的记忆强度回升（reinforceOnQuery > reinforceOnWake）。
  const memFc = forgetConfig();
  if (memFc.enabled) {
    let memDirty = decayTopics(st.activeTopics, memFc);
    if (decayImpressions(st.memberImpressions, memFc)) memDirty = true;
    const recallTopics = !category || category === 'activeTopic';
    const recallImpressions = !category || category === 'memberImpression';
    if (recallTopics) {
      for (const t of Array.isArray(st.activeTopics) ? st.activeTopics : []) {
        if (reinforceMemory(t, memFc.topicHalfLifeMs, memFc.reinforceOnQuery)) memDirty = true;
      }
    }
    if (recallImpressions) {
      for (const im of Object.values(st.memberImpressions || {})) {
        // 与唤醒路径同一守卫：主动回想也不能把久未见面的人从遗忘曲线里救回。
        if (!isImpressionDueForReinforcement(im, memFc.impressionHalfLifeMs)) continue;
        if (reinforceMemory(im, memFc.impressionHalfLifeMs, memFc.reinforceOnQuery)) memDirty = true;
      }
    }
    if (memDirty) saveSocialV2State();
  }
  const raw = {
    activeTopics: Array.isArray(st.activeTopics) ? st.activeTopics.slice(-20) : [],
    pendingThoughts: Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => !t.expiresAt || Date.now() < t.expiresAt).slice(-20) : [],
    memberImpressions: st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {},
    profile: st.profile && typeof st.profile === 'object' ? st.profile : {}
  };
  if (category === 'activeTopic') {
    raw.pendingThoughts = [];
    raw.memberImpressions = {};
    raw.profile = {};
  } else if (category === 'pendingThought') {
    raw.activeTopics = [];
    raw.memberImpressions = {};
    raw.profile = {};
  } else if (category === 'memberImpression') {
    raw.activeTopics = [];
    raw.pendingThoughts = [];
    raw.profile = {};
  } else if (category === 'profile') {
    raw.activeTopics = [];
    raw.pendingThoughts = [];
    raw.memberImpressions = {};
  }
  sendJson({ ok: true, key, category, formatted: formatMemoryV2({ ...st, ...raw }, memFc), raw });
}

async function memoryRemove(deps, req) {
  const { sendJson, readBody, getSocialV2State, saveSocialV2State, formatMemoryV2 } = deps;
  const body = await readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  const content = String(body.content ?? '').trim();
  const target = String(body.target ?? '').trim();
  if (!key || !category) { sendJson({ ok: false, error: 'key/category 不能为空' }, 400); return; }
  if (!CATEGORIES.includes(category)) { sendJson({ ok: false, error: CATEGORY_ERR }, 400); return; }
  if (category === 'memberImpression' && !target) { sendJson({ ok: false, error: 'memberImpression 需要 target 指定群友名字' }, 400); return; }
  if (category === 'memberImpression' && BAD_NAMES.includes(target)) { sendJson({ ok: false, error: '非法的群友名字' }, 400); return; }
  if (category !== 'memberImpression' && !content) { sendJson({ ok: false, error: '该类别需要 content 指定要删除的记忆内容' }, 400); return; }
  if (guardAgent(deps, req, key, 'qq_memory_remove')) return;
  const st = getSocialV2State(key);
  if (category === 'activeTopic' && Array.isArray(st.activeTopics)) {
    st.activeTopics = st.activeTopics.filter((t) => String(t?.text ?? '') !== content);
  } else if (category === 'pendingThought' && Array.isArray(st.pendingThoughts)) {
    st.pendingThoughts = st.pendingThoughts.filter((t) => String(t?.text ?? '') !== content);
  } else if (category === 'memberImpression' && st.memberImpressions && typeof st.memberImpressions === 'object') {
    delete st.memberImpressions[target];
  } else if (category === 'profile' && st.profile && typeof st.profile === 'object') {
    const p = st.profile;
    for (const k of ['name', 'nickname', 'birthday', 'address']) {
      if (p[k] === content) delete p[k];
    }
    for (const k of ['likes', 'dislikes', 'facts']) {
      if (Array.isArray(p[k])) p[k] = p[k].filter((x) => String(x) !== content);
    }
  }
  saveSocialV2State();
  sendJson({ ok: true, key, category, memory: formatMemoryV2(st) });
}

async function memoryClear(deps, req) {
  const { sendJson, readBody, getSocialV2State, saveSocialV2State, formatMemoryV2 } = deps;
  const body = await readBody();
  const key = String(body.key ?? '').trim();
  const category = String(body.category ?? '').trim();
  if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (category && !CATEGORIES.includes(category)) { sendJson({ ok: false, error: CATEGORY_ERR }, 400); return; }
  if (guardAgent(deps, req, key, 'qq_memory_clear')) return;
  const st = getSocialV2State(key);
  if (!category || category === 'activeTopic') st.activeTopics = [];
  if (!category || category === 'pendingThought') st.pendingThoughts = [];
  if (!category || category === 'memberImpression') st.memberImpressions = {};
  if (!category || category === 'profile') st.profile = {};
  saveSocialV2State();
  sendJson({ ok: true, key, category: category || 'all', memory: formatMemoryV2(st) });
}

const ROUTES = {
  'GET /api/socialV2/memory-stats': memoryStats,
  'POST /api/socialV2/memory-append': memoryAppend,
  'POST /api/socialV2/memory-update': memoryUpdate,
  'GET /api/socialV2/memory': memoryQuery,
  'POST /api/socialV2/memory-remove': memoryRemove,
  'POST /api/socialV2/memory-clear': memoryClear,
};

/**
 * @param {object} deps 见 bridge.js 里的注入处；全部行为由调用方提供。
 * @returns {(ctx:{req:object,url:URL})=>Promise<boolean>} 返回 true 表示已处理
 */
export function createMemoryRoutes(deps) {
  return async function handleMemoryRoutes({ req, url }) {
    const fn = ROUTES[`${req.method} ${url.pathname}`];
    if (!fn) return false;
    await fn(deps, req, url);
    return true;
  };
}