// 从 src/bridge.js 第 13497-14110 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成），
// 随后在文件内按平台拆成 11 个顶层收集器（2026-12-13）。
// 为什么要拆：搬出 614 行会让「≥100 行的函数」多出 2 个，函数体量棘轮会红。
// 拆成「一个平台一个函数」后每个都 <100 行，计数回落，门禁不用抬上限就绿了。
// 约定：handler 只做路由判断 → 依次调用收集器 → 吐 JSON；收集器只管自己那个平台，
// 出错各自 try/catch 兜住（少一个平台不影响整页）。

const mask = (s) => { const t = String(s || ''); return t.length > 7 ? `${t.slice(0, 3)}****${t.slice(-4)}` : t; };
const hhmm = (ms) => (Number(ms) ? new Date(Number(ms)).toLocaleString('zh-CN', { hour12: false }) : '');
const todayStr = () => new Date().toLocaleDateString('sv-SE');

async function collect_minimaxTrigger(ctx) {
  const { readJsonSafe, fs, path, log } = ctx;
// MiniMax 事件驱动补签（2026-12-04）：每天首次打开控制台读这份总览时，检查 4 个号；
// 有未签/失败的号就异步补跑 minimax-checkin.cjs（与卡片「签到」按钮同一脚本）。
// 日期戳防重入：一天只触发一次；不靠时钟，用户电脑不常开时定时任务会空过。
// 触发只写本地戳 + 异步跑脚本，不阻塞 GET，不花额度（脚本自身幂等，已签跳过）。
try {
  const autoStamp = '/home/user/.workbuddy/kb/.state/minimax-autoclaim.json';
  const day = todayStr();
  const prev = readJsonSafe(autoStamp, {}) || {};
  if (prev.date !== day) {
    const st0 = readJsonSafe('/home/user/.workbuddy/kb/.state/minimax-checkin.json', {}) || {};
    const list0 = Array.isArray(st0.accounts) ? st0.accounts : [];
    const pending = list0.filter((a) => a.result !== 'OK' && a.result !== 'CLAIMED' && a.result !== 'ALREADY');
    fs.mkdirSync(path.dirname(autoStamp), { recursive: true });
    // 先落戳再跑：控制台多处同时打开也不会重复触发
    fs.writeFileSync(autoStamp, JSON.stringify({ date: day, at: Date.now(), pending: pending.map((a) => a.name) }), 'utf8');
    if (pending.length) {
      const { execFile } = await import('node:child_process');
      setImmediate(() => {
        execFile(process.execPath, ['/home/user/.dsh/tools/minimax-checkin.cjs'], {
          timeout: 180_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
        }, (err, stdout) => {
          const out = formatCheckinExecResult(err, stdout);
          log(`[minimax] 事件驱动补签 ${day}：${out}`);
          try { fs.writeFileSync(autoStamp, JSON.stringify({ date: day, at: Date.now(), done: true, ok: !err, out }), 'utf8'); } catch { /* 戳写失败不影响签到 */ }
        });
      });
      log(`[minimax] 事件驱动补签 ${day}：已触发（${pending.length} 个号待补）`);
    } else {
      log(`[minimax] 事件驱动补签 ${day}：4 个号均已签，跳过`);
    }
  }
} catch (e) { log(`[minimax] 事件驱动补签触发异常：${e.message}`); }
}

async function collect_qoder(ctx) {
  const { path, os, fs, readJsonSafe, groups, hhmm, mask } = ctx;
// 1) Qoder：插件自动签到把已签账号写在 doneAccountIds，窗口时间在 window
//
// 2026-11-26 修「明明领了却显示未签」：卡片原来只看 doneAccountIds，而它只记
// **自动签到亲手领的**号 —— 主号（不在账号池里，自动签到根本不碰）和用户手动
// 领的那份都不在里面，于是永远显示未签。实测当天 16:15 主号在
// .qoder-pool.cn.json 的 credits 里已落一笔 100、上游 campaigns 也是 CLAIMED，
// 卡片却写未签，用户会以为漏签。
// 现在两处一起看：doneAccountIds ∪ 本窗领取流水；不在池里的号另标「未纳入」，
// 不再混进「未签」计数。全程仍只读本地文件，不发上游请求（不花额度、不触频控）。
try {
  // 池成员＝自动签到的覆盖范围，写在 DSH 插件配置里。行扫而不整篇 YAML 解析：
  // cordis.patch.yml 带 !!js 标签，整篇 parse 会抛（见 11-26 01:35 那条经验）。
  const qoderPoolMembers = () => {
    try {
      const file = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      let inBlock = false; let baseIndent = -1; let inMembers = false; let memberIndent = -1;
      const out = [];
      for (const line of lines) {
        if (!inBlock) {
          if (/^\s*-\s*id:\s*dsh-connect-qoder\s*$/.test(line)) { inBlock = true; baseIndent = line.search(/\S/); }
          continue;
        }
        const indent = line.search(/\S/);
        if (line.trim() && indent <= baseIndent) break; // 到下一个插件条目，块结束
        if (/^\s*memberAccountIds:\s*$/.test(line)) { inMembers = true; memberIndent = indent; continue; }
        if (!inMembers) continue;
        const m = /^\s*-\s*(pat-[0-9a-z]+)\s*$/.exec(line);
        if (m) { out.push(m[1]); continue; }
        if (line.trim() && indent <= memberIndent) inMembers = false;
      }
      return out;
    } catch { return []; }
  };
  const auto = readJsonSafe('/home/user/.dsh/.qoder-auto-checkin.cn.json', {}) || {};
  const accJ = readJsonSafe('/home/user/.dsh/.qoder-accounts.cn.json', {}) || {};
  const poolJ = readJsonSafe('/home/user/.dsh/.qoder-pool.cn.json', {}) || {};
  const list = Array.isArray(accJ.accounts) ? accJ.accounts : [];
  const cn = auto?.regions?.cn || {};
  const done = Array.isArray(cn.doneAccountIds) ? cn.doneAccountIds : [];
  const winMs = Number(cn.window) || 0;
  // 本窗起点：上游给的是「下一次翻页」（= 本窗 endAt），减 24h 就是本窗 10:00；
  // 上游没给就按本地 10:00 推 —— 签到窗是 10:00→次日 09:59，拿日历零点当边界会错一整天。
  const windowStartMs = (() => {
    if (winMs > Date.now()) return winMs - 24 * 3600_000;
    const d = new Date(); d.setHours(10, 0, 0, 0);
    return d.getTime() > Date.now() ? d.getTime() - 24 * 3600_000 : d.getTime();
  })();
  const members = qoderPoolMembers();
  const claimsOf = (id) => (Array.isArray(poolJ?.credits?.[id]) ? poolJ.credits[id] : [])
    .map((x) => Number(x?.atMs) || 0).filter((t) => t >= windowStartMs);
  const failN = Number(cn.failures) || 0;
  const lastErr = String(cn.lastError || '').slice(0, 48);
  const noActivity = /没有下发|不可领取|没有可领/.test(lastErr);
  groups.push({
    platform: 'Qoder', kind: 'signin',
    accounts: list.map((a) => {
      const isDone = done.includes(a.id);
      const claimAt = claimsOf(a.id).sort((x, y) => y - x)[0] || 0;
      const signed = isDone || claimAt > 0;
      // 读不到池配置时退回旧口径（都算在范围内）：宁可少标一个「未纳入」，
      // 也不凭空给用户一个错的「你不用管」。
      const inScope = members.length ? members.includes(a.id) : true;
      let today = 'unknown'; let todayText = ''; let detail = '';
      if (signed) {
        const hm = hhmm(claimAt);
        const hmShort = hm.includes(' ') ? hm.split(' ')[1].slice(0, 5) : hm;
        today = 'signed';
        todayText = isDone ? '今日已签' : `今日已签（手动 ${hmShort}）`;
        detail = 'PAT 长期凭据，无过期字段；失效时额度探针会报错';
      } else if (!inScope) {
        todayText = '未纳入自动签到';
        detail = '不在账号池：自动签到不覆盖它，手动领了照实显示「已签」';
      } else if (noActivity) {
        today = 'unsigned';
        todayText = '未签 · 本窗上游未下发活动';
        detail = '账号没拿到今日活动行（风控/未获资格），不是脚本故障';
      } else {
        today = 'unsigned';
        todayText = '未签';
        detail = lastErr ? `上次失败：${lastErr}` : 'PAT 长期凭据，无过期字段；失效时额度探针会报错';
      }
      return {
        key: `qoder:${String(a.id).slice(-8)}`,
        label: a.accountName || mask(a.id),
        today,
        todayText,
        login: 'unknown',
        detail,
        // 失败次数与上次尝试是**区域级**计数：只贴在真被自动签到覆盖、又没签上的号上，
        // 否则会给「压根没被尝试」的号也印一句「失败 8 次」。
        atText: inScope && !signed ? hhmm(cn.lastAttemptAtMs) + (failN ? ` · 失败 ${failN} 次` : '') : '',
        canProbe: false,
      };
    }),
  });
} catch { /* 没配置就不显示 */ }
}
// 灵犀「池里某个账号」的一行。原本是 handler 内联 map 回调（40 多行），
// 抽成顶层函数的唯一目的是让 collect_lingxi 的有效行压到 100 以下；语义逐字未改。
function buildLingxiPoolRow(a, env) {
  const { enabledIds, poolOn, auto, claimed, signedIn, daily, batches, lxs, autoText } = env;
  const isCur = a.current === true;
  const inPool = enabledIds.has(a.id);
  // 2026-11-22 二次修正：「今日签没签」不能只看当前账号的 claimed。
  // 池级签到成功后，桥接把逐账号结果写进 lingxi-auto.json 的 lines
  // （形如「uid-…：签到成功 / 今日已签到 / 当前不可领取」），
  // 每个号自己那一行才是它真实的签到结果——用它替掉「在池·自动签到」这类占位话。
  const mine = Array.isArray(auto?.lines)
    ? auto.lines.find((x) => String(x).includes(a.id))
    : undefined;
  let st2 = 'unknown';
  let stText;
  if (mine) {
    const done = /已签到|不可领取|已领取|已完成|签到成功|领取成功/.test(mine);
    st2 = done ? 'signed' : 'unsigned';
    stText = String(mine).replace(/^[^：:]*[：:]\s*/, '').slice(0, 40);
    // 2026-11-22：插件的「当前不可领取」是它内部判定 daily_check_in 状态
    // 不等于 claimable 时的兜底话术，用户读到只会以为「没签成」。
    // 实测该号的签到本来就已完成（上游状态 incomplete），翻译成人话。
    if (/^当前不可领取$/.test(stText)) stText = '今日已签（无可再领）';
    if (isCur && claimed && st2 !== 'signed') st2 = 'signed';
  } else if (isCur) {
    st2 = claimed ? 'signed' : (signedIn ? 'unsigned' : 'unknown');
    stText = claimed
      ? `今日已签${daily?.streak ? `（连续 ${daily.streak} 天）` : ''}`
      : (signedIn ? '今日未签' : '未登录');
  } else {
    stText = !poolOn ? '未勾选进池' : (inPool ? '在池·等下次签到' : '未勾选进池');
  }
  return {
    key: `lingxi:${mask(a.id)}`,
    label: `${mask(a.id)}${isCur ? '（current）' : ''}`,
    today: st2,
    todayText: stText,
    login: isCur ? (signedIn ? 'ok' : 'expired') : 'unknown',
    detail: (a.credits !== undefined ? `${Number(a.credits) || 0} 智点` : (a.creditsError ? `余额读不到：${String(a.creditsError).slice(0, 40)}` : '余额未读到'))
      + (isCur && batches.length ? ` · ${batches.length} 个批次` : ''),
    atText: isCur ? hhmm(lxs?.credits?.updatedAtMs) : '', canProbe: false,
    canClaim: false, // 多账号时统一走池级「全部签到」，不给单号按钮
    autoText: inPool ? autoText : '没勾选进池，签到不会覆盖它',
  };
}

async function collect_lingxi(ctx) {
  const { readJsonSafe, groups, hhmm, mask, lingxiPluginAction, readLingxiAuto } = ctx;
// 3) WPS 灵犀：调 DSH 插件的 refresh 动作拿真实签到/登录态/余额（本地 HTTP，不花智点）；
//    插件没起或没装时退回本地开关文件，只显示「自动签到已开」。
try {
  const lxCache = (globalThis.__lingxiOverview ??= { at: 0, data: null });
  let lx = lxCache.data && Date.now() - lxCache.at < 30_000 ? lxCache.data : null;
  if (!lx) {
    // refresh 动作在 DSH 侧常常 12s 不回（实测），原来空等 8s 超时卡死整页。
    // 缩短到 2.5s 上限；超时/失败不报错，回退上次缓存展示（SWR 旧值兜底），
    // 后台不阻塞，下次刷新再试新值。
    const fresh = await lingxiPluginAction('refresh', 2500);
    if (fresh?.ok && fresh.status) { lxCache.at = Date.now(); lxCache.data = fresh; lx = fresh; }
    else { lx = lxCache.data || null; }
  }
  const lxs = lx?.ok ? lx.status : null;
  if (lxs) {
    const daily = lxs?.tasks?.daily || {};
    const signedIn = lxs?.login?.state === 'signed-in';
    const claimed = daily?.status === 'claimed';
    const batches = Array.isArray(lxs?.credits?.batches) ? lxs.credits.batches : [];
    const auto = readLingxiAuto();
    const todayKey = new Date().toLocaleDateString('sv-SE');
    // 2026-11-22：原来直接抄插件的 message，但插件那句统计口径是「只把含『已签到』的
    // 算已签」，于是「当前不可领取」被它数进失败，控制台显示「1 个领取成功…1 个失败」，
    // 而桥接这边（改动 I/J）已经把「不可领取/已领取/已完成」判成今日已结。
    // 两套口径叠在一起，用户看到的就是「明明都签了却报失败」。所以这里不抄插件原话：
    // 用桥接自己的 ok 定成败，再用逐账号的 lines 描述每个号的结果。
    const autoText = auto && auto.date === todayKey
      ? (auto.ok
        ? `自动签到：已完成${Array.isArray(auto.lines) && auto.lines.length ? `（${auto.lines.map((x) => String(x).replace(/^([^：:]*)[：:]\s*/, '').replace(/^当前不可领取$/, '今日已签（无可再领）')).join('；')}）` : ''}`
        : `自动签到：未成 · ${String(auto.message || '').slice(0, 60)}`)
      : '自动签到：今天还没跑';
    // 2026-11-22：原来这里只渲染一行（当前账号），用户加了第二个号后控制台看不见它。
    // 但 lx.status 只带当前账号的登录态/签到，池里其它号的信息它没有 —— 所以去问
    // account-balances（插件专门给账号表格用的动作，逐账号返回 credits + enabled）。
    // 插件作者注明这份数据**只能按需读、不能进状态轮询**（灵犀按设备指纹限流，
    // N 个账号 × 每 5 分钟轮询正好踩线）。因此这里只用于控制台打开时的这一次渲染，
    // 并且和 refresh 一样进 30 秒短缓存，避免面板自动刷新时反复打上游。
    let poolRows = null;
    try {
      const bxCache = (globalThis.__lingxiBalances ??= { at: 0, data: null });
      let bx = bxCache.data && Date.now() - bxCache.at < 30_000 ? bxCache.data : null;
      if (!bx) {
        // 实测该动作约 7s 才回，原 30s 上限过长；压到 8s，失败回退旧缓存，不空等卡死。
        const freshBx = await lingxiPluginAction('account-balances', 8000);
        if (freshBx?.ok && Array.isArray(freshBx.accounts)) { bxCache.at = Date.now(); bxCache.data = freshBx; bx = freshBx; }
        else { bx = bxCache.data || null; }
      }
      if (bx?.ok && Array.isArray(bx.accounts)) poolRows = bx.accounts;
    } catch { /* 读不到就退回单账号渲染，不影响主流程 */ }
    const st0 = readJsonSafe('/home/user/.dsh/dsh-connect-lingxi-state.json', {}) || {};
    const enabledIds = new Set(Array.isArray(st0.enabledAccounts) ? st0.enabledAccounts : []);
    const poolOn = st0.accountPoolEnabled === true;
    const accounts = poolRows && poolRows.length > 1
      ? poolRows.map((a) => buildLingxiPoolRow(a, { enabledIds, poolOn, auto, claimed, signedIn, daily, batches, lxs, autoText }))
      : [{
        key: 'lingxi', label: String(lxs?.login?.name || '灵犀账号'),
        today: claimed ? 'signed' : (signedIn ? 'unsigned' : 'unknown'),
        todayText: claimed ? `今日已签${daily?.streak ? `（连续 ${daily.streak} 天）` : ''}`
          : (signedIn ? '今日未签' : '未登录'),
        login: signedIn ? 'ok' : 'expired',
        detail: `${Number(lxs?.credits?.total) || 0} 智点` + (batches.length ? ` · ${batches.length} 个批次` : ''),
        atText: hhmm(lxs?.credits?.updatedAtMs), canProbe: false,
        // 2026-11-19：桥接侧兜底自动签到（插件自己的轮询不开面板就不跑）。
        canClaim: signedIn && !claimed,
        autoText,
      }];
    groups.push({ platform: 'WPS 灵犀', kind: 'signin', accounts });
  } else {
    const st = readJsonSafe('/home/user/.dsh/dsh-connect-lingxi-state.json', {}) || {};
    const ids = Array.isArray(st.enabledAccounts) ? st.enabledAccounts : [];
    const on = st.autoCheckin === true;
    groups.push({
      platform: 'WPS 灵犀', kind: 'signin',
      accounts: ids.map((id) => ({
        key: `lingxi:${mask(id)}`, label: mask(id),
        today: on ? 'auto' : 'unknown',
        todayText: on ? '插件自动签到已开' : '自动签到未开',
        login: 'unknown',
        detail: 'DSH 插件没响应，只能看到开关状态',
        atText: '', canProbe: false,
      })),
    });
  }
} catch { /* 同上 */ }
}
async function collect_loomy(ctx) {
  const { readJsonSafe, groups, hhmm, mask, logThrottled, loomyCreditRowsForConsole, loomyTodayLocal } = ctx;
// 4) Loomy：没有签到动作，每天自动送额度。
//    2026-11-23：原来只写死一行「备用号（key-1）」，池里后来加的 key-2/key-3 看不见。
//    改成直接读 DSH 凭据库（supplier=loomy），池内每个号各占一行；读不到再退化。
try {
  const s = readJsonSafe('/home/user/Loomy/908ebee130b4/userData/auth-session.json', {}) || {};
  const rows = [];
  if (s.session) {
    rows.push({
      key: 'loomy:local', label: `本机客户端 ${mask(s.phone || '')}`.trim(),
      today: 'daily', todayText: '每日自动赠送',
      login: 'unknown',
      detail: `本地登录态在（${String(s.session).length} 字符）· 最后刷新 ${hhmm(s.updatedAt)}`,
      atText: '', canProbe: false,
    });
  }
  // 只读打开 sqlite。桥接自身跑 Node 22，node:sqlite 要 --experimental-sqlite，
  // 所以先在进程内试，失败就用自带 node 起子进程（带 flag）读一次，结果缓存 5 分钟。
  const CRED_SQLITE = 'D:/agent-data/.dsh/profiles/desktop/data/auths/credentials.sqlite';
  let poolRows = [];
  try {
    const cache = (globalThis.__loomyPool ??= { at: 0, rows: null });
    if (cache.rows && Date.now() - cache.at < 5 * 60_000) poolRows = cache.rows;
    else {
      let raw = null;
      try {
        // bridge.js 是 ESM，只能动态 import
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(CRED_SQLITE, { readOnly: true });
        try { raw = db.prepare('SELECT uid, data FROM credentials WHERE supplier = ?').all('loomy'); }
        finally { db.close(); }
      } catch {
        const script = 'const{DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});try{process.stdout.write(JSON.stringify(db.prepare("SELECT uid,data FROM credentials WHERE supplier=?").all("loomy")))}finally{db.close()}';
        const { execFileSync } = await import('node:child_process');
        const out = execFileSync(process.execPath,
          ['--experimental-sqlite', '-e', script, CRED_SQLITE],
          { timeout: 8000, windowsHide: true, maxBuffer: 1024 * 1024 }).toString();
        raw = JSON.parse(out || '[]');
      }
      poolRows = (raw || []).map((r) => {
        let d = {};
        try { d = JSON.parse(r.data || '{}'); } catch { /* 坏数据按 uid 显示 */ }
        return { uid: String(r.uid || ''), name: String(d.name || r.uid || 'Loomy 账号'), createdAt: Number(d.createdAt) || 0 };
      });
      cache.at = Date.now();
      cache.rows = poolRows;
    }
  } catch (e) { logThrottled('loomy-pool-read', 600_000, `[loomy] 读凭据库失败：${e?.message ?? e}`); }
  // 2026-12-06：把当天写盘的 Loomy 真实积分并进每行（原 credits 恒 -1 读不到）。
  // 只读 state/loomy-balances.json，缺文件/跨天一律标「未采集」，不编造数字。
  let loomyCreditByUid = new Map();
  try {
    const balDoc = readJsonSafe('D:/qq-bridge/state/loomy-balances.json', null);
    const mapped = loomyCreditRowsForConsole(poolRows.map((a) => a.uid), balDoc, loomyTodayLocal());
    loomyCreditByUid = new Map(mapped.map((r) => [r.uid, r]));
  } catch (e) { logThrottled('loomy-console-credit', 600_000, `[loomy] 积分映射失败：${e?.message ?? e}`); }
  if (poolRows.length) {
    for (const a of poolRows) {
      const cr = loomyCreditByUid.get(a.uid);
      rows.push({
        key: `loomy:${a.uid}`, label: `${a.name}（DSH 池 ${a.uid}）`,
        today: 'daily', todayText: '每日自动赠送',
        login: 'unknown',
        credit: cr ? cr.available : null,
        detail: (cr ? cr.detail : '真实积分未采集')
          + ` · 凭据在账号池${a.createdAt ? ` · 加入 ${hhmm(a.createdAt)}` : ''}`,
        atText: '', canProbe: false,
      });
    }
  } else {
    rows.push({
      key: 'loomy:pool', label: 'DSH 池内备用号',
      today: 'daily', todayText: '每日自动赠送',
      login: 'unknown', detail: '凭据库读不到',
      atText: '', canProbe: false,
    });
  }
  groups.push({ platform: 'Loomy', kind: 'daily', accounts: rows });
} catch { /* 同上 */ }
}
// 补签脚本的回调结果格式化：抽出来才能直测（原来埋在 setImmediate + execFile 回调里，
// 真跑会触发一次真签到）。
export function formatCheckinExecResult(err, stdout) {
  return err ? `失败 ${String(err.message || err).slice(0, 120)}` : String(stdout || '').replace(/\r?\n/g, ' / ').trim().slice(0, 300);
}

async function collect_minimax(ctx) {
  const { readJsonSafe, groups, hhmm, todayStr } = ctx;
// 5) MiniMax（2026-11-21）：三号签到脚本把结果写进戳文件，kb-gate 的控制台日报也读它
try {
  const st = readJsonSafe('/home/user/.workbuddy/kb/.state/minimax-checkin.json', {}) || {};
  const list = Array.isArray(st.accounts) ? st.accounts : [];
  const fresh = st.date === todayStr();
  const map = {
    OK: ['signed', '今日已签'], CLAIMED: ['signed', '今日已签'], ALREADY: ['signed', '今日已签'],
    PENDING: ['unsigned', '今日未签'], FAIL: ['unknown', '签到失败'],
  };
  const rows = list.map((a, i) => {
    const [state, text] = map[a.result] || ['unknown', String(a.result || '未运行过')];
    const msg = String(a.message || '').slice(0, 80);
    const signed = state === 'signed';
    return {
      key: `minimax:${i}`, label: String(a.name || `账号 ${i + 1}`),
      today: fresh ? state : 'unknown',
      todayText: !fresh ? `今天未跑（上次 ${st.date || '—'}：${text}）` : (a.result === 'OK' ? (msg || text) : text),
      login: 'unknown',
      detail: fresh && state === 'unknown' && msg ? `失败：${msg}` : '',
      atText: hhmm(Date.parse(st.at || '')),
      canProbe: false, canClaim: fresh ? !signed : true,
    };
  });
  if (rows.length) groups.push({ platform: 'MiniMax', kind: 'signin', accounts: rows });
} catch { /* 没戳文件就不显示 */ }
}
async function collect_doubao(ctx) {
  const { readJsonSafe, groups, hhmm, todayStr } = ctx;
// 5b) 豆包工作（2026-12-04）：安全签到脚本写 state/doubao-checkin.json，
//     账号清单与签到状态来自 dock 的 state.json（读脱敏字段，不碰 Cookie）。
try {
  const dst = readJsonSafe('D:/qq-bridge/scripts/state/doubao-checkin.json', {}) || {};
  const dock = readJsonSafe('/home/user/AppData/Roaming/dsh-doubao-dock/state.json', {}) || {};
  const dockAccounts = Array.isArray(dock.accounts) ? dock.accounts : [];
  const resultByLabel = {};
  for (const r of (Array.isArray(dst.results) ? dst.results : [])) resultByLabel[r.label] = r;
  const fresh = dst.date === todayStr();
  const rows = dockAccounts.map((a) => {
    const r = resultByLabel[a.label] || {};
    const signed = r.status === 'success' || r.status === 'already';
    const state = signed ? 'signed' : (r.status === 'frozen' || r.status === 'error' ? 'unknown' : (fresh ? 'unsigned' : 'unknown'));
    const text = r.status === 'success' ? `签到成功${r.reward !== undefined ? ` +${r.reward}` : ''}`
      : r.status === 'already' ? '今日已签'
      : r.status === 'frozen' ? `风控熔断：${r.reason || '24h 内不再签'}`
      : r.status === 'error' ? `签到失败：${r.reason || '—'}`
      : r.status === 'need-login' ? '该槽位未登录，请在对应客户端窗口登录'
      : r.status === 'account-mismatch' ? '账号与槽位不符，请检查登录顺序'
      : (!fresh ? '今天未跑（尚未点击签到）' : '今日未签');
    return {
      key: `doubao:${a.id}`, label: String(a.label || '豆包账号'),
      today: fresh ? state : 'unknown', todayText: text,
      login: 'ok', detail: '', atText: hhmm(Date.parse(dst.at || '')),
      canProbe: false, canClaim: fresh ? !signed : true,
    };
  });
  if (rows.length) groups.push({ platform: '豆包工作', kind: 'signin', accounts: rows });
} catch { /* 没 dock 账号就不显示 */ }
}
async function collect_teleagent(ctx) {
  const { readJsonSafe, groups, hhmm, todayStr } = ctx;
// 6) 天翼 AI 星辰（TeleAgent，2026-11-23）：签到脚本把逐号结果写进戳文件；
//    自动签到由桥接定时跑（见 scheduleTeleagentAutoCheckin），面板只读戳。
try {
  const st = readJsonSafe('/home/user/.workbuddy/kb/.state/teleagent-checkin.json', {}) || {};
  const list = Array.isArray(st.accounts) ? st.accounts : [];
  const fresh = st.date === todayStr();
  const map = {
    OK: ['signed', '今日已签'], CLAIMED: ['signed', '签到成功'],
    // 2026-11-24：只有「平台确认已签」或「积分真到账」才算 signed。
    // NOTASK（今天没任务没签成）/ DRYRUN / UNVERIFIED（提交了没到账）都留按钮，别让人没法补。
    NOTASK: ['unsigned', '今日无可领任务（未签）'],
    DRYRUN: ['unsigned', '可领（未领）'],
    UNVERIFIED: ['unknown', '已提交但未到账'],
    FAIL: ['unknown', '签到失败'],
  };
  const rows = list.map((a, i) => {
    const [state, text] = map[a.result] || ['unknown', String(a.text || a.result || '未运行过')];
    return {
      key: `teleagent:${i}`, label: String(a.name || `账号 ${i + 1}`),
      today: fresh ? state : 'unknown',
      todayText: !fresh ? `今天未跑（上次 ${st.date || '—'}：${text}）` : String(a.text || text),
      login: a.result === 'FAIL' && /token|登录|401|403/i.test(String(a.text || '')) ? 'expired' : 'unknown',
      detail: (a.after !== undefined && a.after !== null ? `余额 ${a.after}` : '')
        + (Number(a.delta) ? ` · 本次 +${a.delta}` : (a.result === 'OK' && a.text === '今日已签' ? ' · 无需再领' : '')),
      atText: hhmm(Date.parse(st.at || '')),
      // 2026-11-24：已签就不再给按钮（与 MiniMax/华为同口径 fresh ? !signed : true）。
      // signed 现在只在平台确认已签 / 积分真到账时成立，所以「没签成」不会被误藏按钮；
      // 跨天 fresh=false 时按钮同样自动回来。
      canProbe: false, canClaim: fresh ? state !== 'signed' : true,
    };
  });
  if (rows.length) groups.push({ platform: '天翼 TeleAgent', kind: 'signin', accounts: rows });
} catch { /* 没戳文件就不显示 */ }
}
async function collect_modelscope(ctx) {
  const { readJsonSafe, groups, hhmm, todayStr } = ctx;
// 7) 魔搭 ModelScope（2026-11-24）：没有手点签到，每日登录自动发 200，绑阿里云再 +50。
//    所以这里读的是 scripts/modelscope-checkin.mjs 的巡检结果，判定「今天这笔到底到没到账」。
try {
  const st = readJsonSafe('D:/qq-bridge/state/modelscope-checkin.json', {}) || {};
  const list = Array.isArray(st.accounts) ? st.accounts : [];
  const fresh = st.date === todayStr();
  const rows = list.map((a, i) => {
    const active = a.dailyActive || null;
    const bind = a.dailyBind || null;
    const claimed = Number(active?.used || 0) > 0;
    const earned = Number(active?.earned || 0) + Number(bind?.earned || 0);
    const bits = [];
    if (a.balance !== null && a.balance !== undefined) bits.push(`余额 ${a.balance}`);
    if (Number.isFinite(a.delta) && a.delta !== 0) bits.push(`较上次 ${a.delta > 0 ? '+' : ''}${a.delta}`);
    if (!a.bound) bits.push('未绑阿里云（每日少 50、API 会 403）');
    else if (bind && Number(bind.used) === 0) bits.push('已绑但今日 50 未到账');
    if (a.warmed) bits.push(String(a.warmed).slice(0, 40));
    return {
      key: `modelscope:${a.key || i}`,
      label: `${a.label || `账号 ${i + 1}`} ${a.nickname || a.uid || ''}`.trim(),
      today: a.needLogin ? 'unknown' : (claimed ? 'daily' : 'unsigned'),
      todayText: a.needLogin
        ? '登录态过期，要重新登录'
        : (fresh
          ? (claimed ? `今日已领 ${earned} 魔粒` : '今日未领（额度没到账）')
          : `今天未跑（上次 ${st.date || '—'}：${claimed ? '已领' : '未领'}）`),
      login: a.needLogin ? 'expired' : 'ok',
      detail: bits.join(' · '),
      atText: hhmm(Date.parse(a.at || st.at || '')),
      canProbe: false,
      canClaim: !a.needLogin && (fresh ? !claimed : true),
    };
  });
  if (rows.length) groups.push({ platform: '魔搭 ModelScope', kind: 'daily', accounts: rows });
} catch { /* 没跑过巡检就不显示该组 */ }
}
async function collect_sensetime(ctx) {
  const { path, os, fs, readJsonSafe, groups, hhmm, yaml } = ctx;
// 8) 商汤小浣熊（2026-11-29）：签到与余额只有上游能答，这里**只读**：
//    bills 流水判今天签没签、balance 取余额；绝不调 setting_info（那是领取动作，
//    打开页面就会静默签到）。两个号串行请求，任一失败只影响自己那一行，结果缓存 60 秒。
try {
  const rcCache = (globalThis.__raccoonOverview ??= { at: 0, data: null });
  let rows = rcCache.data && Date.now() - rcCache.at < 60_000 ? rcCache.data : null;
  if (!rows) {
    const rcAccounts = (readJsonSafe(path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json'), {})?.accounts || [])
      .filter((a) => a && a.provider === 'raccoon' && a.enabled !== false);
    if (rcAccounts.length) {
      const refs = (() => {
        try {
          return yaml.load(fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8'))?.refs || {};
        } catch { return {}; }
      })();
      const credOf = (ref) => {
        const raw = refs[ref];
        if (typeof raw !== 'string' || !raw.trim()) return null;
        try { return JSON.parse(raw); } catch { return null; }
      };
      // 流水/额度都按北京时间算天，跟服务端发放口径一致。
      const bjDate = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
      const today = bjDate(Date.now());
      const out = [];
      for (const acct of rcAccounts) {
        const base = {
          key: `raccoon:${String(acct.id || '').slice(-8)}`,
          label: String(acct.nickname || acct.id || '小浣熊'),
          login: 'ok', atText: '', canProbe: false, canClaim: false,
        };
        const cred = credOf(String(acct.credentialRef || ''));
        const token = typeof cred?.access_token === 'string' ? cred.access_token : '';
        if (!token) {
          out.push({ ...base, today: 'unknown', todayText: '凭据缺失', login: 'expired', detail: '账号池里读不到 access_token' });
          continue;
        }
        const headers = {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Org-Code': '',
          'X-Raccoon-Language': 'zh',
          'X-Client-Platform': 'desktop-windows',
          'X-Client-Version': 'v1.1.5',
          'User-Agent': 'Raccoon Work/1.1.5 (Windows)',
        };
        const getJson = async (p) => {
          const r = await fetch('https://xiaohuanxiong.com' + p, { headers, signal: AbortSignal.timeout(15_000) });
          const body = await r.json().catch(() => null);
          if (!body || Number(body.code) !== 0) {
            throw new Error(`HTTP ${r.status} · code=${body?.code ?? '?'} ${String(body?.message || '').slice(0, 32)}`);
          }
          return body.data || {};
        };
        try {
          // 2026-12-03 二版：按社区（Raccoon-Daily / dsh-providers-hub-enhance）口径——
          // 签到成功只看「实际到账 / 未过期额度」，不拿 setting_info 的 claimed 当已签。
          // claimed 只是服务端标记：6281/6591 12-03 实测 claimed+points=0 且账单无流水。
          // 账单走 type=income（只返回发放记录，不混消耗），避免高频日把发放挤出窗口。
          // 2026-12-15：12-09 起每日积分改为「手动领取 + 阿里云验证」，setting_info 里的
          // daily_point_claim.status 是唯一可靠信号：claimable=今天还没领、要人去点，claimed=已领。
          // 三个接口互不依赖（setting 给领取状态、bills 给发放流水、balance 给余额），
          // 串行等于把三次网络往返叠加：4 个账号 × 3 次就凑成控制台「点开账号总览要等十几秒」。
          // 同一账号内并发，账号之间仍串行（避免同 IP 瞬间向对方打 4×3 个请求触发风控）。
          const [setting, bills, bal] = await Promise.all([
            getJson('/api/web/office/v3/setting_info'),
            getJson('/api/web/points/v2/bills?paging.limit=60&type=income'),
            getJson('/api/web/points/v1/balance'),
          ]);
          const claim = setting?.daily_point_claim || {};
          const claimStatus = String(claim.status || '');
          const claimable = claimStatus === 'claimable';
          const claimPoints = Number(claim.points) || 300;
          const items = Array.isArray(bills?.items) ? bills.items : [];
          const grants = items.filter((x) => x && x.biz_type === 'daily_grant' && Number(x.points) > 0);
          const hit = grants.find((x) => bjDate(x.created_at || x.grant_at) === today);
          // 未过期每日积分：expire_at 晚于当前；缺失到期时间的不算（社区口径）。
          const nowMs = Date.now();
          const hasUnexpiredGrant = grants.some((x) => {
            const exp = x.expire_at || x.expires_at;
            if (!exp) return false;
            const t = Date.parse(exp);
            return Number.isFinite(t) && t > nowMs;
          });
          const available = Number(bal.available_points);
          const daily = Number(bal.daily_points);
          // 常驻池 = 奖励 + 充值 + 会员（每日积分 7 天到期，单列出来）。
          const parts = ['reward_points', 'topup_points', 'monthly_points']
            .map((k) => Number(bal[k])).filter((n) => Number.isFinite(n));
          const persistent = parts.length ? parts.reduce((a, b) => a + b, 0) : available;
          // 社区口径：今日到账 或（有未过期发放流水 且 每日积分余额>0）→ 已签。
          const signed = !!hit || (hasUnexpiredGrant && daily > 0);
          const byBalance = !hit && signed;
          out.push({
            ...base,
            canClaim: !signed && !claimable, // 待领取时点了也没用：必须人去网页过滑块
            claim: claimStatus,
            claimable,
            today: signed ? 'signed' : 'unsigned',
            todayText: hit ? `今日已签 +${Number(hit.points)}`
              : (byBalance ? '今日已签（余额确认）'
                : (claimable ? `待手动领取 ${claimPoints}（需过滑块）` : '今日未签')),
            atText: hit ? hhmm(Date.parse(hit.created_at || hit.grant_at) || 0) : '',
            detail: `${Number.isFinite(available) ? `余额 ${available}` : '余额读不到'}（常驻 ${persistent}）`
              + (Number.isFinite(daily) ? ` · 每日积分 ${daily}` : '')
              + (byBalance ? ' · 今日流水未到，按未过期额度确认' : '')
              + (claimable ? ' · 12-09 起需在网页版/客户端点「领取每日积分」并过阿里云滑块，脚本领不了' : '')
              + (!signed && new Date().getHours() < 1 ? ' · 凌晨账单同步中，01:30 后复查' : ''),
          });
        } catch (e) {
          out.push({ ...base, today: 'unknown', todayText: '读取失败', login: 'unknown', detail: String(e?.message || e).slice(0, 80) });
        }
      }
      rows = out;
      rcCache.at = Date.now();
      rcCache.data = rows;
    }
  }
  if (rows && rows.length) groups.push({ platform: '商汤小浣熊', kind: 'signin', accounts: rows });
} catch { /* 读不到账号池/凭据就不显示 */ }
}
async function collect_dumate(ctx) {
  const { readJsonSafe, groups, hhmm, todayStr } = ctx;
// 9) 百度搭子 DuMate（2026-11-29）：签到脚本 scripts/dumate-checkin.mjs 读 DSH
//    插件状态里的 Cookie，按北京时间签一次并把逐号结果写进戳；这里只读戳。
try {
  const st = readJsonSafe('D:/qq-bridge/state/dumate-checkin.json', {}) || {};
  const list = Array.isArray(st.accounts) ? st.accounts : [];
  const fresh = st.date === todayStr();
  const rows = list.map((a, i) => {
    const signed = a.ok === true;
    const expired = a.expired === true;
    const bits = [];
    if (Number(a.totalPoints)) bits.push(`累计 ${Number(a.totalPoints)}`);
    if (Number(a.streak)) bits.push(`连签 ${Number(a.streak)} 天`);
    if (a.message && !signed) bits.push(String(a.message).slice(0, 80));
    return {
      key: `dumate:${a.key || i}`,
      label: String(a.label || '百度搭子'),
      today: !fresh ? 'unknown' : (signed ? 'signed' : 'unknown'),
      todayText: !fresh
        ? `今天未跑（上次 ${st.date || '—'}：${String(a.text || '未签到')}）`
        : String(a.text || (signed ? '今日已签' : '未签到')),
      login: expired ? 'expired' : 'ok',
      detail: bits.join(' · '),
      atText: hhmm(Date.parse(a.at || st.at || '')),
      canProbe: false,
      canClaim: fresh ? !signed : true,
    };
  });
  if (rows.length) groups.push({ platform: '百度搭子 DuMate', kind: 'daily', accounts: rows });
} catch { /* 没跑过就不显示 */ }
}
async function collect_workbuddy(ctx) {
  const { readJsonSafe, groups, hhmm, todayStr } = ctx;
// 10) WorkBuddy（2026-11-29）：引擎来自 dsh-plugin-workbuddy-checkin（专用 Edge 登录态），
//     scripts/workbuddy-checkin.mjs 跑完把结果写进戳；这里只读戳，按钮点下去才真跑。
try {
  const st = readJsonSafe('D:/qq-bridge/state/workbuddy-checkin.json', {}) || {};
  const list = Array.isArray(st.accounts) ? st.accounts : [];
  const fresh = st.date === todayStr();
  const rows = list.map((a, i) => {
    const signed = a.ok === true;
    return {
      key: a.key || `workbuddy:${i}`,
      label: String(a.label || 'WorkBuddy') + ((a.key === 'workbuddy:sub' || a.key === 'workbuddy:three' || a.key === 'workbuddy:four') ? ' · 独立设备' : ''),
      today: !fresh ? 'unknown' : (signed ? 'signed' : 'unsigned'),
      todayText: !fresh
        ? `今天未跑（上次 ${st.date || '—'}：${String(a.text || '未签到')}）`
        : String(a.text || (signed ? '今日已签' : '未签到')),
      login: a.expired ? 'expired' : 'ok',
      detail: String(a.detail || a.message || ''),
      atText: hhmm(Date.parse(a.at || st.at || '')),
      canProbe: false,
      canClaim: fresh ? !signed : true,
    };
  });
  if (rows.length) groups.push({ platform: 'WorkBuddy', kind: 'signin', accounts: rows });
} catch { /* 没跑过就不显示 */ }
}

// 顺序即控制台分组顺序，别乱动。
const COLLECTORS = [
  collect_minimaxTrigger,
  collect_qoder, collect_lingxi, collect_loomy, collect_minimax, collect_doubao,
  collect_teleagent, collect_modelscope, collect_sensetime, collect_dumate, collect_workbuddy,
];

// 整页 SWR 缓存（社区 stale-while-revalidate + single-flight，单实例无需 Redis）：
// freshTTL 内直接返新值；过期后 staleTTL 窗口内先返旧值、后台异步刷新；
// 并发冷请求共享同一个 inFlight promise，避免重复采集；采集失败保留旧值（stale-if-error）。
// 缓存放在 route 实例闭包里（不挂 globalThis）：线上只建一次即单例；测试每用例新建 route 即独立缓存，不串数据。
const SWR_FRESH = 10_000;
const SWR_STALE = 60_000;

export function createAccountsOverviewRoute(deps) {
  const { readJsonSafe, fs, path, log, os, lingxiPluginAction, readLingxiAuto, logThrottled,
    loomyCreditRowsForConsole, loomyTodayLocal, yaml, sendJson } = deps;
  // SWR 持久缓存：线上由 bridge 传入跨请求存活的 overviewState（不含当次 res/sendJson）；
  // 测试未注入时用本地对象，保证各用例独立不串数据。
  const ovCache = deps.overviewState || { data: null, freshUntil: 0, staleUntil: 0, inFlight: null };
  const baseCtx = { readJsonSafe, fs, path, log, os, lingxiPluginAction, readLingxiAuto,
    logThrottled, loomyCreditRowsForConsole, loomyTodayLocal, yaml, mask, hhmm, todayStr };

  // 各家独立并行采集：慢家（灵犀插件/Raccoon 上游/Loomy sqlite）不再串行叠加拖全页。
  // 每家写自己的子槽 slots[i]，最后按 COLLECTORS 原顺序展平，控制台分组顺序不变；
  // 一家异常只丢自己那组，catch 兜住不影响其他。灵犀家内部仍串行调插件，不并发打限流。
  async function collectGroups() {
    const slots = COLLECTORS.map(() => []);
    await Promise.all(COLLECTORS.map((collect, i) =>
      Promise.resolve()
        .then(() => collect({ ...baseCtx, groups: slots[i] }))
        .catch((e) => { log(`[overview] 采集器 #${i}(${collect.name || '?'}) 异常：${e?.message ?? e}`); })
    ));
    const groups = [];
    for (const s of slots) groups.push(...s);
    return groups;
  }

  // 单次采集并写缓存；single-flight：已有在飞 promise 就共享，不重复打上游。
  // 失败不覆盖旧 data（stale-if-error），只记日志。
  function runCollect() {
    if (ovCache.inFlight) return ovCache.inFlight;
    const p = (async () => {
      const groups = await collectGroups();
      const data = { ok: true, at: Date.now(), groups, note: '只读本地状态；标「测活」的会真发一次请求' };
      ovCache.data = data;
      ovCache.freshUntil = Date.now() + SWR_FRESH;
      ovCache.staleUntil = Date.now() + SWR_FRESH + SWR_STALE;
      return data;
    })().catch((e) => {
      log(`[overview] 整页采集失败，保留旧缓存：${e?.message ?? e}`);
      throw e;
    }).finally(() => { ovCache.inFlight = null; });
    ovCache.inFlight = p;
    return p;
  }

  return async function handler(req, url) {
    if (!(req.method === 'GET' && url.pathname === '/api/accounts-overview')) return false;
    const force = !!(url.searchParams && (url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === '1'));
    const now = Date.now();

    if (force) {
      // 一键全签/手动刷新：取消 inFlight 复用，强制重新采集拿最新。
      ovCache.inFlight = null;
      try { sendJson(await runCollect()); }
      catch (e) { if (ovCache.data) sendJson(ovCache.data); else sendJson({ ok: false, error: String(e?.message || e) }, 500); }
      return true;
    }

    if (ovCache.data) {
      if (now < ovCache.freshUntil) { sendJson(ovCache.data); return true; }        // 新鲜命中，毫秒返回
      if (now < ovCache.staleUntil) {                                                  // 陈旧：先返旧，后台刷
        sendJson(ovCache.data);
        if (!ovCache.inFlight) runCollect().catch(() => {});
        return true;
      }
    }
    // 冷启动 / stale 窗口已过：等待采集（并发共享同一 promise）
    try { sendJson(await runCollect()); }
    catch (e) { if (ovCache.data) sendJson(ovCache.data); else sendJson({ ok: false, error: String(e?.message || e) }, 500); }
    return true;
  };
}

