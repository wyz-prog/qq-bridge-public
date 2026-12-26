#!/usr/bin/env node
// 门禁外测试的"体温计"：把 `gate-test-coverage` 点名的那批（CI 里真跑不到的）逐个跑一遍，
// 记下 绿/红/超时 和耗时。目的不是立刻全接进 CI——那会让 verify 变成半小时——而是先把
// **谁是绿的、谁多快**量出来，再一批批把"绿且快"的接进 check:core。
//
// 为什么要有：仓库 499 个 test-*.mjs，CI 只跑 49 个。剩下 450 个里有多少已经死了（像
// test-send-gate-coverage 那样红了半年没人知道），没人量过。
//
// 用法：
//   node scripts/test-sweep.mjs [--limit=50] [--only=<词>] [--timeout=15000] [--concurrency=8] [--json] [--no-write]
// 产物：scripts/test-sweep.json（绿/红/超时 + 耗时，按文件名排）

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'scripts', 'test-sweep.json');

const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const has = (name) => argv.includes(`--${name}`);

const LIMIT = Number(flag('limit', 0)) || 0;
const ONLY = flag('only', '');
const TIMEOUT = Number(flag('timeout', 15000));
const CONCURRENCY = Number(flag('concurrency', 8));

/** 复用广度判据的名单：直接问它谁是"CI 里跑不到"的。 */
function missingTests() {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'scripts', 'gate-test-coverage.mjs'), '--json'], { cwd: ROOT });
    let buf = '';
    p.stdout.on('data', (d) => (buf += d));
    p.on('close', () => {
      try {
        resolve(JSON.parse(buf).missing || []);
      } catch {
        resolve([]);
      }
    });
  });
}

function runOne(rel) {
  return new Promise((resolve) => {
    const started = Date.now();
    const p = spawn(process.execPath, [rel], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const cap = (d) => {
      if (out.length < 4000) out += d.toString();
    };
    p.stdout.on('data', cap);
    p.stderr.on('data', cap);
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      resolve({ file: rel, status: 'timeout', ms: Date.now() - started, tail: out.slice(-300) });
    }, TIMEOUT);
    p.on('close', (code) => {
      clearTimeout(timer);
      const status = code === 0 && !/✗\s*\d+\s*\/\s*\d+/.test(out) ? 'green' : 'red';
      resolve({ file: rel, status, code, ms: Date.now() - started, tail: out.slice(-300) });
    });
  });
}

async function main() {
  let list = await missingTests();
  if (ONLY) list = list.filter((f) => f.includes(ONLY));
  if (LIMIT) list = list.slice(0, LIMIT);
  if (!list.length) {
    console.log('没有要扫的测试（门禁外名单为空）');
    return;
  }
  console.log(`扫 ${list.length} 个门禁外测试（并发 ${CONCURRENCY}，单条 ${TIMEOUT}ms）…`);
  const results = [];
  let idx = 0;
  const worker = async () => {
    while (idx < list.length) {
      const f = list[idx++];
      const r = await runOne(f);
      results.push(r);
      const mark = r.status === 'green' ? '✓' : r.status === 'timeout' ? '…' : '✗';
      if (results.length % 25 === 0 || r.status !== 'green') {
        console.log(`  ${mark} ${f} ${r.ms}ms`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  results.sort((a, b) => a.file.localeCompare(b.file));

  const green = results.filter((r) => r.status === 'green');
  const red = results.filter((r) => r.status === 'red');
  const timeout = results.filter((r) => r.status === 'timeout');
  if (!has('no-write')) {
    fs.writeFileSync(OUT, `${JSON.stringify({ at: new Date().toISOString(), total: results.length, green: green.length, red: red.length, timeout: timeout.length, results }, null, 2)}\n`, 'utf8');
  }
  const slowest = [...green].sort((a, b) => b.ms - a.ms).slice(0, 5);
  console.log(`\n绿 ${green.length} / 红 ${red.length} / 超时 ${timeout.length}（共 ${results.length}）`);
  console.log(`绿的耗时中位数 ${green.length ? green.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(green.length / 2)] : 0}ms；最慢 5 条：`);
  for (const s of slowest) console.log(`  ${s.ms}ms ${s.file}`);
  if (red.length) {
    console.log(`红的 ${Math.min(red.length, 8)} 条（值得单独看是不是死了）：`);
    for (const r of red.slice(0, 8)) console.log(`  ${r.file} → ${r.tail.split(/\r?\n/).filter(Boolean).slice(-1)[0] || ''}`);
  }
}

main();