// 她的内在三本账：策略经验（learn）、自我自述（self）、欲望账本（desire）。
// （2026-12-14 从 bridge.js 搬出，第三十三刀）
//
// 为什么当一族搬：三者回答的是同一个问题——「她是谁、她学到什么、她想要什么」。
// 经验进提示词的 strategy 层、自我进精简版注入、欲望靠审批卡兑现，
// 三处共用同一套身份 key 反查（findKeyByAgentToken）与同一套脱敏口径。
// 单搬一个，另外两个就会继续在 bridge.js 里持有另一份判断，早晚漂。
//
// 搬出时必须保住九条（每条都对应踩过的坑）：
//   ① 写入端每个字符串都要过 redactKnownTokensOnly：经验会注入提示词、还会在群里长期留存，
//      一句带 token 的「经验」等于把凭据永久写进上下文；
//   ② learn 写入的 layer 固定 'strategy'，不许调用方指定——observe 是自动反刍的草稿层，
//      从工具口子进来等于让草稿冒充结论；
//   ③ source 必须显式给 {kind:'self', ref:'qq_learn'}：不传就落 unknown/0.5，
//      内核那道「trust<0.4 不进 strategy」的闸永远不生效；
//   ④ tags 截到 6 个，且逐个脱敏；
//   ⑤ self/edit 的锚点段对 agent token 一律 403：锚点是最高优先级设定，只有控制台能改；
//   ⑥ self 与 desire 各有自己的开关（cfg.self.enabled / cfg.desire.enabled），关了就 403；
//   ⑦ desire 带 token 时用 findKeyByAgentToken 反查 key，反查不到就 403 而不是落到 body.key；
//      已 granted 的重复请求回 duplicate + 现有 lease，不再走 ask（不能重复上账）；
//   ⑧ learn-forget / learn-quiet 目标不存在回 404，不是 200+ok:false；
//   ⑨ learn-capacity 不带 maxItems 是「看现状」（mode:'status'），
//      且这个端点的射程只在存储：注入预算不在参数里，也不读她写的值——
//      存储归她、注入归管理员，「记忆区长大」不会顺带变成「每轮提示词膨胀」。
//
// cfg 走 getCfg() 现取（现在是 main 的 const，但注入点按可变处理）。
// STATE_DIR 与 EXPERIENCE_SCOPE 都是常量，按值注入安全。
export function createSelfLedgerRoutes(d) {
  const routes = {};

  // ── 策略经验：写入端（qq_learn）────────────────────────────────
  routes['POST /api/socialV2/learn'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('learn')) { d.sendJson({ ok: false, error: '工具未启用：qq_learn' }, 403); return; }
    const cfg = d.getCfg();
    const ecfg = d.resolveExperienceConfig(cfg);
    const clean = (v) => d.redactKnownTokensOnly(String(v ?? '')).trim();
    const res = d.addExperience(d.stateDir, {
      scene: clean(body.scene),
      action: clean(body.action),
      outcome: body.outcome,
      evidence: clean(body.evidence),
      when: body.when ? clean(body.when) : '',
      // D1：她主动记的一律 strategy（已经想清楚、下次照做）；observe 是自动反刍的草稿层，不从这里进。
      layer: 'strategy',
      tags: Array.isArray(body.tags) ? body.tags.map(clean).slice(0, 6) : [],
      note: body.note ? clean(body.note) : '', source: { kind: 'self', ref: 'qq_learn' },
      origin: key
    }, { ecfg });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.error }, res.ok ? 200 : 400);
  };

  // ── 策略经验：读取端（带 query 按场景召回，不带按权重列清单）────
  routes['GET /api/socialV2/learn'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('learn')) { d.sendJson({ ok: false, error: '工具未启用：qq_learn_recall' }, 403); return; }
    const ecfg = d.resolveExperienceConfig(d.getCfg());
    const items = query
      ? d.recallExperiences(d.stateDir, query, { ecfg, limit: 10, scope: d.experienceScope, via: 'tool' })
      : d.listExperiences(d.stateDir, { ecfg, limit: 20 });
    d.sendJson({
      ok: true,
      mode: query ? 'recall' : 'list',
      count: items.length,
      items: items.map((i) => ({
        id: i.id, scene: i.scene, action: i.action, outcome: i.outcome,
        evidence: i.evidence || '', weight: Number(Number(i.weight || 0).toFixed(2)),
        hitCount: Number(i.hitCount) || 0
      }))
    });
  };

  // ── 自我层：读取端（qq_self_read）──────────────────────────────
  // 分工：qq_learn 记「这场景怎么应对」，这里记「我是什么样的人」。
  // 注入每轮只带精简版（≤400 字），全篇在 state/self/self.md。
  routes['GET /api/self/read'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('self')) { d.sendJson({ ok: false, error: '工具未启用：qq_self_read' }, 403); return; }
    const cfg = d.getCfg();
    if (cfg.self?.enabled === false) { d.sendJson({ ok: false, error: '自我层未开启' }, 403); return; }
    const doc = d.loadSelf(d.stateDir, { cfg });
    d.sendJson({
      ok: true,
      anchor: doc.anchor,
      sections: d.selfSections.map((s) => ({
        key: s.key, title: s.title, hint: s.hint,
        items: (doc.sections[s.key] || []).map((it) => ({ text: it.text, count: it.count, at: it.at }))
      }))
    });
  };

  // ── 自我层：写入端（qq_self_edit）──────────────────────────────
  // 锚点段是「最高优先级设定」，她没有这条路：带 agent token 一律拒，
  // 只有控制台/管理员（不带 agent token 的本地调用）才能写锚点。
  routes['POST /api/self/edit'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('self')) { d.sendJson({ ok: false, error: '工具未启用：qq_self_edit' }, 403); return; }
    const cfg = d.getCfg();
    if (cfg.self?.enabled === false) { d.sendJson({ ok: false, error: '自我层未开启' }, 403); return; }
    const section = String(body.section ?? '').trim();
    const text = d.redactKnownTokensOnly(String(body.text ?? '')).trim();
    if (section === 'anchor') {
      if (req.headers['x-agent-token']) { d.sendJson({ ok: false, error: '锚点段你不能改' }, 403); return; }
      const r = d.setAnchor(d.stateDir, text, { cfg, reason: 'console' });
      d.sendJson({ ok: true, action: 'anchor', chars: r.chars });
      return;
    }
    if (String(body.mode ?? '') === 'remove') {
      const r = d.removeSelf(d.stateDir, {
        section, text,
        index: Number.isInteger(body.index) ? body.index : null,
        reason: body.reason ? String(body.reason).slice(0, 200) : ''
      }, { cfg });
      d.sendJson(r.ok ? { ok: true, ...r } : { ok: false, error: r.reason }, r.ok ? 200 : 400);
      return;
    }
    const res = d.editSelf(d.stateDir, {
      section, text,
      reason: body.reason ? String(body.reason).slice(0, 200) : '',
      source: 'agent'
    }, { cfg });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.reason }, res.ok ? 200 : 400);
  };

  // ── 欲望账本：她主动开口要的一件事（自由文本，不给编号、不生成审批卡）──
  routes['POST /api/desire/request'] = async ({ req }) => {
    const body = await d.readBody();
    const cfg = d.getCfg();
    const agentToken = String(req.headers['x-agent-token'] || '').trim();
    const key = agentToken ? d.findKeyByAgentToken(agentToken) : String(body.key ?? '').trim();
    if (agentToken && !key) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空（或带 x-agent-token）' }, 400); return; }
    if (agentToken && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (agentToken && !d.v2ToolEnabled('desireRequest')) { d.sendJson({ ok: false, error: '工具未启用：qq_desire_request' }, 403); return; }
    if (cfg.desire?.enabled === false) { d.sendJson({ ok: false, error: '欲望账本未开启' }, 403); return; }
    const rawText = d.redactKnownTokensOnly(String(body.text ?? body.say ?? '')).trim();
    const parsed = rawText
      ? d.parseDesireText(rawText)
      : {
          want: d.redactKnownTokensOnly(String(body.want ?? '')).trim(),
          why: d.redactKnownTokensOnly(String(body.why ?? '')).trim(),
          cost: d.redactKnownTokensOnly(String(body.cost ?? '')).trim()
        };
    if (!parsed.want) { d.sendJson({ ok: false, error: '想说什么不能为空' }, 400); return; }
    const created = d.createDesire(d.stateDir, {
      want: parsed.want, why: parsed.why, cost: parsed.cost, source: 'self'
    }, { cfg });
    if (!created.ok) { d.sendJson({ ok: false, error: created.reason || 'create-failed' }, 400); return; }
    const desire = created.desire;
    const existingLease = d.findLeaseByDesire(d.stateDir, desire.id, { at: Date.now() });
    if (desire.status === 'granted') {
      d.sendJson({
        ok: true, duplicate: true,
        desire: { want: desire.want, status: desire.status },
        lease: existingLease ? { expiresAt: existingLease.expiresAt } : null,
        available: d.availableDesires(d.stateDir).available.slice(-5).map((x) => ({ want: x.want }))
      });
      return;
    }
    d.askDesire(d.stateDir, desire.id, { at: Date.now() }, { cfg });
    const reqRes = d.recordRequest(d.stateDir, {
      desireId: desire.id, key, want: desire.want, why: desire.why, cost: desire.cost, at: Date.now()
    }, { cfg });
    d.sendJson({
      ok: true, duplicate: !!created.duplicate,
      desire: { want: desire.want, status: 'pending', askCount: desire.askCount },
      request: reqRes.ok ? { expiresAt: reqRes.request.expiresAt } : null,
      available: d.availableDesires(d.stateDir).available.slice(-5).map((x) => ({ want: x.want }))
    });
  };

  // ── 策略经验：删除端（记错的经验要能撤，否则错误会被反复召回）──
  routes['POST /api/socialV2/learn-forget'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('learn')) { d.sendJson({ ok: false, error: '工具未启用：qq_learn_forget' }, 403); return; }
    const ecfg = d.resolveExperienceConfig(d.getCfg());
    const res = d.removeExperience(d.stateDir, {
      id: String(body.id ?? '').trim() || undefined,
      scene: String(body.scene ?? '').trim() || undefined,
      ecfg
    });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.error }, res.ok ? 200 : 404);
  };

  // ── 策略经验：改写端（E1 2026-12-06）──────────────────────────
  // 以前只能加/删，记错了只能先删再加（会丢 hitCount/权重）。现在走两张单：
  //   ① 不带 proposalId：开单，返回 before/after/diff（不落库）；
  //   ② 带 proposalId + apply：兑现。30 分钟有效、一次性、绑对象，
  //      开单后条目被别处改过就作废（expectedText 乐观锁）。
  routes['POST /api/socialV2/learn-revise'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('learn')) { d.sendJson({ ok: false, error: '工具未启用：qq_learn_revise' }, 403); return; }
    const ecfg = d.resolveExperienceConfig(d.getCfg());
    const clean = (v) => d.redactKnownTokensOnly(String(v ?? '')).trim();
    const proposalId = String(body.proposalId ?? '').trim();
    if (proposalId && body.apply !== false) {
      const r = d.applyRevise(d.stateDir, {
        proposalId,
        expectedText: body.expectedText ? clean(body.expectedText) : '',
        ecfg
      });
      d.sendJson(r.ok ? { ok: true, mode: 'applied', ...r } : { ok: false, error: r.error }, r.ok ? 200 : 400);
      return;
    }
    const patch = {};
    for (const f of ['scene', 'action', 'outcome', 'evidence', 'when', 'tags']) {
      if (body[f] !== undefined) patch[f] = Array.isArray(body[f]) ? body[f].map(clean) : clean(body[f]);
    }
    const r = d.proposeRevise(d.stateDir, {
      id: String(body.id ?? '').trim(),
      patch,
      expectedText: body.expectedText ? clean(body.expectedText) : '',
      ecfg
    });
    d.sendJson(r.ok ? { ok: true, mode: 'proposal', ...r } : { ok: false, error: r.error }, r.ok ? 200 : 400);
  };

  // ── 策略经验：拒注入标记（E2 2026-12-06）──────────────────────
  // 她说「别再拿这个套我」：条目留在库里可查，但召回不再看见。
  // 这是降低召回，不是删行——删掉等于连「我犯过这个错」都不认了。
  routes['POST /api/socialV2/learn-quiet'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('learn')) { d.sendJson({ ok: false, error: '工具未启用：qq_learn_quiet' }, 403); return; }
    const ecfg = d.resolveExperienceConfig(d.getCfg());
    const clean = (v) => d.redactKnownTokensOnly(String(v ?? '')).trim();
    const r = d.markExperienceNoInject(d.stateDir, {
      id: String(body.id ?? '').trim() || undefined,
      scene: String(body.scene ?? '').trim() || undefined,
      noInject: body.noInject !== false,
      reason: body.reason ? clean(body.reason) : '',
      ecfg
    });
    d.sendJson(r.ok ? { ok: true, ...r } : { ok: false, error: r.error }, r.ok ? 200 : 404);
  };

  // ── 策略经验：存储容量自主（2026-10-30）───────────────────────
  // 她可以自己把「能记多少条」调大，但射程到此为止：
  // 注入预算不在它的参数里，也不读她写的值。存储归她，注入归管理员——
  // 这样「记忆区长大」就不会顺带变成「每轮提示词膨胀」。
  routes['POST /api/socialV2/learn-capacity'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('learnCapacity')) { d.sendJson({ ok: false, error: '工具未启用：qq_learn_capacity' }, 403); return; }
    const ecfg = d.resolveExperienceConfig(d.getCfg());
    // 不带 maxItems = 只看现状（她会先想知道自己现在能吃多少条）。
    if (body.maxItems === undefined || body.maxItems === null || body.maxItems === '') {
      const store = d.loadExperiences(d.stateDir, ecfg);
      d.sendJson({
        ok: true, mode: 'status',
        items: store.items.length,
        maxItems: d.effectiveMaxItems(d.stateDir, ecfg),
        hardCap: ecfg.maxItemsHardCap,
        floor: ecfg.minItemsFloor
      });
      return;
    }
    const res = d.setCapacity(d.stateDir, body.maxItems, {
      ecfg,
      note: body.note ? d.redactKnownTokensOnly(String(body.note)).trim() : ''
    });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.error }, res.ok ? 200 : 400);
  };

  return routes;
}