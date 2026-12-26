#!/usr/bin/env node
/**
 * 声明式巡检闸的通用引擎（2026-12-18）。
 *
 * 起因：可观测这一维的真短板是「巡检的判据和阈值只活在代码的 if 与 const 里」——
 * 读不出来，也复核不了阈值有没有被悄悄放宽。管家那 18 项已经声明化（docs/butler-checks.spec.json），
 * 但 dsh-guard 的十几个守护阈值（多久算死、几轮确认、冷却多久、92% 触发点）还在代码里，
 * 于是给它们也写一份 spec，共用同一套闸，不复制第二套比对逻辑。
 *
 * spec 格式（docs/*.spec.json）：
 *   name            给人看的名字
 *   source          spec 描述的那份源码（相对仓库根）
 *   thresholdsFrom  "defaults" = 在 `const DEFAULTS = {...};` 块里找；"const" = 顶层 `const NAME = ...;`
 *   thresholds      键为常量名，值为数字（引擎自己从源码求值比对）
 *                  或 { value, expr } —— 表达式依赖运行期变量、无法静态求值时必须给 expr，按文本比对
 *   checks          [{ id, title, source, ok, why }]；defaults 模式下 id 必须是代码里 check('id') 的集合，
 *                   const 模式下 id 必须与 thresholds 的键一一对应（这样每条阈值都有「管什么」的说明）
 *
 * 用法：
 *   node scripts/spec-gate.mjs                     跑 docs/ 下所有 *.spec.json
 *   node scripts/spec-gate.mjs --spec <file>       只跑一份
 *   node scripts/spec-gate.mjs --source <file>     临时把被测源码换成这份（负向测试用）
 *   node scripts/spec-gate.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
};

const specFiles = (() => {
  const one = argOf('--spec');
  if (one) return [path.resolve(one)];
  const dir = path.join(ROOT, 'docs');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.spec.json')).sort().map((f) => path.join(dir, f));
})();

/** 只含数字与运算符的表达式可以静态求值；含标识符的返回 null，交给 expr 文本比对 */
function evalConst(expr) {
  const clean = String(expr).replace(/_/g, '').trim();
  if (!/^[0-9+\-*/().\s]+$/.test(clean)) return null;
  try {
    const v = Function(`return (${clean})`)();
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

const problems = [];
const reports = [];

for (const file of specFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    problems.push(`${rel}：JSON 解析失败 ${e.message}`);
    continue;
  }
  const sourcePath = argOf('--source') || spec.source;
  // 负向测试会把源码指到临时目录，绝对路径要原样用；path.join(ROOT, '/srv/\tmp\\x') 会拼成
  // /srv/qq-bridge\/srv/tmp\x 这种不存在的路径，所以先判 isAbsolute。
  const source = sourcePath && path.isAbsolute(sourcePath) ? sourcePath : path.join(ROOT, sourcePath || '');
  if (!sourcePath || !fs.existsSync(source)) {
    problems.push(`${rel}：source 指向 ${sourcePath || '(空)'} 不存在`);
    continue;
  }
  const src = fs.readFileSync(source, 'utf8');
  const from = spec.thresholdsFrom === 'const' ? 'const' : 'defaults';

  // ① 阈值比对
  const thrBlock = from === 'defaults' ? /const DEFAULTS\s*=\s*\{([\s\S]*?)\n\};/.exec(src) : null;
  if (from === 'defaults' && !thrBlock) {
    // 找不到常量块不能当成「没问题」——那正是阈值失去比对对象的时刻
    problems.push(`${rel}：在 ${spec.source} 里找不到 \`const DEFAULTS = {...};\`，阈值比对无从做起`);
  }
  let thrOk = 0;
  for (const [name, want] of Object.entries(spec.thresholds || {})) {
    const obj = typeof want === 'object' && want !== null ? want : { value: want };
    if (from === 'defaults' && !thrBlock) continue;
    const hay = from === 'defaults' ? thrBlock[1] : src;
    const re = from === 'defaults'
      ? new RegExp(`\\b${name}\\s*:\\s*([^,\\n]+)`)
      : new RegExp(`^const ${name}\\s*=\\s*(.+?);\\s*(?:\\/\\/.*)?$`, 'm');
    const m = re.exec(hay);
    if (!m) {
      problems.push(`${rel}：阈值 ${name} 在 ${spec.source} 里找不到（改名了？还是已经从默认值里删掉）`);
      continue;
    }
    const rawExpr = m[1].trim().replace(/\/\/.*$/, '').trim();
    if (obj.expr) {
      if (rawExpr.replace(/\s+/g, '') !== String(obj.expr).replace(/\s+/g, '')) {
        problems.push(`${rel}：阈值 ${name} 的表达式变了 —— spec 记的是「${obj.expr}」，源码是「${rawExpr}」`);
        continue;
      }
    } else {
      const got = evalConst(rawExpr);
      if (got === null) {
        problems.push(`${rel}：阈值 ${name} 的表达式「${rawExpr}」含变量、无法静态求值，请在 spec 里补 expr 字段做文本比对`);
        continue;
      }
      if (Number(obj.value) !== got) {
        problems.push(`${rel}：阈值不一致 —— ${name}：spec ${obj.value} / 源码 ${got}`);
        continue;
      }
    }
    thrOk += 1;
  }

  // ② 检查项比对
  const codeIds = new Set();
  for (const m of src.matchAll(/\bcheck\(\s*'([^']+)'/g)) codeIds.add(m[1]);
  const declared = new Set();
  for (const c of spec.checks || []) {
    if (!c.id) { problems.push(`${rel}：有一项没有 id`); continue; }
    if (declared.has(c.id)) problems.push(`${rel}：id 重复 ${c.id}`);
    declared.add(c.id);
    for (const f of ['title', 'source', 'ok', 'why']) {
      if (!c[f] || !String(c[f]).trim()) problems.push(`${rel}：${c.id} 缺必填字段 ${f}`);
    }
  }
  if (from === 'const') {
    // 守护脚本没有 check() 结构：要求「每条阈值都有说明」，两个集合必须完全一样
    for (const name of Object.keys(spec.thresholds || {})) {
      if (!declared.has(name)) problems.push(`${rel}：阈值 ${name} 没有对应的说明条目（checks 里要写它管什么）`);
    }
    for (const id of declared) {
      if (!Object.prototype.hasOwnProperty.call(spec.thresholds || {}, id)) {
        problems.push(`${rel}：checks 里的 ${id} 在 thresholds 里没有同名阈值（废声明）`);
      }
    }
  } else {
    for (const id of codeIds) if (!declared.has(id)) problems.push(`${rel}：代码里有检查项「${id}」，spec 里没声明`);
    for (const id of declared) if (!codeIds.has(id)) problems.push(`${rel}：spec 声明了「${id}」，但代码里已没有这个检查项（废声明）`);
  }

  reports.push({
    spec: rel, name: spec.name || rel, source: spec.source,
    thresholds: Object.keys(spec.thresholds || {}).length, thresholdsOk: thrOk,
    checks: declared.size, codeChecks: codeIds.size,
  });
}

const out = { ok: problems.length === 0, specs: reports, problems };
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  for (const r of reports) {
    console.log(`[spec-gate] ${r.name}（${r.spec}）：阈值 ${r.thresholdsOk}/${r.thresholds} · 声明 ${r.checks} 项`);
  }
  if (problems.length) {
    for (const p of problems) console.log(`  ✗ ${p}`);
    console.log('[spec-gate] 不一致。新增/改动巡检项或阈值时，spec 与代码必须同时改——这道闸的意义就是「不许悄悄放宽阈值」。');
  } else if (reports.length) {
    console.log('  ✓ 全部一一对应，阈值与源码一致');
  } else {
    console.log('  （docs/ 下没有 *.spec.json，无事可做）');
  }
}
process.exitCode = out.ok ? 0 : 1;