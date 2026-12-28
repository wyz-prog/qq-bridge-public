// bridge-islands-peel-2 —— 拓扑剥离出的 23 个函数（121 行）。
// 判据：自由变量全部可归属（全局/import/已搬函数/顶层常量），故搬走不改行为。
import path from 'node:path';
import fs from 'node:fs';
import { checkDiaryAttribution as checkDiaryQuotes } from './diary-attribution-check.js';
import { randInt, pad2, ofmGatewayPort, venueOf } from './bridge-pure-utils-misc.js';
import { qoderStateDirs } from './bridge-io-utils.js';
import { lingxiUidOf } from './bridge-pure-utils-more.js';
import { modelTierFailLog, tierThrottleStreak, initialPrompts, lastSendFailed } from './bridge-state.js';
import { log, logThrottled } from './bridge-log.js';
import { safeJoinLibrary } from './send-voice-lib.js';
import { resolveFaceToken } from './qq-face-lib.js';
import { getFaceTable } from './message-segments.js';
import { normalizeSpeakerIdsV2 as _normalizeSpeakerIdsV2, preSleepRemainingMs as _preSleepRemainingMs } from './social/social-wake-rules.js';
import { AFFINITY_HISTORY_FILE, MODEL_APPLIED_FILE, ROOT, STATE_DIR, allowed, canonicalV2Key, readJsonSafe } from './bridge-islands-core.js';

export function recordFollowUpShadow(record) {
    try {
      const file = path.join(STATE_DIR, 'followup-shadow.jsonl');
      try {
        if (fs.statSync(file).size > 4 * 1024 * 1024) fs.renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'));
      } catch {}
      fs.appendFileSync(file, JSON.stringify(record) + '\n');
    } catch { /* 影子日志写失败不能影响主流程 */ }
  }

export function recordAffinityChange(c) {
    try {
      const rec = { ...c };
      fs.appendFileSync(AFFINITY_HISTORY_FILE, JSON.stringify(rec) + '\n');
      const lines = fs.readFileSync(AFFINITY_HISTORY_FILE, 'utf8').split('\n').filter(Boolean);
      if (lines.length > 500) fs.writeFileSync(AFFINITY_HISTORY_FILE, lines.slice(-500).join('\n') + '\n');
    } catch {}
  }

export function modeAllowed(key, kind, id, cfg, mode) {
    if (mode === 'closed-agent') {
      // 封闭 agent 模式：仅 owner 私聊
      return key === `private:${String(cfg.ownerQQ ?? '')}`;
    }
    // chat / reserved / reserved2（仿真模式，暂同 chat 白名单）
    return allowed(kind, id, cfg);
  }

export function collectDiaryQuotes(diaryText, day) {
    try {
      const r = checkDiaryQuotes(diaryText, day);
      return [...(r.issues || []), ...(r.checked || []), ...(r.uncertain || [])]
        .map((x) => x.quote).filter(Boolean);
    } catch { return []; }
  }

export function noteOutboundAudit(key, hits) {    try {
      fs.appendFileSync(
        path.join(ROOT, 'state', 'outbound-audit.jsonl'),
        `${JSON.stringify({ at: Date.now(), key, hits: (hits ?? []).map((h) => `${h.kind}:${h.detail}`) })}\n`
      );
    } catch { /* 留痕失败不影响发送 */ }
  }

export function resolveReadDelayV2(sendCfg) {
    const s = sendCfg || {};
    const min = Math.max(0, Number(s.readDelayMinMs) || 0);
    const max = Math.max(min, Number(s.readDelayMaxMs) || 0);
    if (max <= 0) return 0;
    return randInt(min, max);
  }

export function readQoderJson(name) {
    try {
      const { home } = qoderStateDirs();
      const file = path.join(home, name);
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    } catch { return null; }
  }

export function lingxiDeviceId(cookie) {
    const uid = lingxiUidOf(cookie);
    if (!uid) return 'dsh-connect-lingxi-device';
    let h = 2166136261;
    for (let i = 0; i < uid.length; i++) { h ^= uid.charCodeAt(i); h = Math.imul(h, 16777619); }
    return `dsh-lx-${(h >>> 0).toString(36)}`;
  }

export function tierRecentFails(tier) {
    const now = Date.now();
    const arr = (modelTierFailLog.get(tier) || []).filter((t) => now - t < 3600_000);
    if (arr.length) modelTierFailLog.set(tier, arr);
    else modelTierFailLog.delete(tier);
    return arr.length;
  }

export const escalateWatchlist = async () => {
    try {
      const mod = await import('../scripts/watchlist.mjs');
      const r = await mod.escalateDueItems();
      if (r?.escalated?.length) log(`[watchlist] 到期项转入待跟进 ${r.escalated.length} 条`);
    } catch { /* 静默：台账坏了不能影响桥接 */ }
  };

export const collectWatchlist = async () => {
    try {
      const mod = await import('../scripts/watchlist.mjs');
      const r = mod.collectDueItems();
      if (r?.collected) log(`[watchlist] 采集快照 ${r.collected} 条${r.skipped ? `（跳过 ${r.skipped}）` : ''}`);
    } catch { /* 静默：采集坏了不能影响桥接 */ }
  };

export function voicePathInsideLibrary(vc, absPath) {
    const rel = path.relative(vc.dir, absPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    return safeJoinLibrary(vc.dir, rel);
  }

export function readAppliedBaseline(key) {
    if (!key) return null;
    const all = readJsonSafe(MODEL_APPLIED_FILE, {}) || {};
    const v = all[key];
    return v && v.provider && v.model ? v : null;
  }

export function stripUnknownFaceTags(text) {
    return String(text ?? '').replace(/\[\[face:([^\[\]]{1,40})\]\]/g, (whole, name) => (
      resolveFaceToken(getFaceTable(), name) ? whole : ''
    ));
  }

export function localClockText(ms) {
    const d = new Date(Number(ms));
    if (!Number.isFinite(d.getTime())) return '';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

export function clearThrottleStreak(tier) {
    if (tierThrottleStreak.delete(tier)) return true;
    return false;
  }

export function getInitialPrompt(key) {
    const canonical = canonicalV2Key(key);
    return canonical ? (initialPrompts.get(canonical) ?? null) : null;
  }

export function lastSendSucceeded(key) {
    return lastSendFailed.get(key) !== true;
  }

export function ofmGatewayV1Endpoint() {
    return `http://127.0.0.1:${ofmGatewayPort()}/v1/chat/completions`;
  }

export const kindOfKey = (k) => (venueOf(k).isGroup ? 'group' : 'private');

export const ceilingWarn = (msg) => logThrottled('kind-ceiling-miss', 6 * 3600_000, `[modelChain] ⚠️ ${msg}，群聊禁付费可能未生效（请检查 paidTiers / 链配置）`);

export function normalizeSpeakerIdsV2(value) { return _normalizeSpeakerIdsV2(value); }

export function preSleepRemainingMs(st, preSleepMs) { return _preSleepRemainingMs(st, preSleepMs); }
