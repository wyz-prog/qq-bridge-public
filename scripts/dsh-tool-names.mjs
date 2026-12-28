// DSH 工具名抽取：**唯一实现**，供
//   · `scripts/scan-dsh-tool-names.mjs`（人工/升级时对账，打印清单）
//   · `scripts/test-preset-local-tools.mjs`（登记期断言，防拼错假名）
// 共同使用。
//
// 为什么要抽成模块：这两处过去各有一份实现，而测试那份是**模糊**的
// （`\bname:\s*['"]x['"]` 全文件乱扫 + 只认少数包名前缀 + 只读包根目录的
// cordis.patch.yml）。结果 0.2.0 对账时把 10 个**真实存在**的工具名误判成
// 「假名」——`dsh-mcp-resources` 与 `dsh-experimental-tool-agent-team` 不匹配它
// 的包名白名单，`subagent_codex` 写在 `dsh-web-app/presets/*.patch.yml` 而不是
// 包根。误判方向是危险的：它会逼人把真名字从守卫名单里删掉。
//
// 抽取规则（都要求**就近锚定**，不把 `systemPrompt.section({ name: 'tool:read' })`
// 这类非工具名当工具）：
//   ① `.register(defineTool({ … name: "X" … }))` —— DSH 所有工具包的注册形状
//   ② `toolName: "X"` / `toolName: z.string().default("X")` —— 配置化工具名
//      （dsh-tool-subagent 的 subagent / subagent_fork 就是这样声明的）
//   ③ YAML patch 里的 `toolName: X` 行（任意层级 *.patch.yml，含 presets/ 子目录）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dshModulesDir } from './dsh-modules.mjs';
import { findDshAsar, openAsar, readAsarText, closeAsar } from './dsh-asar.mjs';

/** 名字形态：小写字母开头，允许下划线与连字符，长度合理。 */
export const TOOL_NAME_RE = /^[a-z][a-z0-9_-]{1,40}$/;

/** DSH 自带包所在目录（`<node_modules>/@deepseek-ai`）。 */
export function dshPackagesDir() {
  return process.env.DSH_TOOL_PACKAGES || path.join(dshModulesDir(), '@deepseek-ai');
}

/** 用户安装的第三方插件目录（也会注册工具：plugin-guard / 超级注入器等）。 */
export function dshPluginDirs() {
  const home = process.env.DSH_HOME
    || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, '.dsh') : null);
  return [home ? path.join(home, 'plugins') : null].filter((p) => p && fs.existsSync(p));
}

function walkFiles(dir, out = [], depth = 0, maxDepth = 5) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < maxDepth) walkFiles(full, out, depth + 1, maxDepth); }
    else out.push(full);
  }
  return out;
}

/** 从一个 JS/TS 源文件里抽取工具名。 */
function extractFromSource(text, source, add) {
  for (const m of text.matchAll(/\.register\(\s*defineTool\(\{[\s\S]{0,400}?\bname:\s*["']([^"']+)["']/g)) {
    add(m[1], source);
  }
  for (const m of text.matchAll(/\btoolName:\s*["']([^"']+)["']/g)) add(m[1], source);
  for (const m of text.matchAll(/\btoolName:\s*[^;\n]*?\.default\(\s*["']([^"']+)["']/g)) add(m[1], source);
  // 独立的一次性工具文件（defineTool 不挂在 .register( 上时的兜底）
  for (const m of text.matchAll(/defineTool\(\{[\s\S]{0,200}?\bname:\s*["']([^"']+)["']/g)) {
    add(m[1], source);
  }
}

/** 从 YAML patch 里抽取配置化的工具名。 */
function extractFromPatch(text, source, add) {
  for (const m of text.matchAll(/^\s*(?:-\s*)?toolName:\s*([^\s#]+)\s*$/gm)) {
    add(m[1].replace(/^['"]|['"]$/g, ''), source);
  }
}

/**
 * 抽取已安装 DSH（及其插件）里出现的全部工具名。
 *
 * @param options.packagesDir - `@deepseek-ai` 目录；缺省按 {@link dshPackagesDir} 解析。
 * @param options.pluginDirs - 第三方插件目录列表；缺省按 {@link dshPluginDirs} 解析。
 * @param options.asarPath - 桌面版 app.asar 路径；缺省自动定位（env `DSH_ASAR` 可覆盖），
 *   传 `null` 关闭 asar 源。
 * @returns `{ names: Map<name, Set<source>>, packages: string[] }`。
 *          `packages` 是实际扫过的包/插件名，便于诊断「一个都没扫到」。
 */
// asar 抽取结果缓存（按「路径 + mtime」失效）：一次扫描 1187 个文件约 0.4~1.5s，
// 而 test-preset-local-tools 一次运行里会调 2~3 次（每个 preset 各一次 + 一次总表），
// 不缓存会把单测拖到 5s 以上、并发体检时更容易撞 30s 硬超时。
const _asarCache = new Map();

function collectFromAsar(asarPath, add) {
  let stamp = '';
  try { stamp = String(fs.statSync(asarPath).mtimeMs); } catch { return false; }
  const cached = _asarCache.get(asarPath);
  if (cached && cached.stamp === stamp) {
    for (const [name, sources] of cached.names) for (const s of sources) add(name, s);
    return true;
  }
  const idx = openAsar(asarPath);
  if (!idx) return false;
  const local = new Map();
  const addLocal = (name, source) => {
    if (!TOOL_NAME_RE.test(name)) return;
    if (!local.has(name)) local.set(name, new Set());
    local.get(name).add(source);
    add(name, source);
  };
  try {
    const targets = idx.files.filter((f) => /^\/dsh\/node_modules\/@deepseek-ai\/[^/]+\/.*\.(js|mjs|cjs|d\.ts|patch\.ya?ml)$/.test(f.path));
    for (const f of targets) {
      const text = readAsarText(idx, f);
      if (!text) continue;
      const pkg = (/@deepseek-ai\/([^/]+)\//.exec(f.path) || [])[1] || 'asar';
      const source = `asar:${pkg}`;
      if (/\.patch\.ya?ml$/.test(f.path)) extractFromPatch(text, source, addLocal);
      else extractFromSource(text, source, addLocal);
    }
  } finally { closeAsar(idx); }
  _asarCache.set(asarPath, { stamp, names: local });
  return true;
}

export function collectDshToolNames({ packagesDir, pluginDirs, asarPath } = {}) {
  const names = new Map();
  const packages = [];
  const add = (name, source) => {
    if (!TOOL_NAME_RE.test(name)) return;
    if (!names.has(name)) names.set(name, new Set());
    names.get(name).add(source);
  };

  const roots = [];
  const pkgRoot = packagesDir ?? dshPackagesDir();
  if (fs.existsSync(pkgRoot)) roots.push({ dir: pkgRoot, filter: /^dsh-/ });
  for (const dir of pluginDirs ?? dshPluginDirs()) {
    // 用户的插件目录里全是插件包（含 .bak-* 备份，也一起扫：备份里的旧名字
    // 仍然说明这个名字曾经真实存在）。
    roots.push({ dir, filter: null });
  }

  for (const { dir, filter } of roots) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (filter && !filter.test(e.name)) continue;
      const pkgDir = path.join(dir, e.name);
      packages.push(e.name);
      for (const f of walkFiles(pkgDir)) {
        let text = '';
        try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
        if (/\.(js|mjs|cjs)$/.test(f) || f.endsWith('.d.ts')) extractFromSource(text, e.name, add);
        else if (/\.patch\.ya?ml$/.test(f)) extractFromPatch(text, e.name, add);
      }
    }
  }
  // ── 桌面版 asar 源（2026-12-16）──
  // DSH 0.3 把内置包全打进 `<安装目录>/resources/app.asar`，profiles 的 `@deepseek-ai`
  // 只剩 21 个零碎小包（实测只能抽到 20 个工具名），于是守卫名单里的真名字会被判成假名。
  // 这里补上 asar 源：按 header 索引读 dsh-* 的 js / patch.yml，不解包整包。
  // 读不到 asar 时静默跳过 —— CLI/无桌面版安装本来就没有 asar，这不是红。
  if (asarPath !== null) {
    const target = asarPath ?? findDshAsar();
    if (target && collectFromAsar(target, add)) packages.push('asar:@deepseek-ai');
  }

  return { names, packages };
}

/** 便利包装：只要名字集合。 */
export function dshToolNameSet(options) {
  return new Set(collectDshToolNames(options).names.keys());
}

/**
 * 「危险语义」判定：与本地执行 / 文件 / 进程 / 派生 agent / 宿主运行期相关的名字。
 * 守卫**必须**覆盖它们。纯模型侧无害工具由 {@link SAFE_MODEL_TOOLS} 显式排除。
 *
 * 这是**发现用**的启发式（宁可多报，人工再判），不是安全边界本身；
 * 边界是守卫的 restrict 名单 + 执行期白名单。
 */
export const DANGER_TOOL_RE = /(pwsh|bash|shell|exec|spawn|process|terminal|pty|read|write|edit|file|fs_|glob|grep|patch|str_replace|subagent|agent_|teammate|workflow|ralph|job|skill|present|goal|plan|todo|memory|snapshot|rollback|incident|plugin|cordis|dsh_|dev_|import|install|reload|inject|stage|config|workspace|session|export|office|slash|command|schedule|voice|speech|team|mcp_resource)/;

/** 明确无害、允许出现在仿真会话 schema 里的模型侧工具。 */
export const SAFE_MODEL_TOOLS = new Set(['ask_user_question', 'todo_write']);

/**
 * 桥接后端（`src/mcp/**`）注册工具名收集——与 DSH 包/插件集合是**两个独立口径**。
 *
 * 为什么分开：
 *   · {@link collectDshToolNames} 抽的是 DSH 自带包/第三方插件里的工具，供 preset
 *     守卫 restrict 名单对账（防拼错假名、防漏隐藏）；
 *   · 本函数抽的是桥接自己挂给会话的 MCP 工具（`server.tool('name', ...)`），
 *     供「文案/提示词引用 ↔ 后端真注册」对账，**不混进** ACTIVE_TOOL_INDEX。
 * 混进同一集合会把「后端实现层冗余工具」当成「会话可见现役工具」，污染守卫口径。
 *
 * 注册形状（2026-12-22 实测 131 个调用全是下一行首参，正则兼容同行/跨行）：
 *   `server.tool(\n  'memory_query',\n  '说明',\n  { schema },\n  async handler { ... })`
 *
 * @param options.repoRoot 仓库根；缺省按本脚本所在 `scripts/` 的上一级解析。
 * @returns `{ names: Map<name, Set<sourceFile>>, files: string[] }`。
 */
export function collectBridgeBackendToolNames({ repoRoot } = {}) {
  const root = repoRoot ?? fileURLToPath(new URL('..', import.meta.url));
  const mcpDir = path.join(root, 'src', 'mcp');
  const names = new Map();
  const files = [];
  const add = (name, source) => {
    if (!TOOL_NAME_RE.test(name)) return;
    if (!names.has(name)) names.set(name, new Set());
    names.get(name).add(source);
  };

  const WALK_MAX = 6;
  const walk = (dir, depth = 0) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < WALK_MAX) walk(full, depth + 1); }
      else if (/\.(js|mjs)$/.test(e.name)) files.push(full);
    }
  };
  if (fs.existsSync(mcpDir)) walk(mcpDir);

  // `.tool(` 后 0~60 字符内首个引号串为工具名；兼容首参同行与下一行两种写法。
  const TOOL_CALL_RE = /\.tool\(\s*(?:['"]([^'"]+)['"]|[\s\S]{0,60}?['"]([^'"]+)['"])/g;
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const source = path.relative(root, f);
    for (const m of text.matchAll(TOOL_CALL_RE)) add(m[1] || m[2], source);
  }
  return { names, files };
}
