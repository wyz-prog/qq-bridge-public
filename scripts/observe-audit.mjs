#!/usr/bin/env node
// 只读诊断：observe 层到底该不该提升 / 该不该归档
// 判据落在这条经验"换个场景还能不能用"上，而不是它写得多漂亮。
// 用法：node scripts/observe-audit.mjs [--state=<dir>] [--show=5]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const argOf = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.split('=').slice(1).join('=') : d;
};
const stateDir = path.resolve(argOf('state', path.join(ROOT, 'state')));
const show = Number(argOf('show', 5));

// 可复用的硬信号：命令、路径、端点、工具名、文件扩展名
const CMD = /(?:^|\s)(?:node|git|npm|pwsh|powershell|cd|robocopy|tasklist|schtasks|curl)\s/i;
const P = /[/\\][\w.\-\u4e00-\u9fa5]+\.(?:js|mjs|cjs|json|jsonl|md|bat|ps1|db|txt|log|yml|yaml)/i;
const EP = /\/api\/[\w/.\-:]+/i;
const TOOL = /(?:kb_search|kb_write|tech-recall|graph-lookup|memory-upkeep|wal-maintain|task-lease|verify\.mjs|mirror-push)/;

function signals(t) {
  const hits = [];
  if (CMD.test(t)) hits.push('cmd');
  if (P.test(t)) hits.push('path');
  if (EP.test(t)) hits.push('endpoint');
  if (TOOL.test(t)) hits.push('tool');
  return hits;
}

const file = path.join(stateDir, 'experience', 'policy.json');
if (!fs.existsSync(file)) { console.log('[observe-audit] 没有 policy.json，跳过'); process.exit(0); }
const policy = JSON.parse(fs.readFileSync(file, 'utf8'));
const items = policy.items || [];

const obs = items.filter((x) => x.layer === 'observe');
const buckets = { liftable: [], oneOff: [], ambiguous: [] };
for (const it of obs) {
  const text = `${it.scene || ''} ${it.action || ''} ${it.evidence || ''}`;
  const sig = signals(text);
  // 一句话能不能变成"下次照着做"：有关键标识（命令/路径/端点/工具）且不是纯自述
  if (sig.length >= 1 && (it.action || '').length <= 120) buckets.liftable.push({ it, sig });
  else if (sig.length === 0 && (it.action || '').length <= 60) buckets.oneOff.push({ it, sig });
  else buckets.ambiguous.push({ it, sig });
}

const pct = (n) => `${Math.round((n / Math.max(1, obs.length)) * 100)}%`;
console.log(`[observe-audit] observe ${obs.length} 条 / 全池 ${items.length} 条`);
console.log(`  可提升（带命令·路径·端点·工具名，动作≤120字） ${buckets.liftable.length} 条 ${pct(buckets.liftable.length)}`);
console.log(`  一次性话术（无硬标识，动作≤60字）           ${buckets.oneOff.length} 条 ${pct(buckets.oneOff.length)}`);
console.log(`  说不清（长句/半硬标识）                       ${buckets.ambiguous.length} 条 ${pct(buckets.ambiguous.length)}`);
for (const [name, list] of Object.entries(buckets)) {
  if (!list.length) continue;
  console.log(`  —— ${name} 前 ${Math.min(show, list.length)} 条 ——`);
  for (const { it, sig } of list.slice(0, show)) {
    const head = (it.scene || '').slice(0, 34).replace(/\s+/g, ' ');
    console.log(`    ${it.id} [${sig.join(',') || '-'}] hit=${it.hitCount || 0} ${head}`);
  }
}
const strategy = items.filter((x) => x.layer === 'strategy').length;
const cand = items.filter((x) => x.layer === 'candidate').length;
console.log(`[observe-audit] 分层：strategy ${strategy} / candidate ${cand} / observe ${obs.length}（提升线：同族≥3 且相似≥0.35）`);
console.log('[observe-audit] 只读，不写盘。');

// 见 ADR-0054：observe 层是社交话术的暂存区，不是「提升失败」——先取证再谈调阈值
