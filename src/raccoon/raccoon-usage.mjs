/**
 * 商汤小浣熊「昨日用量」精确读取（2026-12-02）
 *
 * 为什么不用余额差：浣熊官方账单 /api/web/points/v2/bills 有逐笔流水（event_name + points
 * 正负），能直接分出「消耗」与「赠送」。余额差会被每日签到 +300 污染（实测 6281 号
 * 今日消耗 888、赠送 300，余额只掉 588），算不准。
 *
 * 安全红线：只读 bills 与 balance，**绝不调 setting_info / 签到 POST**——注释在
 * bridge.js:13365 写明，打开那个接口会静默签到。这里只 GET 账单。
 *
 * 账号标识：日报里的 6281/6591/8212 = 账号池 nickname 括号里的号，用它跟表格行对齐。
 * 凭据从 .dsh/.credentials.yaml 的 refs 读，只取 access_token，不落盘、不打印。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BILLS_API = 'https://xiaohuanxiong.com/api/web/points/v2/bills?paging.limit=200&type=all';
const HEADERS_BASE = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  'X-Org-Code': '',
  'X-Raccoon-Language': 'zh',
  'X-Client-Platform': 'desktop-windows',
  'X-Client-Channel': 'official',
  'X-Client-Name': '@raccoon/office-desktop',
  'X-Client-Version': 'v1.1.5',
  'User-Agent': 'Raccoon Work/1.1.5 (Windows)',
};

/** 北京时间 YYYY-MM-DD（与服务端发放口径一致）。 */
export function bjDate(d) {
  return new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

/** 从 nickname「RaccoonAva (6281)」取括号里的账号号；取不到返回 null。 */
export function accountNo(nickname) {
  const m = /\((\d{3,5})\)/.exec(String(nickname || ''));
  return m ? m[1] : null;
}

/**
 * 汇总指定日期的账单流水：把负分（消耗）与正分（赠送/退款）分开，返回正数金额。
 * 只认 points 数字；坏数据跳过，不 throw。
 */
export function summarizeDay(items, day) {
  let consume = 0;
  let grant = 0;
  let count = 0;
  for (const x of items || []) {
    const when = x?.created_at || x?.grant_at || x?.used_at;
    if (!when || bjDate(when) !== day) continue;
    const p = Number(x?.points);
    if (!Number.isFinite(p) || p === 0) continue;
    count++;
    if (p < 0) consume += -p;
    else grant += p;
  }
  return {
    consume: Math.round(consume * 10) / 10,
    grant: Math.round(grant * 10) / 10,
    count,
  };
}

/**
 * 读全部浣熊账号的昨日账单（只读，不签到）。
 * 返回 { '6281': { consume, grant, count, todayConsume, todayGrant, at }, ... }。
 * 任何账号失败只影响自己那一项；整体失败返回 {}，让调用方降级显示「—」。
 *
 * @param {object} deps 注入 fs/path 与 yaml，便于测试；生产由 bridge.js 传入。
 */
export async function fetchRaccoonUsage(deps = {}) {
  const fsys = deps.fs || fs;
  const yaml = deps.yaml;
  const home = deps.home || os.homedir();
  if (!yaml) throw new Error('缺少 yaml 解析器');

  let state;
  let refs;
  try {
    state = JSON.parse(fsys.readFileSync(path.join(home, '.dsh', 'channel-pack', 'state.json'), 'utf8'));
    refs = yaml.load(fsys.readFileSync(path.join(home, '.dsh', '.credentials.yaml'), 'utf8'))?.refs || {};
  } catch (e) {
    throw new Error('读账号池/凭据失败：' + (e?.message || e));
  }

  const accounts = (Array.isArray(state?.accounts) ? state.accounts : [])
    .filter((a) => a && a.provider === 'raccoon' && a.enabled !== false);
  const yesterday = bjDate(Date.now() - 86400000);
  const today = bjDate(Date.now());
  const out = {};

  // 并发读全部账号：串行 3×15s 会撞前端 30s 超时，同时请求则最坏 15s。
  const results = await Promise.all(accounts.map(async (acct) => {
    const no = accountNo(acct.nickname);
    if (!no) return null;
    try {
      const raw = refs[String(acct.credentialRef || '')];
      const token = typeof raw === 'string' ? (JSON.parse(raw).access_token || '') : '';
      if (!token) return null;
      const headers = { ...HEADERS_BASE, Authorization: `Bearer ${token}` };
      const r = await fetch(BILLS_API, { headers, signal: AbortSignal.timeout(15_000) });
      const body = await r.json().catch(() => null);
      if (!body || Number(body.code) !== 0) throw new Error(`HTTP ${r.status} code=${body?.code ?? '?'}`);
      const items = Array.isArray(body?.data?.items) ? body.data.items : [];
      const y = summarizeDay(items, yesterday);
      const t = summarizeDay(items, today);
      return [no, { ...y, todayConsume: t.consume, todayGrant: t.grant, at: new Date().toISOString() }];
    } catch {
      return null; // 单账号失败不拖垮整体
    }
  }));
  for (const pair of results) if (pair) out[pair[0]] = pair[1];
  return out;
}

/**
 * 把浣熊账单用量合并进表格行（纯函数，便于单测）。
 * 行标识 platform === '浣熊'（或 '商汤小浣熊'）且 account 命中账单号时写入：
 *   usage = 昨日消耗正数、usageGrant = 昨日赠送、usageSource = '账单'
 * 其余行不动（前端按 delta 显示估算）。
 */
export function mergeUsage(rows, usageMap) {
  const map = usageMap && typeof usageMap === 'object' ? usageMap : {};
  for (const r of rows || []) {
    if (!/浣熊/i.test(String(r.platform || ''))) continue;
    const u = map[String(r.account || '')];
    if (!u) continue;
    r.usage = Number.isFinite(u.consume) ? u.consume : null;
    r.usageGrant = Number.isFinite(u.grant) ? u.grant : 0;
    r.usageSource = '账单';
    r.usageToday = Number.isFinite(u.todayConsume) ? u.todayConsume : null;
  }
  return rows;
}


