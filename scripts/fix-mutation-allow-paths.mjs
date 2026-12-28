#!/usr/bin/env node
// 搬家后修白名单：node scripts/fix-mutation-allow-paths.mjs [--apply]
// 默认 dry-run 只报告；--apply 才写。改完务必跑 node scripts/mutation-smoke.mjs 复核。
import fs from 'node:fs';
import path from 'node:path';
import { buildBasenameIndex, planAllowFixes, rewriteModules } from './lib/allow-path-fix.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ALLOW = path.join(ROOT, 'scripts/mutation-allow.json');
const apply = process.argv.includes('--apply');

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith('.js')) acc.push(path.relative(ROOT, p).split(path.sep).join('/'));
  }
  return acc;
}

const srcDir = path.join(ROOT, 'src');
const index = buildBasenameIndex(fs.existsSync(srcDir) ? walk(srcDir) : []);
const text = fs.readFileSync(ALLOW, 'utf8');
const data = JSON.parse(text);
const { ok, fixes, ambiguous, missing } = planAllowFixes(data.entries, {
  index,
  exists: (m) => fs.existsSync(path.join(ROOT, m)),
});

console.log(`白名单 ${data.entries.length} 条：有效 ${ok.length} / 可修 ${fixes.length} / 有歧义 ${ambiguous.length} / 找不到 ${missing.length}`);
fixes.forEach((f) => console.log(`  ✓ ${f.from} → ${f.to}`));
ambiguous.forEach((a) => console.log(`  ? ${a.module} 命中 ${a.cands.length} 处：${a.cands.join(', ')}`));
missing.forEach((m) => console.log(`  ✗ ${m.module} 在 src 下找不到同名文件`));

if (!apply) { console.log('dry-run（加 --apply 才写）'); process.exit(0); }
if (ambiguous.length || missing.length) { console.log('有歧义或找不到，不写；先人工确认'); process.exit(1); }
if (!fixes.length) { console.log('无需修改'); process.exit(0); }
const out = rewriteModules(text, fixes);
const still = JSON.parse(out).entries.filter((e) => !fs.existsSync(path.join(ROOT, e.module)));
if (still.length) { console.log(`改写后仍有 ${still.length} 条不存在，不写`); process.exit(1); }
fs.writeFileSync(ALLOW, out, 'utf8');
console.log(`已写回 ${Buffer.byteLength(out, 'utf8')} B；记得跑 node scripts/mutation-smoke.mjs 复核`);
void ok;