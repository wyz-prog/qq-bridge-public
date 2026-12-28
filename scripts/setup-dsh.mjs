#!/usr/bin/env node
// setup-dsh.mjs — 在目标设备上安装 qq-bridge 的 DSH 端配置
//
// 功能：
//   1. 安装两套 agent preset：qq-chat、qq-chat-v2
//      （DSH 0.1.7 机制：作为 qq-agent-presets bundle 的 patch 层插入
//        @deepseek-ai/dsh-agent-preset 行；~/.dsh/.agent-presets/ 目录已不再被读取）
//   2. 在 DSH profile 的 cordis.patch.yml 中挂载三个 MCP server：
//      mcp-snowluma / mcp-web-search-safe / mcp-qq-diary
//      （mcp-snowluma-host 已于 2026-11-02 裁掉：只暴露只读 snowluma_status，零调用）
//   3. 在 profile package.json 中注册两个 bundle：qq-mode-console、qq-agent-presets
//
// 用法：
//   node scripts/setup-dsh.mjs [profile]
//
// 默认 profile 为 web；可用环境变量 DSH_HOME 指定 DSH 根目录。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';
// 2026-11-24：读写 patch 都必须带 `!!js` schema —— 否则 load 抛 unknown tag；
// 更危险的是 dump 会把 `disabled: !!js <表达式>` 降级成普通 mapping {__jsExpr: ...}，
// 语义静默改变。dump 用 dumpCordisYaml 才能保持 `!!js` 原样。
import { loadCordisYaml, dumpCordisYaml } from './lib/cordis-yaml.mjs';
import { BUNDLE_DIR, PRESETS, buildPatches, patchFileFor, syncBundlePatchList } from './build-agent-preset-patches.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const PROFILE = process.argv[2] || 'web';

// A profile is a directory name, never a path (same boundary as DSH itself).
if (PROFILE === '.' || PROFILE === '..' || PROFILE === 'node_modules'
    || /[\\/\x00-\x1f<>:"|?*]/.test(PROFILE) || /[. ]$/.test(PROFILE)) {
  fatal(`invalid profile name: ${JSON.stringify(PROFILE)}`);
}

function log(msg) {
  console.log(`[setup-dsh] ${msg}`);
}

function fatal(msg) {
  console.error(`[setup-dsh] ERROR: ${msg}`);
  process.exit(1);
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

/**
 * 备份一个即将被覆盖的文件。
 *
 * 为什么不用 `flag: 'wx'`（写一次就永不更新）：那样第一次安装会留下一个备份，
 * 之后每次 setup 都静默跳过 —— 用户后来手工改过的内容再被覆盖时，桌上那份备份
 * 早已过期，等于「有备份但救不回来」。改为每次覆盖前打时间戳快照，只保留最近 N 份。
 */
function backupBeforeOverwrite(file, keep = 5) {
  if (!fs.existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = `${file}.bak-${stamp}`;
  try {
    fs.copyFileSync(file, dest);
  } catch (error) {
    log(`⚠️ 备份失败（${file}）：${error?.message ?? error}；继续但请自行确认原内容`);
    return null;
  }
  try {
    const dir = path.dirname(file);
    const prefix = `${path.basename(file)}.bak-`;
    const snaps = fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).sort();
    // 时间戳升序 ⇒ 前面的是最旧的，只保留最后 keep 份
    for (const f of snaps.slice(0, Math.max(0, snaps.length - keep))) {
      fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch {}
  return dest;
}

// ── agent preset：DSH 0.1.7 机制 ─────────────────────────────────────────────
//
// 0.1.5：preset 是 ~/.dsh/.agent-presets/<preset>/ 下的目录，DSH 启动时扫目录装载。
// 0.1.7：注册表既不扫目录也不接受 preset 路径；preset 是一条普通 loader 行
//        （@deepseek-ai/dsh-agent-preset，config.plugins 内联子行列表），
//        由 bundle 的 patch 文件插入。因此这里做两件事：
//          ① 把 qq-agent-presets bundle 注册进 profile（link: 依赖 + bundles + junction）；
//          ② 从仓库权威源（dsh/agent-presets/<preset>/）重新生成 patch 文件。
//        旧目录不再写入、也不删除（见 reportLegacyPresetDir）。
const BUNDLE_NAMES = ['qq-mode-console', 'qq-agent-presets'];

/** 从仓库源重新生成 bundle 里的 patch 文件（人格正文/工具面改了就必须重跑）。 */
function regeneratePresetPatches() {
  const results = buildPatches({ log: () => {} });
  for (const { file, changed } of results) {
    log(`preset patch ${changed ? '已生成' : '已是最新'}: ${path.relative(REPO_ROOT, file)}`);
  }
  for (const name of PRESETS) {
    const file = patchFileFor(name);
    if (!fs.existsSync(file)) fatal(`preset patch 未生成：${file}`);
  }
  // 2026-12-12：产物生成了不等于 DSH 会加载 —— 还得登记进 bundle 的 dsh.bundle.patch。
  // qq-chat-v2-group 就在这里漏过一次（文件在、白名单在，DSH 根本没装）。
  const synced = syncBundlePatchList({ log: () => {} });
  if (synced.note === 'manifest-invalid-json' || synced.note === 'manifest-no-patch-list') {
    fatal(`bundle 清单无法同步（${synced.note}）：${synced.file}`);
  }
  if (synced.missing.length > 0) {
    log(`bundle 清单${synced.written ? '已补' : '缺'} ${synced.missing.length} 项：${synced.missing.join(', ')}`);
  }
}

/**
 * 旧机制的安装目录：0.1.7 起 DSH 完全不再读它。
 *
 * 这里**只报告、不删除**——里面可能是用户手改过的人设（仓库源文件救不回来）。
 * 顺带对比仓库源：一致说明没丢东西，不一致说明用户改的那份已不再生效，需要人工合并。
 */
function reportLegacyPresetDir() {
  const legacy = path.join(DSH_HOME, '.agent-presets');
  if (!fs.existsSync(legacy)) return;
  log(`注意：${legacy} 是 DSH 0.1.5 的 preset 安装目录，0.1.7 起不再被读取（保留未删，可自行备份后清理）`);
  for (const name of PRESETS) {
    const installed = path.join(legacy, name, 'agent.cordis.yml');
    if (!fs.existsSync(installed)) continue;
    const source = path.join(REPO_ROOT, 'dsh', 'agent-presets', name, 'agent.cordis.yml');
    const same = fs.existsSync(source) && fs.readFileSync(installed, 'utf8') === fs.readFileSync(source, 'utf8');
    log(same
      ? `  · ${name}：旧目录副本与仓库源一致（无内容丢失）`
      : `  ⚠️ ${name}：旧目录副本与仓库源**不一致**——那份手改内容不会再生效，请人工合并到 dsh/agent-presets/${name}/agent.cordis.yml`);
  }
}

function yamlSingleQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// 已退役的 MCP 工具名（真源：dsh/mcp-retired.json）。mcp-snowluma-safe.js 在注册处按这份
// 名单 `return undefined`，只掐「注册进工具表」这一层，HTTP 路由与 handler 一字不动 ——
// 所以退役只是「不让她看见」，随时删名字再重启就回来了。
// 为什么放 dsh/ 不放 config/：config/ 整个目录在 .gitignore 里（运行态配置），放那儿等于真源不入库。
function readRetiredList() {
  const file = path.join(REPO_ROOT, 'dsh', 'mcp-retired.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const arr = Array.isArray(raw) ? raw : (raw.retired || []);
    return arr.map((s) => String(s).trim()).filter(Boolean).join(',');
  } catch (e) {
    // 文件不在 / 坏掉：不退役任何工具。宁可多出工具，也不要因为读不到名单就把功能悄悄关掉。
    if (fs.existsSync(file)) log(`⚠️ 读 ${file} 失败，本次不写退役名单：${e.message}`);
    return '';
  }
}

// 由桥接托管的 MCP 条目 id：脚本对这些 id 拥有所有权，可安全地按 id 增删。
// mcp-qq-diary 为本地扩展（2026-10-24，老大要求的长期记事本），同样按 id 管理。
const MANAGED_MCP_IDS = ['mcp-snowluma', 'mcp-web-search-safe', 'mcp-qq-diary'];

// 2026-12-03 补：已退役、但**曾经由本脚本写过**的 MCP 条目 id。
// mcp-snowluma-host 于 2026-11-02 裁掉（只暴露只读 snowluma_status，与 mcp-snowluma 的 qq_* 重叠、
// 历史调用数 0），但老 profile 里那条条目还在，args 指着早就没了的旧路径 ——
// setup-dsh 只按 MANAGED_MCP_IDS 清理，退役 id 不在其中，于是**旧路径永远留着**：
//   DSH 启动时会去 spawn 一个不存在的脚本，报错只进 ctx.logger（GUI 下看不见），
//   表现是「MCP 工具列表里少东西」但配置看着完全正常。
// 这些 id 是我们自己写的、按 id 删是安全的；只认这三个精确 id，不碰用户自己的条目。
const RETIRED_MCP_IDS = ['mcp-snowluma-host'];

// DSH 桌面版把 @deepseek-ai/dsh-mcp-client 打在 resources/app.asar 里，profile 目录下并没有这个包。
// cordis 的 patch 条目 name 一律从 profile 的 baseUrl 解析，裸包名会 MODULE_NOT_FOUND，
// 而加载器只把错误写进 ctx.logger（GUI 下看不见），最终表现是「配置看着完全正常，但 MCP 进程一个都不起」。
// 用 file:// 绝对 URL 直指 asar 内入口，它的依赖也在同一份 asar 里解析，不会产生第二份 cordis 实例。
const DSH_ASAR = process.env.DSH_ASAR || '/srv/\DSH-Desktop\\resources\\app.asar';

function mcpClientName() {
  if (!fs.existsSync(DSH_ASAR)) return '@deepseek-ai/dsh-mcp-client';
  const entry = path.join(DSH_ASAR, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js');
  return 'file:///' + entry.replace(/\\/g, '/');
}

export function mcpEntries() {
  const node = process.execPath;
  const servers = {
    // 2026-11-02 教训：mcp-snowluma 是**小吉发消息的唯一通道**（工具全名 mcp__snowluma__qq_send_message），
    // 曾被误判为「与桥接重复」而裁掉，结果她所有发送都变成 unknown tool。
    // 只要她还要在 QQ 里说话，这一条就不能删。
    // mcp-snowluma-host 已在同日裁掉：它只暴露一个只读的 snowluma_status（透传 get_login_info），
    // 与 mcp-snowluma 的 qq_* 工具有信息重叠，且历史调用数为 0。要探活直接看桥接 /healthz。
    // 2026-12-26：50 个工具全部退役、改由 DSH 内部插件 her-qq-tools 提供之后，这个 MCP 进程
    // 已经一个工具都不注册（stderr 自述「已退役 50 个」），再 spawn 只剩空壳：白占内存，
    // 而且零工具时 MCP SDK 连 tools capability 都不通告，宿主发 tools/list 会收到 -32601。
    // 插件的 handler 走的是桥接自己的 3000 端口（agentApiBase），不依赖这个 stdio 进程，所以停它不影响功能。
    // 回滚某工具要两处：① 把这里与 profile 里的 disabled 改回 false；② 从 dsh/mcp-retired.json 删名字。
    'mcp-snowluma': { serverName: 'snowluma', script: path.join(REPO_ROOT, 'src', 'mcp/mcp-snowluma-safe.js'), toolCallTimeoutMs: 725000, disabled: true, env: { QQ_MCP_RETIRED: readRetiredList() } },
    // 2026-12-14 起改由 lazy-hub 门面按需拉起（工具名不变，走 hub_call）；本条目 disabled 防止两边重复起进程。
    // 重跑本脚本必须把 disabled 写回，否则退役 MCP 会被复活常驻白吃内存。
    'mcp-web-search-safe': { serverName: 'web-search-safe', script: path.join(REPO_ROOT, 'src', 'mcp/mcp-web-search-safe.js'), disabled: true },
    // 2026-12-14：qq-diary 近 5 天 0 次调用，改 lazy-hub 按需拉起；disabled 防双进程。
    'mcp-qq-diary': { serverName: 'qq-diary', script: path.join(REPO_ROOT, 'src', 'mcp/mcp-qq-diary.js'), disabled: true },
  };
  let out = '# === qq-bridge MCP BEGIN ===\n';
  out += '# 由 scripts/setup-dsh.mjs 维护；这段区块会被整体替换，请勿手工编辑内部条目。\n';
  for (const [id, s] of Object.entries(servers)) {
    out += `- insert:\n`;
    out += `    - id: ${id}\n`;
    if (s.disabled) out += `      disabled: true\n`;
    out += `      name: ${yamlSingleQuote(mcpClientName())}\n`;
    out += `      config:\n`;
    out += `        serverName: ${s.serverName}\n`;
    out += `        transport: stdio\n`;
    out += `        command: ${yamlSingleQuote(node)}\n`;
    out += `        args:\n`;
    out += `          - ${yamlSingleQuote(s.script)}\n`;
    // qq_wait_for_messages 最长可等 10 分钟；DSH 默认 60s 会提前掐断工具调用。
    if (s.toolCallTimeoutMs) out += `        toolCallTimeoutMs: ${s.toolCallTimeoutMs}\n`;
    // 退役名单必须由这里生成（2026-12-26）：早先它是手工写进 profile 的 env，
    // 而本函数会把整段 mcp-snowluma 条目整体替换掉 —— 重跑一次 setup，50 个已退役的
    // 旧工具就全回来常驻（工具面翻倍、每轮多背约 10K token），而且没有任何报错提示。
    // 真源在 dsh/mcp-retired.json，本脚本只负责把它渲染成 env。
    const envLines = s.env && Object.keys(s.env).length
      ? Object.entries(s.env).filter(([, v]) => v !== '' && v != null)
        .map(([k, v]) => `          ${k}: ${yamlSingleQuote(v)}\n`).join('')
      : '';
    if (envLines) out += `        env:\n${envLines}`;
  }
  out += '# === qq-bridge MCP END ===\n';
  return out;
}

function prepareCordisPatch() {
  const profileDir = path.join(DSH_HOME, 'profiles', PROFILE);
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const original = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
  const lines = original.replace(/^\uFEFF/, '').split(/\r?\n/);
  // Repair only the historical invalid *root* [] followed by block operations.
  // A nested [] or a line inside a literal scalar is user data and must survive.
  const first = lines.findIndex((line) => line.trim() && !line.trimStart().startsWith('#'));
  if (first >= 0 && lines[first].trim() === '[]'
      && lines.slice(first + 1).some((line) => /^-\s/.test(line))) {
    lines.splice(first, 1);
  }
  let doc;
  try { doc = loadCordisYaml(lines.join('\n')) ?? []; }
  catch (error) { fatal(`failed to parse ${patchFile}; file unchanged: ${error.message}`); }
  if (!Array.isArray(doc)) fatal(`${patchFile} must contain a YAML array; file unchanged`);
  let removed = 0;
  const kept = [];
  for (const operation of doc) {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
      fatal(`invalid patch operation in ${patchFile}; file unchanged`);
    }
    if (!Object.hasOwn(operation, 'insert')) { kept.push(operation); continue; }
    if (!Array.isArray(operation.insert)) fatal(`insert must be an array in ${patchFile}; file unchanged`);
    const entries = operation.insert.filter((entry) => {
      if (!MANAGED_MCP_IDS.includes(entry?.id) && !RETIRED_MCP_IDS.includes(entry?.id)) return true;
      removed++;
      return false;
    });
    // Retain shared insert parents and their selectors/other operation fields.
    if (entries.length || Object.keys(operation).length > 1) kept.push({ ...operation, insert: entries });
  }
  const text = (kept.length ? `${dumpCordisYaml(kept, { lineWidth: -1, noRefs: true })}\n` : '') + mcpEntries();
  return { patchFile, original, text, removed };
}

function patchCordis({ patchFile, original, text, removed }) {
  ensureDir(path.dirname(patchFile));
  // Parsing/serialization normalizes formatting; keep the original text (including comments).
  if (original && original !== text) {
    backupBeforeOverwrite(patchFile);
  }
  const temporary = `${patchFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, text, 'utf8');
    fs.renameSync(temporary, patchFile);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  log(`cordis.patch.yml: MCP 条目已同步（清理旧条目 ${removed} 条，写入 ${MANAGED_MCP_IDS.length} 条）`);
}

/**
 * 建一个指向本仓库的目录链接（Windows 用 junction，免管理员权限）。
 *
 * 链接已存在时校验指向：指向本仓库 ⇒ 跳过（幂等）；指向别处/悬空 ⇒ 重建。
 * 指向别处说明用户手工挪过文件，这里按"重装"处理并明确打印。
 */
function ensureDirLink(linkPath, targetDir, label) {
  if (!fs.existsSync(targetDir)) fatal(`${label} 源目录不存在: ${targetDir}`);
  ensureDir(path.dirname(linkPath));

  let existing = null;
  try {
    existing = fs.lstatSync(linkPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') fatal(`failed to inspect ${label}: ${error?.message ?? error}`);
  }

  if (existing) {
    if (!existing.isSymbolicLink()) {
      fatal(`${label} 已存在且不是符号链接/junction: ${linkPath}。请先手工移走或删除，然后重跑。`);
    }
    let sameTarget = false;
    try {
      const target = fs.realpathSync(linkPath);
      const expected = fs.realpathSync(targetDir);
      sameTarget = process.platform === 'win32'
        ? String(target).toLowerCase() === String(expected).toLowerCase()
        : String(target) === String(expected);
    } catch {}
    if (sameTarget) {
      log(`${label} 已存在且指向本仓库: ${linkPath}`);
      return linkPath;
    }
    log(`${label} 存在但指向别处/失效，重建: ${linkPath}`);
    fs.rmSync(linkPath, { recursive: true, force: true });
  }

  try {
    if (process.platform === 'win32') {
      fs.symlinkSync(targetDir, linkPath, 'junction');
    } else {
      fs.symlinkSync(targetDir, linkPath, 'dir');
    }
    log(`${label} 已创建: ${linkPath}`);
  } catch (e) {
    fatal(`failed to create ${label}: ${e.message}`);
  }
  return linkPath;
}

/**
 * 把仓库里的 bundle 包接进 profile。
 *
 * 两层链接，与 `dsh plugin install`（pnpm）物化出的形态一致：
 *   ~/.dsh/plugins/<name>  → 仓库目录（人工可读的"安装位"）
 *   <profile>/node_modules/<name> → ~/.dsh/plugins/<name>（Node 解析路径）
 * 第二层必须自己建：preset 子行按 profile 目录解析裸说明符
 * （qq-agent-presets/qq-tool-restrict.mjs），缺了它 preset 会整条挂载失败。
 */
function ensureBundle(name) {
  const repoDir = name === 'qq-agent-presets' ? BUNDLE_DIR : path.join(REPO_ROOT, 'plugins', name);
  const linkDir = ensureDirLink(path.join(DSH_HOME, 'plugins', name), repoDir, `bundle ${name} link`);
  ensureDirLink(path.join(DSH_HOME, 'profiles', PROFILE, 'node_modules', name), linkDir, `bundle ${name} node_modules link`);
  return linkDir;
}

function patchProfilePackage(links) {
  const profileDir = path.join(DSH_HOME, 'profiles', PROFILE);
  const pkgFile = path.join(profileDir, 'package.json');
  ensureDir(profileDir);
  let pkg = { name: `dsh-profile-${PROFILE}`, private: true, dependencies: {}, dsh: { profile: { bundles: [] } } };
  if (fs.existsSync(pkgFile)) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    } catch (e) {
      fatal(`failed to parse ${pkgFile}: ${e.message}`);
    }
  }
  pkg.name = pkg.name || `dsh-profile-${PROFILE}`;
  pkg.private = pkg.private !== false;
  if (!pkg.dependencies || typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies)) pkg.dependencies = {};
  pkg.dsh = pkg.dsh || {};
  pkg.dsh.profile = pkg.dsh.profile || {};
  if (!Array.isArray(pkg.dsh.profile.bundles)) pkg.dsh.profile.bundles = [];
  for (const [name, linkDir] of Object.entries(links)) {
    const linkVal = `link:${linkDir.replace(/\\/g, '/')}`;
    if (pkg.dependencies[name] !== linkVal) {
      pkg.dependencies[name] = linkVal;
      log(`package.json dependency ${name} -> ${linkVal}`);
    }
    if (!pkg.dsh.profile.bundles.includes(name)) {
      pkg.dsh.profile.bundles.push(name);
      log(`package.json bundle added: ${name}`);
    }
  }
  fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  log(`profile package.json ensured: ${pkgFile}`);
}

function ensureLocalModeFile() {
  const stateDir = path.join(REPO_ROOT, 'state');
  const modeFile = path.join(stateDir, 'mode.json');
  if (fs.existsSync(modeFile)) {
    log(`state/mode.json already exists; leave as-is (current mode may be user-configured)`);
    return;
  }
  ensureDir(stateDir);
  // DSH 0.1.5 起不再有 'router-standard' preset；留空表示「用 DSH 自己声明的默认 preset」，
  // 由 bridge.js 的 resolvePresetName() 兜底（硬编码已下线的名字只会换来每次启动的误导性告警）。
  fs.writeFileSync(modeFile, `${JSON.stringify({ mode: 'reserved2', closedAgentPreset: '' }, null, 2)}\n`, 'utf8');
  log(`state/mode.json created with mode=reserved2 (fallback if DSH settings are not available)`);
}

// qq-mode-console / qq-agent-presets 以 link: 依赖注册进 profile package.json 后，DSH 首次启动
// 需要先安装一次才能解析这些 bundle（否则 cold start 报 "cannot resolve profile bundle"）。
// dsh CLI 可用时自动执行。
function autoInstallProfileBundles() {
  if (process.env.QQ_BRIDGE_SKIP_DSH_INSTALL === '1') {
    log('auto-install skipped: QQ_BRIDGE_SKIP_DSH_INSTALL=1');
    return;
  }
  const windows = process.platform === 'win32';
  // Node cannot spawn npm's .cmd shim directly. Keep the shell command constant;
  // the validated (no quotes/control chars) profile travels through one quoted
  // environment expansion, with delayed expansion disabled to preserve '!'.
  const cmd = windows ? (process.env.ComSpec || 'cmd.exe') : 'dsh';
  const args = windows
    ? ['/d', '/v:off', '/s', '/c', 'dsh.cmd plugin --profile "%QQ_BRIDGE_SETUP_PROFILE%" install']
    : ['plugin', '--profile', PROFILE, 'install'];
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
    windowsVerbatimArguments: windows,
    ...(windows ? { env: { ...process.env, QQ_BRIDGE_SETUP_PROFILE: PROFILE } } : {}),
  });
  if (r.error) {
    log(`auto-install failed to start/complete（${r.error.code || r.error.message}）。`);
    log(`若 DSH 启动报“cannot resolve profile bundle”，请手动执行：dsh plugin --profile ${PROFILE} install`);
    return;
  }
  if (r.status === 0) {
    log(`dsh plugin --profile ${PROFILE} install: OK`);
  } else {
    log(`dsh plugin --profile ${PROFILE} install 返回退出码 ${r.status}（若 DSH 启动报 bundle 解析失败，请手动重跑该命令）`);
  }
}

// 直接执行（CLI）才跑安装流程；被测试/其他模块 import 时只取纯函数，不动 profile。
const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  // Validate the existing YAML before changing any presets or configuration.
  const cordisPatch = prepareCordisPatch();
  regeneratePresetPatches();
  patchCordis(cordisPatch);
  const links = {};
  for (const name of BUNDLE_NAMES) links[name] = ensureBundle(name);
  patchProfilePackage(links);
  reportLegacyPresetDir();
  ensureLocalModeFile();
  autoInstallProfileBundles();
  log('Done. Restart DSH (or reload the profile) so the new presets/MCP take effect.');
}
