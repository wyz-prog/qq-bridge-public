// 百度搭子（DuMate）实时积分读取（2026-12-06）
//
// 为什么要有：临期促销的台账只能从 liveCreditOf 拿实时余额/批次。搭子没有探针分支，
// 于是 model-pools.json 里只能手抄，结果：
//   · 当天 23:59 清零的日包（daily_login_grant）根本没进台账，促销永远看不到；
//   · 体验包到期日手抄成 +8 小时（12-09 21:29 写成 12-10 05:29）；
//   · 余额滞后（9412.95 记成 5750.35）。
// dsh-dumate-provider 每 30s 把真实余额/批次落盘到 ~/.dsh/dumate-provider/state.json，
// 这里直接读它，把插件口径翻译成促销台账口径（余额 + 未过期批次，ISO 到期时间）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** DSH 家目录：与 bridge 其它读取点保持同一口径（DSH_HOME 优先）。 */
export function dshHome() {
  return String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh');
}

export function dumateStateFile() {
  return path.join(dshHome(), 'dumate-provider', 'state.json');
}

/**
 * 纯函数：把插件 state 翻译成 { balance, live, at, expireAt, batches }。
 * 批次按到期毫秒聚合成一笔（三个号同一天到期的日包合成一条），避免台账噪音。
 * 余额/批次都只算 enabled 账号；过期批次不返回（台账那边也会核销）。
 */
export function dumateCreditsFromState(doc, now = Date.now()) {
  const accounts = Array.isArray(doc?.accounts) ? doc.accounts : [];
  let balance = 0;
  const byExpiry = new Map();
  for (const account of accounts) {
    if (!account || account.enabled === false) continue;
    const b = account.balance || {};
    const remain = Number(b.remaining);
    if (Number.isFinite(remain) && remain > 0) balance += remain;
    for (const p of Array.isArray(b.packages) ? b.packages : []) {
      const amount = Number(p?.remaining);
      const exp = Number(p?.expireAt);
      if (!(amount > 0) || !Number.isFinite(exp) || exp <= now) continue;
      byExpiry.set(exp, (byExpiry.get(exp) || 0) + amount);
    }
  }
  if (!(balance > 0) || byExpiry.size === 0) return null;
  const batches = [...byExpiry.entries()]
    .map(([exp, amount]) => ({ amount: Math.round(amount * 100) / 100, expiresAt: new Date(exp).toISOString() }))
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  const at = Number(doc?.updatedAt) || 0;
  return {
    balance: Math.round(balance * 100) / 100,
    // 插件每 30s 刷新；超过 30 分钟没更新说明 DSH 停了，不能当实时余额用。
    live: at > 0 && now - at < 30 * 60_000,
    at,
    expireAt: batches[0].expiresAt,
    batches,
  };
}

/** 读盘入口；文件缺失/半截写入一律返回 null（沿用台账上一份，不臆造数字）。 */
export function readDumateCredits(options = {}) {
  const file = options.file || dumateStateFile();
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return dumateCreditsFromState(doc, options.now || Date.now());
  } catch {
    return null;
  }
}
