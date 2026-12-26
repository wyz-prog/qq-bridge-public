// ADR 闭环审计直测：被引用 / 不断链 / 有复核 三条判据 + CLI。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { auditAdrs, writeBaseline, appendReview, readReviewLedger, scanReferences, brokenRelated } from '../scripts/adr-audit.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-audit-'));
let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const mkAdr = (root, num, title, extra = '') => {
  const dir = path.join(root, 'docs', 'adr');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${num}-${title}.md`);
  fs.writeFileSync(f, `# ${num} ${title}\n\n- 状态：已采纳（2026-12-10）\n- 关联：${extra}\n\n## 背景\n\n写点东西。\n`, 'utf8');
  return f;
};

// ── 1. 三条判据 ─────────────────────────────────────────────
{
  const root = path.join(tmp, 'a');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// 见 ADR-0001 的 APP_STATE 容器\n', 'utf8');
  mkAdr(root, '0001', '用单容器承接状态', '`src/a.js`');
  mkAdr(root, '0002', '没人用也没人写对路径', '`src/missing.js`');

  const refs = scanReferences(root);
  assert.deepEqual([...refs.keys()].sort(), ['0001'], '只认外部引用，docs/adr 自引不算');
  assert.deepEqual(brokenRelated({ related: '`src/a.js`、`ADR-0001`、`src/*.js`' }), ['src/a.js'], '通配与 ADR 编号不参与断链判断');

  const r = auditAdrs({ root });
  assert.equal(r.total, 2);
  assert.deepEqual(r.orphans, ['0002']);
  assert.deepEqual(r.broken, [{ num: '0002', path: 'src/missing.js' }]);
  assert.equal(r.ok, false, '断链必须判不 ok');
  ok('adr-audit：引用扫描（排除 docs/adr 自引）、孤儿识别、关联路径断链');
}

// ── 1b. 纯决策不算孤儿 ──────────────────────────────────────
{
  const root = path.join(tmp, 'a2');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  mkAdr(root, '0001', '决定不上线', '');
  const f = path.join(root, 'docs', 'adr', '0001-决定不上线.md');
  fs.appendFileSync(f, '\n- 代码：无（纯决策：结论是不这么做）\n', 'utf8');

  const r = auditAdrs({ root });
  assert.deepEqual(r.codeless, ['0001'], '标了「代码：无」要认出来');
  assert.deepEqual(r.orphans, [], '纯决策不进孤儿——「决定不做」是对的，不能永远红着');
  ok('adr-audit：`- 代码：无` 的纯决策不计孤儿');
}

// ── 2. 基线只拦新增孤儿 ──────────────────────────────────────
{
  const root = path.join(tmp, 'b');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// ADR-0001\n', 'utf8');
  mkAdr(root, '0001', '被引用', '`src/a.js`');
  mkAdr(root, '0002', '历史孤儿', '');

  const before = auditAdrs({ root });
  assert.deepEqual(before.orphans, ['0002']);
  assert.equal(before.ok, true, '还没基线时不拦');
  writeBaseline(root, before);

  const same = auditAdrs({ root });
  assert.deepEqual(same.newOrphans, []);
  assert.equal(same.ok, true, '基线里的孤儿不算新增');

  mkAdr(root, '0003', '新写的孤儿', '');
  const grew = auditAdrs({ root });
  assert.deepEqual(grew.newOrphans, ['0003']);
  assert.equal(grew.ok, false, '新增孤儿要拦');
  ok('adr-audit：基线记旧账，只拦新增孤儿');
}

// ── 3. 复核台账能把陈旧清掉 ──────────────────────────────────
{
  const root = path.join(tmp, 'c');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// ADR-0001\n', 'utf8');
  const f = mkAdr(root, '0001', '老决策', '`src/a.js`');
  const old = Date.now() - 400 * 86400000;
  fs.utimesSync(f, new Date(old), new Date(old));

  const stale = auditAdrs({ root });
  assert.deepEqual(stale.stale, [{ num: '0001', days: 400 }]);

  const ledger = path.join(root, 'state', 'adr-reviews.jsonl');
  appendReview(ledger, { num: '0001', iso: new Date().toISOString(), note: '复核过一遍，仍然有效' });
  assert.equal(readReviewLedger(ledger).get('0001') > 0, true);

  const fresh = auditAdrs({ root });
  assert.deepEqual(fresh.stale, [], '记了复核就不算陈旧');
  ok('adr-audit：陈旧按 mtime / 台账取较新，--review 记账即清');
}

// ── 4. CLI ──────────────────────────────────────────────────
{
  const node = process.execPath;
  const cli = path.join('scripts', 'adr-audit.mjs');
  const root = path.join(tmp, 'd');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), '// ADR-0001\n', 'utf8');
  mkAdr(root, '0001', '被引用', '`src/a.js`');

  const run = (args) => {
    try {
      return { code: 0, out: execFileSync(node, [cli, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? '') }; }
  };

  const json = run(['--json', `--root=${root}`]);
  assert.equal(json.code, 0);
  assert.equal(JSON.parse(json.out).total, 1);
  assert.match(run([`--root=${root}`]).out, /ADR 1 篇/, '默认打报表');

  assert.equal(run(['--review', '0001', `--root=${root}`]).code, 0);
  assert.match(fs.readFileSync(path.join(root, 'state', 'adr-reviews.jsonl'), 'utf8'), /"num":"0001"/);
  assert.equal(run(['--review', '73', `--root=${root}`]).code, 2, '编号不规范要 exit 2');

  // 加一篇断链 ADR → --check 必须红
  mkAdr(root, '0002', '断链', '`src/nope.js`');
  const bad = run(['--check', `--root=${root}`]);
  assert.equal(bad.code, 1, '断链要拦');
  assert.match(bad.out, /断链：0002/);
  ok('adr-audit：CLI --json / 报表 / --review 记账 / 断链拦提交');
}

console.log(`\n${n} 条全绿`);