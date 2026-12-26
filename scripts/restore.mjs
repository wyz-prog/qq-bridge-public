#!/usr/bin/env node
// 从备份包恢复（2026-11-17）
//
// ── 为什么单独一个脚本，而不是"解压就行" ────────────────────────────────────
// 包里全是小吉的命根子：宪法、人格、记忆库、情绪与好感账本、会话状态。
// 手动解压有两个真实的坑：
//   ① 解错地方就把现役目录覆盖了（旧机器的包盖到新机器上，等于自杀）；
//   ② 解到一半失败，留下半个 state 目录，桥起不来又看不出哪儿坏了。
// 这个脚本把这两件事都先挡住：先解到旁边的临时目录，验完再整体搬过去；
// 目标目录非空时一律拒绝，除非你明确 --force。
//
// ── 安全 ────────────────────────────────────────────────────────────────────
// 包内每个路径都过 isSafeEntryName：拒绝绝对路径、盘符、任何 `..` 段。
// 备份包本质是"从别处来的文件"，哪怕是自己打的，也不给 zip slip 留口子。
//
// 用法：
//   node scripts/restore.mjs --file D:/qq-bridge/backups/bridge-hot-2026xxxx.zip --to D:/qq-bridge-new
//   node scripts/restore.mjs --file <zip> --to <dir> --force     # 目标非空也恢复（覆盖同名文件）
//   node scripts/restore.mjs --file <zip> --list                 # 只看包里有什么，不解压
//   node scripts/restore.mjs --file <zip> --to <dir> --dry-run    # 只检查，不落盘

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipIndex, extractEntry, isSafeEntryName, crc32 } from './lib/zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.QQ_BRIDGE_ROOT || path.join(HERE, '..'));

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d = '') => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

// manifest 里存的是 UTC ISO，直接打印会差 8 小时，让人以为拿错包了。
function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN', { hour12: false });
}

function die(msg, code = 1) {
  console.error(`✗ ${msg}`);
  process.exit(code);
}

function readManifest(zipPath) {
  try {
    const { entries, buf } = readZipIndex(zipPath);
    const m = entries.find((e) => e.name === 'BACKUP-MANIFEST.json');
    if (!m) return { entries, buf, manifest: null };
    const text = extractEntry(buf, m).toString('utf8');
    return { entries, buf, manifest: JSON.parse(text) };
  } catch (error) {
    die(`读不了这个包：${error.message}`);
  }
}

function dirHasContent(dir) {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function main() {
  const file = path.resolve(val('--file'));
  if (!val('--file')) die('缺 --file <备份包.zip>');
  if (!fs.existsSync(file)) die(`找不到备份包：${file}`);

  const { entries, buf, manifest } = readManifest(file);
  const files = entries.filter((e) => !e.name.endsWith('/'));

  // ── 先验包，再看它想写到哪 ──────────────────────────────────────────────
  if (!files.length) die('包里没有文件');

  const unsafe = files.filter((e) => !isSafeEntryName(e.name));
  if (unsafe.length) {
    die(`包里有 ${unsafe.length} 个不安全的路径（绝对路径 / .. 越级），拒绝解压：\n  ${unsafe.slice(0, 5).map((e) => e.name).join('\n  ')}`);
  }

  if (has('--list')) {
    console.log(`包：${file}`);
    console.log(`文件：${files.length} 个，压缩后 ${(fs.statSync(file).size / 1048576).toFixed(2)} MB`);
    if (manifest) {
      console.log(`打于：${when(manifest.createdAt)}  模式：${manifest.mode}  源 ${(manifest.bytes / 1048576).toFixed(1)} MB`);
      if (manifest.git) console.log(`代码版本：${manifest.git}`);
      if (manifest.missing?.length) console.log(`当时就缺：${manifest.missing.join('、')}`);
    }
    const top = {};
    for (const e of files) {
      const k = e.name.includes('/') ? e.name.split('/')[0] : '(根目录文件)';
      top[k] = (top[k] || 0) + 1;
    }
    console.log('构成：');
    for (const [k, v] of Object.entries(top).sort((a, b) => b[1] - a[1])) console.log(`  ${k}  ${v}`);
    return;
  }

  const to = path.resolve(val('--to'));
  if (!val('--to')) die('缺 --to <恢复到哪个目录>，例如 --to D:/qq-bridge-new');

  if (to === ROOT) {
    die(`目标目录就是当前在用的项目目录（${ROOT}）。\n  恢复会覆盖宪法、记忆、情绪账本——请换一个新目录，确认没问题再手动替换。`);
  }

  const exists = fs.existsSync(to);
  const nonEmpty = exists && dirHasContent(to);
  if (nonEmpty && !has('--force')) {
    die(`目标目录非空：${to}\n  换个新目录，或者确认要覆盖同名文件时加 --force（不会删除目标里多出来的文件）。`);
  }

  console.log(`包：${file}`);
  console.log(`文件：${files.length} 个${manifest ? `，打于 ${when(manifest.createdAt)}（${manifest.mode} 模式）` : ''}`);
  console.log(`目标：${to}${nonEmpty ? '（非空，将覆盖同名文件）' : ''}`);

  if (has('--dry-run')) {
    console.log('✓ 检查通过（--dry-run，未写入任何文件）');
    return;
  }

  // ── 先解到旁边的临时目录：失败也不会留下半个 state ──────────────────────
  const staging = path.join(path.dirname(to), `.restore-${stamp()}`);
  fs.mkdirSync(staging, { recursive: true });
  let bad = 0;
  try {
    for (const e of files) {
      const data = extractEntry(buf, e);
      // CRC 对不上就是包坏了（传输截断 / 磁盘错误），宁可停在这里。
      if (crc32(data) !== e.crc) {
        throw new Error(`条目损坏（CRC 不符）：${e.name}`);
      }
      const dst = path.join(staging, ...e.name.split('/'));
      // 再挡一次：join 之后必须仍在 staging 里面。
      if (!path.resolve(dst).startsWith(path.resolve(staging) + path.sep)) {
        throw new Error(`路径越界：${e.name}`);
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, data);
    }

    if (!exists) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(staging, to);
    } else {
      fs.cpSync(staging, to, { recursive: true, force: true });
      fs.rmSync(staging, { recursive: true, force: true });
    }
  } catch (error) {
    bad = 1;
    die(`恢复失败：${error.message}\n  临时目录留在这里供排查：${staging}`);
  }

  if (bad) return;

  // ── 收尾提示：恢复完还不能直接起，缺依赖 ────────────────────────────────
  const hasDb = files.some((e) => e.name === 'state/emotion.db');
  const hasWal = files.some((e) => e.name === 'state/emotion.db-wal');
  console.log(`✓ 已恢复到 ${to}`);
  console.log(`  ${files.length} 个文件，其中 state 目录 ${files.filter((e) => e.name.startsWith('state/')).length} 个`);
  if (hasDb && hasWal) console.log('  情绪库 db + wal 都在（SQLite 首次打开会自动 replay wal，别手动删 -wal）');
  else if (hasDb) console.log('  只有 emotion.db、没有 -wal：如果备份时桥正在跑，最后几条情绪可能没落盘');

  console.log('\n下一步：');
  console.log(`  cd ${to}`);
  console.log('  npm i                 # 包里没有 node_modules，必须重装（postinstall 会打 snowluma 补丁）');
  console.log('  node scripts/ops.mjs status    # 确认状态文件读出来了');
  console.log('  node scripts/ops.mjs start     # 起桥');
  console.log('\n注意：包里的 config.json 带着旧机器的绝对路径。如果新机器目录不同，先改 config 里的路径字段。');
}

main();
