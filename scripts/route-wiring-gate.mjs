#!/usr/bin/env node
/**
 * 接线契约闸（2026-12-15）—— 今天线上 8 条控制台接口全 404 的直接原因就是它没被检查：
 *
 *   src/console-routes-*.js 里的 handler 形参是 `(req, url)`，
 *   而 src/bridge.js 调用时写的是 `({ req, url })`（当成一个对象传）。
 *   于是 req 拿到的是 `{ req, url }`，`req.method` 是 undefined，
 *   每个 handler 第一行的路由守卫都 `return false` → 落到外层 404。
 *
 * 为什么测试没抓住：35 条直测按 `route(req, url)` 两参调用，是对的；
 * 出错的是**调用方**，而没有任何测试检查调用方与模块之间的这套约定。
 *
 * 本闸只做一件事：把「模块怎么收参数」与「bridge 怎么传参数」放在一起比。
 * 不一致就红，并指出该改哪边。
 *
 * 用法：
 *   node scripts/route-wiring-gate.mjs            # 人类输出
 *   node scripts/route-wiring-gate.mjs --json     # 机器读
 *   node scripts/route-wiring-gate.mjs --self-test  # 证明判据能红（喂 4 组样例）
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const SRC = path.join(ROOT, 'src');

/** 把形参/实参文本归类成约定标识 */
function classify(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'none';
  if (/^\{\s*req\s*,\s*url\s*,\s*res\s*\}$/.test(t)) return 'object+res';
  if (/^\{\s*req\s*,\s*url\s*\}$/.test(t)) return 'object';
  const parts = t.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts[0] === 'req' && parts[1] === 'url' && parts.length === 2) return 'two';
  if (parts[0] === 'req' && parts[1] === 'url' && parts[2] === 'res' && parts.length === 3) return 'three';
  if (t.startsWith('{')) return 'object-other';
  // 单参形态（ctx / route(ctx)）：由调用方先赋值再调用，静态看不到二次调用，不参与判定
  if (!t.includes(',')) return 'single';
  return 'other:' + t.slice(0, 40);
}

/** 模块侧：factory 名 + 它返回的 handler 形参（表分发返回对象则记 table） */
function readModules() {
  const out = [];
  for (const f of fs.readdirSync(SRC)) {
    if (!/^console-routes-.*\.(js|mjs)$/.test(f)) continue;
    const t = fs.readFileSync(path.join(SRC, f), 'utf8');
    const factory = (t.match(/export (?:async )?function (create\w+)/) || [])[1];
    if (!factory) continue;
    const fn = t.match(/return (?:async )?function [\w$]*\s*\(([^)]*)\)/);
    if (fn) { out.push({ file: f, factory, kind: 'handler', param: classify(fn[1]) }); continue; }
    // 表分发：return { 'GET /api/x': ... }
    if (/return \{[\s\S]{0,400}?'(?:GET|POST|PUT|DELETE) \/api/.test(t)) {
      out.push({ file: f, factory, kind: 'table', param: 'table' });
      continue;
    }
    out.push({ file: f, factory, kind: 'unknown', param: 'unknown' });
  }
  return out;
}

/** 调用侧：createXxx(<deps对象>)(<实参>) 的实参
 *  2026-12-16：bridge.js 拆成 stage/装配层，路由分发调用点搬进了 src/console-route-table.js，
 *  不再都在 bridge.js 里。口径跟着结构走：扫 src 下所有 .js（模块自身的 `export function createXxx(deps)`
 *  后面不接 `)(`，判据自然跳过，不会误判成调用点）。 */
function readCallSites(factories) {
  const files = fs.readdirSync(SRC)
    .filter((f) => /\.js$/.test(f))
    .sort((a, b) => (a === 'bridge.js' ? -1 : b === 'bridge.js' ? 1 : a.localeCompare(b)));
  const bridge = files.map((f) => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
  const out = new Map();
  const skipWs = (k) => { while (k < bridge.length && /\s/.test(bridge[k])) k++; return k; };
  /** 从 '(' 之后的位置读一个实参表达式（括号配平） */
  const readArgsAt = (k) => {
    let d2 = 0;
    let arg = '';
    for (let j = k; j < bridge.length; j++) {
      const c = bridge[j];
      if ('([{'.includes(c)) d2++;
      if (')]}'.includes(c)) {
        if (d2 === 0) return { arg: classify(arg), raw: arg.trim().slice(0, 60), line: bridge.slice(0, k).split('\n').length };
        d2--;
      }
      arg += c;
    }
    return null;
  };
  /** 在 idx 处按「deps 是对象字面量 + 后面接 )( 」解析实参；不成立返回 null（那种出现多半是声明/import） */
  const tryAt = (name, idx) => {
    let i = skipWs(idx + name.length);           // 指向 deps 的 '('
    if (bridge[i] !== '(') return null;
    i = skipWs(i + 1);
    if (bridge[i] !== '{') return null;          // deps 不是对象字面量（如 __deps 数组），跳过
    // 花括号配平，避开 deps 里的箭头函数把 () 深度带歪
    let d = 0;
    for (; i < bridge.length; i++) {
      if (bridge[i] === '{') d++;
      else if (bridge[i] === '}') { d--; if (!d) { i++; break; } }
    }
    i = skipWs(i);
    if (bridge[i] !== ')') return null;
    i = skipWs(i + 1);
    if (bridge[i] !== '(') return null;          // 没有「再调一次」，说明这处不是路由分发
    return readArgsAt(i + 1);
  };
  for (const name of factories) {
    // 同一个名字在源里可能出现多次（声明、import、真调用），逐个位置试，直到解析出「二次调用」
    for (let from = 0; ;) {
      const idx = bridge.indexOf(name + '(', from);
      if (idx < 0) break;
      const hit = tryAt(name, idx);
      if (hit) { out.set(name, hit); break; }
      from = idx + name.length;
    }
    // 懒建形态（2026-12-16）：`if (!scope.createXImpl) scope.createXImpl = scope.createX({...})`
    // 紧跟 `scope.createXImpl({ req, url, … })` —— 工厂的二次调用被拆成两步，静态上不在同一行。
    // 这种写法照样是「模块收参 vs 调用实参」，取 Impl 那次调用的实参来判。
    if (!out.has(name)) {
      for (const m of bridge.matchAll(new RegExp(name + 'Impl\\s*\\(', 'g'))) {
        const hit = readArgsAt(m.index + m[0].length);
        // 只认「传对象字面量」的那次（getter/声明/单参转发都不算调用实参）
        if (hit && hit.raw.trim().startsWith('{')) { out.set(name, hit); break; }
      }
    }
  }
  return out;
}

function audit() {
  const mods = readModules();
  const calls = readCallSites(mods.map((m) => m.factory));
  const problems = [];
  for (const m of mods) {
    const c = calls.get(m.factory);
    // 表分发（返回 { 'GET /api/x': fn }）和形态未识别的模块不按「二次调用」判定
    if (m.kind === 'table' || m.kind === 'unknown' || m.param === 'single') continue;
    if (!c) { problems.push({ ...m, call: '(未找到调用)', want: m.param, why: '模块没被 bridge 调用（死模块或漏接线）' }); continue; }
    if (m.param === c.arg) continue;
    problems.push({ ...m, call: c.arg, want: m.param, line: c.line, why: '模块收参形态与调用实参不一致' });
  }
  return { mods, calls, problems };
}

// 自测喂的是「形参/实参原文」，不是归类后的标识 —— classify 的输入口径就是源码文本
// （2026-12-16 修：原来这里喂 'two'/'object' 这类标识，classify 会把它们都归成 single，
//  于是本该红的样例判绿，自测等于什么都没证明。）
const SELF_TEST = [
  { name: '两参 ↔ 单对象（今天线上的错法）', param: 'req, url', arg: '{ req, url }', shouldRed: true },
  { name: '两参 ↔ 两参', param: 'req, url', arg: 'req, url', shouldRed: false },
  { name: '单对象 ↔ 单对象', param: '{ req, url }', arg: '{ req, url }', shouldRed: false },
  { name: '单对象+res ↔ 三参（res 丢了）', param: '{ req, url, res }', arg: 'req, url, res', shouldRed: true },
];

if (process.argv.includes('--self-test')) {
  let bad = 0;
  for (const c of SELF_TEST) {
    const red = classify(c.param) !== classify(c.arg);
    const ok = red === c.shouldRed;
    if (!ok) bad++;
    console.log(`${ok ? '✓' : '✗'} ${c.name} → 判据${red ? '红' : '绿'}（期望${c.shouldRed ? '红' : '绿'}）`);
  }
  console.log(bad ? `自测失败 ${bad} 条` : '自测通过：判据能红也能绿');
  process.exit(bad ? 1 : 0);
}

const { mods, problems } = audit();
const json = process.argv.includes('--json');
if (json) {
  console.log(JSON.stringify({ modules: mods.length, problems }, null, 2));
} else {
  console.log(`接线契约检查：${mods.length} 个 console-routes 模块`);
  if (!problems.length) console.log('  ✓ 全部一致（模块收参与 bridge 实参形态相同）');
  else {
    for (const p of problems) {
      console.log(`  ✗ ${p.file}`);
      console.log(`      ${p.factory}${p.line ? ` (bridge L${p.line})` : ''}：模块收 ${p.param} / 调用传 ${p.call}  ← ${p.why}`);
    }
  }
}
process.exit(problems.length ? 1 : 0);