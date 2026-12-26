#!/usr/bin/env node
/**
 * audit-anchor-migrate.mjs — 给存量审计链补 HMAC 锚点（一次性/幂等）。
 *
 * 背景：audit.jsonl 在启用 HMAC 锚点之前已经写了 N 行，这些行只有哈希链没有 anchor。
 * 启用密钥后 verifyAudit(stateDir) 会把"缺 anchor"判成 ANCHOR_篡改。
 * 本脚本在**不改 hash / prev_hash / seq** 的前提下，按现有 hash 逐行补 anchor，
 * 链本身不动，锚点可复算。补之前先备份，补完立刻用同一密钥全量 verify。
 *
 * 用法：
 *   node scripts/audit-anchor-migrate.mjs            # 迁移 state/audit.jsonl
 *   node scripts/audit-anchor-migrate.mjs --dry      # 只报告要补多少行
 *   node scripts/audit-anchor-migrate.mjs --state=<dir>
 *   node scripts/audit-anchor-migrate.mjs --key=<key>   # 仅演练；生产用外部密钥文件
 * 退出码：0 成功/无需迁移 / 1 链损坏或迁移后校验失败 / 2 用法/密钥缺失
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { auditFilePath, auditKeyFile, readAudit, verifyAudit } from '../src/autonomous/autonomous-audit-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const dry = argv.includes('--dry');
const stateDir = arg('state') ? path.resolve(arg('state')) : path.join(ROOT, 'state');
const keyFromArg = arg('key');
const keyFile = auditKeyFile();
let key = keyFromArg || process.env.DSH_AUDIT_HMAC_KEY || '';
if (!key) {
  try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch { /* missing */ }
}
if (!key) {
  console.error(`✗ 没有密钥：${keyFile} 不存在，也没有 --key / DSH_AUDIT_HMAC_KEY`);
  process.exit(2);
}

const f = auditFilePath(stateDir);
if (!fs.existsSync(f)) {
  console.log(`无需迁移：${f} 不存在`);
  process.exit(0);
}

const before = verifyAudit(stateDir, { hmacKey: null });
if (!before.ok) {
  console.error(`✗ 原链已损坏（${before.reason}@${before.brokenAt}），先修链再补锚点`);
  process.exit(1);
}

const rows = readAudit(stateDir);
const anchorOf = (hash) => crypto.createHmac('sha256', String(key)).update(hash).digest('hex');
let need = 0;
for (const r of rows) {
  if (!r || r._bad) continue;
  if (r.anchor !== anchorOf(r.hash)) need += 1;
}
console.log(`链完整 ${rows.length} 行，需要补/修锚点 ${need} 行；密钥文件：${keyFromArg ? '（--key 覆盖）' : keyFile}`);
if (!need) {
  const v = verifyAudit(stateDir);
  console.log(`✓ 已全部带锚点，verifyAudit=${v.ok ? 'ok' : 'BROKEN'}`);
  process.exit(v.ok ? 0 : 1);
}
if (dry) {
  console.log('dry-run：未写盘');
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = `${f}.bak-anchor-${stamp}`;
fs.copyFileSync(f, backup);
console.log(`已备份：${backup}`);

const out = rows.map((r) => {
  if (!r || r._bad) return JSON.stringify(r);
  r.anchor = anchorOf(r.hash);
  return JSON.stringify(r);
}).join('\n') + '\n';
const tmp = `${f}.tmp-${process.pid}`;
fs.writeFileSync(tmp, out, 'utf8');
fs.renameSync(tmp, f);

const after = verifyAudit(stateDir);
console.log(`迁移后 verifyAudit：${after.ok ? 'ok' : 'BROKEN'}（${after.lines} 行）`);
process.exit(after.ok ? 0 : 1);
