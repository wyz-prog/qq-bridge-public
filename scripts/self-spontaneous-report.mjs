// C8 自发时段周报：把账本算成「值不值」的数，低于阈值只给建议，不自动改配置。
// 跑法：node scripts/self-spontaneous-report.mjs
// 口径见 docs/自我进化系统重构方案-20261206.md 附 F：
//   影子期看「会触发几次 / 为什么跳过」；真跑期看 later_used / delivered。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLedger, weeklyStats, resolveSpontaneousConfig } from '../src/self/self-spontaneous-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stateDir = path.join(ROOT, 'state');

let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { /* 配置坏了按默认 */ }

const c = resolveSpontaneousConfig(cfg);
const st = weeklyStats(stateDir, { cfg });
const rows = readLedger(stateDir, { limit: 1000 }).filter((r) => r && r.invalid !== true);
const last = rows[rows.length - 1];

function ts(v) {
  const n = Number(v);
  return n > 0 ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '—';
}

console.log(`\n自发时段周报（近 ${st.days} 天）`);
console.log(`模式：${c.enabled ? '真跑' : '影子（只记决策，不执行）'}`);
console.log(`账本：${rows.length} 行 ｜ 最后一条 ${last ? ts(last.at) : '—'}`);

console.log('\n影子采样');
console.log(`  会触发 ${st.shadowWouldRun} ｜ 跳过 ${st.shadowSkips}`);
const skipReasons = Object.entries(rows
  .filter((r) => r.delivery === 'shadow' && r.decision === 'SKIP')
  .reduce((m, r) => { const k = String(r.reason || ''); m[k] = (m[k] || 0) + 1; return m; }, {}))
  .sort((a, b) => b[1] - a[1]).slice(0, 4);
console.log(`  跳过原因：${skipReasons.length ? skipReasons.map(([k, n]) => `${k}×${n}`).join(' / ') : '无'}`);

console.log('\n真跑账（影子行不计分母）');
console.log(`  交付 ${st.delivered} ｜ 后来被用 ${st.laterUsed} ｜ 命中率 ${(st.hitRate * 100).toFixed(1)}%`);

console.log('\n建议');
if (!c.enabled) {
  const enough = st.shadowWouldRun >= 4;
  console.log(enough
    ? '  影子样本已够 4 次触发：可以评估转真跑（改 config.self.spontaneous.enabled=true 后重启调度器）。'
    : `  影子只攒到 ${st.shadowWouldRun} 次触发（<4），再跑几天；先别开真跑，否则阈值没有依据。`);
} else if (st.delivered === 0) {
  console.log('  已开真跑但还没交付过：先确认调度器在跑、presence 判定是 AWAY。');
} else if (st.hitRate < 0.1) {
  console.log('  命中率 <10%：建议关闸（self.spontaneous.enabled=false），产物基本没被用上。');
} else if (st.hitRate < 0.2) {
  console.log('  命中率 10%~20%：建议日预算降到 1 次，再观察一周。');
} else {
  console.log(`  命中率 ≥20%：保持当前预算（每日 ${c.dailyMax} 次）。`);
}
console.log('');
