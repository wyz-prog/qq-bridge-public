#!/usr/bin/env node
// patch-dsh-world-runtime.mjs — 给 dsh-world 的家会话注入第一人称身份锚点补丁，可重复执行。
//
// 背景（2026-12-06 S1→S2，主体性一致工程）：
//   阶段 2 让家/微信读同一份「现在」，但注入的是第三人称旁注「此刻的她…」——模型容易把它
//   当资料，而不是她自己的「我」。问「你在哪」答「屋里/家里」而非「在 QQ」，就是这么来的。
//   S1 判据（test-identity-anchor.mjs A1–A5）先红，S2 把注入换成第一人称锚点：
//   「我是小吉，我现在在 QQ…」——从 representation 变 enactment。
//   实现在 src/identity-anchor.mjs，patch 只 import 它的纯函数，不复制文案。
//
// 为什么走 patch 而不是手改 node_modules：
//   dsh-world 是装出来的包，DSH 升级/重装会整份覆盖。写成幂等 patch 脚本并挂到
//   restart-dsh-when-idle.mjs 的补丁链，升级后重启自动重打，静默失败也会被日志抓到。
//
// 单一源纪律（别放宽）：
//   · 注入文案由桥接的 identity-anchor.mjs 纯函数渲染，patch 里**不复制** venue 文案；
//   · 只 import 零副作用的纯函数模块（只依赖 node:fs），不在 DSH 进程里起桥接的重依赖；
//   · 只读 state.json，不写；坏文件/缺文件走纯函数降级，绝不抛、绝不拦家会话回复；
//   · 微信没有独立通道，它和家会话同为 DSH world session —— 同一 patch 覆盖，不另造第二套；
//   · 双路径：DSH 数据已从 ~/.dsh 迁到 D:/agent-data/.dsh，两处都扫，升级覆盖后都能重打。
//
// 用法：
//   node scripts/patch-dsh-world-runtime.mjs [--dry-run] [--profile-dir <目录>]
// 由 restart-dsh-when-idle.mjs 在拉起 DSH 前自动调用；手动可加 --dry-run 看锚点命中。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const MARK = '[identity-anchor-patch]';
const LEGACY_MARK = '[runtime-now-patch]';
const DRY = process.argv.includes('--dry-run');
const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : '';
};

// 桥接侧第一人称锚点模块 file URL（Windows 盘符要 file:///D:/...）。只依赖 node:fs，
// 在 DSH 进程里 import 零副作用；文案与 QQ 侧单一源。
const BRIDGE_ROOT = path.resolve(path.dirname(process.argv[1] || ''), '..');
const IMPORTER = `file:///${BRIDGE_ROOT.replace(/\\/g, '/')}/src/identity/identity-anchor.mjs`;
const STATE_FILE = `${BRIDGE_ROOT.replace(/\\/g, '/')}/state/shared-runtime-state.json`;

// ── promptSection.js 注入 ─────────────────────────────────────────────
const IMPORT_ANCHOR = 'import { readPersona, renderPersona } from "./persona.js";';
const IMPORT_NEW = `${IMPORT_ANCHOR}\n// ${MARK} 第一人称身份锚点：家会话与 QQ/独处读同一份共享运行态（2026-12-06 S2）。\n`
  + `// 旧做法是第三人称旁注（把 runtime 事实放在【…】里描述她），模型容易当资料而不是"我"。\n`
  + `import fs from "node:fs";\n`
  + `import { renderIdentityAnchorFromFile as __idAnchorFromFile } from '${IMPORTER}';\n`
  + `const __idAnchorCache = { key: "", text: "" };\n`
  + `function __identityAnchorBlock(file) {\n`
  + `    // 事件流会一直涨（2026-12-16 实测 3.5 MB / 单次全量读 + 逐行解析 ~60 ms），\n`
  + `    // 所以按事件源 mtime+size 缓存：没有新事件就复用上一轮锚点，锚点文本本来也只在 venue/presence 变时才变。\n`
  + `    const evt = file.replace(/shared-runtime-state\\.json$/, "runtime-events.jsonl");\n`
  + `    let key = "0";\n`
  + `    try { const st = fs.statSync(evt); key = st.mtimeMs + ":" + st.size; } catch { key = "0"; }\n`
  + `    if (key !== "0" && key === __idAnchorCache.key) return __idAnchorCache.text;\n`
  + `    const text = __idAnchorFromFile(file) || "";\n`
  + `    __idAnchorCache.key = key;\n`
  + `    __idAnchorCache.text = text;\n`
  + `    return text;\n`
  + `}`;
// render 的 return 行按上游实际写法抓（顺序与元素个数都可能变：0.8.10 是 [self?.text, body, persona]，
// 更早还有 [persona, body]），只在末尾追加锚点，不改上游顺序。
const RENDER_RE = /^([ \t]*)return \[([^\]\n]*)\]\.filter\(Boolean\)\.join\('\\n\\n'\);[ \t]*$/m;
function buildRenderNew(indent, elems) {
  return `${indent}// ${MARK} 每轮 assembly 实时读共享运行态（带 mtime 缓存），不进 sources 缓存；\n`
    + `${indent}// persona drift 在 5~8 轮后会因为近期消息权重更高而变淡，锚点每轮在场才压得住。\n`
    + `${indent}const __anchor = __identityAnchorBlock(${JSON.stringify(STATE_FILE)});\n`
    + `${indent}return [__anchor, ${elems}].filter(Boolean).join('\\n\\n');`;
}

function readIf(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
function writeChecked(file, text) {
  if (DRY) return;
  // 临时文件保留 .js 后缀：node --check 按最近 package.json 的 type 判 ESM（.tmp 会被当 CJS 假失败）。
  const tmp = `${file}.rtpatch.tmp.js`;
  fs.writeFileSync(tmp, text);
  try {
    execFileSync(process.execPath, ['--check', tmp], { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: 'pipe' });
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`改完语法没过 node --check，不落盘：${String(error?.stderr ?? error?.message ?? error).slice(0, 300)}`);
  }
  fs.renameSync(tmp, file);
}

/** 把已经打成第一人称的文件还原到干净锚点，供重复注入/升级覆盖测试。 */
function toClean(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/^import fs from "node:fs";\r?\n?/m, '')
    .replace(/^import \{ renderIdentityAnchorFromFile as __idAnchorFromFile \} from '[^']+';\r?\n?/m, '')
    .replace(/^const __idAnchorCache = \{[^\n]*\};\r?\n?/m, '')
    .replace(/function __identityAnchorBlock\(file\) \{[\s\S]*?\n\}/, '')
    .replace(/^[ \t]*const __anchor = __identityAnchorBlock\([^\n]*\);\r?\n[ \t]*return \[__anchor, ([^\]\n]*)\]\.filter\(Boolean\)\.join\('\\n\\n'\);\r?\n/gm,
             (_m, elems) => `        return [${elems}].filter(Boolean).join('\\n\\n');\n`);
}

/** 在 render 的 return 行末尾追加锚点；找不到那行返回 null。 */
function injectAnchor(text) {
  const m = RENDER_RE.exec(text);
  if (!m) return null;
  return text.replace(RENDER_RE, buildRenderNew(m[1], m[2]));
}

/** @returns {{state:'patched'|'already'|'migrated'|'skip'|'fail', note:string}} */
function patchPromptSection(file) {
  const text = readIf(file);
  if (text == null) return { state: 'skip', note: '没有 promptSection.js（版本太旧/未安装？）' };
  if (text.includes(MARK)) return { state: 'already', note: '已打过第一人称锚点' };
  // 旧版迁移：如果文件还是第三人称 [runtime-now-patch]，先清掉旧块再走新注入。
  if (text.includes(LEGACY_MARK)) {
    const clean = text
      // 清掉旧块的所有注释行（含 import 上方那行 [runtime-now-patch]），否则旧标记残留会污染后续扫描。
      .replace(/^[ \t]*\/\/ \[runtime-now-patch\][^\n]*\r?\n/gm, '')
      .replace(/^import \{ loadState as __rtLoad, renderRuntimeLine as __rtLine \} from '[^']+';\r?\n?/m, '')
      .replace(/function __runtimeNowBlock\(file\) \{[\s\S]*?\n\}/, '')
      .replace(/^[ \t]*const __runtime = __runtimeNowBlock\([^\n]*\);\r?\n[ \t]*return \[__runtime, persona, body\][^\n]*\r?\n/m,
               "        return [persona, body].filter(Boolean).join('\\n\\n');\n");
    if (!clean.includes(IMPORT_ANCHOR))
      return { state: 'fail', note: '旧版迁移失败：清掉第三人称块后找不到干净锚点' };
    const migrated = injectAnchor(clean.replace(IMPORT_ANCHOR, IMPORT_NEW));
    if (migrated == null) return { state: 'fail', note: '旧版迁移失败：清掉第三人称块后找不到 render 的 return 行' };
    writeChecked(file, migrated);
    return { state: 'migrated', note: '第三人称 → 第一人称身份锚点（单一源只读）' };
  }
  if (!text.includes(IMPORT_ANCHOR)) return { state: 'fail', note: '锚点没找到（上游改版）：缺 persona import 行' };
  const next = injectAnchor(text.replace(IMPORT_ANCHOR, IMPORT_NEW));
  if (next == null) return { state: 'fail', note: '锚点没找到（上游改版）：缺 render 的 return 行' };
  if (!next.includes(MARK)) return { state: 'fail', note: '注入后标记缺失，拒绝落盘' };
  writeChecked(file, next);
  return { state: 'patched', note: '家会话/微信注入第一人称身份锚点（单一源只读）' };
}

// ── 主流程：扫描装了 dsh-world / her-world 的 profile（双路径 + 两处安装位） ──
// 2026-12-16：12-13 起她实际跑的是 local-plugins/her-world（本地分支），
// 老脚本只认 profile/node_modules/dsh-world → 补丁从未打上，A3 一直 SKIP。
function listTargets() {
  const out = [];
  const roots = [
    path.join(process.env.USERPROFILE || os.homedir(), '.dsh', 'profiles'),
    'D:/agent-data/.dsh/profiles'
  ];
  for (const root of roots) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== 'node_modules')
        .map((e) => path.join(root, e.name));
    } catch { continue; }
    for (const dir of dirs) {
      const shipped = path.join(dir, 'node_modules', 'dsh-world', 'lib', 'promptSection.js');
      if (fs.existsSync(shipped)) out.push({ file: shipped, label: `${path.basename(dir)}/node_modules/dsh-world` });
      let pkgs = [];
      try {
        pkgs = fs.readdirSync(path.join(dir, 'local-plugins'), { withFileTypes: true })
          .filter((e) => e.isDirectory() && /world/i.test(e.name))
          .map((e) => e.name);
      } catch { continue; }
      for (const pkg of pkgs) {
        const local = path.join(dir, 'local-plugins', pkg, 'lib', 'promptSection.js');
        if (fs.existsSync(local)) out.push({ file: local, label: `${path.basename(dir)}/local-plugins/${pkg}` });
      }
    }
  }
  const seen = new Set();
  return out.filter((t) => {
    let key = t.file;
    try { key = fs.realpathSync(t.file).toLowerCase(); } catch { key = path.resolve(t.file).toLowerCase(); }
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

let targets = [];
const one = argOf('--profile-dir');
if (one) {
  const dir = path.resolve(one);
  for (const rel of [['node_modules', 'dsh-world', 'lib'], ['local-plugins', 'her-world', 'lib']]) {
    const f = path.join(dir, ...rel, 'promptSection.js');
    if (fs.existsSync(f)) targets.push({ file: f, label: `${path.basename(dir)}/${rel.slice(0, 2).join('/')}` });
  }
} else {
  targets = listTargets();
}
if (!targets.length) {
  console.log('[runtime-patch] 没找到装 dsh-world / her-world 的 profile，跳过');
  process.exit(0);
}
let failed = 0;
for (const { file, label } of targets) {
  try {
    const r = patchPromptSection(file);
    if (r.state === 'fail') { failed += 1; console.log(`[runtime-patch] ✗ ${label}：${r.note}`); }
    else console.log(`[runtime-patch] ${r.state === 'already' ? '·' : '✓'} ${label}/promptSection.js：${r.note}${DRY && r.state !== 'already' ? '（dry-run 未写入）' : ''}`);
  } catch (error) {
    failed += 1;
    console.log(`[runtime-patch] ✗ ${label}：${String(error?.message ?? error).slice(0, 300)}`);
  }
}
process.exit(failed ? 1 : 0);
