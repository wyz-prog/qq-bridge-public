#!/usr/bin/env node
// 自测：scripts/test-batch.mjs 能不能真判红。
// 四条：清单全绿 → 绿；清单里混一条红 → 红并点名；清单缺字段 → 红；超时 → 红。
// 用临时清单 + 临时测试文件，不碰真清单。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'test-batch.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'));

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

const write = (name, body) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, body, 'utf8');
  return p;
};

const greenTest = write('green.mjs', "console.log('✓ 1/1 条通过');\n");
const redTest = write('red.mjs', "console.log('✗ 0/1 条通过');\nprocess.exitCode = 1;\n");
const slowTest = write('slow.mjs', 'setTimeout(() => {}, 30000);\n');

const usage = (files) => write(`man-${files.length}-${Math.random().toString(36).slice(2)}.json`, `${JSON.stringify({ files }, null, 2)}\n`);

const run = (manifest, extra = []) => {
  const r = spawnSync(process.execPath, [SCRIPT, '--json', ...extra], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, TEST_BATCH: manifest },
    timeout: 120000,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* 留着打 extra */
  }
  return { status: r.status, json, out: r.stdout + r.stderr };
};

const r1 = run(usage([greenTest, greenTest]));
ok('清单全绿 → 绿', r1.status === 0 && (r1.json?.bad || []).length === 0, r1.out.slice(0, 200));
ok('数出条数（2 条）', r1.json?.files === 2, String(r1.json?.files));

const r2 = run(usage([greenTest, redTest]));
ok('混一条红 → 红', r2.status === 1);
ok('并点名是哪条', (r2.json?.bad || []).some((b) => String(b.file).includes('red.mjs')), r2.out.slice(0, 300));

const r3 = run(usage([slowTest]), ['--timeout=1500']);
ok('单条超时 → 红', r3.status === 1 && (r3.json?.bad || []).some((b) => /超过/.test(b.why)), r3.out.slice(0, 300));

const r4 = run(path.join(tmp, 'nope.json'));
ok('清单不存在 → 红', r4.status === 1);

// 2026-12-12 真踩到：清单里躺着 HEAD 上没有的名字（没提交，或文件被删/改名）。
// 语义定死：跳过 + 点名，不判红——CI 红在这儿只会挡住自己的提交；广度由 gate 只数入库文件。
const r5 = run(usage(['scripts/test-this-file-was-deleted.mjs']));
ok('清单里写了 HEAD 上没有的文件 → 跳过而不是红', r5.status === 0, r5.out.slice(0, 300));
ok('并在输出里点名', (r5.json?.skippedUntracked || []).includes('scripts/test-this-file-was-deleted.mjs'), r5.out.slice(0, 300));

console.log(fail ? `\n✗ ${pass}/${pass + fail} 条通过` : `\n✓ ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);