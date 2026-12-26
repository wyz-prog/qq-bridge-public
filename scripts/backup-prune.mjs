#!/usr/bin/env node
/**
 * 备份文件自动清理（2026-11-15）。
 *
 * 起因：`src/bridge.js.bak-*` 一个月积到 55 份、78MB，把真正的回滚点埋了。
 * 用户规则早就写着「同目录同类备份只留最近 3 份」，但靠人手记必然漏。
 *
 * 规则：
 *   · 只扫 D:/qq-bridge（不含 node_modules / .git），只碰**备份文件**，不碰目录；
 *   · 按「基名」分组：`bridge.js.bak-hkskip-20261115-0304` 的基名是 `bridge.js`；
 *     `bridge-hot-20261117-013754.zip` 的基名是 `bridge-hot`（2026-11-19 起纳入 zip）；
 *   · 每组按修改时间留最近 --keep 份（默认 3），其余直接删除（不进回收站）；
 *   · 删除清单与统计写 state/backup-prune.log，机读结果写 state/backup-prune.json。
 *
 * 用法：
 *   node scripts/backup-prune.mjs                  # 立刻清理
 *   node scripts/backup-prune.mjs --dry-run        # 只报告，不删
 *   node scripts/backup-prune.mjs --if-due         # 今天已经跑过就跳过（守护每次拉起 bridge 都会调它）
 *   node scripts/backup-prune.mjs --keep 5         # 改保留份数
 *
 * 安全护栏（宁可漏删，不可错删）：
 *   · 根目录必须真的是 qq-bridge（存在 src/bridge.js），否则直接退出；
 *   · 只删普通文件，只删解析得出基名的备份文件，跳符号链接/目录；
 *   · 删除路径必须落在根目录之内（防止手滑传错 --root）。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/qq-bridge';
const STATE = path.join(ROOT, 'state');
const LOG_FILE = path.join(STATE, 'backup-prune.log');
const STAMP_FILE = path.join(STATE, 'backup-prune.stamp');
const SUMMARY_FILE = path.join(STATE, 'backup-prune.json');
// 2026-11-19：`.trash` 必须跳过——回收站里的文件是「还能原路恢复」的，
// 被 prune 删掉就真丢了（首次 dry-run 实测它扫进了 .trash/20261119-*/ 的备份包）。
const SKIP_DIRS = new Set(['node_modules', '.git', '.trash', '.tmp']);

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(`--${name}`);
const argValue = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const dryRun = hasFlag('dry-run');
const ifDue = hasFlag('if-due');
const keep = Math.max(1, Number(argValue('keep', '3')) || 3);

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function log(line) {
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.appendFileSync(LOG_FILE, `${line}\n`, 'utf8');
  } catch {}
}

/** 备份文件 → 基名；不是备份返回 null
 *  · `xxx.bak` / `xxx.bak-20261115-0304` / `xxx.bak.20261111155204` → `xxx`
 *  · `2026-11-19 加`：定时打包 `bridge-hot-20261117-013754.zip` / `daily-20261119.zip`
 *    → `bridge-hot` / `daily`。此前只认 .bak，导致 backups/ 一夜攒了 17 份 hot 包（47MB），
 *    每次重启 +2.9MB 无人回收。只认带 8 位日期（可选 6 位时刻）的 zip，其余 zip 不碰。
 */
function baseNameOf(name) {
  const lower = name.toLowerCase();
  const i = lower.indexOf('.bak');
  if (i > 0) {
    const rest = lower.slice(i + 4);
    // 后面必须是结束/点/横线/下划线/数字，避免把 "xxx.bakery.js" 当备份
    if (rest && !/^[.\-_0-9]/.test(rest)) return null;
    return name.slice(0, i);
  }
  const z = /^(.+?)-\d{8}(?:-\d{6})?\.zip$/i.exec(name);
  return z ? z[1] : null;
}

function walk(dir, found, depth = 0) {
  if (depth > 6) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, found, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    const base = baseNameOf(entry.name);
    if (!base) continue;
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    found.push({ full, base, mtimeMs: stat.mtimeMs, size: stat.size });
  }
}

function main() {
  if (!fs.existsSync(path.join(ROOT, 'src', 'bridge.js'))) {
    console.error(`[prune] ${ROOT} 看起来不是 qq-bridge（缺 src/bridge.js），拒绝执行。`);
    process.exit(1);
  }
  const today = localDate();
  // 2026-11-17 修：原先「今天跑过就整天跳过」会让高频改代码的日子堆出几十份备份
  // （实测 00:07 跑过，到 19:30 src/bridge.js.bak-* 又攒到 22 份 / 39.7MB）。
  // 改成：今天跑过，但没有任何组超出 keep 时才跳过；有组超标就放行重跑。
  let stampedToday = false;
  if (ifDue) {
    try { stampedToday = fs.readFileSync(STAMP_FILE, 'utf8').trim() === today; } catch {}
  }

  const files = [];
  walk(ROOT, files);

  const groups = new Map();
  for (const f of files) {
    // 分组键必须带目录：`src/bridge.js.bak-*` 与 `dist/bridge.js.bak-*` 是两拨文件，
    // 混在一组会按时间跨目录误删（2026-11-15 首次 dry-run 时发现的问题）。
    const key = `${path.dirname(f.full).toLowerCase()}::${f.base.toLowerCase()}`;
    if (!groups.has(key)) {
      groups.set(key, { label: `${path.relative(ROOT, path.dirname(f.full)) || '.'}/${f.base}`, files: [] });
    }
    groups.get(key).files.push(f);
  }

  const dropCount = [...groups.values()].reduce((n, g) => n + Math.max(0, g.files.length - keep), 0);
  if (ifDue && stampedToday && dropCount === 0) {
    console.log(`[prune] ${today} 已清理过，且没有超出 keep 的组，跳过。`);
    return;
  }

  const deleted = [];
  let freed = 0;
  let keptTotal = 0;
  for (const { label, files: list } of groups.values()) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs); // 新的在前
    const stay = list.slice(0, keep);
    const drop = list.slice(keep);
    keptTotal += stay.length;
    for (const f of drop) {
      if (!path.resolve(f.full).startsWith(path.resolve(ROOT) + path.sep)) continue;
      if (dryRun) {
        deleted.push({ ...f, mode: 'dry-run' });
        freed += f.size;
        continue;
      }
      try {
        fs.unlinkSync(f.full);
        deleted.push({ ...f, mode: 'deleted' });
        freed += f.size;
      } catch (error) {
        log(`${new Date().toISOString()} [prune] 删除失败 ${f.full}：${error?.message ?? error}`);
      }
    }
    if (drop.length && !dryRun) {
      log(`${new Date().toISOString()} [prune] 组 ${label}：保留 ${stay.length}（${stay.map((s) => path.basename(s.full)).join(' , ')}），删除 ${drop.length}`);
    }
  }

  const freedMb = Math.round((freed / 1024 / 1024) * 10) / 10;
  const head = `${new Date().toISOString()} [prune] mode=${dryRun ? 'dry-run' : 'apply'} keep=${keep} groups=${groups.size} deleted=${deleted.length} kept=${keptTotal} freed=${freedMb}MB`;
  log(head);
  for (const f of deleted.slice(0, 300)) log(`  - ${f.full}（${Math.round(f.size / 1024)}KB）`);
  if (deleted.length > 300) log(`  …另有 ${deleted.length - 300} 条未列出`);

  if (!dryRun) {
    try {
      fs.writeFileSync(STAMP_FILE, `${today}\n`, 'utf8');
      fs.writeFileSync(SUMMARY_FILE, JSON.stringify({
        at: new Date().toISOString(),
        keep,
        groups: groups.size,
        deleted: deleted.length,
        kept: keptTotal,
        freedMb,
      }, null, 2), 'utf8');
    } catch (error) {
      log(`${new Date().toISOString()} [prune] 写结果失败：${error?.message ?? error}`);
    }
  }

  console.log(head);
  for (const { label, files: list } of groups.values()) {
    const n = Math.min(keep, list.length);
    console.log(`  ${label}: 共 ${list.length} 份 → ${dryRun ? '将' : ''}保留 ${n}，${dryRun ? '将' : ''}删除 ${list.length - n}`);
  }
  if (dryRun) console.log('[prune] --dry-run：未删除任何文件。');
}

main();
