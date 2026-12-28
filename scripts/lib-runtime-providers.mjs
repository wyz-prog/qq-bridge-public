#!/usr/bin/env node
// lib-runtime-providers.mjs — 探测「哪些 provider 由已装插件在运行期注册」（2026-12-02）。
//
// 为什么要有它：`llm-pi-ai.providers` 静态表只列 DSH 本体认识的 provider，
// 而插件可以在进程内注册自己的 provider（router / raccoon / loomy / qoder …）。
// 校验脚本若只查静态表，就会把**正常档**判成「provider 未定义」——
// 现场 2026-12-02：家会话默认模型是 raccoon/sn-sensenova-6-8-flash
//（dsh-our-free-model 插件注册，256K 窗口、免费、支持图片），
// G6 却报「provider raccoon 未在 llm-pi-ai.providers 里定义」，把真回归淹掉。
//
// 为什么不用硬编码白名单：脚本原本就有 RUNTIME_PROVIDERS 集合，
// 但那是手工维护的 —— 插件增删/改名后就会漂移（这正是它上一任踩过的坑）。
// 现在改成**从已装插件的实际代码里探测**：装了就有，没装就没有，
// 不依赖任何人工名单，也不会对没装的插件放行。
//
// 探测口径（三种注册写法，实测覆盖本机全部运行期 provider）：
//   ① registerAdapter(['router', ...])   —— dsh-router-core/lib/index.js
//   ② { id: 'raccoon', providerId: 'llm-raccoon', ... } —— dsh-our-free-model/src/plugins.js
//   ③ { providerId: 'llm-x', id: 'x', ... } —— 同上但字段顺序相反
//
// 只读，不改任何状态。用法：
//   import { runtimeProviders } from './lib-runtime-providers.mjs'
//   node scripts/lib-runtime-providers.mjs   # 打印探测结果
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROFILE = process.env.DSH_PROFILE || 'desktop';
const NM_ROOT = path.join(os.homedir(), '.dsh', 'profiles', PROFILE, 'node_modules');

/** pnpm 用软链：readdirSync 的 isDirectory() 对软链返回 false，必须 statSync 跟随。 */
function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/**
 * 探测运行期注册的 provider → Map<providerId, 来源文件>。
 * 只扫 dsh-* 开头的插件包（含 @scope/dsh-*），不扫其它依赖，代价可控。
 */
export function runtimeProviders({ nmRoot = NM_ROOT } = {}) {
  const found = new Map();
  const note = (id, src) => { if (id && !found.has(id)) found.set(id, src); };
  const scanTree = (dir, label, depth) => {
    if (depth > 5) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (isDir(p)) {
        if (/^(node_modules|\.git|dist|build)$/.test(e.name)) continue;
        if (e.name === '.ignored') continue;   // npm 升级残留的临时目录，里面的插件可能已被替换
        scanTree(p, `${label}/${e.name}`, depth + 1);
        continue;
      }
      if (!/\.(js|mjs|cjs)$/.test(e.name)) continue;
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      if (!st.isFile() || st.size > 8_000_000) continue;
      let t = '';
      try { t = fs.readFileSync(p, 'utf8'); } catch { continue; }
      const src = `${label}/${e.name}`;
      for (const m of t.matchAll(/registerAdapter\s*\(\s*\[\s*['\"]([a-zA-Z0-9_-]+)['\"]/g)) note(m[1], src);
      for (const m of t.matchAll(/\{\s*id:\s*['\"]([a-zA-Z0-9_-]+)['\"]\s*,\s*providerId:\s*['\"]([a-zA-Z0-9_-]+)['\"]/g)) note(m[1], src);
      for (const m of t.matchAll(/\{\s*providerId:\s*['\"]([a-zA-Z0-9_-]+)['\"]\s*,\s*id:\s*['\"]([a-zA-Z0-9_-]+)['\"]/g)) note(m[2], src);
    }
  };
  let ents = [];
  try { ents = fs.readdirSync(nmRoot, { withFileTypes: true }); } catch { return found; }
  for (const e of ents) {
    if (e.name.startsWith('@')) {
      let scoped = [];
      try { scoped = fs.readdirSync(path.join(nmRoot, e.name), { withFileTypes: true }); } catch { continue; }
      for (const s of scoped) {
        if (!/^dsh-/.test(s.name)) continue;
        scanTree(path.join(nmRoot, e.name, s.name), `${e.name}/${s.name}`, 0);
      }
      continue;
    }
    if (!/^dsh-/.test(e.name)) continue;
    scanTree(path.join(nmRoot, e.name), e.name, 0);
  }
  return found;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\//, ''))) {
  const m = runtimeProviders();
  for (const [k, v] of [...m].sort()) console.log(`${k.padEnd(20)} <= ${v}`);
  console.log(`\n共 ${m.size} 个运行期注册的 provider`);
}
