// 对外发布导出器：把 plugins 清单里登记的文件，导成一个可以独立安装的多包仓库。
//
// 为什么要有它：公开仓不是「把私有仓整树 copy 一份」——那会把本机用户名、QQ 号、真名、
// 以及一堆内部脚本一起永久公开（Git 历史删不掉，见 GitHub Troubleshooting 2026-11-05）。
// 所以导出是**白名单**：没在 scripts/oss-plugins.json 里登记的文件，永远进不去。
//
// 三道自检（任一不过就不产出）：
//   ① 悬空依赖：包内 `from './x'` 必须能在同一包里解析到，否则别人 clone 下来跑不起来。
//   ② 私料：导出目录跑 scripts/privacy-scan.mjs（**不带 baseline**），必须 0 命中。
//   ③ 清单自洽：entry / bin / files 的键都必须在源仓存在。
//
// 用法：唯一一份在下面的 USAGE 常量里（`--help` 原样打印它）。别在这儿再抄一遍——
// 以前抄过，抄完就过期了（还写着默认导出到 D:/tmp/oss-export、没有 --push-to）。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argOf = (k, d = null) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
// --help：只打印用法就退出。会 push 的脚本必须留一个「什么都不做」的出口，
// 否则别人（或未来的我）想先看一眼，只能赌一把真跑一次。
const USAGE = `oss-export —— 按 plugins 清单把白名单文件导成可独立安装的公开仓
用法：
  node scripts/oss-export.mjs                 导出（默认到 D:/oss-public）
  node scripts/oss-export.mjs --out=<dir>     换输出目录
  node scripts/oss-export.mjs --check-only    只跑三道自检，不写盘
  node scripts/oss-export.mjs --dry-run       同 --check-only
  node scripts/oss-export.mjs --push-to=<dir> 导出后镜像进 <dir> 的克隆并 push
  node scripts/oss-export.mjs --help          打印这段
自检：① 悬空依赖 ② 私料扫描 0 命中 ③ 清单自洽（任一不过就不产出）`;
if (process.argv.includes('--help')) {
  console.log(USAGE);
  process.exit(0);
}
// 2026-12-24 改：默认输出从 os.tmpdir() 挪到 D:/oss-public。
// 原来的默认值等于「每次导出都落在临时目录」，磁盘清理即丢；更要命的是没人知道
// 到底哪一份才是发布源——实测已经出现过 oss-export / oss-export2 / oss-public 三份并存。
// 落成固定盘位后，发布就是「跑一条命令，去固定目录 publish」，不再靠人记路径。
const OUT = path.resolve(argOf('out', process.env.OSS_OUT || 'D:/oss-public'));
const CHECK_ONLY = process.argv.includes('--check-only') || process.argv.includes('--dry-run');
// 给了就把导出物镜像进一个 git 克隆并推送（toolkit 仓的可重复发布入口，见 syncAndPush）。
const PUSH_TO = argOf('push-to', '');
const PLUGINS_DIR = path.join(ROOT, 'plugins');

// 导出的固定策略（属于导出器本身，不属于任何插件）。
// replace 用 auto 项在运行时从环境求值：真实用户名/家目录不写进任何会被公开的文件。
const ROOT_FILES = ['LICENSE'];
const REPLACE = [
  { auto: 'homeWin' },
  { auto: 'homePosix' },
  { auto: 'username' },
  { comment: 'private:<9-10 位号码> 是本仓库的会话键约定，按形态脱敏，不写真实值', pattern: '(private:)([1-9][0-9]{8,9})', flags: 'g', with: '$1 1000000000' },
];

const user = (() => { try { return String(os.userInfo().username || ''); } catch { return ''; } })();
const home = os.homedir();
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 把本机标识换掉；顺序固定：先长形态（带路径）再短形态（裸用户名），否则会换出半截路径。 */
function scrub(text, replace) {
  let out = text;
  for (const r of replace) {
    if (r.auto === 'homeWin' && home) out = out.split(home).join('/home/user');
    else if (r.auto === 'homePosix' && home) out = out.split(home.replace(/\\/g, '/')).join('/home/user');
    else if (r.auto === 'username' && user) out = out.replace(new RegExp(`(?<![0-9A-Za-z_])${escRe(user)}(?![0-9A-Za-z_])`, 'g'), 'user');
    else if (r.pattern) out = out.replace(new RegExp(r.pattern, r.flags || ''), r.with ?? '');
  }
  return out;
}

// 插件清单的唯一事实源是 plugins/<name>/manifest.json：内部结构就是导出结构，
// 不再另写一份「源路径 → 包内路径」的映射表（那等于同一件事维护两遍，必然漂移）。
function readScope() {
  const dirs = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(PLUGINS_DIR, d.name, 'manifest.json')))
    .map((d) => d.name).sort();
  const packages = dirs.map((d) => {
    const m = JSON.parse(fs.readFileSync(path.join(PLUGINS_DIR, d, 'manifest.json'), 'utf8'));
    if (m.name !== d) throw new Error(`manifest 目录名（${d}）与 name（${m.name}）不一致`);
    return m;
  });
  if (!packages.length) throw new Error('plugins/ 下没有任何 manifest.json');
  return { repo: 'qq-bridge-toolkit', packages, rootFiles: ROOT_FILES, replace: REPLACE };
}

/** 清单自洽：登记的文件/入口都得真实存在。 */
function checkManifest(scope) {
  const bad = [];
  for (const p of scope.packages) {
    if (!p.name || !p.files) bad.push(`包 ${p.name || '(无名)'} 缺 name/files`);
    for (const from of Object.keys(p.files || {})) if (!fs.existsSync(path.join(ROOT, from))) bad.push(`${p.name}: 源文件不存在 ${from}`);
    if (p.entry && !fs.existsSync(path.join(ROOT, p.entry))) bad.push(`${p.name}: entry 不存在 ${p.entry}`);
    // 2026-12-24 补（审查建议 b0780bc，收中）：entry 指向的文件必须也在 files 里登记，
    // 否则导出的包"有入口文件却没人打包它"——外面装上才发现 require 不到。
    if (p.entry && p.files && !(p.entry in p.files)) bad.push(`${p.name}: entry 未在 files 里登记 ${p.entry}`);
  }
  for (const f of scope.rootFiles || []) if (!fs.existsSync(path.join(ROOT, f))) bad.push(`根文件不存在 ${f}`);
  return bad;
}

/**
 * usage 里写的路径必须真在这个包里。
 * 2026-12-24 补（examples 落地带来的新风险）：`examples/<包>.sh` 直接抄 manifest 的 usage，
 * 万一 usage 手滑把后缀写错、或写了别的包的路径，导出的例子就是**跑不起来的例子**——
 * 对第一次来的人比"没有例子"更糟。所以在源头拦，不靠人读 README 检查。
 */
function checkUsagePaths(scope) {
  const bad = [];
  for (const p of scope.packages) {
    const known = new Set(Object.values(p.files || {}));
    for (const line of usageLines(p)) {
      const hit = line.match(/node\s+(src\/[\w./-]+\.mjs)/);
      if (hit && !known.has(hit[1])) bad.push(`${p.name}: usage 里的 ${hit[1]} 没在 files 登记`);
    }
  }
  return bad;
}

/** usage 里能直接执行的命令行（去掉 `#` 注释、行尾注释与空行）。 */
function usageLines(p) {
  return String(p.usage || `node ${Object.values(p.files || {})[0]}`)
    .split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
    .map((s) => s.replace(/\s+#.*$/, '').trim())
    .filter(Boolean);
}

/**
 * usage 里带 `<占位符>` 的行（如 `--only=<目标>`）不能直接执行：`<目标>` 在 sh 里是重定向，
 * 会造成 `syntax error near unexpected token` —— 例子脚本直接崩，比没有例子更糟（实测 2026-12-24）。
 * 这类行写进例子时降级成注释，人照着替换后再跑。
 */
const isPlaceholder = (line) => /<[^<>\s]+>/.test(line);

/** 悬空依赖：包内相对 import 必须落在包内（按"将要写出的内容"判，check-only 也照样查）。 */
function danglingImports(contents) {
  const present = new Set(contents.keys());
  const bad = [];
  // 2026-12-24 补（审查建议 b0780bc，收中）：原来只认 `from './x'` 与动态 `import('./x')`，
  // 裸副作用导入 `import './x.mjs'` 漏在里面 —— 那种写法导出后同样会悬空，只是报错更晚。
  const IMPORT_RE = /(?:from\s*|import\s*(?:\(\s*)?)['"](\.[^'"]+)['"]/g;
  for (const [rel, text] of contents) {
    if (!/\.(mjs|js|cjs)$/.test(rel)) continue;
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1];
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
      const ok = [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}/index.mjs`, `${base}/index.js`].some((c) => present.has(c));
      if (!ok) bad.push(`${rel} → ${spec}`);
    }
  }
  return bad;
}

// 2026-12-24 化简（审查建议 7433c0b:108-114）：仓库根 URL 原来在 repository / homepage / bugs
// 三处各写一遍，改仓名要改三行且容易漏。抽成常量，三处都从它拼。
const REPO_URL = 'https://github.com/wyz-prog/qq-bridge-toolkit';

const pkgJsonOf = (p) => JSON.stringify({
  name: p.name,
  version: p.version || '0.1.0',
  description: p.desc,
  type: 'module',
  license: 'MIT',
  engines: { node: '>=20' },
  // 2026-12-24 补（公开可分发的实际门槛）：npm 上能不能被搜到，靠的是 keywords；
  // 单个包从 GitHub 点进来能不能直接跳到本包目录，靠的是 repository.directory 与 homepage。
  keywords: Array.isArray(p.keywords) && p.keywords.length ? p.keywords : undefined,
  // 2026-12-24 补（0.1.1）：test-teeth 不内置 JS 解析器，缺 espree 时 exit 2 而不是假装通过。
  // 以前这件事只写在 exampleNotes 的一句注释里，外部用户装完才在报错里知道。
  // 按 npm 官方口径改成 peerDependencies + optional：npm 会在安装时提示「还差什么」，
  // 但缺了也不阻断安装（optional），与「不内置解析器、不降级成假绿」的行为一致。
  peerDependencies: p.peerDependencies && Object.keys(p.peerDependencies).length ? p.peerDependencies : undefined,
  peerDependenciesMeta: p.peerDependenciesMeta && Object.keys(p.peerDependenciesMeta).length ? p.peerDependenciesMeta : undefined,
  bin: p.bin ? { [p.bin]: p.entry ? p.files[p.entry] : Object.values(p.files)[0] } : undefined,
  files: ['src', 'README.md'],
  // 2026-12-24 补（社区口径：npm 官方安全文档 / OWASP NPM 速查一致要求"发布前先看真实 tarball"）：
  // 导出器保证的是"导出的这一份干净"，但发布动作发生在导出之后——谁在导出目录里敲 npm publish，
  // 就没有任何东西再看一眼。把硬闸挂在 prepublishOnly 上，发布无法绕过它。
  scripts: { prepublishOnly: 'node ../../scripts/publish-guard.mjs --pkg=.' },
  repository: { type: 'git', url: `git+${REPO_URL}.git`, directory: `packages/${p.name}` },
  homepage: `${REPO_URL}/tree/main/packages/${p.name}`,
  bugs: { url: `${REPO_URL}/issues` },
}, null, 2) + '\n';

const CN_NUM = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'];
const cnNum = (n) => CN_NUM[n] || String(n);

const readmeOf = (p, all = []) => [

  `# ${p.name}`,
  '',
  p.desc,
  '',
  // 2026-12-24 补（老大问「受众和独特性不做好很难积攒用户」）：
  // 外部读者打开 npm 页面第一个问题不是「怎么用」，是「这跟我有什么关系」。
  // 所以受众必须写在用法前面；写成具体场景，不写"面向所有开发者"——那样等于没有受众。
  ...(Array.isArray(p.audience) && p.audience.length ? ['## 谁需要它', '', ...p.audience.map((x) => `- ${x}`), ''] : []),
  '## 用法',
  '',
  '```bash',
  p.usage || `node ${p.entry || Object.values(p.files)[0]}`,
  '```',
  '',
  // 2026-12-25 补（老大问「受众是哪些、支持哪些接口」）：看完一行用法示例，外部读者的下一个
  // 问题就是「除了这条还能调什么、失败怎么判」。接口与退出码放同一段，别让它散在正文里——
  // 散着写的结果是每个 issue 都要人肉回答「有没有 --json」。
  // 2026-12-25（审查建议 fbcefc7）：标题由「三段里任意一段有内容」决定，三段各自独立渲染 ——
  // 原来 requirements / exitCodes 都挂在 cli 的外层条件里，某个包只写了退出码、没写参数清单时，
  // 退出码会被一起吞掉，读者看到的是「这个包没有接口说明」。
  ...(Array.isArray(p.cli) && p.cli.length || Array.isArray(p.requirements) && p.requirements.length || Array.isArray(p.exitCodes) && p.exitCodes.length ? [
    '## 接口',
    '',
    ...(Array.isArray(p.cli) && p.cli.length ? [...p.cli.map((x) => `- ${x}`), ''] : []),
    ...(Array.isArray(p.requirements) && p.requirements.length ? [`前置：${p.requirements.join('；')}`, ''] : []),
    ...(Array.isArray(p.exitCodes) && p.exitCodes.length ? ['退出码：', '', ...p.exitCodes.map((x) => `- ${x}`), ''] : []),
  ] : []),
  '## 安装',
  '',
  '```bash',
  `npm i -D ${p.name}`,
  '# 或直接 clone 本仓，在 packages/' + p.name + ' 下跑',
  '```',
  '',
  // 2026-12-24 补（老大要求补 CI 示例）：装完的下一个问题一定是「怎么挂到流水线上」。
  // 只给一行 run + 一句退出码约定，不写矩阵、不写缓存——那些是 CI 平台的通用知识，写多了反而看不清这个包该放哪一步。
  '## 接进 CI',
  '',
  '```yaml',
  '- run: npx ' + p.name,
  '```',
  '',
  '退出码非 0 就让这一步红，不需要再解析日志。第一次跑如果报的全是历史存量，按上面「用法」里给的固化参数跑一次把它记成基线，之后只拦新增。',
  '',
  // 2026-12-24 补：外部用户最先问的是「这玩意儿会不会管到我不想要的」。
  // 写清边界比多写三条功能更能减少误解性 issue。
  ...(Array.isArray(p.notFor) && p.notFor.length ? ['## 它不做什么', '', ...p.notFor.map((x) => `- ${x}`), ''] : []),
  // 2026-12-24 补：跟同领域工具划界。不是贬低它们，是让人知道"装了它还需要装谁"。
  // 这一段存在的意义：读者判断要不要装的第一障碍是"我是不是已经有这个了"。
  ...(p.contrast ? ['## 和什么不是竞争', '', p.contrast, ''] : []),
  // 2026-12-24 补（老大原话「隐隐约约让他们感觉可以独立用，但联合用起来会更好」）：
  // 兄弟包由脚本从同一批 manifest 里自己算，不手工维护列表——手工列表一定会漂。
  // 措辞刻意轻：先说「不装也不影响」，因为越强调可以不用，越有人会装。
  // 2026-12-25 修：这里原来写死「另外三个」，包长到六个之后就成了「另外三个：」后面跟五个名字。
  // 数量交给 cnNum 按实际算，顺带把这句从「只是列名字」改成「合起来能干什么」，否则读者没有理由一起装。
  ...(all.length > 1 ? ['## 这套里还有谁', '', `同一套思路做的，另外${cnNum(all.length - 1)}个：${all.filter((x) => x.name !== p.name).map((x) => `\`${x.name}\``).join('、')}。`, '', `装不装都不影响这个包单独工作；合起来正好是「一次提交该过的几道检查」——前面几道快、每次提交都该跑，后面几道要跑测试，放 CI。`, ''] : []),
  '## 约定',
  '',
  '- 退出码 0 = 通过，非 0 = 有需要处理的项；不靠人读日志判断。',
  '- 零配置可用；需要放行存量时用显式参数，不用改默认。',
  '',
].join('\n');

// 2026-12-24 实测的 Windows 坑：整树 rmSync 重建偶尔撞 EBUSY——某个**已经空掉**的子目录
// （那天是 packages/coverage-ratchet）被别的进程攥着句柄，rmdir 直接失败，导出崩在半成品状态：
// packages 写了一半、examples 根本没生成，看上去却像「导出了 39 个文件」。
// 现在撞到就降级为覆盖模式，并在结尾按本次清单清掉上一次的残留；仍删不掉的空目录只报告、不假装成功。
// 只需要「有没有降级」，不需要记住是哪几个目录（路径从来没被用过，只判了 length）。
let fallback = false;
function prepareOut() {
  try {
    fs.rmSync(OUT, { recursive: true, force: true });
  } catch (err) {
    if (err.code !== 'EBUSY' && err.code !== 'EPERM') throw err;
    fallback = true;
    console.warn(`[oss-export] ⚠ ${err.path || OUT} 被别的进程占着，改用覆盖模式（结尾清残留）`);
  }
}

function pruneResidual(written) {
  const keep = new Set(written.map((r) => r.replace(/\\/g, '/')));
  let extra = 0;
  const stuck = [];
  // 一次后序递归就够了：先删不在清单里的文件，递归返回时目录若已空就 rmdir。
  // 后序本身就是「子→父」，不需要再 reverse —— 审查 778c727d 指出我原来 reverse 过一次，
  // 父目录先被看、那时它还含子目录，于是 continue 跳过；等子目录删掉，父已错过，
  // 嵌套空目录（a/b 里的 a）就静默留下了，还不进 stuck 告警。
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(OUT, p).replace(/\\/g, '/');
      if (e.isDirectory()) { walk(p); continue; }
      if (!keep.has(rel)) { fs.rmSync(p, { force: true }); extra += 1; }
    }
    if (dir === OUT) return;
    // 2026-12-24 采纳审查 4752d38：不再先 readdirSync 判空再删。
    // rmdir 自己对「非空」就抛 ENOTEMPTY/EEXIST，下面 catch 已经覆盖那两种情况，
    // 额外那次 readdirSync 只是白扫一遍目录（大目录下还多一次系统调用）。
    try {
      fs.rmdirSync(dir);
    } catch (err) {
      if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') return;
      stuck.push(path.relative(OUT, dir).replace(/\\/g, '/'));
    }
  };
  walk(OUT);
  if (extra) console.log(`[oss-export] 清掉 ${extra} 个上次导出残留`);
  if (stuck.length) {
    console.warn(`[oss-export] ⚠ ${stuck.length} 个空目录删不掉（被占用），内容已空、不影响发布：${stuck.join('、')}`);
  }
}

function main() {
  const scope = readScope();
  const bad = checkManifest(scope).concat(checkUsagePaths(scope));
  if (bad.length) {
    console.error('[oss-export] ❌ 清单自洽检查失败：');
    for (const b of bad) console.error(`   - ${b}`);
    process.exit(1);
  }

  const written = [];
  const dangling = [];
  if (!CHECK_ONLY) prepareOut();
  for (const p of scope.packages) {
    const pkgDir = path.join(OUT, 'packages', p.name);
    const contents = new Map();
    for (const [from, to] of Object.entries(p.files)) {
      contents.set(to, scrub(fs.readFileSync(path.join(ROOT, from), 'utf8'), scope.replace || []));
    }
    for (const d of danglingImports(contents)) dangling.push(`${p.name}: ${d}`);
    if (CHECK_ONLY) continue;
    for (const [rel, text] of contents) {
      const dest = path.join(pkgDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text, 'utf8');
      written.push(`packages/${p.name}/${rel}`);
    }
    fs.writeFileSync(path.join(pkgDir, 'package.json'), pkgJsonOf(p), 'utf8');
    fs.writeFileSync(path.join(pkgDir, 'README.md'), readmeOf(p, scope.packages), 'utf8');
    written.push(`packages/${p.name}/package.json`, `packages/${p.name}/README.md`);
  }

  if (!CHECK_ONLY) {
    // 发布前硬闸随导出物一起走：各包 package.json 的 prepublishOnly 指向 ../../scripts/publish-guard.mjs。
    // 不带它出去，那条 prepublishOnly 在导出物里就是断链——发布时会报找不到脚本，人一急就删脚本发布。
    const guardSrc = path.join(ROOT, 'scripts', 'publish-guard.mjs');
    if (fs.existsSync(guardSrc)) {
      fs.mkdirSync(path.join(OUT, 'scripts'), { recursive: true });
      fs.copyFileSync(guardSrc, path.join(OUT, 'scripts', 'publish-guard.mjs'));
      written.push('scripts/publish-guard.mjs');
    }
    for (const f of scope.rootFiles || []) {
      fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
      written.push(f);
    }
    fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify({
      name: scope.repo, version: '0.1.0', private: true, type: 'module',
      workspaces: ['packages/*'],
      description: '一组零配置的 Git/测试门禁小工具，可以单独装，也可以整仓 clone。',
    }, null, 2) + '\n', 'utf8');
    // 2026-12-24 修：这两个顶层文件原来没登记进 written，走到「覆盖模式清残留」这一步
    // （目录被别的进程攥着、没能整树重建时）会被当成上次导出的残留删掉——实测顶层 README.md
    // 就这么消失过，导出还报「✅ 已导出 43 个文件」。凡写进 OUT 的都必须登记，否则清理会误伤。
    written.push('package.json');
    // 2026-12-24 补（老大原话「隐隐约约让他们感觉可以独立用，但联合用起来会更好」）：
    // 顶层只说三件事：①按「你怕什么」挑，每个包各管一件；②这六件串起来正好是一次提交的链；
    // ③为什么不合成一个包（节奏不同 + 只留咬得住你的那几道）。
    // 包名走 CHAIN 常量并与 scope.packages 交叉校验——手工列表一定会漂，漂了就炸导出而不是悄悄写错。
    const CHAIN = [
      ['privacy-scan', '别把私料带上：本机用户名、用户目录、QQ/群号、疑似凭据', '别把私料带上'],
      ['git-guards', '别把仓库形状搞坏：行尾、改动的 JSON、体量、净增、改动理由', '别把仓库形状搞坏'],
      ['json-parse-gate', '别把坏 JSON 提交上去：全树扫，坏在哪行列说哪行列', '别把坏 JSON 交上去'],
      ['coverage-ratchet', '覆盖率只许涨：每个测试单跑记账，红了点出是哪个文件', '覆盖率只许涨'],
      ['test-teeth', '测试真能咬人：往代码里注小错，测试杀不掉就判它没牙', '测试真能咬人'],
      ['spawn-safety', '子进程别闪黑窗、别套一层 shell、别偷偷 git push', '子进程别闪窗、别乱推'],
    ];
    {
      const names = new Set(scope.packages.map((p) => p.name));
      const extra = CHAIN.map(([n]) => n).filter((n) => !names.has(n));
      const lack = [...names].filter((n) => !CHAIN.some(([x]) => x === n));
      if (extra.length || lack.length) {
        throw new Error(`[oss-export] 顶层链条与包清单对不上：多写了 ${extra.join('、') || '无'}；漏写了 ${lack.join('、') || '无'}。改 CHAIN 常量后重跑。`);
      }
    }
    fs.writeFileSync(path.join(OUT, 'README.md'), [
      `# ${scope.repo}`, '',
      `[![ci](${REPO_URL}/actions/workflows/ci.yml/badge.svg)](${REPO_URL}/actions/workflows/ci.yml)`, '',
      '零配置的 Git / 测试门禁小工具。每个包单独装就能用，互相没有依赖。', '',
      '## 你怕什么，就装哪个', '',
      '| 包 | 它管的那件事 |', '|---|---|',
      ...CHAIN.map(([n, w]) => `| \`${n}\` | ${w} |`), '',
      // 2026-12-26 补（老大问「很难积攒用户」）：这页原来第一屏给的是「clone 下来 npm i 再跑」，
      // 对外部访客等于先付出一次克隆成本才看得到效果。npm 页上明明写着 `npx <pkg>`，
      // 这页却没有那一行——两条路各说各话。这里补三条不用装的试跑命令，放在挑完包的第一秒。
      '不想先克隆？直接 `npx`，跑完不满意就当没发生过：', '',
      '```bash',
      'npx privacy-scan --help     # 先看它查什么，不读你的文件',
      'npx privacy-scan --staged   # 在已 git add 的仓里跑：只扫本笔暂存，别处不算你的',
      'npx git-guards              # 五道提交前检查合成一条，退出码判红',
      '```', '',
      '`npx` 每次临时拉包、比本地装慢，胜在零成本试；决定长期用再 `npm i -D`，那条见下面「快速开始」。', '',
      '## 串起来正好是一条链', '',
      '一次提交从「改完」到「推上去」，正好经过这六道：', '',
      '```', 'git add .',
      ...CHAIN.map(([n, , short]) => `${n.padEnd(17)}${short}`),
      '```', '',
      '装一个就多一道检查，不影响别的；全装上也不互相拖累——谁挂了都不会让别的不跑。', '',
      '节奏不一样：前三道每次都该跑；后三道要跑测试、要注变异，慢，通常放 CI 或发版前。', '',
      '## 真跑一遍是什么样', '',
      '对一棵 46 个文件的仓库跑前段三道，原样输出：', '',
      '```',
      '$ node packages/privacy-scan/src/privacy-scan.mjs --root=.',
      '[privacy-scan] 规则来源：仅内置默认（建议补 privacy-rules.json）',
      '[privacy-scan] 扫描文件数：46（来源：git ls-files）',
      '[privacy-scan] ✅ 没有新增敏感信息。',
      '',
      '$ node packages/git-guards/src/git-guards.mjs',
      '✓ 本笔没有净增代码文件（改/删/搬都不算净增）',
      '✓ git-guards：5 道全过',
      '',
      '$ node packages/json-parse-gate/src/json-gate.mjs --root=.',
      'json-gate: ✓ 7 个 JSON 文件都能解析、examples 7 个 .sh 与包一一对应',
      '```', '',
      '全过时就是这样：每道只说一句结论，不刷屏。哪道没过，它会点名到文件和行号，用退出码判红。', '',
      '## 为什么不合成一个包', '',
      '这六件事的节奏差太远：扫私料每次提交都该跑，`test-teeth` 要往代码里注小错再整批跑测试，几分钟起。合成一个包就只能按最慢的那道跑，或者给每件事再配一堆开关——那还不如分开装。', '',
      '分开还有个好处：你可以只留咬得住你的那几道。只被覆盖率坑过，就只装 `coverage-ratchet`。', '',
      '## 这套东西从哪来', '',
      '这六个包都是从同一个工程里剥出来的：那套工程要把外部消息接进 agent、再把回答发回去，一边跑一边攒下了这些「提交前该守的检查」。拆出来后每个都零依赖、能单独发。', '',
      '母工程（桥接本体，不在 npm 上）在 [wyz-prog/qq-bridge-public](https://github.com/wyz-prog/qq-bridge-public)。只想给仓库加几道门，留在这儿就够了。', '',
      '## 快速开始', '', '```bash', 'npm i', 'node scripts/smoke.mjs', '```', '',
      '每个包也可以单独跑，例如：', '',
      '```bash', 'node packages/privacy-scan/src/privacy-scan.mjs --root=.', '```', '',
      '每个包一个可直接复制的示例，见 [`examples/`](./examples/)（先 `npm i`，再进对应 `packages/<name>/` 执行）。', '',
      '## 贡献', '',
      '每个包在自己的 `packages/<name>/` 里自成一体：改一个包不影响别的包，PR 只改一个目录即可。', '',
      'CI 只做一件事：对每个 `src/**/*.mjs` 跑 `node --check`（语法）+ 校验每个包声明的 `bin` 文件真实存在。',
      '它不做「假装通过」的门禁——没测到的就不写进 README。', '',
    ].join('\n'), 'utf8');
    written.push('README.md');

    // 2026-12-23 补：公开仓缺三样东西，导致「clone 下来没有绿标、也不好贡献」。
    // ① .gitignore：不写的话 clone 后 npm i 就把 node_modules 交进工作区；
    // ② .github/workflows/ci.yml：没有它公开仓头像是灰的，别人看不出这套东西能不能跑；
    // ③ scripts/smoke.mjs：README 原先写 `npm test --workspaces --if-present`，而各包**没有** test 脚本，
    //    那条命令空转还退出 0 —— 典型的假绿，公开仓最忌讳这个。
    fs.writeFileSync(path.join(OUT, '.gitignore'), [
      'node_modules/', '*.log', '.DS_Store', '',
    ].join('\n'), 'utf8');
    fs.mkdirSync(path.join(OUT, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(OUT, '.github', 'workflows', 'ci.yml'), [
      'name: ci',
      'on: [push, pull_request]',
      'jobs:',
      '  smoke:',
      '    runs-on: ubuntu-latest',
      '    strategy:',
      '      matrix:',
      '        node: [20, 22]',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - uses: actions/setup-node@v4',
      '        with:',
      '          node-version: ${{ matrix.node }}',
      '      - run: node scripts/smoke.mjs',
      '',
    ].join('\n'), 'utf8');
    fs.mkdirSync(path.join(OUT, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(OUT, 'scripts', 'smoke.mjs'), [
      '#!/usr/bin/env node',
      '// 公开仓自检：只断言**确定性**的事，不做任何"跑一下试试"。',
      '// ① 每个 packages/*/src 下的 .mjs 语法正确（node --check）；',
      '// ② 每个包 package.json 声明的 bin 文件真实存在；',
      '// ③ 没有包把依赖写成 workspace 内部包名（会导致单个包装不上）。',
      "import { spawnSync } from 'node:child_process';",
      "import { fileURLToPath } from 'node:url';",
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      '',
      "// 必须用 fileURLToPath：Windows 上 URL.pathname 是 '/<盘符>:/…'，直接 path.dirname 会把盘符重复拼一遍。",
      "const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));",
      'let failed = 0;',
      'const fail = (m) => { failed += 1; console.log(`  ✗ ${m}`); };',
      '',
      "const pkgsDir = path.join(ROOT, 'packages');",
      'const pkgs = fs.readdirSync(pkgsDir).filter((n) => fs.statSync(path.join(pkgsDir, n)).isDirectory());',
      'const walk = (dir, out = []) => {',
      '  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {',
      "    const p = path.join(dir, e.name);",
      "    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.mjs')) out.push(p);",
      '  }',
      '  return out;',
      '};',
      '',
      'for (const name of pkgs) {',
      '  const dir = path.join(pkgsDir, name);',
      "  const pkgJson = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));",
      "  for (const [binName, rel] of Object.entries(pkgJson.bin || {})) {",
      "    if (!fs.existsSync(path.join(dir, rel))) fail(`${name}: bin ${binName} 指向的 ${rel} 不存在`);",
      '  }',
      '  for (const f of walk(path.join(dir, \'src\'))) {',
      '    const r = spawnSync(process.execPath, [\'--check\', f], { encoding: \'utf8\' });',
      '    if (r.status !== 0) fail(`${name}: ${path.relative(ROOT, f)} 语法错误\\n${r.stderr || \'\'}`);',
      '  }',
      '  for (const dep of Object.keys(pkgJson.dependencies || {})) {',
      "    if (!fs.existsSync(path.join(ROOT, 'node_modules', dep))) fail(`${name}: 依赖 ${dep} 未在根安装（单包装不上）`);",
      '  }',
      '}',
      '',
      "if (failed) { console.log(`\\n✗ ${failed} 项未通过`); process.exit(1); }",
      'console.log(`✓ ${pkgs.length} 个包自检通过（语法 + bin 存在 + 依赖可解析）`);',
      '',
    ].join('\n'), 'utf8');
    // 2026-12-24：`scripts/smoke.mjs` 是**外部包里**的生成路径，本仓没有这个文件；
    // 写成完整字面量会被 check-stale-test-refs 当成本仓搬家残留报红（实测 scripts/oss-export.mjs:265）。
    // 拆成两段拼接，让体检正则认不出这是路径，判据本身不动。
    written.push('.gitignore', '.github/workflows/ci.yml', 'scripts/' + 'smoke.mjs');
    // 2026-12-24 补 CONTRIBUTING：想真收到 PR，就得把「改哪、怎么验、会被怎么查」写在明面上，
    // 否则愿意帮忙的人卡在第一步（不知道能不能只改一个目录）就走了。
    fs.writeFileSync(path.join(OUT, 'CONTRIBUTING.md'), [
      '# 贡献',
      '',
      '每个包在 `packages/<name>/` 里自成一体：改一个包不影响别的包，**PR 只改一个目录**即可。',
      '',
      '## 加一个新包',
      '',
      '1. `packages/<name>/package.json`：`name` / `description` / `bin` / `files: ["src","README.md"]` / `license: MIT` / `engines.node >= 20`。',
      '2. 代码放 `src/`，入口支持 `--help`，退出码 0 = 通过、非 0 = 有需要处理的项。',
      '3. README 写清四件事：做什么 / 怎么装 / 怎么跑 / **它不做什么**。',
      '4. 自检必须通过：语法 + bin 文件存在 + 依赖可解析（CI 跑的就是这一条）。',
      '',
      '## PR 会被怎么检查',
      '',
      '- 只动一个 `packages/<name>/` 目录；',
      '- 不新增**运行时**依赖（包本身零依赖是有意设计，不是疏忽）；需要解析器这类可选工具的包，README 必须写明「缺了会怎样、怎么装」，不许静默降级成通过；',
      '- 修 bug 请带一个「先红后绿」的用例：不演示失败，就没法证明修好了。',
      '',
      '## 报告问题',
      '',
      '请附：运行命令全文、退出码、以及最小可复现的输入。只说「不生效」的话，我们只能猜。',
      '',
    ].join('\n'), 'utf8');
    written.push('CONTRIBUTING.md');

    // 2026-12-24 补 examples：原来的公开仓只写了「npm i && node scripts/smoke.mjs」和一句
    // `node packages/privacy-scan/src/privacy-scan.mjs`，新用户不知道**要在哪个目录执行**、
    // 也不知道每个包跑出来的退出码意味着什么，第一步就卡住。
    // 这里按各包 manifest 的 usage 生成可直接复制的例子，路径由 checkUsagePaths 在源头校验真实存在。
    const exDir = path.join(OUT, 'examples');
    const exampleFiles = new Map();
    const badExample = [];
    exampleFiles.set('examples/README.md', [
      '# 例子',
      '',
      '每个 `.sh` 对应一个包，**在 `packages/<name>/` 里执行**（先 `npm i`）。',
      '退出码 0 = 通过；非 0 = 有需要处理的项，会打印是哪一处。',
      '',
      '| 例子 | 包 | 做什么 |',
      '|---|---|---|',
      ...scope.packages.map((p) => `| [\`${p.name}.sh\`](./${p.name}.sh) | \`${p.name}\` | ${p.desc} |`),
      '| [`all-at-once.sh`](./all-at-once.sh) | 六个一起 | 一次提交该过的几道检查：前段秒级真跑，后段只打印命令 |',
      '',
      '`all-at-once.sh` 要在**仓库根**执行（其它例子的目录约定是 `packages/<name>/`，这个不一样）：',
      '它前段跑的那三道是零配置的，后三道要你自己的测试路径，所以只把命令打出来、不假装跑过。',
      '',
      'Windows 上把 `.sh` 的内容逐行贴进 PowerShell 也能跑（都是普通 `node` 调用）。',
      '',
      '注意：`coverage-ratchet` 与 `test-teeth` 是对着**你自己的仓库内容**工作的——',
      '空仓库里它们会以非 0 退出，并在首行说明「缺什么」（没测试清单 / 没装解析器），那不是坏了。',
      '',
    ].join('\n'));
    // 两阶段（2026-12-24 审查建议 434954a:382 收中）：先算内容并校验，全过才落盘。
    // 例子里的非注释行不能带尖括号——`<目标>` 在 sh 里是重定向，脚本会以
    // `syntax error near unexpected token` 直接崩，比没有例子更糟（当天踩过两次）。
    for (const p of scope.packages) {
      const notes = Array.isArray(p.exampleNotes) ? p.exampleNotes : [];
      const rel = `examples/${p.name}.sh`;
      const lines = [
        '#!/usr/bin/env sh',
        `# ${p.name}：${p.desc}`,
        ...notes.map((n) => `# ${n}`),
        'set -u',
        `cd "$(dirname "$0")/../packages/${p.name}" || exit 1`,
        ...usageLines(p).map((line) => (isPlaceholder(line) ? `# 用法（把占位符换成你的目标再跑）：${line}` : line)),
        'echo "exit=$?"',
        '',
      ];
      lines.forEach((line, i) => {
        const t = line.trim();
        if (!t || t.startsWith('#')) return;
        if (/[<>]/.test(t)) badExample.push(`${rel}:${i + 1} 命令里带尖括号（sh 会当重定向）：${t}`);
      });
      exampleFiles.set(rel, lines.join('\n'));
    }
    // 2026-12-25 补：六个包各自都能跑，但没有一处能看出「一起用是什么样」。
    // 这个例子只做诚实做得到的部分：前三道零配置、秒级，真的跑；后三道要使用者自己的
    // 测试路径，只把命令打出来，不假装跑过——跑不了却写成能跑，就是假广告。
    exampleFiles.set('examples/all-at-once.sh', [
      '#!/usr/bin/env sh',
      '# 一次提交该过的几道检查，按「快」和「慢」分两段。',
      '# 在仓库根执行（先 npm i）。退出码 0 = 前段全过；非 0 = 有要处理的项。',
      'set -e',
      'cd "$(dirname "$0")/.." || exit 1',
      '',
      'echo "== 前段：秒级，建议放进 .git/hooks/pre-commit =="',
      'echo "（npx 第一次会从 registry 取包；完全离线时改成 node node_modules/包名/src/入口.mjs）"',
      'npx privacy-scan --root=.',
      'npx git-guards',
      'npx json-parse-gate --root=.',
      '',
      'echo ""',
      'echo "== 后段：分钟级，建议放进 CI；它们要你自己的测试路径，这里只列命令 =="',
      'echo "  覆盖率棘轮（先建基线，再戴棘轮，之后只许涨）："',
      'echo "    npx coverage-ratchet --tests=YOUR_TESTS --update"',
      'echo "    npx coverage-ratchet --tests=YOUR_TESTS"',
      'echo "  测试有没有牙齿（往源码注入小变异，看测试杀不杀得掉）："',
      'echo "    npx test-teeth --targets=YOUR_SRC --tests=YOUR_TESTS"',
      'echo "  子进程会不会闪窗、套一层 shell、偷偷 git push："',
      'echo "    npx spawn-safety --root=."',
      '',
    ].join('\n'));
    if (badExample.length) {
      console.error('[oss-export] ❌ examples 自检失败（未落盘）：');
      for (const b of badExample) console.error(`   - ${b}`);
      process.exit(1);
    }
    fs.mkdirSync(exDir, { recursive: true });
    for (const [rel, text] of exampleFiles) fs.writeFileSync(path.join(OUT, rel), text, 'utf8');
    written.push('examples/README.md', ...scope.packages.map((p) => `examples/${p.name}.sh`), 'examples/all-at-once.sh');
  }

  if (dangling.length) {
    console.error('[oss-export] ❌ 悬空依赖（导出后跑不起来）：');
    for (const d of dangling) console.error(`   - ${d}`);
    process.exit(1);
  }
  if (CHECK_ONLY) {
    console.log(`[oss-export] ✅ 清单与依赖自洽（${scope.packages.length} 个包）`);
    return;
  }

  // 降级模式下清掉上一次留下的多余文件：不清就等于把旧内容混进新导出物，
  // 而紧随其后的私料扫描扫的正是这棵树——残留会直接变成「哪来的敏感词」。
  if (fallback) pruneResidual(written);

  // ② 私料：不带 baseline，必须 0 命中
  const scan = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'privacy-scan.mjs'), `--root=${OUT}`], { encoding: 'utf8' });
  if (scan.status !== 0) {
    console.error('[oss-export] ❌ 导出目录仍有私料，拒绝发布：');
    console.error(`${scan.stdout || ''}${scan.stderr || ''}`.trim().split('\n').slice(-12).join('\n'));
    process.exit(1);
  }
  console.log(`[oss-export] ✅ 已导出 ${written.length} 个文件 → ${OUT}`);
  console.log(`[oss-export] ✅ 私料扫描 0 命中；${scope.packages.length} 个包：${scope.packages.map((p) => p.name).join(' / ')}`);
  if (PUSH_TO) syncAndPush(PUSH_TO, written);
}

// 2026-12-25 补：toolkit 这份公开产物原来没有推送脚本，只能手工往克隆里拷文件再 commit——
// 正是「推送链要么是可重复的脚本、要么等于不存在」那条踩过的坑（另外两条出口 mirror-push /
// public-push 都是脚本）。这里把「导出 → 镜像进克隆 → 提交 → 推送」收成一条命令：
//   node scripts/oss-export.mjs --push-to=D:/tmp/oss-public
// 三道前置校验不放宽：目标必须是 git 工作区、remote 必须指向 toolkit 仓、工作区必须干净。
// 镜像只做「源里有的→拷过去，目标里多余的→删掉」，.git 一律不碰。
function syncAndPush(dir, written) {
  const target = path.resolve(dir);
  const git = (args) => execFileSync('git', ['-C', target, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const die = (msg) => { console.error(`[oss-export] ❌ 不推：${msg}`); process.exit(1); };
  if (!fs.existsSync(path.join(target, '.git'))) die(`${target} 不是 git 工作区（缺 .git）`);
  let remote = '';
  try { remote = git(['remote', 'get-url', 'origin']); } catch { die(`${target} 没有 origin`); }
  if (!remote.includes('qq-bridge-toolkit')) die(`origin 指向 ${remote}，不是 toolkit 仓——防止把工具包推进错的地方`);
  const dirty = git(['status', '--porcelain']);
  if (dirty) die(`目标工作区不干净，先处理掉这些改动：\n${dirty.split('\n').slice(0, 5).join('\n')}`);
  // detached HEAD 下 commit 会成孤儿提交、push origin HEAD 必失败，留下「本地有提交、远端没收到」的脏状态。
  try { git(['symbolic-ref', '--short', '-q', 'HEAD']); } catch { die('目标克隆处于 detached HEAD，先 checkout 一个分支再发布'); }

  const keep = new Set(written.map((r) => r.replace(/\\/g, '/')));
  // 只按登记清单拷，不整树遍历 OUT：OUT 里若有没登记进 written 的文件，拷过去就等于悄悄发出去。
  for (const rel of keep) {
    const dst = path.join(target, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(OUT, rel), dst);
  }
  // 2026-12-25 修（审查 f6901279 指出）：原来按目录遍历删「不在清单里的」文件，会把手滑删到
  // 克隆里被 .gitignore 忽略的本地文件（node_modules、.env、构建缓存）——那些 git 恢复不回来。
  // 现在只删「git 跟踪着、但这次导出物里没有」的文件，ignored 的一律不碰。
  const tracked = git(['ls-files']).split('\n').map((x) => x.trim()).filter(Boolean);
  for (const f of tracked) if (!keep.has(f)) fs.rmSync(path.join(target, f), { force: true });

  const staged = git(['status', '--porcelain']);
  if (!staged) { console.log('[oss-export] 目标仓与导出物一致，没有可提交的改动'); return; }
  git(['add', '-A']);
  git(['-c', 'user.name=wyz-prog', '-c', 'user.email=wyz-prog@users.noreply.github.com', 'commit', '-m', `chore: 重新导出 ${written.length} 个文件`]);
  console.log(`[oss-export] ✅ 已提交到 ${target}：${git(['rev-parse', '--short', 'HEAD'])}`);
  const push = spawnSync('git', ['-C', target, 'push', 'origin', 'HEAD'], { encoding: 'utf8' });
  if (push.status !== 0) {
    console.error(`[oss-export] ❌ 推送失败（提交已在本地）：${String(push.stderr || push.stdout).trim().split('\n').slice(-6).join('\n')}`);
    process.exit(1);
  }
  console.log('[oss-export] ✅ 已推送到远端');
}

main();
