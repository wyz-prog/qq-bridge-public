#!/usr/bin/env node
/**
 * 测试登记棘轮闸（2026-12-22）。
 *
 * 现场：`scripts/` 下有 842 个 test-*.mjs，而 coverage-gate 的三张清单
 * （TEST_FILES 207 / WHITEBOX_FILES 1 / ISOLATED_FILES 1）只覆盖 209 个。
 * 剩下 600 多个从来没进过任何一次批跑——它们绿不绿没人知道，红了也没人看见。
 * 实证：test-key-hint.mjs 断言写死了已改名的工具（qq_send_message），
 * 28 通过 1 失败地躺了很久，因为不在 TEST_FILES 里，CI 从不跑它。
 *
 * 为什么用棘轮而不是一次补齐：600 多个存量逐个登记会让覆盖率批跑从 12 分钟涨到不可用，
 * 而且大部分是写死本机路径、连本机端口的历史测试，直接挂上去等于把 CI 打红。
 * 棘轮问的是**这一笔有没有新造一个没人跑的测试**：新写测试却不登记 = 又埋一颗。
 *
 * 判据（只看本笔新增的测试文件）：
 *   ① 出现在 coverage-gate.mjs 的 TEST_FILES / WHITEBOX_FILES / ISOLATED_FILES 任一清单里；或
 *   ② 在 scripts/test-registry-allow.json 里显式豁免，并写清理由（不许空理由）。
 * 存量不追溯——这条闸只往前管。
 *
 * 两条 fail-closed 纪律（2026-12-22 审查挑出后修，都是「该红时绿」）：
 *   · git 命令失败时**不许**当成「本笔没有新增」：拿不到清单就红，宁可拦。
 *   · 判「这是不是测试」读的是**这一笔要提交的内容**（暂存区 :0:path / 该 commit 的 blob），
 *     不是工作树磁盘文件；否则「git add 之后把文件删掉或删掉 node:test 导入」就能绕过。
 *
 * 用法：
 *   node scripts/test-registry-gate.mjs              看暂存区新增（pre-commit 用）
 *   node scripts/test-registry-gate.mjs --commit=X   看某一笔新增（复核历史用）
 *   node scripts/test-registry-gate.mjs --json       机器读
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const commitAt = argv.findIndex((a) => a.startsWith('--commit'));
const COMMIT = commitAt >= 0 ? (argv[commitAt].includes('=') ? argv[commitAt].split('=')[1] : argv[commitAt + 1]) : '';
const GATE = 'scripts/coverage-gate.mjs';
const ALLOW = 'scripts/test-registry-allow.json';
const TEST_RE = /^scripts\/test-[^/]+\.mjs$/;

/** 跑 git：区分「成功但没有输出」与「命令失败」，后者绝不能被当成空结果。 */
function gitRun(args) {
  try {
    return { ok: true, out: execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim() };
  } catch (e) {
    return { ok: false, out: '', err: String((e.stderr || e.message || '')).trim().split('\n')[0] };
  }
}

/** 从 coverage-gate.mjs 源码里抠三张清单的路径（不 import：那个文件是 CLI，import 会带走一堆初始化）。 */
function registeredFiles() {
  const src = fs.readFileSync(path.join(ROOT, GATE), 'utf8');
  const out = new Set();
  for (const key of ['TEST_FILES', 'WHITEBOX_FILES', 'ISOLATED_FILES']) {
    const m = src.match(new RegExp(`${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`));
    if (!m) continue;
    for (const hit of m[1].matchAll(/['"](scripts\/test-[^'"]+\.mjs)['"]/g)) out.add(hit[1]);
  }
  return out;
}

function allowed() {
  const p = path.join(ROOT, ALLOW);
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')).allow || {};
  } catch {
    return {};
  }
}

/**
 * 文件名不是类型：scripts/ 下有一堆「以 test- 开头但不是测试」的闸本体
 * （test-registry-gate / test-factory / test-impl-dirty-check / test-fixture-hostpath-check…），
 * 它们跑起来是 CLI，不做断言。2026-12-22 第一次提交时这道闸就把自己拦了。
 * 真正的判据是「用不用 node:test」，而且要看**要提交的那份内容**：
 * 暂存区用 `:0:<path>`（索引里的 blob），--commit 用 `<commit>:<path>`。
 */
function stagedContent(rel) {
  const spec = COMMIT ? `${COMMIT}:${rel}` : `:0:${rel}`;
  const r = gitRun(['show', spec]);
  if (!r.ok) return { error: `取不到要提交的内容（git show ${spec}：${r.err}）` };
  return { text: r.out };
}

function looksLikeTest(text) {
  return /from\s+['"]node:test['"]|require\(\s*['"]node:test['"]\s*\)/.test(String(text || '').slice(0, 8000));
}

const listArgs = COMMIT
  ? ['show', '--name-only', '--diff-filter=A', '--pretty=format:', COMMIT]
  : ['diff', '--cached', '--name-only', '--diff-filter=A'];
const listed = gitRun(listArgs);
const added = listed.ok ? listed.out.split('\n').map((s) => s.trim()).filter(Boolean) : [];

const registered = registeredFiles();
const allow = allowed();

const candidates = added.filter((f) => TEST_RE.test(f));
const fresh = [];
const skipped = [];
const unreadable = [];
for (const f of candidates) {
  const c = stagedContent(f);
  if (c.error) { unreadable.push(`${f}：${c.error}`); continue; }
  if (looksLikeTest(c.text)) fresh.push(f);
  else skipped.push(f);
}

const unregistered = fresh.filter((f) => !registered.has(f) && !allow[f]);
const badAllow = Object.keys(allow).filter((k) => !String(allow[k] || '').trim());
const red = unregistered.length + badAllow.length + unreadable.length + (listed.ok ? 0 : 1);

if (JSON_OUT) {
  console.log(JSON.stringify({
    ok: red === 0, listedOk: listed.ok, listedErr: listed.err || '', added: added.length,
    fresh, skipped, unregistered, badAllow, unreadable, registeredTotal: registered.size,
  }, null, 2));
} else {
  if (!listed.ok) {
    console.log(`  ✗ [test-registry] 拿不到本笔新增清单（${listArgs.join(' ')}）：${listed.err || '未知错误'}`);
    console.log('  这一条不能当「没有新增测试」放行——fail-open 比没装闸更坏。');
  }
  for (const u of unreadable) console.log(`  ✗ [test-registry] ${u}（读不到内容就不能判它是不是测试，按未登记算）`);
  if (unregistered.length) {
    for (const f of unregistered) console.log(`  ✗ [test-registry] ${f} 新增了却没登记：它不会进任何一次批跑，红绿没人知道`);
    console.log('  两种收口：① 加进 scripts/coverage-gate.mjs 的 TEST_FILES（会在覆盖率批里跑）；');
    console.log(`             ② 加进 ${ALLOW} 的 allow，写清「为什么它不该进批跑」（不接受空理由）。`);
  }
  if (badAllow.length) {
    for (const k of badAllow) console.log(`  ✗ [test-registry] ${ALLOW} 里 ${k} 没有写理由`);
  }
  const head = red ? `${red} 项未过` : '全过';
  const skipNote = skipped.length ? ` / 同名但不是测试的 ${skipped.length} 个（不用 node:test，跳过：${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? ' …' : ''}）` : '';
  console.log(`[test-registry] ${head}（本笔新增文件 ${added.length} 个 / 其中测试 ${fresh.length} 个 / 已登记共 ${registered.size} 个${COMMIT ? ` / 看的是 ${COMMIT}` : ' / 看的是暂存区'}${skipNote}）`);
}
process.exit(red === 0 ? 0 : 1);
