#!/usr/bin/env node
/**
 * module-map.mjs — 模块地图与跨域依赖棘轮（2026-12-20）
 *
 * 为什么需要：
 *   `src/` 顶层还有 652 个平铺文件，35 个子域目录是这些天一点点搬出来的。
 *   要对外的库能被人接手、能收 PR，第一件事是「域」说得清：谁属于哪个域、
 *   域和域之间允许怎么依赖。以前这份关系只活在人的脑子里，搬错方向没人拦得住。
 *
 * 这个脚本做三件事，都可重复跑：
 *   1. 数一遍现状：每个域多少文件、多少行，顶层还剩多少没归域；
 *   2. 算跨域依赖：把 src 里所有相对导入解析成「域 → 域」的边；
 *   3. 棘轮：边集落盘成基线，新边长出来就 exit 1，只许通过 --update 显式承认。
 *
 * 用法：
 *   node scripts/module-map.mjs             # 打印 + 刷新 docs/模块地图-20261220.md
 *   node scripts/module-map.mjs --check     # 只比对基线，长出新的跨域边就红
 *   node scripts/module-map.mjs --update    # 确认这批新边并写基线
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DOC = path.join(ROOT, 'docs', '模块地图-20261220.md');
const BASELINE = path.join(ROOT, 'docs', 'module-edges-baseline.json');
const ROOT_DOMAIN = '(根)';

const args = new Set(process.argv.slice(2));
const CHECK = args.has('--check');
const UPDATE = args.has('--update');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && p.endsWith('.js')) out.push(p);
  }
  return out;
}

function domainOf(abs) {
  const rel = path.relative(SRC, abs).split(path.sep);
  return rel.length === 1 ? ROOT_DOMAIN : rel[0];
}

const SPEC_RE = /(?:from\s*|import\s*\(\s*)['"]([^'"]+)['"]/g;

const files = walk(SRC);
const stats = new Map(); // domain -> {files, lines}
const edges = new Map(); // `${from}->${to}` -> Set(callsite)
let unresolved = 0;
const unresolvedSamples = [];

for (const abs of files) {
  const dom = domainOf(abs);
  const text = fs.readFileSync(abs, 'utf8');
  const s = stats.get(dom) || { files: 0, lines: 0 };
  s.files += 1;
  s.lines += text.split('\n').length;
  stats.set(dom, s);

  for (const m of text.matchAll(SPEC_RE)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;
    const target = path.resolve(path.dirname(abs), spec);
    if (!fs.existsSync(target)) { unresolved += 1; if (unresolvedSamples.length < 5) unresolvedSamples.push(path.relative(ROOT, abs) + ' -> ' + spec); continue; }
    const to = domainOf(target);
    if (to === dom) continue;
    const key = dom + '->' + to;
    if (!edges.has(key)) edges.set(key, new Set());
    edges.get(key).add(path.relative(ROOT, abs).split(path.sep).join('/'));
  }
}

const edgeList = [...edges.keys()].sort();
const domains = [...stats.keys()].sort();

// 谁被跨域依赖得最多：这些域其实是别人的「地基」，对外契约要稳，改动要先说
const inbound = new Map();
const outbound = new Map();
for (const [key, callers] of edges) {
  const [from, to] = key.split('->');
  inbound.set(to, (inbound.get(to) || 0) + callers.size);
  outbound.set(from, (outbound.get(from) || 0) + 1);
}

const rootFiles = stats.get(ROOT_DOMAIN)?.files || 0;
const rootLines = stats.get(ROOT_DOMAIN)?.lines || 0;

const lines = [
  '# 模块地图与跨域依赖（2026-12-20）',
  '',
  '> 这份文件由 `node scripts/module-map.mjs` 生成，别手改；要看口径改脚本。',
  '> 用途：对外给人接手时一眼看清「有哪些域、谁依赖谁、改动该落在哪个域」。',
  '',
  '## 现状',
  '',
  `- 域（含未归域的根目录）：**${domains.length}** 个`,
  `- 已归域文件：**${files.length - rootFiles}** 个，**${[...stats.entries()].filter(([d]) => d !== ROOT_DOMAIN).reduce((a, [, s]) => a + s.lines, 0)}** 行`,
  `- 仍平铺在 src 顶层：**${rootFiles}** 个文件，**${rootLines}** 行（待迁，按域逐个搬，不一次性大爆炸）`,
  `- 跨域依赖边：**${edgeList.length}** 条；解析不到的相对导入：**${unresolved}** 个`,
  '',
  '## 域清单（按文件数）',
  '',
  '| 域 | 文件 | 行 | 被别的域依赖（处） | 依赖别的域（个） |',
  '| --- | --- | --- | --- | --- |',
  ...[...domains]
    .sort((a, b) => stats.get(b).files - stats.get(a).files)
    .map(d => `| \`${d}\` | ${stats.get(d).files} | ${stats.get(d).lines} | ${inbound.get(d) || 0} | ${outbound.get(d) || 0} |`),
  '',
  '## 跨域依赖边',
  '',
  '| 从 | 到 | 调用点数 | 举例 |',
  '| --- | --- | --- | --- |',
  ...[...edges.entries()].sort().map(([k, callers]) => {
    const [from, to] = k.split('->');
    const sample = [...callers].slice(0, 3).map(c => '`' + c + '`').join('、');
    return `| \`${from}\` | \`${to}\` | ${callers.size} | ${sample} |`;
  }),
  '',
  '## 读法',
  '',
  '- **被依赖多**的域是对外的地基（例如 `dsh`、`core`、`state` 这类），它的导出是先给别人用的契约，改签名要先说，别顺手改。',
  '- **依赖别人多**的域是编排层（例如 `console-routes`、`autonomous`），它该只调别域的入口，不该反向被依赖。',
  '- 新长出一条跨域边要在本单里说清「为什么要这条边」；棘轮（`--check`）会拦没登记的新边，防止依赖关系偷偷变乱。',
  '',
];

if (unresolved) {
  lines.push('## 解析不到的相对导入（前 5）', '', ...unresolvedSamples.map(s => '- `' + s + '`'), '');
}

fs.writeFileSync(DOC, lines.join('\n'), 'utf8');

if (UPDATE) {
  fs.writeFileSync(BASELINE, JSON.stringify({ at: new Date().toISOString(), edges: edgeList }, null, 2) + '\n', 'utf8');
  console.log(`✓ 跨域边基线已更新：${edgeList.length} 条 → ${path.relative(ROOT, BASELINE)}`);
  process.exit(0);
}

if (CHECK) {
  if (!fs.existsSync(BASELINE)) {
    console.log('✗ 缺基线 docs/module-edges-baseline.json，先跑 node scripts/module-map.mjs --update');
    process.exit(1);
  }
  const base = new Set(JSON.parse(fs.readFileSync(BASELINE, 'utf8')).edges);
  const added = edgeList.filter(k => !base.has(k));
  const removed = [...base].filter(k => !edges.has(k));
  if (removed.length) console.log(`· 少了 ${removed.length} 条旧边（依赖变干净，基线可择机 --update 收掉）：${removed.slice(0, 5).join('、')}`);
  if (added.length) {
    console.log('✗ 长出了没登记的跨域依赖：');
    for (const k of added) console.log(`  ${k}   （调用点：${[...edges.get(k)].slice(0, 2).join('、')}）`);
    console.log('要么改掉，要么在这单里说明理由后跑 node scripts/module-map.mjs --update');
    process.exit(1);
  }
  console.log(`✓ 跨域依赖没长新边（${edgeList.length} 条，与基线一致）`);
  process.exit(0);
}

console.log(`域 ${domains.length} 个 / 顶层未归域 ${rootFiles} 个 / 跨域边 ${edgeList.length} 条 → ${path.relative(ROOT, DOC)}`);
