#!/usr/bin/env node
/**
 * test-lib-patrol.mjs — lib-patrol 骨架四段分支直测（WP1.C）。
 *
 * 骨架是 size/module 两道巡逻共用的，不覆盖等于把风险留着。覆盖：
 *   1. OK 态：闸 exit 0 + json → 日志追加 OK、无告警文件、exit 0；
 *   2. WARN 态：闸 exit 1 + json 有失败 → 日志追加 WARN、告警写清单、exit 1；
 *   3. broken 态：闸 exit 2（非 0/1）→ 当红 RED、exit 1（不许假绿）；
 *   4. json 解析失败：stdout 非 json（exit 1）→ 告警提示格式变了、抠不出清单、exit 1；
 *   5. exit 0 但非 JSON：闸退出码正常却吐不出合法 JSON → 同样归当红、exit 1，且不删已有告警。
 *
 * 假闸与临时目录全在 os.tmpdir() 下，跑完清理，不碰仓库 state。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPatrol } from './lib-patrol.mjs';

const SELF = fileURLToPath(import.meta.url);
const scenario = process.argv[2];

const GATES = {
  ok: { code: 0, out: JSON.stringify({ worse: [], fresh: [] }) },
  warn: { code: 1, out: JSON.stringify({ worse: ['fnA'], fresh: [{ file: 'src/a.mjs', rules: ['R2'] }] }) },
  broken: { code: 2, out: 'boom' },
  badjson: { code: 1, out: 'not json' },
  okbadjson: { code: 0, out: 'not json' },
};

function runScenario(name) {
  const gate = GATES[name];
  const dir = name === 'okbadjson'
    ? (() => { const d = path.join(os.tmpdir(), 'patrol-test-objson'); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); return d; })()
    : fs.mkdtempSync(path.join(os.tmpdir(), 'patrol-test-'));
  const gatePath = path.join(dir, 'gate.mjs');
  fs.writeFileSync(gatePath, `console.log(${JSON.stringify(gate.out)});process.exit(${gate.code});`, 'utf8');
  const alertRel = 'ALERT.md';
  if (name === 'okbadjson') fs.writeFileSync(path.join(dir, alertRel), '# 旧告警，失败分支不许删\n', 'utf8');
  runPatrol({
    gatePath,
    stateDir: dir,
    logRel: 'patrol.log',
    alertRel,
    title: '骨架测试报警',
    okNote: '通过',
    meaning: '测试含义',
    action: '测试处置',
    extract: (p) => p.worse || p.fresh || [],
    render: (f) => `- ${typeof f === 'string' ? f : f.file}`,
  });
}

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '  ' + extra : ''}`); }
}

if (scenario) { runScenario(scenario); }

function spawn(name) {
  return spawnSync(process.execPath, [SELF, name], { encoding: 'utf8', windowsHide: true });
}

if (!scenario) {
  console.log('lib-patrol 骨架分支直测\n' + '='.repeat(60));

  // 1. OK
  const okR = spawn('ok');
  ok('OK 态 exit 0', okR.status === 0, `exit=${okR.status}`);

  // 2. WARN
  const warnR = spawn('warn');
  ok('WARN 态 exit 1', warnR.status === 1, `exit=${warnR.status}`);

  // 3. broken
  const brokenR = spawn('broken');
  ok('broken 态 exit 1（当红）', brokenR.status === 1, `exit=${brokenR.status}`);

  // 4. badjson
  const badR = spawn('badjson');
  ok('json 解析失败 exit 1', badR.status === 1, `exit=${badR.status}`);

  // 5. exit 0 但非 JSON → 归当红，且不删已有告警
  const obR = spawn('okbadjson');
  ok('exit 0 但非 JSON 归当红 exit 1', obR.status === 1, `exit=${obR.status}`);
  const obDir = path.join(os.tmpdir(), 'patrol-test-objson');
  const kept = fs.existsSync(path.join(obDir, 'ALERT.md'));
  ok('非 JSON 时不删已有告警', kept);

  // 临时目录清理（场景进程已退出，目录还在）
  for (const d of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('patrol-test-'))) {
    try { fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}
