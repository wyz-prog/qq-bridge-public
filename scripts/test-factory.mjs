#!/usr/bin/env node
/**
 * 切刀工厂自测（2026-12-18）。
 *
 * 为什么工厂要有自己的测试：工厂会改源码，它自己出 bug 比手写切刀更危险——手写切刀一次只影响一刀，
 * 工厂的 bug 会批量复制到每一刀。这里的用例全打在「会静默出错」的判据上：
 *   · 抠不到超线文件 → 必须返回空数组让调用方当红报，不许当绿；
 *   · 段边界靠 AST，不靠缩进：嵌套函数不算顶层段；
 *   · 来源不明的名字必须拦住（放过去就是运行时 ReferenceError）；
 *   · 语句块不许当声明搬（会改执行顺序）；
 *   · 引用本文件符号的段要提示补 export，不是默默搬走。
 *
 * 用法：node scripts/test-factory.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanFile, parseCapFailures, findTextAssertions, planInnerCuts } from './factory-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, 'state', 'tmp-factory-test');
let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${detail ? ' —— ' + detail : ''}`); }
};

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

// ── 1. 超线清单解析 ───────────────────────────────────────
console.log('\n[1] parseCapFailures：抠不到就要返回空，不许猜');
const realFormat = [
  '[file-cap] ✗ 提交被拒：这些文件超了行数上限',
  '  · src/a.js 900 行 > 上限 800（比基线多 100 行）',
  '  · scripts/b.mjs 1300 行 > 上限 1200（新文件超默认线）',
].join('\n');
const parsed = parseCapFailures(realFormat);
ok('两个文件都抠出来', parsed.length === 2, `实际 ${parsed.length}`);
ok('行数与超线数正确', parsed[0].lines === 900 && parsed[0].over === 100, JSON.stringify(parsed[0]));
ok('绿输出 → 空数组', parseCapFailures('[file-cap] ✓ 没有文件越过天花板').length === 0);
ok('空输出 → 空数组', parseCapFailures('').length === 0);
// 2026-12-18：真红的那一段用的是 `✗` 而不是 `·`，原来只认 `·` → 判红了却抠不出文件，
// 报警里写着「有文件超线」而清单是空的。钉死这个格式。
const mustFixFormat = [
  '[file-cap] 2236 个文件 · src 139922 行',
  '  ── 快到了 ──',
  '  · src/c.js 786 行，离上限 800 只剩 14 行',
  '  ── 必须处理 ──',
  '  ✗ scripts/d.mjs 1483 行 > 上限 1417（比上次又多了 66 行）',
].join('\n');
const mustFix = parseCapFailures(mustFixFormat);
ok('「必须处理」段的 ✗ 也能抠出来', mustFix.length === 1 && mustFix[0].file === 'scripts/d.mjs', JSON.stringify(mustFix));
ok('只提醒不判红的「快到线了」不会算成超线', !mustFix.some((x) => x.over <= 0), JSON.stringify(mustFix));

// ── 2. 段与依赖 ───────────────────────────────────────────
console.log('\n[2] scanFile：AST 分段与依赖分类');
const sample = [
  "import fs from 'node:fs';",
  "import { join } from 'node:path';",
  'const LIMIT = 3;',
  'function innerHelper(x) { return x + LIMIT; }',
  'export function usesBoth(n) {',
  '  const p = join("a", "b");',
  '  fs.existsSync(p);',
  '  return innerHelper(n);',
  '}',
  'function lonely(n) {',
  '  console.log(n);',
  '  return n * 2;',
  '}',
  'steps.push({ id: "x" });',
].join('\n');
const samplePath = path.join(TMP, 'sample.mjs');
fs.writeFileSync(samplePath, sample, 'utf8');
const sc = scanFile(samplePath);
const byName = Object.fromEntries(sc.segments.map((s) => [s.name, s]));
ok('三段声明都识别到', ['LIMIT', 'innerHelper', 'usesBoth', 'lonely'].every((n) => byName[n]), Object.keys(byName).join(','));
ok('嵌套函数不算顶层段', !byName['usesBoth'] || byName['usesBoth'].kind === 'function');
ok('usesBoth 认出本文件依赖 innerHelper', byName.usesBoth.depsLocal.includes('innerHelper'), byName.usesBoth.depsLocal.join(','));
ok('usesBoth 认出 import 依赖 fs/join', byName.usesBoth.depsImport.sort().join(',') === 'fs,join', byName.usesBoth.depsImport.join(','));
ok('lonely 零本文件依赖', byName.lonely.depsLocal.length === 0, byName.lonely.depsLocal.join(','));
ok('lonely 只有全局依赖', byName.lonely.depsImport.length === 0 && byName.lonely.depsGlobal.includes('console'));
ok('语句块被标成不可搬', sc.segments.some((s) => s.notMovable && /ExpressionStatement/.test(String(s.name))), sc.segments.map((s) => s.name).join('|'));
ok('export 段被标 exported', byName.usesBoth.exported === true);

// ── 3. 文本断言识别 ───────────────────────────────────────
console.log('\n[3] findTextAssertions：搬走会假红的断言必须被找出来');
const fakeTest = path.join(TMP, 'test-fake.mjs');
fs.writeFileSync(fakeTest, [
  "const src = read('src/x.js');",
  "const markers = [['折叠', 'foldPhrase(']];",
].join('\n'), 'utf8');
const hits = findTextAssertions('foldPhrase', [fakeTest], ROOT);
ok('字符串断言被命中', hits.length === 1 && hits[0].where.length === 1, JSON.stringify(hits));
ok('没出现的符号不命中', findTextAssertions('notThere', [fakeTest], ROOT).length === 0);

// ── 4. factory-cut 的拒绝路径 ────────────────────────────
console.log('\n[4] factory-cut：该拦的拦住，该预演的能预演');
const cut = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'factory-cut.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' });

const unknownSrc = path.join(TMP, 'unknown.mjs');
fs.writeFileSync(unknownSrc, ['function f() {', '  return mysteryCall();', '}'].join('\n'), 'utf8');
let r = cut(['--file', path.relative(ROOT, unknownSrc), '--name', 'f']);
ok('来源不明的名字 → 拒绝', r.status === 1 && /来源不明/.test(r.stderr), `exit ${r.status} ${(r.stderr || '').slice(0, 120)}`);

const localDep = path.join(TMP, 'localdep.mjs');
fs.writeFileSync(localDep, [
  'const BASE = 10;',
  'function calc(n) {',
  '  return BASE + n;',
  '}',
].join('\n'), 'utf8');
r = cut(['--file', path.relative(ROOT, localDep), '--name', 'calc']);
ok('依赖本文件符号 → 预演通过并提示补 export', r.status === 0 && /补 export/.test(r.stdout), `exit ${r.status} ${(r.stdout || '').slice(-160)}`);
ok('预演不写盘', !fs.existsSync(path.join(TMP, 'localdep-base.js')) && !fs.existsSync(path.join(TMP, 'localdep-calc.js')));

r = cut(['--file', path.relative(ROOT, localDep), '--name', 'nope']);
ok('段不存在 → 拒绝', r.status === 1 && /没有名为/.test(r.stderr), `exit ${r.status}`);

// ── 5. 真搬一次（未入库文件，对拍应显式跳过而不是假绿）──
console.log('\n[5] factory-cut --apply：未入库文件的对拍必须显式跳过');
r = cut(['--file', path.relative(ROOT, localDep), '--name', 'calc', '--apply']);
const outTxt = `${r.stdout}${r.stderr}`;
ok('apply 成功（exit 0）', r.status === 0, `exit ${r.status}: ${outTxt.slice(-200)}`);
ok('对拍显式跳过而不是静默通过', /跳过：该文件不在 HEAD 里/.test(outTxt), outTxt.slice(-200));
const newMod = path.join(TMP, 'localdep-calc.mjs');
ok('新模块已生成且 export', fs.existsSync(newMod) && /^export function calc/m.test(fs.readFileSync(newMod, 'utf8')), `存在=${fs.existsSync(newMod)}`);
const mainNow = fs.readFileSync(localDep, 'utf8');
ok('主文件已 import 新模块', /import \{ calc \} from '\.\/localdep-calc\.mjs'/.test(mainNow), mainNow.slice(0, 200));
ok('import 与下一条语句没糊在一行', !/\.mjs';[^\r\n]/.test(mainNow), mainNow.slice(0, 200));
ok('主文件已不再定义 calc', !/^function calc/m.test(mainNow));
ok('被依赖的 BASE 补了 export', /^export const BASE = 10;/m.test(mainNow), mainNow.slice(0, 160));

// ── 6. 第二把刀：步骤段（steps.push 块）────────────────
console.log('\n[6] factory-steps：步骤段的边界、赋值与 env 完整性');
const stepsFile = path.join(TMP, 'wf.mjs');
fs.writeFileSync(stepsFile, [
  "import fs from 'node:fs';",
  'const ROOT = "/tmp";',
  'const steps = [];',
  'steps.push({',
  "  id: 'a',",
  '  run() { return fs.existsSync(ROOT); },',
  '});',
  'steps.push({',
  "  id: 'b',",
  '  run() { return 1; },',
  '});',
  'const AFTER = 1;',
  'let counter = 0;',
  'steps.push({',
  "  id: 'c',",
  '  run() { counter += 1; return counter; },',
  '});',
].join('\n'), 'utf8');
const cuts = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'factory-steps.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, FACTORY_CUT_DEPTH: '' },
});
const relSteps = path.relative(ROOT, stepsFile);

let rs = cuts(['--file', relSteps, '--range', 'L4-L11', '--name', 'registerAB', '--skip-verify']);
ok('步骤块区间 → 预演通过', rs.status === 0, `exit ${rs.status} ${(rs.stderr || '').slice(0, 160)}`);
ok('env 含 import 进来的名字（fs）', /env 依赖：.*\bfs\b/.test(rs.stdout), (rs.stdout || '').match(/env 依赖：.*/)?.[0] || '');
ok('env 含本文件顶层名（ROOT）', /env 依赖：.*\bROOT\b/.test(rs.stdout));
ok('抠出两个步骤 id', /步骤 id：a, b/.test(rs.stdout), (rs.stdout || '').match(/步骤 id：.*/)?.[0] || '');

rs = cuts(['--file', relSteps, '--range', 'L4-L12', '--name', 'registerAB2', '--skip-verify']);
ok('区间含声明段 → 拒绝', rs.status === 1 && /有声明段/.test(rs.stderr), `exit ${rs.status} ${(rs.stderr || '').slice(0, 160)}`);

rs = cuts(['--file', relSteps, '--range', 'L14-L17', '--name', 'registerC', '--skip-verify']);
ok('给顶层 let 赋值 → 拒绝', rs.status === 1 && /给顶层名字赋值/.test(rs.stderr), `exit ${rs.status} ${(rs.stderr || '').slice(0, 200)}`);

rs = cuts(['--file', relSteps, '--range', 'L4-L11', '--name', 'registerAB', '--skip-verify', '--apply']);
ok('apply 成功', rs.status === 0, `exit ${rs.status} ${(rs.stderr || '').slice(-200)}`);
const wfMod = path.join(TMP, 'wf-ab.mjs');
ok('新模块解构出 fs 与 ROOT', fs.existsSync(wfMod) && /const \{ ROOT, fs \} = env;/.test(fs.readFileSync(wfMod, 'utf8')), fs.existsSync(wfMod) ? fs.readFileSync(wfMod, 'utf8').slice(0, 200) : '没生成');
const wfMain = fs.readFileSync(stepsFile, 'utf8');
ok('主文件调用时把 fs 与 ROOT 传进去', /registerAB\(steps, \{ ROOT, fs \}\);/.test(wfMain), wfMain.slice(0, 240));

// ── 7. 签名降级与顶层 await（都是真切 doctor 时炸出来的）────
console.log('\n[7] factory-steps：没有 steps 变量要降级签名，顶层 await 要升级成 async');
const noSteps = path.join(TMP, 'wf2.mjs');
fs.writeFileSync(noSteps, [
  'const CFG = 1;',
  'const out = [];',
  'out.push(await Promise.resolve(CFG));',
].join('\n'), 'utf8');
let r7 = cuts(['--file', path.relative(ROOT, noSteps), '--range', 'L3-L3', '--name', 'registerNoSteps', '--skip-verify', '--apply']);
ok('apply 成功（无 steps 文件）', r7.status === 0, `exit ${r7.status} ${(r7.stderr || '').slice(-160)}`);
const noStepsMod = path.join(TMP, 'wf2-no-steps.mjs');
const noStepsText = fs.existsSync(noStepsMod) ? fs.readFileSync(noStepsMod, 'utf8') : '';
ok('顶层 await → export async function', /export async function registerNoSteps\(env\)/.test(noStepsText), noStepsText.slice(0, 160));
ok('没有 steps 时签名不带 steps 参数', !/registerNoSteps\(steps/.test(noStepsText));

const innerAwait = path.join(TMP, 'wf3.mjs');
fs.writeFileSync(innerAwait, [
  'const steps = [];',
  "steps.push({ id: 'x', async run() { return await Promise.resolve(1); } });",
].join('\n'), 'utf8');
r7 = cuts(['--file', path.relative(ROOT, innerAwait), '--range', 'L2-L2', '--name', 'registerInner', '--skip-verify', '--apply']);
const innerText = fs.existsSync(path.join(TMP, 'wf3-inner.mjs')) ? fs.readFileSync(path.join(TMP, 'wf3-inner.mjs'), 'utf8') : '';
ok('await 只在嵌套函数里 → 不加 async', r7.status === 0 && /export function registerInner\(steps, env\)/.test(innerText), innerText.slice(0, 160));

// ── 8. 第三把刀：巨型函数内部段落（2026-12-18）────────────
// 判据专挑「不会报错、只会行为悄悄变」的那些：跑掉的名字没带回、依赖在后面才声明、
// 认不出的名字被当全局放行、区间切断语句。
console.log('\n[8] factory-inner：函数内段落的对齐、晚声明、逃逸名与未知名');
const inn = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'factory-inner.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, FACTORY_CUT_DEPTH: '' },
});
const innerFile = path.join(TMP, 'inner1.mjs');
fs.writeFileSync(innerFile, [
  'const BASE = 2;',                                        // L1
  'function bigFn(conf) {',                                 // L2
  '  const early = 1;',                                     // L3
  '  const mid = {',                                        // L4
  '    a: early + BASE, b: conf,',                          // L5
  '  };',                                                   // L6
  '  const zz = mmm + 1;',                                  // L7
  '  const mmm = 1;',                                       // L8
  '  const nopeUse = nope;',                                // L9
  '  return mid.a + zz + mmm + nopeUse;',                   // L10
  '}',                                                      // L11
].join('\n'), 'utf8');
const relInner = path.relative(ROOT, innerFile);

let ri = inn(['--file', relInner, '--in', 'bigFn', '--range', 'L3-L6', '--name', 'buildMid', '--returns', 'mid']);
ok('函数内区间 → 预演通过', ri.status === 0, `exit ${ri.status} ${(ri.stderr || '').slice(0, 160)}`);
ok('env 只带真正要的（BASE/conf）', /env 依赖 2 个：BASE, conf/.test(ri.stdout), (ri.stdout || '').match(/env 依赖.*/)?.[0] || '');
ok('主文件会带回 mid', /带回：mid/.test(ri.stdout));

ri = inn(['--file', relInner, '--in', 'bigFn', '--range', 'L3-L6', '--name', 'buildMid']);
ok('区间声明的名字被外面用到却不带回 → 拒绝', ri.status === 1 && /没列进 --returns/.test(ri.stderr), `exit ${ri.status} ${(ri.stderr || '').slice(0, 200)}`);

ri = inn(['--file', relInner, '--in', 'bigFn', '--range', 'L7-L7', '--name', 'buildZZ', '--returns', 'zz']);
ok('依赖在后面才声明 → 拒绝（否则调用时 TDZ）', ri.status === 1 && /区间之后才声明/.test(ri.stderr), `exit ${ri.status} ${(ri.stderr || '').slice(0, 200)}`);

ri = inn(['--file', relInner, '--in', 'bigFn', '--range', 'L9-L9', '--name', 'buildNope', '--returns', 'nopeUse']);
ok('认不出的名字 → 拒绝，不当全局放行', ri.status === 1 && /来源不明/.test(ri.stderr), `exit ${ri.status} ${(ri.stderr || '').slice(0, 200)}`);

ri = inn(['--file', relInner, '--in', 'bigFn', '--range', 'L3-L4', '--name', 'buildCut', '--returns', 'early,mid']);
ok('区间切断语句 → 拒绝', ri.status === 1 && /切断了函数体内的语句/.test(ri.stderr), `exit ${ri.status} ${(ri.stderr || '').slice(0, 200)}`);

ri = inn(['--file', relInner, '--in', 'bigFn', '--range', 'L3-L6', '--name', 'buildMid', '--returns', 'mid', '--apply']);
ok('apply 成功（函数内段落）', ri.status === 0, `exit ${ri.status} ${(ri.stderr || '').slice(-200)}`);
const innerModPath = path.join(TMP, 'inner1-mid.mjs');
const innerMod = fs.existsSync(innerModPath) ? fs.readFileSync(innerModPath, 'utf8') : '';
ok('新模块把块逐字搬走（缩进不变）', /^  const mid = \{$/m.test(innerMod) && /^  \};$/m.test(innerMod), innerMod.slice(0, 200));
ok('新模块与原区间逐行对拍通过', /逐字一致/.test(ri.stdout), (ri.stdout || '').match(/逐字一致.*/)?.[0] || '');
const innerMain = fs.readFileSync(innerFile, 'utf8');
ok('主文件在原位置换成调用', /const mid = buildMid\(/.test(innerMain), innerMain.slice(0, 300));

const awaitInner = path.join(TMP, 'inner2.mjs');
fs.writeFileSync(awaitInner, [
  'async function g(p) {',                                  // L1
  '  const a = await Promise.resolve(p);',                  // L2
  '  return a;',                                            // L3
  '}',                                                      // L4
].join('\n'), 'utf8');
ri = inn(['--file', path.relative(ROOT, awaitInner), '--in', 'g', '--range', 'L2-L2', '--name', 'buildA', '--returns', 'a', '--apply']);
const awaitModPath = path.join(TMP, 'inner2-a.mjs');
const awaitMod = fs.existsSync(awaitModPath) ? fs.readFileSync(awaitModPath, 'utf8') : '';
ok('块内有 await → async 函数', ri.status === 0 && /export async function buildA\(env\)/.test(awaitMod), `${ri.status} ${awaitMod.slice(0, 120)}`);
const awaitMain = fs.readFileSync(awaitInner, 'utf8');
ok('调用处补上 await', /const a = await buildA\(/.test(awaitMain), awaitMain.slice(0, 300));

console.log('\n[9] planInnerCuts：给巨型函数提切点，提案必须能被刀自己的预演接受');
const planFile = path.join(TMP, 'inner-plan.mjs');
const planLines = ['const BASE = 1;', 'function big(seed) {', '  let acc = seed + BASE;'];
for (let i = 0; i < 160; i++) planLines.push(`  acc = acc + ${i % 7} * ${(i % 3) + 1};`);
planLines.push('  return acc;', '}');
planLines.push('function flowy(x) {');
for (let i = 0; i < 60; i++) {
  planLines.push(`  if (x % 3 === ${i % 3}) return ${i};`, `  x = x + ${i % 5};`, `  x = x * 2;`);
}
planLines.push('  return x;', '}');
planLines.push('function tiny() { return 1; }');
fs.writeFileSync(planFile, planLines.join('\n'), 'utf8');

const plan = planInnerCuts(planFile);
const bigPlan = plan.proposals.find((p) => p.fn === 'big');
ok('无控制流的巨块 → 提出切点', !!bigPlan, JSON.stringify(plan.proposals.map((p) => p.fn)));
ok('提案带区间与可执行命令', !!bigPlan && bigPlan.endLine > bigPlan.startLine && /factory-inner\.mjs --file .* --in big/.test(bigPlan.command || ''), bigPlan?.command || '无');
ok('带 return 的函数明确判不可切（不是静默漏掉）', plan.skipped.some((s) => s.fn === 'flowy' && !!s.reason), JSON.stringify(plan.skipped.map((s) => `${s.fn}:${s.reason}`)));
ok('短函数不参与', !plan.proposals.some((p) => p.fn === 'tiny') && !plan.skipped.some((s) => s.fn === 'tiny'));
const planPrev = inn(['--file', path.relative(ROOT, planFile), '--in', bigPlan.fn, '--range', `L${bigPlan.startLine}-L${bigPlan.endLine}`, '--name', 'buildBigPart', ...(bigPlan.returns.length ? ['--returns', bigPlan.returns.join(',')] : [])]);
ok('提案能通过刀自己的预演（提点与刀同一口径）', planPrev.status === 0, `exit ${planPrev.status} ${(planPrev.stderr || '').slice(0, 160)}`);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
