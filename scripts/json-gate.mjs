#!/usr/bin/env node
// json-gate：拦住「JSON 写坏了还能提交」。
//
// 为什么要有它（2026-12-24 真实踩到）：plugins/coverage-ratchet/manifest.json 的
// exampleNotes 末项多留了一个逗号，四道 git-guards 一道都没拦（它们只看行尾 / 净增 /
// 锚点 / 体量，没有一道去 JSON.parse），坏文件顺利入库，直到下一次导出才炸
// SyntaxError: Unexpected token ']' ... is not valid JSON —— 而那时已经晚了一笔。
// 这类错在任何仓库都会发生（package.json / tsconfig.json / *.json 配置最多），
// 所以它属于 git-guards 该管的事，不该每个仓库自己再写一遍。
//
// 判据只有一条：本笔暂存（ACMR）里的每个 *.json 必须能被 JSON.parse。
// 读的是**暂存快照**（git cat-file :path），不是工作树——工作树改好了、暂存里还是坏的，照样拦。
//
// 2026-12-24 补第二块（用户第 3 条：把闸扩到 examples/）：同一道闸也管**导出物**。
// examples/*.sh 是 oss-export 按各包 usage 生成的例子，用户第一眼看到的就是它；
// 它坏了（缺文件、切错目录、命令带尖括号）比没有例子更糟——新手照着跑直接 syntax error。
// 所以 --root 指向公开仓（同时有 packages/ 与 examples/）时，追加校验：每包都要有同名 .sh、
// .sh 必须切到自己的包目录、非注释行不许带 < >（sh 会当重定向）、README 与磁盘双向对得上。
//
// 用法（包内路径 / 本仓路径都给出，免得照着这一处跑不起来）：
//   node src/json-gate.mjs                # 检查本笔暂存（hooks 里用）；本仓等价于 node scripts/json-gate.mjs
//   node src/json-gate.mjs --list         # 只报数，不判红（看范围用）
//   node src/json-gate.mjs --root=.       # 不看暂存，全仓扫 *.json（CI / 巡检用）
// 退出码：0 = 全过；1 = 有文件解析失败（报文件 + 行列 + 原因）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const argOf = (k) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : '';
};
const listOnly = argv.includes('--list');
const rootArg = argOf('root');

// 2026-12-24：作为独立包对外发布时必须能「先问清楚它怎么用」再动手。
// 本仓自己踩过的那次事故（敲 --help 想看用法，脚本静默忽略未知参数、直接跑了全量推送）就出在没有这一段。
const HELP = `json-parse-gate —— 扫一棵树里的 JSON，坏一个就点名到行列并按退出码判红（零依赖）

用法
  json-parse-gate                        只查 git 暂存区里改动的 JSON（提交前一步）
  json-parse-gate --root=<目录>           全仓模式：扫该目录下所有 .json
  json-parse-gate --root=<目录> --list    只报数量，不判红（退出码恒 0）
  json-parse-gate --help | -h            打这段用法

（在主仓里等价的完整写法是 node scripts/json-gate.mjs，参数一模一样。）

判据
  能 JSON.parse 通过（带 BOM 也算通过）
  plugins/<名>/manifest.json 额外查语义：必须有 version / entry / files，
  且 files 点名的源文件真实存在、entry 在 files 的源路径里（这类错只在打包时才现形）
  --root 模式下若该目录有 examples/，顺带核对 examples 与 packages 是否一一对应

退出码
  0 = 全都能解析；1 = 有坏 JSON；2 = 连「当前目录是不是 git 仓库」都判断不了`;

if (argv.some((a) => a === '--help' || a === '-h' || a.startsWith('--help='))) {
  console.log(HELP);
  process.exit(0);
}

function git(args) {
  // stdio 必须显式给：不写的话子进程的 stderr 直通终端，git 自己的用法说明会整屏刷出来，
  // 把「到底哪一条 JSON 坏了」这个真结论挤到屏幕外。捕获后由调用方按需取 error.stderr。
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// 把 JSON.parse 的报错翻成「第几行第几列」，否则根因那句话（Unexpected token ']'）
// 对着 30 行文件还得人自己数——今天就是这么数的。
function locate(text, err) {
  const m = /position (\d+)/.exec(err.message);
  if (!m) return '';
  const pos = Number(m[1]);
  const before = text.slice(0, pos);
  const line = before.split('\n').length;
  const col = pos - before.lastIndexOf('\n');
  return `（第 ${line} 行第 ${col} 列）`;
}

const targets = []; // { rel, read() }
if (rootArg) {
  const root = path.resolve(rootArg);
  // 2026-12-24 实测修正：全仓模式若直接遍历目录，会把运行时产物一起扫（state/desktop-runtime.json
  // 带 BOM、state/_run.json 写一半、tmp/ 下的抓包），本仓一次就 8 条假红——
  // 那些文件根本不会进提交，红了只会教人关闸。所以全仓模式只扫 **git 已跟踪** 的 JSON，
  // 也就是「这个仓库真正拥有的 JSON」；git 不可用时退回遍历，并显式跳过常见产物目录。
  let tracked = null;
  try {
    // 只取「已跟踪」会漏掉刚建好、还没 git add 的新 JSON（实测：临时仓里 manifest 没 add，
    // 闸直接说「本笔没有 JSON 文件」exit 0 —— 假绿比漏检更糟）。
    // 所以取 已跟踪 + 未跟踪但未被 ignore（--exclude-standard），后者正是「下一步就要提交的」。
    tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.json'], {
      cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true,
      // 导出目录没有 .git：属预期，不要让「fatal: not a git repository」刷屏盖掉真结论（下面会退回遍历）。
      stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\n').map((s) => s.trim()).filter(Boolean);
  } catch {
    tracked = null;
  }
  if (tracked) {
    for (const rel of tracked) {
      const abs = path.join(root, rel);
      // 已跟踪但盘上已删（别的会话删了没提交）会 ENOENT：读不到就不判，
      // 别把「文件不在」说成「JSON 写坏了」。
      targets.push({
        rel: rel.split(path.sep).join('/'),
        read: () => {
          try {
            return fs.readFileSync(abs, 'utf8');
          } catch {
            return null;
          }
        },
      });
    }
  } else {
    const skip = new Set(['node_modules', '.git', '.trash', 'tmp', 'state', 'dist', 'coverage']);
    const walk = (dir, depth) => {
      if (depth > 24) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs, depth + 1);
        else if (e.name.toLowerCase().endsWith('.json')) {
          targets.push({ rel: path.relative(root, abs).split(path.sep).join('/'), read: () => fs.readFileSync(abs, 'utf8') });
        }
      }
    };
    walk(root, 0);
  }
} else {
  // 2026-12-24 修（裸装实测）：原来这一句是裸调，在非 git 目录会抛 execFileSync 的原始错误，
  // 用户看到的是整屏 git 用法说明 + Node 堆栈，而且退出码是 1——分不清「JSON 坏了」和「根本没有 git」。
  // 现在分两种情况说清：不在 git 仓 → 指路（cd 进仓 或 用 --root 走全仓模式）；git 不可用 → 报第一行真因。
  // 两种都 exit 2（「没法检查」），不是 0（「检查通过」）——假通过比报错危险得多。
  let staged;
  // 2026-12-24：先确认「这里是不是仓」，再决定要不要查暂存。否则 git 在子目录/仓库外会走到
  // 另一条错误分支（no-index 用法提示），把「没有仓库」说成「git 坏了」。
  // 2026-12-24 审查发现：上面那次预检把「问不出来」也吞成「不在仓」——
  // git 没装/不在 PATH（spawn ENOENT）、dubious ownership 同样走 catch，
  // 用户被引去 cd 或改 --root，真正该修的 git/PATH 反而没被提示。
  // 现在只有 git 明确说「not a git repository」才按「不在仓」指路，其余一律报第一行真因。
  let inRepo = false;
  try {
    inRepo = git(['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch (e) {
    // 取真因：spawn 失败时 stderr 常常是空的，message 才带 ENOENT/PATH 线索，两者取先有值的那个（审查 fd053be）。
    const why = String((e && (e.stderr || e.message)) || '');
    if (/not a git repository|不是 git 仓库/i.test(why)) {
      inRepo = false;
    } else {
      console.error(`✗ json-gate：无法判断当前目录是不是 git 仓库：${why.split('\n')[0] || 'git 调用失败'}`);
      console.error('  git 没装或不在 PATH 就先把 git 修好；dubious ownership 按 git 提示加 safe.directory。');
      process.exit(2);
    }
  }
  if (!inRepo) {
    console.error('✗ json-gate：当前目录不在 git 仓库里，没有「暂存」可查。');
    console.error('  cd 到仓库里再跑，或改用 --root=<目录> 走全仓模式。');
    process.exit(2);
  }
  try {
    staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
      .split('\n')
      .map((s) => s.trim())
      .filter((f) => f.toLowerCase().endsWith('.json'));
  } catch (e) {
    const errText = String((e && e.stderr) || '') || String(e && e.message || '');
    // git 在仓库外拒绝 --cached 时会退回 no-index 语义，报的是
    // "unknown option `cached'" + "usage: git diff --no-index"，而不是 "not a git repository"。
    // 两种同义：都是在说「这里没有索引可查」。
    if (/not a git repository|no-index|unknown option [`']cached/i.test(errText)) {
      console.error('✗ json-gate：当前目录不在 git 仓库里，没有「暂存」可查。');
      console.error('  cd 到仓库里再跑，或改用 --root=<目录> 走全仓模式。');
    } else {
      console.error(`✗ json-gate：拿不到暂存清单（git 不可用？）：${errText.split('\n')[0]}`);
    }
    process.exit(2);
  }
  for (const rel of staged) {
    targets.push({
      rel,
      read: () => {
        try {
          return git(['cat-file', '-p', `:${rel}`]);
        } catch {
          return null; // 暂存里取不到（被删/子模块）就不判，别把「读不到」说成「写坏了」
        }
      },
    });
  }
}

// 剥掉 sh 的行内注释：只认「词首的 #」（`a#b` 仍属命令），引号里的 # 不动。
function stripShellComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (q) {
      if (c === '\\' && q === '"') i += 1;
      else if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

// ---------------------------------------------------------------------------
// 公开仓的 examples 校验（2026-12-24 补）。不是公开仓形态（没有 packages/ 或 examples/）直接跳过。
function checkExamples(root, out) {
  const exDir = path.join(root, 'examples');
  const pkDir = path.join(root, 'packages');
  if (!fs.existsSync(exDir) || !fs.existsSync(pkDir)) return { ok: false, n: 0 };
  const pkgs = fs.readdirSync(pkDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
  const shs = fs.readdirSync(exDir).filter((f) => f.toLowerCase().endsWith('.sh')).sort();
  let n = 0;
  for (const p of pkgs) {
    if (!shs.includes(`${p}.sh`)) out.push(`examples/${p}.sh 缺失：packages/${p} 有包却没有对应例子（README 的链接会指空）`);
  }
  const readmeFile = path.join(exDir, 'README.md');
  const readme = fs.existsSync(readmeFile) ? fs.readFileSync(readmeFile, 'utf8') : null;
  for (const sh of shs) {
    n += 1;
    const rel = `examples/${sh}`;
    const text = fs.readFileSync(path.join(exDir, sh), 'utf8');
    const name = sh.replace(/\.sh$/i, '');
    const isPkgExample = pkgs.includes(name);
    // ① 必须切到自己的包目录，否则例子会在错的目录里跑（相对路径全错）。
    //    链式例子（如 all-at-once.sh，没有同名包）没有"自己的包目录"，要求它切回仓库根。
    const cd = /^\s*cd\s+"\$\(dirname\s+"\$0"\)\/\.\.\/packages\/([^"]+)"\s*\|\|\s*exit 1\s*$/m.exec(text);
    if (isPkgExample) {
      if (!cd) {
        out.push(`${rel}: 没有「cd 到本包目录」那行（例子会在错目录里跑）`);
      } else if (cd[1] !== name) {
        out.push(`${rel}: cd 去的包是「${cd[1]}」，与文件名「${name}」不一致`);
      }
    } else {
      // 只认「紧跟着 .. 就收尾」的那种 cd：`cd "$(dirname "$0")/.." || exit 1`。
      // 不能用 [^|]* 兜（它能跨行吃到 ../packages/foo），否则 cd 到任意子目录也算过关。
      const cdRoot = /^\s*cd\s+"\$\(dirname\s+"\$0"\)\/\.\."\s*\|\|\s*exit 1\s*$/m.test(text);
      if (!cdRoot) out.push(`${rel}: 不是任何包的例子，就必须 cd 到仓库根（dirname $0 的上一级），否则在 examples/ 里跑`);
    }
    // ② 非注释行带尖括号 = sh 重定向，脚本直接崩（oss-export 侧同判据，这里是从仓库侧再拦一次）。
    //    行内注释要剥掉再判：`node x.mjs  # 把 <输出> 换成你的路径` 是提示，不是命令。
    text.split('\n').forEach((line, i) => {
      const t = stripShellComment(line).trim();
      if (!t) return;
      if (/[<>]/.test(t)) out.push(`${rel}:${i + 1} 命令里带尖括号（sh 会当重定向）：${t}`);
    });
    // ③ README 与磁盘双向对得上：指向的都在，存在的都被列出。
    if (readme && !readme.includes(`./${sh}`)) out.push(`${rel}: examples/README.md 里没有指向它的链接（用户找不到）`);
  }
  if (readme) {
    for (const m of readme.matchAll(/\]\(\.\/([^)]+\.sh)\)/g)) {
      if (!shs.includes(m[1])) out.push(`examples/README.md: 指向 ./${m[1]}，但该文件不存在`);
    }
  }
  return { ok: true, n };
}

const bad = [];
let checked = 0;
for (const t of targets) {
  const text = t.read();
  if (text === null) continue;
  checked += 1;
  const body = text.replace(/^\uFEFF/, ''); // 带 BOM 的 JSON 也能 parse，别误报
  let doc;
  try {
    doc = JSON.parse(body);
  } catch (e) {
    bad.push(`${t.rel}：${e.message}${locate(body, e)}`);
    continue;
  }
  // 合法 JSON 的 null 也要拦：否则下面 doc.version / doc.files 直接读属性抛 TypeError（null 上取属性），
  // 崩在闸里而不是报一条可读的坏 JSON。
  if (doc === null) {
    bad.push(`${t.rel}: JSON 内容是 null，读不到 version/entry/files`);
    continue;
  }
  // 2026-12-24 并入（原来在 scripts/manifest-json-gate.mjs，那个文件已删）：
  // 插件清单光「能解析」不够——oss-export 要按 files 拷源文件、按 entry 找入口，
  // 缺了是 ENOENT / 导出包里没入口。这类语义错误只在导出时才现形，所以要提到提交前。
  const m = /^plugins\/([^/]+)\/manifest\.json$/.exec(t.rel);
  if (!m) continue;
  // manifest 必须是对象：数组/字符串/数字/bool 都不是清单，读 version/entry/files 要么误判要么崩。
  // 不放通用判空处：仓内有 4 个入库 JSON 根就是数组（契约/样本/基线），不能一视同仁拦掉。
  if (Array.isArray(doc) || typeof doc !== 'object') {
    bad.push(`${t.rel}: manifest 必须是对象，实际是数组/原始值，读不到 version/entry/files`);
    continue;
  }
  const base = rootArg ? path.resolve(rootArg) : process.cwd();
  if (!doc.version) bad.push(`${t.rel}: 缺 version（导出器要把版本号写进 package.json）`);
  if (!doc.entry) bad.push(`${t.rel}: 缺 entry（导出后包内没有入口文件）`);
  const keys = doc.files && typeof doc.files === 'object' && !Array.isArray(doc.files) ? Object.keys(doc.files) : null;
  if (!keys) {
    bad.push(`${t.rel}: 缺 files 映射（导出器不知道要打哪些源文件）`);
    continue;
  }
  // 2026-12-24 审查建议（243492e9:120 收中）：暂存模式下判 files 源文件在不在，也必须看**暂存快照**。
  // 只看工作树会两头错：工作树删了但暂存里还有 → 误报；工作树新建但还没 add → 漏报（导出时 ENOENT）。
  // --root 模式没有「暂存」概念，仍按磁盘判。
  const existsInSource = (f) => (rootArg
    ? fs.existsSync(path.join(base, f))
    : spawnSync('git', ['cat-file', '-e', `:${f}`], { cwd: base, windowsHide: true }).status === 0);
  const missing = keys.filter((f) => !existsInSource(f));
  if (missing.length) bad.push(`${t.rel}: files 点名的源文件不存在 —— ${missing.join('、')}`);
  if (doc.entry && !keys.includes(doc.entry)) {
    bad.push(`${t.rel}: entry「${doc.entry}」不在 files 的源路径里（导出的包里找不到入口）`);
  }
}

// 公开仓形态时顺带校验 examples（--root 模式才有意义：暂存模式看不到导出物）。
let exInfo = { ok: false, n: 0 };
const badBeforeExamples = bad.length;
if (rootArg) exInfo = checkExamples(path.resolve(rootArg), bad);
const examplesBad = bad.length > badBeforeExamples;

if (listOnly) {
  const exTail = exInfo.ok ? `，examples ${exInfo.n} 个 .sh` : '';
  const badTail = bad.length ? `，${bad.length} 处问题` : '';
  console.log(`json-gate: ${checked} 个 JSON 文件${rootArg ? `（全仓 ${rootArg}）` : '（本笔暂存）'}${exTail}${badTail}`);
  process.exit(0);
}
if (bad.length === 0) {
  const exTail = exInfo.ok ? `、examples ${exInfo.n} 个 .sh 与包一一对应` : '';
  if (checked === 0 && !exInfo.ok) {
    console.log('json-gate: 本笔没有 JSON 文件，跳过');
  } else {
    console.log(`json-gate: ✓ ${checked} 个 JSON 文件都能解析${exTail}`);
  }
  process.exit(0);
}
console.error(`json-gate: ✗ ${bad.length} 处问题（坏的东西会一路坏到用户手里才炸）`);
for (const b of bad) console.error(`  - ${b}`);
console.error('修 JSON：按报的行列补/删逗号或引号；在 git 仓库里还能用 `git diff --cached -- <文件>` 确认暂存里也是修好的。');
// 只在 examples 真出问题时才提这一句：对独立用户（手里没有本仓的 oss-export）它是纯噪音
if (examplesBad) console.error('修 examples：以 packages/ 与各包 usage 为准重跑 `node scripts/oss-export.mjs --out=<临时目录>`，别手改生成物。');
process.exit(1);
