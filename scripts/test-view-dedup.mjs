#!/usr/bin/env node
/**
 * test-view-dedup.mjs — 控制台投影去重判据（2026-12-06）
 *
 * 现场：控制台「它的一天」时间线与「他记住了什么」卡墙里出现重复条目。
 * 根因：buildMemoryWall 把 insight/seed/persona/episode 四类来源直接 push，
 * 同一段话从两个源进来就重复；buildTimeline/buildDecisionReasons 也没有去重。
 * 投影是只读视图，去重必须在生成层（root fix），不能只手改 JSON 文件。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(ROOT, 'src', 'autonomous', 'autonomous-view-lib.js');
const STATE = path.join(ROOT, 'state');

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`); }
};

const lib = await import(pathToFileURL(LIB).href).catch((e) => { console.log('  IMPORT FAIL:', e.message); return {}; });
const norm = (s) => String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
const dups = (arr) => {
  const c = new Map();
  for (const x of arr) c.set(x, (c.get(x) || 0) + 1);
  return [...c.values()].filter((v) => v > 1).reduce((a, b) => a + b - 1, 0);
};

console.log('— 1. 真实数据：记忆卡墙无重复 —');
const wall = typeof lib.buildMemoryWall === 'function' ? lib.buildMemoryWall(STATE) : [];
ok(wall.length > 0, '能读到真实记忆墙', `n=${wall.length}`);
ok(dups(wall.map((x) => norm(x.text))) === 0,
  '同一段话不重复出现在卡墙', `n=${wall.length} dup=${dups(wall.map((x) => norm(x.text)))}`);

console.log('— 2. 构造跨源重复（insight + seed 同一句）—');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'view-dedup-'));
fs.mkdirSync(path.join(tmp, 'sleep'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'offline-rollup'), { recursive: true });
const SAME = '被惦记的30分钟，我想认真花掉，不催不装客气。';
fs.writeFileSync(path.join(tmp, 'sleep', 'learned-context.json'), JSON.stringify({
  insights: [{ id: 'i1', text: SAME, at: '2026-12-05T10:00:00Z', evidence: 'insight-ev', history: [{ reason: 'r1', at: 'x' }] }],
}));
fs.writeFileSync(path.join(tmp, 'offline-rollup', 'seeds.json'), JSON.stringify({
  seeds: [{ text: SAME, at: '2026-12-05T11:00:00Z', source: 'seed' }],
}));
const wall2 = typeof lib.buildMemoryWall === 'function' ? lib.buildMemoryWall(tmp) : [];
const sameHits = wall2.filter((x) => norm(x.text) === norm(SAME));
ok(sameHits.length === 1, '跨源同一句只保留一张卡', `hits=${sameHits.length}`);
ok(sameHits.length === 1 && Array.isArray(sameHits[0].history) && sameHits[0].history.length >= 1,
  '去重保留信息更全的那条（history/evidence 不丢）', JSON.stringify(sameHits[0] || {}).slice(0, 240));

console.log('— 3. 时间线投影无重复 —');
const audit = [
  { seq: 1, ts: '2026-12-05T10:00:00Z', event: 'DECIDE', module: 'm', detail: { reason: '同一句理由', target: 'x' } },
  { seq: 2, ts: '2026-12-05T10:01:00Z', event: 'DECIDE', module: 'm', detail: { reason: '同一句理由', target: 'x' } },
  { seq: 3, ts: '2026-12-05T10:02:00Z', event: 'EXECUTE', module: 'm', detail: { state: 'ok' } },
];
const tl = typeof lib.buildTimeline === 'function' ? lib.buildTimeline(audit) : [];
ok(tl.length === 2, '重复事件只留一条', `n=${tl.length}`);
const reasons = typeof lib.buildDecisionReasons === 'function' ? lib.buildDecisionReasons(audit) : [];
ok(reasons.length === 1, '重复原因只留一条', `n=${reasons.length}`);

console.log('— 4. 现有投影文件已清理 —');
for (const name of ['memory-cards', 'memory', 'timeline', 'reasons']) {
  const p = path.join(STATE, 'view', `${name}.json`);
  if (!fs.existsSync(p)) { ok(false, `${name}.json 存在`, p); continue; }
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  const items = Array.isArray(d.items) ? d.items : [];
  const key = (x) => {
    if (name.startsWith('memory')) return norm(x.text);
    if (name === 'timeline') return [x.event, x.module, norm(x.reason), x.target, x.state, x.ts].join('|');
    if (name === 'reasons') return [x.seq, norm(x.reason), x.tier].join('|');
    return norm(x.text ?? x.reason ?? JSON.stringify(x));
  };
  ok(dups(items.map(key)) === 0,
    `${name}.json 无重复条目`, `n=${items.length} dup=${dups(items.map(key))}`);
}

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
