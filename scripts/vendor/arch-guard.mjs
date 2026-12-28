#!/usr/bin/env node
// 归档副本（vendored）：原位置 /home/user\.workbuddy\skills\jimu-jiagou\scripts\arch_guard.mjs
// 2026-12-11 复制进来。原因：CI 第一次真跑就红了 —— arch-gate 只在这台机器上找得到它，
// 换台机器（或 CI 的 ubuntu runner）就直接 die。门禁依赖仓库外的个人目录，等于门禁只有一台机器有。
// 更新方式：改上游后重新复制并在提交里说明差异；不要在仓库内单独改这份副本。
// 架构护栏 · arch_guard.mjs
// 用途：给任何 JS/TS/Vue/Python 项目做「积木化体检」，把架构腐化在早期抓出来。
// 用法：node arch_guard.mjs <源码目录> [--out=报告.txt] [--max-lines=800] [--god-defs=40] [--ipc-max=20] [--cohesion-max=120] [--json]
//       Windows 控制台会乱码，务必用 --out=xxx.txt 落文件再读。
// 退出码：0=无 P0 问题  1=存在 P0（可接 CI 拦截）
// 性质：纯只读，不改动任何文件。

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const argv = process.argv.slice(2);
const target = argv.find(a => !a.startsWith('--')) || '.';
const flag = (k, d) => { const a = argv.find(x => x.startsWith(`--${k}=`)); return a ? a.split('=').slice(1).join('=') : d; };
const MAX_LINES = parseInt(flag('max-lines', '800'), 10);
const GOD_DEFS = parseInt(flag('god-defs', '40'), 10);
const IPC_MAX = parseInt(flag('ipc-max', '20'), 10);
// 内聚豁免阈值：一个"定义"（def/class/function）超过这么多行，才认为文件里藏了"巨函数"。
// 低于它 = 每个零件都短小，长文件只是"内聚集合"，不算腐化。
const COHESION_MAX = parseInt(flag('cohesion-max', '120'), 10);
const OUT = flag('out', '');
const AS_JSON = argv.includes('--json');

const SKIP = ['node_modules', '.git', 'dist', 'build', '.tmpcheck', '__pycache__', 'venv', '.venv',
  'release', 'python-env', '.workbuddy', 'docs', 'assets',
  // 下划线开头的目录几乎都是临时/参考/别人的源码，扫进来只会污染结论
  '_ref_src', '_scratch', '_tmp', '_bak'];
// 打包产物（vite/webpack 的 hash 文件名），不是人写的代码
const BUILT = /[-.][A-Za-z0-9_]{8}\.(js|mjs|cjs|ts|css)$/;
const JS_EXT = ['.js', '.mjs', '.cjs', '.ts', '.vue', '.jsx', '.tsx'];
const PY_EXT = ['.py'];
const ENTRY = /(^|\/)(index|main|app|App|preload|router|__init__|setup)\.(js|mjs|cjs|ts|vue|py)$/;
// 通用名不算"重复实现"：这些名字到处出现是正常的
const COMMON_FN = /^(main|run|init|setup|test|_\w+|output_json|handleClose|handleOpen|handleOk|handleCancel|onMounted|onUnmounted|mounted|created|__init__|close|open|save|load|reset|get|set|update|render|format|parse|validate|check|log|error|warn|info|debug|w|chk|ok|pass|fail|p|f|d|t)$/;

const ROOT = path.resolve(target);
if (!fs.existsSync(ROOT)) { console.error('目录不存在: ' + ROOT); process.exit(2); }

const files = [];
(function walk(d) {
  let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(d, e.name);
    const relP = p.replace(/\\/g, '/');
    if (e.isDirectory()) {
      if (SKIP.some(s => relP.split('/').includes(s))) continue;
      walk(p);
    } else {
      const ext = path.extname(e.name).toLowerCase();
      if (BUILT.test(e.name)) continue;
      if (JS_EXT.includes(ext) || PY_EXT.includes(ext)) files.push(p);
    }
  }
})(ROOT);

const rel = p => path.relative(ROOT, p).replace(/\\/g, '/');
const key = p => rel(p).replace(/\.(js|mjs|cjs|ts|vue|jsx|tsx|py)$/, '');
const isPy = p => PY_EXT.includes(path.extname(p).toLowerCase());
const isVue = p => path.extname(p).toLowerCase() === '.vue';
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

const src = new Map();
const lines = new Map();
for (const f of files) { const s = read(f); src.set(f, s); lines.set(f, s ? s.split('\n').length : 0); }

// ---------- 依赖图（lazy = 延迟/函数内导入，危害低于顶层导入）----------
// 两个坑（都实测踩过）：
// ① `[^;\n]*?` 必须排除换行，否则 `import|export ... from` 会跨行一路吃到后面的 from，把整段吃掉；
// ② 动态 import() / require() 经常写在行中间（如 `component: () => import('../views/X.vue')`），
//    绝不能加 `(?:^|\n)` 行首约束，否则所有 Vue 路由页面都会被误判成死代码。
const JS_RE = /(?:^|\n)([ \t]*)(?:import|export)[^;\n]*?from[ \t]+['"]([^'"]+)['"]|(?:^|\n)([ \t]*)import[ \t]+['"]([^'"]+)['"]|require\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
// ③ 多行 import（本工程大量使用）：`import {` 换行写若干名字，再 `} from './x.js'`。
//    上面 JS_RE 为了防「跨行一路吃到后面的 from」把 from 之前限定成不含换行，
//    于是这种写法整条匹配不到 → 被它引入的模块会被误判成"无人引用"的死代码。
//    补一条只认 from 型、中段用 `{…}` 界定的正则（不会跨过 `;` 或引号），两条一起跑。
const JS_ML_RE = /(?:^|\n)([ \t]*)(?:import|export)\s+[\w$]*\s*,?\s*\{[^}]*\}\s*from[ \t]*['"]([^'"]+)['"]/g;
const PY_RE = /(?:^|\n)([ \t]*)(?:from[ \t]+([\.\w]+)[ \t]+import|import[ \t]+([\.\w]+))/g;

const byBasename = new Map();
for (const f of files) {
  const b = path.basename(f).replace(/\.(js|mjs|cjs|ts|vue|jsx|tsx|py)$/, '');
  if (!byBasename.has(b)) byBasename.set(b, []);
  byBasename.get(b).push(f);
}

const graph = new Map(); // key -> [{ n, lazy }]
for (const f of files) {
  const deps = new Map(); // name -> lazy(bool, 取最宽松：任一处非 lazy 即非 lazy)
  let m;
  if (isPy(f)) {
    PY_RE.lastIndex = 0;
    while ((m = PY_RE.exec(src.get(f) || ''))) {
      const lazy = (m[1] || '').length > 0;
      const spec = m[2] || m[3];
      if (!spec) continue;
      const hits = [];   // 一次 import 可能引入多个模块（from core import a, b, c）
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(f), spec.replace(/^\.+/, '') || '.');
        const cands = [base + '.py', path.join(base, '__init__.py'), path.join(base, 'index.py')];
        for (const c of cands) if (files.includes(c) && c !== f) { hits.push(c); break; }
      } else {
        // Python 的 `from X import Y` 有两种：
        //   ① from core.speech import transcribe → spec="core.speech"，Y=transcribe，依赖 core/speech.py
        //   ② from core import speech          → spec="core"（是包，不是模块），依赖的是 speech
        // 主正则 PY_RE 只捕获到 spec，丢掉了 import 后的名字。这里用独立的"from X import Y"重扫，
        // 把每个 Y（import 后的真实名字）都当依赖；只有当 Y 对不上任何文件时，才退回用 spec 的末段。
        const last = spec.split('.').pop();
        const importNames = [];
        const re = /(?:^|\n)[ \t]*from[ \t]+([\.\w]+)[ \t]+import[ \t]+([^#\n]+)/g;
        let mm;
        while ((mm = re.exec(src.get(f) || ''))) {
          if (mm[1] !== spec) continue;
          for (const nm of mm[2].split(',')) {
            const name = nm.trim().split(/\s+as\s+/)[0].trim();
            if (/^\w+$/.test(name)) importNames.push(name);
          }
        }
        // Y 优先（from core import speech 里的 speech），
        // 但 `from core.speech import transcribe` 的 Y=transcribe 是函数名、对不上文件，应退回 spec 末段 speech。
        for (const name of importNames) {
          const cands = (byBasename.get(name) || []).filter(c => c !== f);
          for (const c of cands) hits.push(c);
        }
        if (!hits.length) {
          const fallback = (byBasename.get(last) || []).find(c => c !== f);
          if (fallback) hits.push(fallback);
        }
      }
      for (const h of hits) deps.set(key(h), deps.has(key(h)) ? (deps.get(key(h)) && lazy) : lazy);
    }
  } else {
    // 跑两条正则：单行 import/export/require/动态 import（JS_RE）+ 多行 import（JS_ML_RE，组号同前两位）
    for (const rx of [JS_RE, JS_ML_RE]) {
      rx.lastIndex = 0;
      while ((m = rx.exec(src.get(f) || ''))) {
        const indent = m[1] ?? m[3] ?? '';
        const spec = m[2] || m[4] || m[5] || m[6];
        const lazy = indent.length > 0 || !!(m[5] || m[6]);
        if (!spec) continue;
        let hit = null;
        if (spec.startsWith('.')) {
          const base = path.resolve(path.dirname(f), spec);
          const cands = [base, base + '.js', base + '.mjs', base + '.cjs', base + '.ts', base + '.vue',
            base + '.jsx', base + '.tsx', path.join(base, 'index.js'), path.join(base, 'index.ts'), path.join(base, 'index.vue')];
          for (const c of cands) if (files.includes(c) && c !== f) { hit = c; break; }
        } else {
          // ④ 路径别名（`@/utils/x`、`~/config/y`）和裸包名（`vue`、`electron`）都不是相对路径，
          //    旧写法 `!spec.startsWith('.')` 一过滤就全跳过 → 被它们引用的文件被判成"无人引用"的死代码
          //    （本工程 renderer/config/copyright、renderer/utils/imeGuard 就这么被误报）。
          //    别名映射写在 vite / webpack / tsconfig 里，格式五花八门、解析起来脆，不去读配置；
          //    改为剥掉扩展名后拿"末段文件名"在项目内反查：命中即算依赖，命中不了的自然跳过
          //    （`vue`、`electron` 无斜杠直接放过，`@vue/compiler-sfc` 在项目里查不到同名文件）。
          if (!/[\/@~]/.test(spec)) continue;
          const name = path.basename(spec).replace(/\.(js|mjs|cjs|ts|vue|jsx|tsx)$/, '');
          hit = (byBasename.get(name) || []).find(c => c !== f && !isPy(c)) || null;
        }
        if (hit) deps.set(key(hit), deps.has(key(hit)) ? (deps.get(key(hit)) && lazy) : lazy);
      }
    }
  }
  graph.set(key(f), [...deps].map(([n, lazy]) => ({ n, lazy })));
}

// ---------- 循环依赖 ----------
const cycles = [];
const state = new Map(), stack = [], edgeStack = [];
function dfs(n) {
  state.set(n, 1); stack.push(n);
  for (const { n: d, lazy } of (graph.get(n) || [])) {
    if (!graph.has(d)) continue;
    if (state.get(d) === 1) {
      const i = stack.indexOf(d);
      if (i >= 0) cycles.push({ path: [...stack.slice(i), d], lazy: [...edgeStack.slice(i), lazy] });
    } else if (!state.get(d)) { edgeStack.push(lazy); dfs(d); edgeStack.pop(); }
  }
  stack.pop(); state.set(n, 2);
}
for (const n of graph.keys()) if (!state.get(n)) dfs(n);

const indeg = new Map();
for (const [, ds] of graph) for (const { n } of ds) indeg.set(n, (indeg.get(n) || 0) + 1);

// ---------- 顶层定义数（Vue 单文件天然虚高，阈值放宽）----------
function topDefs(f) {
  const s = src.get(f) || '';
  const pats = isPy(f)
    ? [/(?:^|\n)(?:async\s+)?def\s+\w+/g, /(?:^|\n)class\s+\w+/g]
    : [/(?:^|\n)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+\w+/g,
       /(?:^|\n)(?:export\s+)?(?:const|let|var)\s+\w+\s*=/g,
       /(?:^|\n)(?:export\s+)?class\s+\w+/g];
  let n = 0;
  for (const p of pats) { const mm = s.match(p); if (mm) n += mm.length; }
  return n;
}

// ---------- 内聚豁免 ----------
// 目的：区分「上帝文件（坏）」和「内聚集合（好）」。两者都可能很长、顶层定义很多，
// 但差别在「最大的单个定义有多大」——上帝文件里藏着一个几百行的超级函数/类；
// 内聚集合里每个定义都很短小（比如一个收着 12 个子组件的 widgets 文件）。
// 判定「内聚」需要三个信号，满足其一即可豁免：
//   ① 定义级内聚：文件虽长，但最长单定义 ≤ COHESION_MAX（说明拆得干净、每个零件都短）
//   ② 纯数据表：几乎没有定义（def/class 极少），行数再多也只是数据字典，不是逻辑
//   ③ 组件集合：定义数极多但每个都很短（典型的"子组件收在一个文件"形态）
// 豁免只作用于「巨型文件/上帝文件」扣分，不影响循环依赖、重复实现等其它检查。
function longestDefLines(f) {
  const s = src.get(f) || '';
  const linesArr = s.split('\n');
  // 用最保守的方式定位每个定义的范围：从 def/class 行开始，数到下一个「同缩进或更浅」的 def/class。
  const startRe = isPy(f)
    ? /^(?:async\s+)?(?:def|class)\s+\w+/m
    : /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+\w+|^(?:export\s+)?class\s+\w+/m;
  // 逐行扫，记录每个顶层定义的起始行和缩进；定义结束 = 遇到一个缩进 ≤ 起始行缩进 的非空行
  let max = 0, count = 0, cur = null;
  for (let i = 0; i < linesArr.length; i++) {
    const line = linesArr[i];
    const indent = line.match(/^[ \t]*/)[0].length;
    const trimmed = line.trim();
    // 结束上一个定义：遇到顶层（indent==0）且是新的 def/class/导出，或缩进回到 0 的其它语句
    if (cur && indent === 0 && trimmed && !trimmed.startsWith('#')) {
      // 顶层出现了内容：要么是新的定义，要么是模块级语句。若为新定义则先结账。
      const isNewDef = startRe.test(line);
      if (isNewDef) {
        max = Math.max(max, i - cur.start);
        count++;
        cur = { start: i, indent: 0 };
        continue;
      }
    }
    if (!cur && startRe.test(line)) {
      cur = { start: i, indent: indent };
      continue;
    }
  }
  if (cur) { max = Math.max(max, linesArr.length - cur.start); count++; }
  return { max, count };
}

// 统计「任意缩进级别」的 def/class 定义总数——用于区分「数据表」和「一个巨类塞满方法」。
// 后者 def 密度极高，绝不能因为"顶层定义少"被误当数据表豁免。
// 注意：必须允许行首缩进（类内部的方法也有缩进），否则只数到顶层的 def/class。
// JS/TS 还要额外数「类方法 / 对象方法」：它们写作 `  method() {`，既没有 function 也没有 class
// 关键字，只数 function/class 会把"一个巨类塞满方法"数成 1 个定义（Python 类方法带 def，不受影响）。
const JS_METHOD_RE = /^[ \t]+(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm;
// 控制关键字和常见调用（onMounted(() => { … })）不是"定义"，别把语句算成定义
const NOT_A_DEF = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'with',
  'function', 'typeof', 'await', 'yield', 'new', 'delete', 'void', 'throw', 'super', 'this',
  'onMounted', 'onUnmounted', 'onBeforeMount', 'onBeforeUnmount', 'onActivated', 'onDeactivated',
  'watch', 'watchEffect', 'computed', 'nextTick', 'require', 'describe', 'it', 'test', 'expect',
  'beforeEach', 'afterEach', 'beforeAll', 'afterAll']);
function allDefCount(f) {
  const s = src.get(f) || '';
  let n = 0;
  const re = isPy(f)
    ? /^[ \t]*(?:async\s+)?(?:def|class)\s+\w+/gm
    : /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+\w+|^[ \t]*(?:export\s+)?class\s+\w+/gm;
  const mm = s.match(re);
  if (mm) n += mm.length;
  if (!isPy(f)) {
    JS_METHOD_RE.lastIndex = 0;
    let m;
    while ((m = JS_METHOD_RE.exec(s))) if (!NOT_A_DEF.has(m[1])) n++;
  }
  return n;
}

// 给每个文件预计算内聚信号
const cohesion = new Map();
for (const f of files) {
  const L = lines.get(f) || 0;
  const allDefs = allDefCount(f);
  // 定义数 = 顶层定义 与「任意缩进级定义」取大者：JS 的巨类顶层只有 1 个 class，
  // 但类里塞了几十个方法，只数顶层就会漏判（含类方法的口径见 allDefCount）。
  const D = Math.max(topDefs(f), allDefs);
  const { max: maxDef } = longestDefLines(f);
  // 纯数据表：行多但「任意缩进级的 def/class」密度极低。真正的逻辑文件（哪怕一个巨类塞满方法）
  // def 密度都高，绝不会被误当数据表。阈值：每 100 行不足 2 个 def/class。
  // 另加一道长度闸门：最长单定义不得超过 COHESION_MAX，否则"一个文件里藏着一个几百行的超级
  // 函数/类"会靠密度低混过豁免。注意写成 maxDef <= COHESION_MAX，
  // 不要写成 maxDef > 0 && …：真正的数据表常常一个 def/class 都没有（maxDef=0），加了 >0 会误伤。
  const isDataTable = L >= MAX_LINES / 2 && (allDefs / Math.max(L, 1)) < 0.02
    && maxDef <= COHESION_MAX;
  // 定义级内聚：长文件但每个定义都短
  const isSmallParts = L >= MAX_LINES / 2 && maxDef > 0 && maxDef <= COHESION_MAX;
  // 组件集合：定义多（≥ GOD_DEFS 的 0.75 倍）且每个定义都短
  const isWidgetBundle = D >= GOD_DEFS * 0.75 && maxDef > 0 && maxDef <= COHESION_MAX;
  const cohesive = isDataTable || isSmallParts || isWidgetBundle;
  cohesion.set(f, { D, maxDef, allDefs, isDataTable, isSmallParts, isWidgetBundle, cohesive });
}

// ---------- 地基超重 ----------
const chanRe = /ipcMain\.(handle|on)|safeHandle\s*\(|registerHandler\s*\(|app\.(get|post)\s*\(|@app\.route/g;
const heavyBase = [];
for (const f of files) {
  const mm = (src.get(f) || '').match(chanRe);
  if (mm && mm.length >= IPC_MAX) heavyBase.push({ f, n: mm.length });
}
heavyBase.sort((a, b) => b.n - a.n);

// ---------- 巨型 / 上帝文件 ----------
const giants = [], gods = [];
for (const f of files) {
  const L = lines.get(f);
  const c = cohesion.get(f);
  const D = c ? c.D : topDefs(f);   // 含类方法的定义数，见 cohesion
  const godLine = isVue(f) ? GOD_DEFS * 1.8 : GOD_DEFS;
  const cohesive = c && c.cohesive;
  // 内聚豁免：长但拆得干净（纯数据表 / 每个定义都短 / 子组件集合）不算腐化
  if (L >= MAX_LINES && !cohesive) giants.push({ f, L, D });
  if (D >= godLine && L >= MAX_LINES / 2 && !cohesive) gods.push({ f, L, D });
}
giants.sort((a, b) => b.L - a.L);
gods.sort((a, b) => b.D - a.D);

// ---------- 死代码（Python 侧常被动态调用，单独标注）----------
const dead = [];
for (const f of files) {
  const k = key(f);
  if (indeg.get(k)) continue;
  // k 已剥掉扩展名，而 ENTRY 是按"带扩展名的文件名"写的（main.js / index.ts / App.vue…），
  // 拿 k 去测永远不命中，入口豁免等于失效（renderer/main.js 就曾被误判成死代码）。
  // 也不能用 k.startsWith('main')——那会把整个 main/ 目录（主进程）从死代码检测里整片排除掉，
  // 而且结论会随扫描目录变化，不可复现。
  if (ENTRY.test(rel(f))) continue;
  // Python 脚本入口（python xxx.py 直接跑 / 被 subprocess 拉起）不算死代码。
  // 两种入口：① 有 `if __name__=='__main__'` 守卫；② 测试/工具脚本直接在模块顶层执行
  //   （selftest_/test_ 前缀、或文件名含 test/check/verify），它们天生没人 import。
  if (isPy(f)) {
    const s = src.get(f) || '';
    // 空 __init__.py 只是包标记，不是代码
    if (/^__init__\.py$/.test(path.basename(f)) && (lines.get(f) || 0) <= 1) continue;
    if (/if\s+__name__\s*==\s*['"]__main__['"]/.test(s)) continue;
    const bn = path.basename(f);
    if (/^(selftest|test|check|verify)[_-]/.test(bn) || /[_-](selftest|test|check|verify)$/.test(bn) || /^(selftest|test|check|verify)$/.test(bn.replace(/\.py$/, ''))) continue;
  }
  dead.push({ k, L: lines.get(f), py: isPy(f) });
}
dead.sort((a, b) => b.L - a.L);

// ---------- 重复实现 ----------
const byName = new Map();
for (const f of files) {
  const n = path.basename(f);
  if (!byName.has(n)) byName.set(n, []);
  byName.get(n).push(f);
}
const dupFiles = [];
// index.js / __init__.py 同名是各目录标配，不算重复实现
for (const [n, fs2] of byName) if (fs2.length > 1 && !/^(index\.(js|ts|py)|__init__\.py)$/.test(n)) dupFiles.push({ n, list: fs2.map(rel) });

const funcOwner = new Map();
for (const f of files) {
  const s = src.get(f) || '';
  const re = isPy(f) ? /(?:^|\n)(?:async\s+)?def\s+(\w+)/g : /(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+(\w+)/g;
  const seen = new Set(); let m2;
  while ((m2 = re.exec(s))) {
    const nm = m2[1];
    if (seen.has(nm) || COMMON_FN.test(nm)) continue;
    seen.add(nm);
    if (!funcOwner.has(nm)) funcOwner.set(nm, []);
    funcOwner.get(nm).push(rel(f));
  }
}
const dupFuncs = [...funcOwner.entries()].filter(([, v]) => v.length >= 3)
  .sort((a, b) => b[1].length - a[1].length);

// ---------- 构建垃圾 ----------
const junk = files.filter(f => /(backup|副本|[-_.]copy|\.bak|\.old|[-_.]tmp)/i.test(path.basename(f))
  || /(^|\/)\.tmpcheck\//i.test(rel(f)))
  .map(f => ({ p: rel(f), L: lines.get(f) }));

// ---------- 评分（每类扣分封顶，避免一锅端打到 0）----------
const cap = (v, m) => Math.min(v, m);
const dCycle = cap(cycles.length * 6, 18);
const dGod = cap(gods.length * 4, 20);
const dHeavy = cap(heavyBase.length * 12, 12);
const dGiant = cap(giants.length * 1.5, 10);
const dDup = cap(dupFiles.length * 4 + dupFuncs.length * 1, 8);
const dDead = cap(dead.filter(d => !d.py).length * 1 + dead.filter(d => d.py).length * 0.3, 5);
const dJunk = cap(junk.length * 1, 4);
let score = Math.max(0, Math.round(100 - dCycle - dGod - dHeavy - dGiant - dDup - dDead - dJunk));

const totalLines = [...lines.values()].reduce((a, b) => a + b, 0);

// ---------- 汇总 ----------
const P0 = [], P1 = [], P2 = [];
for (const c of cycles) {
  const lazyN = c.lazy.filter(Boolean).length;
  const tag = lazyN === c.lazy.length ? '（全部为函数内延迟导入，不会启动崩溃，但两块仍互相知道对方内部）'
    : lazyN > 0 ? `（${lazyN}/${c.lazy.length} 处为延迟导入）` : '（顶层循环，危害最高）';
  P0.push(`循环依赖：${c.path.join(' → ')} ${tag}`);
}
for (const g of gods) P0.push(`上帝文件：${rel(g.f)} —— ${g.L} 行 / 定义 ${g.D} 个（一个文件干太多事，拔不掉）`);
for (const h of heavyBase) P0.push(`地基超重：${rel(h.f)} —— 单文件注册 ${h.n} 个通道（≥${IPC_MAX} 即判定地基和积木焊死）`);
for (const g of giants) if (!gods.some(x => x.f === g.f)) P1.push(`巨型文件：${rel(g.f)} —— ${g.L} 行 / 定义 ${g.D} 个`);
for (const d of dupFiles) P1.push(`重复实现（同名文件 ${d.n}）：${d.list.join(' ｜ ')}`);
for (const [n, v] of dupFuncs.slice(0, 10)) P2.push(`疑似重复（同名函数 ${n} 定义了 ${v.length} 处，需人工判断）：${v.slice(0, 3).join(' ｜ ')}`);
for (const d of dead) P2.push(`疑似死代码：${d.k}（${d.L} 行，无人引用）${d.py ? '〈Python 侧可能被动态调用，需确认〉' : ''}`);
for (const j of junk) P2.push(`构建垃圾：${j.p}（${j.L} 行）`);

const verdict = score >= 85 ? '很健康，继续保持'
  : score >= 70 ? '轻微发福，注意别再往主文件里堆'
  : score >= 55 ? '中年发福，建议按优先级清债'
  : score >= 35 ? '明显腐化，需要排期改造'
  : '重症，建议专项重构';

// 内聚豁免清单（仅列"因为内聚而逃过上帝文件/巨型文件扣分"的长文件，方便人复核判定对不对）
const exempt = [];
for (const f of files) {
  const L = lines.get(f) || 0;
  const godLine = isVue(f) ? GOD_DEFS * 1.8 : GOD_DEFS;
  const c = cohesion.get(f);
  if (!c || !c.cohesive) continue;
  const D = c.D;
  if (L >= MAX_LINES || (D >= godLine && L >= MAX_LINES / 2)) {
    const why = c.isDataTable ? '纯数据表'
      : c.isWidgetBundle ? '子组件集合'
      : '每个定义都短小';
    exempt.push(`${rel(f)}（${L} 行 / 定义 ${D} 个 / 最长单定义 ${c.maxDef} 行 → 判定「${why}」）`);
  }
}

const L = [];
L.push('══════ 架构护栏体检报告 ══════');
L.push(`目标：${ROOT}`);
L.push(`规模：${files.length} 个文件 · ${totalLines.toLocaleString()} 行`);
L.push('');
const show = (t, arr, c = 15) => {
  L.push(`【${t}】${arr.length} 条`);
  if (!arr.length) L.push('  （无）');
  else { arr.slice(0, c).forEach(x => L.push('  ● ' + x)); if (arr.length > c) L.push(`  …另有 ${arr.length - c} 条`); }
  L.push('');
};
show('P0 致命（必须处理）', P0);
show('P1 严重（排期处理）', P1);
show('P2 提醒（顺手清理）', P2, 20);
if (exempt.length) {
  L.push(`【内聚豁免】${exempt.length} 个长文件被判为「内聚集合」而非上帝文件（如需收紧，调小 --cohesion-max）`);
  exempt.slice(0, 10).forEach(x => L.push('  ◇ ' + x));
  if (exempt.length > 10) L.push(`  …另有 ${exempt.length - 10} 个`);
  L.push('');
}
L.push('─────────────────────────────');
L.push(`架构评分：${score} / 100　——　${verdict}`);
L.push(`扣分构成：循环依赖 -${dCycle}　上帝文件 -${dGod}　地基超重 -${dHeavy}　巨型文件 -${dGiant}　重复实现 -${dDup}　死代码 -${dDead}　垃圾 -${dJunk}`);
L.push('');
L.push('判定标准：删掉某功能的文件夹 + 注释一行注册，其他功能全正常 = 真积木；做不到 = 假积木。');
const text = L.join('\n');

if (AS_JSON) {
  const json = JSON.stringify({ target: ROOT, files: files.length, totalLines, score, verdict, P0, P1, P2 }, null, 2);
  if (OUT) fs.writeFileSync(OUT, json, 'utf8'); else console.log(json);
} else if (OUT) {
  fs.writeFileSync(OUT, text + '\n', 'utf8');
  console.log('报告已写入: ' + OUT + '　评分 ' + score + '/100');
} else {
  console.log(text);
}

process.exit(P0.length ? 1 : 0);

