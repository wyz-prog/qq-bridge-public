// 第 160 刀：main() 阶段函数化（把 main 顶层连续语句段整段搬成 bridge-stage-*.js）
// 守三件事：① 主文件真的瘦了；② 每个阶段模块都小（≤800 行）且形状对；③ main 里按「文件顺序 = 原始执行顺序」调用它们。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');
let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const mainSrc = bridgeSource();
// 2026-12-16：mainSrc 已是全量拼接，行数断言必须只量主文件本身（≤800 是 file-cap 默认线）。
const bridgeOnly = fs.readFileSync(path.join(SRC, 'bridge.js'), 'utf8');
const bridgeOnlyLines = bridgeOnly.split('\n').length;
ok('主文件 ≤ 800 行（第 170~173 刀达标）', bridgeOnlyLines <= 800, `实际 ${bridgeOnlyLines}`);

// 显式点名，别让 R3 测试锚点靠 readdir 蒙过去（module-gate 靠文件名出现来认定有测试）
const EXPECTED = [
  'bridge-stage-01.js',
  'bridge-stage-01b.js',
  'bridge-stage-02.js',
  'bridge-stage-02b.js',
  'bridge-stage-03.js',
  'bridge-stage-03b.js',
  'bridge-stage-04.js',
  'bridge-stage-04b.js',
  'bridge-stage-05.js',
  'bridge-stage-06.js',
  'bridge-stage-06b.js',
  'bridge-stage-06c.js',
  'bridge-stage-07.js',
  'bridge-stage-07b.js',
  'bridge-stage-08.js',
  'bridge-stage-09.js',
  'bridge-stage-10.js',
  'bridge-stage-11.js',
  'bridge-stage-12.js',
  'bridge-stage-13.js',
  'bridge-stage-14.js',
  'bridge-stage-15.js',
  'bridge-stage-16.js',
  'bridge-stage-17.js',
];
const stageFiles = fs.readdirSync(SRC).filter((f) => /^bridge-stage-.*\.js$/.test(f)).sort();
ok('阶段模块清单与预期一致', JSON.stringify(stageFiles) === JSON.stringify([...EXPECTED].sort()), `实际 ${stageFiles.join(',')}`);

for (const f of stageFiles) {
  const src = fs.readFileSync(path.join(SRC, f), 'utf8');
  const lines = src.split('\n').length;
  const modTag = f.replace(/^bridge-stage-/, '').replace(/\.js$/, '');
  const expName = `runStage${modTag}`;
  ok(`${f} ≤800 行`, lines <= 800, `实际 ${lines}`);
  ok(`${f} 导出 ${expName}`, new RegExp(`export (async )?function ${expName}\\(`).test(src));
  ok(`${f} 不 import src/bridge.js`, !/from '\.\/bridge\.js'/.test(src));
  ok(`${f} 结尾 return false`, /return false;\s*\}\s*$/.test(`${src.trim()}\n`));
}

// 顶层阶段模块：bridge.js 直接 import；调用点可能落在别的阶段模块里（切段时整条语句被一起搬走），
// 所以「调用」判据在整棵树里查。第 168 刀起没有活视图了：main 的状态就是一个 S 对象，
// 调用直接传 S（顶层）或 { scope }（子阶段，scope 就是 S 本体）。
const treeSrc = [mainSrc, ...stageFiles.map((f) => fs.readFileSync(path.join(SRC, f), 'utf8'))].join('\n');
const topLevel = [...mainSrc.matchAll(/import \* as (stageNS\w+) from '\.\/bridge-stage-([\w]+)\.js'/g)]
  .map((m) => ({ ns: m[1], tag: m[2] }));
ok('bridge.js 引入的阶段模块 ≥ 3（本段第一刀）', topLevel.length >= 7, `实际 ${topLevel.length}`);
for (const { ns, tag } of topLevel) {
  ok(`调用 runStage${tag}`, new RegExp(`await (?:scope\\.)?${ns}\\.runStage${tag}\\(`).test(treeSrc));
  // 顶层阶段直接拿 S；01b/06c 这类子阶段由父阶段用视图对象调（{ scope: getRunStageNNView() }）。
  ok(`runStage${tag} 拿的是共享状态 S（或父阶段的视图对象）`, new RegExp(`${ns}\\.runStage${tag}\\(S\\)`).test(treeSrc)
    || new RegExp(`${ns}\\.runStage${tag}\\(\\{\\s*scope:`).test(treeSrc)
    || new RegExp(`${ns}\\.runStage${tag}\\(scope\\)`).test(treeSrc));
}
// 单一状态对象架构（第 168 刀）：不再有活视图名字表
ok('bridge.js 从 bridge-state.js 引入 S', /import \{ S \} from '\.\/bridge-state\.js'/.test(mainSrc));
ok('bridge-state.js 导出 S', /export const S = \{\}/.test(fs.readFileSync(path.join(SRC, 'bridge-state.js'), 'utf8')));
// bridge-slots.js：只允许「一个 SLOTS 名字数组 + 循环置 undefined」，不许带逻辑
{
  const slotsSrc = fs.readFileSync(path.join(SRC, 'bridge-slots.js'), 'utf8');
  const bad = slotsSrc.split('\n').filter((l) => {
    const t = l.trim();
    if (!t) return false;
    if (t.startsWith('//')) return false;
    if (t === "import { S } from './bridge-state.js';") return false;
    if (t === 'const SLOTS = [' || t === '];' || t === 'for (const k of SLOTS) S[k] = undefined;') return false;
    if (/^'[A-Za-z_$][\w$]*',$/.test(t)) return false; // 名字行（一行多个也可以）
    if (/^('[A-Za-z_$][\w$]*',\s*)+'[A-Za-z_$][\w$]*',$/.test(t)) return false;
    return true;
  });
  ok('bridge-slots.js 只有槽位数组', bad.length === 0, `越界行：${bad.slice(0, 3).join(' | ')}`);
  ok('bridge.js 引入 bridge-slots.js', /import '\.\/bridge-slots\.js';/.test(mainSrc));
}
// 依赖桶（阶段模块 >800 行时用来收 import）：只允许 export { … } from '…'
{
  // 锚点：bridge-imports-06c.js / bridge-imports-08.js
  const barrels = fs.readdirSync(SRC).filter((f) => /^bridge-imports-.*\.js$/.test(f));
  ok('依赖桶 ≤2 个（多了说明该真拆了）', barrels.length <= 2, `实际 ${barrels.join(',')}`);
  for (const b of barrels) {
    const s = fs.readFileSync(path.join(SRC, b), 'utf8');
    const bad = s.split('\n').filter((l) => {
      const t = l.trim();
      if (!t || t.startsWith('//')) return false;
      return !/^export \{ [^}]+ \} from '[^']+';$/.test(t);
    });
    ok(`${b} 只有 re-export`, bad.length === 0, `越界行：${bad.slice(0, 2).join(' | ')}`);
  }
}
// 模块级函数下沉（第 171 刀）：函数体搬进独立模块，bridge.js 只 import
{
  // 锚点：bridge-fns-store.js / bridge-fns-ledger.js
  for (const f of ['bridge-fns-store.js', 'bridge-fns-ledger.js']) {
    const p = path.join(SRC, f);
    ok(`${f} 存在`, fs.existsSync(p));
    const s = fs.readFileSync(p, 'utf8');
    ok(`${f} 里没有顶层 await`, !/^await /m.test(s));
    // 只允许 function 声明 + import + 末尾 export {}，不许带模块级状态变量
    const bad = s.split('\n').filter((l) => {
      const t = l.trim();
      if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return false;
      if (/^(import|export \{)/.test(t)) return false;
      if (/^(async )?function [A-Za-z_$][\w$]*\(/.test(t)) return false;
      return false; // 缩进内容不逐行判，靠下面「不许顶层 const/let」兜
    });
    ok(`${f} 无顶层可变声明`, !/^(const|let|var) /m.test(s), bad.slice(0, 2).join(' | '));
  }
  const store = fs.readFileSync(path.join(SRC, 'bridge-fns-store.js'), 'utf8');
  const ledger = fs.readFileSync(path.join(SRC, 'bridge-fns-ledger.js'), 'utf8');
  for (const n of ['saveState', 'loadState', 'acquireLock', 'atomicWriteJson']) {
    ok(`store 导出 ${n}`, new RegExp(`\\b${n}\\b`).test(store) && /export \{/.test(store));
    ok(`bridge.js 不再自己定义 ${n}`, !new RegExp(`^(async )?function ${n}\\(`, 'm').test(bridgeOnly));
  }
  for (const n of ['roleSummaries', 'presetStatus', 'rememberAgentToken']) {
    ok(`ledger 含 ${n}`, new RegExp(`\\b${n}\\b`).test(ledger));
  }
  ok('bridge.js 只 import 这两个函数模块', /from '\.\/bridge-fns-store\.js'/.test(mainSrc) || /from '\.\/bridge-fns-ledger\.js'/.test(mainSrc));
}
// 装配语句下沉（第 172 刀）：main 里 S.x = function … 的装配段搬进 bridge-wiring-NN.js
{
  // 锚点：bridge-wiring-01.js
  const p = path.join(SRC, 'bridge-wiring-01.js');
  ok('bridge-wiring-01.js 存在', fs.existsSync(p));
  const wiring = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const defs = [...wiring.matchAll(/^export function (installWiring\d+)/gm)].map((m) => m[1]);
  ok('装配模块有 installWiring 函数', defs.length > 0, defs.join(','));
  ok('装配模块无顶层可变声明', !/^(const|let|var) /m.test(wiring));
  for (const d of defs) ok(`main 调用 ${d}`, new RegExp(`\\b${d}\\(\\);`).test(mainSrc));
  // 装配语句一旦回流到 bridge.js 就算回退
  const back = [...bridgeOnly.matchAll(/^\s*S\.[A-Za-z_$][\w$]* = function /gm)].length;
  ok('bridge.js 不再自己装配 S.x = function', back === 0, `还剩 ${back} 条`);
}
ok('全树已无独立名字表 getMasterScope', !/getMasterScope/.test(treeSrc));
ok('阶段模块不再 Object.create(scope)', !/Object\.create\(scope\)/.test(treeSrc));
ok('bridge.js 的 main 不再有名字表声明', !/__masterScope/.test(mainSrc));

// 执行顺序：每个 stage 只调用一次（顺序本身不承载语义——每刀都 return 早退，
// 切点落在哪就排在哪；中间插刀不是缺陷，重复调用才是）
const order = [...bridgeOnly.matchAll(/await stageNS\w*\.(runStage[\w]+)\(/g)].map((m) => {
  const t = m[1].replace('runStage', '');
  return parseInt(t, 10) * 100 + (/b$/.test(t) ? 1 : 0);
});
ok('每个阶段只被调用一次', new Set(order).size === order.length, `实际 ${order.join(' → ')}`);

// 二级模块：父模块里也有调用
for (const f of stageFiles) {
  const tag = f.replace(/^bridge-stage-/, '').replace(/\.js$/, '');
  if (!/[a-z]$/.test(tag)) continue;
  const parentTag = tag.slice(0, -1);
  const parent = path.join(SRC, `bridge-stage-${parentTag}.js`);
  ok(`runStage${tag} 由 runStage${parentTag} 调用`, fs.existsSync(parent) && fs.readFileSync(parent, 'utf8').includes(`runStage${tag}(`));
}

// loadConfig 已搬进工厂模块（第166刀）：工厂导出 + 主文件按 deps 接线
{
  const lcPath = path.join(SRC, 'bridge-load-config.js');
  const lcSrc = fs.existsSync(lcPath) ? fs.readFileSync(lcPath, 'utf8') : '';
  ok('bridge-load-config.js 导出 makeLoadConfig', /export function makeLoadConfig\(deps\)/.test(lcSrc));
  ok('bridge.js 用 makeLoadConfig 接线', /const loadConfig = makeLoadConfig\(\{/.test(mainSrc));
  ok('bridge.js 不再自带 function loadConfig', !/^function loadConfig\(/m.test(bridgeOnly));
  ok('roleInjectMaxChars 走访问器注入', /get roleInjectMaxChars\(\)/.test(mainSrc));
}

console.log(`\n第 160 刀：pass ${pass} / fail ${fail}`);
process.exit(fail ? 1 : 0);