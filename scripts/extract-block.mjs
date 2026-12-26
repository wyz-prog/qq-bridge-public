// 通用「整段搬出」工具：把 bridge.js 里一段连续代码抽成独立模块。
//
// 为什么需要它：前十三刀里，每刀最费时间的不是搬代码，而是
//   ① 手动算什么变量来自外层闭包（靠 eslint 报 no-undef 反复补，往返 3 次）
//   ② 手动对齐缩进、把 `return;` 改成 `return true;`、改坏一次就得回滚
// 这两件事都是机械的，社区的标准做法就是 codemod（jscodeshift / ts-morph 那一类）。
// 我们没有网络装新包，就用仓库里现成的 eslint 反推依赖，效果一样。
//
// 用法：
//   node scripts/extract-block.mjs --start=14111 --end=14352 --out=src/xxx.js --export=createXxx [--apply]
// 默认 dry-run：只生成到临时文件并打印依赖清单与 bridge 替换片段；加 --apply 才真写。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const START = Number(arg('start'));
const END = Number(arg('end'));
const OUT = arg('out');
const EXPORT_NAME = arg('export');
const APPLY = process.argv.includes('--apply');
if (!START || !END || !OUT || !EXPORT_NAME) {
  console.error('用法: node scripts/extract-block.mjs --start=14111 --end=14352 --out=src/x.js --export=createX [--apply]');
  process.exit(2);
}

const BRIDGE = path.join(ROOT, 'src', 'bridge.js');
const lines = fs.readFileSync(BRIDGE, 'utf8').split(/\r?\n/);

function stripNoise(s) {
  return s.replace(/\/\/.*$/, '').replace(/'(?:\\.|[^'])*'/g, "''").replace(/"(?:\\.|[^"])*"/g, '""').replace(/`(?:\\.|[^`])*`/g, '``');
}
// 校验：区间首行必须是块的开头（`... {`），末行是与之匹配的 `}`
const first = lines[START - 1];
const last = lines[END - 1];
if (!/\{\s*$/.test(first)) { console.error(`第 ${START} 行不像块开头：${first.trim()}`); process.exit(2); }
if (last.trim() !== '}') { console.error(`第 ${END} 行不是块结尾：${last.trim()}`); process.exit(2); }
let depth = 0;
for (let i = START - 1; i < END; i++) {
  for (const c of stripNoise(lines[i])) { if (c === '{') depth++; else if (c === '}') depth--; }
}
if (depth !== 0) { console.error(`区间括号不配平（剩余 ${depth}），起止行可能不对`); process.exit(2); }

// 块体：去掉首行（外层 if 头）与末行（闭合大括号），最小缩进归一到 4
const rawBody = lines.slice(START, END - 1);
const minIndent = Math.min(...rawBody.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
let body = rawBody.map((l) => (l.trim() ? '    ' + l.slice(minIndent) : ''));
// 函数顶层的 `return;` 表示「这个请求处理完了」→ 要改成 return true 交给调用方判断
body = body.map((l) => (l === '    return;' ? '    return true;' : l));
while (body.length && body[body.length - 1] === '    return true;') body.pop();

// 从块首行解析路由守卫。这一步不能省：块首行的 `if (req.method === 'GET' && url.pathname === '/x') {`
// 一旦被当成「包装」丢掉，搬出来的 handler 会对任何请求都返回 200 —— 静默抢占所有路由。
const guardMatch = first.match(/^\s*if \(req\.method === '(\w+)' && url\.pathname === '([^']+)'\) \{\s*$/);
if (!guardMatch) {
  console.error(`第 ${START} 行不是标准路由块首行，解析不出 method/path：${first.trim()}`);
  console.error('（请改用 --guard="方法 路径" 显式指定，或先手工调整块边界）');
  process.exit(2);
}
const [, GUARD_METHOD, GUARD_PATH] = guardMatch;

// 从 bridge.js 顶部解析 import：这些名字在新模块里 import 同一份库就能直接用，
// 不该塞进 deps 逼测试去 mock 一整个纯函数库。
// 这条是量出来的：evolution 块第一版报「31 个自由变量」，其中 19 个其实是 bridge.js
// 顶部 import 进来的库函数（constitution-lib / experience-lib / disposition-lib …），
// 真正需要注入的运行时实例只有 7 个。不做这层区分，就会把「31 个依赖要不要先拆」当成死结。
const headText = lines.slice(0, 800).join('\n');
const importMap = new Map(); // 本地名 → { source, kind, spec }
for (const m of headText.matchAll(/import\s+([^;]*?)\s+from\s+'([^']+)';/g)) {
  const clause = m[1].replace(/\s+/g, ' ').trim();
  const source = m[2];
  const named = clause.match(/\{([^}]*)\}/);
  if (named) {
    for (const part of named[1].split(',')) {
      const p = part.trim().replace(/\s+as\s+/, ' as ');
      if (!p) continue;
      const local = (p.split(' as ')[1] || p).trim();
      importMap.set(local, { source, kind: 'named', spec: p });
    }
  }
  const ns = clause.match(/\*\s+as\s+(\w+)/);
  if (ns) importMap.set(ns[1], { source, kind: 'ns', spec: `* as ${ns[1]}` });
  const def = clause.replace(/\{[^}]*\}/, '').replace(/\*\s+as\s+\w+/, '').replace(/,/g, ' ').trim();
  if (/^[A-Za-z_$][\w$]*$/.test(def)) importMap.set(def, { source, kind: 'default', spec: def });
}

function renderImports(map) {
  const groups = new Map(); // source → { named, def, ns }
  for (const [, info] of map) {
    const g = groups.get(info.source) || { named: [], def: [], ns: [] };
    (info.kind === 'named' ? g.named : info.kind === 'default' ? g.def : g.ns).push(info.spec);
    groups.set(info.source, g);
  }
  const out = [];
  for (const [source, g] of groups) {
    if (g.named.length) out.push(`import { ${g.named.join(', ')} } from '${source}';`);
    if (g.def.length) out.push(`import ${g.def.join(', ')} from '${source}';`);
    if (g.ns.length) out.push(`import ${g.ns.join(', ')} from '${source}';`);
  }
  return out.sort().join('\r\n');
}

const HEADER_LINES = [
  `// 从 src/bridge.js 第 ${START}-${END} 行整段搬出（${new Date().toISOString().slice(0, 10)}，scripts/extract-block.mjs 生成）。`,
  '// 逻辑零改动：返回 true 表示「已处理」，false 表示未命中路由，交给后续端点。',
  '// 仓库内的库按 bridge.js 原有 import 原样带上；只有运行时实例（cfg / STATE_DIR / store 实例 / sendJson）从 deps 注入。',
];

const autoImports = new Map(); // 自动带上 import 的符号
function renderModule(depNames) {
  const imp = renderImports(autoImports);
  return [
    ...HEADER_LINES,
    ...(imp ? ['', imp] : []),
    '',
    `export function ${EXPORT_NAME}(deps) {`,
    `  const { ${depNames.join(', ')} } = deps;`,
    '  return async function handler(req, url) {',
    `    if (!(req.method === '${GUARD_METHOD}' && url.pathname === '${GUARD_PATH}')) return false;`,
    ...body,
    '    return true;',
    '  };',
    '}',
    '',
  ].join('\r\n');
}

// 用 eslint 反推自由变量：反复补 deps，直到 no-undef 清零
// 用 --stdin 交给仓库自己的 eslint 配置（不再造临时配置/临时文件，也就不受 ESLint 9 的 base path 限制）
let deps = [];
const KEYWORDS = new Set(['req', 'url', 'process', 'String', 'Number', 'Boolean', 'Array', 'Object', 'JSON', 'Math', 'Date', 'Promise', 'Map', 'Set', 'RegExp', 'Error', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', 'AbortSignal', 'URL', 'URLSearchParams', 'TextDecoder', 'TextEncoder', 'Buffer', 'console', 'require', 'module', 'exports', '__dirname', '__filename', 'globalThis', 'structuredClone']);
for (let round = 0; round < 6; round++) {
  const src = renderModule(deps);
  const r = spawnSync('npx', ['eslint', '--format', 'json', '--stdin', '--stdin-filename', `src/probe-${EXPORT_NAME}.js`], { cwd: ROOT, input: src, encoding: 'utf8', shell: true });
  let msgs = [];
  try { msgs = JSON.parse(String(r.stdout || ''))[0].messages; } catch { break; }
  const missing = [...new Set(msgs.filter((m) => m.ruleId === 'no-undef').map((m) => m.message.match(/'([^']+)'/)?.[1]).filter(Boolean))]
    .filter((n) => !KEYWORDS.has(n) && !deps.includes(n) && !autoImports.has(n));
  if (!missing.length) break;
  const stillMissing = [];
  for (const n of missing) {
    const hit = importMap.get(n);
    if (hit) autoImports.set(n, hit);   // 库函数：新模块 import 同一份，不进 deps
    else stillMissing.push(n);          // 运行时实例：真注入
  }
  deps.push(...stillMissing);
  if (!stillMissing.length) continue;   // 本轮只多了 import，再跑一轮确认清零
}

const moduleSrc = renderModule(deps);
const callLine = `        if (await ${EXPORT_NAME}({ ${deps.join(', ')} })({ req, url })) return;`;

console.log(`【整段搬出】bridge.js ${START}-${END}（${END - START + 1} 行）→ ${OUT}`);
console.log(`  需注入 ${deps.length} 个：${deps.join(', ') || '（无）'}`);
console.log(`  随模块自带 import ${autoImports.size} 个：${[...autoImports.keys()].join(', ') || '（无）'}`);
console.log(`  生成模块 ${moduleSrc.split(/\r?\n/).length} 行`);
if (deps.length >= 120) console.log(`  ⚠ 依赖过多（${deps.length}），这段可能贴着巨型闭包的核心状态，建议先看一段再决定`);
console.log('\n  bridge.js 里要替换成：');
console.log('  ' + callLine);
console.log(`  import { ${EXPORT_NAME} } from './${path.basename(OUT)}';`);

if (APPLY) {
  fs.writeFileSync(path.join(ROOT, OUT), moduleSrc, 'utf8');
  const next = [...lines.slice(0, START - 1), callLine, ...lines.slice(END)];
  fs.writeFileSync(BRIDGE, next.join('\r\n'), 'utf8');
  console.log(`\n  ✅ 已写入 ${OUT}，bridge.js ${lines.length} → ${next.length} 行（记得补 import）`);
} else {
  console.log('\n  （dry-run，未写文件；加 --apply 才落地）');
}