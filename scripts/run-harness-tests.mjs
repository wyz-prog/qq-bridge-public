// 跑「依赖 audit-bridge-harness 的测试」这一层，给出通过/失败/超时清单。
//
// 为什么单独一个 runner：这套测试一直是**手工逐个 node 跑**的，所以没有一个地方
// 汇总"这一层到底绿不绿"。2026-12-11 实测：harness 的注入自检长期抛错（30 个名字漏注入），
// 意味着 49 个脚本、整层测试**从来没跑通过**，但没人发现——因为没有汇总入口。
//
// 用法：
//   node scripts/run-harness-tests.mjs              跑全部
//   node scripts/run-harness-tests.mjs model quota   只跑名字含这些词的
//   node scripts/run-harness-tests.mjs --timeout=180 单个脚本超时秒数（默认 120）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const timeoutArg = args.find((a) => a.startsWith('--timeout='));
const timeout = (timeoutArg ? Number(timeoutArg.split('=')[1]) : 120) * 1000;
// 单个脚本的特殊时限：媒体归一化真的会去跑 ffmpeg 探测，实测 218s，用默认 120s 会被误判超时。
const TIMEOUT_OVERRIDE = { 'test-media-normalize.mjs': 300 * 1000 };
const filters = args.filter((a) => !a.startsWith('--'));

// 找出所有引用 harness 的脚本（排除 harness 自身与其自测）
const all = fs.readdirSync(path.join(ROOT, 'scripts'))
  .filter((f) => /^test-.*\.mjs$/.test(f))
  .filter((f) => fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8').includes('audit-bridge-harness'));
const targets = filters.length
  ? all.filter((f) => filters.some((k) => f.includes(k)))
  : all;

console.log(`跑 ${targets.length} 个脚本（单个超时 ${timeout / 1000}s）\n`);
const rows = [];
for (const f of targets) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join('scripts', f)], {
    cwd: ROOT, encoding: 'utf8', timeout: TIMEOUT_OVERRIDE[f] || timeout, maxBuffer: 32 * 1024 * 1024,
  });
  const ms = Date.now() - t0;
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const timedOut = r.error && r.error.code === 'ETIMEDOUT';
  const line = out.split('\n').reverse()
    .find((l) => /通过|passed|全部通过|✓.*失败|PASS|FAIL/.test(l)) || out.trim().split('\n').pop() || '';
  const status = timedOut ? 'TIMEOUT' : (r.status === 0 ? 'PASS' : 'FAIL');
  rows.push({ f, status, ms, line: line.trim().slice(0, 90) });
  console.log(`${status === 'PASS' ? '✓' : '✗'} ${f.padEnd(46)} ${String(Math.round(ms / 1000)).padStart(4)}s  ${status === 'PASS' ? '' : line.trim().slice(0, 70)}`);
}

const bad = rows.filter((r) => r.status !== 'PASS');
console.log(`\n合计 ${rows.length} 个：${rows.length - bad.length} 通过 / ${bad.length} 未通过`);
if (bad.length) {
  console.log('\n未通过清单：');
  bad.forEach((r) => console.log(`  ${r.status}  ${r.f}  ${r.line}`));
}
process.exit(bad.length ? 1 : 0);