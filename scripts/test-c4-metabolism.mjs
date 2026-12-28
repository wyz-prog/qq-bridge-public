// C-4 第一批结构判据：experience-lib.js 代谢/修订域（组6）外移。
// 行为判据由既有 test-experience-metabolism.mjs（D/E 期全链路）承担，本文件只锁结构+逐字节保真+关键行为值。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOD = path.join(ROOT, 'src/experience/experience-metabolism.js');
const LIB = path.join(ROOT, 'src/experience/experience-lib.js');
const REF = '/home/user/WorkBuddy/2026-12-09-15-39-21/backup-c4-experience-lib.js';

const FUNCS = ['maybeMetabolize', 'proposeRevise', 'applyRevise', 'markExperienceNoInject', 'metabolismSummary'];
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

const lib = fs.readFileSync(LIB, 'utf8');
const ref = fs.readFileSync(REF, 'utf8');

function extractFn(text, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const hit = re.exec(text);
  if (!hit) return null;
  let i = text.indexOf('{', hit.index), depth = 0;
  for (; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return text.slice(hit.index, i);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

ok('T1 新模块存在且导出 createExperienceMetabolism', () => {
  assert.ok(fs.existsSync(MOD), '模块不存在');
  assert.match(fs.readFileSync(MOD, 'utf8'), /export\s+function\s+createExperienceMetabolism\b/);
});

const mod = fs.existsSync(MOD) ? await import(pathToFileURL(MOD).href + '?t=' + Date.now()) : null;

ok('T2 工厂返回 5 个可调用函数', () => {
  assert.ok(mod, '模块未加载');
  const d = mod.createExperienceMetabolism({});
  for (const f of FUNCS) assert.equal(typeof d[f], 'function', f + ' 不可调用');
});

ok('T3 原库 5 个 export 为薄包装（原名 + 转调工厂）', () => {
  for (const f of FUNCS) {
    const re = new RegExp('export\\s+function\\s+' + f + '\\s*\\([^)]*\\)\\s*\\{[\\s\\S]{0,240}?getMetabolism\\(\\)\\.' + f + '\\(');
    assert.match(lib, re, f + ' 不是薄包装');
    assert.equal([...lib.matchAll(new RegExp('export\\s+function\\s+' + f + '\\s*\\(', 'g'))].length, 1, f + ' 定义重复');
  }
});

ok('T4 原库已无组6实现（METABOLIZE_AT/REVISABLE/loadProposals/saveProposals）', () => {
  for (const tok of ['const METABOLIZE_AT', 'const REVISABLE', 'function loadProposals', 'function saveProposals']) {
    assert.ok(!lib.includes(tok), '原库仍残留 ' + tok);
  }
});

ok('T5 五函数逐字节保真（模块函数体 SHA256 == 改前原函数体去 export 前缀）', () => {
  assert.ok(mod, '模块未加载');
  const m = fs.readFileSync(MOD, 'utf8');
  for (const f of FUNCS) {
    const cur = extractFn(m, f), orig = extractFn(ref, f);
    assert.ok(cur, f + ' 模块内找不到函数体');
    assert.ok(orig, f + ' 改前备份找不到函数体');
    assert.equal(sha(cur), sha(orig.replace(/^export\s+/, '')), f + ' 函数体被改动');
  }
});

ok('T6 maybeMetabolize gap 逻辑：首跑执行、同 at 二次跳过', () => {
  assert.ok(mod, '模块未加载');
  let promote = 0, gc = 0;
  const d = mod.createExperienceMetabolism({
    EXPERIENCE_DEFAULTS: { enabled: true, layers: { enabled: true, metabolizeGapMs: 1000 } },
    readUsage: () => ({}),
    promoteExperiences: () => { promote++; return { ok: true }; },
    gcExperiences: () => { gc++; return { ok: true }; },
  });
  const a = d.maybeMetabolize('S1', { at: 10000 });
  assert.equal(a.ok, true); assert.equal(a.skipped, undefined);
  assert.equal(promote, 1); assert.equal(gc, 1);
  const b = d.maybeMetabolize('S1', { at: 10500 });
  assert.equal(b.skipped, 'gap');
  assert.equal(promote, 1, 'gap 内不应再 promote'); assert.equal(gc, 1);
});

ok('T7 proposeRevise 关闭态返回固定文案', () => {
  assert.ok(mod, '模块未加载');
  const d = mod.createExperienceMetabolism({ EXPERIENCE_DEFAULTS: { enabled: true } });
  const r = d.proposeRevise('S1', { id: 'x', ecfg: { enabled: false } });
  assert.equal(r.ok, false);
  assert.match(r.error, /策略经验层现在是关着的/);
});

ok('T8 全量 node --check 无语法错', () => {
  const { spawnSync } = require('node:child_process');
  for (const f of ['src/experience/experience-lib.js', 'src/experience/experience-metabolism.js']) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, f + ' 语法错: ' + r.stderr);
  }
});

console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
