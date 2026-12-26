#!/usr/bin/env node
/**
 * probe-compact-live.mjs —— 主动发一次 /compact，端到端验证压缩管线到底通不通
 *
 * 为什么需要它（2026-12-26）：
 *   压缩修了好几轮，"压过没有"一直只能靠等 —— 等上下文自然涨到触发点。
 *   但现场数据说明这条路等不到：桥接的换本子阈值 = DSH 触发点 × 1.05，
 *   实际日志是「上下文 115K 已越过 DSH 触发点 98K（阈值 103K）」→ 本子先被换掉，
 *   新会话上下文从零开始，永远到不了 200K/249K 的压缩点。
 *   所以必须手动点一次火：发 /compact（DSH 的手动压缩命令，绕过阈值判据），
 *   看 worlds/default/compactions.jsonl 是否落行、checkpoints 目录是否出现。
 *
 * 不可逆性提示：压缩会改写会话历史（旧对话被摘要替换，只保留尾部原文）。
 *   所以脚本默认只打印计划，加 --yes 才真发。
 *
 * 用法：
 *   node scripts/probe-compact-live.mjs                    # 只体检 + 打印计划（不发）
 *   node scripts/probe-compact-live.mjs --session <id>     # 指定会话（默认家会话）
 *   node scripts/probe-compact-live.mjs --yes --wait 150   # 真发 /compact 并等结果
 *
 * 退出码：0 = 观察到压缩（账本增长或 checkpoint 落地）；1 = 发了但没压成；2 = 参数/连接问题。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeApiClient, unwrap } from '../src/dsh/dsh-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// DSH 家目录默认就是这台机的位置，但允许用 DSH_HOME 覆盖（换机/迁移后不用改代码）。
const DSH_HOME = process.env.DSH_HOME || 'D:/agent-data/.dsh';
const LEDGER = path.join(DSH_HOME, 'worlds', 'default', 'compactions.jsonl');
const CHECKPOINTS = path.join(DSH_HOME, 'storages', 'checkpoints');
const OUT = path.join(ROOT, 'state', 'compaction-probe-live.json');
const DEFAULT_HOME_SESSION = 'session-4d1ec5a6-fc01-4130-b537-6b51d260487d';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const optOf = (n, d = '') => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};

const sessionId = optOf('--session', DEFAULT_HOME_SESSION);
const waitSec = Number(optOf('--wait', '150')) || 150;
const doIt = flag('--yes');

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const dsh = cfg.dsh ?? {};
const api = new NodeApiClient(dsh.baseUrl, undefined, {
  token: dsh.authToken,
  tokenExplicit: dsh.authTokenExplicit === true,
  header: dsh.authHeader,
  prefix: dsh.authPrefix,
  allowRemote: dsh.allowRemote === true,
});

const lineCount = (p) => { try { return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
const dirExists = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const dirHas = (p) => { try { return fs.readdirSync(p).length; } catch { return 0; } };

const before = {
  takenAt: new Date().toISOString(),
  sessionId,
  ledgerLines: lineCount(LEDGER),
  ledgerMtime: (() => { try { return fs.statSync(LEDGER).mtime.toISOString(); } catch { return null; } })(),
  checkpointsExists: dirExists(CHECKPOINTS),
  checkpointsFiles: dirHas(CHECKPOINTS),
};

console.log(`[probe] 会话 ${sessionId}`);
console.log(`[probe] 压缩账本 ${LEDGER} → ${before.ledgerLines} 行（mtime ${before.ledgerMtime ?? '?'}）`);
console.log(`[probe] checkpoints 目录 ${CHECKPOINTS} → ${before.checkpointsExists ? `存在，${before.checkpointsFiles} 个文件` : '不存在'}`);

if (!doIt) {
  console.log('\n[probe] 只体检，不发命令。要真发：加 --yes');
  console.log(`[probe] 将发送的内容：/compact（mode=queue）到会话 ${sessionId}`);
  console.log('[probe] 注意：压缩不可逆 —— 旧对话会被摘要替换，只保留尾部原文。');
  try {
    fs.writeFileSync(OUT, JSON.stringify({ ...before, sent: false }, null, 2));
  } catch { /* 落盘失败不影响 */ }
  process.exit(0);
}

let accepted = null;
let sendError = '';
try {
  accepted = unwrap(await api.sessions.prompt({
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: '/compact' }],
  }), 'session.prompt');
} catch (e) {
  sendError = String(e?.message || e);
}
if (sendError) {
  console.error(`[probe] 发命令失败：${sendError}`);
  try { fs.writeFileSync(OUT, JSON.stringify({ ...before, sent: true, sendError }, null, 2)); } catch { /* ignore */ }
  process.exit(2);
}
console.log(`[probe] 已发送 /compact（accepted=${JSON.stringify(accepted).slice(0, 120)}），等 ${waitSec}s 看结果…`);

const deadline = Date.now() + waitSec * 1000;
let grew = false;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 5000));
  const now = lineCount(LEDGER);
  const cps = dirHas(CHECKPOINTS);
  if (now > before.ledgerLines || (!before.checkpointsExists && cps > 0)) { grew = true; break; }
}

const after = {
  takenAt: new Date().toISOString(),
  sessionId,
  sent: true,
  waitSec,
  ledgerLines: lineCount(LEDGER),
  ledgerGrew: lineCount(LEDGER) - before.ledgerLines,
  checkpointsExists: dirExists(CHECKPOINTS),
  checkpointsFiles: dirHas(CHECKPOINTS),
  observed: grew,
  lastLedgerLine: (() => {
    try {
      const all = fs.readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean);
      return all.length ? all[all.length - 1].slice(0, 400) : null;
    } catch { return null; }
  })(),
};
try { fs.writeFileSync(OUT, JSON.stringify({ before, after }, null, 2)); } catch { /* ignore */ }

console.log(`[probe] 账本 ${before.ledgerLines} → ${after.ledgerLines} 行（+${after.ledgerGrew}）`);
console.log(`[probe] checkpoints：${after.checkpointsExists ? `存在，${after.checkpointsFiles} 个文件` : '仍不存在'}`);
if (after.lastLedgerLine) console.log(`[probe] 末行：${after.lastLedgerLine}`);
if (grew) {
  console.log('[probe] ✓ 压缩真的跑了一次');
  process.exit(0);
}
console.log('[probe] ✗ 等完没看到压缩落地');
process.exit(1);
