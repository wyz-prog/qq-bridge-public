#!/usr/bin/env node
// tool-memory-digest.mjs —— 把她「用过什么工具、成没成」聚成她能读到的一段记忆。
//
// 为什么要有（2026-12-19 老大原话）：
//   「我们给它装的这些东西，相当于是它会用了，就相当于是它自己的技能。
//     人对自己的技能，会的技能肯定会有一定的记忆呀，是吧？」
// 现状是：每次工具调用只进控制台的活动流水（store.appendActivity），从不回流给她，
// 于是装好的手脚她用过也等于没学会，下次还要重新摸索。
//
// 做法：读 her/tool-log.jsonl（journal.js 每次 tool/result 落一行）→ 按工具聚合 →
// 覆写 her/capabilities.md 里 <!-- tool-memory:begin/end --> 之间那一段。
// 只动标记块，块外她手写的内容一个字都不碰。
//
// 用法：node scripts/tool-memory-digest.mjs [--days 7] [--dry]

import fs from 'node:fs';
import path from 'node:path';

const ARG = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = ARG.indexOf(name);
  return i >= 0 && ARG[i + 1] ? ARG[i + 1] : dflt;
};
const DAYS = Number(argOf('--days', 7));
const DRY = ARG.includes('--dry');

const HER_DIR = process.env.HER_DIR || 'D:/agent-data/her';
const LOG = path.join(HER_DIR, 'tool-log.jsonl');
const SHEET = path.join(HER_DIR, 'capabilities.md');
const BEGIN = '<!-- tool-memory:begin -->';
const END = '<!-- tool-memory:end -->';

const since = Date.now() - DAYS * 86400_000;

// --backfill：把已有的活动流水（worlds/default/activity/*.jsonl）补进 tool-log。
// 为什么要补：落账那行代码要等 DSH 重启才加载，而她已经用过的 desktop_*、相册、发送
// 都已经躺在活动流水里了。不补的话「我会这个」要等到明天才成立。
if (ARG.includes('--backfill')) {
  const ACT_DIR = process.env.ACT_DIR || 'D:/agent-data/.dsh/worlds/default/activity';
  const seen = new Set();
  const logLines = [];
  if (fs.existsSync(LOG)) {
    for (const line of fs.readFileSync(LOG, 'utf8').split('\n')) {
      const s = line.trim();
      if (!s) continue;
      logLines.push(s);
      try { const o = JSON.parse(s); if (o.id) seen.add(o.id); } catch { /* 坏行保留 */ }
    }
  }
  let added = 0;
  if (fs.existsSync(ACT_DIR)) {
    for (const f of fs.readdirSync(ACT_DIR).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))) {
      const day = Date.parse(`${f.slice(0, 10)}T00:00:00+08:00`);
      if (Number.isFinite(day) && day < since - 86400_000) continue;
      for (const line of fs.readFileSync(path.join(ACT_DIR, f), 'utf8').split('\n')) {
        const s = line.trim();
        if (!s) continue;
        try {
          const o = JSON.parse(s);
          const id = String(o.callId || '');
          if (!o.tool || (id && seen.has(id))) continue;
          if (id) seen.add(id);
          logLines.push(JSON.stringify({
            t: o.time, id, tool: o.tool,
            ok: o.status !== 'error',
            summary: String(o.summary || '').slice(0, 160),
          }));
          added += 1;
        } catch { /* 跳过坏行 */ }
      }
    }
  }
  if (!DRY) {
    fs.mkdirSync(HER_DIR, { recursive: true });
    fs.writeFileSync(LOG, `${logLines.join('\n')}\n`);
  }
  console.log(`[digest] backfill：从活动流水补进 ${added} 条${DRY ? '（干跑未写）' : ''}`);
}

const rows = [];
if (fs.existsSync(LOG)) {
  for (const line of fs.readFileSync(LOG, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const o = JSON.parse(s);
      const t = Date.parse(o.t);
      if (Number.isFinite(t) && t >= since) rows.push(o);
    } catch { /* 坏行跳过 */ }
  }
}

// 聚合：每个工具的总次数、成功/失败、最后一次失败的现场（供她判断「什么情况不好用」）
const byTool = new Map();
for (const r of rows) {
  const tool = String(r.tool || '').trim() || '(未命名)';
  const e = byTool.get(tool) ?? { tool, ok: 0, fail: 0, lastFail: '', lastAt: '' };
  if (r.ok) e.ok += 1;
  else {
    e.fail += 1;
    if (String(r.t).length >= (e.lastAt || '').length) {
      e.lastAt = String(r.t || '');
      e.lastFail = String(r.summary || '').slice(0, 80);
    }
  }
  byTool.set(tool, e);
}

const list = [...byTool.values()].sort((a, b) => (b.ok + b.fail) - (a.ok + a.fail));
const lines = [];
lines.push('## 六、我最近真的用过（自动生成，别手改这一块）');
lines.push('');
if (!list.length) {
  lines.push('- 这七天没有工具调用记录（要么没动手，要么记账没落上）。');
} else {
  lines.push(`近 ${DAYS} 天我用过 ${list.length} 种工具，按次数排：`);
  lines.push('');
  for (const e of list.slice(0, 12)) {
    const total = e.ok + e.fail;
    const rate = total ? Math.round((e.ok / total) * 100) : 0;
    let s = `- **${e.tool}**：用过 ${total} 次，成 ${e.ok} / 败 ${e.fail}（${rate}%）`;
    if (e.fail && e.lastFail) s += `；最近一次失败：${e.lastFail}`;
    lines.push(s);
  }
  lines.push('');
  lines.push('> 这些是我自己动过手的证据，不是听说的。下次要干同一件事，直接按上面的路数来；失败过的地方换条路。');
}
const block = `${BEGIN}\n${lines.join('\n')}\n${END}`;

let sheet = fs.existsSync(SHEET) ? fs.readFileSync(SHEET, 'utf8') : '# 我手上有什么（小吉）\n';
if (sheet.includes(BEGIN) && sheet.includes(END)) {
  const before = sheet.slice(0, sheet.indexOf(BEGIN));
  const after = sheet.slice(sheet.indexOf(END) + END.length);
  sheet = `${before}${block}${after}`;
} else {
  sheet = `${sheet.trimEnd()}\n\n${block}\n`;
}

if (DRY) {
  console.log(block);
  console.log(`\n[digest] 干跑：${rows.length} 条记录 / ${list.length} 种工具，未写文件`);
} else {
  fs.writeFileSync(SHEET, sheet);
  console.log(`[digest] ${rows.length} 条记录 / ${list.length} 种工具 → 已写入 ${SHEET}`);
}
