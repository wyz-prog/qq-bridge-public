// createSlangIdRoutes：由 AST 切段器从 bridge.js 搬出的端点族（黑话单条子资源 4 端点）
// 路径不是字面量而是正则：/api/slang/:id 与 /api/slang/:id/(confirm|reject)，所以这一族没有
// `${METHOD} ${pathname}` 键表，而是「先算 slangMatch，再按 4 个条件分派」——条件与 bridge 原 4 个
// if 逐字一致（verify 比对 cond 原文），handler 体逐行一致（只做 deps.* 注入）。
// route() 返回 true=已处理、false=未命中（调用方继续往后试端点）：undefined 会被当成未命中，
// 所以这里每个出口都显式给 true/false。
// 与 src/console-routes-slang.js（她的 /api/socialV2/slang/query|submit）和 console-routes-slang-admin.js
// （库管理 9 端点）都不是一回事：这一族是单条黑话的改/确认/拒绝/删。
// slangEntries 与第 51 刀同一套 slangState.entries getter/setter（PATCH 会整条替换 entries[idx]、
// DELETE 会 splice，虽不整体换数组，但走同一口子避免两处状态口径分叉）。
// 写盘一律 saveSlangStore：只读降级由 bridge 侧前置守卫回 503，模块内不重复判（判两处会分叉）。


// PATCH 与 confirm 都按同一套字段把 body 搬进 entry（五个字段，sources 取前 10）。
// 各自贴五行会被 jscpd 判成克隆对，收口成一个函数。
const copyFields = (entry, body) => {
  if (body.meaning !== undefined) entry.meaning = String(body.meaning ?? '').trim();
  if (body.usage !== undefined) entry.usage = String(body.usage ?? '').trim();
  if (body.example !== undefined) entry.example = String(body.example ?? '').trim();
  if (body.risk !== undefined) entry.risk = String(body.risk ?? '').trim();
  if (body.sources !== undefined) entry.sources = Array.isArray(body.sources) ? body.sources.map(String).filter(Boolean).slice(0, 10) : [];
};

// 4 个 handler 共用：按 id 定位条目。原本每处各贴三行（id / findIndex / 404），
// 四个 handler 拼起来会被 jscpd 判成克隆对，收口成一行调用。
const locate = (deps, id) => deps.slangState.entries.findIndex((e) => e.id === id);

export function createSlangIdRoutes(deps) {
  return async function route(ctx) {
    const { req, url } = ctx;
    const slangMatch = url.pathname.match(/^\/api\/slang\/([^/]+)(?:\/(confirm|reject))?$/);
    if (req.method === 'PATCH' && slangMatch && !slangMatch[2]) { await H0(deps, ctx, slangMatch); return true; }
    if (req.method === 'POST' && slangMatch && slangMatch[2] === 'confirm') { await H1(deps, ctx, slangMatch); return true; }
    if (req.method === 'POST' && slangMatch && slangMatch[2] === 'reject') { await H2(deps, ctx, slangMatch); return true; }
    if (req.method === 'DELETE' && slangMatch && !slangMatch[2]) { await H3(deps, ctx, slangMatch); return true; }
    return false;
  };
}

const H0 = async (deps, ctx, slangMatch) => {
  const id = slangMatch[1];
  const idx = locate(deps, id);
  if (idx < 0) { deps.sendJson({ ok: false, error: '黑话不存在' }, 404); return; }
  const body = await deps.readBody();
  const entry = { ...deps.slangState.entries[idx] };
  if (body.content !== undefined) entry.content = String(body.content ?? '').trim();
  if (body.content !== undefined && deps.slangState.entries.some((e) => e.id !== id && e.content === entry.content)) {
    deps.sendJson({ ok: false, error: `黑话「${entry.content}」已存在` }, 400);
    return;
  }
  copyFields(entry, body);
  if (body.status !== undefined && [deps.SLANG_STATUS.CANDIDATE, deps.SLANG_STATUS.CONFIRMED, deps.SLANG_STATUS.REJECTED].includes(body.status)) entry.status = body.status;
  if (!entry.content) { deps.sendJson({ ok: false, error: '黑话内容不能为空' }, 400); return; }
  entry.updatedAt = new Date().toISOString();
  deps.slangState.entries[idx] = entry;
  deps.saveSlangStore();
  deps.log(`控制台：更新黑话「${entry.content}」`);
  deps.sendJson({ ok: true, entry });
  return;
};

const H1 = async (deps, ctx, slangMatch) => {
  const idx = locate(deps, slangMatch[1]);
  if (idx < 0) { deps.sendJson({ ok: false, error: '黑话不存在' }, 404); return; }
  const body = await deps.readBody();
  const entry = deps.slangState.entries[idx];
  copyFields(entry, body);
  if (!entry.meaning) {
    deps.sendJson({ ok: false, error: '请先填写含义再确认，否则不会注入 AI 上下文' }, 400);
    return;
  }
  entry.status = deps.SLANG_STATUS.CONFIRMED;
  entry.updatedAt = new Date().toISOString();
  deps.saveSlangStore();
  deps.log(`控制台：确认黑话「${entry.content}」`);
  deps.sendJson({ ok: true, entry });
  return;
};

const H2 = async (deps, ctx, slangMatch) => {
  const idx = locate(deps, slangMatch[1]);
  if (idx < 0) { deps.sendJson({ ok: false, error: '黑话不存在' }, 404); return; }
  const entry = deps.slangState.entries[idx];
  entry.status = deps.SLANG_STATUS.REJECTED;
  entry.updatedAt = new Date().toISOString();
  deps.saveSlangStore();
  deps.log(`控制台：拒绝黑话「${entry.content}」`);
  deps.sendJson({ ok: true, entry });
  return;
};

const H3 = async (deps, ctx, slangMatch) => {
  const idx = locate(deps, slangMatch[1]);
  if (idx < 0) { deps.sendJson({ ok: false, error: '黑话不存在' }, 404); return; }
  const [removed] = deps.slangState.entries.splice(idx, 1);
  deps.saveSlangStore();
  deps.log(`控制台：删除黑话「${removed.content}」`);
  deps.sendJson({ ok: true, removed });
  return;
};
