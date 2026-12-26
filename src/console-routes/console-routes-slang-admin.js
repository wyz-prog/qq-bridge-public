// createSlangAdminRoutes：由 AST 切段器从 bridge.js 搬出的端点族（黑话库管理 9 端点）
// 注意与本族已有的 src/console-routes-slang.js 区分：那个是「她自己的黑话学习」两把工具
// （/api/socialV2/slang/query、/api/socialV2/slang/submit），这一个是控制台的黑话库管理。
// 依赖全部走 deps.*（按引用注入）；返回 { 'METHOD /path': handler }，命中即已处理。
// 状态口径：slangEntries 是模块级 let 且会被整段替换（filter 结果 / 清空成 []），
// 所以 bridge 侧给的是 deps.slangState.entries 这对 getter/setter；四个 Map/Set
// （slangWindows / slangExtractionCooldowns / slangSubmitTimes / slangResearchingIds）
// 只增删元素、不整体替换，按引用注入即等价。
// 全族都会写盘（saveSlangStore）：只读降级（slangStoreWritable=false）时由 bridge 侧
// 前置守卫统一回 503，模块内不再重复判一次——两处都判会出现「模块回 ok、守卫回 503」的分叉。

export function createSlangAdminRoutes(deps) {
  return {
    'GET /api/slang': (ctx) => H0(deps, ctx),
    'POST /api/slang': (ctx) => H1(deps, ctx),
    'POST /api/slang/clear': (ctx) => H2(deps, ctx),
    'POST /api/slang/batch-delete': (ctx) => H3(deps, ctx),
    'POST /api/slang/batch-confirm': (ctx) => H4(deps, ctx),
    'POST /api/slang/batch-reject': (ctx) => H5(deps, ctx),
    'POST /api/slang/extract': (ctx) => H6(deps, ctx),
    'POST /api/slang/research': (ctx) => H7(deps, ctx),
    'POST /api/slang/config': (ctx) => H8(deps, ctx),
  };
}

const H0 = async (deps, ctx) => {
  const { url } = ctx;
  const status = url.searchParams.get('status') || '';
  const list = status ? deps.slangState.entries.filter((e) => e.status === status) : deps.slangState.entries;
  deps.sendJson({ entries: list, config: deps.cfg.slang, writable: deps.slangState.writable });
  return;
};

const H1 = async (deps, ctx) => {
  const body = await deps.readBody();
  const content = String(body.content ?? '').trim();
  if (!content) { deps.sendJson({ ok: false, error: '黑话内容不能为空' }, 400); return; }
  if (deps.slangState.entries.some((e) => e.content === content)) { deps.sendJson({ ok: false, error: `黑话「${content}」已存在` }, 400); return; }
  const entry = deps.createSlangEntry({
    content,
    meaning: String(body.meaning ?? '').trim(),
    usage: String(body.usage ?? '').trim(),
    example: String(body.example ?? '').trim(),
    risk: String(body.risk ?? '').trim(),
    sources: Array.isArray(body.sources) ? body.sources.map(String).filter(Boolean) : [],
    status: body.status === deps.SLANG_STATUS.CANDIDATE ? deps.SLANG_STATUS.CANDIDATE : deps.SLANG_STATUS.CONFIRMED,
    source: 'manual',
    evidence: Array.isArray(body.evidence) ? body.evidence : []
  });
  deps.slangState.entries.push(entry);
  deps.saveSlangStore();
  deps.log(`控制台：新增黑话「${content}」`);
  deps.sendJson({ ok: true, entry });
  return;
};

const H2 = async (deps, ctx) => {
  const body = await deps.readBody();
  const status = String(body.status ?? '').trim();
  if (status && ![deps.SLANG_STATUS.CANDIDATE, deps.SLANG_STATUS.CONFIRMED, deps.SLANG_STATUS.REJECTED].includes(status)) {
    deps.sendJson({ ok: false, error: `无效的 status：${status}，仅支持 candidate/confirmed/rejected 或留空全部删除` }, 400);
    return;
  }
  let removedCount = 0;
  if (status) {
    removedCount = deps.slangState.entries.filter((e) => e.status === status).length;
    deps.slangState.entries = deps.slangState.entries.filter((e) => e.status !== status);
  } else {
    removedCount = deps.slangState.entries.length;
    deps.slangState.entries = [];
    // 清空所有时同步清掉待提取窗口和冷却，避免“删了又回来”
    deps.slangWindows.clear();
    deps.slangExtractionCooldowns.clear();
    deps.slangSubmitTimes.clear();
    deps.slangResearchingIds.clear();
  }
  deps.saveSlangStore();
  deps.log(`控制台：清空黑话 ${removedCount} 条${status ? `（${status}）` : ''}`);
  deps.sendJson({ ok: true, removedCount });
  return;
};

const H3 = async (deps, ctx) => {
  const body = await deps.readBody();
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
  const status = String(body.status ?? '').trim();
  if (ids.length) {
    const idSet = new Set(ids);
    const before = deps.slangState.entries.length;
    deps.slangState.entries = deps.slangState.entries.filter((e) => !idSet.has(e.id));
    const removedCount = before - deps.slangState.entries.length;
    if (!removedCount) { deps.sendJson({ ok: false, error: '没有匹配到要删除的黑话' }, 404); return; }
    deps.saveSlangStore();
    deps.log(`控制台：批量删除黑话 ${removedCount} 条`);
    deps.sendJson({ ok: true, removedCount });
    return;
  }
  if (status && ![deps.SLANG_STATUS.CANDIDATE, deps.SLANG_STATUS.CONFIRMED, deps.SLANG_STATUS.REJECTED].includes(status)) {
    deps.sendJson({ ok: false, error: `无效的 status：${status}` }, 400);
    return;
  }
  if (!status) { deps.sendJson({ ok: false, error: '请提供 ids 或 status' }, 400); return; }
  const removedCount = deps.slangState.entries.filter((e) => e.status === status).length;
  deps.slangState.entries = deps.slangState.entries.filter((e) => e.status !== status);
  deps.saveSlangStore();
  deps.log(`控制台：批量删除黑话 ${removedCount} 条（${status}）`);
  deps.sendJson({ ok: true, removedCount });
  return;
};

const H4 = async (deps, ctx) => {
  const body = await deps.readBody();
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
  if (!ids.length) { deps.sendJson({ ok: false, error: '请选择要确认的黑话' }, 400); return; }
  let confirmedCount = 0;
  let skippedCount = 0;
  const skipped = [];
  for (const id of ids) {
    const idx = deps.slangState.entries.findIndex((e) => e.id === id);
    if (idx < 0) { skippedCount++; skipped.push({ id, reason: '不存在' }); continue; }
    const entry = deps.slangState.entries[idx];
    if (entry.status !== deps.SLANG_STATUS.CANDIDATE) { skippedCount++; skipped.push({ id, content: entry.content, reason: '不是候选' }); continue; }
    if (!entry.meaning || !String(entry.meaning).trim()) { skippedCount++; skipped.push({ id, content: entry.content, reason: '缺少含义' }); continue; }
    entry.status = deps.SLANG_STATUS.CONFIRMED;
    entry.updatedAt = new Date().toISOString();
    confirmedCount++;
  }
  if (confirmedCount) deps.saveSlangStore();
  deps.log(`控制台：批量确认黑话 ${confirmedCount} 条，跳过 ${skippedCount} 条`);
  deps.sendJson({ ok: true, confirmedCount, skippedCount, skipped: skipped.slice(0, 20) });
  return;
};

const H5 = async (deps, ctx) => {
  const body = await deps.readBody();
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
  if (!ids.length) { deps.sendJson({ ok: false, error: '请选择要拒绝的黑话' }, 400); return; }
  let rejectedCount = 0;
  for (const id of ids) {
    const idx = deps.slangState.entries.findIndex((e) => e.id === id);
    if (idx < 0) continue;
    const entry = deps.slangState.entries[idx];
    if (entry.status === deps.SLANG_STATUS.REJECTED) continue;
    entry.status = deps.SLANG_STATUS.REJECTED;
    entry.updatedAt = new Date().toISOString();
    rejectedCount++;
  }
  if (rejectedCount) deps.saveSlangStore();
  deps.log(`控制台：批量拒绝黑话 ${rejectedCount} 条`);
  deps.sendJson({ ok: true, rejectedCount });
  return;
};

const H6 = async (deps, ctx) => {
  if (deps.cfg.slang?.enabled === false) { deps.sendJson({ ok: false, error: '黑话学习已关闭（slang.enabled=false）' }, 400); return; }
  const body = await deps.readBody();
  const key = String(body.key ?? '').trim();
  if (key && deps.slangWindows.has(key)) {
    deps.queueSlangTask(() => deps.runSlangExtraction(key));
    deps.sendJson({ ok: true, key });
  } else {
    const firstKey = deps.slangWindows.keys().next().value;
    if (!firstKey) { deps.sendJson({ ok: false, error: '当前没有可学习消息窗口' }, 400); return; }
    deps.queueSlangTask(() => deps.runSlangExtraction(firstKey));
    deps.sendJson({ ok: true, key: firstKey });
  }
  return;
};

const H7 = async (deps, ctx) => {
  if (deps.cfg.slang?.enabled === false) { deps.sendJson({ ok: false, error: '黑话学习已关闭（slang.enabled=false）' }, 400); return; }
  const body = await deps.readBody();
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  // 手动「研究全部候选」不再把 1700 条一次性塞进学习会话（每批 3 条、单批 120 秒，
  // 等于排几百个 turn）。只挑真正待研究（没释义）的，按出现次数取前 50 条。
  const candidates = ids.length
    ? deps.slangState.entries.filter((e) => ids.includes(e.id) && e.status === deps.SLANG_STATUS.CANDIDATE)
    : deps.slangState.entries
      .filter((e) => e.status === deps.SLANG_STATUS.CANDIDATE && !e.meaning)
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, 50);
  if (!candidates.length) { deps.sendJson({ ok: false, error: '没有可研究的候选黑话' }, 400); return; }
  deps.queueSlangTask(() => deps.runSlangResearch(candidates));
  deps.sendJson({ ok: true, count: candidates.length });
  return;
};

const H8 = async (deps, ctx) => {
  const body = await deps.readBody();
  const oldPreset = deps.cfg.slang?.learnerPreset;
  const oldWorkspaceTitle = deps.cfg.slang?.workspaceTitle;
  const configFile = deps.path.join(deps.ROOT, 'config.json');
  const file = deps.readConfigObject(configFile);
  const merged = { ...(file.slang ?? {}), ...body };
  if (typeof merged.enabled === 'boolean') merged.enabled = merged.enabled;
  else if (merged.enabled !== undefined) merged.enabled = merged.enabled === true;
  if (merged.extractMinMessages !== undefined) merged.extractMinMessages = Math.max(1, Math.round(Number(merged.extractMinMessages) || 1));
  if (merged.extractCooldownMs !== undefined) merged.extractCooldownMs = Math.max(0, Math.round(Number(merged.extractCooldownMs) || 0));
  if (merged.injectMax !== undefined) merged.injectMax = Math.min(30, Math.max(1, Math.round(Number(merged.injectMax) || 1)));
  if (merged.autoResearch !== undefined) merged.autoResearch = merged.autoResearch === true;
  if (merged.learnerPreset !== undefined) merged.learnerPreset = String(merged.learnerPreset ?? '').trim();
  if (merged.workspaceTitle !== undefined) merged.workspaceTitle = String(merged.workspaceTitle ?? '').trim() || 'QQ 黑话学习';
  // 2026-11-20：研究触发从「阈值数组」改成三档数字（入库门槛 / 研究门槛 / 僵尸清理天数）。
  if (merged.admitMinCount !== undefined) merged.admitMinCount = Math.min(20, Math.max(1, Math.round(Number(merged.admitMinCount) || 3)));
  if (merged.researchMinCount !== undefined) merged.researchMinCount = Math.min(100, Math.max(1, Math.round(Number(merged.researchMinCount) || 10)));
  if (merged.staleCandidateDays !== undefined) merged.staleCandidateDays = Math.min(365, Math.max(0, Math.round(Number(merged.staleCandidateDays) || 0)));
  if (merged.maxEntries !== undefined) merged.maxEntries = Math.min(20000, Math.max(100, Math.round(Number(merged.maxEntries) || 2000)));
  delete merged.inferenceThresholds; // 旧字段已由研究门槛取代，读到就清掉
  file.slang = merged;
  deps.atomicWriteJson(configFile, file);
  deps.cfg.slang = { ...deps.cfg.slang, ...merged };
  if (body.learnerPreset !== undefined && String(body.learnerPreset ?? '').trim() !== String(oldPreset ?? '')) {
    deps.invalidateSlangLearnerSession();
    deps.log('黑话学习 preset 已变更，已重置学习会话');
  } else if (body.workspaceTitle !== undefined && String(body.workspaceTitle ?? '').trim() !== String(oldWorkspaceTitle ?? '')) {
    deps.invalidateSlangLearnerSession();
    deps.log('黑话学习工作区名已变更，已重置学习会话');
  }
  deps.log('控制台：黑话系统配置已更新');
  deps.sendJson({ ok: true, config: deps.cfg.slang });
  return;
};
