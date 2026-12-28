#!/usr/bin/env node
/**
 * 切刀工厂 · 第二把刀：切「步骤段」（2026-12-18）。
 *
 * 第一把刀只会搬顶层声明（function/const），但 verify.mjs / doctor.mjs 这类文件是一长串
 * `steps.push({ id, label, run(){...} })`——没有可搬的声明，全是顺序执行的注册块。
 * 它们才是现在最接近红线的（verify 1180/1200）。
 *
 * 这把刀的切法：把连续若干个步骤块整段搬进新模块，导出一个 register 函数，
 * 依赖通过 env 参数带进去（不复制 import，不给新模块埋第二套来源）。
 *
 *   export function registerXxx(steps, env) { const { sh, NODE, ROOT } = env; ...原块原文... }
 *   主文件：registerXxx(steps, { sh, NODE, ROOT });
 *
 * 硬约束（每条都对应一个会静默出错的地方）：
 *   1. 区间必须与顶层语句边界严格对齐，切半行就拒。
 *   2. 区间里只许有表达式语句块和注释；出现声明 → 让它走第一把刀。
 *   3. 区间内不许给顶层名字赋值（`x = 1` / `x++`）——搬进函数后那变成写局部变量，
 *      主文件看到的值永远不变，而这种错不会报错，只会行为悄悄变。
 *   4. 功能校验不靠猜：从块里抠出 `id: 'xxx'`，切完直接跑 `verify --only=这些id`，
 *      那几步必须还是绿。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanFile, walk } from './factory-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GIT = '/srv/\Tools\\Git2\\cmd\\git.exe';
const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const has = (k) => argv.includes(k);

const file = opt('--file');
const range = opt('--range');
const name = opt('--name');
const apply = has('--apply');
if (!file || !range || !name) {
  console.error('用法：node scripts/factory-steps.mjs --file <源文件> --range L1-L2 --name <registerXxx> [--to 模块名] [--apply] [--skip-verify]');
  process.exit(2);
}
if (process.env.FACTORY_CUT_DEPTH) {
  console.error('✗ 检测到递归调用（FACTORY_CUT_DEPTH 已置位），拒绝执行');
  process.exit(1);
}

const m = range.match(/^L?(\d+)\s*-\s*L?(\d+)$/);
if (!m) { console.error('✗ --range 格式应为 L432-L499（或 432-499）'); process.exit(2); }
const L1 = Number(m[1]);
const L2 = Number(m[2]);

const srcAbs = path.resolve(ROOT, file);
const srcDir = path.dirname(srcAbs);
const srcBase = path.basename(srcAbs, path.extname(srcAbs));
const ext = path.extname(srcAbs);
const toName = opt('--to') || `${srcBase}-${name.replace(/^register/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase() || 'steps'}${ext}`;
const toAbs = path.resolve(srcDir, toName);
const say = (s) => console.log(s);

const sc = scanFile(srcAbs);
if (sc.error) { console.error(`✗ ${sc.error}`); process.exit(1); }
const lines = sc.linesArr;

// ── 1. 边界与内容校验 ─────────────────────────────────────
const inside = sc.segments.filter((s) => s.startLine >= L1 && s.endLine <= L2);
const crossing = sc.segments.filter((s) => (s.startLine < L1 && s.endLine >= L1) || (s.startLine <= L2 && s.endLine > L2));
if (crossing.length) {
  console.error(`✗ 区间切断了顶层语句：${crossing.map((s) => `${s.name}(L${s.startLine}-${s.endLine})`).join(', ')}；请把 --range 对齐到语句边界`);
  process.exit(1);
}
if (!inside.length) { console.error('✗ 区间内没有顶层语句'); process.exit(1); }
const declInside = inside.filter((s) => !s.notMovable);
if (declInside.length) {
  console.error(`✗ 区间里有声明段（${declInside.map((s) => s.name).join(', ')}）：声明请用 factory-cut，本刀只搬步骤块`);
  process.exit(1);
}

// 3. 不许给顶层名字赋值
const root = sc.segments.find((s) => s.name === '<Program>') || null;
void root;
const topNames = new Set(sc.localNames);
const assignWarn = [];
for (const s of inside) {
  walk(s.node, (n) => {
    if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier' && topNames.has(n.left.name)) {
      assignWarn.push(`${n.left.name}（L${s.startLine} 附近）`);
    }
    if ((n.type === 'UpdateExpression') && n.argument.type === 'Identifier' && topNames.has(n.argument.name)) {
      assignWarn.push(`${n.argument.name}（L${s.startLine} 附近，${n.operator}）`);
    }
  });
}
if (assignWarn.length) {
  console.error(`✗ 区间内给顶层名字赋值：${[...new Set(assignWarn)].join(', ')}。搬进函数后变成写局部变量，主文件永远看不到——拒绝`);
  process.exit(1);
}

// ── 2. 算 env ─────────────────────────────────────────────
// 有没有 steps 这个顶层变量，决定签名形态：
// doctor.mjs 这种是「顺序执行的 try 块」，根本没有 steps 数组（块直接往 issues/out 里写），
// 硬套 register(steps, env) 会报 ReferenceError: steps is not defined —— 第二次切 doctor 就死在这。
const useSteps = sc.localNames.includes('steps');
const envNames = [...new Set(inside.flatMap((s) => [...s.depsLocal, ...s.depsImport]))].filter((n) => n !== 'steps').sort();
const stepIds = [...new Set(inside.flatMap((s) => {
  const txt = sc.raw.slice(s.node.start, s.node.end);
  return [...txt.matchAll(/\bid:\s*'([^']+)'/g)].map((x) => x[1]);
}))];

say(`■ 搬 ${path.basename(srcAbs)} 的 L${L1}-L${L2}（${inside.length} 个步骤块，${L2 - L1 + 1} 行）→ ${toName}`);
say(`  步骤 id：${stepIds.join(', ') || '(没抠到 id，功能校验会退化)'}`);
say(`  env 依赖：${envNames.join(', ') || '(无)'}`);
say(`  主文件 ${sc.lines} 行 → 约 ${sc.lines - (L2 - L1 + 1) + 1} 行`);

// ── 3. 生成新模块 ─────────────────────────────────────────
const segText = lines.slice(L1 - 1, L2)
  .map((l) => (l.trim() ? '  ' + l : l))
  .join(sc.eol);
const destructure = envNames.length ? `  const { ${envNames.join(', ')} } = env;` : '';

// 顶层 await：doctor 这类文件的块里直接 await（ESM 顶层合法），搬进普通函数立刻成语法错
// ——第一次切 doctor 就死在 `SyntaxError: Unexpected reserved word`。检测到就生成 async 函数、
// 调用处加 await（ESM 顶层同样合法），不靠人去发现。
const hasTopAwait = (() => {
  let found = false;
  const rec = (n, inFn) => {
    if (!n || typeof n !== 'object' || found) return;
    if (Array.isArray(n)) { for (const x of n) rec(x, inFn); return; }
    if (n.type === 'AwaitExpression' && !inFn) { found = true; return; }
    const isFn = n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'range' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (v && typeof v === 'object') rec(v, inFn || isFn);
    }
  };
  for (const s of inside) rec(s.node, false);
  return found;
})();
if (hasTopAwait) say('  ⚠ 块内有顶层 await：生成 async 函数，调用处加 await');
const newFileText = [
  '/**',
  ` * 从 ${srcBase}${ext} 切出的步骤块（L${L1}-L${L2}，${inside.length} 块）。`,
  ' * 由 scripts/factory-steps.mjs 生成：块原文逐字搬运（仅整体缩进 2 格），依赖全部经由 env 传入，',
  ' * 本模块不 import 任何东西，保证只有一份来源。',
  ' */',
  `export ${hasTopAwait ? 'async ' : ''}function ${name}(${useSteps ? 'steps, ' : ''}env) {`,
  ...(destructure ? [destructure, ''] : []),
  segText,
  '}',
  '',
].join(sc.eol);

// ── 4. 主文件替换 ─────────────────────────────────────────
const head = lines.slice(0, L1 - 1).join(sc.eol);
const tail = lines.slice(L2).join(sc.eol);
const callLine = `${hasTopAwait ? 'await ' : ''}${name}(${useSteps ? 'steps, ' : ''}${envNames.length ? `{ ${envNames.join(', ')} }` : '{}'});`;
let insertAt = 0;
if (sc.importStatements.length) {
  for (const imp of sc.importStatements) {
    const pos = head.indexOf(imp.text);
    if (pos >= 0) insertAt = Math.max(insertAt, pos + imp.text.length);
  }
} else if (head.startsWith('#!')) {
  insertAt = head.indexOf(String.fromCharCode(10)) + 1;
}
const beforeLink = head.slice(0, insertAt);
const afterLink = head.slice(insertAt);
const sep = beforeLink === '' || beforeLink.endsWith(sc.eol) ? '' : sc.eol;
// 调用必须留在「原区间的位置」而不是 import 区后面：
// 块里用的 CFG/issues 这些 const 是在文件中部才声明的，调用挪到顶部会 TDZ
// （ReferenceError: Cannot access 'CFG' before initialization）——而且是在模块加载期崩，
// 报错信息只有一坨堆栈，很难看出是插入位置的问题。顺序注册也本就该保持原样。
const headWithImport = beforeLink + sep + `import { ${name} } from './${toName}';` + sc.eol + afterLink;
const mainText = (headWithImport + sc.eol + callLine + sc.eol + tail)
  .replace(new RegExp(`(${sc.eol}){3,}`, 'g'), `${sc.eol}${sc.eol}`);

say('\n── 新模块（前 12 行）──');
say(newFileText.split(sc.eol).slice(0, 12).join('\n'));
say(`\n── 主文件改动 ──\n  删 L${L1}-L${L2}（${L2 - L1 + 1} 行）\n  插入 import + 调用：${callLine}\n  行数：${sc.lines} → ${mainText.split(sc.eol).length}`);

// 自定义功能校验的基线：必须在写盘前跑，否则「切前红」会被算成「切后红」
const verifyCmd = opt('--verify-cmd');
const shellRun = (cmd) => spawnSync(cmd, { cwd: ROOT, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, FACTORY_CUT_DEPTH: '1' } });
let baseRun = null;
if (apply && verifyCmd) {
  baseRun = shellRun(verifyCmd);
  say(`  基线：${verifyCmd} → exit ${baseRun.status}，输出 ${((baseRun.stdout || '') + (baseRun.stderr || '')).length} 字符`);
}

if (!apply) { say('\n（预演，未写盘。确认无误加 --apply）'); process.exit(0); }

// ── 5. 写盘 + 三关 ────────────────────────────────────────
const bakMain = sc.raw;
const existed = fs.existsSync(toAbs);
fs.writeFileSync(toAbs, newFileText, 'utf8');
fs.writeFileSync(srcAbs, mainText, 'utf8');
say('\n✓ 已写盘');

const run = (args) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FACTORY_CUT_DEPTH: '1' }, maxBuffer: 64 * 1024 * 1024 });
const gate = [];
const rollback = (why) => {
  fs.writeFileSync(srcAbs, bakMain, 'utf8');
  if (!existed) fs.rmSync(toAbs, { force: true });
  console.error(`\n✗ ${why}，已回滚两处文件。`);
};

// 整段验证包在 try 里：验证代码自己崩过（拿 undefined 的 raw 行号对拍），
// 崩了不回滚等于把坏文件留在工作区——这比切错更危险，必须先回滚再报错。
try {

const syn1 = spawnSync(process.execPath, ['--check', path.relative(ROOT, toAbs)], { cwd: ROOT, encoding: 'utf8' });
gate.push({ name: '语法（新模块）', ok: syn1.status === 0, out: (syn1.stderr || '').trim().slice(0, 300) });
const syn2 = spawnSync(process.execPath, ['--check', path.relative(ROOT, srcAbs)], { cwd: ROOT, encoding: 'utf8' });
gate.push({ name: '语法（主文件）', ok: syn2.status === 0, out: (syn2.stderr || '').trim().slice(0, 300) });

// 逐行对拍：HEAD 同区间文本 vs 新模块里的块（剥掉统一加的 2 空格）
const headShow = spawnSync(GIT, ['show', `HEAD:${path.relative(ROOT, srcAbs).replace(/\\/g, '/')}`], { cwd: ROOT, encoding: 'utf8' });
if (headShow.status !== 0) {
  gate.push({ name: '与 HEAD 同区间逐行对拍', ok: true, out: '跳过：该文件不在 HEAD 里' });
} else {
  const oldLines = headShow.stdout.split(/\r?\n/).slice(L1 - 1, L2);
  const newSc = scanFile(toAbs);
  if (newSc.error) {
    gate.push({ name: '与 HEAD 同区间逐行对拍', ok: false, out: `新模块解析不了：${newSc.error}` });
  } else {
  const nl = newSc.raw.split(/\r?\n/);
  // 从函数体里第一行业务代码开始（跳过 const {...} = env 那行，否则会拿解构行去比块）
  const fnIdx = nl.findIndex((l) => new RegExp(`export (async )?function ${name}\\b`).test(l));
  const startIdx = nl.findIndex((l, i) => i > fnIdx && /^ {2}\S/.test(l) && !/^ {2}const \{/.test(l));
  const newBlock = nl.slice(startIdx, startIdx + oldLines.length).map((l) => l.replace(/^ {2}/, ''));
  const norm = (arr) => arr.map((l) => l.replace(/\s+$/, '')).join('\n').trim();
  const same = norm(oldLines) === norm(newBlock);
  gate.push({ name: '与 HEAD 同区间逐行对拍', ok: same, out: same ? '逐字一致（仅整体缩进 2 格）' : `不一致：旧 ${oldLines.length} 行 / 新 ${newBlock.length} 行` });
  }
}

// 功能校验：真跑被搬的那几步
if (!has('--skip-verify') && stepIds.length && fs.existsSync(path.join(ROOT, 'scripts', 'verify.mjs'))) {
  const r = run(['scripts/verify.mjs', `--only=${stepIds.join(',')}`, '--no-history']);
  const tailOut = (r.stdout || '').split(/\r?\n/).filter(Boolean).slice(-4).join(' | ');
  gate.push({ name: `功能校验 verify --only=${stepIds.length} 步`, ok: r.status === 0, out: tailOut.slice(0, 500) });
}

// 自定义功能校验（doctor / 任意命令）：判据三条，缺一不可
//   ① 退出码与切前一致；② 输出里不许出现未定义/类型错误；③ 输出不能塌成空（塌了说明主体没跑）
// 注意必须把 stderr 一起收：崩溃时 stdout 是空的，只看 stdout 会得到「5278→0 字符」这种
// 没有信息量的结论，排查还得再手动跑一遍。
if (verifyCmd && baseRun) {
  const after = shellRun(verifyCmd);
  const outBase = `${baseRun.stdout || ''}${baseRun.stderr || ''}`;
  const outAfter = `${after.stdout || ''}${after.stderr || ''}`;
  const badWord = /(is not defined|ReferenceError|TypeError|Cannot read propert)/.test(outAfter);
  const sameCode = after.status === baseRun.status;
  const notCollapsed = outAfter.length >= outBase.length * 0.8;
  gate.push({
    name: `功能校验 ${verifyCmd}`,
    ok: sameCode && !badWord && notCollapsed,
    out: `exit ${baseRun.status}→${after.status} / 输出 ${outBase.length}→${outAfter.length} 字符${badWord ? ' / 含未定义或类型错误' : ''}${sameCode ? '' : ' / ' + outAfter.split(/\r?\n/).filter(Boolean).slice(-2).join(' | ').slice(0, 200)}`,
  });
}

const red = gate.filter((g) => !g.ok);
say('\n── 验证 ──');
for (const g of gate) say(`  ${g.ok ? '✓' : '✗'} ${g.name}${g.out ? '：' + g.out : ''}`);
if (red.length) {
  rollback(`有 ${red.length} 关没过`);
  process.exit(1);
}
say('\n✓ 全过。');
} catch (err) {
  rollback(`验证过程自己崩了（${err && err.message}）`);
  process.exit(1);
}