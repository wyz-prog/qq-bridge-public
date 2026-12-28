#!/usr/bin/env node
// 每日全量体检（2026-12-28 加）。
//
// 为什么在本机跑：engine 仓的 Actions 从 12-24 起每个 run 都是 6~9 秒失败，
// annotation 原文是「recent account payments have failed / spending limit needs
// to be increased」——私仓账单付不出，本机没有国际卡，远端 CI 现阶段跑不起来
// （详见 .github/workflows/verify.yml 顶部）。而「CI 从不自动跑」是真缺口，
// 补法不是硬加 schedule 造垃圾 run，而是让本机当 runner：不花额度。
//
// 为什么只报变化：当前有 6 个已知必过红。每天把同一批红原样再念一遍，两天
// 人就当背景噪音了。这里跟上一份快照比对，只有「新增红 / 转绿」值得说一声。
//
// 用法：node scripts/daily-verify.mjs
// 退出码：0 = 无新增红；1 = 有新增红；2 = verify 自己跑挂了或输出解析不了。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE = path.join(ROOT, 'state');
const CUR = path.join(STATE, 'verify-daily.json');
const LOG = path.join(STATE, 'verify-daily.log');
const ALERT = path.join(STATE, 'verify-daily-alert.txt');

function parseJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('找不到 JSON 块（输出被截断？）');
  return JSON.parse(text.slice(start, end + 1));
}

function runVerify() {
  return new Promise((resolve, reject) => {
    const out = [];
    let err = '';
    // 额外参数透传给 verify（例如 --only=readiness 做秒级自检，别等 20 分钟）。
    const passthrough = process.argv.slice(2).filter((a) => a.startsWith('--only=') || a === '--fast');
    const child = spawn(process.execPath, ['scripts/verify.mjs', '--json', '--keep-going', ...passthrough], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => {
      err += b.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: err }));
  });
}

fs.mkdirSync(STATE, { recursive: true });
const prev = fs.existsSync(CUR) ? JSON.parse(fs.readFileSync(CUR, 'utf8')) : null;

const { code, stdout, stderr } = await runVerify();
let report;
try {
  report = parseJson(stdout);
} catch (e) {
  fs.appendFileSync(LOG, `[${new Date().toISOString()}] 解析失败：${e.message}\n${stderr.slice(0, 2000)}\n`);
  process.exit(2);
}

const prevMap = new Map((prev?.results || []).map((r) => [r.id, r]));
const red = (r) => !r.ok && !r.skip;
const newRed = report.results.filter((r) => red(r) && prev && prevMap.get(r.id)?.ok !== false);
const turnedGreen = report.results.filter((r) => r.ok && prevMap.get(r.id)?.ok === false);
const stillRed = report.results.filter((r) => red(r) && prevMap.get(r.id)?.ok === false);

// 上一份快照就是 CUR 自己：进循环前已经读进 prev，这里直接覆盖。
fs.writeFileSync(CUR, JSON.stringify(report, null, 1) + '\n');

const lines = [`[${new Date().toISOString()}] verify 退出码 ${code} ｜ 步数 ${report.results.length}`];
if (!prev) {
  lines.push(`红 ${report.results.filter(red).length} 个（首次建立基线，不算新增）`);
} else {
  lines.push(`红：新增 ${newRed.length} ｜ 转绿 ${turnedGreen.length} ｜ 仍在红 ${stillRed.length}`);
}
for (const r of newRed) lines.push(`  ✚ 新增红 ${r.id}：${r.note || '(无备注)'}`);
for (const r of turnedGreen) lines.push(`  ✔ 转绿 ${r.id}`);
fs.appendFileSync(LOG, lines.join('\n') + '\n');

if (newRed.length) {
  fs.writeFileSync(ALERT, lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  process.exit(1);
}
fs.rmSync(ALERT, { force: true });
console.log(lines.join('\n'));
process.exit(0);
