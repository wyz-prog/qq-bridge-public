// 不可篡改审计：哈希链 + HMAC 外部锚点 + 只追加 + 尾行读 + 大小轮转。
// 每行 hash = sha256(prev_hash + '|' + 稳定序列化(除 hash/anchor 外字段))。
// 若提供 hmacKey（opts.hmacKey / DSH_AUDIT_HMAC_KEY / 外部密钥文件），额外写 anchor = HMAC-SHA256(key, hash)。
// 哈希链只能防"改写不重算"，HMAC 锚点防"整体重算"（攻击者无 key 无法重算 anchor）。
// P1 修复：AT5 外部锚点、AT8 尾行读 O(1) + maxBytes 轮转。
// 2026-12-06：密钥默认放**仓库外**的用户目录（~/.qq-bridge-secrets/audit-hmac.key），
// 不写进 config.json / 进程参数；DSH_AUDIT_HMAC_KEY_FILE 可改路径。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const AUDIT_GENESIS = 'GENESIS';
const DEFAULT_MAX_AUDIT_BYTES = 8 * 1024 * 1024;
const TAIL_BLOCK = 64 * 1024;

export function auditFilePath(stateDir) {
  return path.join(stateDir, 'audit.jsonl');
}

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    // undefined 值必须剔除：JSON.stringify(undefined) 没有输出，拼进行里会变成
    // 裸的 "undefined" → 整行非法 JSON，readAudit 读不回来（2026-12-06 实测）。
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  const out = JSON.stringify(v);
  return out === undefined ? 'null' : out;
}

function hashOf(prevHash, entry) {
  const { hash, anchor, ...rest } = entry;
  return crypto.createHash('sha256').update(`${prevHash}|${stable(rest)}`).digest('hex');
}

/** 外部密钥文件路径：默认在用户目录下，刻意放在仓库外（进程外持有）。 */
export function auditKeyFile() {
  return process.env.DSH_AUDIT_HMAC_KEY_FILE
    || path.join(os.homedir(), '.qq-bridge-secrets', 'audit-hmac.key');
}

function readKeyFile() {
  try {
    const t = fs.readFileSync(auditKeyFile(), 'utf8').trim();
    return t || null;
  } catch { return null; }
}

function resolveKey(opts = {}) {
  // 显式传 hmacKey（含 null）优先：测试用 { hmacKey:null } 表示"这轮不校验锚点"，
  // 不能被默认密钥文件悄悄覆盖。
  if (Object.prototype.hasOwnProperty.call(opts, 'hmacKey')) {
    return opts.hmacKey ? String(opts.hmacKey) : null;
  }
  if (process.env.DSH_AUDIT_HMAC_KEY) return process.env.DSH_AUDIT_HMAC_KEY;
  return readKeyFile();
}

function anchorOf(key, hash) {
  if (!key) return null;
  return crypto.createHmac('sha256', String(key)).update(hash).digest('hex');
}

// AT8：只读文件尾部一个块取最后一行，避免 readAudit 全表 parse 的 O(n²)。
function readLastRow(stateDir) {
  const f = auditFilePath(stateDir);
  if (!fs.existsSync(f)) return null;
  let size;
  try { size = fs.statSync(f).size; } catch { return null; }
  if (!size) return null;
  let fd;
  try {
    fd = fs.openSync(f, 'r');
    const bufSize = Math.min(size, TAIL_BLOCK);
    const buf = Buffer.alloc(bufSize);
    const n = fs.readSync(fd, buf, 0, bufSize, size - bufSize);
    const lines = buf.subarray(0, n).toString('utf8').split('\n').filter(Boolean);
    if (!lines.length) return null;
    try { return JSON.parse(lines[lines.length - 1]); } catch { return null; }
  } catch { return null; }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
}

// AT8：超过 maxAuditBytes 时把当前文件归档为 audit.jsonl.<时间戳>，新链从 GENESIS 重启。
function rotateIfNeeded(stateDir, maxBytes, at) {
  const f = auditFilePath(stateDir);
  if (!fs.existsSync(f)) return;
  let size;
  try { size = fs.statSync(f).size; } catch { return; }
  if (size <= maxBytes) return;
  const stamp = new Date(at).toISOString().replace(/[:.]/g, '-');
  try { fs.renameSync(f, `${f}.${stamp}`); } catch { /* 归档失败则继续追加，不阻断审计 */ }
}

export function appendAudit(stateDir, entry, opts = {}) {
  const at = opts.at ?? Date.now();
  const maxBytes = Number.isFinite(opts.maxAuditBytes) && opts.maxAuditBytes > 0
    ? opts.maxAuditBytes : DEFAULT_MAX_AUDIT_BYTES;
  fs.mkdirSync(stateDir, { recursive: true });
  rotateIfNeeded(stateDir, maxBytes, at);
  const prev = readLastRow(stateDir);
  const row = {
    seq: prev && Number.isInteger(prev.seq) ? prev.seq + 1 : 0,
    ts: new Date(at).toISOString(),
    actor: opts.actor ?? 'autonomous-agent',
    module: String(entry.module ?? 'unknown'),
    event: String(entry.event ?? 'UNKNOWN'),
    detail: entry.detail ?? {},
    prev_hash: prev && typeof prev.hash === 'string' ? prev.hash : AUDIT_GENESIS
  };
  row.hash = hashOf(row.prev_hash, row);
  const key = resolveKey(opts);
  const anchor = anchorOf(key, row.hash);
  if (anchor) row.anchor = anchor;
  fs.appendFileSync(auditFilePath(stateDir), `${stable(row)}\n`);
  return row;
}

export function readAudit(stateDir) {
  const f = auditFilePath(stateDir);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return { _bad: true, _raw: line }; }
  });
}

export function verifyAudit(stateDir, opts = {}) {
  const rows = readAudit(stateDir);
  if (!rows.length) return { ok: true, lines: 0 };
  const key = resolveKey(opts);
  let prev = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r._bad) return { ok: false, lines: rows.length, brokenAt: i, reason: 'HASH_损坏' };
    if (r.seq !== i) return { ok: false, lines: rows.length, brokenAt: i, reason: 'SEQ_不连续' };
    const expectedPrev = prev ? prev.hash : AUDIT_GENESIS;
    if (r.prev_hash !== expectedPrev) return { ok: false, lines: rows.length, brokenAt: i, reason: 'HASH_链断裂' };
    if (r.hash !== hashOf(r.prev_hash, r)) return { ok: false, lines: rows.length, brokenAt: i, reason: 'HASH_篡改' };
    if (key && r.anchor !== anchorOf(key, r.hash)) {
      return { ok: false, lines: rows.length, brokenAt: i, reason: 'ANCHOR_篡改' };
    }
    prev = r;
  }
  return { ok: true, lines: rows.length };
}
