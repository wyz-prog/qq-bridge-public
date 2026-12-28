#!/usr/bin/env node
// dsh-profile-guard.mjs — 防 DSH 自愈把 profile 的插件挂载清单清空。
//
// 背景（2026-10-30 事故，见 knowledge-base/cases/20261030-dsh-welcome-cookie-overflow.md）：
// DSH 崩溃后的自愈会重写 `~/.dsh/profiles/desktop/package.json`，把 `dsh.profile.bundles`
// 从十几个插件削成只剩 dsh-base / dsh-web-app 两项，插件文件还在 node_modules 里、
// 但**不再被挂载**——界面上就是"插件全没了"。cordis.patch.yml 同一次自愈里还会被清空。
//
// 本脚本在 **DSH 进程全关之后、拉起之前** 运行（restart-dsh-when-idle.mjs 已挂载），
// 逐条核对后补回。只补不删：不会移除你自己加的条目。
//
// 用法：
//   node scripts/dsh-profile-guard.mjs            # 检查并修复
//   node scripts/dsh-profile-guard.mjs --dry-run  # 只报告
//   node scripts/dsh-profile-guard.mjs --profile desktop

import fs from 'node:fs';
import path from 'node:path';

const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
const CORE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const profileIdx = argv.indexOf('--profile');
const PROFILE = profileIdx >= 0 ? argv[profileIdx + 1] : 'desktop';

const profileDir = path.join(DSH_HOME, 'profiles', PROFILE);
const pkgFile = path.join(profileDir, 'package.json');
const patchFile = path.join(profileDir, 'cordis.patch.yml');

const log = (msg) => console.log(`[profile-guard] ${msg}`);

/** 插件包才该进 bundles：有 dsh.bundle 声明（纯 patch 包也算）。 */
function isBundlePackage(name) {
  const pj = path.join(profileDir, 'node_modules', name, 'package.json');
  try {
    const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
    return Boolean(j?.dsh?.bundle);
  } catch {
    return false;
  }
}

/** 读文本并去掉 UTF-8 BOM：DSH 启动时对 profile package.json 直接 JSON.parse，
 *  带 BOM 会抛 "Unexpected token '﻿'"，整个桌面端起不来（2026-11-21 17:42 事故）。 */
function readJsonText(file) {
  const raw = fs.readFileSync(file, 'utf8');
  if (raw.charCodeAt(0) !== 0xFEFF) return raw;
  const clean = raw.slice(1);
  fs.writeFileSync(file, clean, 'utf8');
  log(`已去掉 ${path.basename(file)} 的 UTF-8 BOM（否则 DSH 启动会 JSON.parse 崩溃）`);
  return clean;
}

function backup(file) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
  const dest = `${file}.bak-guard-${stamp}`;
  fs.copyFileSync(file, dest);
  return dest;
}

function fixBundles() {
  if (!fs.existsSync(pkgFile)) {
    log(`跳过：没有 ${pkgFile}`);
    return;
  }
  let pkg;
  try {
    pkg = JSON.parse(readJsonText(pkgFile));
  } catch (e) {
    log(`❗ package.json 解析失败，不敢动：${e.message}`);
    return;
  }

  const deps = Object.keys(pkg.dependencies || {});
  const pluginDeps = deps.filter(isBundlePackage);
  const before = Array.isArray(pkg.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];

  // 保留原有顺序，再补缺失的；QQ 两条固定压尾（preset 依赖工具面先就绪）
  const wanted = [];
  for (const name of [...CORE_BUNDLES, ...before.filter((x) => !CORE_BUNDLES.includes(x)), ...pluginDeps]) {
    if (!wanted.includes(name)) wanted.push(name);
  }
  const missing = wanted.filter((x) => !before.includes(x));

  if (!missing.length) {
    log(`bundles 完整（${wanted.length} 项），无需修复`);
    return;
  }

  log(`❗ 发现 ${missing.length} 个插件未挂载：${missing.join(', ')}`);
  if (DRY) {
    log('--dry-run：未写入');
    return;
  }
  const bak = backup(pkgFile);
  pkg.dsh = pkg.dsh || {};
  pkg.dsh.profile = pkg.dsh.profile || {};
  pkg.dsh.profile.bundles = wanted;
  fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  log(`已补回（备份：${path.basename(bak)}），现共 ${wanted.length} 项`);
}

/** 自愈还会把 patch 清空（11370B → 217B）。只在"明显被清空"时从最新备份还原。 */
function fixPatch() {
  if (!fs.existsSync(patchFile)) return;
  const size = fs.statSync(patchFile).size;
  if (size >= 1000) return; // 正常大小，不动

  log(`❗ cordis.patch.yml 只剩 ${size}B，疑似被清空`);
  if (DRY) {
    log('--dry-run：未还原');
    return;
  }
  const candidates = fs
    .readdirSync(profileDir)
    .filter((f) => f.startsWith('cordis.patch.yml.bak'))
    .map((f) => ({ f, size: fs.statSync(path.join(profileDir, f)).size }))
    .filter((x) => x.size > 5000)
    .sort((a, b) => b.size - a.size);
  if (!candidates.length) {
    log('没有可用备份，跳过（请手工核对）');
    return;
  }
  const best = candidates[0];
  const bak = backup(patchFile);
  fs.copyFileSync(path.join(profileDir, best.f), patchFile);
  log(`已从 ${best.f}（${best.size}B）还原（被清空的那份备份为 ${path.basename(bak)}）`);
}

try {
  log(`profile=${PROFILE}`);
  fixBundles();
  fixPatch();
} catch (e) {
  // 守卫失败绝不阻塞 DSH 启动
  log(`跳过（${String(e?.message ?? e).slice(0, 160)}）`);
}
