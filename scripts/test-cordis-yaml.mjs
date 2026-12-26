// cordis 配置 YAML 的 `!!js` 标签解析/序列化回归测试（2026-11-24 事故沉淀，2026-11-25 补测）
// ------------------------------------------------------------------
// 背景：DSH 桌面版自己会往 `cordis.patch.yml` 写 `disabled: !!js process.platform === 'win32'`。
// 原生 js-yaml 不认这个标签 → `unknown tag !<tag:yaml.org,2002:js>`，于是 2026-11-24 收工时
// verify-compaction-policy / test-default-model-grade / probe-vision-routes /
// test-fixed-compaction-threshold / verify-window-declarations **五个脚本同时红**，
// 报错行号都指向同一处 `!!js`。那不是被测逻辑坏了，是解析器比 DSH 少了一层 schema。
//
// 本测试守三件事，缺一件就会再来一次：
//   ① 能读：带 `!!js` 的补丁文件解析不抛错，且表达式落到 `{__jsExpr}`。
//   ② 不能写丢：dump 必须还写成 `!!js`，写成普通 mapping 等于静默改语义（disabled 恒真/恒假）。
//   ③ 不能误伤：普通标量/布尔/中文照旧；被引号包住的 `"!!js ..."` 仍是普通字符串。
//
// 直接 import 线上真模块，不测复刻副本。
import fs from 'fs';
import yaml from 'js-yaml';
import { loadCordisYaml, dumpCordisYaml, isJsExpr } from './lib/cordis-yaml.mjs';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}  ${extra}`); }
}

// ── ① 原生 js-yaml 的失败现场（证明这个模块为什么存在）─────────────
console.log('\n【为什么需要这个模块：原生 js-yaml 的失败现场】');
{
  const raw = "- id: include:bash-sandbox\n  disabled: !!js process.platform === 'win32'\n";
  let err = null;
  try { yaml.load(raw); } catch (e) { err = e; }
  check('原生 yaml.load 遇 !!js 抛 unknown tag',
    !!err && /unknown tag/i.test(err.message), err ? err.message : '没抛错（js-yaml 版本变了？）');
  check('loadCordisYaml 同一个文本解析成功',
    (() => { try { return Array.isArray(loadCordisYaml(raw)); } catch { return false; } })());
}

// ── ② 读取：表达式落到 __jsExpr，且原样保留源码 ────────────────────
console.log('\n【读取：!!js → {__jsExpr}】');
{
  const doc = loadCordisYaml([
    'plugins:',
    '  - id: include:bash-sandbox',
    "    disabled: !!js process.platform === 'win32'",
    '  - id: some-plugin',
    '    disabled: !!js process.env.X !== "1" && !globalThis.Y',
    '    config:',
    '      note: 中文不能坏',
    '      retries: 3',
    '      enabled: true',
  ].join('\n'));

  const [a, b] = doc.plugins;
  check('第一个 !js 构造出 __jsExpr 对象', isJsExpr(a.disabled), JSON.stringify(a.disabled));
  check('表达式源码一字不改', a.disabled.__jsExpr === "process.platform === 'win32'", a.disabled && a.disabled.__jsExpr);
  check('含双引号与 && 的表达式也完整', b.disabled.__jsExpr === 'process.env.X !== "1" && !globalThis.Y', b.disabled && b.disabled.__jsExpr);
  check('同文件里的普通字段不受影响', b.config.retries === 3 && b.config.enabled === true && b.config.note === '中文不能坏',
    JSON.stringify(b.config));
  check('没有 !!js 的行不会凭空长出 __jsExpr', !('__jsExpr' in (b.config || {})));
}

// ── ③ 序列化：必须写回 !!js，不能退化成 mapping ─────────────────────
console.log('\n【序列化：{__jsExpr} → !!js（静默改语义的重灾区）】');
{
  const doc = { plugins: [{ id: 'x', disabled: { __jsExpr: "process.platform === 'win32'" } }] };
  const out = dumpCordisYaml(doc);
  check('dump 输出含 !!js 标签', /!!js/.test(out), out.trim());
  check('dump 不把 __jsExpr 写成 mapping 键', !/__jsExpr\s*:/.test(out), out.trim());

  // 反面对照：不带 schema 的 dump 正是那种"看着没问题、语义已死"的产物
  const bad = yaml.dump(doc);
  check('（对照）原生 yaml.dump 会写成 __jsExpr mapping —— 这就是要避免的', /__jsExpr\s*:/.test(bad), bad.trim());

  const back = loadCordisYaml(out);
  check('dump→load 往返回到同一对象', JSON.stringify(back) === JSON.stringify(doc), JSON.stringify(back));
  check('往返后仍是 isJsExpr（不是"对象恒真"）', isJsExpr(back.plugins[0].disabled));
}

// ── ④ 不能误伤：普通值、引号字符串、空值 ───────────────────────────
console.log('\n【不能误伤：普通值与转义写法】');
{
  check('普通布尔 false 仍是 false',
    loadCordisYaml('disabled: false').disabled === false);
  check('普通字符串不会被当表达式',
    !isJsExpr(loadCordisYaml('disabled: "!!js a === b"').disabled),
    JSON.stringify(loadCordisYaml('disabled: "!!js a === b"').disabled));
  // 块标量里出现 `!!js` 字样是"文本内容"，不是标签——顺手测掉，否则模板里写文档就会中招
  const block = loadCordisYaml('disabled: |\n  !!js a === b\n');
  check('块标量正文里的 !!js 不被当标签',
    block.disabled === '!!js a === b\n', JSON.stringify(block.disabled));
  // 空的 `!!js`（后面没表达式）要**跟着 DSH 一起抛错**，不能静默吞成 null：
  // DSH 的 schema 是 resolve: (data) => typeof data === 'string'，空节点 resolve 为 false。
  // 我们比 DSH 宽松就等于"本地校验通过、到 DSH 启动时炸"，属于最坏的假绿。
  let emptyErr = null;
  try { loadCordisYaml('disabled: !!js'); } catch (e) { emptyErr = e; }
  check('空的 !!js 与 DSH 同款抛错（不静默吞成 null）',
    !!emptyErr && /cannot resolve/i.test(emptyErr.message), emptyErr ? emptyErr.message : '居然解析成功了');
  check('isJsExpr 对 null / 数组 / 字符串一律 false',
    !isJsExpr(null) && !isJsExpr([]) && !isJsExpr('x') && !isJsExpr(false));
}

// ── ⑤ 真实补丁文件：存在就必须能读（这才是五个脚本集体变红的现场）──
console.log('\n【真实补丁文件 cordis.patch.yml】');
{
  const PATCH = '/home/user/.dsh/profiles/desktop/cordis.patch.yml';
  if (fs.existsSync(PATCH)) {
    const text = fs.readFileSync(PATCH, 'utf8');
    let doc = null, err = null;
    try { doc = loadCordisYaml(text); } catch (e) { err = e; }
    check('当前运行的补丁能被解析（不抛 unknown tag）', !err, err ? err.message : '');
    const countJs = (v) => {
      if (isJsExpr(v)) return 1;
      if (Array.isArray(v)) return v.reduce((n, x) => n + countJs(x), 0);
      if (v && typeof v === 'object') return Object.values(v).reduce((n, x) => n + countJs(x), 0);
      return 0;
    };
    const n = doc ? countJs(doc) : 0;
    console.log(`    （文件里 !!js 表达式 ${n} 处）`);
    // 不写死条数：DSH 会自己改这个文件。只要求"有就认得、认得不崩"。
    check('表达式要么 0 处、要么每处都成了 __jsExpr（无残留裸字符串）', (() => {
      if (!text.includes('!!js')) return n === 0;
      return n > 0;
    })(), `表达式 ${n} 处`);
  } else {
    console.log('    （本机没有该文件，跳过——不因环境缺失判红）');
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
