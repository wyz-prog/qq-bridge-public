#!/usr/bin/env node
// ADR 闭环审计：索引只解决「有哪些决策」，解决不了「决策还被人用着吗、半年后还有人复核吗」。
//
// 三条判据：
//   ① 被引用 —— ADR 编号要在 src/ scripts/ docs/(除 adr) 里真的被提到；一篇都没人提的，
//      多半是写的时候热闹、落地时走偏，得回头补引用或标废弃；
//   ② 不断链 —— 「关联：」里写的路径必须真的存在（带 * 的通配不算）；
//   ③ 有复核 —— 复核台账 state/adr-reviews.jsonl 有记录就用它，没有就退回文件 mtime；
//      超过 180 天算陈旧（只报不拦，避免历史一次性全红）。
//
// 用法：
//   node scripts/adr-audit.mjs                 # 打报表
//   node scripts/adr-audit.mjs --json          # 给脚本读
//   node scripts/adr-audit.mjs --check         # 断链 or 孤儿比基线多 → exit 1
//   node scripts/adr-audit.mjs --baseline      # 把当前孤儿数记成基线（新增孤儿才拦）
//   node scripts/adr-audit.mjs --review 0073   # 记一次复核（追加台账，不改 ADR 正文）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { listAdrs } from './adr-index.mjs';
import { isRelatedPath, isRuntimePath } from './lib/adr-related.mjs';

const ROOT_DEFAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STALE_DAYS = 180;
const REF_SCAN_DIRS = ['src', 'scripts', 'docs'];
const SCAN_EXT = /\.(js|mjs|cjs|ts|md|json|jsonl)$/i;

export const auditPaths = (root) => ({
  root,
  adrDir: path.join(root, 'docs', 'adr'),
  ledger: path.join(root, 'state', 'adr-reviews.jsonl'),
  baseline: path.join(root, 'state', 'adr-audit-baseline.json'),
});

/** 扫 src/ scripts/ docs/ 里对 ADR 编号的引用（docs/adr 自己不算，自己引自己没意义）。 */
export function scanReferences(root, dirs = REF_SCAN_DIRS) {
  const refs = new Map();
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.git' || e.name === 'adr') continue;
        walk(p);
        continue;
      }
      if (!SCAN_EXT.test(e.name)) continue;
      let text;
      try {
        text = fs.readFileSync(p, 'utf8');
      } catch {
        continue;
      }
      if (!text.includes('ADR')) continue;
      for (const m of text.matchAll(/ADR[-\s]?(\d{4})/g)) {
        const num = m[1];
        if (!refs.has(num)) refs.set(num, new Set());
        refs.get(num).add(path.relative(root, p).split(path.sep).join('/'));
      }
    }
  };
  for (const d of dirs) walk(path.join(root, d));
  return refs;
}

/** 「关联：」里的路径是否都在（带 * 的、ADR 编号、裸文件名不算断链）。
 *  2026-12-21：口径统一到 lib/adr-related.mjs——带域前缀的文件才算链接；
 *  以前这里「只要 .js 就算」会把 `bridge.js`、`scanLayering()` 也当断链，和 docs 判据判不到一块去。 */
export function brokenRelated(adr) {
  const raw = String(adr.related || '');
  const out = [];
  for (const m of raw.matchAll(/`([^`]+)`/g)) {
    const p = m[1].trim();
    if (!isRelatedPath(p)) continue;
    // 运行态产物（state/、logs/）本来就不入库，干净检出里必然不存在 ——
    // 那不是"决策脱钩"，指向它恰恰说明决策落成了产物。2026-12-19 CI 就是被
    // ADR 0049 里的 state/experience/tech-policy.json 判成断链红的，本地有 state/ 所以一直绿。
    if (isRuntimePath(p)) continue;
    out.push(p);
  }
  return out;
}

export function readReviewLedger(file) {
  const map = new Map();
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return map;
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || !row.num) continue;
    const at = Date.parse(row.iso || '');
    if (!Number.isFinite(at)) continue;
    if (!map.has(row.num) || at > map.get(row.num)) map.set(row.num, at);
  }
  return map;
}

export function appendReview(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
}

/**
 * 审计一批 ADR。
 * @param {{root?:string, now?:number, staleDays?:number}} opt
 */
export function auditAdrs(opt = {}) {
  const root = opt.root || ROOT_DEFAULT;
  const now = opt.now ?? Date.now();
  const staleDays = opt.staleDays ?? STALE_DAYS;
  const { adrDir, ledger, baseline } = auditPaths(root);
  const adrs = listAdrs(adrDir);
  const refs = scanReferences(root);
  const reviews = readReviewLedger(ledger);

  const orphans = [];
  const stale = [];
  const broken = [];
  const codeless = [];
  for (const a of adrs) {
    const adrFile = path.join(adrDir, a.file);
    const body = fs.readFileSync(adrFile, 'utf8');
    // 「- 代码：无」= 纯决策（结论是不做某事 / 只给排序和借鉴），本来就不该有被引用的代码。
    // 这类不能算孤儿，否则「决定不上线」这种正确的决策永远红着。
    const isCodeless = /^-\s*代码：无/m.test(body);
    if (isCodeless) codeless.push(a.num);

    const used = refs.get(a.num);
    if (!isCodeless && (!used || used.size === 0)) orphans.push(a.num);

    for (const p of brokenRelated(a)) {
      // 关联里常写成裸文件名（`bridge.js`），依次在根、src、scripts 下找；都没有才算断链
      const hit = [p, path.join('src', p), path.join('scripts', p)].some((c) => fs.existsSync(path.join(root, c)));
      if (!hit) broken.push({ num: a.num, path: p });
    }

    const fileAt = fs.statSync(adrFile).mtimeMs;
    const last = Math.max(reviews.get(a.num) ?? 0, fileAt);
    const days = Math.floor((now - last) / 86400000);
    if (days > staleDays) stale.push({ num: a.num, days });
  }

  let base = null;
  try {
    base = JSON.parse(fs.readFileSync(baseline, 'utf8'));
  } catch {
    base = null;
  }
  const baseOrphans = Array.isArray(base?.orphans) ? base.orphans : null;
  const newOrphans = baseOrphans ? orphans.filter((n) => !baseOrphans.includes(n)) : [];

  return {
    total: adrs.length,
    codeless,
    orphans,
    newOrphans,
    stale: stale.sort((a, b) => b.days - a.days),
    broken,
    baselineOrphans: baseOrphans,
    ok: broken.length === 0 && newOrphans.length === 0,
  };
}

export function writeBaseline(root, report) {
  const { baseline } = auditPaths(root);
  fs.mkdirSync(path.dirname(baseline), { recursive: true });
  const payload = {
    at: Date.now(),
    iso: new Date().toISOString(),
    total: report.total,
    orphans: report.orphans,
    note: '孤儿基线：这里的编号允许暂时没人引用；新增孤儿会被 --check 拦。清了就 --baseline 重记。',
  };
  fs.writeFileSync(baseline, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return baseline;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const rootArg = argv.find((a) => a.startsWith('--root='));
  const root = rootArg ? path.resolve(rootArg.slice('--root='.length)) : ROOT_DEFAULT;
  const { ledger } = auditPaths(root);

  if (argv.includes('--review')) {
    const num = String(argv[argv.indexOf('--review') + 1] || '').replace(/^ADR[-\s]?/i, '');
    if (!/^\d{4}$/.test(num)) {
      console.error('[adr-audit] --review 要跟四位编号，例如 --review 0073');
      process.exit(2);
    }
    const noteIdx = argv.indexOf('--note');
    const row = { num, iso: new Date().toISOString(), note: noteIdx > -1 ? String(argv[noteIdx + 1] || '') : '' };
    appendReview(ledger, row);
    console.log(`[adr-audit] ✓ 复核已记 ${num}（${row.iso.slice(0, 10)}）`);
    process.exit(0);
  }

  const report = auditAdrs({ root });

  if (argv.includes('--baseline')) {
    const f = writeBaseline(root, report);
    console.log(`[adr-audit] ✓ 基线已记：${report.orphans.length} 个孤儿（${f}）`);
    process.exit(0);
  }

  if (argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  console.log(`[adr-audit] ADR ${report.total} 篇 ｜ 孤儿 ${report.orphans.length} ｜ 纯决策 ${report.codeless.length} ｜ 断链 ${report.broken.length} ｜ 陈旧 >180 天 ${report.stale.length}`);
  if (report.codeless.length) console.log(`  纯决策（「- 代码：无」，本来不该有引用）：${report.codeless.join(', ')}`);
  if (report.orphans.length) {
    const extra = report.newOrphans.length ? `，其中新增 ${report.newOrphans.join(', ')}` : '';
    console.log(`  孤儿（没人引用）：${report.orphans.join(', ')}${extra}`);
  }
  if (report.broken.length) {
    for (const b of report.broken) console.log(`  ✗ 断链：${b.num} 关联里写的 ${b.path} 不存在`);
  }
  if (report.stale.length) {
    const top = report.stale.slice(0, 5).map((s) => `${s.num}(${s.days}天)`).join(', ');
    console.log(`  陈旧（只报不拦，跑 --review 记账即可清）：${top}`);
  }
  if (argv.includes('--check')) {
    if (!report.ok) {
      console.log('[adr-audit] ✗ 拦下：修断链或补引用，孤儿确实该留就 --baseline 重记');
      process.exit(1);
    }
    console.log('[adr-audit] ✓ 没新增孤儿、没断链');
  }
}