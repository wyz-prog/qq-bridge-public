// createOwnerTodoRoutes：由 AST 切段器从 bridge.js 搬出的端点族（'/api/pending' / '/api/owner-todo' / '/api/owner-todo/done' / '/api/owner-todo/reopen'）
// 依赖全部走 deps.*（按引用注入；let 状态请传 getter）；返回 { 'METHOD /path': handler }，命中即已处理。

export function createOwnerTodoRoutes(deps) {
  return {
    'GET /api/pending': (ctx) => H0(deps, ctx),
    'GET /api/owner-todo': (ctx) => H1(deps, ctx),
    'POST /api/owner-todo/done': (ctx) => H2(deps, ctx),
    'POST /api/owner-todo/reopen': (ctx) => H3(deps, ctx),
  };
}

// 收口：销账与撤销的前奏（读 body + 取 id + 缺 id 就 400）一模一样，抽成一函数。
const todoIdOf = (deps, body) => {
  const id = String(body.id ?? '').trim();
  if (!id) deps.sendJson({ ok: false, error: '缺少 id' }, 400);
  return id || null;
};

const H0 = async (deps, ctx) => {
  const list = [];
  for (const [key, p] of deps.pending.entries()) {
    list.push({
      key,
      kind: p.kind,
      sessionId: p.sessionId,
      ...(p.kind === 'approval' ? { toolName: p.toolName, reason: p.reason, approvalId: p.approvalId } : {}),
      ...(p.kind === 'question' ? { questions: p.questions } : {})
    });
  }
  deps.sendJson({ pending: list });
  return;
};

const H1 = async (deps, ctx) => {
  const { open, done } = deps.listOwnerTodo({ includeDone: true, limitDone: 5 });
  // 顺手把「别处也在等老大」的数量带出来：老大要的是「一个地方看全」，
  // 只给自己的条目、让他再去翻监察组/图书馆，等于没解决他原本的抱怨。
  // 这里只给计数与最急的几条，明细仍在各自页面处理（销账只能人做，AI 不许自己结案）。
  let watch = { overdue: 0, observing: 0, top: [] };
  try {
    const mod = await deps.loadWatchlist();
    const w = mod.buildWatchlist();
    watch = {
      overdue: Number(w?.summary?.overdue) || 0,
      observing: Number(w?.summary?.observing) || 0,
      top: (Array.isArray(w?.items) ? w.items : [])
        .filter((i) => i && i.overdue)
        .slice(0, 3)
        .map((i) => ({ title: i.title || i.id, project: i.project || '', dueInDays: i.dueInDays ?? null }))
    };
  } catch { /* 监察台账读不出来不该拖垮收件箱 */ }
  // 管家「待你拍板」也只给计数：它的条目和收件箱里的常常指向同一件事
  // （例如压缩体检那条既是管家 P2、也是收件箱里的一项），复制过来会变成
  // 两行看起来重复的东西，老大反而要多判断一次"这是不是同一件"。
  let butler = { count: 0, top: [] };
  try {
    const bj = JSON.parse(deps.fs.readFileSync(deps.path.join(deps.STATE_DIR, 'butler', 'latest.json'), 'utf8'));
    const l3 = Array.isArray(bj?.l3) ? bj.l3 : [];
    butler = {
      count: l3.length,
      at: bj?.at || null,
      top: l3.slice(0, 3).map((i) => ({ title: i.title || '', severity: i.severity || '' }))
    };
  } catch { /* 管家还没跑过就没有，正常 */ }
  // 先扫一遍终态：已判的直接归档，「我该办完」滞留超期的撤出主区。
  // 放在读接口里而不是定时器里——老大每次打开面板，清单就是自洁的。
  let swept = { done: [], stale: [] };
  try { swept = deps.sweepOwnerTodo({ lockTimeoutMs: 400 }); } catch { /* 锁忙就下次再扫，不影响读 */ }
  const view = deps.ownerTodoView();
  const fresh = swept.done.length || swept.stale.length;
  const after = fresh
    ? { open: deps.listOwnerTodo({ includeDone: true, limitDone: 5 }), view: deps.ownerTodoView() }
    : { open: { open, done }, view };
  // 主动提醒（2026-12-08）：老大打开面板本身是个「我还在看」的事件。
  // 异步跑派发器扫一遍主区——挂了几天没决的高价值决断会在此刻催办（L3）。
  // 账本去重保证同级别只推一次，不会每次打开都轰炸；不阻塞响应。
  try {
    const remindScript = deps.path.join(deps.ROOT, 'scripts', 'owner-remind-dispatch.mjs');
    if (deps.fs.existsSync(remindScript)) {
      deps.setImmediate(() => {
        deps.execFile(process.execPath, [remindScript],
          { timeout: 30_000, windowsHide: true, cwd: deps.ROOT },
          (err, stdout) => {
            const line = String(stdout || '').trim().split(/\r?\n/).pop()
              || (err ? `派发失败：${String(err?.message ?? err).slice(0, 100)}` : '');
            if (line) deps.log(`[owner-remind] 面板访问派发 → ${line}`);
            // 有队列就补推（QQ 私聊兜底）
            deps.execFile(process.execPath, [remindScript, '--flush'],
              { timeout: 30_000, windowsHide: true, cwd: deps.ROOT },
              () => {});
          });
      });
    }
  } catch { /* 提醒是 courtesy，绝不拖垮读接口 */ }
  // items 保留全量兼容旧前端；main 是主区，buckets 是折叠区
  deps.sendJson({
    ok: true,
    count: after.view.main.length,
    totalOpen: after.open.open.length,
    items: after.open.open,
    main: after.view.main,
    buckets: after.view.buckets,
    counts: after.view.counts,
    silent: after.view.silent,
    deferred: after.view.deferred,
    deferredCount: after.view.deferredCount,
    swept: fresh ? swept : undefined,
    done: after.open.done,
    watch, butler, updatedAt: Date.now(),
  });
  return;
};

const H2 = async (deps, ctx) => {
  const body = await deps.readBody();
  const id = todoIdOf(deps, body);
  if (!id) return;
  try {
    // 400ms 上限：这条路径跑在主进程里，长时间同步自旋会卡住整个消息循环
    const it = deps.markOwnerTodoDone(id, String(body.note ?? ''), { lockTimeoutMs: 400 });
    deps.log(`控制台：待办已标记处理「${it.title}」（${it.doneNote || '未填处理说明'}）`);
    deps.sendJson({ ok: true, item: it });
  } catch (e) {
    const busy = e?.code === 'LOCK_BUSY';
    deps.sendJson({ ok: false, error: e?.message || String(e) }, busy ? 409 : 400);
  }
  return;
};

const H3 = async (deps, ctx) => {
  const body = await deps.readBody();
  const id = todoIdOf(deps, body);
  if (!id) return;
  try {
    const it = deps.reopenOwnerTodo(id, { lockTimeoutMs: 400 });
    deps.log(`控制台：待办撤销处理「${it.title}」，重新回到待定`);
    deps.sendJson({ ok: true, item: it });
  } catch (e) {
    deps.sendJson({ ok: false, error: e?.message || String(e) }, 400);
  }
  return;
};

export const __deps = ["ROOT","STATE_DIR","execFile","fs","listOwnerTodo","log","markOwnerTodoDone","ownerTodoView","path","pending","readBody","reopenOwnerTodo","sendJson","setImmediate","sweepOwnerTodo"];
