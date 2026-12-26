#!/usr/bin/env node
// 自测：scripts/live-check-modules.mjs 能不能真判红。
// 判据的价值全在"能红"——所以每条红都用临时文件造，不碰仓库真文件。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'live-check-modules.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lcm-'));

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

const write = (rel, body) => {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
  return p;
};

const liveCheck = (runtime, cli) => `// 假实现
const RUNTIME_MODULES = Object.freeze([
${runtime.map((f) => `  '${f}',`).join('\n')}
]);
const CLI_MODULES = Object.freeze([${cli.map((f) => `'${f}'`).join(', ')}]);
`;

const run = (implPath, bridgePath) => {
  const r = spawnSync(process.execPath, [SCRIPT, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, LIVE_CHECK_IMPL: implPath, BRIDGE_JS: bridgePath, LIVE_CHECK_ROOT: tmp },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* 留着给 extra 打出来 */
  }
  return { status: r.status, json, out: r.stdout + r.stderr };
};

// 桥接里有 src/tool.js 这个文件，才能被判定"被 import"
write('src/tool.js', 'module.exports = {};\n');
write('src/bridge.js', "const a = require('./tool.js');\nconst b = require('./live/live-check.mjs');\n");

const goodImpl = write('good.mjs', liveCheck(['src/tool.js'], []));
const missingImpl = write('missing.mjs', liveCheck(['src/tool.js', 'src/gone.js'], []));
const cliImportedImpl = write('cli-imported.mjs', liveCheck(['src/tool.js'], ['src/live/live-check.mjs']));
const noListImpl = write('no-list.mjs', '// 名单被改名了\nconst RUNTIME = [];\n');
const bridge = path.join(tmp, 'src', 'bridge.js');

const r1 = run(goodImpl, bridge);
ok('名单对得上 → 绿', r1.status === 0 && r1.json?.ok === true, r1.out.slice(0, 200));
ok('数出被 import 的模块数（2 个）', r1.json?.imported === 2, String(r1.json?.imported));

const r2 = run(missingImpl, bridge);
ok('RUNTIME_MODULES 写了不存在的文件 → 红', r2.status === 1);
ok('并点名是哪个文件', (r2.json?.problems || []).some((p) => p.includes('src/gone.js')), r2.out.slice(0, 200));

const r3 = run(cliImportedImpl, bridge);
ok('CLI_MODULES 其实被 import → 红', r3.status === 1);
ok('并说清后果（改了不重启）', (r3.json?.problems || []).some((p) => /不重启/.test(p)), r3.out.slice(0, 200));

const r4 = run(noListImpl, bridge);
ok('名单名被改掉 → 红（判据不许静默失效）', r4.status === 1);
ok('并点名 RUNTIME_MODULES', (r4.json?.problems || []).some((p) => p.includes('RUNTIME_MODULES')), r4.out.slice(0, 200));

const r5 = run(path.join(tmp, 'nope.mjs'), bridge);
ok('实现文件不存在 → 红', r5.status === 1);

console.log(fail ? `\n✗ ${pass}/${pass + fail} 条通过` : `\n✓ ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);