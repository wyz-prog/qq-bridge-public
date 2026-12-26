// teleai quota 探针 SKIP 通道判据（离线传输失败降级、强制模式仍 FAIL、业务错误不 SKIP）。
// TDD：先红（主测试无 SKIP 通道），改后绿，摘掉通道必须红。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = path.join(ROOT, 'scripts', 'test-teleai-safe-enable.mjs');

function run(env = {}) {
  try {
    const out = execFileSync(process.execPath, [MAIN], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, ...env }
    });
    return { code: 0, out };
  } catch (e) {
    return { code: Number(e.status ?? 1), out: String(e.stdout ?? '') + String(e.stderr ?? '') };
  }
}
function stateFile(tierObj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-teleai-'));
  const file = path.join(dir, 'quota-monitor.json');
  fs.writeFileSync(file, JSON.stringify({ tiers: { 'teleai/xing4.1-preview': tierObj } }), 'utf8');
  return file;
}

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + (e?.message ?? e)); }
}

check('① 传输层失败 + 默认模式 → SKIP 且 exit 0（固定夹具，不依赖实时探针）', () => {
  const f = stateFile({ kind: 'fail', detail: 'fetch failed' });
  const r = run({ TELEAI_STATE_FILE: f });
  assert.equal(r.code, 0, `exit=${r.code}\n${r.out}`);
  assert.match(r.out, /^ {2}SKIP /m, '须打印 SKIP 留痕');
});

check('② 强制模式 TELEAI_LIVE=1 → 同夹具仍 FAIL 且 exit 1', () => {
  const f = stateFile({ kind: 'fail', detail: 'fetch failed' });
  const r = run({ TELEAI_STATE_FILE: f, TELEAI_LIVE: '1' });
  assert.equal(r.code, 1, `exit=${r.code}\n${r.out}`);
  assert.match(r.out, /FAIL/, '强制模式不许 SKIP');
});

check('③ 业务错误 kind=quota 不 SKIP（离线也不能掩盖额度问题）', () => {
  const f = stateFile({ kind: 'quota', detail: '额度耗尽' });
  const r = run({ TELEAI_STATE_FILE: f });
  assert.equal(r.code, 1, `exit=${r.code}\n${r.out}`);
  assert.doesNotMatch(r.out, /^ {2}SKIP /m, '业务错误不许降级');
});

check('④ 探针 ok → 判据正常 PASS，无 SKIP', () => {
  const f = stateFile({ kind: 'ok', detail: '' });
  const r = run({ TELEAI_STATE_FILE: f });
  assert.equal(r.code, 0, `exit=${r.code}\n${r.out}`);
  assert.doesNotMatch(r.out, /^ {2}SKIP /m);
});

check('⑤ SKIP 闸只认传输层错误，不许裸按 kind 跳过', () => {
  const src = fs.readFileSync(MAIN, 'utf8');
  assert.match(src, /TELEAI_LIVE/, '强制开关存在');
  assert.match(src, /TELEAI_STATE_FILE/, '状态文件可注入');
  assert.match(src, /fetch failed/, '传输层错误白名单存在');
  assert.match(src, /kind\s*===\s*'fail'\s*&&/, '必须同时满足 fail + 传输层错误');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
