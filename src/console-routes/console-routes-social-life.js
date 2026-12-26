// 人生线（L1.6）+ 日记原文：七个端点的整族搬出。
// （2026-12-14 从 bridge.js 搬出，第三十二刀）
//
// 为什么当成一族搬：life 与 diary 是同一块「她身上发生过什么」的存储面 ——
//   life 收可复用的里程碑（第一次/转折/和老大之间的），diary 收不可复用的原文。
// 写时核验、provenance sidecar、outbox relay 三个工具被两半共用，
// 单搬一个会把另一半留在 bridge.js 里继续持有同一套口径，早晚漂。
//
// 搬出时必须保住七条（每条都对应踩过的坑）：
//   ① 四道闸顺序固定：key 空 400 → agent token 403 → 会话范围 403 → 工具开关 403，不能换；
//   ② 写入端所有字符串过 redactKnownTokensOnly，日记正文也要过（正文会原样进日档）；
//   ③ 日期严格按 /^\d{4}-\d{2}-\d{2}$/ 校验，杜绝路径穿越；scene 只当标签，不决定写哪本
//      （2026-12-01 起只有一本 diary/YYYY-MM-DD.md，家/私聊/群聊写同一本）；
//   ④ 写时核验 checkDiaryQuotes 必须排在 appendSceneDiary 之前，归属写反直接 400 拒写；
//      但 isPureCorrectionText 的整段更正行要豁免 —— 更正行会原样引用错误说法，
//      不能被自己的核验拦掉，且豁免必须「整段纯更正」，正文夹一行不能绕过；
//   ⑤ provenance 落盘失败只记日志、不影响正文（进 outbox 下次补），正文成功才是成功；
//   ⑥ GET /life 带 query 是召回且要 touchLife 记一次命中（被翻过的才活得下去），
//      不带则按权重列；三道闸的打分字段 score/sim/key/stale 只在 recall 模式透出，
//      list 模式没有（没打分），否则调用方会以为「分数 0」是「不相关」；
//   ⑦ life-forget 目标不存在回 404，不是 200+ok:false —— 后者会让模型以为删掉了。
//
// cfg 走 getCfg() 现取：它现在是 main 里的 const 配置对象（重启才换），
// 但注入点按「可变」处理，以后加配置热重载时这里不用再改。
// STATE_DIR 是常量路径，按值传入安全（与 currentMode 那类可变状态不同，别照抄）。
export function createSocialLifeRoutes(d) {
  const routes = {};

  // ── 人生线：写入端（qq_life_write）──────────────────────────────
  // 和 qq_study / qq_learn 的区别：learn 记「这种场面怎么应对」，study 记「学到的本事」，
  // life 记「发生过什么」。前两层收可复用结论，这层收不可复用、只属于她的一件事 ——
  // 重复不了、也抽象不成策略，但它构成了她这个人。
  // source 必填（来源文件/行号/工具名），没来源的不收；kind 白名单在 lib 里，路由层不重复定义。
  routes['POST /api/socialV2/life'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('life')) { d.sendJson({ ok: false, error: '工具未启用：qq_life_write' }, 403); return; }
    const lcfg = d.resolveLifeConfig(d.getCfg());
    const clean = (v) => d.redactKnownTokensOnly(String(v ?? '')).trim();
    const res = d.addEpisode(d.stateDir, {
      kind: body.kind,
      what: clean(body.what),
      title: clean(body.title) || undefined,
      feel: clean(body.feel) || undefined,
      source: clean(body.source),
      when: clean(body.when) || undefined
    }, { lcfg });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.error, problems: res.problems }, res.ok ? 200 : 400);
  };

  // ── 日记原文：写入端（qq_diary_append）──────────────────────────
  // 写时核验（2026-12-06）：拆掉「写完再追加更正行」的事后闸，
  // 改成写入前拿权威日档核对归属 —— 写反直接 400 拒写，模型当场改对重写。
  routes['POST /api/socialV2/diary'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('life')) { d.sendJson({ ok: false, error: '工具未启用：qq_diary_append' }, 403); return; }
    const scene = d.diarySceneOfKey(key) || 'home';
    const text = d.redactKnownTokensOnly(String(body.text ?? ''));
    const day = String(body.date ?? '').trim() || d.diaryTodaySH();
    if (!d.isPureCorrectionText(text)) {
      let attr = null;
      try { attr = d.checkDiaryQuotes(text, day); }
      catch (error) { d.log(`[diary-write] 归属核验异常：${error?.message ?? error}`); }
      if (attr && attr.issues && attr.issues.length) {
        d.log(`[diary-write] ${day} 归属写反，拒写：${attr.issues.length} 条`);
        // 拒写文案带日档原文行（时间到秒 + 真实说话人），让模型一次写对。
        d.sendJson({ ok: false, error: d.rejectDiaryAttr(attr, day), issues: attr.issues }, 400);
        return;
      }
    }
    const res = d.appendSceneDiary(scene, text, { date: day });
    if (res.ok) {
      // 双轨落盘：正文 verbatim 在日记里，归属作为写时一等字段进 sidecar。
      try {
        const prov = d.recordDiaryProvenance(text, day);
        if (!prov.ok) d.log(`[diary-write] provenance 未落：${prov.error}（已进 outbox，下次写入时补）`);
      } catch (error) { d.log(`[diary-write] provenance 异常：${error?.message ?? error}`); }
      // outbox relay：每次成功写日记后顺手补写上次失败留下的 provenance。
      // 社区 transactional outbox：发布标志轮询 + 至少一次投递 + 消费幂等，
      // 单条失败不影响正文，多余的重复项由 sidecar 幂等键挡掉。
      try {
        const drained = d.drainProvenanceOutbox();
        if (drained.published || drained.deadLettered) {
          d.log(`[diary-write] provenance outbox 补写：published=${drained.published} deadLettered=${drained.deadLettered}`);
        }
      } catch (error) { d.log(`[diary-write] outbox relay 异常：${error?.message ?? error}`); }
    }
    d.sendJson(res.ok ? { ok: true, ...res, label: '小吉' } : { ok: false, error: res.error }, res.ok ? 200 : 400);
  };

  // ── 日记原文：读取端（qq_diary_read）──────────────────────────
  // 三种模式：给 date 读当天全文、给 query 检索、都不给列最近 N 天。limit 夹在 1–10。
  routes['GET /api/socialV2/diary'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const date = String(url.searchParams.get('date') ?? '').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    // ⚠️ 不能直接 Number(get('limit'))：参数缺省时 get 返回 null，Number(null)===0，
    // 会落进 isFinite 分支被夹成 1，声明的兜底 5 永远不生效（v5.63 搬出时留下的保真 bug）。
    const limitParam = url.searchParams.get('limit');
    const limitRaw = limitParam === null || limitParam.trim() === '' ? NaN : Number(limitParam);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 5;
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('life')) { d.sendJson({ ok: false, error: '工具未启用：qq_diary_read' }, 403); return; }
    const stripHead = (raw) => String(raw ?? '').replace(/^#\s*\d{4}-\d{2}-\d{2}\s*\n+/, '').trim();
    try {
      if (date) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { d.sendJson({ ok: false, error: '日期格式应为 YYYY-MM-DD' }, 400); return; }
        const content = stripHead(d.readSceneDay('home', date));
        if (!content) { d.sendJson({ ok: false, error: `没有 ${date} 的日记` }, 404); return; }
        d.sendJson({ ok: true, mode: 'date', date, scene: 'home', label: '小吉', content, total: 1 });
        return;
      }
      const entries = (query ? d.searchSceneDiary('home', query, limit) : d.recentSceneDiary('home', limit))
        .map((r) => ({ ...r, scene: 'home', label: '小吉' }));
      d.sendJson({
        ok: true, mode: query ? 'search' : 'list', scene: 'home',
        query: query || undefined, entries, total: d.listSceneDays('home').length,
      });
      return;
    } catch (error) {
      d.sendJson({ ok: false, error: `日记读取失败: ${error?.message ?? error}` }, 500);
    }
  };

  // ── 人生线：读取端（带 query 走召回并记一次命中，不带则按权重列）──
  // 召回用 cue（主题词/时间词）而不只靠字面相似：人靠线索回忆，不靠"这两句话长得像"。
  routes['GET /api/socialV2/life'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    const kind = String(url.searchParams.get('kind') ?? '').trim();
    // 同上：缺省必须落到 8，而不是被 Number(null)===0 夹成 1。
    const limitParam = url.searchParams.get('limit');
    const limitRaw = limitParam === null || limitParam.trim() === '' ? NaN : Number(limitParam);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(30, Math.floor(limitRaw))) : 8;
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('life')) { d.sendJson({ ok: false, error: '工具未启用：qq_life_recall' }, 403); return; }
    const lcfg = d.resolveLifeConfig(d.getCfg());
    let items;
    if (query) {
      items = d.recallLife(d.stateDir, query, { lcfg, kind: kind || undefined, limit });
      // 命中即记一次：被翻过的记忆才活得下去，没人翻的自然衰减到 floor。
      try { d.touchLife(d.stateDir, items.map((i) => i.id), { lcfg }); } catch (_) {}
    } else {
      items = d.listEpisodes(d.stateDir, { kind: kind || undefined, limit });
    }
    d.sendJson({
      ok: true,
      mode: query ? 'recall' : 'list',
      query: query || undefined,
      cues: query ? d.parseCues(query) : undefined,
      count: items.length,
      items: items.map((i) => ({
        id: i.id, kind: i.kind, date: i.when || i.date, chapter: i.chapter,
        title: i.title, what: i.what, feel: i.feel || '',
        weight: Number(Number(i.weight || 0).toFixed(2)),
        hitCount: Number(i.hitCount) || 0,
        // 来源可回溯：她自己能顺着 sourceFile/sourceLine 回去看原文，
        // 不靠她相信这条摘要是对的（bounded autobiographical reliability 的落点）。
        source: i.source || '', sourceFile: i.sourceFile || '', sourceLine: i.sourceLine || null,
        // 诊断字段：recall 模式下把三道闸的打分透出来。不加这个，
        // 排查「为什么只回一条」只能盲猜 —— 以为闸坏了、或以为库空了，
        // 实际是「其它条目 key/sim 全为 0，被相关性闸正确挡掉」。
        // 只读诊断，不参与任何判断；list 模式没有这些字段（没打分）。
        ...(query ? { score: Number(i.score) || 0, sim: i._sim ?? null, key: i._key ?? null, stale: i._stale ?? null } : {})
      }))
    });
  };

  // ── 人生线：章节视图（她"这一生"分了几段，每段叫什么）──────────
  // 对应 MemoryForge 的 life organizer：一生不是按天堆的，是按里程碑切段。
  routes['GET /api/socialV2/life-chapters'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('life')) { d.sendJson({ ok: false, error: '工具未启用：qq_life_chapters' }, 403); return; }
    const lcfg = d.resolveLifeConfig(d.getCfg());
    const chapters = d.listChapters(d.stateDir, { lcfg });
    // 每章给 2 条代表事：listChapters 只回 summary 不回 items，
    // 所以按章节时间窗去 episodes 里挑权重最高的两条（她一眼看见这段留下了什么）。
    const allEp = d.listEpisodes(d.stateDir, { limit: 500 });
    d.sendJson({
      ok: true,
      count: chapters.length,
      chapters: chapters.map((c) => {
        const inCh = allEp
          .filter((i) => (i.when || '') >= c.from && (i.when || '') <= c.to)
          .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
          .slice(0, 2);
        return {
          id: c.id, title: c.title, from: c.from, to: c.to, count: c.count,
          summary: c.summary || '',
          highlights: inCh.map((i) => ({ date: i.when, title: i.title, kind: i.kind }))
        };
      }),
      overview: d.buildOverviewBlock(d.stateDir, { lcfg })
    });
  };

  // ── 人生线：体检（条数/占比/断档，只读）─────────────────────────
  // 用来回答"她这条线健康吗"：某一类一边倒、或中间断了一大段，都在这里露出来。
  routes['GET /api/socialV2/life-stats'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('life')) { d.sendJson({ ok: false, error: '工具未启用：qq_life' }, 403); return; }
    const lcfg = d.resolveLifeConfig(d.getCfg());
    d.sendJson({ ok: true, ...d.lifeStats(d.stateDir, { lcfg }), gaps: d.lifeGaps(d.stateDir, { lcfg }) });
  };

  // ── 人生线：删除端（记错的事要能撤，否则会一直被当成她的人生）──
  // 只给 id 或 title 二选一，lib 自己判；不存在回 404。
  routes['POST /api/socialV2/life-forget'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('life')) { d.sendJson({ ok: false, error: '工具未启用：qq_life' }, 403); return; }
    const lcfg = d.resolveLifeConfig(d.getCfg());
    const res = d.removeEpisode(d.stateDir, {
      id: String(body.id ?? '').trim() || undefined,
      title: String(body.title ?? '').trim() || undefined
    }, { lcfg });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.error }, res.ok ? 200 : 404);
  };

  return routes;
}