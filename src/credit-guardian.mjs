/**
 * 积分守卫 · 只读观察版（2026-12-02）
 *
 * 目的：浣熊三个号轮换时，让「会过期的每日积分」优先被用掉，别一边 8212 攒着
 * 888 分闲置、一边 6281/6591 猛造到见底。每天签到 +300、7 天到期的是
 * daily_points；reward_points 是常驻池，不会过期，所以判据只看 daily。
 *
 * 安全红线：
 *   - 只读 balance（GET）与账单（复用 raccoon-usage），**不写 state.json**、
 *     不调签到 POST、不碰 setting_info。
 *   - 本模块只产出「建议」，是否执行由老大拍板；绝不自动改账号池 enabled。
 *
 * 事件驱动：由 /api/daily-brief 在被刷新时惰性调用（bridge.js 侧带 10 分钟缓存），
 * **不建任何定时任务**——老大 11-26 明令不许定时。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BALANCE_API = 'https://xiaohuanxiong.com/api/web/points/v1/balance';
const BALANCE_HEADERS = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  'X-Org-Code': '',
  'X-Raccoon-Language': 'zh',
  'X-Client-Platform': 'desktop-windows',
  'X-Client-Version': 'v1.1.5',
  'User-Agent': 'Raccoon Work/1.1.5 (Windows)',
};

/** 默认判据阈值；可被 opts 覆盖，便于按实际数据调。 */
export const DEFAULT_RULES = Object.freeze({
  minDaily: 600,        // daily 低于此 = 快见底
  highConsume: 600,     // 今日消耗高于此 = 用得猛
  topRatio: 0.9,        // daily ≥ 最高值 × 此比例 = 富余号
});

/**
 * 纯函数：根据每个号的余额/消耗快照给出轮换建议。
 * @param {Array<{account:string,daily:number,available:number,reward:number,todayConsume:number}>} accounts
 * @param {object} opts 覆盖 DEFAULT_RULES
 * @returns {Array<同输入 + {action:'promote'|'demote'|'keep', reason:string, priority:number}>}
 *   action 是给人的建议，不会被执行；priority 仅用于排序展示（大 = 更该优先用）。
 */
export function decideRotation(accounts, opts = {}) {
  const rules = { ...DEFAULT_RULES, ...(opts || {}) };
  const list = Array.isArray(accounts) ? accounts.filter((a) => a && a.account) : [];
  if (!list.length) return [];

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const maxDaily = Math.max(...list.map((a) => num(a.daily)));
  const topFloor = maxDaily * rules.topRatio;

  const out = list.map((a) => {
    const daily = num(a.daily);
    const consume = num(a.todayConsume);
    const available = num(a.available);
    const reward = num(a.reward);
    let action = 'keep';
    let reason = '';

    if (daily >= topFloor && daily >= rules.minDaily && consume < rules.highConsume) {
      action = 'promote';
      reason = `每日积分 ${daily} 最富余、今日只用了 ${consume}，闲着会在 7 天内过期，建议优先轮到它`;
    } else if (daily <= rules.minDaily && consume >= rules.highConsume) {
      action = 'demote';
      reason = `今日已消耗 ${consume}、每日积分只剩 ${daily}，建议让位给富余的号`;
    } else {
      reason = `每日积分 ${daily}、今日消耗 ${consume}，暂维持现状`;
    }
    return {
      account: String(a.account),
      daily, available, reward, todayConsume: consume,
      action, reason,
      // 富余分越多、今日用得越少 → 越该优先；仅用于展示排序
      priority: daily - consume,
    };
  });

  out.sort((a, b) => b.priority - a.priority);
  return out;
}

/**
 * 纯函数：把「余额快照」与「账单用量」组装成 decideRotation 的输入。
 * 余额取 balance API 的 available_points / daily_points / reward_points；
 * 今日消耗取 raccoon-usage 的 todayConsume。任一侧缺号都能降级（消耗当 0）。
 */
export function buildGuardianInput(balances, usage) {
  const bal = balances && typeof balances === 'object' ? balances : {};
  const use = usage && typeof usage === 'object' ? usage : {};
  const nos = [...new Set([...Object.keys(bal), ...Object.keys(use)])];
  return nos.map((no) => {
    const b = bal[no] || {};
    const u = use[no] || {};
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return {
      account: no,
      available: n(b.available),
      daily: n(b.daily),
      reward: n(b.reward),
      todayConsume: n(u.todayConsume),
    };
  });
}

/**
 * 只读读取三个号的实时余额。凭据只从 .credentials.yaml 的 refs 取 access_token，
 * 不落盘、不打印。单号失败不影响其余号；整体失败抛错，由调用方降级。
 * @param {object} deps 注入 fs / yaml / home / fetchFn 便于测试
 * @returns {Promise<{[no:string]:{available:number,daily:number,reward:number,at:string}}>}
 */
export async function fetchBalances(deps = {}) {
  const fsys = deps.fs || fs;
  const yaml = deps.yaml;
  const home = deps.home || os.homedir();
  const fetchFn = deps.fetchFn || fetch;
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
  const noOf = (nickname) => {
    const m = /\((\d{3,5})\)/.exec(String(nickname || ''));
    return m ? m[1] : null;
  };

  const results = await Promise.all(accounts.map(async (acct) => {
    const no = noOf(acct.nickname);
    if (!no) return null;
    try {
      const raw = refs[String(acct.credentialRef || '')];
      const token = typeof raw === 'string' ? (JSON.parse(raw).access_token || '') : '';
      if (!token) return null;
      const headers = { ...BALANCE_HEADERS, Authorization: `Bearer ${token}` };
      const r = await fetchFn(BALANCE_API, { headers, signal: AbortSignal.timeout(15_000) });
      const body = await r.json().catch(() => null);
      if (!body || Number(body.code) !== 0) throw new Error(`HTTP ${r.status} code=${body?.code ?? '?'}`);
      const d = body.data || {};
      return [no, {
        available: Number(d.available_points) || 0,
        daily: Number(d.daily_points) || 0,
        reward: Number(d.reward_points) || 0,
        at: new Date().toISOString(),
      }];
    } catch {
      return null; // 单号失败不拖垮整体
    }
  }));

  const out = {};
  for (const pair of results) if (pair) out[pair[0]] = pair[1];
  return out;
}

