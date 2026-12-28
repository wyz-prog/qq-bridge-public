// createSlangRoutes：由 AST 切段器从 bridge.js 搬出的端点族（/api/socialV2/slang/query / /api/socialV2/slang/submit）
// 依赖全部走 d.*（按引用注入）；返回 { 'METHOD /path': handler }，命中即已处理。

export function createSlangRoutes(d) {
  // 2026-12-14 修：工厂必须接 deps 并把 handler 包成 ctx 单参 —— bridge 挂载侧是
  // `route({ req, url })`，之前返回的是 (d, ctx) 双参裸函数，等于线上 ctx=undefined，
  // 一访问就 TypeError 500。测试只测模块本身（自己按双参调），所以一直绿。
  return {
    'GET /api/socialV2/slang/query': (ctx) => H0(d, ctx),
    'POST /api/socialV2/slang/submit': (ctx) => H1(d, ctx),
  };
}

const H0 = async (d, ctx) => {
  const { req, url } = ctx;
  if (req.method !== 'GET') return false;
  const key = String(url.searchParams.get('key') ?? '').trim();
  const q = String(url.searchParams.get('q') ?? '').trim().toLowerCase();
  if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (req.headers['x-agent-token'] && !d.v2ToolEnabled('slangQuery')) { d.sendJson({ ok: false, error: '工具未启用：qq_slang_query' }, 403); return; }
  const list = d.confirmedSlangListV2().filter((e) => {
    if (!q) return true;
    return e.content.toLowerCase().includes(q)
      || e.meaning.toLowerCase().includes(q)
      || e.usage.toLowerCase().includes(q)
      || e.example.toLowerCase().includes(q);
  });
  // 热库查不到时才去本地冷档分片找（2026-11-08）：以前被 2000 条上限挤出去的词
  // 只留痕、查不回来，日志却写「可随时捞回」。这里只**增字段**，不动原有返回契约。
  let archived = { ok: false, reason: 'not-needed', total: 0, entries: [] };
  if (q && !list.length && d.cfg.slang?.archiveQuery !== false) {
    try {
      const hit = d.queryArchiveShards(d.SLANG_ARCHIVE_DIR, q, { limit: 8 });
      archived = {
        ok: !!hit.ok,
        reason: hit.ok ? 'ok' : String(hit.reason || 'unknown'),
        total: Number(hit.total) || 0,
        entries: (hit.entries || []).map((e) => ({
          content: String(e.content ?? ''), meaning: String(e.meaning ?? ''),
          usage: String(e.usage ?? ''), example: String(e.example ?? ''),
          status: String(e.status ?? ''), count: Number(e.count) || 0,
          archivedAt: String(e._archivedAt ?? '')
        }))
      };
    } catch (error) {
      archived = { ok: false, reason: 'error', total: 0, entries: [] };
      d.log('[slang] 冷档查询异常:', error?.message ?? error);
    }
  }
  let block = d.buildSlangContext(d.slangEntries, d.cfg.slang?.injectMax ?? 8);
  if (!list.length && archived.ok && archived.total) {
    const preview = archived.entries.slice(0, 3)
      .map((e) => `- ${e.content}${e.meaning ? `：${e.meaning.slice(0, 80)}` : ''}`).join('\n');
    block += `\n【黑话冷档·本地文件】热库没查到，冷档里有 ${archived.total} 条相关：\n${preview}\n（这是被热库上限挤出去的旧词，需要更多可带 q 再查）`;
  }
  // 热库、冷档都没命中：最后查本地种子词表（离线，1 万条，零 token）。
  // 它不写库、不改状态，只作为「查词兜底」返回，避免为了一个词去联网研究。
  let seed = { ok: false, reason: 'not-needed', total: 0, entries: [] };
  if (q && !list.length && !archived.total) {
    try {
      const hit = d.searchSlangSeed(q, { limit: 8 });
      const stats = d.slangSeedStats();
      seed = {
        ok: !stats.error,
        reason: stats.error ? 'seed-unavailable' : 'ok',
        total: hit.total,
        entries: hit.entries.map((e) => ({ content: e.term, meaning: e.meaning, origin: e.origin, tags: e.tags })),
        license: d.SLANG_SEED_NOTICE,
      };
      if (seed.total) {
        const preview = seed.entries.slice(0, 3)
          .map((e) => `- ${e.content}：${e.meaning.slice(0, 80)}`).join('\n');
        block += `\n【黑话种子库·本地离线】热库/冷档都没有，本地词表里有 ${seed.total} 条相关：\n${preview}\n（来源：${d.SLANG_SEED_NOTICE}；这是通用网络梗词表，不是本群确认过的用法）`;
      }
    } catch (error) {
      seed = { ok: false, reason: 'error', total: 0, entries: [] };
      d.log('[slang] 种子库查询异常:', error?.message ?? error);
    }
  }
  d.sendJson({
    ok: true,
    key,
    total: list.length,
    entries: list,
    archived,
    seed,
    block
  });
  return;
};

const H1 = async (d, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return false;
  const body = await d.readBody();
  const key = String(body.key ?? '').trim();

  const content = d.redactKnownTokensOnly(String(body.content ?? '')).trim();
  const context = d.redactKnownTokensOnly(String(body.context ?? '')).trim();
  if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (req.headers['x-agent-token'] && !d.v2ToolEnabled('slangSubmit')) { d.sendJson({ ok: false, error: '工具未启用：qq_slang_submit' }, 403); return; }
  if (d.cfg.slang?.enabled === false) { d.sendJson({ ok: false, error: '黑话学习已关闭（slang.enabled=false）' }, 403); return; }
  if (!content) { d.sendJson({ ok: false, error: 'content 不能为空' }, 400); return; }
  if (content.length > 50) { d.sendJson({ ok: false, error: '黑话词条过长（最多 50 字）' }, 400); return; }
  if (!d.allowSlangSubmit(key)) { d.sendJson({ ok: false, error: '黑话提交过于频繁，请稍后再试' }, 429); return; }
  const existing = d.slangEntries.find((e) => e.content === content);
  if (existing) {
    if (existing.status === d.SLANG_STATUS.CONFIRMED) {
      d.sendJson({ ok: true, duplicate: true, status: 'confirmed', entry: d.publicSlangEntry(existing) });
      return;
    }
    if (existing.status === d.SLANG_STATUS.REJECTED) {
      d.sendJson({ ok: false, error: '该词已被管理员拒绝，如需重新收录请联系管理员' }, 403);
      return;
    }
    // candidate：累计出现次数并追加语境证据
    existing.count = (Number(existing.count) || 0) + 1;
    // 候选没释义、本地种子里有：顺手补上（离线，零 token；状态仍交给人工确认）
    d.fillSeedMeaning(existing);
    if (context) {
      existing.evidence = d.mergeEvidence(existing.evidence, [{ key, sender: 'AI提交', text: context.slice(0, 200), time: Date.now() }]);
    }
    existing.updatedAt = new Date().toISOString();
    d.saveSlangStore();
    const researchMin = Math.max(1, Number(d.cfg.slang?.researchMinCount ?? 10));
    if (d.cfg.slang?.autoResearch !== false
      && !existing.meaning
      && existing.count >= researchMin
      && existing.count > (Number(existing.lastInferenceCount) || 0)) {
      d.queueSlangTask(() => d.runSlangResearch([existing]));
    }
    d.log(`[reserved2] AI 再次提交黑话候选「${content}」(${key})，累计 ${existing.count} 次`);
    d.sendJson({ ok: true, duplicate: true, status: 'candidate', entry: d.publicSlangEntry(existing) });
    return;
  }
  const seedHit = d.lookupSlangSeed(content);
  const entry = d.createSlangEntry({
    content,
    meaning: seedHit?.meaning ?? '',
    sources: seedHit ? [d.SLANG_SEED_URL] : [],
    source: 'ai',
    status: d.SLANG_STATUS.CANDIDATE,
    evidence: context ? [{ key, sender: 'AI提交', text: context.slice(0, 200), time: Date.now() }] : []
  });
  d.slangEntries.push(entry);
  d.saveSlangStore();
  // 同一道研究门槛：新建候选 count=1，只有阈值低到 1 时才会立刻研究。
  if (d.cfg.slang?.autoResearch !== false
    && !entry.meaning
    && entry.count >= Math.max(1, Number(d.cfg.slang?.researchMinCount ?? 10))) {
    d.queueSlangTask(() => d.runSlangResearch([entry]));
  }
  d.log(`[reserved2] AI 提交黑话候选「${content}」(${key})`);
  d.appendActivity(`${key} [reserved2] AI 提交黑话候选：${content}${context ? '（附语境）' : ''}`);
  d.sendJson({ ok: true, entry: d.publicSlangEntry(entry) });
  return;
};

export const __deps = ["SLANG_ARCHIVE_DIR","SLANG_SEED_NOTICE","SLANG_SEED_URL","SLANG_STATUS","agentTokenOk","allowSlangSubmit","appendActivity","buildSlangContext","cfg","confirmedSlangListV2","createSlangEntry","fillSeedMeaning","log","lookupSlangSeed","mergeEvidence","publicSlangEntry","queryArchiveShards","queueSlangTask","readBody","redactKnownTokensOnly","runSlangResearch","saveSlangStore","searchSlangSeed","sendJson","slangEntries","slangSeedStats","v2SessionAllowed","v2ToolEnabled"];
