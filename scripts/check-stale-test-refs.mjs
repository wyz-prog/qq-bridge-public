#!/usr/bin/env node
// 陈旧引用体检：脚本里写死的仓库内文件路径，指向已不存在的文件就报红。
//
// 为什么需要：2026-12-15 跑 regress --run 一次抓出 7 条真红，5 条同一个病——
// 代码搬家了（bridge.js 拆到 console-routes-*.js、safe.js 拆到 mcp-snowluma-tools-*.mjs），
// 测试还用老路径切片断言，于是「测试常年绿」变成「测试常年没跑或跑错对象」。
// 那时只能靠人工扫一遍；现在落地成检查，代码搬家后当场能发现。
//
// 用法：node scripts/check-stale-test-refs.mjs [根目录]
// 退出码：0 通过 / 1 有陈旧引用
import fs from 'fs';
import path from 'path';

const ROOT = process.argv[2] || process.cwd();
const SCAN_DIRS = ['scripts', 'src'].map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d));
const SKIP_FILES = new Set(['check-stale-test-refs.mjs', 'check-bare-exe.mjs']);
// 已落地的一次性迁移 codemod（p1-p5）：正则占位样例里的 'src/x-domain.js' 不是真实引用，跳过
const SKIP_CODEMOD = /^p[1-5]-move-[\w-]+\.mjs$/;

// 合成路径（测试自己造出来的夹具/探针）不是缺陷，别报：
// a.js / x.js / tool.js / in-alt.mjs / __probe__ / xxx.mjs 这些在测试里是当字符串用的。
const NOISE = /(^|\/)([abcxyz]\.js|never-wired\.js|new\.js|foo\.mjs|tool\.js|gone\.js|xxx\.m?js|test-x\.mjs|test-a\.mjs|test-b\.mjs|in-main\.mjs|in-alt\.mjs|not-there\.mjs|somebody-else\.mjs|test-this-file-was-deleted\.mjs|tmp-probe[^/]*|mcp-tmp-probe[^/]*|owner-todo\.mjs)$|__[a-z_]+__|probe/i;
// 数据文件（state/*.json）本来就可能还没生成，不属搬家残留
const isStateData = (p) => /(^|[\\/])state[\\/].+\.(json|log)$/i.test(p);
// 2026-12-20：运行期生成物不算「搬家残留」。这一闸要抓的是**源码文件搬家后引用没改**，
// 而 config.json / state/* / tmp/* / node_modules/* / .task-state/* 本来就不入库——
// 本机因为跑过任务所以有，CI 干净检出没有，于是同一份代码在 CI 上凭空多出二十几条"陈旧引用"。
// 判据改问一句「这个路径是不是仓库内该有的东西」，不是「这台机器上恰好有没有」。
const isRuntimePath = (p) => /^(config\.json|config\.[\w.-]*\.json|node_modules\/|tmp\/|\.task-state\/|data\/cache\/|logs?\/)/i.test(p);
const isTestFile = (p) => /(^|[\\/])test-[^\\/]+\.(mjs|cjs|js)$/.test(p);
// 「示例路径的保留前缀」（2026-12-26 加的出口）：
// 脚本里自带的 --selftest 常常要拿一个「长得像仓内路径」的字符串当样本（验的是路径归一化规则，
// 跟那个文件存不存在没关系）。但本闸只认前缀 + existsSync，于是把样本判成陈旧引用 →
// check-all 红 → verify-head 在干净检出红 → ci-sync 拒绝推镜像（fix-stale-anchors.mjs 就这么被挡过）。
// 约定：自检/文档里的**假路径**一律用这几个前缀（仓里不存在这些顶层目录），闸就跳过；
// 真引用不会用它们，所以这条出口不会放过搬家残留。
const SAMPLE_PREFIX = /^(pkg|example|examples|sample|samples|fixtures)\//i;
// 行级出口（2026-12-28 加）：自检里造的**临时夹具路径**必须长得像真路径才好验判据（如 skeleton-gate
// 的 selfTest 要造 src/never-wired.js 来验「孤儿模块」），但它落在一句话里的字符串，删不掉也改前缀就失真。
// 约定：这类行尾写 `// stale-ref-ok: 原因`，本闸整行跳过。真引用不许写这个标记。
const STALE_OK = /\/\/\s*stale-ref-ok/;
// 「入口候选名」出口（2026-12-28）：有些脚本里会列一张「可能的入口文件名」候选表，
// 比如 scripts/skeleton-gate.mjs 的 collectEntries 会逐一试 src/index.js / src/index.mjs / src/main.js，
// 它的样例夹具也用这几个名字当 key。本仓根本没有这些文件——它们不是搬家残留的硬引用，
// 是「按名字猜入口」的候选项，报红等于让闸把自己的候选表当成陈旧引用（HEAD 在干净检出因此被挡推）。
const ENTRY_CANDIDATE = /^(?:src\/)?(?:index|main|app)\.(?:mjs|cjs|js)$/i;
// 本仓内绝对路径（任意盘符 + 仓库目录名）→ 仓相对路径；指向仓外或无法解析 → null（无从判断，不报）。
// 判据从此与平台无关：Windows 本机和 Linux CI 问的是同一个问题「仓里有没有这个文件」。
// 不拿 path.basename(ROOT) 比目录名——干净检出跑在 /srv/tmp\clean3 这类临时目录里，名字对不上会
// 把整类引用静默跳过（假绿）。改成认「仓内顶层目录」这个稳定特征。
const REPO_TOP = new Set(['src', 'scripts', 'docs', 'plugins', 'handoff', 'test', 'tests', 'config', 'public', 'assets']);
function toRepoRel(rel) {
  const m = /^[A-Za-z]:[\\/][^\\/]+[\\/](.+)$/.exec(rel);
  if (!m) return rel;
  const tail = m[1];
  if (!tail.includes('/')) return tail; // 仓根下的文件（bridge.js 这类）
  return REPO_TOP.has(tail.split('/')[0].toLowerCase()) ? tail : null;
}

const PATTERNS = [
  /['"`](src\/[A-Za-z0-9_.\-]+\.(?:js|mjs|cjs|json))['"`]/g,
  /['"`](scripts\/[A-Za-z0-9_.\-]+\.(?:js|mjs|cjs))['"`]/g,
  /['"`](D:[\\/]qq-bridge[\\/][A-Za-z0-9_.\-\\/]+\.(?:js|mjs|cjs|json))['"`]/g,
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(mjs|js|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const stale = [];
for (const dir of SCAN_DIRS) {
  for (const file of walk(dir)) {
    if (SKIP_FILES.has(path.basename(file)) || SKIP_CODEMOD.test(path.basename(file))) continue;
    const raw = fs.readFileSync(file, 'utf8');
    // 剥掉行注释：注释里的路径样例（如 EXEMPT 示例 foo.mjs）不是真实引用，不该报陈旧。
    // 路径正则只认 src/、scripts/、D: 前缀，字符串里的 URL 含 // 也不会被误抽。
    const src = raw.split('\n').map((line) => {
      // 带 stale-ref-ok 的行整行跳过（自检夹具路径的出口，理由见 STALE_OK 注释）
      if (STALE_OK.test(line)) return '';
      const idx = line.indexOf('//');
      return idx >= 0 ? line.slice(0, idx) : line;
    }).join('\n');
    for (const re of PATTERNS) {
      re.lastIndex = 0;
      for (const m of src.matchAll(re)) {
        const rel = m[1].replace(/\\/g, '/');
        // 2026-12-20：`/srv/qq-bridge\…` 这种本机绝对路径，Windows 上有、Linux CI 上永远没有，
        // 拿它直接 existsSync 会让同一份代码在 CI 上凭空多出 28 条红（判据绑平台 = 假红制造机）。
        // 改成本仓内绝对路径先翻成仓相对路径再判存在性；指向仓外的本机路径无从判断，跳过。
        const repoRel = toRepoRel(rel);
        if (repoRel === null) continue;
        const abs = path.join(ROOT, repoRel);
        if (fs.existsSync(abs)) continue;
        // 豁免一律看仓相对路径：`D:/qq-bridge/config.json` 归一后才是 `config.json`，
        // 拿带盘符的原串去匹配会把运行期文件漏判成「搬家残留」（clean4 里实测 5 条假红）。
        if (NOISE.test(repoRel)) continue;
        if (SAMPLE_PREFIX.test(repoRel)) continue;              // 自检示例的保留前缀（见上面 SAMPLE_PREFIX 的说明）
        if (ENTRY_CANDIDATE.test(repoRel)) continue;           // 入口候选名（见 ENTRY_CANDIDATE 的说明）
        if (isStateData(repoRel)) continue;                    // 合成夹具/探针，属测试正常手法
        if (isRuntimePath(repoRel)) continue;                  // 运行期生成物：本机有、仓库里本来就该没有
        if (/^D:/i.test(rel) === false && isTestFile(file)) continue; // 测试里的相对路径多半是造出来的
        const line = src.slice(0, m.index).split('\n').length;
        stale.push({ file: path.relative(ROOT, file), line, ref: rel });
      }
    }
  }
}

// ── 第二段：断言钉的是源码文本，而那个字面量已经不在目标文件里（2026-12-28 加）──────────
// 事由：test-runtime-reader 的 R8 长期红，红字写着「restart 链必须重打运行态 patch」，
// 实际接线没断——重启链重构成清单驱动后，文件名从 restart 脚本搬进了 scripts/dsh-restart-scripts.mjs，
// 而 R8 还在读 restart 脚本源码 grep 这个文件名。判据钉的是「哪个文件里有什么字」（实现细节），
// 不是「谁被谁调用」（行为），所以每次合法重构都会制造一条假红，假红多了就把真回归埋了。
// 本段只判**纯字面**断言：测试里 `const X = fs.readFileSync(<仓内文件>)` 之后对 X 做正则断言，
// 且正则内容全是字面量（无元字符）——这类可以直接静态对账「这个字现在还在不在目标文件里」。
// 含元字符的（正则结构性断言）静态判不了，留给周检 regverify 兜。
const staleAsserts = [];
const TEST_FILE = /(^|[\\/])test-[^\\/]+\.(mjs|cjs|js)$/;
const LITERAL_OK = /^[A-Za-z0-9_\-. ]+$/;
for (const dir of SCAN_DIRS) {
  for (const file of walk(dir)) {
    if (!TEST_FILE.test(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    const binds = [];
    for (const m of src.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(?:fs|fsp)\.readFileSync\(\s*([^)]*(?:\([^)]*\))?[^)]*)\)/g)) {
      const parts = [...m[2].matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]);
      const joined = parts.filter((p) => p !== 'ROOT').join('/');
      const cands = joined ? [path.join(ROOT, joined), path.join(dir, joined), path.join(ROOT, 'scripts', joined)] : [];
      const target = cands.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null;
      // 解析不出目标的也要记一条（target=null）：同名变量后面被重绑成常量路径（如 PATCH）时，
      // 之前那次绑定就失效了——不能退回到更早的文件上去判（这是本闸第一版 21 条误报的根因）。
      binds.push({ varName: m[1], line: src.slice(0, m.index).split('\n').length, target });
    }
    if (!binds.length) continue;
    // ② 逐条断言：只有「纯字面 + 正向（不许 !/…/、不许 doesNotMatch）」才判
    //    负向断言是「这里不得再出现这段字」，字不在本来就是它要的结果，判它过时是本闸自己的误报。
    for (const m of src.matchAll(/(assert\.(?:ok|match)\(|expect\()\s*(!?)\s*\/((?:[^/\\\n]|\\.)+)\/([gimsuy]*)\s*\.test\(\s*(\w+)\s*\)/g)) {
      if (m[2] === '!') continue;                       // 负向断言：跳过
      const pat = m[3].replace(/\\/g, '');
      if (!LITERAL_OK.test(pat)) continue;              // 只判纯字面，元字符正则跳过
      const useVar = m[5];
      const at = src.slice(0, m.index).split('\n').length;
      // 变量可能被多次重绑（同一个 src 读两三个文件），取断言之前最近那一次
      const bind = binds.filter((b) => b.varName === useVar && b.line <= at).pop();
      if (!bind || !bind.target) continue;
      const body = fs.readFileSync(bind.target, 'utf8');
      if (body.includes(pat.trim())) continue;
      staleAsserts.push({ file: path.relative(ROOT, file), line: at, target: path.relative(ROOT, bind.target), pat: pat.slice(0, 60) });
    }
    // ③ assert.match(src, /…/) / assert.ok(/…/.test(src)) 两种写法都要覆盖：上面只抓了后一种，
    //    这里补「assert.match(变量, /字面/)」形态。
    for (const m of src.matchAll(/assert\.match\(\s*(\w+)\s*,\s*\/((?:[^/\\\n]|\\.)+)\/['"`]/g)) {
      const pat = m[2].replace(/\\/g, '');
      if (!LITERAL_OK.test(pat)) continue;
      const at = src.slice(0, m.index).split('\n').length;
      const bind = binds.filter((b) => b.varName === m[1] && b.line <= at).pop();
      if (!bind || !bind.target) continue;
      const body = fs.readFileSync(bind.target, 'utf8');
      if (body.includes(pat.trim())) continue;
      staleAsserts.push({ file: path.relative(ROOT, file), line: at, target: path.relative(ROOT, bind.target), pat: pat.slice(0, 60) });
    }
  }
}

if (!stale.length && !staleAsserts.length) {
  console.log(`陈旧引用体检：0 处（扫了 ${SCAN_DIRS.length} 个目录）；测试源码文本断言 0 处过时`);
  process.exit(0);
}
if (stale.length) {
  console.log(`陈旧引用体检：${stale.length} 处指向不存在的文件（代码搬家后没跟着改）：`);
  for (const s of stale) console.log(`  ${s.file}:${s.line}  →  ${s.ref}`);
}
if (staleAsserts.length) {
  console.log(`陈旧引用体检：${staleAsserts.length} 处断言的字面量已不在目标文件里（判据该跟着重构搬）：`);
  for (const s of staleAsserts) console.log(`  ${s.file}:${s.line}  断言「${s.pat}」不在 ${s.target}`);
}
process.exit(1);
