#!/usr/bin/env node
// 删除 / 批量改闸（2026-12-18）：AGENTS.md 里「删文件、批量改要先问」这条一直只能靠人。
//
// 能机器判的部分很清楚：**这一笔到底删了什么、改了多少**。所以判两件事：
//   ① 删文件 —— 暂存区里有删除，说明里必须提到「删」或具体文件名（证明不是顺手删的）；
//   ② 批量改 —— 一次改到 BULK_FILES 个以上文件，说明里必须提到「批量」或文件数；
//   ③ 删测试 —— 删 `scripts/test-*.mjs` 一律要求说明写明「删测试」：AGENTS.md 明令不许为过门禁删测试，
//      真要删也得留一句为什么（口径是「留痕」，不是「禁止」）。
// 与 change-risk-gate 分工：那个管「动了哪些敏感路径」，这个管「动作有多大」。
//
// 用法：
//   node scripts/bulk-change-gate.mjs --staged
//   node scripts/bulk-change-gate.mjs --status "D\tsrc/a.js|M\tb.js"   # 自测/预演
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BULK_FILES = 8;

/** 解析 `git diff --name-status` 输出：`D\tsrc/a.js` / `M\tb.js` / `R100\told\tnew`。 */
export function parseStatus(text) {
  const rows = [];
  for (const line of String(text).split('\n')) {
    const s = line.trim();
    if (!s) continue;
    const parts = s.split('\t');
    const code = parts[0][0];
    const file = parts[parts.length - 1];
    if (!file) continue;
    rows.push({ code, file: file.replace(/\\/g, '/') });
  }
  return rows;
}

/** 说明文本里有没有「说了这件事」的证据。 */
export function batchText(doc) {
  if (!doc) return '';
  return [doc.why, doc.how, doc.verify, doc.title].filter(Boolean).join('\n');
}

/**
 * 判这一笔是否越线。
 * @param {{rows:Array<{code:string,file:string}>, text:string, bulkFiles?:number}} input
 * @returns {{ok:boolean, problems:string[], deletions:string[], tests:boolean, bulk:boolean, count:number}}
 */
export function evaluate({ rows, text, bulkFiles = BULK_FILES }) {
  const problems = [];
  const deletions = rows.filter((r) => r.code === 'D').map((r) => r.file);
  const count = rows.length;
  const bulk = count >= bulkFiles;
  const tests = deletions.some((f) => /(^|\/)test-.*\.mjs$/.test(f));

  if (deletions.length) {
    const named = deletions.some((f) => text.includes(f) || text.includes(path.basename(f)));
    const said = /删|删除/.test(text);
    if (!said && !named) {
      problems.push(`删了 ${deletions.length} 个文件（${deletions.slice(0, 3).join(', ')}${deletions.length > 3 ? ' …' : ''}），说明里既没提「删」也没点名文件`);
    }
  }
  if (bulk && !/批量|批改/.test(text) && !text.includes(String(count))) {
    problems.push(`一笔改了 ${count} 个文件（阈值 ${bulkFiles}），说明里没提「批量」也没写文件数`);
  }
  if (tests && !/删测试/.test(text)) {
    problems.push('删了测试文件：说明里必须写「删测试」和为什么（AGENTS.md：不许为过门禁删测试）');
  }
  return { ok: problems.length === 0, problems, deletions, tests, bulk, count };
}

export function readBatchDoc(root, env = process.env) {
  const p = String(env.COMMIT_BATCH ?? '').trim();
  if (!p) return null;
  const abs = path.isAbsolute(p) ? p : path.join(root, p);
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
}

function stagedStatus(root) {
  return execFileSync('git', ['diff', '--cached', '--name-status', '--diff-filter=ACDMRT'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
}

function main() {
  const argv = process.argv.slice(2);
  const argOf = (n) => {
    const i = argv.indexOf(n);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
    const pre = argv.find((a) => a.startsWith(`${n}=`));
    return pre ? pre.slice(n.length + 1) : null;
  };
  const root = path.resolve(argOf('--root') || ROOT);

  const raw = argOf('--status') ? argOf('--status').replace(/\|/g, '\n') : stagedStatus(root);
  const rows = parseStatus(raw);
  if (!rows.length) return 0;

  const text = batchText(readBatchDoc(root));
  const r = evaluate({ rows, text });

  if (argv.includes('--json')) {
    console.log(JSON.stringify(r, null, 2));
    return r.ok ? 0 : 1;
  }
  if (r.ok) {
    const bits = [];
    if (r.deletions.length) bits.push(`删 ${r.deletions.length}`);
    if (r.bulk) bits.push(`批量 ${r.count}`);
    if (bits.length) console.log(`  [动作大小] ${bits.join(' / ')} · 说明已交代 ✓`);
    return 0;
  }
  console.log('');
  console.log('【删除/批量闸】这一笔的动作比平时大，需要一句交代：');
  for (const p of r.problems) console.log(`  · ${p}`);
  console.log('做法：在 COMMIT_BATCH 的 why/how 里写清删了什么/为什么批量改，再提交。');
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}