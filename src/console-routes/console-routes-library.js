// createLibraryRoutes：由 AST 切段器从 bridge.js 搬出的端点族（'/api/console/kb-followup' / '/api/library' / '/api/library/followups' / '/api/watchlist' / '/api/watchlist' / '/api/redundancy' / '/api/redundancy' / '/api/daily-brief'）
// 依赖全部走 deps.*（按引用注入；let 状态请传 getter）；返回 { 'METHOD /path': handler }，命中即已处理。
import fsDefault from 'node:fs';

export function createLibraryRoutes(deps) {
  return {
    'GET /api/console/kb-followup': (ctx) => H0(deps, ctx),
    'GET /api/library': (ctx) => H1(deps, ctx),
    'GET /api/library/tree': (ctx) => H1T(deps, ctx),
    'POST /api/library/followups': (ctx) => H2(deps, ctx),
    'GET /api/watchlist': (ctx) => H3(deps, ctx),
    'POST /api/watchlist': (ctx) => H4(deps, ctx),
    'GET /api/redundancy': (ctx) => H5(deps, ctx),
    'POST /api/redundancy': (ctx) => H6(deps, ctx),
    'GET /api/daily-brief': (ctx) => H7(deps, ctx),
  };
}

const H0 = async (deps, ctx) => {
  const { req, url } = ctx;
  if (req.method !== 'GET') return;
  try {
    const refresh = url.searchParams.get('refresh') === '1';
    const mod = await deps.loadKbFollowup();
    if (!refresh) {
      const cached = await import('node:fs').then((fs) => {
        try { return JSON.parse(fs.readFileSync(mod.REPORT_FILE, 'utf8')); } catch { return null; /* 缓存读不到按未命中，重建 */ }
      });
      if (cached) { deps.sendJson({ ...cached, cached: true }); return; }
    }
    const rep = await mod.buildReport({ doRun: false });
    if (!refresh) { try { mod.saveReport(rep); } catch (e) { deps.log(`控制台：体检报告落盘失败（下次重建）：${e?.message || e}`); } }
    deps.sendJson({ ...rep, cached: false });
  } catch (err) {
    deps.sendJson({ ok: false, error: `资料跟进体检失败：${err?.message || err}` }, 500);
  }
  return;
};

const H1 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  try {
    // 走 mtime 感知的加载器：改完脚本不用重启桥接就生效（见 loadLibraryIndex 注释）
    const mod = await deps.loadLibraryIndex();
    deps.sendJson(await mod.buildLibrary());
  } catch (err) {
    deps.sendJson({ ok: false, error: `图书馆索引读取失败：${err?.message || err}` }, 500);
  }
  return;
};

// 3D 展厅用的「项目 → 大分支」树。与 /api/library 同一个 mtime 感知加载器，
// 改完 library-index.mjs 不用重启桥接；展厅每次打开都取一次，保证看到的是当下磁盘上的卡片。
const H1T = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  try {
    const mod = await deps.loadLibraryIndex();
    if (typeof mod.buildTree !== 'function') {
      deps.sendJson({ ok: false, error: 'library-index 里还没有 buildTree（脚本未更新或加载到了旧版本）' }, 501);
      return;
    }
    deps.sendJson(mod.buildTree());
  } catch (err) {
    deps.sendJson({ ok: false, error: `图书馆项目树读取失败：${err?.message || err}` }, 500);
  }
  return;
};

const H2 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return;
  try {
    const body = await deps.readBody(64 * 1024);
    const mod = await deps.loadLibraryFollowups();
    const action = String(body?.action || '').trim();
    // agent 只能「登记」：删除/标记已处理属于管理动作，不能由 AI 代劳
    if (req.headers['x-agent-token'] && action !== 'add') {
      deps.sendJson({ ok: false, error: '该接口对 AI 只开放登记（add）' }, 403);
      return;
    }
    if (action === 'add') {
      const r = await mod.addManual({ project: body?.project, title: body?.title });
      if (r.ok) deps.log(`控制台：待跟进手动登记「${String(body?.title ?? '').slice(0, 40)}」${r.duplicated ? '（已存在）' : ''}`);
      deps.sendJson(r.ok ? { ok: true, item: r.item, duplicated: !!r.duplicated } : { ok: false, error: r.error }, r.ok ? 200 : 400);
      return;
    }
    if (action === 'remove') {
      const r = await mod.removeManual(body?.id);
      if (r.ok) deps.log(`控制台：待跟进手动登记已删除（${String(body?.id ?? '')}）`);
      deps.sendJson(r.ok ? { ok: true } : { ok: false, error: r.error }, r.ok ? 200 : 400);
      return;
    }
    if (action === 'done' || action === 'undone') {
      const r = await mod.setDismissed(body?.key, action === 'done');
      if (r.ok) deps.log(`控制台：待跟进「${String(body?.key ?? '').slice(0, 60)}」→ ${action === 'done' ? '已处理' : '恢复跟进'}`);
      deps.sendJson(r.ok ? { ok: true, key: r.key, dismissed: r.dismissed } : { ok: false, error: r.error }, r.ok ? 200 : 400);
      return;
    }
    deps.sendJson({ ok: false, error: '未知 action（add / remove / done / undone）' }, 400);
  } catch (err) {
    deps.sendJson({ ok: false, error: `待跟进写入失败：${err?.message || err}` }, err?.statusCode || 500);
  }
  return;
};

const H3 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  try {
    const mod = await deps.loadWatchlist();
    deps.sendJson(mod.buildWatchlist());
  } catch (err) {
    deps.sendJson({ ok: false, error: `监察组读取失败：${err?.message || err}` }, 500);
  }
  return;
};

// 控制台写接口的公共前置：读 body + 拦 AI 令牌（监察组与冗余清单都不许 AI 写）。
// 2026-12-14：H4/H6 原来是同一段 7 行（readBody + 403 守卫 + action 解构），jscpd 报了
// 一条 101 tokens 的自克隆。这段差别只有一句 forbidden 文案，抽出来两边共用，重复消失，
// 语义一点没变——不是靠抬基线过的。
const consoleWriteBody = async (deps, req, forbidden) => {
  const body = await deps.readBody(64 * 1024);
  if (req.headers['x-agent-token']) {
    deps.sendJson({ ok: false, error: forbidden }, 403);
    return null;
  }
  return { body, action: String(body?.action || '').trim() };
};

const H4 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return;
  try {
    const guard = await consoleWriteBody(deps, req, '监察组写操作只对控制台开放（结论必须带人的证据）');
    if (!guard) return;
    const { body, action } = guard;
    const mod = await deps.loadWatchlist();
    let r;
    if (action === 'add') r = mod.addItem(body?.item || body);
    else if (action === 'verdict') r = await mod.setVerdict(body?.id, body?.verdict, body?.note);
    else if (action === 'reopen') r = await mod.reopen(body?.id);
    else if (action === 'remove') r = await mod.removeItem(body?.id);
    else {
      deps.sendJson({ ok: false, error: '未知 action（add / verdict / reopen / remove）' }, 400);
      return;
    }
    if (r.ok) deps.log(`控制台：监察组 ${action} ${String(body?.item?.title || body?.id || '').slice(0, 40)}${r.duplicated ? '（已存在）' : ''}`);
    deps.sendJson(r.ok ? { ok: true, ...r } : { ok: false, error: r.error }, r.ok ? 200 : 400);
  } catch (err) {
    deps.sendJson({ ok: false, error: `监察组写入失败：${err?.message || err}` }, 500);
  }
  return;
};

const H5 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  try {
    const mod = await deps.loadRedundancyScan();
    const snap = mod.buildSnapshot();
    if (!snap.generatedAt) {
      deps.sendJson({ ok: false, error: '还没有扫描过', hint: 'node scripts/redundancy-scan.mjs' }, 404);
      return;
    }
    deps.sendJson(snap);
  } catch (err) {
    deps.sendJson({ ok: false, error: `冗余清单读取失败：${err?.message || err}` }, 500);
  }
  return;
};

const H6 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return;
  try {
    const guard = await consoleWriteBody(deps, req, '冗余清单写操作只对控制台开放');
    if (!guard) return;
    const { body, action } = guard;
    if (action === 'scan') {
      // 干净检出/沙箱里 ROOT 可能是临时目录：脚本不在就别起子进程，直接告诉调用方
      // （否则子进程必然 MODULE_NOT_FOUND，控制台还回「已开始扫描」，等于骗人）。
      const scanScript = deps.path.join(deps.ROOT, 'scripts', 'redundancy-scan.mjs');
      if (!(deps.fs || fsDefault).existsSync(scanScript)) {
        deps.sendJson({ ok: false, error: 'ROOT 下没有 scripts/redundancy-scan.mjs（干净检出/测试沙箱）' }, 503);
        return;
      }
      const child = deps.spawn(process.execPath, [scanScript], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      deps.sendJson({ ok: true, started: true, hint: '扫描通常 2~5 秒，稍后刷新本页' });
      return;
    }
    if (action === 'mark') {
      const mod = await deps.loadRedundancyScan();
      const r = mod.setMark(body?.id, body?.status, body?.note);
      if (r.ok) deps.log(`控制台：冗余清单标记 ${String(body?.id)} → ${r.item?.status}`);
      deps.sendJson(r.ok ? { ok: true, item: r.item } : { ok: false, error: r.error }, r.ok ? 200 : 400);
      return;
    }
    deps.sendJson({ ok: false, error: '未知 action（scan / mark）' }, 400);
  } catch (err) {
    deps.sendJson({ ok: false, error: `冗余清单写入失败：${err?.message || err}` }, 500);
  }
  return;
};

const H7 = async (deps, ctx) => {
  const { req, url } = ctx;
  if (req.method !== 'GET') return;
  let brief = deps.readJsonSafe(deps.DAILY_BRIEF_FILE, null);
  // 2026-11-21：日报只在开工时算一次，当天没开新会话时点「刷新」永远是旧结论。
  // 这里发现日期不是今天就现场重算一次（kb-gate daily-brief），失败照旧返回旧结论。
  // 2026-11-28：只按日期判 stale 导致「当天点刷新永远没反应」（用户报「还是不好用」）。
  // 控制台按钮改为带 ?refresh=1 强制重算一次，仍然走 --fast（200ms 级，余额用缓存）。
  const force = url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === '1';
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const stale = !brief || String(brief.date || '').slice(0, 10) !== today;
  let rebuilt = false;
  if ((stale || force) && Date.now() - deps.dailyBriefRebuildAt > 10_000) {
    deps.touchDailyBriefRebuildAt();
    try {
      // --fast：跳过几十秒的余额刷新，只用缓存秒回；完整刷新交给每天开工
      deps.execFileSync(process.execPath, [deps.KB_GATE_SCRIPT, 'daily-brief', '--fast'], { timeout: 20_000, windowsHide: true, stdio: 'ignore' });
      brief = deps.readJsonSafe(deps.DAILY_BRIEF_FILE, brief);
      rebuilt = true;
    } catch { /* 重算失败不拖垮接口：继续用旧结论 */ }
  }
  if (!brief) {
    deps.sendJson({ ok: false, error: '今天还没开过工（kb-gate 未写入）', hint: '开一次新的 DSH 会话即可生成' }, 404);
    return;
  }
  // 积分日报表格（2026-12-02）：从同一份 brief.lines 解析，保证与上方日报同源。
  let creditTable = [];
  let tableNote = '';
  let guardian = null;
  let raccoonUsage = {};
  try {
    const guard = deps.readJsonSafe('/home/user/.dsh/.huawei-connect/credit-guard-state.json', null);
    const gb = guard && Number(guard?.officeace?.remain);
    // 每日刷新供应商进余额表（2026-12-02 老大令）：loomy 读 model-pools，魔塔读签到快照。
    // 与日报同源的其余行一起落 credit-snapshots，次日 delta 直接显示积分有没有被用掉。
    const dailyRefresh = [];
    const mp = deps.readJsonSafe(deps.path.join(deps.STATE_DIR, 'model-pools.json'), null);
    const routerPool = mp && mp.pools && mp.pools.router;
    if (routerPool) dailyRefresh.push({ platform: 'loomy', account: '合计', balance: routerPool.balance, signin: '每日刷新', note: '每日赠送积分，不探针' });
    const ms = deps.readJsonSafe(deps.path.join(deps.STATE_DIR, 'modelscope-checkin.json'), null);
    for (const a of ((ms && ms.accounts) || [])) {
      if (!a || a.ok === false) continue;
      dailyRefresh.push({ platform: '魔塔', account: a.label || a.key, balance: a.balance, signin: '每日刷新', note: '签到即领，不用完清零' });
    }
    const rows = deps.parseCreditTable(brief.lines, { guanguanBalance: gb > 0 ? gb : null, dailyRefresh });
    const snaps = deps.readJsonSafe(deps.CREDIT_SNAPSHOT_FILE, {}) || {};
    const date = String(brief.date || today).slice(0, 10);
    const hadHistory = Object.keys(snaps).some((k) => k !== date);
    deps.applyYesterday(rows, snaps, date);
    // 当天首次读到就落一份快照；已有则不动（刷新不覆盖当天基线）。
    if (!snaps[date]) {
      snaps[date] = deps.snapshotOf(rows, date);
      const keys = Object.keys(snaps).sort();
      for (const k of keys.slice(0, Math.max(0, keys.length - 14))) delete snaps[k]; // 只留 14 天
      deps.atomicWriteJson(deps.CREDIT_SNAPSHOT_FILE, snaps);
    }
    // 浣熊昨日用量：官方账单有逐笔流水，精确到消耗/赠送分开；其余平台无账单，
    // 继续用余额差（delta）显示并在注记里标明是估算。账单失败不影响表格其余行。
    let usageNote = '';
    try {
      const usage = await deps.getRaccoonUsage();
      raccoonUsage = usage;
      const hit = Object.keys(usage).length;
      if (hit) {
        deps.mergeUsage(rows, usage);
        usageNote = `浣熊 ${hit} 个号昨日用量取自官方账单（精确）`;
      }
    } catch { /* 降级：浣熊行保持「—」 */ }
    // 本地账本昨日用量（2026-12-05）：零探针、不打扰厂家。浣熊用官方账单（上面已 merge），
    // 其余平台把 token-usage.jsonl 昨日真实调用并进行，标「本地记账」。账本记 token 不是积分，
    // 前端会标清来源，不冒充官方积分。读文件失败只影响这一格，不拖垮表格。
    try {
      const localAgg = deps.readDayUsage(deps.TOKEN_USAGE_FILE, deps.bjDay(Date.now() - 86400000));
      deps.mergeLocalUsage(rows, localAgg);
    } catch { /* 降级：本地用量列显示「—」 */ }
    creditTable = rows;
    if (!hadHistory) tableNote = '今日起记录余额，明日可见「较昨日」';
    if (usageNote) tableNote = tableNote ? tableNote + ' · ' + usageNote : usageNote;
  } catch (e) {
    tableNote = '表格解析失败：' + (e && e.message ? e.message : e);
  }
  // 积分守卫：只读建议，复用本轮已取的账单用量（今日消耗）。失败不影响日报。
  try {
    guardian = await deps.getGuardian(raccoonUsage);
  } catch { /* 降级：不带守卫字段 */ }
  deps.sendJson({ ok: true, brief, rebuilt, creditTable, tableNote, guardian });
  return;
};

export const __deps = ["loadKbFollowup","loadLibraryFollowups","loadRedundancyScan","loadWatchlist","touchDailyBriefRebuildAt","CREDIT_SNAPSHOT_FILE","DAILY_BRIEF_FILE","KB_GATE_SCRIPT","ROOT","STATE_DIR","TOKEN_USAGE_FILE","applyYesterday","atomicWriteJson","bjDay","dailyBriefRebuildAt","execFileSync","getGuardian","getRaccoonUsage","loadLibraryIndex","log","mergeLocalUsage","mergeUsage","parseCreditTable","path","readBody","readDayUsage","readJsonSafe","sendJson","snapshotOf","spawn"];
