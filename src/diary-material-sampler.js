#!/usr/bin/env node
/**
 * diary-material-sampler.js — 写日记素材的时段分层采样 + 定向补齐（2026-12-06）
 *
 * 解决什么（边界优化）：
 *   旧 buildDayMaterial 每个会话全局均匀抽 8 条。2026-12-05 私聊 253 条里，
 *   18:44 的「别光发害羞，我不猜」被采样跳过——写手没看见那句，凭印象把归属写反。
 *   审计那轮虽然后来用机器核验兜住了，但素材本身缺代表性，别的漏句类错误仍无保障。
 *
 * 社区依据（2026-12-06 四层调研结论）：
 *   - DPCA 双视角记忆 / HIM source monitoring：关键转述必须可回溯到原文+时间，
 *     不能被采样丢掉；
 *   - reline / ollasync：每条 claim 带时间戳+引文，写时绑定 provenance；
 *   - 本机 20261202-quote-self：新增通道只给身份词不解决问题，关键是证据不丢。
 *
 * 导出：
 *   sampleDayMessages(list, { perKey, focusQuotes }) -> 按时间排序的消息数组
 *   detectKeyQuotes(list) -> 当天「我方短句紧接对方回复」的高信号句（最可能被日记引用）
 *
 * 设计原则：确定性（同样输入同样输出）、不靠模型、配额按消息量占比、
 * 我方短句优先（信息密度高）、指定引用句强制补齐（F.3 不误报前提下不漏证据）。
 */
function norm(s) {
  return String(s || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/** 四个时段桶：深夜 0-6 / 上午 6-12 / 下午 12-18 / 晚上 18-24。 */
function bucketOf(t) {
  const h = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false,
  }).format(new Date(Number(t) || Date.now())));
  return h < 6 ? 0 : h < 12 ? 1 : h < 18 ? 2 : 3;
}

/** 从有序数组里均匀取 n 条（含首尾），n>=长度则全取。 */
function evenPick(arr, n) {
  if (n <= 0 || !arr.length) return [];
  if (n >= arr.length) return [...arr];
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const idx = n === 1 ? arr.length - 1 : Math.round((i * (arr.length - 1)) / (n - 1));
    if (!out.includes(arr[idx])) out.push(arr[idx]);
  }
  return out;
}

/**
 * 自动识别当天最可能被日记引用的句子：
 * 「我方短句（4-30 字）+ 3 分钟内有对方回复」——这是对话回合里最有信息量的我方发言。
 * 2026-12-05 实测能捞出 18:44「别光发害羞，我不猜」（9 秒后对方回了「不说清楚…」）。
 * 返回全部命中（不截断），由调用方决定补多少。
 */
export function detectKeyQuotes(list) {
  const rows = [...(Array.isArray(list) ? list : [])]
    .filter((r) => r && r.text).sort((a, b) => Number(a.t) - Number(b.t));
  const out = [];
  for (let i = 0; i < rows.length - 1; i += 1) {
    const a = rows[i];
    const b = rows[i + 1];
    const ta = String(a.text).trim();
    const tb = String(b.text).trim();
    if (a.who === 'self' && b.who !== 'self'
      && Number(b.t) - Number(a.t) <= 3 * 60_000
      && ta.length >= 4 && ta.length <= 30 && tb.length <= 60) {
      out.push(a.text);
    }
  }
  return out;
}

/**
 * 时段分层采样：
 *   1. 按 4 时段桶分组，配额按各桶消息量占比分配（每桶至少 1 条）；
 *   2. 桶内我方优先，且我方短句（<=24 字，信息密度高）先取；
 *   3. focusQuotes 里的引用句强制补齐——证据句不因采样缺席。
 * 结果按时间排序，去重（按对象引用）。
 */
export function sampleDayMessages(list, { perKey = 24, focusQuotes = [] } = {}) {
  const rows = [...(Array.isArray(list) ? list : [])]
    .filter((r) => r && r.text).sort((a, b) => Number(a.t) - Number(b.t));
  if (!rows.length) return [];

  const buckets = [[], [], [], []];
  for (const r of rows) buckets[bucketOf(r.t)].push(r);
  const active = buckets.filter((b) => b.length);
  const budget = Math.max(Number(perKey) || 24, active.length);
  let remain = budget - active.length;

  // 最大余数法：按比例分配剩余配额，保证总和正好等于 budget
  const alloc = active.map((b) => {
    const raw = (b.length / rows.length) * remain;
    return { b, q: Math.floor(raw), rem: raw - Math.floor(raw) };
  });
  let left = remain - alloc.reduce((s, x) => s + x.q, 0);
  alloc.sort((a, b) => b.rem - a.rem);
  for (let i = 0; i < left; i += 1) alloc[i % alloc.length].q += 1;

  const picked = [];
  for (const { b, q } of alloc) {
    const self = b.filter((r) => r.who === 'self');
    const other = b.filter((r) => r.who !== 'self');
    const selfQuota = Math.min(self.length, Math.ceil(q / 2));
    const otherQuota = Math.max(0, q - selfQuota);
    const short = self.filter((r) => String(r.text).length <= 24);
    const long = self.filter((r) => String(r.text).length > 24);
    const shortQuota = Math.min(short.length, Math.ceil(selfQuota * 0.6));
    picked.push(...evenPick(short, shortQuota));
    picked.push(...evenPick(long, selfQuota - shortQuota));
    picked.push(...evenPick(other, otherQuota));
  }

  // 定向补齐：日档里找到指定引用句就塞进素材，不管它在不在采样配额里
  for (const q of focusQuotes) {
    const nq = norm(q);
    if (!nq) continue;
    const hit = rows.find((r) => {
      const nr = norm(r.text);
      return nr.includes(nq) || (nq.length >= 4 && nq.includes(nr));
    });
    if (hit && !picked.includes(hit)) picked.push(hit);
  }

  return [...new Set(picked)].sort((a, b) => Number(a.t) - Number(b.t));
}
