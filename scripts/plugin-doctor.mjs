// plugin-doctor.mjs —— 插件体检（2026-12-19 建）。
//
// 为什么要这个：DSH 对「某个插件 import 失败」只打一行 warn 就继续启动，
// 于是包看着装好了、日志没红字、工具却根本不存在（她的 her-desktop 就这样死了好几天）。
// 不能指望 loader 变严格，只能把「静默失败」变成「每次都摆在眼前的失败」。
//
// 查两类事：
//   ① 静态依赖解析：插件 lib/*.js 里真正的 import 语句，按 Node 规则解一遍；
//   ② 上一次启动的真实抱怨：boot-console.log 里的 failed to import / did not activate。
//
// 不算问题的三类（DSH 运行时注入 / 浏览器端 / 历史快照）在这里显式排除，免得报告被噪音淹掉：
//   - 宿主注入包：@deepseek-ai/*、cordis、schemastery（由 app.asar 内部提供，磁盘上没有）
//   - 前端 bundle：client/ 与 *-client*.js（react 等在渲染进程里解析）
//   - versions/、docs/、*.legacy.js（旧快照，不参与加载）
//
// 用法：node scripts/plugin-doctor.mjs [--json]
//   退出码 0 = 干净；1 = 有问题；2 = 参数错。
import fs from 'node:fs';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOTS = [
  '/srv/\agent-data\\.dsh\\plugins',
  '/srv/\agent-data\\.dsh\\profiles\\desktop\\local-plugins',
];
const PROFILE_MODULES = '/srv/\agent-data\\.dsh\\profiles\\desktop\\node_modules';
const BOOT_CONSOLE = path.join(process.env.USERPROFILE || '/home/user', '.dsh', 'logs', 'boot-console.log');
const REPORT = '/srv/\qq-bridge\\state\\plugin-doctor.json';

const HOST_PROVIDED = [/^@deepseek-ai\//, /^cordis$/, /^schemastery$/, /^cosmokit$/];

function hostProvided(spec) {
  return HOST_PROVIDED.some(pattern => pattern.test(spec));
}

function walk(dir, out = [], depth = 0) {
  if (depth > 3) return out;
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const item of items) {
    if (['node_modules', 'versions', 'docs', '.git'].includes(item.name) || item.name.startsWith('.')) continue;
    const full = path.join(dir, item.name);
    if (item.isDirectory()) { walk(full, out, depth + 1); continue; }
    if (!/\.(m?js|cjs)$/.test(item.name)) continue;
    if (/\.legacy\.js$/.test(item.name) || /-client[.\-]/.test(item.name)) continue;
    out.push(full);
  }
  return out;
}

/** 只认真正的 import/export 语句与动态 import()，不认注释和普通字符串里的 from。 */
function specsOf(code) {
  const found = [];
  const lines = code.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    const staticMatch = /^(?:import|export)\b[^'"`]*?\bfrom\s*['"]([^'"]+)['"]/.exec(trimmed)
      ?? /^import\s*['"]([^'"]+)['"]/.exec(trimmed);
    if (staticMatch) found.push({ spec: staticMatch[1], line: i + 1 });
    const dynamic = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/.exec(trimmed);
    if (dynamic) found.push({ spec: dynamic[1], line: i + 1 });
  }
  return found;
}

function exists(candidate) {
  try { return fs.statSync(candidate).isFile(); } catch { return false; }
}

function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  return [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, path.join(base, 'index.js'), path.join(base, 'index.mjs')].some(exists);
}

function resolveBare(fromFile, spec) {
  let dir = path.dirname(fromFile);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'node_modules', spec))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return fs.existsSync(path.join(PROFILE_MODULES, spec));
}

function scanPlugin(dir, root) {
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return null; }
  const files = walk(dir);
  const broken = [];
  for (const file of files) {
    let code = '';
    try { code = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const { spec, line } of specsOf(code)) {
      if (!spec) continue;
      if (spec.startsWith('file://')) {
        let p;
        try { p = fileURLToPath(spec); } catch { continue; }
        if (!exists(p)) broken.push({ file: path.relative(dir, file), line, spec, why: 'file:// 指向的文件不存在' });
        continue;
      }
      if (spec.startsWith('node:') || module.isBuiltin?.(spec) || hostProvided(spec)) continue;
      const ok = spec.startsWith('.') || spec.startsWith('/')
        ? resolveRelative(file, spec)
        : resolveBare(file, spec);
      if (!ok) broken.push({ file: path.relative(dir, file), line, spec, why: '磁盘上解析不到' });
    }
  }
  return { name: manifest.name || path.basename(dir), root, dir, files: files.length, broken };
}

function lastBootComplaints() {
  let text = '';
  try { text = fs.readFileSync(BOOT_CONSOLE, 'utf8'); } catch { return []; }
  const lines = text.trim().split(/\r?\n/);
  const last = lines.length - 1;
  let start = last;
  for (let i = last; i >= 0; i--) {
    if (/did not activate/.test(lines[i])) { start = Math.max(0, i - 40); break; }
    if (last - i > 400) { start = i; break; }
  }
  return lines.slice(start).filter(line => /failed to import|did not activate/.test(line)).map(line => line.trim());
}

const json = process.argv.includes('--json');
// 备份副本不算插件：local-plugins 里躺着 8 个 dsh-qq-internal-bridge.bak-*，
// 不排掉就会报一堆「老快照缺文件」的假红（2026-12-19 实测 12 条假红全是这个）。
const isBackup = name => /\.(bak|trash|old|backup)/i.test(name) || /-bak-|备份/.test(name);
const results = [];
for (const root of ROOTS) {
  let items = [];
  try { items = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
  for (const item of items) {
    if (!item.isDirectory() || isBackup(item.name)) continue;
    const scanned = scanPlugin(path.join(root, item.name), root);
    if (scanned) results.push(scanned);
  }
}

const complaints = lastBootComplaints();
// 真正会被加载的包（profile package.json 的 dsh.profile.bundles）才算「活着」；
// 老副本/没登记的包缺依赖只会让人误判，标出来就好。
let bundles = [];
try {
  const profile = JSON.parse(fs.readFileSync('/srv/\agent-data\\.dsh\\profiles\\desktop\\package.json', 'utf8'));
  const list = profile?.dsh?.profile?.bundles ?? profile?.dsh?.bundles ?? [];
  bundles = Array.isArray(list) ? list.map(item => (typeof item === 'string' ? item : item?.name)).filter(Boolean) : [];
} catch { /* 读不到就当都算活的 */ }
const isLive = name => !bundles.length || bundles.includes(name);
const broken = results.flatMap(r => r.broken.map(b => ({ plugin: r.name, root: r.root, live: isLive(r.name), ...b })));
const report = {
  at: new Date().toISOString(),
  plugins: results.map(({ name, root, files, broken: b }) => ({ name, root, files, broken: b.length })),
  broken,
  lastBoot: complaints,
};

try {
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
} catch { /* 报告写不下去不影响结论 */ }

if (json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`[doctor] 扫了 ${results.length} 个插件 / ${results.reduce((n, r) => n + r.files, 0)} 个文件（宿主注入包、前端 bundle、历史快照已排除）`);
  for (const b of broken) console.log(`[doctor] 解析不到：${b.plugin}${b.live ? '' : '（未在 bundles 里，不影响启动）'} ${b.file}:${b.line} → ${b.spec}（${b.why}）`);
  for (const line of complaints) console.log(`[doctor] 上次启动：${line}`);
  const liveBroken = broken.filter(b => b.live).length;
  if (!broken.length && !complaints.length) console.log('[doctor] 干净：依赖全解析得到，上次启动没有掉件');
  else console.log(`[doctor] ⚠️ 活的插件里 ${liveBroken} 处依赖解析失败 / 上次启动 ${complaints.length} 条抱怨`);
}
process.exit(broken.filter(b => b.live).length || complaints.length ? 1 : 0);
