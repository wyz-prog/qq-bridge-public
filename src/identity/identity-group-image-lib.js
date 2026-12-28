/**
 * 群主动发图的冷却闸（2026-12-26）—— 身份票能进群，但图比字显眼。
 *
 * 由来：#111 实测时发现身份票（`identityTargetAllowed`）正则本来就认 `group|private`，
 * 也就是说「她在群里没人叫的时候主动甩一张图」这条链路技术上一直是通的，只是没人给闸。
 * 而社区口径（QQ 官方主动推送要群主开权限 + 单群 20 qpm；dsn-whale-chat、dsh-onebot-qq
 * 这类同类插件群聊主动默认关）一致认为：群里的主动动作要两道东西——**显式授权位** 和 **冷却**。
 *
 * 所以这里只补这两道，不改白名单、不改身份票本身：
 *   1. **群主授权位**：`cfg.identity.groupImage.groups` 里显式列出这个群，才算「群主允许她主动发图」；
 *      不列就是不许，和 QQ 官方「群主要单独打开主动推送」同一个意思。
 *   2. **每群冷却**：`cooldownMs`（默认 10 分钟）内同一群只放一张，防刷屏、防她被一条指令连发。
 *
 * 三条边界（改之前先读）：
 *   - 只对「非本群令牌」生效：拿本群令牌发图 = 该群唤醒后的被动回复，不算主动，不受此闸。
 *   - 账本 append-only、坏了当空账：闸是礼貌闸，安全边界仍是白名单 + 模式准入。
 *   - 放行即记账（与 identity 配额同口径）：宁可多发一次失败白扣冷却，也不给「连点重试」留缝。
 */
import fs from 'node:fs';
import path from 'node:path';

export const GROUP_IMAGE_FILE = 'identity-group-image-log.jsonl';

export const DEFAULT_GROUP_IMAGE = Object.freeze({
  enabled: false,
  cooldownMs: 10 * 60 * 1000,
  groups: []
});

const MINUTE_MS = 60 * 1000;
const _MAX_LINES = 2000;
const KEEP_LINES = 1000;

export function groupImagePath(stateDir) {
  return path.join(stateDir, GROUP_IMAGE_FILE);
}

/** 归一化配置：enabled 只认 true；cooldownMs 低于 1 分钟按 1 分钟（别把闸调成没有）。 */
export function normalizeGroupImage(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const cd = Number(src.cooldownMs);
  return {
    enabled: src.enabled === true,
    cooldownMs: Number.isFinite(cd) && cd > 0 ? Math.max(MINUTE_MS, cd) : DEFAULT_GROUP_IMAGE.cooldownMs,
    groups: Array.isArray(src.groups)
      ? src.groups.map((g) => Number(g)).filter((g) => Number.isFinite(g) && g > 0)
      : []
  };
}

/** 只读窗口内的记账（超过 cooldown 的旧行没必要留）。 */
export function readGroupImageEntries(file, now = Date.now(), cooldownMs = DEFAULT_GROUP_IMAGE.cooldownMs) {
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
    if (t < now - cooldownMs || t > now + 5 * MINUTE_MS) continue; // 窗外与时钟回拨的脏行都丢
    out.push({ t, key });
  }
  return out;
}

/**
 * 只看不记：这一张群图现在能不能发。
 * @returns {{allowed:boolean, record:boolean, reason:string, retryAfterSec:number, groups:number[]}}
 * record 由本函数自己算（allowed && !tokenIsLocal）：调用方只照它记账，别在外面再拼一遍判据——
 * 拼两遍迟早有一处忘改（本模块上线当天就踩过同型的漏登记）。
 */
export function groupImageStatus({ entries = [], key, now = Date.now(), cfg = {}, tokenIsLocal = false } = {}) {
  const c = normalizeGroupImage(cfg);
  const k = String(key ?? '').trim();
  const m = /^group:(\d+)$/.exec(k);
  const groups = c.groups;
  // 本群令牌 = 被这个群叫起来之后发的，属被动回复，主动闸不管。
  if (tokenIsLocal) return { allowed: true, record: false, reason: '', retryAfterSec: 0, groups };
  if (!m) return { allowed: false, record: false, reason: 'not-group', retryAfterSec: 0, groups };
  if (!c.enabled) return { allowed: false, record: false, reason: 'disabled', retryAfterSec: 0, groups };
  const id = Number(m[1]);
  if (!groups.includes(id)) return { allowed: false, record: false, reason: 'not-authorized', retryAfterSec: 0, groups };
  const last = entries.filter((e) => e.key === k).reduce((mx, e) => Math.max(mx, e.t), 0);
  if (last && now - last < c.cooldownMs) {
    return { allowed: false, record: false, reason: 'cooldown', retryAfterSec: Math.max(1, Math.ceil((last + c.cooldownMs - now) / 1000)), groups, cooldownMs: c.cooldownMs };
  }
  return { allowed: true, record: true, reason: '', retryAfterSec: 0, groups };
}

/** 记账：只在真的放行之后调。写失败不抛——闸是礼貌闸，不能因为磁盘问题把她的嘴堵死。 */
export function appendGroupImageEntry(file, key, now = Date.now()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      const st = fs.statSync(file);
      if (st.size > 128 * 1024) {
        const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
        fs.writeFileSync(file, `${lines.slice(-KEEP_LINES).join('\n')}\n`, 'utf8');
      }
    } catch { /* 文件还没建，直接 append */ }
    fs.appendFileSync(file, `${JSON.stringify({ t: now, key: String(key) })}\n`, 'utf8');
  } catch { /* 记账失败不影响这次发送 */ }
}

/** 给人/给模型看的一句话，带「下一步怎么走」，别说「失败了」就完。 */
export function describeGroupImage(status) {
  if (status.reason === 'disabled') return '她主动往群里发图这个能力现在是关的（config.identity.groupImage.enabled=false）。要开：把该群号加进 groupImage.groups 并把 enabled 设 true，然后重启桥接。';
  if (status.reason === 'not-authorized') return `这个群不在「允许她主动发图」的名单里（当前白名单群：${status.groups.join('、') || '空'}）。要开就先把这个群号加进 config.identity.groupImage.groups——这一步等于群主授权。`;
  if (status.reason === 'cooldown') {
    const cdMin = Math.max(1, Math.round((status.cooldownMs || DEFAULT_GROUP_IMAGE.cooldownMs) / 60000));
    return `这个群刚发过图，${Math.ceil(status.retryAfterSec / 60)} 分钟后才能再主动发一张（每群每 ${cdMin} 分钟 1 张）。被按住的是这一张，别当成已发，也别连点重试。`;
  }
  if (status.reason === 'not-group') return '主动发图闸只判群聊；私聊发图不受这条限制。';
  return '';
}
