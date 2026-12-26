#!/usr/bin/env node
/**
 * 钩子覆盖闸（2026-12-18，自动防线）。
 *
 * 起因：十五道提交闸全靠 `.githooks/pre-commit` 里那几行 `node scripts/xxx.mjs` 串起来，
 * 但这层「串联」本身没有任何东西守着——改钩子时手一滑删掉一行、把 `|| fail=1` 去掉、
 * 或者改了脚本文件名忘了改钩子，闸就静默消失，而且**一切照绿**：闸不在，谁也不会报错。
 * 这跟 `gate-receipt` 补的「闸崩了要留痕」不同：那是事后记账，这里是事前断言「闸还在、还接着退出码」。
 *
 * 判据三条（对 docs/required-gates.json 里每一条）：
 *   ① script 文件在仓库里存在；
 *   ② `.githooks/pre-commit` 的代码行里出现 `node scripts/<script>`；
 *   ③ 该行（或紧随其后 3 行内）有 `|| fail=1` / `|| exit 1`——只有真的能把提交拦下来才算闸，
 *      写成 `|| true` 的等于摆设，明确判红。
 *
 * 用法：
 *   node scripts/hook-coverage-check.mjs                 检查
 *   node scripts/hook-coverage-check.mjs --json          机器读
 *   node scripts/hook-coverage-check.mjs --root <dir>    指定仓库根（测试用）
 */
import fs from 'node:fs';
import path from 'node:path';

export const HOOK = '.githooks/pre-commit';
export const MSG_HOOK = '.githooks/commit-msg';
export const SPEC = 'docs/required-gates.json';

/**
 * 副钩子（commit-msg）里必须还在跑的东西。v5.118 加：
 * 提交说明的模糊断言检查放在 commit-msg，不在 pre-commit 清单里；
 * 但「不在清单里」不等于可以悄悄删掉，这里单列一条盯着。
 */
export const MSG_NEEDLES = [
  { id: 'commit-msg/hedge', needle: 'hedge-lint.mjs --msg', why: '提交说明里没锚的模糊断言要拦（v5.118）' },
];

/** 检查副钩子；text 不传就读磁盘上的 .githooks/commit-msg */
export function checkMsgHook({ root = '.', text } = {}) {
  const p = path.resolve(root, MSG_HOOK);
  const raw = text != null ? text : fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const lines = codeLines(raw);
  const results = MSG_NEEDLES.map((n) => {
    const hits = lines.filter((l) => l.text.includes(n.needle));
    if (!hits.length) return { id: n.id, ok: false, why: `${MSG_HOOK} 里没有 \`${n.needle}\`：${n.why}`, line: 0 };
    for (const h of hits) {
      const win = lines.filter((l) => l.no >= h.no && l.no <= h.no + BLOCK_WINDOW).map((l) => l.text).join('\n');
      if (FAIL_TAIL.test(win)) return { id: n.id, ok: true, why: '在跑，且能拒绝提交', line: h.no };
    }
    return { id: n.id, ok: false, why: '在跑，但周围没有 fail=1 / exit 1——失败也拦不住', line: hits[0].no };
  });
  return { ok: results.every((r) => r.ok), total: results.length, bad: results.filter((r) => !r.ok), results };
}
// 两种接法都算「拦得住」：`cmd || fail=1`，或 `if ! cmd; then ... fail=1; fi`（secret-scan 用后者）。
export const FAIL_TAIL = /\b(fail=1|exit\s+1)\b/;
export const BLOCK_WINDOW = 6;

/** 去掉注释行与行尾注释，避免「注释里提到 node scripts/x」被当成还在跑。 */
export function codeLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l, i) => ({ no: i + 1, text: l }))
    .filter((l) => !/^\s*#/.test(l.text))
    .map((l) => ({ no: l.no, text: l.text.replace(/(^|\s)#.*$/, '') }));
}

export function readSpec(root = '.') {
  const p = path.resolve(root, SPEC);
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  const gates = Array.isArray(raw) ? raw : raw.gates;
  if (!Array.isArray(gates)) throw new Error(`${SPEC} 缺 gates 数组`);
  return gates;
}

/** 一条闸的判定；返回 {id, ok, why, line} */
export function checkGate(gate, lines, root = '.') {
  const id = gate.id;
  const script = String(gate.script || '');
  const out = { id, ok: false, why: '', line: 0 };
  if (!script) return { ...out, why: 'spec 里没写 script' };
  if (!fs.existsSync(path.resolve(root, script))) return { ...out, why: `脚本不存在：${script}` };
  const needle = script.replace(/\\/g, '/').replace(/^\.\//, '');
  const hits = lines.filter((l) => l.text.includes(needle) && /(^|\s)node\s/.test(l.text));
  if (!hits.length) return { ...out, why: `钩子里没有 \`node ${needle}\`（闸被删或改名了）` };
  for (const h of hits) {
    const window = lines.filter((l) => l.no >= h.no && l.no <= h.no + BLOCK_WINDOW).map((l) => l.text).join('\n');
    if (FAIL_TAIL.test(window)) return { id, ok: true, why: '在跑，且能把提交拦下来', line: h.no };
  }
  return { ...out, line: hits[0].no, why: '在跑，但周围没有 fail=1 / exit 1——失败也拦不住提交' };
}

export function runCheck({ root = '.', gates, hookText, msgHookText, checkMsg = false } = {}) {
  const list = gates || readSpec(root);
  const text = hookText != null ? hookText : fs.readFileSync(path.resolve(root, HOOK), 'utf8');
  const lines = codeLines(text);
  const results = list.map((g) => checkGate(g, lines, root));
  const msg = checkMsg ? checkMsgHook({ root, text: msgHookText }) : { ok: true, total: 0, bad: [], results: [] };
  const all = [...results, ...msg.results];
  return { ok: all.every((r) => r.ok), total: all.length, bad: all.filter((r) => !r.ok), results: all };
}

function argOf(name, fallback) {
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

// 只按文件名精确判定，别用 endsWith——test-hook-coverage-check.mjs 也以它结尾，会误触发 CLI 并 process.exit。
if (path.basename(process.argv[1] || '') === 'hook-coverage-check.mjs') {
  const root = argOf('--root', process.cwd());
  const json = process.argv.includes('--json');
  let r;
  try {
    r = runCheck({ root, checkMsg: true });
  } catch (e) {
    console.error(`[钩子覆盖] 读不了 ${SPEC} / ${HOOK} / ${MSG_HOOK}：${e.message}`);
    process.exit(2);
  }
  if (json) {
    console.log(JSON.stringify(r, null, 2));
  } else if (r.ok) {
    console.log(`[钩子覆盖] ✅ ${r.total} 道闸都在，且都接 fail=1`);
  } else {
    console.error(`[钩子覆盖] ❌ ${r.bad.length}/${r.total} 道有问题：`);
    for (const b of r.bad) console.error(`  · ${b.id}（${b.line ? `第 ${b.line} 行` : '—'}）：${b.why}`);
  }
  process.exit(r.ok ? 0 : 1);
}