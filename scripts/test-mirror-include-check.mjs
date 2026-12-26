#!/usr/bin/env node
/**
 * test-mirror-include-check：证明这条判据能判红。
 * 判据只会在"真有缺口"时红，所以自测必须把缺口造出来：
 *   ① 原样 → 绿
 *   ② 从 INCLUDE 删掉 'data/judge' → 红，且输出点名 data/judge/gold-20.jsonl
 *   ③ 从 INCLUDE 删掉 'HANDOFF.md' → 红，且点 HANDOFF.md
 *   ④ 把 INCLUDE 整段删掉 → 退出码 2（判据自身失效也要响，不能静默绿）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'scripts', 'mirror-push.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirc-'));

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? `　${extra}` : ''}`); }
};

const orig = fs.readFileSync(SRC, 'utf8');

function runWith(text, tag) {
  const f = path.join(tmp, `mirror-push-${tag}.mjs`);
  fs.writeFileSync(f, text);
  return spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mirror-include-check.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, MIRROR_SRC: f },
  });
}

// ① 原样应绿
{
  const r = runWith(orig, 'orig');
  ok('原样跑：退出 0', r.status === 0, `status=${r.status}`);
  ok('原样跑：报"都在镜像边界内"', /都在镜像边界内/.test(r.stdout), r.stdout.slice(-200));
}

// ② 删掉 data/judge 条目
{
  const cut = orig.replace(/\n\s*'data\/judge',/, '');
  ok('删 data/judge 后源码确实变了', cut !== orig);
  const r = runWith(cut, 'nojudge');
  ok('缺 data/judge：退出 1', r.status === 1, `status=${r.status}`);
  ok('缺 data/judge：输出点名 data/judge/gold-20.jsonl', /data\/judge\/gold-20\.jsonl/.test(r.stdout), r.stdout.slice(-300));
}

// ③ 删掉 HANDOFF.md 条目
{
  const cut = orig.replace(/'HANDOFF\.md',\s*'handoff',/, "'handoff',");
  ok('删 HANDOFF.md 后源码确实变了', cut !== orig);
  const r = runWith(cut, 'nohandoff');
  ok('缺 HANDOFF.md：退出 1', r.status === 1, `status=${r.status}`);
  ok('缺 HANDOFF.md：输出点名 HANDOFF.md', /· HANDOFF\.md/.test(r.stdout), r.stdout.slice(-300));
}

// ④ INCLUDE 整段没了 → 2，不是 0
{
  const r = runWith("const NOTHING = [];\n", 'noinclude');
  ok('没有 INCLUDE：退出 2', r.status === 2, `status=${r.status}`);
  ok('没有 INCLUDE：明说判据自身失效', /判据自身失效/.test(r.stdout), r.stdout.slice(-200));
}

// ⑤ --json 可机读
{
  const f = path.join(tmp, 'mirror-push-json.mjs');
  fs.writeFileSync(f, orig.replace(/\n\s*'data\/judge',/, ''));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mirror-include-check.mjs'), '--json'], {
    encoding: 'utf8',
    env: { ...process.env, MIRROR_SRC: f },
  });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* noop */ }
  ok('--json 输出可解析', Boolean(j), r.stdout.slice(0, 120));
  ok('--json 里 missing 点名 data/judge/gold-20.jsonl',
    Boolean(j) && j.missing.some((m) => m.path === 'data/judge/gold-20.jsonl'), JSON.stringify(j && j.missing));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);