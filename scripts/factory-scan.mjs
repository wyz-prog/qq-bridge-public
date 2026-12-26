#!/usr/bin/env node
/**
 * 切刀工厂 · 工序 1：扫切点（CLI）。
 *
 * 过去每拆一颗巨石都是同一套手工动作——扫段、算依赖、判断哪族能整块搬。动作一样，只有参数不同，
 * 却每刀都要重来，人力线性堆积。这道工序把它机械化：真解析 AST，给出「段 / 依赖 / 风险 / 建议先切哪段」。
 *
 * 用法：
 *   node scripts/factory-scan.mjs <文件>          人类可读
 *   node scripts/factory-scan.mjs <文件> --json   机器可读（喂给 factory-cut）
 *   node scripts/factory-scan.mjs --hot           全仓最接近红线的 10 个文件
 *   node scripts/factory-scan.mjs <文件> --assert 额外列出「按源码文本断言这些符号」的地方
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanFile, findTextAssertions, planInnerCuts, CAP } from './factory-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const json = argv.includes('--json');
const hot = argv.includes('--hot');
const withAssert = argv.includes('--assert');
const target = argv.find((a) => !a.startsWith('--'));

let reports;
if (hot) {
  const all = [];
  for (const dir of ['src', 'scripts']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      if (!/\.(mjs|js|cjs)$/.test(f)) continue;
      const p = path.join(ROOT, dir, f);
      const n = fs.readFileSync(p, 'utf8').split(/\r?\n/).length;
      all.push({ p, n, cap: dir === 'src' ? CAP.src : CAP.scripts });
    }
  }
  reports = all.sort((a, b) => b.n / b.cap - a.n / a.cap).slice(0, 10).map((x) => scanFile(x.p));
} else if (target) {
  reports = [scanFile(path.resolve(ROOT, target))];
} else {
  console.error('用法：node scripts/factory-scan.mjs <文件> [--json|--assert] | --hot');
  process.exit(2);
}

if (json) {
  const strip = (r) => ({ ...r, raw: undefined, linesArr: undefined, segments: r.segments.map(({ node, ...x }) => x) });
  console.log(JSON.stringify(reports.length === 1 ? strip(reports[0]) : reports.map(strip), null, 2));
  process.exit(0);
}

const testerFiles = (() => {
  const out = [];
  for (const dir of ['scripts', 'src']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      if (!/\.(mjs|js)$/.test(f)) continue;
      if (/^factory-/.test(f) || f === 'test-factory.mjs') continue; // 工厂自身不算断言
      const p = path.join(ROOT, dir, f);
      if (p === reports[0]?.file) continue;
      out.push(p);
    }
  }
  return out;
})();

for (const r of reports) {
  if (r.error) { console.log(`\n■ ${r.rel}（${r.lines} 行）\n  ✗ ${r.error}`); continue; }
  console.log(`\n■ ${r.rel}  ${r.lines}/${r.cap} 行（${r.over > 0 ? '超线 ' + r.over : '离红线还差 ' + -r.over}）`);
  if (!r.candidates.length) { console.log('  没有 ≥20 行的顶层声明段（流程/注册型文件，需按步骤段切）'); }
  else {
    console.log('  段名'.padEnd(30) + '行数  风险   本文件依赖   说明');
    for (const c of r.candidates.slice(0, 12)) {
      const deps = c.depsLocal.length ? c.depsLocal.slice(0, 3).join(',') + (c.depsLocal.length > 3 ? '…' : '') : '—';
      console.log(`  ${c.name.padEnd(28).slice(0, 28)} ${String(c.lines).padStart(4)}  ${c.risk.padEnd(5)} ${deps.padEnd(12)} ${c.reason.slice(0, 66)}`);
    }
    const best = r.candidates.filter((c) => c.risk === 'low').sort((a, b) => b.lines - a.lines)[0];
    console.log(best ? `  → 建议先切：${best.name}（${best.lines} 行，零本文件依赖）` : '  → 无 low 风险段：按族整块搬（人工定族），或先补 export');
  }
  // 巨型函数形态：函数自己几百行，顶层没东西可搬 —— 直接给 factory-inner 的切点与命令
  const innerPlan = planInnerCuts(r.file);
  if (innerPlan.proposals.length) {
    console.log('  巨型函数切法（第三把刀 factory-inner）：');
    for (const c of innerPlan.proposals) {
      console.log(`    · ${c.fn}（${c.fnLines} 行）→ 可切 L${c.startLine}-L${c.endLine}（${c.lines} 行，env ${c.env} 个含函数内局部 ${c.innerEnv} 个${c.returns.length ? `，带回 ${c.returns.join(',')}` : ''}）`);
      console.log(`      ${c.command}`);
    }
  }
  // 被考虑过但切不了的也要说一声，否则人还得自己再判断一遍「是不是工具漏了」
  for (const s of innerPlan.skipped.slice(0, 3)) {
    console.log(`    · ${s.fn}（${s.fnLines} 行）→ 工具判不可切：${s.reason}`);
  }
  if (withAssert) {
    const lows = r.candidates.filter((c) => c.risk === 'low');
    for (const c of lows) {
      const hits = findTextAssertions(c.name, testerFiles, ROOT, r.rel);
      if (hits.length) {
        console.log(`  ⚠ ${c.name} 被 ${hits.length} 处按源码文本断言（搬走会假红）：`);
        for (const h of hits.slice(0, 3)) console.log(`      ${h.file}:${h.where[0].line}  ${h.where[0].text.slice(0, 100)}`);
      }
    }
  }
}