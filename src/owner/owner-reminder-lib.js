/**
 * 有价值决断的主动提醒（事件驱动，零定时器）—— 2026-12-08
 *
 * ## 解决什么
 * 门闸（gateForOwner）管住「什么进主区」，但老大 PC 不常开、明令禁止定时任务，
 * 决断进了控制台他也可能忘。所以要把高价值决断**主动推到手机**（Bark）。
 * 定时器在关机时空过且不会补跑，所以全程事件驱动：写入那一刻就推，
 * 挂了几天没决在真实事件（控制台访问/进程启动）里顺带催，账本去重不轰炸。
 *
 * ## 社区做法（2026-12-08 查证，四源一致）
 * - DuDuClaw 通知治理：四级阶梯，L2 待确认 / L3 须处理；L3「等到早上有代价」照发。
 * - beatrax C8：确定性 ID（用户+类型+主体+事件实例），同事件算两次是 no-op；
 *   persistence 与 delivery 分离——账本写了就算数，送达失败不改账本。
 * - incident-management：fingerprint 去重，升级时(level 变)才强制重发。
 * - FSOA 通知模块：冷静期去重，防重复创建。
 *
 * ## 三条铁律
 * 1. 只推过门闸的决断（高风险/高收益），低收益/已判/过期一律不吵。
 * 2. 同一级别只推一次；升级 L2→L3 才算新事件再推。
 * 3. 推送失败只记日志不外溢——通知是 courtesy，不能拖垮写待办的主流程。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateForOwner, inferKind as _inferKind, DEFAULT_DECISION_TTL_DAYS as _DEFAULT_DECISION_TTL_DAYS } from './owner-todo-triage.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STATE_DIR = process.env.OWNER_REMINDER_DIR || path.join(ROOT, 'state');
export const LEDGER_FILE = path.join(STATE_DIR, 'owner-reminder-ledger.json');

export const LEVEL_L2 = 'L2';   // 待确认：决断刚进主区
export const LEVEL_L3 = 'L3';   // 须处理：挂了几天没决，催办
export const DEFAULT_ESCALATE_DAYS = 3;

/** 一条决断在该级别下的确定性身份：同一事件算两次是 no-op（beatrax fingerprint）。 */
export function fingerprintOf(item, { nowMs = Date.now() } = {}) {
  const level = levelOf(item, { nowMs });
  return `${String(item?.id || '')}#${level}`;
}

/** L2/L3 分级：aged 超过阈值且仍是开放决断 → L3 催办，否则 L2。 */
export function levelOf(item, { nowMs = Date.now(), escalateDays = DEFAULT_ESCALATE_DAYS } = {}) {
  const ageDays = (nowMs - (Number(item?.createdAt) || nowMs)) / 86400000;
  return ageDays >= escalateDays ? LEVEL_L3 : LEVEL_L2;
}

/**
 * 该不该推、推什么级别。纯函数：不改账本、不发网络。
 * 返回 { shouldPush, level, fingerprint, reason }。
 */
export function decideReminder(item, { nowMs = Date.now(), ledger = {}, escalateDays = DEFAULT_ESCALATE_DAYS } = {}) {
  const no = (reason) => ({ shouldPush: false, level: null, fingerprint: null, reason });
  if (!item || item.status !== 'open') return no('非开放项：不推');

  // 门闸是唯一准入：低收益/已判/过期/等结果 一律不吵（DuDuClaw L0/L1 不进提醒层）
  const gate = gateForOwner(item, nowMs);
  if (!gate.admit) return no('门闸挡出：' + gate.reason);

  const level = levelOf(item, { nowMs, escalateDays });
  const fp = `${String(item.id)}#${level}`;
  if (ledger && ledger[fp]) return no(`${level} 已推过：账本去重`);

  const ageDays = Math.max(0, Math.floor((nowMs - (Number(item.createdAt) || nowMs)) / 86400000));
  const reason = level === LEVEL_L3
    ? `须处理：高价值决断已挂 ${ageDays} 天未决，催办`
    : `待确认：高价值决断进主区（${gate.reason}）`;
  return { shouldPush: true, level, fingerprint: fp, reason };
}

/** 账本写入（幂等）：记下某 fingerprint 在某级别推过的时间。 */
export function applyLedger(ledger, fingerprint, level, atMs = Date.now()) {
  if (!ledger || !fingerprint) return ledger;
  ledger[fingerprint] = { level, at: atMs };
  return ledger;
}

/** 决定推送文案：标题短、正文带级别标记和理由，手机一眼能看懂。 */
export function buildBarkPayload({ title, body }, barkUrl) {
  const t = String(title || '要你定的事').slice(0, 80);
  const b = String(body || '').slice(0, 400);
  const base = String(barkUrl || '').replace(/\/+$/, '');
  const url = `${base}/${encodeURIComponent(t)}/${encodeURIComponent(b)}`;
  return { url, title: t, body: b };
}

/**
 * Bark 推送：persistence/delivery 分离——这里只管送达，不改账本。
 * 未配置 URL → 跳过；失败 → 返回 ok:false，绝不抛给主流程。
 */
export async function sendBark({ title, body }, { barkUrl = '', fetchImpl, timeoutMs = 4000 } = {}) {
  if (!barkUrl) return { ok: false, skipped: true, reason: '未配置 Bark 推送地址' };
  const { url } = buildBarkPayload({ title, body }, barkUrl);
  const fetcher = fetchImpl || globalThis.fetch;
  if (!fetcher) return { ok: false, skipped: true, reason: '环境无 fetch' };
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetcher(url, { signal: ctrl ? ctrl.signal : undefined });
    return { ok: !!res?.ok, skipped: false, status: res?.status };
  } catch (e) {
    return { ok: false, skipped: false, reason: String(e?.message || e) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 读账本：损坏/缺失退回空表（提醒账本不是账本，重建成本为零）。 */
export function readLedger() {
  try {
    const j = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'));
    return j && typeof j === 'object' && j.entries && typeof j.entries === 'object' ? j.entries : {};
  } catch {
    return {};
  }
}

/** 原子写账本，带上限防无限增长（只留最近 MAX 条）。 */
export function writeLedger(entries) {
  const MAX = 300;
  const keys = Object.keys(entries || {});
  const keep = keys.sort((a, b) => (entries[b]?.at || 0) - (entries[a]?.at || 0)).slice(0, MAX);
  const out = {};
  for (const k of keep) out[k] = entries[k];
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${LEDGER_FILE}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), entries: out }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, LEDGER_FILE);
  return out.length;
}
