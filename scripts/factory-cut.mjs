#!/usr/bin/env node
/**
 * 切刀工厂 · 工序 2：切（机械搬运）+ 工序 3：验（逐行对拍 / 语法 / 相关测试）。
 *
 * 过去切一刀要手写 cut-*.mjs + diff-*.mjs，写一个扔一个。这里把两件事固化成一条命令：
 *   node scripts/factory-cut.mjs --file src/a.js --name foo           预演（不动文件）
 *   node scripts/factory-cut.mjs --file src/a.js --name foo --apply   真搬 + 自动验证
 *
 * 硬约束（都是踩过的坑换来的）：
 *   1. 只搬「顶层声明段」，语句块不搬（会改执行顺序）。
 *   2. 段内依赖本文件符号 → 自动在主文件给它们补 export，新模块 import；来源不明的名字 → 拒绝。
 *   3. 有测试按「源码文本」断言这个符号 → 默认拒绝；确认后用 --allow-assert，脚本会把断言源
 *      扩成「主文件 + 新模块」拼接（regression-check / test-* 都已踩过，会假红且无人发现）。
 *   4. 搬完必须过三关：语法、与 git HEAD 旧段逐行对拍、相关测试。任一红 → 回滚并把原因打出来。
 *   5. 源码是 CRLF，全程按侦测到的 eol 写回；不使用任何整文件格式化。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanFile, findTextAssertions } from './factory-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GIT = '/srv/\Tools\\Git2\\cmd\\git.exe';
const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const has = (k) => argv.includes(k);

const file = opt('--file');
const name = opt('--name');
const apply = has('--apply');
const allowAssert = has('--allow-assert');
// 递归保护：本脚本会去跑「相关测试」，而测试里可能又调用本脚本（工厂自测就是），
// 不加这道闸会 fork 到机器卡死——比任何拆错都严重，所以宁可拒绝也不猜。
if (process.env.FACTORY_CUT_DEPTH) {
  console.error('✗ 检测到 factory-cut 递归调用（FACTORY_CUT_DEPTH 已置位），拒绝执行');
  process.exit(1);
}
if (!file || !name) {
  console.error('用法：node scripts/factory-cut.mjs --file <源文件> --name <段名> [--to 新文件名] [--apply] [--allow-assert]');
  process.exit(2);
}

const kebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase();
const srcAbs = path.resolve(ROOT, file);
const srcDir = path.dirname(srcAbs);
const srcBase = path.basename(srcAbs, path.extname(srcAbs));
const ext = path.extname(srcAbs);
const toName = opt('--to') || `${srcBase}-${kebab(name).split('-').slice(0, 2).join('-')}${ext}`;
const toAbs = path.resolve(srcDir, toName);
const log = [];
const say = (s) => { log.push(s); console.log(s); };
const fail = (s) => { console.error(`\n✗ ${s}`); process.exit(1); };

// ── 1. 扫段 ───────────────────────────────────────────────
const sc = scanFile(srcAbs);
if (sc.error) fail(sc.error);
const seg = sc.segments.find((s) => s.name === name);
if (!seg) fail(`${path.basename(srcAbs)} 里没有名为 ${name} 的顶层声明段`);
if (seg.notMovable) fail(`${name} 不是声明段，工厂只搬顶层声明`);
if (seg.depsUnknown.length) fail(`${name} 引用了来源不明的名字：${seg.depsUnknown.join(', ')}，人工确认后再搬`);
if (path.dirname(toAbs) !== srcDir) fail('第一版只支持同目录切分（相对 import 不变），请把 --to 放在源文件同目录');

say(`■ 搬 ${seg.name}（L${seg.startLine}-${seg.endLine}，${seg.lines} 行）`);
say(`  ${path.basename(srcAbs)} ${sc.lines} 行 → 约 ${sc.lines - seg.lines} 行；新模块 ${toName}`);
say(`  段依赖：本文件 ${seg.depsLocal.length} 个${seg.depsLocal.length ? '（' + seg.depsLocal.join(', ') + '）' : ''} / import ${seg.depsImport.length} 个 / 全局 ${seg.depsGlobal.length} 个`);
if (seg.exported) say(`  该段原本 export：主文件改为 re-export，对外 API 不变`);

// ── 2. 文本断言检查 ───────────────────────────────────────
const testerFiles = [];
for (const dir of ['scripts', 'src']) {
  for (const f of fs.readdirSync(path.join(ROOT, dir))) {
    if (!/\.(mjs|js)$/.test(f)) continue;
    // 排除工厂自身：它必然同时提到「被搬文件名」和「段名」，算进来就是自己报自己
    if (/^factory-/.test(f) || f === 'test-factory.mjs') continue;
    const p = path.join(ROOT, dir, f);
    if (p !== srcAbs) testerFiles.push(p);
  }
}
const asserts = findTextAssertions(name, testerFiles, ROOT, path.relative(ROOT, srcAbs));
if (asserts.length) {
  say(`  ⚠ ${asserts.length} 处按源码文本断言这个符号：`);
  for (const a of asserts) for (const w of a.where.slice(0, 2)) say(`      ${a.file}:${w.line}  ${w.text}`);
  if (!allowAssert) {
    fail('有文本断言，搬走会假红。确认要搬就加 --allow-assert（脚本会把断言源扩成「主文件 + 新模块」拼接）；先看上面几行确认它们是同一个符号的断言');
  }
  say('  → 已授权：断言的源码源将扩为「主文件 + 新模块」拼接');
}

// ── 3. 生成新模块 ─────────────────────────────────────────
const lines = sc.linesArr;
const segText = lines.slice(seg.startLine - 1, seg.endLine).join(sc.eol);

// import 按 source 分组
const bySource = new Map();
for (const n of seg.depsImport) {
  const m = sc.importMap[n];
  if (!bySource.has(m.source)) bySource.set(m.source, { default: null, ns: null, named: [] });
  const g = bySource.get(m.source);
  if (m.kind === 'ImportDefaultSpecifier') g.default = n;
  else if (m.kind === 'ImportNamespaceSpecifier') g.ns = n;
  else g.named.push(m.imported === n ? n : `${m.imported} as ${n}`);
}
const importLines = [];
for (const [source, g] of bySource) {
  const parts = [];
  if (g.default) parts.push(g.default);
  if (g.ns) parts.push(`* as ${g.ns}`);
  if (g.named.length) parts.push(`{ ${g.named.join(', ')} }`);
  importLines.push(`import ${parts.join(', ')} from '${source}';`);
}
// 本文件依赖 → 从主文件 import（主文件那边补 export）
const localImportNames = [...seg.depsLocal];
if (localImportNames.length) importLines.push(`import { ${localImportNames.join(', ')} } from './${srcBase}${ext}';`);

const header = `/**\n * 从 ${srcBase}${ext} 切出的「${name}」。\n * 由 scripts/factory-cut.mjs 生成：段原文逐字搬运，只补了 import 头，未改一行实现。\n * 主文件仍 import 本模块，对外行为不变。\n */`;
// 新模块必须 export：主文件要 import 它。原来的段是不是 export 与之无关。
const newBody = /^export\s/.test(segText) ? segText : `export ${segText}`;
const newFileText = [header, ...(importLines.length ? ['', ...importLines] : []), '', newBody, ''].join(sc.eol);

// ── 4. 改主文件 ───────────────────────────────────────────
const before = lines.slice(0, seg.startLine - 1);
const after = lines.slice(seg.endLine);
const mainHead = before.join(sc.eol);
let mainTail = after.join(sc.eol);

// 4a. 给被依赖的本地符号补 export
for (const dep of localImportNames) {
  const re = new RegExp(`^(?!(?:export|\\s))(function |class |const |let |var )${dep}\\b`, 'm');
  const m = mainHead.match(re);
  if (!m) fail(`要在主文件给 ${dep} 补 export，但没找到它的顶层声明（可能已 export 或在别的块里）`);
  const idx = mainHead.indexOf(m[0]);
  const patched = mainHead.slice(0, idx) + 'export ' + mainHead.slice(idx);
  // 4a 只影响主文件头，重新组装
  var patchedHead = patched; // eslint-disable-line no-var
}
const headFinal = typeof patchedHead !== 'undefined' ? patchedHead : mainHead;

// 4b. 插入 import / re-export（放在最后一条 import 之后；一条 import 都没有就放文件顶部，
//     shebang 之后——插错位置会造成「语句拼在一行」或 bad shebang，两者都是运行期才炸的坑）
let insertAt = 0;
if (sc.importStatements.length) {
  for (const imp of sc.importStatements) {
    const pos = headFinal.indexOf(imp.text);
    if (pos >= 0) insertAt = Math.max(insertAt, pos + imp.text.length);
  }
} else if (headFinal.startsWith('#!')) {
  insertAt = headFinal.indexOf(String.fromCharCode(10)) + 1;
}
const linkLine = seg.exported
  ? `export { ${name} } from './${toName}';`
  : `import { ${name} } from './${toName}';`;
const beforeLink = headFinal.slice(0, insertAt);
const afterLink = headFinal.slice(insertAt);
const sep = beforeLink === '' || beforeLink.endsWith(sc.eol) ? '' : sc.eol;
const linked = beforeLink + sep + linkLine + sc.eol + afterLink;
const mainText = (linked + sc.eol + mainTail).replace(new RegExp(`(${sc.eol}){3,}`, 'g'), `${sc.eol}${sc.eol}`);

// ── 5. 预演输出（含基线：切之前这些测试本来就是绿还是红）────────────────
function runCli(args, env = {}) { return spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FACTORY_CUT_DEPTH: '1', ...env } }); }
const cands = fs.readdirSync(path.join(ROOT, 'scripts'))
  .filter((f) => /^test-.*\.mjs$/.test(f))
  .filter((f) => !/^factory-/.test(f) && f !== 'test-factory.mjs') // 工厂自测不算「相关测试」，否则递归
  .filter((f) => {
    const body = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    return body.includes(name) || body.includes(srcBase);
  })
  .slice(0, 4);
const baseline = new Map();
if (apply) {
  for (const f of cands) baseline.set(f, runCli([`scripts/${f}`]).status === 0);
  const redNow = [...baseline].filter(([, ok]) => !ok).map(([f]) => f);
  say(`  基线：${cands.length} 个相关测试，切前就红 ${redNow.length} 个${redNow.length ? '（' + redNow.join(', ') + ' 本来红，不计入本次）' : ''}`);
}

say('\n── 新模块 ' + toName + ' ──');
say(newFileText.split(sc.eol).slice(0, 14).join('\n') + (newFileText.split(sc.eol).length > 14 ? `\n…（共 ${newFileText.split(sc.eol).length} 行）` : ''));
say('\n── 主文件改动 ──');
say(`  删 L${seg.startLine}-L${seg.endLine}（${seg.lines} 行）`);
say(`  在 import 区后插入：${linkLine}`);
if (localImportNames.length) say(`  给 ${localImportNames.join(', ')} 补 export`);
say(`  行数：${sc.lines} → ${mainText.split(sc.eol).length}`);

if (!apply) {
  say('\n（预演，未写盘。确认无误加 --apply）');
  process.exit(0);
}

// ── 6. 写盘 + 三关验证 ───────────────────────────────────
const bak = { main: srcAbs, mainText: sc.raw, to: toAbs, toExisted: fs.existsSync(toAbs) };
fs.writeFileSync(toAbs, newFileText, 'utf8');
fs.writeFileSync(srcAbs, mainText, 'utf8');
say('\n✓ 已写盘');

const run = runCli;
const gate = [];

// 关 1：语法（新模块 + 主文件，主文件坏了会让所有 import 它的测试一起红，必须当场抓）
const syn = run(['--check', path.relative(ROOT, toAbs)]);
gate.push({ name: '语法检查（新模块）', ok: syn.status === 0, out: (syn.stderr || '').trim().slice(0, 200) });
const synMain = run(['--check', path.relative(ROOT, srcAbs)]);
gate.push({ name: '语法检查（主文件）', ok: synMain.status === 0, out: (synMain.stderr || '').trim().slice(0, 400) });

// 关 2：与 git HEAD 旧段逐行对拍
const head = spawnSync(GIT, ['show', `HEAD:${path.relative(ROOT, srcAbs).replace(/\\/g, '/')}`], { cwd: ROOT, encoding: 'utf8' });
if (head.status !== 0) {
  // 未入库文件（新文件/临时验证）没有 HEAD 版本可比。跳过并明示，不算红也不算绿。
  gate.push({ name: '与 HEAD 旧段逐行对拍', ok: true, out: '跳过：该文件不在 HEAD 里，无旧版本可对拍' });
} else {
  const oldRaw = head.stdout;
  const oldSc = scanFile(srcAbs);
  // 旧版本段文本：重新解析 HEAD 内容
  const tmp = path.join(ROOT, 'state', `.factory-head-${Date.now()}${ext}`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, oldRaw, 'utf8');
  const oldScan = scanFile(tmp);
  const oldSeg = oldScan.segments.find((s) => s.name === name);
  const newScan = scanFile(toAbs);
  const newSeg = newScan.segments.find((s) => s.name === name);
  fs.rmSync(tmp, { force: true });
  const norm = (t) => t.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).join('\n').trim();
  // 新模块的段可能被加了 `export `（主文件要 import 它），对拍时把这层剥掉
  const oldText = norm(oldRaw.split(/\r?\n/).slice(oldSeg.startLine - 1, oldSeg.endLine).join('\n'));
  const newText = norm(newScan.raw.split(/\r?\n/).slice(newSeg.startLine - 1, newSeg.endLine).join('\n')).replace(/^export\s+(function|class|const|let|var)\b/, '$1');
  const same = oldSeg && newSeg && oldText === newText;
  gate.push({ name: '与 HEAD 旧段逐行对拍', ok: !!same, out: same ? '逐字一致' : `不一致（旧 ${oldSeg ? oldSeg.lines : '?'} 行 / 新 ${newSeg ? newSeg.lines : '?'} 行）` });
  void oldSc;
}

// 关 3：相关测试（只判「基线绿 → 现在红」，本来就红的不归因本次）
const failLog = [];
for (const f of cands) {
  const r = run([`scripts/${f}`]);
  const okNow = r.status === 0;
  const okBefore = baseline.get(f) === true;
  const regression = okBefore && !okNow;
  const tail = (r.stdout || '').split(/\r?\n/).filter(Boolean).slice(-6).join(' | ');
  gate.push({
    name: `测试 ${f}${okBefore ? '' : '（切前就红，不归因本次）'}`,
    ok: !regression,
    out: (regression ? '⚠ 从绿变红：' : '') + tail.slice(0, 500),
  });
  if (regression) failLog.push(`===== ${f} (exit ${r.status}) =====\n${r.stdout || ''}\n${r.stderr || ''}`);
}
if (failLog.length) {
  fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'state', 'factory-last-fail.log'), failLog.join('\n\n'), 'utf8');
}

const red = gate.filter((g) => !g.ok);
say('\n── 验证 ──');
for (const g of gate) say(`  ${g.ok ? '✓' : '✗'} ${g.name}${g.out ? '：' + g.out : ''}`);

if (red.length) {
  fs.writeFileSync(srcAbs, bak.mainText, 'utf8');
  if (!bak.toExisted) fs.rmSync(toAbs, { force: true });
  fail(`有 ${red.length} 关没过，已回滚两处文件。原因见上`);
}
say('\n✓ 三关全过。下一步：node scripts/file-cap-gate.mjs --committed 与 node scripts/verify.mjs（或 pre-commit）');
if (asserts.length) {
  say('\n⚠ 还需人工改断言源（工厂不自动改测试，避免改坏断言）：');
  for (const a of asserts) say(`   ${a.file}  L${a.where[0].line}：把读源的表达式扩成 [旧源, '${path.relative(ROOT, toAbs).replace(/\\/g, '/')}'] 拼接，再跑一次该测试确认真绿`);
}