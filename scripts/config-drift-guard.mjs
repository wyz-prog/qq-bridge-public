#!/usr/bin/env node
// 配置漂移守卫：模型链 / 压缩阈值 / 注入轮数被悄悄改，是「先问再做」条款里最难拦的一类。
//
// AGENTS.md 写着改这些要先问，但配置不在 git 里（config.json 被 .gitignore 排除），
// 提交闸看不见它，改完也不会留下任何痕迹——这才是漏洞：不是没人想管，是根本没有记录。
//
// 做法：把「敏感键的当前值」记成一张快照（state/config-guard.json，只存摘要不存 token），
// 之后 `--check` 一比对就知道哪几个键动了；确认过要改（问过人）就 `--ack "理由"` 刷快照。
// 状态三态：unsnapshotted（从没记过）/ clean（没变）/ drifted（变了，列出键名）。
//
// 用法：
//   node scripts/config-drift-guard.mjs --check
//   node scripts/config-drift-guard.mjs --snapshot      # 首次建快照
//   node scripts/config-drift-guard.mjs --ack "老大同意把私聊链阈值调到 X"
import crypto from 'node:crypto';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PROTECTED_PATHS = [
  'dsh.model',
  'dsh.modelChain',
  'dsh.privateChain',
  'dsh.internalChain',
  'dsh.housekeepingChain',
  'dsh.modelChainByKey',
  'dsh.modelOverrides',
  'dsh.tierRpm',
  'dsh.providerRpm',
  'dsh.tierConcurrency',
  'compactionGuard.enabled',
  'compactionGuard.ratio',
  'compactionGuard.minContext',
];

const SECRET_KEY = /token|secret|cookie|password|apikey|^Bearer /i;

export function dig(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** 只留结构摘要：对象/数组按「键序 + 长度」压成一行字，避免快照把整条链原文抄一遍。 */
export function digest(value) {
  if (value === undefined || value === null) return 'absent';
  if (typeof value !== 'object') {
    const s = String(value);
    return SECRET_KEY.test(s) ? 'redacted' : s.length > 120 ? `${s.slice(0, 120)}…(${s.length})` : s;
  }
  const keys = Object.keys(value);
  const json = JSON.stringify(value);
  return `${Array.isArray(value) ? 'array' : 'object'}(${keys.length}) ${crypto.createHash('sha1').update(json).digest('hex').slice(0, 12)}`;
}

export function snapshotOf(config, paths = PROTECTED_PATHS) {
  const out = {};
  for (const p of paths) out[p] = digest(dig(config, p));
  return out;
}

/**
 * 比对快照与当前配置。
 * @param {object} config 当前 config 对象
 * @param {object|null} prev 上次快照（无则 unsnapshotted）
 */
export function driftOf(config, prev, paths = PROTECTED_PATHS) {
  const now = snapshotOf(config, paths);
  if (!prev || !prev.keys) return { status: 'unsnapshotted', changed: [], now };
  const changed = [];
  for (const p of paths) {
    const a = prev.keys[p];
    const b = now[p];
    if (a !== b) changed.push({ key: p, from: a ?? 'absent', to: b });
  }
  return { status: changed.length ? 'drifted' : 'clean', changed, now };
}

export function stateFileOf(root = ROOT) {
  return path.join(root, 'state', 'config-guard.json');
}

function main() {
  const argv = process.argv.slice(2);
  const rootArg = argv.find((a) => a.startsWith('--root='));
  const root = rootArg ? path.resolve(rootArg.slice('--root='.length)) : ROOT;
  const fileArg = argv.find((a) => a.startsWith('--config='));
  const configPath = fileArg ? path.resolve(fileArg.slice('--config='.length)) : path.join(root, 'config.json');
  const sf = stateFileOf(root);

  if (!fs.existsSync(configPath)) {
    console.log(`[config-guard] 跳过：本机没有 ${configPath}`);
    process.exit(0);
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  let prev = null;
  try {
    prev = JSON.parse(fs.readFileSync(sf, 'utf8'));
  } catch {
    prev = null;
  }

  const save = (note) => {
    fs.mkdirSync(path.dirname(sf), { recursive: true });
    const payload = { at: Date.now(), iso: new Date().toISOString(), note: note || '', keys: snapshotOf(config) };
    fs.writeFileSync(sf, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    return payload;
  };

  if (argv.includes('--snapshot')) {
    save('首建快照');
    console.log(`[config-guard] ✓ 快照已记 ${PROTECTED_PATHS.length} 个敏感键（${sf}）`);
    process.exit(0);
  }
  if (argv.includes('--ack')) {
    const note = argv[argv.indexOf('--ack') + 1];
    if (!note || note.startsWith('--')) {
      console.error('[config-guard] --ack 要跟一句理由（谁同意的、改成什么）');
      process.exit(2);
    }
    save(note);
    console.log(`[config-guard] ✓ 已确认并刷新快照：${note}`);
    process.exit(0);
  }

  const d = driftOf(config, prev);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ status: d.status, changed: d.changed, at: prev?.iso || null }, null, 2));
    process.exit(d.status === 'drifted' ? 1 : 0);
  }
  if (d.status === 'unsnapshotted') {
    console.log('[config-guard] 还没建过快照（跑 --snapshot）');
    process.exit(0);
  }
  if (d.status === 'clean') {
    console.log(`[config-guard] ✓ 敏感键没变（${PROTECTED_PATHS.length} 个，对比 ${prev.iso.slice(0, 16)}）`);
    process.exit(0);
  }
  console.log(`[config-guard] ✗ ${d.changed.length} 个敏感键变了（对比 ${prev.iso.slice(0, 16)}）：`);
  for (const c of d.changed) console.log(`  · ${c.key}: ${c.from} → ${c.to}`);
  console.log('  确认是「问过人再改」就跑：node scripts/config-drift-guard.mjs --ack "谁同意、改成什么"');

  // 提交口用：说明里提到这一笔动了配置（写了 config / 键名任意一段），就算「报备过」，放行；
  // 一个字没提 = 悄悄改阈值，拦下来。这样正常改配置不会被卡死，暗改才会红。
  if (argv.includes('--require-ack-in-batch')) {
    // 2026-12-19 实测：config.json 在 .gitignore 里（第 7 行），本笔提交根本带不走它。
    // 而 dsh.internalChain / housekeepingChain 是 DSH 运行时按账号轮换自己写回的，
    // 结果每一笔提交都被拦，所有人都得在批次说明里编一句「本笔没改配置」才过得去——
    // 闸没防住暗改，只教人写套话。判据改成对准真正要防的对象：本笔暂存了配置文件才需要报备。
    // 注意 cwd 必须是配置根（--root），不是脚本自己所在的仓库：测试用临时目录跑，
    // 拿本仓的暂存区去判会读到完全无关的内容（2026-12-19 CI 上 test-config-drift-guard 就是这么红的）。
    const staged = spawnSync(GIT_BIN, ['diff', '--cached', '--name-only'], { cwd: root, encoding: 'utf8', windowsHide: true });
    const stagedConfig = (staged.stdout || '').split(/\r?\n/).filter((f) => f && /(^|\/)config(\.[\w-]+)?\.json$|\.config\.(json|mjs|js)$/.test(f));
    if (staged.status === 0 && !stagedConfig.length) {
      console.log('[config-guard] · 本笔没暂存配置文件（config.json 本身也不入库），漂移与本笔无关：提醒不拦');
      process.exit(0);
    }
    let batch = '';
    try {
      batch = fs.readFileSync(process.env.COMMIT_BATCH || '', 'utf8');
    } catch {
      batch = '';
    }
    const mentions = /config/i.test(batch) || d.changed.some((c) => batch.includes(c.key.split('.').pop()));
    if (mentions) {
      console.log('[config-guard] ✓ 本批说明里提到了配置改动，放行（记得 `--ack` 刷快照）');
      process.exit(0);
    }
    console.log('[config-guard] ✗ 本批说明没提配置改动：要么在 COMMIT_BATCH 的 why/how 里写清，要么 --ack 记账');
    process.exit(1);
  }
  process.exit(argv.includes('--check') ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();