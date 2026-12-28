#!/usr/bin/env node
/**
 * check-bundle-manifest.mjs — bundle 清单一致性自检（堵「单测绿 ≠ 挂载」盲区）。
 *
 * 背景：2026-12-11 大收口提交重写 plugins/qq-agent-presets/package.json 时，
 * profile 级的 loop-guard.patch.yml 被挤出 dsh.bundle.patch，熔断插件静默下线；
 * 而模块单测直接 import 插件、喂假 ctx，不读 manifest，挂载层缺失测不出来，全绿。
 * 这个脚本把注册层钉进 CI：
 *
 * 断言：
 *  1. dsh.bundle.patch 列出的每个 patch 文件都在盘上（支持字符串或数组两种形态）；
 *  2. 每个 patch.yml 里 name 引用的 bundle 内 .mjs 都在盘上，且被 files[] 覆盖；
 *  3. files[] 显式条目都在盘上；glob 至少匹配到一个文件；
 *  4. name 为包名自引（走 package.json main 入口）、file:/// 绝对 URL、非 .mjs 引用，
 *     不做 bundle 内路径解析。
 *
 * 退出码：任一 FAIL → 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS = path.join(ROOT, 'plugins');

let bad = 0;
const ok = (cond, name, extra = '') => {
  if (cond) console.log(`  OK   ${name}${extra ? ' — ' + extra : ''}`);
  else { bad++; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

/** 最小 glob：`*` 匹配除 `/` 外任意字符，`**` 匹配任意层级。 */
function globToRe(glob) {
  const parts = glob.split('/').map((seg) => {
    if (seg === '**') return '.*';
    return seg
      .split('*')
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]*');
  });
  return new RegExp(`^${parts.join('/')}$`);
}

function listFiles(dir, base = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...listFiles(path.join(dir, ent.name), rel));
    else out.push(rel);
  }
  return out;
}

function collectNames(node, acc) {
  if (Array.isArray(node)) { node.forEach((n) => collectNames(n, acc)); return; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'name' && typeof v === 'string') acc.push(v);
      else collectNames(v, acc);
    }
  }
}

for (const dirEnt of fs.readdirSync(PLUGINS, { withFileTypes: true })) {
  if (!dirEnt.isDirectory()) continue;
  const dir = path.join(PLUGINS, dirEnt.name);
  const pj = path.join(dir, 'package.json');
  if (!fs.existsSync(pj)) continue;
  const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'));
  console.log(`## ${pkg.name}`);

  const files = Array.isArray(pkg.files) ? pkg.files : [];
  const bundle = pkg.dsh?.bundle?.patch;
  const patchList = Array.isArray(bundle) ? bundle : bundle ? [bundle] : [];
  const filesRe = files.map((f) => ({ entry: f, re: globToRe(f) }));
  const covered = (sub) => files.some((f) => f === sub) || filesRe.some(({ re }) => re.test(sub));
  const allFiles = listFiles(dir);

  // 1. bundle.patch 条目文件存在
  for (const rel of patchList) {
    ok(fs.existsSync(path.join(dir, rel)), `bundle.patch 存在: ${rel}`);
  }

  // 2. patch.yml 内 name 引用的 bundle 内 .mjs：在盘上 + 被 files[] 覆盖
  for (const rel of patchList) {
    const f = path.join(dir, rel);
    if (!fs.existsSync(f)) continue;
    let doc;
    try { doc = yaml.load(fs.readFileSync(f, 'utf8')); }
    catch (e) { ok(false, `${rel} YAML 解析`, e.message); continue; }

    const names = [];
    collectNames(doc, names);
    for (const name of [...new Set(names)]) {
      if (!name.endsWith('.mjs')) continue; // 包名自引 / file:/// / 非脚本入口
      let sub;
      if (name.startsWith('./')) sub = name.slice(2);
      else if (name.startsWith(`${pkg.name}/`)) sub = name.slice(pkg.name.length + 1);
      else { ok(false, `${rel} 引用 ${name}`, '无法解析为 bundle 内路径'); continue; }
      ok(fs.existsSync(path.join(dir, sub)), `${rel} → ${sub} 在盘上`);
      ok(covered(sub), `${sub} 被 files[] 覆盖`);
    }
  }

  // 3. files[] 显式条目存在；glob 有命中
  for (const entry of files) {
    if (entry.includes('*')) {
      const hits = allFiles.filter((f) => globToRe(entry).test(f));
      ok(hits.length > 0, `files[] glob 有命中: ${entry}`, `${hits.length} 个`);
    } else {
      ok(fs.existsSync(path.join(dir, entry)), `files[] 显式文件存在: ${entry}`);
    }
  }
}

console.log(`\n结果：${bad === 0 ? '全部通过' : `${bad} 条失败`}`);
if (bad > 0) process.exitCode = 1;
