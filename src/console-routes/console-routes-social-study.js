// 学习闭环（qq_study）：写入 / 读取 / 删除 / 缺口清单四个端点。
// （2026-12-14 从 bridge.js 搬出，第三十一刀）
//
// 为什么是一族：同一个数据文件（learning store）的四个口子，谁单飞都会让另外三个的口径漂。
// 搬出时必须保住四条：
//   ① 写入端三个必填（title/description/content）+ 必须给 source：没来源的不收，
//      专门拦「凭想象编一条听着很对的」—— 校验在 addLearning 里，路由层不能先替它放过；
//   ② 所有写进库的字符串都要过 redactKnownTokensOnly：学习记录会进提示词，泄一次 token 就是永久泄露；
//   ③ 读取端带 query 是「召回」、不带是「清单」，两种模式在返回体里必须区分（mode 字段），
//      否则调用方分不清「没搜到」和「库是空的」；
//   ④ 删除端目标不存在要 404 不是 200：200 + ok:false 会让模型以为删掉了，下次还会被召回。
//
// STATE_DIR 是常量路径，按值传入安全（与 currentMode 那类可变状态不同，不要照抄）。
import { headerTokenGate } from '../social/social-send-gate.js';

export function createSocialStudyRoutes(d) {
  const routes = {};

  // ── 学习闭环：写入端（qq_study）──────────────────────────────
  // 和 qq_learn 的分工：learn 记「遇到某种场面怎么应对」（社交策略），
  // study 记「学到了什么本事/知识/坑」（可迁移的能力）。前者管相处，后者管长本事。
  // 三个必填字段（title/description/content）+ 必须给 source ——
  // 没来源的不收，专门拦「凭想象编一条听着很对的」。
  routes['POST /api/socialV2/study'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (!headerTokenGate(d, req, key, { tool: 'study', label: 'qq_study', check: 'agentTokenOk' })) return;
    const lcfg = d.resolveLearningConfig(d.getCfg());
    const clean = (v) => d.redactKnownTokensOnly(String(v ?? '')).trim();
    const res = d.addLearning(d.stateDir, {
      kind: body.kind,
      title: clean(body.title),
      description: clean(body.description),
      content: clean(body.content),
      source: clean(body.source),
      outcome: body.outcome,
      tags: Array.isArray(body.tags) ? body.tags.map(clean).slice(0, 6) : []
    }, { lcfg });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.error, problems: res.problems }, res.ok ? 200 : 400);
  };

  // ── 学习闭环：读取端（带 query 召回，不带列清单；kind 可过滤）──
  routes['GET /api/socialV2/study'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    const kind = String(url.searchParams.get('kind') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('study')) { d.sendJson({ ok: false, error: '工具未启用：qq_study_recall' }, 403); return; }
    const lcfg = d.resolveLearningConfig(d.getCfg());
    const items = query
      ? d.recallLearning(d.stateDir, query, { lcfg, limit: 8 })
      : d.listLearning(d.stateDir, { kind: kind || undefined, limit: 20 });
    d.sendJson({
      ok: true,
      mode: query ? 'recall' : 'list',
      count: items.length,
      items: items.map((i) => ({
        id: i.id, kind: i.kind, title: i.title, description: i.description,
        content: i.content, source: i.source, outcome: i.outcome,
        weight: Number(Number(i.weight || 0).toFixed(2)),
        hitCount: Number(i.hitCount) || 0,
        evidenceCount: Number(i.evidenceCount) || 1
      }))
    });
  };

  // ── 学习闭环：删除端（学到假东西要能撤，否则会被反复召回）──
  routes['POST /api/socialV2/study-forget'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('study')) { d.sendJson({ ok: false, error: '工具未启用：qq_study_forget' }, 403); return; }
    const lcfg = d.resolveLearningConfig(d.getCfg());
    const res = d.removeLearning(d.stateDir, {
      id: String(body.id ?? '').trim() || undefined,
      title: String(body.title ?? '').trim() || undefined
    }, { lcfg });
    d.sendJson(res.ok ? { ok: true, ...res } : { ok: false, error: res.error }, res.ok ? 200 : 404);
  };

  // ── 学习闭环：缺口清单（「我该学但还没学」/ 试过不行的）──────
  // 对应 Knowledge-Gap-Aware Harness：先知道缺什么，再去定向学，
  // 而不是漫无目的地刷。这是让「自主学习」有方向的那个钩子。
  routes['GET /api/socialV2/study-gaps'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('study')) { d.sendJson({ ok: false, error: '工具未启用：qq_study_gaps' }, 403); return; }
    d.sendJson({ ok: true, ...d.gaps(d.stateDir) });
  };

  return routes;
}