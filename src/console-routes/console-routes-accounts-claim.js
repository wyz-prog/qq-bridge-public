// 手动补签 / 补领：POST /api/accounts-overview/claim
//
// 各平台（灵犀 / 魔搭 / MiniMax / 天翼 / 豆包 / WorkBuddy）各跑一个签到脚本，全部幂等：
// 已签过的脚本自己返回「已领」，不会重复发。目标平台由 body.target 前缀决定。
//
// 从 bridge.js 原样整段搬出（2026-12-13），逻辑零改动：返回 true 表示「已处理」；
// 未命中路由返回 false，交给后续端点。
//
// 文件内按平台拆成 8 个顶层小函数（每个 <60 行），外层只留一张分派表：
// 这是「整段搬出大文件、再在文件内部细切」的第一步示范 —— 搬出来之后，
// 平台之间互不相干，拆细几乎是免费的；而留在 bridge.js 里的 10 万行闭包里，
// 想拆任何一个平台都要先处理上百个共享变量。
import path from 'node:path';
import os from 'node:os';

// 六个平台都是「跑一个签到脚本、拿 stdout」：包装逐字相同，抽一处。
// out 保留在返回里——doubao 要 parse 它，其它平台只是顺手带。
function runCheckinScript(deps, args, opts = {}) {
  const { execFile } = deps;
  return new Promise((resolve) => {
    execFile(process.execPath, args, {
      windowsHide: true, maxBuffer: 2 * 1024 * 1024, ...opts,
    }, (err, stdout) => resolve({
      err: err ? String(err?.message || err).slice(0, 160) : null,
      out: String(stdout || ''),
    }));
  });
}

export function createAccountsClaimRoute(deps) {
  const { readBody, sendJson } = deps;
  const claims = [claimModelscope, claimMinimax, claimTeleagent, claimDumate, claimDoubao, claimWorkbuddy, claimRaccoon];
  return async function accountsClaimRoute(req, url) {
    if (!(req.method === 'POST' && url.pathname === '/api/accounts-overview/claim')) return false;
    try {
      const body = await readBody(16 * 1024);
      const target = String(body?.target || '').trim();
      for (const claim of claims) {
        if (await claim(deps, target)) return true;
      }
      return await claimLingxi(deps, target);
    } catch (e) {
      sendJson({ ok: false, error: `签到失败：${e?.message ?? e}` }, 500);
      return true;
    }
  };
}

export async function claimModelscope(deps, target) {
  const { sendJson, log, readJsonSafe } = deps;
  if (!target.startsWith('modelscope')) return false;
    const acct = target.includes(':') ? String(target.split(':')[1] || '').replace(/^ms/, '') : '';
    const args = ['D:/qq-bridge/scripts/modelscope-checkin.mjs', '--warm'];
    if (acct) args.push('--account', acct);
    const r = await runCheckinScript(deps, args, { timeout: 300_000, cwd: 'D:/qq-bridge' });
    const st = readJsonSafe('D:/qq-bridge/state/modelscope-checkin.json', {}) || {};
    const accs = Array.isArray(st.accounts) ? st.accounts : [];
    const bad = accs.filter((a) => a.needLogin || !a.ok);
    const ok = !r.err && !bad.length;
    const message = (bad.length
      ? bad.map((a) => `${a.label}：${String(a.message || '未到账')}`).join('；')
      : (r.err ? `脚本失败：${r.err}` : `完成：${accs.map((a) => `${a.label} ${a.balance !== null ? '余额 ' + a.balance : ''}`).join('；')}`)).slice(0, 300);
    if (ok) log(`[modelscope] 手动补签：${message}`);
    sendJson({ ok, message, ...(ok ? {} : { error: message }) }, ok ? 200 : 502);
    return true;
}

export async function claimMinimax(deps, target) {
  const { sendJson, log, readJsonSafe } = deps;
  if (!target.startsWith('minimax')) return false;
    const r = await runCheckinScript(deps, ['/home/user/.dsh/tools/minimax-checkin.cjs'], { timeout: 180_000 });
    const st = readJsonSafe('/home/user/.workbuddy/kb/.state/minimax-checkin.json', {}) || {};
    const accs = Array.isArray(st.accounts) ? st.accounts : [];
    const bad = accs.filter((a) => a.result !== 'OK' && a.result !== 'ALREADY');
    const ok = !r.err && !bad.length;
    const message = (bad.length
      ? bad.map((a) => `${a.name}：${String(a.message || a.result)}`).join('；')
      : (r.err ? `脚本失败：${r.err}` : `已签到：${accs.map((a) => a.name).join('/') || '完成'}`)).slice(0, 300);
    if (ok) log(`[minimax] 手动签到成功：${message}`);
    sendJson({ ok, message, ...(ok ? {} : { error: message }) }, ok ? 200 : 502);
    return true;
}

export async function claimTeleagent(deps, target) {
  const { sendJson, log, readJsonSafe } = deps;
  if (!target.startsWith('teleagent')) return false;
    const r = await runCheckinScript(deps, ['D:/agent-data/.dsh/tools/teleagent-checkin.mjs'], { timeout: 180_000 });
    const st = readJsonSafe('/home/user/.workbuddy/kb/.state/teleagent-checkin.json', {}) || {};
    const accs = Array.isArray(st.accounts) ? st.accounts : [];
    const bad = accs.filter((a) => a.result === 'FAIL' || a.result === 'UNVERIFIED');
    const ok = !r.err && !bad.length;
    const message = (bad.length
      ? bad.map((a) => `${a.name}：${String(a.text || '失败')}`).join('；')
      : (r.err ? `脚本失败：${r.err}` : `已处理：${accs.map((a) => `${a.name} ${String(a.text || '')}`.trim()).join('；') || '完成'}`)).slice(0, 300);
    if (ok) log(`[teleagent] 手动签到：${message}`);
    sendJson({ ok, message, ...(ok ? {} : { error: message }) }, ok ? 200 : 502);
    return true;
}

export async function claimDumate(deps, target) {
  const { sendJson, log, readJsonSafe } = deps;
  if (!target.startsWith('dumate')) return false;
    const r = await runCheckinScript(deps, ['D:/qq-bridge/scripts/dumate-checkin.mjs'], { timeout: 300_000, cwd: 'D:/qq-bridge' });
    const st = readJsonSafe('D:/qq-bridge/state/dumate-checkin.json', {}) || {};
    const accs = Array.isArray(st.accounts) ? st.accounts : [];
    const bad = accs.filter((a) => !a.ok);
    const ok = !r.err && !bad.length;
    const message = (bad.length
      ? bad.map((a) => `${a.label}：${String(a.message || a.text || '签到失败')}`).join('；')
      : (r.err ? `脚本失败：${r.err}` : `已处理：${accs.map((a) => `${a.label} ${String(a.text || '')}`.trim()).join('；') || '完成'}`)).slice(0, 300);
    if (ok) log(`[dumate] 手动签到：${message}`);
    sendJson({ ok, message, ...(ok ? {} : { error: message }) }, ok ? 200 : 502);
    return true;
}

export async function claimDoubao(deps, target) {
  const { sendJson, log } = deps;
  if (!target.startsWith('doubao')) return false;
    const r = await runCheckinScript(deps, ['D:/qq-bridge/scripts/doubao-web-checkin.mjs', '--json'], { timeout: 3_600_000, cwd: 'D:/qq-bridge' });
    let st = null;
    try { st = JSON.parse(r.out.trim().split('\n').at(-1) || 'null'); } catch { /* 无结果 */ }
    // 控频/并发闸门拦下时脚本没有签到，绝不能报成功（否则面板显示已签、实际没碰）。
    const blocked = !!st && ['LOCKED', 'TOO_SOON', 'BROWSER'].includes(st.result);
    const rs = Array.isArray(st?.accounts) ? st.accounts : [];
    const bad = rs.filter((a) => ['error', 'frozen', 'need-login', 'account-mismatch'].includes(a.status));
    const ok = !r.err && Boolean(st) && !blocked && !bad.length;
    const message = !st
      ? (r.err ? `脚本失败：${r.err}` : '脚本没有返回可解析的结果').slice(0, 300)
      : blocked
      ? String(st.error || st.result).slice(0, 300)
      : (bad.length
        ? bad.map((a) => `${a.label}：${String(a.reason || a.status)}`).join('；')
        : `已处理：${rs.map((a) => `${a.label} ${a.status}`).join('；') || '完成'}`).slice(0, 300);
    if (ok) log(`[doubao] 手动签到：${message}`);
    else log(`[doubao] 手动签到未执行：${message}`);
    sendJson({ ok, message, ...(ok ? {} : { error: message }) }, blocked ? 429 : ok ? 200 : 502);
    return true;
}

export async function claimWorkbuddy(deps, target) {
  const { sendJson, log, readJsonSafe } = deps;
  if (!target.startsWith('workbuddy')) return false;
    const suffix = target.includes(':') ? String(target.split(':').slice(1).join(':')) : '';
    const args = ['D:/qq-bridge/scripts/workbuddy-checkin.mjs'];
    if (suffix) args.push('--account', suffix);
    const r = await runCheckinScript(deps, args, { timeout: 600_000, maxBuffer: 4 * 1024 * 1024, cwd: 'D:/qq-bridge' });
    const st = readJsonSafe('D:/qq-bridge/state/workbuddy-checkin.json', {}) || {};
    const acc = (Array.isArray(st.accounts) ? st.accounts : [])
      .find((a) => a.key === target) || (Array.isArray(st.accounts) ? st.accounts[0] : null);
    const ok = !r.err && !!acc && acc.ok === true;
    const message = String(acc ? ((acc.label || '') + ' ' + (acc.detail || acc.text || '')) : (r.err || '没有结果')).slice(0, 300);
    if (ok) log(`[workbuddy] 手动签到 ${target}：${message}`);
    sendJson({ ok, message, ...(ok ? {} : { error: message }) }, ok ? 200 : 502);
    return true;
}

export async function claimRaccoon(deps, target) {
  const { sendJson, log, readJsonSafe, yaml, fs } = deps;
  if (!target.startsWith('raccoon')) return false;
    const suffix = target.includes(':') ? String(target.split(':').slice(1).join(':')).trim() : '';
    const allAccts = !suffix || suffix === 'all';
    const pool = (readJsonSafe(path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json'), {})?.accounts || [])
      .filter((a) => a && a.provider === 'raccoon' && a.enabled !== false)
      .filter((a) => allAccts || String(a.id || '').slice(-8) === suffix);
    if (!pool.length) { sendJson({ ok: false, error: '找不到该小浣熊账号（句柄过期或已停用）' }, 400); return; }
    let refs = {};
    try { refs = yaml.load(fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8'))?.refs || {}; } catch { refs = {}; }
    const bjDay = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    const todayBj = bjDay(Date.now());
    const results = [];
    for (const acct of pool) {
      const name = String(acct.nickname || acct.id || '小浣熊');
      let cred = null;
      try { cred = JSON.parse(String(refs[String(acct.credentialRef || '')] || '')); } catch { cred = null; }
      const token = typeof cred?.access_token === 'string' ? cred.access_token : '';
      if (!token) { results.push({ name, ok: false, text: '凭据里没有 access_token' }); continue; }
      const rcHeaders = {
        Accept: 'application/json', 'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token, 'X-Org-Code': '', 'X-Raccoon-Language': 'zh',
        'X-Client-Platform': 'desktop-windows', 'X-Client-Version': 'v1.0.35',
        'User-Agent': 'Raccoon Work/1.0.35 (Windows)',
      };
      const rcCall = async (p) => {
        const r = await fetch('https://xiaohuanxiong.com' + p, { headers: rcHeaders, signal: AbortSignal.timeout(20_000) });
        const body = await r.json().catch(() => null);
        return { status: r.status, body };
      };
      try {
        await rcCall('/api/web/office/v3/setting_info');
        let hit = null;
        // 发放有延迟：先看一次，没有就等 1.2 秒再看一次，仍没有才判失败（不重复领取，接口幂等）。
        for (let i = 0; i < 2 && !hit; i += 1) {
          // 与总览同一判据：limit=200，避免高频消耗把今日发放挤出前 50 条。
          const b = await rcCall('/api/web/points/v2/bills?paging.limit=200&type=all');
          const items = Array.isArray(b?.body?.data?.items) ? b.body.data.items : [];
          hit = items.find((x) => x && x.biz_type === 'daily_grant' && Number(x.points) > 0
            && bjDay(x.created_at || x.grant_at) === todayBj) || null;
          if (!hit && i === 0) await new Promise((resolve) => setTimeout(resolve, 1200));
        }
        results.push(hit
          ? { name, ok: true, text: `今日已签 +${Number(hit.points)}` }
          : { name, ok: false, text: '接口已调用但流水里没有今日发放（可能今天已领过或发放延迟）' });
      } catch (e) {
        results.push({ name, ok: false, text: String(e?.message || e).slice(0, 100) });
      }
    }
    // 领完必须作废总览缓存，否则卡片还显示 60 秒前的「未签」。
    (globalThis.__raccoonOverview ??= { at: 0, data: null }).at = 0;
    const rcBad = results.filter((x) => !x.ok);
    const rcMessage = (rcBad.length
      ? rcBad.map((x) => `${x.name}：${x.text}`).join('；')
      : `已签到：${results.map((x) => `${x.name} ${x.text}`).join('；')}`).slice(0, 300);
    if (!rcBad.length) log(`[raccoon] 手动补签：${rcMessage}`);
    sendJson({ ok: !rcBad.length, message: rcMessage, lines: results.map((x) => `${x.name} ${x.text}`), ...(rcBad.length ? { error: rcMessage } : {}) }, rcBad.length ? 502 : 200);
    return true;
}

export async function claimLingxi(deps, target) {
  const { sendJson, log, writeLingxiAuto, lingxiPluginAction } = deps;
  if (target !== 'lingxi') {
    sendJson({ ok: false, error: '该平台没有可用的补签入口' }, 400);
    return;
  }
  // 2026-11-22：手动签到也走池级动作，多账号一起签（同定时签到的理由）。
  const c = await lingxiPluginAction('claim-pool-checkin', 60000);
  const mlines = Array.isArray(c?.details) ? c.details.map((x) => String(x ?? '')) : undefined;
  // 与定时签到同口径：「不可领取」视为今天已经签过，不报成失败。
  const mAlready = /已签到|不可领取|已领取|已完成/;
  const mSettled = Array.isArray(mlines) && mlines.length > 0
    && mlines.every((x) => mAlready.test(x) || /签到成功|领取成功/.test(x));
  const mClaimed = Array.isArray(mlines) && mlines.some((x) => /签到成功|领取成功/.test(x));
  const rec = {
    date: new Date().toLocaleDateString('sv-SE'), at: Date.now(),
    ok: !!c?.ok || mSettled || mClaimed,
    pluginOk: !!c?.ok,
    message: String(c?.message || c?.error || '签到失败（插件无返回）'), why: '手动',
    lines: mlines,
  };
  writeLingxiAuto(rec);
  if (rec.ok) log(`[lingxi] 手动签到：${rec.message}${mlines && mlines.length > 1 ? ` ｜${mlines.join('；')}` : ''}`);
  sendJson({
    ok: rec.ok,
    message: rec.ok && mlines ? `${rec.message}（${mlines.join('；')}）` : rec.message,
    ...(rec.ok ? {} : { error: rec.message }),
  }, rec.ok ? 200 : 502);
  return true;
}
