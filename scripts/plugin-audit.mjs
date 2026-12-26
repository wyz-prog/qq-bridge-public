#!/usr/bin/env node
/**
 * 插件体检：把各层 patch 里实际挂载的行 id 全部收集起来，找重复挂载 / 悬空引用。
 * 只读，不改任何文件。
 */
import fs from 'node:fs';
import path from 'node:path';

const PROFILE = '/home/user/.dsh/profiles/desktop';
const pkg = JSON.parse(fs.readFileSync(path.join(PROFILE, 'package.json'), 'utf8'));

const rows = []; // {id, src}
const idRe = /^\s*-?\s*id:\s*([A-Za-z0-9_@/.-]+)/gm;

function collectPatch(file, src) {
  if (!fs.existsSync(file)) return [];
  const txt = fs.readFileSync(file, 'utf8');
  const ids = [...txt.matchAll(idRe)].map((m) => m[1]);
  for (const id of ids) rows.push({ id, src });
  return ids;
}

// 1) 每个依赖自带的 bundle patch
const details = [];
for (const p of Object.keys(pkg.dependencies || {})) {
  const pj = path.join(PROFILE, 'node_modules', p, 'package.json');
  if (!fs.existsSync(pj)) {
    details.push({ p, state: '缺包' });
    continue;
  }
  const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
  const b = j.dsh && j.dsh.bundle && j.dsh.bundle.patch;
  const patches = b ? (Array.isArray(b) ? b : [b]) : [];
  let missing = [];
  let ids = [];
  for (const rel of patches) {
    const fp = path.join(PROFILE, 'node_modules', p, rel);
    if (!fs.existsSync(fp)) {
      missing.push(rel);
      continue;
    }
    ids = ids.concat(collectPatch(fp, p));
  }
  // 模块入口能否解析（纯 bundle 包允许没有入口）
  let entryOk = true;
  try {
    const req = (await import('node:module')).createRequire(path.join(PROFILE, 'noop.js'));
    req.resolve(p);
  } catch {
    entryOk = false;
  }
  details.push({ p, ver: j.version, patches: patches.length, missing, ids, entryOk });
}

// 2) 用户层 patch
const userIds = collectPatch(path.join(PROFILE, 'cordis.patch.yml'), 'cordis.patch.yml');

// 重复 id
const map = new Map();
for (const r of rows) {
  if (!map.has(r.id)) map.set(r.id, new Set());
  map.get(r.id).add(r.src);
}
const dup = [...map.entries()].filter(([, s]) => s.size > 1);

console.log('== 依赖清单 ==');
for (const d of details) {
  const flag = d.state === '缺包' ? '✗ 缺包' : d.missing.length ? '✗ patch 缺失' : '✓';
  console.log(
    `${flag} ${d.p.padEnd(38)} ${(d.ver || '').padEnd(10)} patch=${d.patches} 挂载行=${(d.ids || []).length}` +
      (d.missing.length ? ` 缺:${d.missing.join(',')}` : '')
  );
}

console.log('\n== 重复挂载 ==');
if (!dup.length) console.log('无');
for (const [id, s] of dup) console.log(`${id}  <-  ${[...s].join(' + ')}`);

console.log('\n== 用户层 patch 行 ==');
console.log(userIds.length ? [...new Set(userIds)].join(', ') : '(空)');

// 3) package.json 里声明但没被任何 patch 挂载的依赖（可能只是纯 bundle / 未启用）
const mounted = new Set(rows.map((r) => r.src));
const withPatch = details.filter((d) => d.patches > 0).map((d) => d.p);
const notMounted = withPatch.filter((p) => !mounted.has(p));
console.log('\n== 有 patch 但没解析到行（可疑） ==');
console.log(notMounted.length ? notMounted.join('\n') : '无');
