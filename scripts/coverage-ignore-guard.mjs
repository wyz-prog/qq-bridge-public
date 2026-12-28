#!/usr/bin/env node
// 覆盖率豁免闸（2026-12-20）——「这一行 CI 永远走不到」必须写清、必须有账。
//
// 为什么有这道闸：
//   2026-12-20 的 CI 红在 bridge-stage-10.js 行覆盖 78.07→76.91、函数 35→30。
//   追下去不是测试被删，是 81b27c4 加了一条「ROOT 下没脚本就跳过」的守卫——
//   那 3 行只在测试沙箱/裸检出里走，CI 检出里脚本存在、恒走 else，物理上覆盖不到，
//   于是地板永远够不着。社区对这个问题的标准解法是「按工具语法就地标注排除」：
//     · Node 官方 test runner：/* node:coverage ignore next N */（nodejs.org/api/test.html）
//     · c8：/* c8 ignore next N */（npmjs.com/package/c8）
//     · istanbul/nyc：/* istanbul ignore next */
//   三种语法都认，但**认了就要能审计**，否则「走不到」会变成凑绿的万能借口。
//   所以这道闸只做四件事：禁整文件/整段、限一次遮盖行数、要求写理由、要求登记在册。
//
// 用法：
//   node scripts/coverage-ignore-guard.mjs            检查 src/（默认）
//   node scripts/coverage-ignore-guard.mjs --json     机器可读
//   node scripts/coverage-ignore-guard.mjs --root <dir>  指定仓库根（测试用）
//   node scripts/coverage-ignore-guard.mjs --self-test  跑内置判定回归
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..');
const ALLOW_FILE = 'scripts/coverage-ignore-allow.json';

/** 一次允许遮盖的最大行数：再大就该拆函数，而不是遮。 */
export const MAX_SPAN = 6;
/** 全仓库允许的豁免总数：涨过这条线说明在拿注释换数字。 */
export const MAX_TOTAL = 12;
/** 理由行必须含的任一词（说明「为什么走不到」）。 */
export const REASON_WORDS = ['走不到', '沙箱', 'CI', '本机', '物理上', '裸检出', '干净检出'];
/** 理由最短字数。 */
export const MIN_REASON = 10;

const PATTERNS = [
  { re: /\/\*\s*node:coverage\s+disable\s*\*\//, kind: 'disable', why: '禁用整段覆盖统计（会把后面所有代码一律排除）' },
  { re: /\/\*\s*c8\s+ignore\s+start\s*\*\//, kind: 'disable', why: 'c8 整段排除' },
  { re: /\/\*\s*istanbul\s+ignore\s+file\s*\*\//, kind: 'file', why: '整文件排除' },
  { re: /\/\*\s*(?:node:coverage|c8)\s+ignore\s+next(?:\s+(\d+))?\s*\*\//, kind: 'next', span: true },
  { re: /\/\*\s*istanbul\s+ignore\s+next\s*\*\//, kind: 'next', span: false },
];

/** 从一段源码里抽出所有豁免点。 */
export function scanSource(text) {
  const lines = text.split(/\r?\n/);
  const hits = [];
  const marker = /(node:coverage|c8|istanbul)\s+ignore|node:coverage\s+(disable|enable)/;
  lines.forEach((line, i) => {
    if (!marker.test(line)) return;
    for (const p of PATTERNS) {
      const m = p.re.exec(line);
      if (!m) continue;
      hits.push({
        line: i + 1,
        kind: p.kind,
        why: p.why || '',
        // 这些语法都是「从下一行开始」
        start: i + 2,
        span: p.span ? Math.max(1, Number(m[1] || 1)) : 1
      });
      break;
    }
  });
  return { hits, lines };
}

/** 理由行：豁免点上方最多 6 行内，找一条足够长、含关键词的注释。 */
export function findReason(lines, hitLine) {
  for (let k = hitLine - 2; k >= 0 && k >= hitLine - 7; k -= 1) {
    const raw = lines[k] || '';
    const t = raw.replace(/^\s*(\/\/|\/\*|\*)\s*/, '').replace(/\*\/\s*$/, '').trim();
    if (!t || t.length < MIN_REASON) continue;
    if (!REASON_WORDS.some((w) => t.includes(w))) continue;
    return { line: k + 1, text: t };
  }
  return null;
}

/**
 * 纯判定：给一组 {file, text} 和登记表，返回通过与否 + 每条问题。
 * 判定顺序刻意「先禁后审」：整段/整文件排除直接毙，不给理由和登记的机会。
 */
export function judge({ sources, allow = {}, maxTotal = MAX_TOTAL, maxSpan = MAX_SPAN }) {
  const violations = [];
  const accepted = [];
  for (const { file, text } of sources) {
    const { hits, lines } = scanSource(text);
    if (!hits.length) continue;
    if (!Object.prototype.hasOwnProperty.call(allow, file)) {
      violations.push(`${file}: 有 ${hits.length} 处覆盖率豁免，但没登记在 ${ALLOW_FILE}——先在册子里写清为什么 CI 走不到`);
    }
    for (const h of hits) {
      if (h.kind === 'disable') {
        violations.push(`${file}:${h.line} 用了「${h.why}」——整段关掉统计会把后面的真代码一起放过，改成逐处 ignore next`);
        continue;
      }
      if (h.kind === 'file') {
        violations.push(`${file}:${h.line} 用了整文件排除——一个文件里总有该测的函数，拆出来测`);
        continue;
      }
      if (h.span > maxSpan) {
        violations.push(`${file}:${h.line} 一次遮 ${h.span} 行，超过上限 ${maxSpan}——遮这么多说明该拆函数，而不是加注释`);
        continue;
      }
      const reason = findReason(lines, h.line);
      if (!reason) {
        violations.push(`${file}:${h.line} 上方 6 行内没有合格理由——要一条 ≥${MIN_REASON} 字、含「${REASON_WORDS.slice(0, 3).join('/')}」等的注释说明为什么走不到`);
        continue;
      }
      accepted.push({ file, line: h.line, span: h.span, reason: reason.text });
    }
  }
  if (accepted.length > maxTotal) {
    violations.push(`全仓库豁免共 ${accepted.length} 处，超过上限 ${maxTotal}——先查是不是在拿注释换数字`);
  }
  return { ok: violations.length === 0, violations, accepted };
}

function collectSources(root) {
  const srcDir = path.join(root, 'src');
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(m?js)$/.test(e.name)) continue;
      out.push({ file: path.relative(root, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  if (fs.existsSync(srcDir)) walk(srcDir);
  return out;
}

function selfTest() {
  const cases = [
    { name: '整段 disable 直接毙', src: '/* node:coverage disable */\nfoo();', allow: { 'a.js': 'x' }, want: false },
    { name: '整文件排除直接毙', src: '/* istanbul ignore file */\nfoo();', allow: { 'a.js': 'x' }, want: false },
    { name: '没登记就毙', src: '// 这行在 CI 里物理上走不到，用官方语法标注\n/* node:coverage ignore next */\nfoo();', allow: {}, want: false },
    { name: '登记 + 理由齐 → 过', src: '// 这行在 CI 里物理上走不到，用官方语法标注\n/* node:coverage ignore next */\nfoo();', allow: { 'a.js': 'x' }, want: true },
    { name: '没理由就毙', src: '/* node:coverage ignore next */\nfoo();', allow: { 'a.js': 'x' }, want: false },
    { name: '遮太多行就毙', src: '// 这段在 CI 里物理上走不到，属于本机专属分支\n/* node:coverage ignore next 9 */\nfoo();', allow: { 'a.js': 'x' }, want: false },
    { name: 'c8 语法同样认', src: '// 沙箱里没有这个脚本，CI 也走不到这条\n/* c8 ignore next 2 */\nfoo();', allow: { 'a.js': 'x' }, want: true },
    { name: 'istanbul next 也认', src: '// 裸检出里没有这个文件，物理上走不到\n/* istanbul ignore next */\nfoo();', allow: { 'a.js': 'x' }, want: true },
    { name: '总数超限就毙', src: Array.from({ length: 13 }, () => '// 沙箱里走不到这条分支，先标注\n/* node:coverage ignore next */\nfoo();').join('\n'), allow: { 'a.js': 'x' }, want: false }
  ];
  let pass = 0;
  for (const c of cases) {
    const r = judge({ sources: [{ file: 'a.js', text: c.src }], allow: c.allow });
    if (r.ok === c.want) { pass += 1; continue; }
    console.error(`✗ 自测失败：${c.name}（期望 ${c.want}，实际 ${r.ok}）`);
    r.violations.forEach((v) => console.error('    ' + v));
  }
  console.log(`自测 ${pass}/${cases.length}`);
  return pass === cases.length ? 0 : 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) process.exit(selfTest());
  const rootIdx = argv.indexOf('--root');
  const root = rootIdx >= 0 ? path.resolve(argv[rootIdx + 1]) : DEFAULT_ROOT;
  let allow = {};
  const allowPath = path.join(root, ALLOW_FILE);
  if (fs.existsSync(allowPath)) {
    try { allow = JSON.parse(fs.readFileSync(allowPath, 'utf8')).allow || {}; }
    catch (e) { console.error(`✗ ${ALLOW_FILE} 读不动：${e.message}`); process.exit(1); }
  }
  const r = judge({ sources: collectSources(root), allow });
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ mode: 'coverage-ignore', ...r }, null, 2));
    process.exit(r.ok ? 0 : 1);
  }
  console.log(r.ok
    ? `【覆盖率豁免】✅ ${r.accepted.length} 处豁免都登记在册、都有理由、都不超 ${MAX_SPAN} 行`
    : '【覆盖率豁免】✗ 有不合规的排除标注：');
  if (!r.ok) r.violations.forEach((v) => console.log('  ✗ ' + v));
  if (r.accepted.length) {
    console.log('  ── 在册豁免 ──');
    r.accepted.forEach((a) => console.log(`  · ${a.file}:${a.line}（遮 ${a.span} 行）${a.reason.slice(0, 40)}`));
  }
  console.log('  依据：Node 官方 node:coverage ignore next（nodejs.org/api/test.html）、c8 ignore next（npmjs.com/package/c8）');
  process.exit(r.ok ? 0 : 1);
}