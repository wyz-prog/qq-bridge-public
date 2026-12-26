#!/usr/bin/env node
// scripts/fix-stale-anchors.mjs — 把「文件被搬走」导致的锚点失效自动指回新位置（幂等、可重复跑）
//
// 为什么有这个脚本（2026-12-26）：knowledge-base/index.json 里有 900 多处「路径::符号」锚点，
// 而 src/ 正在分批把平铺文件搬进子目录（bridge.js → src/reply/reply-quality.js 这一类）。
// 每搬一次，旧写法就集体失效，图书馆自检的门槛④ 直接红（"锚点已失效：… 这条经验可能已过期"）——
// 现场 3 个案例红、21 条锚点指向已不存在的路径，而符号本身都还活着，只是换了文件。
// 手工改过一次（2026-12-26），但那是靠人肉记住 5 条映射；下次再搬还要再记一遍。
// 所以固化成脚本：按「文件名在全仓的唯一归属 + 符号必须在那个文件里找得到」自动推断，判不准就不动。
//
// 判据（三条都满足才改）：
//   ① 锚点里 :: 前面的路径当前不存在；
//   ② 该文件 basename 在 git ls-files 里命中的候选里，必须只有一个候选的文本里含这个符号；
//   ③ 候选路径与旧路径不是同一个（避免无意义改写）。
// 一条锚点只有文件名、没有 :: 符号时（如整文件锚点），basename 必须全仓唯一才改。
//
// 用法：
//   node scripts/fix-stale-anchors.mjs            只看会改什么（默认 dry-run）
//   node scripts/fix-stale-anchors.mjs --apply    真写回 index.json（同案例内锚点顺带去重）
//   node scripts/fix-stale-anchors.mjs --json     机器可读输出
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../src/atomic-write.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const INDEX = path.join(ROOT, 'knowledge-base', 'index.json');
const ARGV = new Set(process.argv.slice(2));
const APPLY = ARGV.has('--apply');
const JSON_OUT = ARGV.has('--json');

function trackedFiles() {
  const out = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\0').filter(Boolean);
}

/** 把锚点拆成 { rel, sym }，并统一成仓库相对路径。 */
function parseAnchor(a) {
  const [relRaw, sym] = String(a).split('::');
  let rel = String(relRaw).replace(/\\/g, '/').trim();
  // 锚点里两种写法都有：仓库相对（src/x.js）和本机绝对（D:/qq-bridge/src/x.js）。
  // 不能按固定盘符/目录名去剥，否则仓库一搬家或换机器就漏；统一「绝对→相对 ROOT」。
  if (path.isAbsolute(rel)) rel = path.relative(ROOT, rel).replace(/\\/g, '/');
  rel = rel.replace(/^\.\//, '');
  return { rel, sym };
}

const ALL = trackedFiles();
const byBase = new Map();
for (const f of ALL) {
  const b = path.posix.basename(f);
  if (!byBase.has(b)) byBase.set(b, []);
  byBase.get(b).push(f);
}

/** 候选文件正文按路径缓存：同 basename 的候选会被成百条锚点反复查，避免重复读盘。 */
const fileCache = new Map();
function fileText(rel) {
  if (!fileCache.has(rel)) {
    let text = null;
    try { text = fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { text = null; }
    fileCache.set(rel, text);
  }
  return fileCache.get(rel);
}

/** 给一条失效锚点找新家；判不准返回 null。 */
function infer(a) {
  const { rel, sym } = parseAnchor(a);
  if (fs.existsSync(path.join(ROOT, rel))) return null; // 没失效，不动
  const cands = byBase.get(path.posix.basename(rel)) || [];
  if (!cands.length) return null;
  if (!sym) {
    return cands.length === 1 ? { to: cands[0], why: '整文件锚点，全仓同名唯一' } : null;
  }
  const withSym = cands.filter((f) => {
    const text = fileText(f);
    return text !== null && text.includes(sym);
  });
  if (withSym.length !== 1) return null; // 0 个=符号没了；多个=判不准
  return { to: withSym[0] + '::' + sym, why: '同名文件里唯一含该符号' };
}

// 内建自检：--selftest 只跑判据，不读 index.json。改判据后先跑它。
// 示例路径一律用 pkg/ 这类保留前缀：scripts/check-stale-test-refs.mjs 会跳过它们（SAMPLE_PREFIX），
// 否则这些字符串样本会被判成「代码里引用了不存在的文件」，连带 check-all / verify-head / 镜像推送全红
// （2026-12-26 踩过一次，就是这么被挡的）。
if (ARGV.has('--selftest')) {
  const eq = (name, got, want) => {
    const g = JSON.stringify(got);
    const w = JSON.stringify(want);
    if (g !== w) { console.error(`  ✗ ${name}\n      得到 ${g}\n      应为 ${w}`); return 1; }
    console.log(`  ✓ ${name}`);
    return 0;
  };
  let bad = 0;
  bad += eq('绝对路径转仓库相对', parseAnchor('D:/qq-bridge/src/x.js::foo'), { rel: 'src/x.js', sym: 'foo' });
  bad += eq('反斜杠归一', parseAnchor('pkg\\sub\\x.js::bar'), { rel: 'pkg/sub/x.js', sym: 'bar' });
  bad += eq('去掉 ./ 前缀', parseAnchor('./pkg/x.js'), { rel: 'pkg/x.js', sym: undefined });
  bad += eq('仓库相对路径原样保留', parseAnchor('pkg/a.mjs::run'), { rel: 'pkg/a.mjs', sym: 'run' });
  bad += eq('同名基名不存在→不改', infer('no-such-file-name-xyz.mjs::foo'), null);
  const known = ALL.find((f) => f.endsWith('.mjs') && f.startsWith('scripts/'));
  bad += eq('文件还在→不改', infer(known + '::__never_defined_symbol__'), null);
  bad += eq('正文缓存复用同一份', fileText(known) === fileText(known), true);
  console.log(bad ? `  ✗ 自检失败 ${bad} 项` : '  ✓ 自检通过');
  process.exit(bad ? 1 : 0);
}

if (!fs.existsSync(INDEX)) {
  console.error('[fix-anchors] 找不到 ' + INDEX);
  process.exit(2);
}

const j = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
const cases = Array.isArray(j.cases) ? j.cases : [];
const plan = [];
let deduped = 0;

for (const c of cases) {
  if (!Array.isArray(c.anchors)) continue;
  const out = [];
  const seen = new Set();
  for (const a of c.anchors) {
    let next = a;
    const hit = infer(a);
    if (hit) {
      next = hit.to;
      plan.push({ id: c.id, from: a, to: hit.to, why: hit.why });
    }
    if (seen.has(next)) { deduped += 1; continue; }
    seen.add(next);
    out.push(next);
  }
  c.anchors = out;
}

if (JSON_OUT) {
  console.log(JSON.stringify({ apply: APPLY, rewritten: plan.length, deduped, plan }, null, 2));
} else {
  console.log(`[fix-anchors] ${APPLY ? '写入模式' : '只看模式（加 --apply 才写）'} · 跟踪文件 ${ALL.length} 个`);
  if (!plan.length) console.log('  ✓ 没有失效锚点可修（要么都对得上，要么判不准需要人看）');
  for (const p of plan) console.log(`  · ${p.id}\n      ${p.from}\n   →  ${p.to}   （${p.why}）`);
  if (deduped) console.log(`  · 同案例内重复锚点 ${deduped} 条将被合并`);
}

if (APPLY && (plan.length || deduped)) {
  // 走项目统一的原子写（临时文件 + rename），别人同时读 index.json 不会读到半截文件。
  await writeFileAtomic(INDEX, JSON.stringify(j, null, 2) + '\n', {});
  console.log(`[fix-anchors] 已写回 ${INDEX}（改写 ${plan.length} 条 / 去重 ${deduped} 条）`);
  console.log('  下一步：node kb-library.mjs anchor-fingerprint   # 看这批新锚点是否要重记内容基线');
} else if (APPLY) {
  console.log('[fix-anchors] 没有需要写的改动');
}
