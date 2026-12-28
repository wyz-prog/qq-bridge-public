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
import { spawn, spawnSync } from 'node:child_process';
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

// 依赖落后的唯一发现渠道（2026-12-28）：dependabot 撤掉了——engine 与 public 两个仓都是从本仓
// 单向导出的镜像（public 是强制覆盖、engine 是整树同步），那边开的 PR 合并后下一次导出就被覆盖，
// 改动永远回不到本仓，等于每月白挂几个红 PR。改成每天在本地看一眼：只记账、不判红，
// 因为「落后」不等于「坏」，升不升要人判断。
try {
  // 必须 shell: true——Windows 上直接 spawn npm.cmd 会因为不是可执行文件而拿不到输出；
  // 只报「package.json 范围内能升却没升」（wanted ≠ current），不报 latest：
  // 有些包 current 是预发布版、比 registry 的 latest 还新，按 latest 报会天天误报。
  const r = spawnSync('npm', ['outdated', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 120000, shell: true, windowsHide: true });
  const o = JSON.parse((r.stdout || '{}').trim() || '{}');
  const deps = Object.entries(o)
    .filter(([, v]) => v.wanted && v.current && v.wanted !== v.current)
    .map(([n, v]) => `${n} ${v.current}→${v.wanted}`);
  if (deps.length) lines.push(`依赖可升未升 ${deps.length} 个（不判红，升级另判）：${deps.slice(0, 6).join('、')}${deps.length > 6 ? ' …' : ''}`);
} catch { /* npm 不可用或超时，不当作体检红 */ }

// actions 版本落后（2026-12-28 补）：dependabot 撤了之后这块没人盯，而它是真会飘的——
// 12-28 就撞到「按记忆写的 actions/checkout@v5 其实已经到 v7」。每次体检把工作流里出现的
// 第三方 action 查一遍 latest major；落后只报一行，不判红（升不升要人判断）。
//
// 2026-12-28 同日补：同一天把这些 uses 从 `@v7` 改成了「按 commit SHA 固定」（Scorecard
// Pinned-Dependencies）。SHA 后面没有 major 版本了，版本只写在行尾注释 `# v7.0.1` 里——
// 原来那条只认 `@v(\d+)` 的正则会把新写法整条漏掉，等于这次加固顺手把这个检查废了。
// 所以两种写法都要认：@vN 取 N；@<40位hex> 就从注释里取 major。注释丢了也算异常（报一行）。
try {
  const wfDir = path.join(ROOT, '.github', 'workflows');
  const uses = new Map(); // `${repo}` -> { major, how }
  const noComment = [];
  for (const f of fs.readdirSync(wfDir).filter((x) => /\.ya?ml$/.test(x))) {
    const text = fs.readFileSync(path.join(wfDir, f), 'utf8');
    for (const m of text.matchAll(/uses:\s*([\w.-]+\/[\w.-]+)@(?:v(\d+)|([0-9a-f]{40})\s*(?:#.*?v(\d+)\.)?)/g)) {
      const [, repo, tagMajor, sha, shaMajor] = m;
      if (tagMajor) { uses.set(repo, { major: Number(tagMajor), how: 'tag' }); continue; }
      if (sha) {
        if (!shaMajor) { noComment.push(`${repo}@${sha.slice(0, 7)}`); continue; }
        uses.set(repo, { major: Number(shaMajor), how: 'sha' });
      }
    }
  }
  const behind = [];
  for (const [repo, { major, how }] of uses) {
    const r = spawnSync('gh', ['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name'], { encoding: 'utf8', timeout: 20000, shell: true, windowsHide: true });
    const top = Number(((r.stdout || '').trim().match(/^v(\d+)/) || [])[1]);
    if (top && top > major) behind.push(`${repo} v${major}→v${top}${how === 'sha' ? '(pin)' : ''}`);
  }
  if (behind.length) lines.push(`actions 落后 ${behind.length} 个（不判红）：${behind.join('、')}`);
  if (noComment.length) lines.push(`actions 有 SHA 但没写版本注释 ${noComment.length} 个（落后检查对它们失明）：${noComment.join('、')}`);
} catch { /* gh 不可用或超时，不当作体检红 */ }
fs.appendFileSync(LOG, lines.join('\n') + '\n');

if (newRed.length) {
  fs.writeFileSync(ALERT, lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  process.exit(1);
}
fs.rmSync(ALERT, { force: true });
console.log(lines.join('\n'));
process.exit(0);
