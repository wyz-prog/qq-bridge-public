// createSocialWindowRoutes：socialV2 窗口族（GET /api/socialV2/constitution 只读 ·
// POST /api/socialV2/notify-window 跨窗带信）从 bridge.js 整族搬出（2026-12-14，第四十刀）。
// 依赖全部按引用注入；返回 { 'METHOD /path': handler }，命中即已处理。
//
// 接线形态铁律（2026-12-14 踩过）：bridge 挂载只写 `route({ req, url })` 单参，
// 所以这里必须是「工厂接 deps、handler 包成 ctx 单参」。写成 (d, ctx) 双参裸函数，
// 线上 ctx=undefined，一访问就 500，而单测自己按双参调，永远绿。
export function createSocialWindowRoutes(d) {
  return {
    'GET /api/socialV2/constitution': (ctx) => H0(d, ctx),
    'POST /api/socialV2/notify-window': (ctx) => H1(d, ctx),
  };
}

const H0 = async (d, ctx) => {
  const { req, url } = ctx;
  // 与其他 agent 端点同一套鉴权：传 token 就必须有效。
  const key = String(url.searchParams.get('key') ?? '').trim();
  if (key && req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) {
    d.sendJson({ ok: false, error: 'agent token 无效' }, 403);
    return;
  }
  const text = d.loadConstitution(d.ROOT, d.resolveConstitutionConfig(d.cfg));
  if (!text) { d.sendJson({ ok: false, error: '宪法文件不存在，管理员还没写' }, 404); return; }
  d.sendJson({ ok: true, text, chars: text.length, readonly: true });
};

const H1 = async (d, ctx) => {
  const body = await d.readBody();
  const fromKey = String(body.fromKey ?? '').trim();
  const toKey = String(body.toKey ?? '').trim();
  const content = String(body.content ?? '').trim();
  const asReminder = body.asReminder === true;
  if (!fromKey || !toKey || !content) { d.sendJson({ ok: false, error: 'fromKey/toKey/content 不能为空' }, 400); return; }
  if (!/^(group:\d+|private:\d+)$/.test(toKey)) { d.sendJson({ ok: false, error: 'toKey 格式必须是 group:群号 或 private:QQ号' }, 400); return; }
  if (fromKey === toKey) { d.sendJson({ ok: false, error: '不能给自己传话' }, 400); return; }
  if (ctx.req.headers['x-agent-token'] && !d.agentTokenOk(fromKey, ctx.req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (ctx.req.headers['x-agent-token'] && !d.v2SessionAllowed(fromKey)) { d.sendJson({ ok: false, error: '来源不在当前模式允许范围内' }, 403); return; }
  const st = d.getSocialV2State(toKey);
  if (!st) { d.sendJson({ ok: false, error: '找不到目标窗口状态' }, 500); return; }
  const tag = asReminder ? '【提醒】' : '【带信】';
  d.appendMemoryV2(st, 'activeTopic', `${tag}来自${fromKey}：${content}`);
  d.saveSocialV2State();
  d.log(`[notify] ${fromKey} → ${toKey}：${content.slice(0, 40)}`);
  d.sendJson({ ok: true, fromKey, toKey, content });
};