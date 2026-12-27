#!/usr/bin/env node
/**
 * core-runner：把 check:core 那串 `&&` 拆开逐条跑，失败的重试一次。
 *
 * 为什么要有它
 *   1) 现状是一串 `node a.mjs && node b.mjs && ...`：任何一条红，你只知道"核心测试红了"，
 *      不知道红在哪一条——verify 里只能从输出里挑可疑行，经常挑到 TAP 的计数行。
 *   2) 这套测试里有几条是跟时间/端口/临时目录打交道的，偶发红（flaky）会让门禁失信。
 *      重试一次就过的，本质上不是代码坏了，是测试不结实；把它记进 flaky.json，
 *      下次谁想动这条测试就有据可查，而不是"我这儿明明过啊"。
 *
 * 用法
 *   node scripts/core-runner.mjs            跑全部；失败重试一次，重试通过则记 flaky 并继续
 *   node scripts/core-runner.mjs --list     只打印子测试清单（不跑）
 *   node scripts/core-runner.mjs --strict   重试通过也算失败（想把 flaky 清零时用）
 *   node scripts/core-runner.mjs --only=sticker   只跑命令里含该关键词的
 *
 * 判据：全过 exit 0；有真失败 exit 1；自身配置错 exit 2。
 * 重要：它不复制 check:core 的内容，每次从 package.json 现读，所以并行改测试清单不会失效。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FLAKY = path.join(ROOT, 'scripts', 'flaky.json');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const onlyArg = argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? onlyArg.slice('--only='.length) : '';

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const chain = pkg.scripts && pkg.scripts['check:core'];
if (!chain) {
  console.error('[core] package.json 里没有 check:core，无从跑起');
  process.exit(2);
}

// 只按 ' && ' 切：这批命令里没有把 && 写在引号内的用法。
let cmds = chain.split(' && ').map((s) => s.trim()).filter(Boolean);
if (ONLY) cmds = cmds.filter((c) => c.includes(ONLY));

if (flag('list')) {
  cmds.forEach((c, i) => console.log(`${String(i + 1).padStart(2)}. ${c}`));
  console.log(`共 ${cmds.length} 条`);
  process.exit(0);
}

const run = (cmd) => {
  // shell:true 是必需的：命令里有 node --test 与相对路径，交给 shell 与 npm 行为一致。
  const r = spawnSync(cmd, { cwd: ROOT, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  return { ok: r.status === 0, status: r.status, out };
};

const suspicious = (out) =>
  out
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((l) => /not ok|✖|✗|Error|error:|AssertionError|Cannot find|is not defined|ENOENT|expected/i.test(l))
    .slice(0, 6);

const started = Date.now();
const failed = []; // 真失败
const flaky = []; // 重试才过的
let passed = 0;

cmds.forEach((cmd, i) => {
  const label = `[${i + 1}/${cmds.length}] ${cmd.replace(/^node\s+(--test\s+)?/, '')}`;
  const t0 = Date.now();
  const first = run(cmd);
  if (first.ok) {
    passed += 1;
    console.log(`  ok   ${label}  ${Date.now() - t0}ms`);
    return;
  }
  // 第一次红：先别下结论，原样重试一次。同一条命令第二次过＝不稳定，不是坏。
  console.log(`  RETRY ${label}  第一次失败，重试一次…`);
  const second = run(cmd);
  if (second.ok) {
    flaky.push({ cmd, at: new Date().toISOString(), firstMs: Date.now() - t0, firstTail: suspicious(first.out).slice(0, 2) });
    console.log(`  FLAKY ${label}  重试通过（已记 scripts/flaky.json）`);
    return;
  }
  failed.push({ cmd, out: second.out });
  console.log(`  FAIL ${label}  ${Date.now() - t0}ms`);
});

// flaky 台账：只追加、按 cmd 合并计数，方便看"谁在反复抖"。
if (flaky.length) {
  let db = { note: '由 scripts/core-runner.mjs 维护：第一次失败、重试通过＝flaky。清空请手动改成 []。', entries: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(FLAKY, 'utf8'));
    if (raw && Array.isArray(raw.entries)) db = raw;
  } catch {
    /* 文件不存在或坏了：用空表重来，不能因为台账读不出来就卡住测试 */
  }
  for (const f of flaky) {
    const hit = db.entries.find((e) => e.cmd === f.cmd);
    if (hit) {
      hit.count = (hit.count || 1) + 1;
      hit.lastAt = f.at;
    } else {
      db.entries.push({ cmd: f.cmd, count: 1, firstSeenAt: f.at, lastAt: f.at });
    }
  }
  fs.writeFileSync(FLAKY, `${JSON.stringify(db, null, 2)}\n`, 'utf8');
}

const secs = ((Date.now() - started) / 1000).toFixed(1);
if (failed.length) {
  const f = failed[0];
  console.log('');
  console.log(`✗ 失败：${f.cmd}`);
  const tail = suspicious(f.out);
  // 2026-12-20：明细行必须自带 ✗ 记号。上游（scripts/verify.mjs 的 core 步）只会把
  // 「not ok/✖/✗/Error…」这类行抄进 CI 备注；明细行没有记号时会被整段丢掉，
  // 结果 CI 上只剩「✗ 失败：node scripts/xxx.mjs」——知道谁红、不知道为什么红。
  for (const l of (tail.length ? tail : f.out.split(/\r?\n/).slice(-6))) {
    console.log(/✗|✖|not ok|Error|error:|AssertionError|ENOENT/.test(l) ? `  ${l}` : `  ✗ ${l}`);
  }
  if (failed.length > 1) console.log(`  （另有 ${failed.length - 1} 条也失败，已跳过）`);
  console.log(`\n${passed}/${cmds.length} 通过，${failed.length} 失败，${flaky.length} flaky，用时 ${secs}s`);
  process.exit(1);
}

if (flaky.length && flag('strict')) {
  console.log(`\n✗ --strict：${flaky.length} 条 flaky 视为失败`);
  process.exit(1);
}

console.log(`\n✓ ${cmds.length}/${cmds.length} 通过${flaky.length ? `（${flaky.length} 条重试才过，已记账）` : ''}，用时 ${secs}s`);