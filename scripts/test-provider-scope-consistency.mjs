#!/usr/bin/env node
// 共享额度厂商口径一致性判据（2026-12-05）：
//   口径：同一厂商/账号共用一个频率、并发、积分池的，配置上必须按「一档」处理，
//         不能按模型拆成多个独立档去做决策（并发闸 / 付费档登记）。
// 规则：
//   A. QUOTA_SCOPE_TABLE 里 scope=account 的 provider（共享额度），
//      在 paidTiers 里最多只能有 1 个档——同池不该出现「有的算付费、有的算免费」。
//   B. 一个 provider 在 tierConcurrency 里登记了 >1 个档（按模型分档），
//      必须在 providerConcurrency 里有厂级总闸兜底，否则多档并发会叠加打满共享池。
//      （例外：scope=hybrid 的 modelscope 系列，官方就是单模型限额，按档拆是对的。）
//   C. raccoon 专项：它是 8 次/分钟厂商闸 + 共享积分池，三模型共用一个池，
//      必须有 providerConcurrency.raccoon 厂级闸，且 paidTiers 里 raccoon 档 ≤1。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const dsh = cfg.dsh || {};
const mcp = dsh.modelChainPolicy || {};
const tierConc = dsh.tierConcurrency || {};
const provConc = dsh.providerConcurrency || {};
const paidTiers = Array.isArray(mcp.paidTiers) ? mcp.paidTiers : [];

const polUrl = pathToFileURL(path.join(ROOT, 'src', 'quota-scope-policy.js')).href;
const { QUOTA_SCOPE_TABLE } = await import(polUrl);

const prov = (t) => String(t).split('/')[0];
const countByProv = (arr) => {
  const m = {};
  for (const t of arr) { const p = prov(t); m[p] = (m[p] || 0) + 1; }
  return m;
};

console.log('规则 A：共享额度（account）厂商在 paidTiers 里最多 1 档');
const paidByProv = countByProv(paidTiers);
for (const [p, scope] of Object.entries(QUOTA_SCOPE_TABLE)) {
  const n = paidByProv[p] || 0;
  if (String(scope.scope).toLowerCase() === 'account') {
    check(`${p} 付费档 ≤1（当前 ${n}）`, n <= 1, n > 1 ? `按模型拆了 ${n} 个付费档：${paidTiers.filter(t => prov(t) === p).join(', ')}` : '');
  }
}

console.log('规则 B：按模型拆多档的厂商必须有厂级并发闸（hybrid 除外）');
const tierByProv = countByProv(Object.keys(tierConc).filter(k => k !== '_note'));
for (const [p, n] of Object.entries(tierByProv)) {
  if (n <= 1) continue;
  const scope = QUOTA_SCOPE_TABLE[p];
  if (scope && String(scope.scope).toLowerCase() === 'hybrid') continue; // 魔搭：单模型限额，例外
  const hasProvCap = Object.prototype.hasOwnProperty.call(provConc, p);
  check(`${p} 拆了 ${n} 档 → 有厂级闸`, hasProvCap, hasProvCap ? '' : `tierConcurrency 有 ${n} 档，但 providerConcurrency 无 ${p} 总闸`);
}

console.log('规则 C：raccoon 共享池专项');
check('providerConcurrency.raccoon 存在（8次/分钟厂级闸）', Object.prototype.hasOwnProperty.call(provConc, 'raccoon'), '缺厂级总闸，三档并发叠加打满共享池');
check('paidTiers 里 raccoon 档 ≤1', (paidByProv.raccoon || 0) <= 1, `当前 ${paidByProv.raccoon || 0} 档：${paidTiers.filter(t => prov(t) === 'raccoon').join(', ')}`);

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
if (fail) process.exitCode = 1;
