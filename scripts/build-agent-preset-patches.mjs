#!/usr/bin/env node
// build-agent-preset-patches.mjs — 把 dsh/agent-presets/<preset>/ 的 preset 源文件
// 渲染成 DSH 0.1.7 的 bundle patch 文件（plugins/qq-agent-presets/presets/<preset>.patch.yml）。
//
// 背景（为什么需要「生成」这一步）：
//   0.1.5：preset = ~/.dsh/.agent-presets/<preset>/{preset.yml,agent.cordis.yml} 目录，DSH 扫目录。
//   0.1.7：注册表既不扫目录也不接受 preset 路径，preset 变成一条普通 loader 行
//          （@deepseek-ai/dsh-agent-preset），它的 config.plugins 必须是**内联的行列表**，
//          只能由 bundle 的 patch 文件插入。于是同一份行列表必然存在两种表示：
//            源（人写/控制台改）：dsh/agent-presets/<preset>/{preset.yml,agent.cordis.yml}
//            装（DSH 读）：      plugins/qq-agent-presets/presets/<preset>.patch.yml
//          本脚本是两者之间**唯一**的转换器：源是唯一权威，产物是纯生成物（文件头写明「请勿手工编辑」）。
//          setup-dsh.mjs 在安装时会重新生成；test-agent-preset-patches.mjs 用 --check 钉住不漂移。
//
// 用法：
//   node scripts/build-agent-preset-patches.mjs           # 生成/刷新 patch 文件
//   node scripts/build-agent-preset-patches.mjs --check    # 只校验产物与源一致（不一致 exit 1）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

/** 由桥接托管的 preset（顺序即 patch 层顺序）。 */
export const PRESETS = ['qq-chat', 'qq-chat-v2', 'qq-chat-v2-group'];

/** preset 行 id：与 config.id（桥接解析的 preset 名）区分开，方便在 profile patch 里按行定位。 */
export function presetRowId(name) {
  return `preset-${name}`;
}

/**
 * 守卫行的引用方式：从 profile 目录可解析的裸说明符。
 *
 * 子行 name 按声明它的 loader 上下文解析（profile 目录），不是按 patch 文件或 preset 目录；
 * bundle patch 的「相对路径锚定」只作用于 insert 行自身（见 dsh-app-boot 的
 * anchorInsertedPluginNames），走不进 preset 行的 config.plugins。因此这里用
 * `<bundle 包名>/<子路径>`：profile package.json 以 link: 依赖声明该包，
 * node_modules junction 由 setup-dsh.mjs 或 dev_heal_links 维护。
 */
export const GUARD_SPECIFIER = 'qq-agent-presets/qq-tool-restrict.mjs';

/** 源里允许出现的相对行名 → 新机制下的等价引用。其它相对名一律报错（避免静默装不上）。 */
const RELATIVE_ROW_REWRITES = new Map([
  ['./qq-tool-restrict.mjs', GUARD_SPECIFIER],
]);

export const BUNDLE_DIR = path.join(REPO_ROOT, 'plugins', 'qq-agent-presets');
export function patchFileFor(name) {
  return path.join(BUNDLE_DIR, 'presets', `${name}.patch.yml`);
}
function sourceDirFor(name) {
  return path.join(REPO_ROOT, 'dsh', 'agent-presets', name);
}

function readYaml(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`读取失败 ${file}：${error?.message ?? error}`);
  }
  try {
    return yaml.load(text);
  } catch (error) {
    throw new Error(`${file} 不是合法 YAML：${error?.message ?? error}`);
  }
}

/**
 * 校验并改写行列表：只允许已知的相对行名（守卫），其余相对名视为错误。
 * @param {unknown} rows agent.cordis.yml 解析出的行列表
 * @param {string} preset preset 名（诊断用）
 * @returns {object[]} 可写进 patch 的行列表（深拷贝后的新对象）
 */
function normalizeRows(rows, preset) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`${preset}: agent.cordis.yml 必须是「非空的插件行列表」（顶层数组）`);
  }
  const seen = new Set();
  const walk = (list, at) => list.map((row, index) => {
    const label = `${preset}: ${at} 第 ${index + 1} 行`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${label} 不是插件行（应为带 name 的映射）`);
    if (typeof row.name !== 'string' || row.name === '') throw new Error(`${label} 缺少 name`);
    if (typeof row.id !== 'string' || row.id === '') throw new Error(`${label} 缺少 id`);
    if (seen.has(row.id)) throw new Error(`${preset}: 行 id 重复：${row.id}`);
    seen.add(row.id);
    const next = { ...row };
    if (next.name.startsWith('.') || path.isAbsolute(next.name)) {
      const rewrite = RELATIVE_ROW_REWRITES.get(next.name);
      if (rewrite === undefined) {
        throw new Error(`${label}: 相对/绝对插件名 ${JSON.stringify(next.name)} 在 0.1.7 下会按 profile 目录解析，`
          + '必须改写为「bundle 包名/子路径」或去掉；请在 build-agent-preset-patches.mjs 里显式登记改写规则');
      }
      next.name = rewrite;
    }
    if (row.group === true) {
      if (!Array.isArray(row.config)) throw new Error(`${label} 是 group 行但 config 不是行列表`);
      next.config = walk(row.config, `${at}/${row.id}`);
    }
    return next;
  });
  const normalized = walk(rows, 'plugins');
  for (const required of ['persona', 'qq-tool-restrict']) {
    if (!seen.has(required)) throw new Error(`${preset}: 行列表缺少 ${required} 行（安全/人格边界不允许缺失）`);
  }
  return normalized;
}

/** 渲染一个 preset 的 patch 文件内容。 */
export function renderPatch(name) {
  const dir = sourceDirFor(name);
  const meta = readYaml(path.join(dir, 'preset.yml'));
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error(`${name}: preset.yml 必须是映射`);
  for (const field of ['name', 'description', 'order']) {
    if (meta[field] === undefined) throw new Error(`${name}: preset.yml 缺少 ${field}`);
  }
  const plugins = normalizeRows(readYaml(path.join(dir, 'agent.cordis.yml')), name);
  const row = {
    id: presetRowId(name),
    name: '@deepseek-ai/dsh-agent-preset',
    config: {
      id: name,
      name: meta.name,
      description: meta.description,
      order: meta.order,
      plugins,
    },
  };
  const header = [
    `# 本文件由 scripts/build-agent-preset-patches.mjs 生成，请勿手工编辑。`,
    `# 源：dsh/agent-presets/${name}/preset.yml + agent.cordis.yml（人格正文与工具面都在那里改）。`,
    `# 作用：把 ${name} 作为一条 @deepseek-ai/dsh-agent-preset 行插入 profile（DSH 0.1.7+ 的 preset 机制）。`,
    `# 守卫行 qq-tool-restrict 用裸说明符 ${GUARD_SPECIFIER}：子行 name 按 profile 目录解析，`,
    `# 该包以 link: 依赖注册在 profile package.json（node_modules junction 由 setup-dsh.mjs 维护）。`,
    '',
  ].join('\n');
  // lineWidth: -1 —— 长行不折行，产物与源逐字对应，diff 只反映真实改动。
  return `${header}${yaml.dump([{ insert: [row] }], { lineWidth: -1, noRefs: true })}`;
}

/** 生成（或校验）全部 patch 文件。@returns {{file:string,changed:boolean}[]} */
export function buildPatches({ check = false, log = () => {} } = {}) {
  const results = [];
  for (const name of PRESETS) {
    const file = patchFileFor(name);
    const content = renderPatch(name);
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const changed = current !== content;
    if (changed && !check) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf8');
    }
    log(`${changed ? (check ? '✗ 需重新生成' : '✓ 已生成') : '· 已是最新'} ${path.relative(REPO_ROOT, file)}`);
    results.push({ file, changed });
  }
  return results;
}

// ── bundle 清单同步（2026-12-12 补）──────────────────────────────────────────
//
// 为什么需要它（真踩过的坑，第二次）：
//   DSH 只加载 bundle package.json 里 `dsh.bundle.patch` **列出来**的 patch 文件。
//   `qq-chat-v2-group.patch.yml` 12-11 00:39 就生成好了、37 KB 内容齐全、
//   profile 的 agentPresets 白名单里也有它 —— 但清单没登记，于是 DSH 根本没装载它：
//   桥接启动拉 preset 清单发现没有 qq-chat-v2-group，群会话静默回退到 qq-chat-v2
//   （**带桌面控制权限**的那一档）。文件在、白名单在、就是没生效，最难查的一种。
//   根因是「PRESETS（生成端真源）」与「dsh.bundle.patch（消费端清单）」是两份
//   手工维护的列表，加 preset 时只改一处就会漂。现在让后者跟随前者。
//
// 边界：
//   · 只**追加缺失项**，不删、不重排已有项（清单里还有 qq-agent-*、qq-home 等不由 PRESETS 生成的 patch）
//   · 幂等：全都已在 → 一个字节都不动
//   · 写前留原文、写后重解析校验，校验不过立即回滚
//   · --check 只报告不写，让测试能钉住漂移

/** bundle 的 package.json（DSH 读的清单就在这里）。 */
export const BUNDLE_MANIFEST = path.join(BUNDLE_DIR, 'package.json');

/**
 * 让 `dsh.bundle.patch` 至少包含 PRESETS 的每一个 patch。
 * @returns {{file:string, missing:string[], written:boolean, note?:string}}
 */
export function syncBundlePatchList({ check = false, log = () => {} } = {}) {
  const want = PRESETS.map((name) => `./presets/${name}.patch.yml`);
  const result = { file: BUNDLE_MANIFEST, missing: [], written: false };

  let raw;
  try {
    raw = fs.readFileSync(BUNDLE_MANIFEST, 'utf8');
  } catch (error) {
    log(`· 读不到 ${path.relative(REPO_ROOT, BUNDLE_MANIFEST)}：${error.message}`);
    result.note = 'manifest-unreadable';
    return result;
  }

  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch (error) {
    log(`· bundle package.json 不是合法 JSON，跳过清单同步：${error.message}`);
    result.note = 'manifest-invalid-json';
    return result;
  }

  const list = pkg?.dsh?.bundle?.patch;
  if (!Array.isArray(list)) {
    log('· bundle package.json 里没有 dsh.bundle.patch 数组，跳过清单同步');
    result.note = 'manifest-no-patch-list';
    return result;
  }

  const current = list.map((x) => String(x));
  result.missing = want.filter((x) => !current.includes(x));
  if (result.missing.length === 0) {
    log(`· bundle 清单齐全（${current.length} 项）`);
    return result;
  }

  if (check) {
    log(`✗ bundle 清单缺 ${result.missing.length} 项：${result.missing.join(', ')}`);
    return result;
  }

  pkg.dsh.bundle.patch = [...list, ...result.missing];
  const next = `${JSON.stringify(pkg, null, 2)}\n`;
  const backup = raw;
  try {
    fs.writeFileSync(BUNDLE_MANIFEST, next, 'utf8');
    const reloaded = JSON.parse(fs.readFileSync(BUNDLE_MANIFEST, 'utf8'));
    const ok = PRESETS.every((name) => reloaded.dsh.bundle.patch.includes(`./presets/${name}.patch.yml`));
    if (!ok) throw new Error('重读校验未通过');
  } catch (error) {
    fs.writeFileSync(BUNDLE_MANIFEST, backup, 'utf8');
    log(`✗ 写 bundle 清单失败，已回滚：${error.message}`);
    result.note = 'write-failed-rolled-back';
    return result;
  }

  result.written = true;
  log(`✓ bundle 清单补 ${result.missing.length} 项：${result.missing.join(', ')}`);
  return result;
}

// ── preset 白名单同步（2026-11-28 补）─────────────────────────────────────────
//
// 为什么需要它（真踩过的坑）：
//   DSH 的 `dsh-world` 行有一份 `agentPresets:` **白名单**，桥接请求不在名单里的 preset
//   会被拒或回退到默认档。qq-chat-v2-group 当初就是漏在这一步：patch 文件生成了、
//   bundle 也登记了、DSH 也能 LOADING->ACTIVE，但白名单没有它 —— 群聊的「没有桌面控制权」
//   等于没生效，只是没人发现而已（静默失效，比报错难查得多）。
//   所以把它并进同一个构建步骤：PRESETS 是唯一真源，白名单必须跟着走。
//
// 安全边界（这是 DSH 的核心启动配置，改坏的代价是 DSH 起不来）：
//   · 只做**行级插入**，不重排、不重写已有行，不动缩进以外任何字符
//   · 只认 4 空格缩进的 `agentPresets:` 段，段内只认 6 空格的 `- xxx` / `# 注释`
//   · 项名必须是简单标识符才敢写；有任何异常就整份跳过并报 note，绝不猜
//   · 写前留原文，写后重读校验；校验不过立即回滚
//   · 幂等：全都已有 → 一个字节都不动
//   · --check 只报告不写，让 test 能钉住漂移

/** 白名单里除托管 preset 之外必须保留的 DSH 自带项（dsh-world 的默认家 preset）。 */
const ALLOWLIST_EXTRA = ['qq-home'];

/** DSH profile 根目录（可用 DSH_PROFILES_DIR 覆盖，方便测试）。 */
function dshProfilesDir() {
  if (process.env.DSH_PROFILES_DIR) return process.env.DSH_PROFILES_DIR;
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return path.join(home, '.dsh', 'profiles');
}

/** 从一段 cordis.patch.yml 文本里定位 dsh-world 的 agentPresets 段。找不到返回 null。 */
function locateAllowlist(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^ {4}agentPresets:\s*$/.test(l));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && /^ {6}(-\s+\S|#)/.test(lines[end])) end += 1;
  const items = [];
  let lastItem = -1;
  for (let i = start + 1; i < end; i += 1) {
    const m = /^ {6}-\s+(\S+)\s*$/.exec(lines[i]);
    if (m) {
      items.push(m[1]);
      lastItem = i;
    }
  }
  return { eol, lines, start, end, items, insertAt: (lastItem >= 0 ? lastItem : start) + 1 };
}

/**
 * 让每份 profile 的 `dsh-world.agentPresets` 与 PRESETS 对齐。
 * @returns {{file:string, missing:string[], written:boolean, note?:string}[]}
 */
export function syncPresetAllowlist({ check = false, log = () => {} } = {}) {
  const results = [];
  const root = dshProfilesDir();
  const want = [...ALLOWLIST_EXTRA, ...PRESETS];

  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    log(`· 没找到 DSH profile 目录 ${root}，跳过白名单同步`);
    return results;
  }

  for (const name of entries) {
    const file = path.join(root, name, 'cordis.patch.yml');
    if (!fs.existsSync(file)) continue;

    const original = fs.readFileSync(file, 'utf8');
    const located = locateAllowlist(original);
    if (!located) {
      results.push({ file, missing: [], written: false, note: '没有 agentPresets 段（非 dsh-world profile？）' });
      continue;
    }
    const { eol, lines, items, insertAt } = located;

    // 项名必须干净，否则说明这份配置的结构和我以为的不一样，宁可不动
    const dirty = items.filter((n) => !/^[A-Za-z0-9_.-]+$/.test(n));
    if (dirty.length > 0) {
      results.push({ file, missing: [], written: false, note: `段内出现非标识符项（${dirty.slice(0, 3).join(', ')}），整份跳过` });
      log(`⚠️ ${path.relative(REPO_ROOT, file)}：${dirty.slice(0, 3).join(', ')} 不是简单标识符，跳过`);
      continue;
    }

    const missing = want.filter((n) => !items.includes(n));
    if (missing.length === 0) {
      log(`· 白名单已全 ${path.relative(REPO_ROOT, file)}（${items.length} 项）`);
      results.push({ file, missing: [], written: false });
      continue;
    }

    if (check) {
      log(`✗ 白名单缺 ${missing.join(', ')} ${path.relative(REPO_ROOT, file)}`);
      results.push({ file, missing, written: false });
      continue;
    }

    const insert = missing.map((n) => `      - ${n}`);
    const next = [...lines.slice(0, insertAt), ...insert, ...lines.slice(insertAt)].join(eol);

    // 写前备份（同目录、带时间戳，便于随时 diff 回去）
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    fs.copyFileSync(file, `${file}.bak-allowlist-${stamp}`);
    fs.writeFileSync(file, next, 'utf8');

    // 写后重读校验：段必须含全部 want，且行数正好多了 missing.length
    const after = fs.readFileSync(file, 'utf8');
    const verify = locateAllowlist(after);
    const ok = verify
      && want.every((n) => verify.items.includes(n))
      && verify.lines.length === lines.length + missing.length;
    if (!ok) {
      fs.writeFileSync(file, original, 'utf8');
      fs.unlinkSync(`${file}.bak-allowlist-${stamp}`);
      log(`✗ 写入校验不过，已回滚 ${path.relative(REPO_ROOT, file)}`);
      results.push({ file, missing, written: false, note: '写入校验失败，已回滚' });
      continue;
    }

    log(`✓ 白名单补 ${missing.join(', ')} ${path.relative(REPO_ROOT, file)}（${items.length} → ${verify.items.length} 项）`);
    results.push({ file, missing, written: true });
  }

  return results;
}

// 直接执行时：默认生成，--check 只校验。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const results = buildPatches({ check, log: (line) => console.log(`[preset-patches] ${line}`) });
  const stale = results.filter((r) => r.changed);
  const allow = syncPresetAllowlist({ check, log: (line) => console.log(`[preset-allowlist] ${line}`) });
  const missingAllow = allow.filter((r) => r.missing.length > 0);
  // 2026-12-12：产物生成了、白名单也齐了，DSH 仍然可能不装 —— 还得在 bundle 清单里登记。
  const manifest = syncBundlePatchList({ check, log: (line) => console.log(`[preset-manifest] ${line}`) });
  const missingManifest = manifest.missing.length > 0;
  if (check && (stale.length > 0 || missingAllow.length > 0 || missingManifest)) {
    if (stale.length > 0) {
      console.error(`[preset-patches] ERROR: ${stale.length} 个 patch 文件与源不一致；请运行 node scripts/build-agent-preset-patches.mjs`);
    }
    if (missingAllow.length > 0) {
      for (const r of missingAllow) {
        console.error(`[preset-allowlist] ERROR: ${r.file} 的 dsh-world.agentPresets 缺 ${r.missing.join(', ')}；不补的话桥接请求这些 preset 会被拒/回退，群聊硬边界静默失效`);
      }
    }
    if (missingManifest) {
      console.error(`[preset-manifest] ERROR: bundle 的 dsh.bundle.patch 缺 ${manifest.missing.join(', ')}；不补的话 DSH 不会装载这些 preset，桥接会静默回退到更宽的权限档`);
    }
    process.exit(1);
  }
  console.log('[preset-patches] Done');
}
