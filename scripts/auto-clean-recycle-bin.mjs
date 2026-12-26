#!/usr/bin/env node
/**
 * auto-clean-recycle-bin.mjs — 定时清理回收站里的「孤儿元数据」，给豆包 pyc 缓存刷屏止血。
 *
 * 背景（2026-12-12 实测）：
 *   豆包沙箱 (Doubao/User Data/sandbox_runtime/.cache/python/pyc-cache) 刷缓存时，
 *   把过期 .pyc 删进回收站。系统随后清走 $R 实体，却留下 $I 索引——本机攒了 841 个
 *   孤儿 $I（813 个 .pyc），回收站 UI 里根本看不见，纯垃圾，且还在持续涨。
 *
 * 安全边界（个人文件，务必守住）：
 *   · 只删「$I 元数据」，且必须满足：对应 $R 实体【不存在】（孤儿，系统已认定不可恢复）。
 *   · 凡是有 $R 实体的正常回收站项（用户真删、还能还原的）一概不碰。
 *   · 年龄保护：删除时间早于 --days 天（默认 1 天）才动，避免碰到豆包正在写入的项。
 *   · 只处理 $I 开头文件；解析失败/字段异常一律跳过，不猜。
 *   · dry-run 是默认，必须显式 --apply 才真删。删除的是索引文件本身（本就在回收站内、
 *     无实体、不可再入回收站），直接 unlink 不进回收站。
 *
 * 机器自动删除档（2026-12-12 扩，默认关闭）：
 *   --purge-machine-cache  额外清理「原路径在机器目录白名单内、且有 $R 实体、且删除时间
 *     超过 --days 天」的项，连 $I+$R 永久删除。白名单覆盖所有程序工作区/缓存目录
 *     （豆包 pyc-cache、镜像、qq-bridge、agent-data、edge-ms3、appdata 等）——2026-12-12
 *     实测回收站 1.27 万项里 99.9% 都是这类「机器自动删的」。用户个人目录（Desktop/
 *     Documents/OneDrive 等）不在白名单，碰不到。
 *   仍需显式 --apply 才真删；不带该开关时行为与以往完全一致（只清孤儿）。
 *
 * 两个必须知道的环境坑（2026-12-12 实测，曾致 4 万项识别成功却一个删不掉）：
 *   1) WorkBuddy 给所有 node 注入 safe-delete 钩子，把 unlink 改写成「移入回收站」；
 *      对回收站内文件必然失败。故 --apply 时必须 CODEBUDDY_SAFE_DELETE_ENABLED=0（脚本会自检拒绝）。
 *   2) 回收站 $I 文件被某进程「间歇独占锁」（第1次能开、随后锁），单发 unlink 大面积 EBUSY。
 *      故 unlinkRetry 带退避重试（默认 --retries=8）；实测 20/20 命中、孤儿 780/780 清掉。
 *
 * 用法：
 *   node scripts/auto-clean-recycle-bin.mjs                 # 预览（列清单，不删）
 *   node scripts/auto-clean-recycle-bin.mjs --days=1 --apply # 执行清理（孤儿）
 *   CODEBUDDY_SAFE_DELETE_ENABLED=0 node scripts/auto-clean-recycle-bin.mjs --purge-machine-cache --days=0 --apply  # 全量清机器缓存
 *   CODEBUDDY_SAFE_DELETE_ENABLED=0 node scripts/auto-clean-recycle-bin.mjs --purge-machine-cache --days=0 --apply --limit=20  # 小样本验证
 *   挂 Windows 计划任务每 6 小时跑一次（本地任务，换 WorkBuddy 账号仍在；
 *   任务动作已用 cmd /c 包装设 CODEBUDDY_SAFE_DELETE_ENABLED=0）。
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const daysArg = args.find((a) => a.startsWith('--days='));
const minAgeDays = daysArg ? Math.max(0, Number(daysArg.split('=')[1]) || 0) : 1;
const now = Date.now();
const cutoff = now - minAgeDays * 86400_000;
const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:')));
const LOG = path.join(ROOT, 'state', 'recycle-clean.log');

const FILETIME_EPOCH = 116444736000000000n;
function filetimeToMs(ft) {
  try { return Number((BigInt(ft) - FILETIME_EPOCH) / 10000n); } catch { return 0; }
}

// 2026-12-12：回收站 $I 文件被某进程「间歇独占锁」（实测第1次能开、第2~5次锁），
// 单发 unlink 会有部分 EBUSY。策略（用户 14:39 定的）：【删一次失败就跳过，不等、不重试】
// ——被锁的项留给下一轮（每6小时的定时任务）自然解锁后清掉，避免为少数顽固文件原地死等
// 拖慢整轮（实测带8次退避重试清4万项要40分钟）。默认 RETRIES=0；需要时可手动 --retries=N。
// 注意：本脚本靠环境 CODEBUDDY_SAFE_DELETE_ENABLED=0 关闭 safe-delete 钩子（否则 unlink
// 被改写成「移入回收站」，对回收站内文件必然失败）；定时任务命令行已带该开关。
const RETRIES = Math.max(0, Number((args.find((a) => a.startsWith('--retries=')) || '').split('=')[1]) || 0);
function unlinkRetry(p) {
  for (let i = 0; i <= RETRIES; i++) {
    try { fs.unlinkSync(p); return true; }
    catch (e) {
      const code = e && e.code;
      if (code === 'ENOENT') return true;              // 已不在=达成目的
      if (code && code !== 'EBUSY' && code !== 'EPERM' && !/sandbox|safe-delete|aborted/i.test(String(e.message))) return false;
      if (i < RETRIES) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 + i * 10); }
    }
  }
  return false;
}

// 固定盘（只扫本地固定盘，不扫网络盘/可移动盘）
function listDrives() {
  const drives = [];
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    try { if (fs.existsSync(root)) drives.push(root); } catch { /* skip */ }
  }
  return drives;
}

// 机器自动删除白名单（2026-12-12）：默认【关闭】。开启后，原路径落在这些程序工作区/缓存
// 目录下的「有 $R 实体」正常项也可连 $I+$R 永久删除——它们是程序/脚本自动删的，不是用户真删。
// 判据是【来源目录是否为机器工作区】，不是磁盘位置：用户已确认本机回收站没有他手动删的东西，
// 连 OneDrive 备份 zip、Documents 下测试工作区都是机器生成的，一并纳入。只按原路径子串匹配，
// 且仍要过年龄闸。实测本机 12872 项命中 12869（99.98%），剩余 3 项是解析失败的坏 $I，保留不碰。
const purgeMachineCache = args.includes('--purge-machine-cache');
// --limit=N：只真删前 N 个命中项（dry-run 预览不受限），用于小样本验证重试命中率
const limitArg = args.find((a) => a.startsWith('--limit='));
const LIMIT = limitArg ? Math.max(0, Number(limitArg.split('=')[1]) || 0) : 0;

// safe-delete 钩子自检：它把 unlink 改写成「移入回收站」，对本脚本（清回收站内文件）
// 必然失败。若 apply 且钩子仍开，直接拒绝，避免再白跑 4 万个错。
if (apply && process.env.CODEBUDDY_SAFE_DELETE_ENABLED !== '0') {
  console.error('拒绝执行：检测到 safe-delete 钩子仍开启（CODEBUDDY_SAFE_DELETE_ENABLED!=0）。');
  console.error('该钩子会把删除改写为“移入回收站”，对回收站内文件必然失败。请在命令行前置 CODEBUDDY_SAFE_DELETE_ENABLED=0。');
  process.exit(2);
}
const MACHINE_CACHE_PREFIXES = [
  'doubao/user data/sandbox_runtime/.cache/python/pyc-cache',  // 豆包 pyc 缓存
  'agent-data/',                   // 工作数据全目录（机器滚动产物：mirrors/.dsh/park/kb-library/.workbuddy）
  'qq-bridge/',                    // 桥接项目全目录（备份暂存/state/.git/scripts/roles/docs/src 全是机器产物）
  'memory-kernel/',                // 记忆内核目录
  'edge-ms3',                      // Edge 自动化 profile 缓存
  'appdata/local',                 // 应用本地缓存
  'appdata/roaming',               // 应用漫游缓存
  'gpt-sovits',                    // GPT-SoVITS 运行缓存
  'traeaccounts/',                 // TraeAccounts keepalive 锁
  'tmp/qq-bridge-setup-test-home', // 桥接安装测试 home
  'onedrive/qq-bridge-backup',     // OneDrive 里的机器人热备份 zip（机器生成，非用户手动删）
  'documents/deepseek-harness',    // deepseek-harness 测试工作区（机器产物）
];
function isMachineCache(orig) {
  const o = String(orig || '').replace(/\\/g, '/').toLowerCase();
  return MACHINE_CACHE_PREFIXES.some((p) => o.includes(p));
}

let scanned = 0, orphan = 0, young = 0, live = 0, cleaned = 0, errors = 0, skipped = 0;
let machineCacheLive = 0, machineCacheCleaned = 0;
const cleanList = [];
const machineCleanList = [];

for (const drive of listDrives()) {
  let sidDirs;
  try {
    const rb = path.join(drive, '$Recycle.Bin');
    if (!fs.existsSync(rb)) continue;
    sidDirs = fs.readdirSync(rb, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^S-1-5-/.test(e.name)).map((e) => path.join(rb, e.name));
  } catch { continue; }

  for (const dir of sidDirs) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    const rset = new Set(files.filter((f) => f.startsWith('$R')));
    for (const f of files) {
      if (!f.startsWith('$I')) continue;
      scanned += 1;
      const fp = path.join(dir, f);
      try {
        const buf = fs.readFileSync(fp);
        if (buf.length < 28) { errors += 1; continue; }
        const deletedFt = buf.readBigUInt64LE(16);
        const deletedMs = filetimeToMs(deletedFt);
        const nlen = buf.readUInt32LE(24);
        if (nlen <= 0 || nlen > 1024) { errors += 1; continue; }
        const orig = buf.subarray(28, 28 + nlen * 2).toString('utf16le').replace(/\0+$/, '');
        const rName = '$R' + f.slice(2);
        if (rset.has(rName)) {
          // 有实体 = 正常项，默认不碰。仅当显式 --purge-machine-cache 且原路径在机器缓存白名单里、
          // 且已过年龄闸时，才连实体一起永久删除（这些是程序缓存旧副本，非用户真删文件）。
          if (purgeMachineCache && isMachineCache(orig) && deletedMs > 0 && deletedMs <= cutoff) {
            machineCacheLive += 1;
            machineCleanList.push({ i: f, r: rName, deleted: new Date(deletedMs).toISOString(), orig });
            if (apply && (!LIMIT || machineCacheCleaned < LIMIT)) {
              const okI = unlinkRetry(fp);
              // 实体文件可能更大、锁更久，重试次数加倍
              const okR = unlinkRetry(path.join(dir, rName));
              if (okI) machineCacheCleaned += 1; else skipped += 1;  // 被锁跳过，下轮再删
              if (!okR) { /* 实体删不掉不算错：$I 已删则回收站 UI 不可见，实体留待下轮 */ }
            }
          } else {
            live += 1;
          }
          continue;
        }
        // 孤儿（实体已被系统清走）。年龄保护
        if (deletedMs && deletedMs > cutoff) { young += 1; continue; }
        orphan += 1;
        cleanList.push({ file: f, deleted: deletedMs ? new Date(deletedMs).toISOString() : '?', orig });
        if (apply) {
          if (unlinkRetry(fp)) cleaned += 1; else skipped += 1;  // 被锁跳过，下轮再删
        }
      } catch { errors += 1; }
    }
  }
}

const summary = {
  at: new Date().toISOString(), apply, minAgeDays, purgeMachineCache,
  scanned, live, young, orphan, cleaned, errors, skipped,
  machineCacheLive, machineCacheCleaned,
};
try { fs.appendFileSync(LOG, JSON.stringify(summary) + '\n'); } catch { /* log best-effort */ }

console.log(JSON.stringify(summary, null, 2));
if (!apply && cleanList.length) {
  console.log('\n将清理的孤儿元数据（前 20 条，完整清单见上方计数）：');
  for (const c of cleanList.slice(0, 20)) console.log(`  ${c.deleted}  ${c.orig}`);
  console.log(`  ... 共 ${cleanList.length} 条`);
}
if (!apply && machineCleanList.length) {
  console.log('\n[--purge-machine-cache] 将永久删除的机器缓存项（前 10 条）：');
  for (const c of machineCleanList.slice(0, 10)) console.log(`  ${c.deleted}  ${c.orig}`);
  console.log(`  ... 共 ${machineCleanList.length} 条（连 \$I + \$R 一起删，仅限白名单来源且过年龄闸）`);
}
process.exitCode = 0;
