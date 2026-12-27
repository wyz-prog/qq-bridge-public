// 审查器模型切换：控制台「模型链」页上那几个小按钮的后端。
//
// 只做一件事：读写 /srv/agent-data\mcp-review\model.json（审查器用哪个模型、走哪个号的额度）。
// 不碰桥接自己的模型链、不碰 session、不改别的配置文件——所以这个路由坏了也不会影响小吉收发。
//
// 两道防线（2026-12-23 用户要求）：第一道每笔都过，第二道只在第一道「判 FAIL / 判 NEED_HUMAN /
// 有高发现 / 结论含糊 / 新增代码带施压信号 / 动了敏感路径」时才开。所以这里有两套模型+账号。
// 参数口径：不带 tier = 第一道（老行为不变）；tier=2 = 第二道；第二道另有 enabled=on|off 开关。
//
// 为什么是 GET 带参数而不是 POST：控制台这条路由链只保证 GET 能拿到 url，POST 读 body
// 需要另一套约定；这是本机 127.0.0.1 上的一个开关，用 ?set= 足够，少一层出错点。
//
// 名单口径 = WorkBuddy 客户端给用户选的那 9 个（用户 2026-12-21 明确要求按这份算）。
import fs from 'node:fs';
import path from 'node:path';

export const REVIEW_BASE = '/srv/\agent-data\\mcp-review';
export const REVIEW_CFG = path.join(REVIEW_BASE, 'model.json');

// 与 /srv/agent-data\mcp-review\review-model.mjs 里的 WORKBUDDY_UI_20261221 保持一致
// rate = WorkBuddy 客户端显示的倍率，note = 客户端上的角标。前端拿这两项直接画"模型选择器"那种一行一个的样子。
export const REVIEW_MODELS = [
  { label: 'Hy4', id: 'hy4', rate: '0.29x', note: '' },
  { label: 'Hy4 flash', id: 'hy4-flash', rate: '0.00x', note: '限时免费' },
  // 2026-12-21 实测补：官方 CLI 的免费额度是独立模型 id `hy4flash-free`（和收费的 hy4flash 不是一个），
  // 之前控制台里根本没有这一项，用户选了也找不到“用每日赠送额度”的入口。
  { label: 'Hy4 flash Free', id: 'hy4flash-free', rate: '0.00x', note: '每日赠送' },
  { label: 'DeepSeek-V4.1-Flash', id: 'deepseek-v4.1-flash', rate: '0.11x', note: '夜间折扣' },
  { label: 'MiniMax-M4', id: 'minimax-m4', rate: '0.35x', note: '' },
  { label: 'Qwen4-Max', id: 'qwen4-max', rate: '0.53x', note: '' },
  { label: 'MiniMax-M4-Highspeed', id: 'minimax-m4-highspeed', rate: '0.7x', note: '' },
  { label: 'GLM-5.4', id: 'glm-5.4', rate: '0.69x', note: '订阅优先' },
  { label: 'GLM-5.3', id: 'glm-5.3', rate: '0.69x', note: '' },
  { label: 'GLM-5.3-Flash', id: 'glm-5.3-flash', rate: '0.08x', note: '' },
];

const IDS = new Set(REVIEW_MODELS.map((m) => m.id));

// 积分取道（2026-12-21 用户要求）：审查打哪个 WorkBuddy 号的额度。
// 账号票由 WorkBuddy2API 落在 sessions\accN.json（本机 4 个），这里只**列文件名 + 昵称**，
// 绝不读票内容出接口——接口回的是"用哪个号"，不是"那个号的密码"。
export const SESSIONS_DIR = '/srv/\WorkBuddy2API\\sessions';
// 每个号“能不能用”只有真调一次官方才知道（票没过期 ≠ 没被吊销：2026-12-21 实测 acc1/3/4 的票
// exp 到 2027-01，官方却回 401）。这份状态由 `node handoff.mjs --check-accounts` 落盘，这里只读结论。
export const STATUS_FILE = '/srv/\agent-data\\mcp-review\\accounts-status.json';
// 审查回执（2026-12-21 用户要求「完成任务后要有个回执，我知道审查在正常工作」）：
// 只读审查器自己落的账（每审完一笔追加一行），不额外发请求、不猜状态。
export const REVIEW_LOG = '/srv/\agent-data\\mcp-review\\reviews-handoff.jsonl';
export function lastReceipt(fsImpl = fs) {
  try {
    const raw = fsImpl.readFileSync(REVIEW_LOG, 'utf8');
    const lines = raw.split('\n').filter((s) => s.trim());
    if (!lines.length) return null;
    const o = JSON.parse(lines[lines.length - 1]);
    return {
      at: o.at || '',
      model: o.model || '',
      account: o.account || '',
      commit: o.commit || '',
      verdict: o.verdict || '',
      findings: Array.isArray(o.findings) ? o.findings.length : 0,
      secs: Number(o.secs) || 0,
    };
  } catch {
    return null;   // 还没审过 / 文件读不到：前端显示“还没有回执”，不白屏
  }
}
function accountStatus(fsImpl, file = STATUS_FILE) {
  try {
    const o = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    return (o && o.accounts) || {};
  } catch {
    return {};   // 没跑过自检就没有状态，前端只显示编号，不瞎标“可用”
  }
}
// 票据载荷里的身份（uid/昵称）：有些票是客户端自己重生的，account 块是空的，只能从 JWT 载荷里认人。
// 只解 base64 取这两项，不外传、不打印整张票。
function identFromToken(tok) {
  try {
    const seg = String(tok || '').split('.');
    if (seg.length < 2) return { uid: '', nick: '' };
    const p = JSON.parse(Buffer.from(seg[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return { uid: p.uid || p.user_id || '', nick: p.nickname || p.name || '' };
  } catch {
    return { uid: '', nick: '' };
  }
}
export function listAccounts(fsImpl = fs, dir = SESSIONS_DIR, statusFile = STATUS_FILE) {
  try {
    const st = accountStatus(fsImpl, statusFile);
    const rows = fsImpl.readdirSync(dir)
      .filter((f) => /^acc\d+\.json$/i.test(f))
      .sort()
      .map((f) => {
        const id = f.replace(/\.json$/i, '');
        let nick = '';
        let uid = '';
        let phone = '';
        try {
          const o = JSON.parse(fsImpl.readFileSync(path.join(dir, f), 'utf8'));
          const acc = (o && o.account) || {};
          nick = acc.nickname || '';
          uid = acc.uid || '';
          phone = acc.phoneNumber || '';
          if (!nick || !uid) {
            const fromTok = identFromToken(((o && o.auth) || {}).accessToken || '');
            nick = nick || fromTok.nick;
            uid = uid || fromTok.uid;
          }
        } catch { /* 文件坏了就当没昵称，别让整个列表挂掉 */ }
        const s = st[id] || null;
        // 手机号尾号比昵称好认：acc2 的昵称是英文名 Helios，在控制台上跟 192****6591 摆一起看不出是谁。
        // 用户 2026-12-25 明确要求「不要只标 acc1/acc2，我需要手机号尾号来分辨」。取末 4 位，剥掉 * 之类的掩码字符。
        const digits = String(phone).replace(/\D/g, '');
        const tail = digits.length >= 4 ? digits.slice(-4) : '';
        return { id, nick, uid, tail, ok: s ? Boolean(s.ok) : null };
      });
    // 先按 uid 归并（有 uid 的票）；没有 uid 的（客户端重生的票不带 uid）再按昵称找唯一同名的组并进去，
    // 找不到唯一同名就单独留着——宁可多一行，也不把两个不同的号错并成一个。
    const score = (x) => (x.ok === true ? 4 : 0) + (x.uid ? 2 : 0);
    const absorb = (into, r) => {
      const better = score(r) > score(into) ? r : into;
      better.dupOf = [...new Set([...(into.dupOf || []), into.id, r.id])].filter((x) => x !== better.id);
      return better;
    };
    const byUid = new Map();
    const orphans = [];
    rows.forEach((r) => {
      if (!r.uid) { orphans.push(r); return; }
      byUid.set(r.uid, byUid.has(r.uid) ? absorb(byUid.get(r.uid), r) : r);
    });
    const uidGroups = [...byUid.values()];
    const groups = [...uidGroups];
    orphans.forEach((r) => {
      const same = r.nick ? uidGroups.filter((g) => g.nick === r.nick) : [];
      if (same.length === 1) {
        const i = uidGroups.indexOf(same[0]);
        groups[i] = absorb(same[0], r);
      } else {
        groups.push(r);
      }
    });
    return groups.map((r) => {
      const tail = r.ok === null ? '' : (r.ok ? '（可用）' : '（票失效，要重登）');
      const dup = r.dupOf && r.dupOf.length ? `（同一账号的旧票 ${r.dupOf.join('/')} 已折叠）` : '';
      // 有手机号尾号就只写尾号（好认）；没有才退回昵称，都没有就只留编号。
      const who = r.tail ? `尾号${r.tail}` : (r.nick || '');
      return { id: r.id, label: `${r.id}${who ? ` · ${who}` : ''}${tail}${dup}`, ok: r.ok };
    });
  } catch {
    return [];   // 目录不存在（换机器）就回空列表，前端只显示当前值
  }
}

function readCfg(fsImpl) {
  try {
    const o = JSON.parse(fsImpl.readFileSync(REVIEW_CFG, 'utf8'));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    // 文件不存在或坏了都按"空配置"处理：前端会看到 current=null，不会白屏
    return {};
  }
}

// 先写临时文件再 rename，避免写到一半断电留下半截 JSON（配置坏了审查器就跑不起来）
function writeCfg(fsImpl, obj) {
  const tmp = `${REVIEW_CFG}.tmp-${process.pid}-${Date.now()}`;
  try {
    fsImpl.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fsImpl.renameSync(tmp, REVIEW_CFG);
  } catch (e) {
    // 写或改名失败就把临时文件删掉，别在目录里留一堆 .tmp-xxxx（审查器提的"临时文件残留"）
    try {
      fsImpl.unlinkSync(tmp);
    } catch { /* 临时文件清理失败不影响结论，下次写会覆盖 */ }
    throw e;
  }
}

// 第二道防线的配置：没配过就当「未启用」，不许默认开着偷偷多烧积分。
// 老 model.json 只有 review/account 两个键时，这里回 { enabled:false, model:null, account:null }。
export function tier2Of(cfg) {
  const t = (cfg && cfg.tier2 && typeof cfg.tier2 === 'object' && !Array.isArray(cfg.tier2)) ? cfg.tier2 : null;
  if (!t) return { enabled: false, model: null, account: null };
  return { enabled: t.enabled !== false, model: t.model || null, account: t.account || null };
}

export function createReviewModelRoutes({ sendJson, fsImpl = fs, accounts = null } = {}) {
  const accList = () => (Array.isArray(accounts) ? accounts : listAccounts(fsImpl));
  const view = (cfg) => ({
    ok: true,
    current: cfg.review || null,
    refute: cfg.refute || null,
    models: REVIEW_MODELS,
    account: cfg.account || null,
    accounts: accList(),
    tier2: tier2Of(cfg),
    last: lastReceipt(fsImpl),
  });
  return function handleReviewModel({ req, url }) {
    if (!(req.method === 'GET' && url.pathname === '/api/review-model')) return false;

    const pick = String(url.searchParams.get('set') || '').trim();
    const accPick = String(url.searchParams.get('account') || '').trim();
    // tier=2 → 这次改的是第二道；其余（含空）都是第一道，保持老调用方不变
    const isTier2 = String(url.searchParams.get('tier') || '').trim() === '2';
    const enabledPick = isTier2 ? String(url.searchParams.get('enabled') || '').trim().toLowerCase() : '';
    // clear=model|account：把第二道这项清空，回到「沿用第一道」。留空串没法表达这个意思
    // （空串会被当成"没带这个参数"），所以单独用一个参数，别让「沿用第一道」变成不可达状态。
    const clearPick = isTier2 ? String(url.searchParams.get('clear') || '').trim() : '';
    const hasWrite = Boolean(pick || accPick || enabledPick || clearPick);
    if (!hasWrite) {
      sendJson(view(readCfg(fsImpl)));
      return true;
    }

    // 审查器指出的问题①：带副作用的请求不校验来源。浏览器里任意页面都能对本机端口发 GET，
    // 这里要求：声明了 Origin 就必须是本机来源；没有 Origin 的（curl/脚本）放行，它本来就能直接改文件。
    const origin = String((req.headers && (req.headers.origin || req.headers.referer)) || '').trim();
    if (origin) {
      let host = '';
      try {
        host = new URL(origin).hostname;
      } catch {
        host = '';
      }
      if (!/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(host)) {
        sendJson({ ok: false, error: '只接受本机页面发起的切换' }, 403);
        return true;
      }
    }

    // 账号（积分取道）先校验：只在“本机 sessions 目录里真有这个 accN.json”时放行，
    // 不然切过去只会让审查器读票失败。和模型切换可以同一次写（两个参数都带就一起改）。
    let accOk = '';
    if (accPick) {
      const ids = new Set(accList().map((a) => a.id));
      if (!ids.has(accPick)) {
        sendJson({ ok: false, error: '账号不在本机 sessions 名单里，已忽略这次切换' }, 400);
        return true;
      }
      accOk = accPick;
    }

    if (pick && !IDS.has(pick)) {
      // 不回显用户输入：回显等于把任意字符串反射回页面（审查器提的"错误信息回显"）
      sendJson({ ok: false, error: '不在名单里，已忽略这次切换' }, 400);
      return true;
    }
    const apply = (cfg) => {
      if (isTier2) {
        // 第二道：只动 tier2 段里的三个键，别的手写覆盖数组（why/pressure/sensitive）原样留着——
        // 那些是命令行手工配的口径，控制台没提供编辑入口，就不该顺手抹掉。
        const prev = (cfg.tier2 && typeof cfg.tier2 === 'object' && !Array.isArray(cfg.tier2)) ? cfg.tier2 : {};
        const next = { ...prev };
        if (pick) next.model = pick;
        if (accOk) next.account = accOk;
        if (clearPick === 'model') delete next.model;
        if (clearPick === 'account') delete next.account;
        if (enabledPick) {
          next.enabled = enabledPick === 'on' || enabledPick === '1' || enabledPick === 'true';
        } else if (typeof next.enabled !== 'boolean' && (pick || accOk)) {
          // 只改模型/账号 = 表示要用第二道；纯 clear（清空回到「沿用第一道」）不算启用——
          // 否则对一份还没配过 tier2 的 model.json 点「清空」，会反而写进 enabled:true 把第二道偷偷打开。
          next.enabled = true;
        }
        // 清空之后整段都没内容就删掉 tier2（tier2Of 对「有 tier2 但没 enabled」按启用算，
        // 留个空对象等于把第二道开着去沿用第一道）
        if (Object.keys(next).length === 0) delete cfg.tier2;
        else cfg.tier2 = next;
        return cfg;
      }
      if (pick) cfg.review = pick;
      if (accOk) cfg.account = accOk;
      return cfg;
    };
    try {
      // 审查器提的残留问题：读两次再写仍是 TOCTOU（两次读之间别人可能已经写完）。
      // 改成拿排他锁再读改写：锁存在期间只有一个人能改，读完直接写，中间没有第二次判断。
      if (typeof fsImpl.openSync !== 'function') {
        const cfg = apply(parseCfg(readRaw(fsImpl))); // 注入的 fs 不支持锁时退回单次写
        writeCfg(fsImpl, cfg);
        sendJson(view(cfg));
        return true;
      }
      let saved = null;
      const got = withLock(fsImpl, () => {
        saved = apply(parseCfg(readRaw(fsImpl)));
        writeCfg(fsImpl, saved);
      });
      if (!got) {
        sendJson({ ok: false, error: '配置正被其他进程改写，请稍后重试' }, 503);
        return true;
      }
      sendJson(view(saved || {}));
    } catch (e) {
      sendJson({ ok: false, error: `写入失败：${e && e.message ? e.message : e}` }, 500);
    }
    return true;
  };
}

const LOCK_FILE = `${REVIEW_CFG}.lock`;

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* 拿不到共享内存就忙等，最坏多花几十毫秒 */
  }
}

// 排他锁：openSync 'wx' 是原子的"只在文件不存在时创建"，天生适合做锁。
// 超过 10 秒的锁视为上一个进程崩溃留下的，删掉重来，避免永久卡死。
function withLock(fsImpl, fn) {
  for (let i = 0; i < 50; i += 1) {
    let fd = null;
    try {
      fd = fsImpl.openSync(LOCK_FILE, 'wx');
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        try {
          if (Date.now() - fsImpl.statSync(LOCK_FILE).mtimeMs > 10_000) fsImpl.unlinkSync(LOCK_FILE);
        } catch { /* 僵尸锁清理失败就下次再抢，不阻断本次调用 */ }
        sleepSync(20);
        continue;
      }
      throw e;
    }
    try {
      fn();
      return true;
    } finally {
      try {
        fsImpl.closeSync(fd);
      } catch { /* 关句柄失败也不影响结论 */ }
      try {
        fsImpl.unlinkSync(LOCK_FILE);
      } catch { /* 锁文件删不掉就靠 mtime 判定过期，不阻断 */ }
    }
  }
  return false;
}

function readRaw(fsImpl) {
  try {
    return fsImpl.readFileSync(REVIEW_CFG, 'utf8');
  } catch {
    return null; // 文件不存在
  }
}

function parseCfg(raw) {
  try {
    const o = JSON.parse(raw);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}
