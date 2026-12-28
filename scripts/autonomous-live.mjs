// 生产开闸 CLI：读 config.json 的 autonomous 总闸，在真实 root 上跑一次 A2Runner。
//   node scripts/autonomous-live.mjs            # 只读预检：报告总闸/审计基线，不写盘
//   node scripts/autonomous-live.mjs --once     # 真实开闸跑一次，落审计链 + 刷新投影
//   node scripts/autonomous-live.mjs --once --force-away   # 强制 AWAY（测试用，跳过真实 presence）
// 铁律：enabled 必须显式 true；关闸一律零写。审计链由 A2Runner 自己 append，CLI 不碰。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { A2Runner } from '../src/autonomous/autonomous-a2-exec-lib.js';
import { readAudit, verifyAudit, auditFilePath } from '../src/autonomous/autonomous-audit-lib.js';
import { buildView, writeView } from '../src/autonomous/autonomous-view-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 跑一次自主闭环。cfg 来自调用方（生产传 config.json），关闸零写。 */
export function runLiveOnce({ root, cfg = {}, presence, at = Date.now(), forceRest = false } = {}) {
  const runner = new A2Runner({ root, cfg });
  const result = runner.runOnce({ presence, at, forceRest });
  return {
    ...result,
    auditFile: auditFilePath(path.join(root, 'state')),
    rows: readAudit(path.join(root, 'state')),
    verify: verifyAudit(path.join(root, 'state'))
  };
}

function readProductionConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); }
  catch { return {}; }
}

function isMain() {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  const once = argv.includes('--once');
  const forceAway = argv.includes('--force-away');
  const cfg = readProductionConfig();
  const enabled = cfg?.autonomous?.enabled === true;
  const stateDir = path.join(ROOT, 'state');
  const auditFile = auditFilePath(stateDir);
  const before = verifyAudit(stateDir);
  let beforeLines = 0;
  try { beforeLines = fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).length; } catch { /* 0 */ }
  const line = (s = '') => process.stdout.write(`${s}\n`);

  line(`总闸: ${enabled ? '开（autonomous.enabled=true）' : '关'} ｜ 沙箱: ${cfg?.autonomous?.sandbox?.mode ?? '未配置'}`);
  line(`审计基线: ${beforeLines} 行 ｜ verifyAudit ${before.ok ? 'ok' : 'BROKEN'}`);

  if (!once) {
    line('预检模式：不写盘。要真实跑一次加 --once。');
    process.exitCode = 0;
  } else if (!enabled) {
    line('总闸未开，拒绝开闸跑。');
    process.exitCode = 2;
  } else {
    const presence = forceAway
      ? { state: 'AWAY', idleMs: 30 * 60000 }
      : { state: 'AWAY', idleMs: 30 * 60000 }; // 生产 CLI 显式 AWAY；真实 presence 由调度方注入
    const r = runLiveOnce({ root: ROOT, cfg, presence });
    // 刷新只读投影，让控制台/T9 看到真实数据（只写 view/，不碰审计）。
    try { writeView(stateDir, buildView(stateDir, cfg), cfg); } catch (e) { line(`投影刷新失败：${String(e?.message ?? e)}`); }
    let afterLines = 0;
    try { afterLines = fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).length; } catch { /* 0 */ }
    line(`决策: ${r.decision.tick ? 'TICK' : 'SKIP'} ｜ ${r.decision.reason}`);
    line(`执行: ${r.execution.outcome}${r.execution.target ? ` ｜ ${r.execution.target}` : ''}`);
    line(`归位: ${r.homecoming?.state ?? '未触发'}`);
    line(`审计: ${beforeLines}→${afterLines} 行 ｜ verifyAudit ${r.verify.ok ? 'ok' : 'BROKEN'}`);
    line(`事件序列: ${r.events.join(' → ')}`);
    line(`审计文件: ${r.auditFile}`);
    process.exitCode = r.verify.ok && afterLines > beforeLines ? 0 : 3;
  }
}
