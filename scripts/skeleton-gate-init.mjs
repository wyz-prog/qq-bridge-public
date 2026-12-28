#!/usr/bin/env node
/**
 * skeleton-gate-init.mjs —— 把「整机就绪闸」装进任意项目（2026-12-28）
 *
 * 为什么要有这个：skeleton-gate 解决的是"每个模块都做完了、整机接不上"，
 * 但那个问题恰恰发生在新系统开工第一天——等做完了再回头补闸，债已经欠下了。
 * 所以把"装闸"压成一条命令：新项目落地当天跑一次，后面每笔提交前跑 npm run readiness。
 *
 * 做三件事（幂等，重复跑不覆盖已有内容）：
 *   1. 复制 scripts/skeleton-gate.mjs（闸本体，自带 --root 所以不绑定本仓）
 *   2. 生成空的 scripts/entry-registry.json（入口登记表，knownOrphans 从 0 开始）
 *   3. 在 package.json 里加 scripts.readiness（没有 package.json 就建一份最小骨架）
 *
 * 用法：
 *   node scripts/skeleton-gate-init.mjs --target=/srv/新项目
 *   node scripts/skeleton-gate-init.mjs --target=/srv/新项目 --force   # 覆盖已存在的闸
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function init(target, opts = {}) {
  const root = path.resolve(String(target || ''));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`目标目录不存在：${root}`);
  }
  const result = { root, copied: false, registry: false, pkgScript: false, notes: [] };

  const srcGate = path.join(HERE, 'skeleton-gate.mjs');
  const dstGate = path.join(root, 'scripts', 'skeleton-gate.mjs');
  if (fs.existsSync(dstGate) && !opts.force) {
    result.notes.push('scripts/skeleton-gate.mjs 已存在，跳过（要更新用 --force）');
  } else {
    fs.mkdirSync(path.dirname(dstGate), { recursive: true });
    fs.copyFileSync(srcGate, dstGate);
    result.copied = true;
  }

  const dstReg = path.join(root, 'scripts', 'entry-registry.json');
  if (fs.existsSync(dstReg) && !opts.force) {
    result.notes.push('scripts/entry-registry.json 已存在，保留原内容');
  } else {
    const seed = {
      updated: new Date().toISOString().slice(0, 10),
      entries: [],
      knownOrphans: [],
    };
    fs.writeFileSync(dstReg, JSON.stringify(seed, null, 2) + '\n', 'utf8');
    result.registry = true;
  }

  const pkgPath = path.join(root, 'package.json');
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch { pkg = null; }
  if (!pkg || typeof pkg !== 'object') {
    pkg = { name: path.basename(root), version: '0.0.0', type: 'module', main: 'src/index.js' };
    result.notes.push('没有 package.json，已建一份最小骨架（main 指向 src/index.js，按实际入口改）');
  }
  pkg.scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  if (!pkg.scripts.readiness) {
    pkg.scripts.readiness = 'node scripts/skeleton-gate.mjs';
    result.pkgScript = true;
  }
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  return result;
}

const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (IS_MAIN) {
  const argv = process.argv.slice(2);
  const flag = (n, d = null) => {
    const hit = argv.find((a) => a === `--${n}` || a.startsWith(`--${n}=`));
    if (!hit) return d;
    const eq = hit.indexOf('=');
    return eq === -1 ? true : hit.slice(eq + 1);
  };
  const target = flag('target');
  if (!target) {
    console.error('用法：node scripts/skeleton-gate-init.mjs --target=<项目目录> [--force]');
    process.exit(2);
  }
  try {
    const r = init(target, { force: Boolean(flag('force')) });
    console.log(`已装到 ${r.root}`);
    console.log(`  闸本体 ${r.copied ? '已复制' : '跳过'} ｜ 登记表 ${r.registry ? '已生成' : '跳过'} ｜ package.json 脚本 ${r.pkgScript ? '已加 readiness' : '已有'}`);
    for (const n of r.notes) console.log(`  ! ${n}`);
    console.log('  下一步：npm run readiness（先看红项），再照提示补入口/接孤儿/加一条 e2e');
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
}
