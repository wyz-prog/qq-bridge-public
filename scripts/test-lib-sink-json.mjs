#!/usr/bin/env node
/**
 * --json 摘要模式的护栏测试（2026-12-03 新建）
 *
 * 守的是「数只有一个出处」这条判据：上一轮人工汇报出现「28 条」与「34 条」两个数并存，
 * 根因是判断依据散在长文输出里。本模式把「可沉淀 / 待绑 / 跳过原因」全部收进一份 JSON，
 * 面板、脚本、别的 agent 都读同一份 → 不再各数各的。
 *
 * 断言：
 *   ① --json 的 stdout 是**纯 JSON**（没有「合计可沉淀」这类人读文案混进来）；
 *   ② 结构齐全：totals / projects / unboundReasons；
 *   ③ 口径自洽：Σprojects.unbound === totals.unbound，Σprojects.fresh === totals.fresh；
 *   ④ 每条待绑都带 title + reason（人工要照着它去补测试）；
 *   ⑤ 不带 --json 时人读文案照旧在（不能为了机器可读把人读体验弄没了）。
 *
 * 只跑 dry-run：全流程只读，不写库。
 *
 * verify: node test-lib-sink-json.mjs
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  PASS ' + msg); }
  else { fail++; console.log('  FAIL ' + msg + (extra ? ' — ' + String(extra).slice(0, 300) : '')); }
};

function run(args) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'lib-sink-cases.mjs'), ...args], {
    encoding: 'utf8', cwd: HERE, maxBuffer: 64 * 1024 * 1024,
  });
  return { out: String(r.stdout || ''), err: String(r.stderr || ''), code: r.status };
}

console.log('\n## --json：纯 JSON + 结构齐全');
const j = run(['--json']);
ok(j.code === 0, 'dry-run 退出码 0', 'code=' + j.code + ' err=' + j.err.slice(0, 200));
let s = null, parseErr = '';
try { s = JSON.parse(j.out); } catch (e) { parseErr = e.message; }
ok(!!s, 'stdout 能整体解析成 JSON', parseErr || j.out.slice(0, 200));
ok(!j.out.includes('合计可沉淀'), 'JSON 里没有人读文案混进来');
if (s) {
  ok(s.mode === 'dry-run', 'mode=dry-run（没写库）', s.mode);
  ok(s.totals && typeof s.totals.unbound === 'number', 'totals.unbound 是数字', JSON.stringify(s.totals));
  ok(Array.isArray(s.projects), 'projects 是数组');
  ok(s.unboundReasons && typeof s.unboundReasons === 'object', 'unboundReasons 存在');

  const sumUnbound = s.projects.reduce((n, p) => n + (p.unbound || 0), 0);
  const sumFresh = s.projects.reduce((n, p) => n + (p.fresh || 0), 0);
  ok(sumUnbound === s.totals.unbound, 'Σprojects.unbound === totals.unbound', sumUnbound + ' vs ' + s.totals.unbound);
  ok(sumFresh === s.totals.fresh, 'Σprojects.fresh === totals.fresh', sumFresh + ' vs ' + s.totals.fresh);

  const items = s.projects.flatMap((p) => p.unboundItems || []);
  ok(items.every((u) => u && typeof u.title === 'string' && u.title && typeof u.reason === 'string' && u.reason),
    '每条待绑都带 title + reason', JSON.stringify(items.slice(0, 2)));
  const reasons = new Set(items.map((u) => u.reason));
  ok([...reasons].every((r) => (s.unboundReasons[r] || 0) > 0), '顶层原因分布覆盖每条待绑的原因', [...reasons].join(','));
}

console.log('\n## 不带 --json：人读文案照旧');
const h = run([]);
ok(h.out.includes('合计可沉淀'), '人读模式仍有合计行', h.out.slice(-200));
ok(h.code === 0, '人读模式退出码 0', 'code=' + h.code);

console.log('\n合计 ' + (pass + fail) + ' 项｜失败 ' + fail + '｜通过 ' + pass);
process.exit(fail ? 1 : 0);
