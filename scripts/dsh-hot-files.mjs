#!/usr/bin/env node
/**
 * dsh-hot-files.mjs —— 「哪些文件改了必须重启 DSH」的热文件清单
 * （2026-12-18 从 restart-dsh-when-idle.mjs 按域切出；判据逐字搬来，未改语义）
 *
 * 导出：hotFiles() → [{ p, m }] 按 mtime 新→旧
 * 收录：src/mcp-*.js、plugins/**、profile 里装的 dsh-* 包（含 @scope）、cordis.patch.yml、
 *      local-plugins / ~/.dsh/plugins 插件树、被 DSH 直接 import 的身份模块、小浣熊防风补丁
 * 使用方：scripts/restart-dsh-when-idle.mjs 的 preflight 自检
 * 回归：scripts/test-restart-hot-cordis.mjs 的文本锚点指向本文件
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HOT_FTIMES = [];
function collectHot(dir, maxDepth, isHot, depth = 0) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < maxDepth) collectHot(p, maxDepth, isHot, depth + 1);
      continue;
    }
    if (!isHot(e.name)) continue;
    try { HOT_FTIMES.push({ p, m: fs.statSync(p).mtimeMs }); } catch { /* 刚被删/占用 */ }
  }
}
// D. 装在 profile 里的 DSH 插件包（~/.dsh/profiles/<name>/node_modules/dsh-<pkg>/lib/*.mjs）。
//    2026-11-17 实测漏网：给 dsh-huawei-connect 的 codearts.mjs 补了 usage details 透传
//    （文件 00:37，DSH 00:28 启动），自检却回「不需要重启」—— 因为原清单只扫 ROOT 底下，
//    而插件在用户目录里。这就是最坏的一种静默失败：**改完了、脚本说不用重启、于是运行期
//    一直跑旧模块**，人还以为修好了。插件和 plugins/ 下的一样，是 cordis 启动时 require 的，
//    所以必须纳入判据。只扫 dsh-* 包名的 lib/（一层），不做全量递归，代价很小。
function collectInstalledPluginHot() {
  let profiles = [];
  const profRoot = path.join(os.homedir(), '.dsh', 'profiles');
  try { profiles = fs.readdirSync(profRoot); } catch { return; /* 没装 DSH */ }
  for (const name of profiles) {
    const nm = path.join(profRoot, name, 'node_modules');
    let ents = [];
    try { ents = fs.readdirSync(nm, { withFileTypes: true }); } catch { continue; }
    // 2026-12-02 修：原来只认**顶层** dsh-* 包名，漏掉了 scope 包（@dmh2002/dsh-connect-qoder 等）。
    // 现场：qoder 插件的构建产物 host-heartbeat-*.js 被打补丁改了（mtime 比 DSH 进程新），
    // 自检却回「不需要重启」—— 插件构建产物同样是 cordis 启动时 require 的，
    // 不热替换，必须重启 DSH 才生效。漏掉它 = 补丁「打了但没生效」且无人察觉。
    // 现在顶层 dsh-* 与 @scope/dsh-* 两类都收。
    const pkgDirs = [];
    for (const e of ents) {
      if (e.name.startsWith('@')) {
        let scoped = [];
        try { scoped = fs.readdirSync(path.join(nm, e.name), { withFileTypes: true }); } catch { continue; }
        for (const s of scoped) {
          if (!/^dsh-/.test(s.name)) continue;
          pkgDirs.push(path.join(nm, e.name, s.name));
        }
        continue;
      }
      if (!/^dsh-/.test(e.name)) continue;
      pkgDirs.push(path.join(nm, e.name));
    }
    for (const pkgDir of pkgDirs) {
      // node_modules 里可能有软链（qq-agent-presets → 仓库 plugins/），statSync 跟着走，
      // 指回仓库的那份会被 plugins/ 扫描重复收一次，无害；指向别处的正好补上。
      let real = null;
      try { real = fs.statSync(pkgDir); } catch { continue; /* 断链 */ }
      if (!real.isDirectory()) continue;
      // 2026-12-19：原来只扫 `<包>\` 和 `<包>\lib\` 两层，`lib\ecosystem\qq-native\tools.js`
      // 这种深一层的改了看不见 → 自检回「不需要重启」，qq_send 的拦截规则永远不生效。
      // 与 local-plugins 同口径，按层扫到 4 层。
      const walkPkg = (dir, depth) => {
        let files = [];
        try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const f of files) {
          const fp = path.join(dir, f.name);
          if (f.isDirectory()) {
            if (depth < 4) walkPkg(fp, depth + 1);
            continue;
          }
          if (!/\.(mjs|cjs|js)$/.test(f.name)) continue;
          try { HOT_FTIMES.push({ p: fp, m: fs.statSync(fp).mtimeMs }); } catch { /* 占用 */ }
        }
      };
      walkPkg(pkgDir, 0);
    }
  }
}
// E. cordis.patch.yml：DSH 启动时 apply 的插件配置（vision-router 的 httpProviders、
//    wrappedProviders 等全在这里）。改它必须重启才生效，但原热文件清单只扫 src/mcp-*.js、
//    plugins/、profile 里的 dsh-* 包，漏掉它 → 现场 2026-12-05：21:27 加了豆包视觉后端，
//    dsh-restart 自检却回「没有热文件晚于启动，不需要重启」，配置一直没进内存。
//    这里显式纳入（User 级 ~/.dsh/profiles/desktop/cordis.patch.yml），用 mtime 判据。
function collectCordisPatch() {
  for (const prof of ['desktop']) {
    const p = path.join(os.homedir(), '.dsh', 'profiles', prof, 'cordis.patch.yml');
    try { HOT_FTIMES.push({ p, m: fs.statSync(p).mtimeMs }); } catch { /* 文件不存在 */ }
  }
}
// F. 被 DSH 直接 import 的身份模块（S3/S4，2026-12-08）。
//    现场：promptSection.js 用 file:// import src/identity-anchor.mjs 与 identity-facts.mjs。
//    ESM 模块在 DSH 进程内缓存，改了不重启就一直跑旧身份逻辑；而原 src/ 扫描只认
//    mcp-*.js，自检回「没有热文件晚于启动，不需要重启」——改完了、脚本说不用重启、
//    线上却还是第三人称/只读缓存的老版本。这种静默失败最难查，必须显式纳入。
//    以后新增"被 DSH 直接 import 的非 mcp 模块"也照这里加。
// G. raccoon 防风补丁落点（vendor/channel-pack/pack.js，2026-12-11）。
//    D 类只扫 dsh-* 包顶层+lib/，不扫 vendor/channel-pack/；而小浣熊 200109 防风补丁
//    正打在 pack.js（cordis 启动时 require 的构建产物）。漏掉它 → "补丁打了，脚本说不用重启，
//    运行期一直跑旧代码"，与 11-30 那次"落盘但未生效"同一个静默失败。显式纳入。
function collectRaccoonGuardPack() {
  const nm = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules');
  const candidates = [];
  try {
    const pr = path.join(nm, '.pnpm_patches', '@ebony-vinyl');
    for (const v of fs.readdirSync(pr)) {
      if (/^dsh-our-free-model@/.test(v)) candidates.push(path.join(pr, v, 'vendor', 'channel-pack', 'pack.js'));
    }
  } catch {}
  candidates.push(path.join(nm, 'dsh-our-free-model', 'vendor', 'channel-pack', 'pack.js'));
  for (const p of candidates) {
    try { HOT_FTIMES.push({ p, m: fs.statSync(p).mtimeMs }); } catch {}
  }
}
// H. profile 里的 local-plugins（her-world 等本地分支插件，2026-12-16）。
//    12-13 起她实际跑的是 profiles/desktop/local-plugins/her-world（dsh-world 的本地分支），
//    而 D 类只扫 node_modules/dsh-* → 改 her-world/lib/promptSection.js 之后自检回
//    「没有热文件晚于启动，不需要重启」，锚点补丁打上了也永远不生效（A3 一直 SKIP 的真因）。
//    local-plugins 下的包和 D 类一样是 cordis 启动时 require 的，必须计入。
// ── 共享插件目录（.dsh\plugins）也算热文件（2026-12-17）─────────────────────
// 为什么补这一条：her-album / her-desktop / her-browser / her-qq-send 这些「拆出来的
// 应用级部件」不在 profiles\*\local-plugins 里，而在 ~\.dsh\plugins 下。原来的
// collectLocalPluginsHot 只扫 local-plugins，于是改了 .dsh\plugins 里的文件后
// 自检照样报「无需重启」——代码到位了、进程里还是旧的，且没人知道。
// 现场：12-17 21:25 改 photoTools.js（能力页钩子），21:31 那轮守候判「无需重启」，钩子一直没加载。
function collectSharedPluginsHot() {
  collectPluginTreeHot(path.join(os.homedir(), '.dsh', 'plugins'));
}
// 插件目录统一按层扫（2026-12-17）：原来只扫 `<插件>\` 和 `<插件>\lib\`，更深的文件改了自检看不见。
// 现场：her-world 的 lib\ecosystem\qq-native\home.js 改过，自检仍报「无需重启」，靠别的文件凑巧变新才重启。
const PLUGIN_SCAN_DEPTH = 4;
function collectPluginTreeHot(root) {
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < PLUGIN_SCAN_DEPTH) walk(p, depth + 1);
        continue;
      }
      if (!/\.(mjs|cjs|js|json)$/.test(e.name)) continue;
      try { HOT_FTIMES.push({ p, m: fs.statSync(p).mtimeMs }); } catch { /* 占用 */ }
    }
  };
  let pkgs = [];
  try { pkgs = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of pkgs) {
    if (!e.isDirectory()) continue;
    // node_modules 与缓存目录不看：量太大、改动也不代表插件本体变了。
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    walk(path.join(root, e.name), 0);
  }
}

function collectLocalPluginsHot() {
  const profRoot = path.join(os.homedir(), '.dsh', 'profiles');
  let profiles = [];
  try { profiles = fs.readdirSync(profRoot); } catch { return; /* 没装 DSH */ }
  for (const name of profiles)
    collectPluginTreeHot(path.join(profRoot, name, 'local-plugins'));
}function collectIdentityAnchorModules() {
  // runtime-event-log.mjs：锚点从事件真相源投影身份事实时 import 它（2026-12-16 补），
  // 改了它同样是"在 DSH 进程内被 ESM 缓存住"的那一类。
  for (const name of ['identity/identity-anchor.mjs', 'identity/identity-facts.mjs', 'runtime/runtime-event-log.mjs']) {
    const p = path.join(ROOT, 'src', name);
    try { HOT_FTIMES.push({ p, m: fs.statSync(p).mtimeMs }); } catch { /* 文件不存在 */ }
  }
}
function hotFiles() {
  HOT_FTIMES.length = 0;
  collectHot(path.join(ROOT, 'src'), 0, (n) => /^mcp-.*\.js$/.test(n));
  collectHot(path.join(ROOT, 'plugins'), 2, (n) => /\.(mjs|cjs|js)$/.test(n) || n === 'package.json');
  collectInstalledPluginHot();
  collectLocalPluginsHot();
  collectSharedPluginsHot();
  collectCordisPatch();
  collectIdentityAnchorModules();
  collectRaccoonGuardPack();
  return HOT_FTIMES.slice().sort((a, b) => b.m - a.m);
}

export { hotFiles };
