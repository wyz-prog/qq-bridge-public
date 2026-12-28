// 统一出口检查（2026-12-06）：外发之前最后一道**代码闸**，模型绕不过去。
//
// 为什么要有这一层：
//   老大明确「别把人做成工具」——发布/评论/私信/上传不再用事前审批卡她，
//   但外发必须留技术保险：内容检查、审计、短撤回窗口、急停开关。
//   这些都写在代码里，不靠提示词叮嘱。
//
// 复用优先（不另造一套）：
//   · 凭据/密钥、本机路径、老大信息、第三方手机号/身份证/银行卡/邮箱/内网地址
//     → src/outbound/outbound-guard.js 的 sanitizeOutbound + buildOutboundOptions（已有回归 test-outbound-pii.mjs）
//   · 残余敏感特征 → src/sensitive.js 的 SENSITIVE_RE / softenLocalPaths
//   · 急停 → src/autonomous-kill-lib.js 的 createKillSwitch（已有冻结标志与审计）
//   · 审计摘要口径 → outbound-guard.js 的 describeHits
//   · 仓库扫描规则（scripts/privacy-scan.mjs / privacy-rules.example.json）已核对，
//     运行时的路径/令牌/凭据形态与 outbound-guard 同源，不重复引入 CLI。
//
// 本文件只补四个缺口：
//   ① 聊天记录原文（整段对话导出）；
//   ② 含隐私的截图（没有 OCR 文本就核验不了，直接拦；有 OCR 就按文本规则扫）；
//   ③ 详细住址（省市区 + 路街号 / 小区楼栋室）；
//   ④ 账号类身份信息（QQ/微信/学号/工号等关键词锚定的账号）。
//
// 边界：这里只做**内容**判定。发不发得出去仍由 cfg.autonomous.egress / 平台能力决定；
// 本模块不打开任何外发通道，只保证「要发的东西」先过一遍。

import fs from 'node:fs';
import { readJsonl } from './shared-utils.js';
import { atomicWriteTextSync } from './atomic-write-sync.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { sanitizeOutbound, buildOutboundOptions, describeHits } from './outbound/outbound-guard.js';
import { SENSITIVE_RE, looksLikeLocalPath } from './sensitive.js';
import { createKillSwitch } from './autonomous/autonomous-kill-lib.js';

export const EGRESS_DEFAULTS = Object.freeze({
  enabled: true,
  // 平台支持撤回时的短窗口。QQ 默认 2 分钟；这里只记账，不替平台发撤回请求。
  recallWindowMs: 120000,
  auditKeep: 5000,
  recallKeep: 1000,
  transcript: Object.freeze({
    // 至少这么多行"说话人：内容"、这么多不同说话人，才判成聊天记录原文。
    // 阈值刻意保守：普通的一句「UP 主说：注意安全」不该被当成导出记录。
    minLines: 3,
    minSpeakers: 3,
    minChars: 60,
    headerOnly: true
  }),
  redactAddress: true,
  redactAccount: true,
  requireImageScan: true
});

export function resolveEgressConfig(cfg = {}) {
  const c = (cfg && cfg.egress) || {};
  const t = c.transcript || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return Math.min(max, Math.max(min, n));
  };
  return {
    enabled: c.enabled !== false,
    recallWindowMs: num(c.recallWindowMs, EGRESS_DEFAULTS.recallWindowMs, 1000, 3600000),
    auditKeep: num(c.auditKeep, EGRESS_DEFAULTS.auditKeep, 100, 100000),
    recallKeep: num(c.recallKeep, EGRESS_DEFAULTS.recallKeep, 50, 20000),
    transcript: {
      minLines: num(t.minLines, EGRESS_DEFAULTS.transcript.minLines, 2, 50),
      minSpeakers: num(t.minSpeakers, EGRESS_DEFAULTS.transcript.minSpeakers, 2, 20),
      minChars: num(t.minChars, EGRESS_DEFAULTS.transcript.minChars, 20, 5000),
      headerOnly: t.headerOnly !== false
    },
    redactAddress: c.redactAddress !== false,
    redactAccount: c.redactAccount !== false,
    requireImageScan: c.requireImageScan !== false
  };
}

export function egressPaths(stateDir) {
  const dir = path.join(stateDir, 'egress');
  return {
    dir,
    audit: path.join(dir, 'audit.jsonl'),
    recall: path.join(dir, 'recall.jsonl')
  };
}


function appendBounded(file, row, keep) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  if (lines.length > keep) {
    atomicWriteTextSync(file, `${lines.slice(-keep).join('\n')}\n`);
  }
}

// ── ① 聊天记录原文 ─────────────────────────────────────────────────────────
// 只认三种形态：明显的导出标题、JSON 消息数组、多人多行对话。
// 普通聊天里「他说：……」这种单行不算——那是转述，不是整段记录。
const TRANSCRIPT_HEADER_RE = /^\s*(?:-{3,}\s*)?(?:聊天记录|聊天原文|消息记录|对话记录|转发记录|聊天截图文字)(?:\s*-{3,})?\s*$/m;
const TRANSCRIPT_JSON_RE = /^\s*\[\s*\{[\s\S]{0,800}"(?:role|sender|from|name|nickname)"\s*:[\s\S]{0,800}"(?:content|message|text)"\s*:/;
const LABEL_STOP = new Set([
  '注意', '问题', '答案', '提示', '方法', '步骤', '例如', '比如', '总结', '原因', '结果',
  '时间', '地点', '人物', '标题', '备注', '说明', '建议', '重点', '结论', '内容'
]);

export function detectChatTranscript(text, { cfg = {} } = {}) {
  const c = resolveEgressConfig(cfg);
  const s = String(text ?? '');
  if (!s.trim()) return { hit: false };
  if (TRANSCRIPT_HEADER_RE.test(s)) return { hit: true, reason: 'header' };
  const head = s.slice(0, 1200);
  if (TRANSCRIPT_JSON_RE.test(head)) return { hit: true, reason: 'json' };

  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const speakers = new Set();
  let matched = 0;
  let stamped = false;
  for (const line of lines) {
    const m = line.match(/^(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*)?([^\s:：]{1,16})\s*[：:]\s*\S/);
    if (!m) continue;
    matched++;
    if (m[1]) stamped = true;
    if (!LABEL_STOP.has(m[2])) speakers.add(m[2]);
  }
  const needSpeakers = stamped ? Math.max(2, c.transcript.minSpeakers - 1) : c.transcript.minSpeakers;
  const needChars = stamped ? Math.floor(c.transcript.minChars * 0.75) : c.transcript.minChars;
  if (matched >= c.transcript.minLines && speakers.size >= needSpeakers && s.length >= needChars) {
    return { hit: true, reason: `dialogue:${speakers.size}` };
  }
  return { hit: false };
}

// ── ② 详细住址 ─────────────────────────────────────────────────────────────
// 只抓「省市区 + 路街号」和「小区 + 楼栋室」两类。只说到城市/区县不算——
// 那是正常聊天，扩到那一步会把「我在长沙」也打掉。
const ADDRESS_RE = new RegExp(
  [
    String.raw`[\u4e00-\u9fa5]{2,10}(?:区|县|旗)[\u4e00-\u9fa5]{2,20}(?:路|街|道|巷|弄|大道)[\d一二三四五六七八九十百千]{1,6}(?:号|弄)`,
    String.raw`[\u4e00-\u9fa5]{2,12}(?:小区|花园|公寓|大厦|宿舍|校区|家园)[\u4e00-\u9fa5\d]{0,12}(?:\d{1,4}栋|\d{1,4}号楼|\d{1,3}单元|\d{3,4}室)`
  ].join('|'),
  'g'
);

export function redactAddress(text) {
  const s = String(text ?? '');
  if (!s) return { text: s, count: 0 };
  let count = 0;
  const out = s.replace(ADDRESS_RE, () => { count++; return '[地址]'; });
  return { text: out, count };
}

// ── ③ 账号类身份信息 ───────────────────────────────────────────────────────
// 必须有关键词锚定（QQ/微信/学号/工号/账号…），避免把普通数字当账号。
const ACCOUNT_RE = /((?:QQ|qq|微信|WeChat|wechat|微信号|账号|帐号|学号|工号|会员号|ID号|id号)\s*(?:号|是|为|[:：=])?\s*)([A-Za-z0-9_\-]{5,24})/g;

export function redactAccount(text) {
  const s = String(text ?? '');
  if (!s) return { text: s, count: 0 };
  let count = 0;
  const out = s.replace(ACCOUNT_RE, (whole, lead) => {
    count++;
    return `${lead}***`;
  });
  return { text: out, count };
}

// ── ④ 文本总检查 ───────────────────────────────────────────────────────────
/**
 * 扫一段出站文本。能改的就改（路径/凭据/PII/地址/账号），改不掉的才拦。
 * @returns {{ok:boolean, blocked:boolean, reason:string, text:string, changed:boolean, hits:{kind:string,detail:string}[]}}
 */
export function scanEgressText(raw, { cfg = {} } = {}) {
  const c = resolveEgressConfig(cfg);
  const original = String(raw ?? '');
  const base = sanitizeOutbound(original, buildOutboundOptions(cfg));
  let text = base.text;
  const hits = (base.hits || []).slice();
  let blocked = base.blocked === true;
  let reason = blocked ? 'residual-sensitive' : '';

  if (!blocked) {
    const tr = detectChatTranscript(text, { cfg });
    if (tr.hit) {
      blocked = true;
      reason = 'chat-transcript';
      hits.push({ kind: '聊天记录原文', detail: tr.reason });
    }
  }

  if (!blocked && c.redactAddress) {
    const addr = redactAddress(text);
    if (addr.count) {
      text = addr.text;
      hits.push({ kind: '地址', detail: '已替换' });
    }
  }
  if (!blocked && c.redactAccount) {
    const acc = redactAccount(text);
    if (acc.count) {
      text = acc.text;
      hits.push({ kind: '账号信息', detail: '已打码' });
    }
  }

  if (!blocked) {
    // 兜底：所有替换做完后仍命中启发式敏感特征，就不发。
    const forCheck = text.split('***').join('。');
    SENSITIVE_RE.lastIndex = 0;
    const residual = SENSITIVE_RE.test(forCheck) || looksLikeLocalPath(forCheck);
    SENSITIVE_RE.lastIndex = 0;
    if (residual) {
      blocked = true;
      reason = 'residual-sensitive';
      hits.push({ kind: '残余敏感特征', detail: '净化后仍命中' });
    }
  }

  return {
    ok: !blocked,
    blocked,
    reason,
    text: blocked ? '' : text,
    changed: !blocked && text !== original,
    hits
  };
}

// ── ⑤ 附件：截图 / 文件 ────────────────────────────────────────────────────
// 图片无法像文本一样局部打码，所以策略是「核验不了就不发」：
//   · 必须带 OCR 文本（上游转写/识别后的文字）；
//   · OCR 文本按文本规则扫，命中隐私或需要打码 → 整张拦。
// 文件只看文件名是否带路径/凭据。
export function scanEgressAttachments(attachments, { cfg = {} } = {}) {
  const c = resolveEgressConfig(cfg);
  const list = Array.isArray(attachments) ? attachments : [];
  const hits = [];
  let blocked = false;
  let reason = '';
  const results = [];

  for (const a of list) {
    const kind = String(a?.kind || 'file');
    if (kind === 'image') {
      if (!c.requireImageScan) {
        results.push({ kind, source: a?.source || 'unknown', verdict: 'allow' });
        continue;
      }
      const ocr = String(a?.ocrText ?? '').trim();
      if (!ocr) {
        blocked = true;
        reason = reason || '图片缺少 OCR 文本（截图/图片不能局部打码）';
        hits.push({ kind: '截图', detail: '未提供 OCR 文本，无法核验' });
        results.push({ kind, source: a?.source || 'unknown', verdict: 'block' });
        continue;
      }
      const r = scanEgressText(ocr, { cfg });
      // 图片上不能局部打码：只要 OCR 需要改写或拦截，就整张不发。
      if (r.blocked || r.changed) {
        blocked = true;
        reason = reason || '图片 OCR 含隐私（图片不能局部打码）';
        hits.push({ kind: '截图', detail: r.blocked ? `OCR 命中：${r.reason}` : 'OCR 含需打码信息' });
        results.push({ kind, source: a?.source || 'unknown', verdict: 'block' });
      } else {
        results.push({ kind, source: a?.source || 'unknown', verdict: 'allow' });
      }
      continue;
    }

    if (kind === 'file') {
      const name = String(a?.name ?? '');
      const r = sanitizeOutbound(name, buildOutboundOptions(cfg));
      if (r.blocked || r.changed) {
        blocked = true;
        reason = reason || '文件名含隐私/路径';
        hits.push({ kind: '文件名', detail: describeHits(r.hits) || '含隐私' });
        results.push({ kind, verdict: 'block' });
      } else {
        results.push({ kind, verdict: 'allow' });
      }
      continue;
    }

    // 语音/视频内容识别不在本模块伪装；先审计，交给各自通道的转写层。
    results.push({ kind, verdict: 'audit-only' });
  }

  return { blocked, hits, results, reason };
}

// ── ⑥ 审计：谁、目标、内容摘要、时间 ───────────────────────────────────────
function summaryOf(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > 100 ? `${s.slice(0, 100)}…` : s;
}

function hashOf(text) {
  return crypto.createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 12);
}

export function writeEgressAudit(stateDir, row, { cfg = {} } = {}) {
  const c = resolveEgressConfig(cfg);
  const p = egressPaths(stateDir);
  const safe = {
    at: Number(row?.at) || Date.now(),
    who: String(row?.who ?? 'unknown'),
    target: String(row?.target ?? ''),
    channel: String(row?.channel ?? ''),
    action: String(row?.action ?? ''),
    verdict: ['allow', 'redact', 'block'].includes(row?.verdict) ? row.verdict : 'allow',
    reason: String(row?.reason ?? ''),
    hits: Array.isArray(row?.hits) ? row.hits.slice(0, 20) : [],
    summary: summaryOf(row?.summary),
    hash: String(row?.hash ?? ''),
    charsIn: Number(row?.charsIn) || 0,
    charsOut: Number(row?.charsOut) || 0,
    attachments: Array.isArray(row?.attachments) ? row.attachments.slice(0, 20) : []
  };
  appendBounded(p.audit, safe, c.auditKeep);
  return safe;
}

export function readEgressAudit(stateDir, { limit = 100 } = {}) {
  const rows = readJsonl(egressPaths(stateDir).audit);
  return rows.slice(-Math.max(1, Number(limit) || 100));
}

// ── ⑦ 主入口 ───────────────────────────────────────────────────────────────
/**
 * 外发前统一检查。**先过这里，再交给平台发送。**
 *
 * @param {string} stateDir
 * @param {object} p
 * @param {string} p.text          出站正文
 * @param {object[]} [p.attachments] 图片/文件等，图片必须带 ocrText
 * @param {string} [p.who]         谁在发（审计用）
 * @param {string} [p.target]      发给谁（QQ号/群号，审计用）
 * @param {string} [p.channel]     qq / console / …
 * @param {string} [p.action]      send_message / publish / comment / dm / upload
 * @param {object} [p.cfg]
 * @param {number} [p.at]
 * @param {object} [p.kill]        可注入已有 kill switch；不传就按 cfg 新建
 * @returns {{ok:boolean, blocked:boolean, verdict:'allow'|'redact'|'block', reason?:string, text:string, changed?:boolean, hits:object[], audit:object, recallWindowMs:number}}
 */
export function guardEgress(stateDir, {
  text = '', attachments = [], who = 'unknown', target = '', channel = '', action = '',
  cfg = {}, at = Date.now(), kill = null
} = {}) {
  const c = resolveEgressConfig(cfg);
  const original = String(text ?? '');

  if (!c.enabled) {
    const audit = writeEgressAudit(stateDir, {
      at, who, target, channel, action, verdict: 'allow', reason: 'guard-disabled',
      hits: [{ kind: '出口检查', detail: '已关闭' }],
      summary: '', hash: hashOf(original), charsIn: original.length, charsOut: original.length,
      attachments: Array.isArray(attachments) ? attachments.map((a) => ({ kind: a?.kind || 'file', verdict: 'unchecked' })) : []
    }, { cfg });
    return { ok: true, blocked: false, verdict: 'allow', text: original, changed: false, hits: [], audit, recallWindowMs: c.recallWindowMs };
  }

  const ks = kill ?? createKillSwitch(cfg, { stateDir });
  if (ks && typeof ks.isFrozen === 'function' && ks.isFrozen()) {
    const hits = [{ kind: '急停', detail: 'kill-switch' }];
    const audit = writeEgressAudit(stateDir, {
      at, who, target, channel, action, verdict: 'block', reason: 'kill-switch',
      hits, summary: '', hash: hashOf(original), charsIn: original.length, charsOut: 0,
      attachments: []
    }, { cfg });
    return { ok: false, blocked: true, verdict: 'block', reason: 'kill-switch', text: '', changed: false, hits, audit, recallWindowMs: c.recallWindowMs };
  }

  const textResult = scanEgressText(original, { cfg });
  const attResult = scanEgressAttachments(attachments, { cfg });
  const hits = [...textResult.hits, ...attResult.hits];
  const blocked = textResult.blocked || attResult.blocked;
  const reason = textResult.blocked ? textResult.reason : (attResult.blocked ? (attResult.reason || 'attachment-privacy') : '');
  const verdict = blocked ? 'block' : (hits.length ? 'redact' : 'allow');
  const outText = blocked ? '' : textResult.text;

  const audit = writeEgressAudit(stateDir, {
    at, who, target, channel, action, verdict, reason,
    hits,
    // 拦截时不落原文；放行/改写时落**已净化**的摘要。
    summary: blocked ? '' : outText,
    hash: hashOf(original),
    charsIn: original.length,
    charsOut: outText.length,
    attachments: attResult.results
  }, { cfg });

  if (blocked) {
    return { ok: false, blocked: true, verdict, reason, text: '', changed: false, hits, audit, recallWindowMs: c.recallWindowMs };
  }
  return {
    ok: true, blocked: false, verdict,
    text: outText, changed: textResult.changed,
    hits, audit, recallWindowMs: c.recallWindowMs
  };
}

// ── ⑧ 短撤回窗口（平台支持才用） ───────────────────────────────────────────
export function openRecallWindow(stateDir, { messageId, target = '', channel = '', at = Date.now(), windowMs } = {}, { cfg = {} } = {}) {
  const c = resolveEgressConfig(cfg);
  const id = String(messageId ?? '').trim();
  if (!id) return { ok: false, reason: 'no-message-id' };
  const ms = Math.min(3600000, Math.max(1000, Number(windowMs) || c.recallWindowMs));
  const row = { messageId: id, target: String(target), channel: String(channel), at: Number(at), until: Number(at) + ms, recalledAt: null };
  appendBounded(egressPaths(stateDir).recall, row, c.recallKeep);
  return { ok: true, messageId: id, until: row.until, windowMs: ms };
}

export function recallStatus(stateDir, { messageId, at = Date.now() } = {}) {
  const id = String(messageId ?? '').trim();
  const rows = readJsonl(egressPaths(stateDir).recall);
  const row = [...rows].reverse().find((r) => r.messageId === id);
  if (!row) return { found: false, canRecall: false, reason: 'not-found' };
  if (row.recalledAt) return { found: true, canRecall: false, reason: 'already-recalled', row };
  if (Number(at) > Number(row.until)) return { found: true, canRecall: false, reason: 'window-expired', row };
  return { found: true, canRecall: true, until: row.until, row };
}

/** 找这个会话里最近一条还在撤回窗口内的消息；用户说「撤回」时用。 */
export function latestRecallable(stateDir, { target = '', channel = '', at = Date.now() } = {}) {
  const rows = readJsonl(egressPaths(stateDir).recall);
  const row = [...rows].reverse().find((r) => (
    (!target || String(r.target ?? '') === String(target))
    && (!channel || String(r.channel ?? '') === String(channel))
    && !r.recalledAt
    && Number(at) <= Number(r.until)
  ));
  return row ? { found: true, ...row } : { found: false };
}

function markRecalled(stateDir, messageId, at, { cfg = {} } = {}) {
  const p = egressPaths(stateDir);
  const c = resolveEgressConfig(cfg);
  const rows = readJsonl(p.recall);
  let changed = false;
  for (const r of rows) {
    if (r.messageId === String(messageId) && !r.recalledAt) { r.recalledAt = Number(at); changed = true; }
  }
  if (changed) {
    atomicWriteTextSync(p.recall, `${rows.slice(-c.recallKeep).map((r) => JSON.stringify(r)).join('\n')}\n`);
  }
  return changed;
}

/** 撤回动作交给平台；本函数只判窗口并记账。 */
export async function takeBack(stateDir, { messageId, at = Date.now(), unsend } = {}, { cfg = {} } = {}) {
  const st = recallStatus(stateDir, { messageId, at });
  if (!st.canRecall) return { ok: false, reason: st.reason, row: st.row };
  if (typeof unsend !== 'function') return { ok: false, reason: 'no-unsend' };
  try {
    await unsend(String(messageId));
    markRecalled(stateDir, messageId, at, { cfg });
    return { ok: true, messageId: String(messageId) };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 200) };
  }
}

// ── ⑨ 急停 ─────────────────────────────────────────────────────────────────
export function egressKillSwitch(stateDir, cfg = {}) {
  return createKillSwitch(cfg, { stateDir });
}

export function freezeEgress(stateDir, { cfg = {}, at = Date.now() } = {}) {
  return egressKillSwitch(stateDir, cfg).freeze({ at, stateDir });
}

export function unfreezeEgress(stateDir, { cfg = {}, at = Date.now() } = {}) {
  return egressKillSwitch(stateDir, cfg).unfreeze({ at, stateDir });
}
