#!/usr/bin/env node
/**
 * origin-dist 单测（2026-12-14 深夜）：钉三件事——
 *   ① 今日写入漏传 origin 会被点出来（不是静默通过）；
 *   ② 老条目未标注不算"漏传"（否则永远红）；
 *   ③ 攒够 30 条且今日无漏 → ready。
 * 造临时 state 目录跑真脚本，不读生产库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
};

const script = path.resolve('scripts', 'origin-dist.mjs');
const mk = (dir, items) => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ items }), 'utf8');
};
const run = (dir) => {
  const r = spawnSync(process.execPath, [script, '--json', `--state=${dir}`], { encoding: 'utf8' });
  return { code: r.status, json: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
};

const now = Date.now();
const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
const inDay = Math.max(dayStart.getTime() + 3600000, Date.parse('2026-12-14T16:10:00+08:00'));
const yesterday = dayStart.getTime() - 3600000;

// 场景 A：今日 2 条（1 带 origin、1 漏传）+ 昨日 1 条未标注
const dA = path.resolve('tmp', `origin-dist-a-${now}`);
mk(dA, [
  { id: 'a1', createdAt: inDay, origin: { kind: 'group', ref: 'ffffffff' } },
  { id: 'a2', createdAt: inDay },
  { id: 'a3', createdAt: yesterday }
]);
const A = run(dA);
ok('今日漏传被点出', A.json && A.json.today.missing === 1, JSON.stringify(A.json && A.json.today));
ok('老条目未标注不算漏传', A.json && A.json.today.added === 2 && A.json.dist.none === 2, JSON.stringify(A.json && A.json.dist));
ok('未达标时 ready=false 且指出漏传', A.json && A.json.ready === false && /漏传/.test(A.json.verdict), A.json && A.json.verdict);

// 场景 B：累计 30 条带来源、今日全带
const dB = path.resolve('tmp', `origin-dist-b-${now}`);
mk(dB, Array.from({ length: 30 }, (_, i) => ({ id: `b${i}`, createdAt: inDay, origin: { kind: i % 3 === 0 ? 'user' : 'group', ref: 'eeeeeeee' } })));
const B = run(dB);
ok('30 条带来源 → ready', B.json && B.json.ready === true && B.json.tagged === 30, JSON.stringify(B.json && { ready: B.json.ready, tagged: B.json.tagged }));
ok('分布三类分开统计', B.json && B.json.dist.user === 10 && B.json.dist.group === 20, JSON.stringify(B.json && B.json.dist));

// 场景 C（2026-12-23）：时间戳被降级改写的老条目（createdAtUnknown）今天不该算漏传
const dC = path.resolve('tmp', `origin-dist-c-${now}`);
mk(dC, [
  { id: 'c1', createdAt: inDay, origin: { kind: 'user', ref: 'dddddddd' } },
  { id: 'c2', createdAt: inDay, createdAtUnknown: true, demotedAt: inDay }
]);
const C = run(dC);
ok('createdAtUnknown 不计漏传、单独计数', C.json && C.json.today.missing === 0 && C.json.today.added === 1 && C.json.today.rewritten === 1,
  JSON.stringify(C.json && C.json.today));

fs.rmSync(dA, { recursive: true, force: true });
fs.rmSync(dB, { recursive: true, force: true });
fs.rmSync(dC, { recursive: true, force: true });
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
