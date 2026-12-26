#!/usr/bin/env node
// 注入体积审计 CLI（只读）。
//
// 用法：
//   node scripts/inject-audit.mjs                    # 读 state/bridge.log，全量报表
//   node scripts/inject-audit.mjs --tail=5000        # 只看最近 5000 行
//   node scripts/inject-audit.mjs --key=group:<group-id>
//   node scripts/inject-audit.mjs --json
//   node scripts/inject-audit.mjs --budget=12000     # 单轮注入预算（字），默认 12000
//
// 只读：不写 state、不动 config、不重启任何进程。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInjectionLines, roleCardStats, summarize, formatReport } from '../src/inject-audit-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, dflt) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

const logPath = path.join(ROOT, arg('log', 'state/bridge.log'));
const tailLines = Number(arg('tail', '0')) || 0;
const budget = Number(arg('budget', '12000')) || 12000;
const onlyKey = arg('key', '');
const asJson = hasFlag('json');

if (!fs.existsSync(logPath)) {
  console.error(`读不到日志：${logPath}`);
  process.exit(2);
}

let logText = fs.readFileSync(logPath, 'utf8');
if (tailLines > 0) {
  logText = logText.split(/\r?\n/).slice(-tailLines).join('\n');
}

const allRows = parseInjectionLines(logText);
const savedRows = parseInjectionLines(logText, { includeSaved: true }).filter((r) => r.saved);
const rows = onlyKey ? allRows.filter((r) => r.key === onlyKey) : allRows;
const saved = onlyKey ? savedRows.filter((r) => r.key === onlyKey) : savedRows;

const summary = summarize(rows);
const savedSum = saved.reduce((s, r) => s + r.chars, 0);

// 静态层：角色卡与家人格（不随会话变，但每轮都常驻）
const cards = {};
for (const [label, p] of [
  ['roles/小鲸鱼.md', path.join(ROOT, 'roles', '小鲸鱼.md')],
  ['~/.dsh persona.md', path.join(process.env.USERPROFILE ?? '', '.dsh', 'worlds', 'default', 'persona.md')],
  ['constitution.md', path.join(ROOT, 'constitution', 'constitution.md')],
]) {
  if (!fs.existsSync(p)) continue;
  const st = roleCardStats(fs.readFileSync(p, 'utf8'));
  cards[label] = {
    total: st.total,
    always: st.alwaysChars,
    onDemand: st.onDemandChars,
    sections: st.sections.map((s) => ({ heading: s.heading, chars: s.chars, onDemand: s.onDemand })),
  };
}

if (asJson) {
  console.log(
    JSON.stringify(
      { log: logPath, tailLines, onlyKey, budget, summary, savedChars: savedSum, savedCount: saved.length, cards },
      null,
      2
    )
  );
  process.exit(0);
}

console.log(formatReport(summary, { budget, title: `注入体积审计 · ${path.basename(logPath)}${onlyKey ? ` · ${onlyKey}` : ''}` }));
console.log('');
console.log(`节流省下 ${savedSum} 字（${saved.length} 次）—— 这是瘦身已经拿到的收益，不是注入量`);

console.log('');
console.log('静态常驻层（每轮都在，不随会话变）：');
for (const [label, c] of Object.entries(cards)) {
  console.log(`  ${label.padEnd(22)} 全文 ${String(c.total).padStart(6)}  常驻 ${String(c.always).padStart(6)}  按需 ${String(c.onDemand).padStart(6)}`);
}

const xj = cards['roles/小鲸鱼.md'];
if (xj) {
  console.log('');
  console.log('roles/小鲸鱼.md 分段（常驻 = 每轮都发；按需 = 命中触发词才发）：');
  for (const s of xj.sections) {
    console.log(`  ${s.onDemand ? '[按需]' : '[常驻]'} ${String(s.chars).padStart(5)} 字  ${s.heading.slice(0, 44)}`);
  }
}

const unk = summary.unknown;
if (unk) {
  console.log('');
  console.log(`⚠️ 有 ${unk.count} 行注入认不出来源（${unk.sum} 字）—— 审计盲区，先补 classify 再谈瘦身`);
}
