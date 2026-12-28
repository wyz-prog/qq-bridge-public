// 钉住 DSH 0.1.7 preset 装配的「防漂移」契约（纯离线，不需要 DSH 在跑）：
//   1. bundle patch（plugins/qq-agent-presets/presets/*.patch.yml）与仓库权威源
//      （dsh/agent-presets/<preset>/{preset.yml,agent.cordis.yml}）逐字一致；
//   2. patch 的形状符合新机制：insert 一条 @deepseek-ai/dsh-agent-preset 行，
//      config 里带 id/name/description/order/plugins；
//   3. 守卫行只能用「从 profile 目录可解析」的引用方式（裸说明符），
//      不允许任何相对/绝对路径子行名 —— 那正是 0.1.7 下静默装不上的坑；
//   4. 安全边界（qq-tool-restrict 的 fail-closed 白名单）一份实现、两个 preset 共用。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'js-yaml';
import {
  BUNDLE_DIR, GUARD_SPECIFIER, PRESETS, REPO_ROOT,
  buildPatches, patchFileFor, presetRowId, syncBundlePatchList,
} from './build-agent-preset-patches.mjs';

let failures = 0;
function ok(cond, label) {
  if (cond) console.log(`✅ ${label}`);
  else { failures += 1; console.error(`❌ ${label}`); }
}

const read = (p) => fs.readFileSync(p, 'utf8');
const load = (p) => yaml.load(read(p));

console.log('## 1. 产物与源不漂移（--check 语义）');
{
  const results = buildPatches({ check: true, log: () => {} });
  for (const { file, changed } of results) {
    ok(!changed, `${path.relative(REPO_ROOT, file)} 与源一致（不一致请跑 node scripts/build-agent-preset-patches.mjs）`);
  }
}

console.log('## 2. patch 形状符合 DSH 0.1.7 的 preset 机制');
for (const name of PRESETS) {
  const file = patchFileFor(name);
  ok(fs.existsSync(file), `${path.relative(REPO_ROOT, file)} 存在`);
  const doc = load(file);
  ok(Array.isArray(doc) && doc.length === 1 && Array.isArray(doc[0]?.insert), `${name}: 顶层是 [ { insert: [...] } ]`);
  const row = doc[0].insert[0];
  ok(row.id === presetRowId(name), `${name}: 行 id = ${presetRowId(name)}（非 preset 名，便于按行定位）`);
  ok(row.name === '@deepseek-ai/dsh-agent-preset', `${name}: 行 name = @deepseek-ai/dsh-agent-preset`);
  ok(row.config?.id === name, `${name}: config.id = ${name}（桥接按这个 id 解析 preset）`);
  const meta = load(path.join(REPO_ROOT, 'dsh', 'agent-presets', name, 'preset.yml'));
  ok(row.config.name === meta.name && row.config.description === meta.description && row.config.order === meta.order,
    `${name}: preset.yml 的 name/description/order 原样带进 config`);
  ok(Array.isArray(row.config.plugins) && row.config.plugins.length > 0, `${name}: config.plugins 非空（新机制里必填）`);

  // 与源行列表逐字对比：只允许守卫行的 name 被改写。
  const source = load(path.join(REPO_ROOT, 'dsh', 'agent-presets', name, 'agent.cordis.yml'));
  const expected = structuredClone(source);
  for (const r of expected) if (r.name === './qq-tool-restrict.mjs') r.name = GUARD_SPECIFIER;
  assert.deepEqual(row.config.plugins, expected, `${name}: config.plugins 必须与 agent.cordis.yml 完全一致（守卫名除外）`);
  ok(true, `${name}: config.plugins 与 agent.cordis.yml 逐字一致（${expected.length} 行）`);

  // 人格正文是产品本体：单独再钉一次，防止「顺手改写/截断」。
  const srcPersona = source.find((r) => r.id === 'persona');
  const patchPersona = row.config.plugins.find((r) => r.id === 'persona');
  ok(typeof srcPersona?.config?.prefix === 'string' && srcPersona.config.prefix === patchPersona?.config?.prefix,
    `${name}: persona.prefix 逐字一致（${srcPersona?.config?.prefix?.length ?? 0} 字符）`);
}

console.log('## 3. 守卫行引用方式：只用「profile 目录可解析」的裸说明符');
for (const name of PRESETS) {
  const row = load(patchFileFor(name))[0].insert[0];
  const guard = row.config.plugins.find((r) => r.id === 'qq-tool-restrict');
  ok(guard !== undefined, `${name}: 有 qq-tool-restrict 守卫行`);
  ok(guard?.name === GUARD_SPECIFIER, `${name}: 守卫行 name = ${GUARD_SPECIFIER}`);
  const bad = row.config.plugins.filter((r) => typeof r.name === 'string' && (r.name.startsWith('.') || path.isAbsolute(r.name)));
  ok(bad.length === 0, `${name}: 没有任何相对/绝对路径子行名（0.1.7 下会按 profile 目录解析而装不上）${bad.length ? `：${bad.map((r) => r.name).join(', ')}` : ''}`);
  const guardFile = path.join(BUNDLE_DIR, GUARD_SPECIFIER.slice('qq-agent-presets/'.length));
  ok(fs.existsSync(guardFile), `${name}: 守卫实现存在（${path.relative(REPO_ROOT, guardFile)}）`);
}

console.log('## 4. bundle 声明与安全边界');
{
  const pkg = JSON.parse(read(path.join(BUNDLE_DIR, 'package.json')));
  const patches = pkg.dsh?.bundle?.patch;
  ok(Array.isArray(patches), 'qq-agent-presets 的 dsh.bundle.patch 是数组（一个 bundle 可带多层 patch）');
  for (const name of PRESETS) {
    const declared = `./presets/${name}.patch.yml`;
    ok(patches?.includes(declared), `bundle 列出了 ${declared}`);
    ok(fs.existsSync(path.join(BUNDLE_DIR, declared)), `${declared} 存在`);
  }
  // 2026-12-12 补：上面那条「列出来了」的断言本来是手跑的，于是 12-11 加 qq-chat-v2-group
  // 时只生成了文件、没登记清单，DSH 压根没装载它，群会话静默回退到带桌面控制权的 qq-chat-v2。
  // 现在把「清单与 PRESETS 对齐」交给 syncBundlePatchList 统一判定（--check 语义，不写盘）。
  const manifest = syncBundlePatchList({ check: true, log: () => {} });
  ok(manifest.note === undefined, `清单可读且结构正常${manifest.note ? `（${manifest.note}）` : ''}`);
  ok(manifest.missing.length === 0,
    `清单没有漏登记${manifest.missing.length ? `：缺 ${manifest.missing.join(', ')}` : ''}（漏了 DSH 不装载，桥接静默回退到更宽的权限档）`);

  const canonical = path.join(BUNDLE_DIR, 'qq-tool-restrict.mjs');
  const canonicalText = read(canonical);
  for (const needle of ["const SAFE_PREFIXES", "'mcp__snowluma__'", "'mcp__web-search-safe__'", 'SAFE_EXACT', 'return `工具 "']) {
    ok(canonicalText.includes(needle), `权威守卫包含 ${needle}`);
  }
  // 一份实现：两个 preset 目录下的同名文件必须是 re-export 壳，且导出同名成员。
  const canonicalMod = await import(pathToFileURL(canonical).href);
  for (const name of PRESETS) {
    const shim = path.join(REPO_ROOT, 'dsh', 'agent-presets', name, 'qq-tool-restrict.mjs');
    ok(/^export \* from '\.\.\/\.\.\/\.\.\/plugins\/qq-agent-presets\/qq-tool-restrict\.mjs'$/m.test(read(shim).trim()),
      `${name}/qq-tool-restrict.mjs 是指向唯一实现的 re-export 壳`);
    const shimMod = await import(pathToFileURL(shim).href);
    assert.equal(shimMod.apply, canonicalMod.apply, `${name}: 壳与实现在同一模块实例上`);
    assert.equal(shimMod.name, 'qq-tool-restrict');
    assert.deepEqual(shimMod.inject, ['tools']);
  }
  ok(true, 're-export 壳与权威实现导出同一份 apply/inject');

  // fail-closed 复检（独立于 test-audit-setup-guards.mjs 的那份假 ctx 测试）。
  let guardFn;
  const restricted = [];
  canonicalMod.apply({ tools: { restrict: ({ deny }) => restricted.push(...deny), guard: (fn) => { guardFn = fn; } } });
  ok(restricted.includes('pwsh') && restricted.includes('dev_install_package'), 'restrict 名单含本地执行面与开发注入器工具');
  for (const name of ['ask_user_question', 'todo_write', 'mcp__snowluma__qq_send_message', 'mcp__web-search-safe__web_fetch']) {
    assert.equal(guardFn({ name }), undefined, `白名单应放行 ${name}`);
  }
  ok(true, '白名单放行 QQ MCP 与无害模型侧工具');
  let deniedAll = true;
  for (const name of ['bash', 'read', 'write', 'dev_future_unknown_tool', 'mcp__other__x', '', null, undefined, 123]) {
    if (typeof guardFn({ name }) !== 'string') deniedAll = false;
  }
  ok(deniedAll, '非法/未知/空工具名一律拒绝（fail-closed）');

  // 按需工具目录注入（2026-11-21）：纯函数级，不依赖 DSH 装配。
  // 2026-12-12：这段一直在崩（`injectToolCatalog is not a function`）——工具目录注入已经
  // 搬离守卫模块（现由 config/tool-catalog.txt + src/mcp-snowluma-safe.js 那条路走，
  // 见 test-mcp-lazy-tools.mjs）。直接调用会抛错、把第 4 节剩下的断言全截断，
  // 比"少了三条断言"更糟。导出不在就跳过并留痕，别让它继续冒充崩溃。
  if (typeof canonicalMod.injectToolCatalog === 'function') {
    const fakeCatalog = '# tool-catalog | tools=1\nqq_demo — 示例用途｜参数: key*, page';
    const basePrompt = '工具说明\n【操作即动作，不是 API】\n行事准则正文';
    const injected = canonicalMod.injectToolCatalog(basePrompt, fakeCatalog);
    ok(injected.includes(canonicalMod.TOOL_CATALOG_MARKER)
      && injected.indexOf(canonicalMod.TOOL_CATALOG_MARKER) < injected.indexOf('【操作即动作'),
    '按需工具目录注入在行事准则之前');
    ok(!injected.includes('# tool-catalog') && canonicalMod.injectToolCatalog(injected, fakeCatalog) === injected,
      '目录生成注释不进提示词，重复注入幂等');
    ok(canonicalMod.injectToolCatalog(basePrompt, '') === basePrompt, '目录文件缺失/为空时提示词原样不动');
  } else {
    console.log('⏭ 跳过：按需工具目录注入已不在守卫模块导出里（改由 test-mcp-lazy-tools.mjs 守）');
  }
}

console.log('## 5. 每个插件行的 name 必须能从 profile 目录真实解析到');
// 为什么加这一段（PRESET_RESOLVE_20261227）：2026-12-27 一整天群/私聊 preset 起不来，
// DSH 只报 `agent-preset/invalid: compaction-basic (her-compaction): never started`。
// 根因是 preset 里写裸名 her-compaction，而那个包在 profiles/desktop/local-plugins/、
// 不在 profile/node_modules —— 前面 4 节全绿也拦不住，因为第 3 节只判「名字是不是裸的」，
// 不判「裸名解析不解析得到」。这里用文件系统把 DSH 运行期的同一判据提前钉死。
{
  const PROFILE_DIR = process.env.DSH_PROFILE
    || path.join(os.homedir(), '.dsh', 'profiles', 'desktop');
  const nm = path.join(PROFILE_DIR, 'node_modules');
  // 递归收集所有带 name 的行（group 行的子行在 config 数组里）。
  const collectNames = (rows, out = []) => {
    for (const r of rows ?? []) {
      if (typeof r?.name === 'string' && r.name) out.push({ id: r?.id ?? '?', name: r.name });
      if (Array.isArray(r?.config)) collectNames(r.config, out);
    }
    return out;
  };
  // preset 子行按 profile 目录解析：@scope/pkg 取两级包名，其余取第一段；
  // 带子路径的（qq-agent-presets/qq-tool-restrict.mjs）连子路径一起要求存在。
  const resolvesFromProfile = (spec) => {
    const parts = spec.split('/');
    const pkgName = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    const rest = spec.startsWith('@') ? parts.slice(2) : parts.slice(1);
    const pkgDir = path.join(nm, pkgName);
    if (!fs.existsSync(pkgDir)) return false;
    return rest.length === 0 || fs.existsSync(path.join(pkgDir, ...rest));
  };
  if (!fs.existsSync(nm)) {
    console.log(`⏭ 跳过：本机没有 profile/node_modules（${nm}），这项只在装了 DSH 的机器上判`);
  } else {
    for (const name of PRESETS) {
      const row = load(patchFileFor(name))[0].insert[0];
      for (const plugin of collectNames(row.config.plugins)) {
        // 平台包（@deepseek-ai/*）由 DSH 内置解析、cordis:* 是虚拟 group 名，这两类跳过；
        // 其余裸名（her-*、qq-agent-presets/*，以及将来任何第三方裸名）一律要求能从
        // profile/node_modules 解析到——解析不到就会在运行期 never started，且只在运行时暴露。
        if (plugin.name.startsWith('@deepseek-ai/') || plugin.name.startsWith('cordis:')) continue;
        ok(resolvesFromProfile(plugin.name),
          `${name}: ${plugin.id} 的 name "${plugin.name}" 能从 profile/node_modules 解析到`
          + '（解析不到 = 建会话时 never started，改法见 README 的 her-* link 约定）');
      }
    }
  }
}

console.log('## 6. 剪枝阈值钉死：三个 preset 的 tool-result-pruner 必须是 8192/4096/1024');
{
  // 社区默认是 50000/45000/2000 —— 剪完还留 47000 字符，等于不剪（2026-12-27 实测
  // 上线一整天 prunes=0）。这里把生效值钉死，谁改回默认或顺手覆盖，提交前就会红。
  const WANT = { thresholdChars: 8192, headChars: 4096, tailChars: 1024 };
  // tool-result-pruner 不是顶层行：它挂在 `- id: compaction`（cordis:group）的 config 数组里，
  // 和 compaction-basic / command-compact 同级。所以要递归进 group 子行找。
  const findRow = (rows, id) => {
    for (const r of rows ?? []) {
      if (r?.id === id) return r;
      if (Array.isArray(r?.config)) {
        const hit = findRow(r.config, id);
        if (hit) return hit;
      }
    }
    return null;
  };
  for (const name of PRESETS) {
    const rows = load(path.join(REPO_ROOT, 'dsh', 'agent-presets', name, 'agent.cordis.yml'));
    const pruner = findRow(rows, 'tool-result-pruner');
    ok(pruner !== null, `${name}: 有 tool-result-pruner 行`);
    const cfg = pruner?.config ?? {};
    ok(cfg.thresholdChars === WANT.thresholdChars && cfg.headChars === WANT.headChars && cfg.tailChars === WANT.tailChars,
      `${name}: 剪枝阈值 = ${WANT.thresholdChars}/${WANT.headChars}/${WANT.tailChars}`
      + `（实际 ${cfg.thresholdChars}/${cfg.headChars}/${cfg.tailChars}；默认 50000/45000/2000 等于不剪）`);
  }
}

console.log(failures === 0 ? '\n✅ agent preset patch 契约通过' : `\n❌ ${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
