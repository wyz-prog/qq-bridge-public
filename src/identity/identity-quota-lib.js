/**
 * 身份票的配额闸（2026-12-19）—— 凭证管身份，配额管礼貌。
 *
 * 为什么单开一个账本，而不复用 group-budget / sendTimes：
 *   那两本都是"这个会话这一轮花了多少"，跟"她这张票在某个场所说了几句"不是同一个维度。
 *   身份票可以跨场所说话，就必须有一个**按场所**的说话计数，否则"能去群里"立刻等于"能刷屏"。
 *
 * 三条规矩（改之前先读）：
 *   1. **只记成功放行的调用**，失败/被拦的不记 —— 否则她一发错就被扣额度，越试越紧。
 *   2. **自然日按北京时间切**，与 group-budget 同口径（不写死时区偏移，走 beijingDayStartMs）。
 *   3. **账本是 append-only 文本**，超长只截旧的、不改内容；坏了当空账（宁可漏拦，不可误杀
 *      —— 配额是礼貌闸不是安全闸，安全边界是白名单）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { beijingDayStartMs } from '../group-budget.js';

export const IDENTITY_QUOTA_FILE = 'identity-send-log.jsonl';

/** 私聊＝他跟她说话：不按场所设限（2026-12-24）。群聊仍按下面的时/日上限防刷屏。 */
const isPrivateKey = (key) => /^private:/.test(String(key ?? ''));

/**
 * 默认额度：一个群每小时 6 次工具调用（一次调用可带 2~3 条），一天 15 次。
 * 定这个数的依据：真人在群里一小时主动开口 6 次已经算话多；她日常主要在私聊/家，
 * 群里多数时候是被点到才接。觉得紧就调 config.identity.limits，不用改代码。
 */
export const DEFAULT_IDENTITY_LIMITS = Object.freeze({
  perChannelPerHour: 6,
  perChannelPerDay: 15,
  totalPerHour: 10
});

const HOUR_MS = 3600 * 1000;
const KEEP_MS = 26 * HOUR_MS;
const _MAX_LINES = 4000;
const KEEP_LINES = 2000;

export function identityQuotaPath(stateDir) {
  return path.join(stateDir, IDENTITY_QUOTA_FILE);
}

export function readQuotaEntries(file, now = Date.now()) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line || line.charCodeAt(0) !== 123 /* { */) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const t = Number(row?.t);
    const key = String(row?.key ?? '');
    if (!Number.isFinite(t) || !key) continue;
    if (t < now - KEEP_MS || t > now + 5 * 60 * 1000) continue; // 时钟回拨的脏行直接丢
    out.push({ t, key });
  }
  return out;
}

export function normalizeLimits(limits = {}) {
  const pick = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
  return {
    perChannelPerHour: pick(limits.perChannelPerHour, DEFAULT_IDENTITY_LIMITS.perChannelPerHour),
    perChannelPerDay: pick(limits.perChannelPerDay, DEFAULT_IDENTITY_LIMITS.perChannelPerDay),
    totalPerHour: pick(limits.totalPerHour, DEFAULT_IDENTITY_LIMITS.totalPerHour)
  };
}

/**
 * 只看不记：这个场所现在还能不能说。
 * @returns {{allowed:boolean, reason:string, used:object, limits:object, retryAfterSec:number}}
 */
export function quotaStatus({ entries = [], key, now = Date.now(), limits = {} } = {}) {
  const lim = normalizeLimits(limits);
  const dayStart = beijingDayStartMs(now);
  const hourFrom = now - HOUR_MS;
  const sameKey = entries.filter((e) => e.key === key);
  const hour = (arr) => arr.filter((e) => e.t > hourFrom);
  const day = (arr) => arr.filter((e) => e.t >= dayStart);

  const channelHour = hour(sameKey).length;
  const channelDay = day(sameKey).length;
  const totalHour = hour(entries).length;
  const used = { channelHour, channelDay, totalHour };

  // 谁先撞线谁说了算；retryAfter 取"最早那条会过期的时间"，给模型一个能等的数。
  const oldestInHour = (arr) => {
    const rows = hour(arr);
    if (!rows.length) return now;
    return rows.reduce((m, e) => Math.min(m, e.t), now);
  };

  // 2026-12-24：私聊是他跟她说话——三道额度闸（本场所时/日、全场所时）都不管私聊；
  // 群里照旧限流防刷屏。要收回：删掉这三处 isPrivateKey 判断即可。
  if (!isPrivateKey(key) && lim.perChannelPerHour > 0 && channelHour >= lim.perChannelPerHour) {
    return { allowed: false, reason: 'channelHour', used, limits: lim, retryAfterSec: Math.max(1, Math.ceil((oldestInHour(sameKey) + HOUR_MS - now) / 1000)) };
  }
  if (!isPrivateKey(key) && lim.totalPerHour > 0 && totalHour >= lim.totalPerHour) {
    return { allowed: false, reason: 'totalHour', used, limits: lim, retryAfterSec: Math.max(1, Math.ceil((oldestInHour(entries) + HOUR_MS - now) / 1000)) };
  }
  if (!isPrivateKey(key) && lim.perChannelPerDay > 0 && channelDay >= lim.perChannelPerDay) {
    return { allowed: false, reason: 'channelDay', used, limits: lim, retryAfterSec: Math.max(1, Math.ceil((dayStart + 24 * HOUR_MS - now) / 1000)) };
  }
  return { allowed: true, reason: '', used, limits: lim, retryAfterSec: 0 };
}

/** 记账：只在真的放行之后调。写失败不抛——配额是礼貌闸，不能因为磁盘问题把她的嘴堵死。 */
export function appendQuotaEntry(file, key, now = Date.now()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = `${JSON.stringify({ t: now, key: String(key) })}\n`;
    try {
      const st = fs.statSync(file);
      if (st.size > 256 * 1024) {
        const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
        fs.writeFileSync(file, `${lines.slice(-KEEP_LINES).join('\n')}\n`, 'utf8');
      }
    } catch { /* 文件还没建，直接 append */ }
    fs.appendFileSync(file, line, 'utf8');
  } catch { /* 记账失败不影响这次发送 */ }
}

/** 给人/给模型看的一句话。别把账本行原样甩出去。 */
export function describeQuota(status) {
  const { used, limits } = status;
  if (status.reason === 'channelDay') return `今天在这个地方已经开口 ${used.channelDay} 次（上限 ${limits.perChannelPerDay}），明天再来。被按住的是紧接着要发的这一条，外面什么都没有，别当成已发；刚才已经发出去的那句不算失败，别把它再重说一遍。`;
  if (status.reason === 'channelHour') return `这一小时在这个地方已经开口 ${used.channelHour} 次（上限 ${limits.perChannelPerHour}），${Math.ceil(status.retryAfterSec / 60)} 分钟后再来。被按住的是紧接着要发的这一条，外面什么都没有，别当成已发；刚才已经发出去的那句不算失败，别把它再重说一遍。`;
  if (status.reason === 'totalHour') return `这一小时到处加起来已经开口 ${used.totalHour} 次（上限 ${limits.totalPerHour}），${Math.ceil(status.retryAfterSec / 60)} 分钟后再来。被按住的是紧接着要发的这一条，外面什么都没有，别当成已发；刚才已经发出去的那句不算失败，别把它再重说一遍。`;
  return '';
}
