#!/usr/bin/env node
// 数据打包备份（2026-11-17）
//
// ── 目的 ───────────────────────────────────────────────────────────────────
// 换电脑不丢东西。把小吉的「一切」打成一个 zip，并让这件事自己跑起来，
// 不依赖谁记得手动点。换机时只需要：装 node → 拉代码 → 跑 restore → 起桥。
//
// ── 分级（为什么不是"全都打"）──────────────────────────────────────────────
// 整个项目 1GB 出头，其中 477M 是 assets 素材、244M 是 tmp、129M 是 state（大头是日志）。
// 每次都全打，包会涨到几百兆，自动跑的频率就只能降到"一周一次"，反而更容易丢东西。
// 所以按「丢了会疼」的程度分级：
//   hot （默认，每 2 小时，源约 5MB）
//       config.json / constitution / roles / identity / knowledge-base / state
//       —— 情绪、好感、亲密度、记忆、会话、人格、宪法、她的知识库，全在这里。
//   full（--full，每天一次）
//       hot + src / scripts / docs / files / plugins / dsh
//       —— 代码与文档。换电脑时即便 git 拉不到，也有这一份能直接跑。
//   assets（--with-assets，只手动）
//       assets / audio / bin —— 几百兆，变化慢，按需。
//
// 不进包：node_modules（重装即可）、tmp、logs、以及 state 下的 *.jsonl / *.log
// （token 用量、唤醒日志这种天天涨的东西，会把包撑大而恢复时没人看）。
// 也不进：*.lock / *.pid / *.stamp / *.last —— 那些是"这台机器现在跑到哪了"的
// 运行时痕迹，带到新机器上只会让 ops 误判成"桥还在跑"，反而添乱。
//
// ── 一致性 ────────────────────────────────────────────────────────────────
// SQLite 的 emotion.db 必须和 -wal 同包：恢复时 SQLite 自己会 replay wal。
// 这里**不**打开数据库做 checkpoint——那会和运行中的桥抢锁，为了备份把线上弄挂不值。
// -shm 是内存索引，可以不进包（SQLite 会重建）。
//
// 用法：
//   node scripts/backup.mjs                  # hot
//   node scripts/backup.mjs --full           # hot + 代码
//   node scripts/backup.mjs --with-assets    # 再加素材
//   node scripts/backup.mjs --install-schedule   # 装自动备份（Windows 计划任务）
//   node scripts/backup.mjs --status         # 看已有备份
//   node scripts/backup.mjs --json           # 机器可读输出

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeZip, listZip, walkFiles } from './lib/zip.mjs';
import { uploadBackup, checkCloudAccept } from './lib/upload.mjs';
import { EXE } from '../src/lib-exe.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.QQ_BRIDGE_ROOT || path.join(HERE, '..'));

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d = '') => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};

const MODE = has('--with-assets') ? 'assets' : has('--full') ? 'full' : 'hot';
const QUIET = has('--quiet');

const HOT_ITEMS = ['config.json', 'constitution', 'roles', 'identity', 'knowledge-base', 'state'];
const FULL_ITEMS = ['src', 'scripts', 'docs', 'files', 'plugins', 'dsh', 'shared-dsh'];
const ASSET_ITEMS = ['assets', 'audio', 'bin'];

// 任何模式下都跳过：依赖、临时、日志目录，以及历史快照与媒体文件。
const SKIP_DIRS = new Set(['node_modules', '.git', 'tmp', 'logs', 'backups', 'coverage', '.cache']);

// 根目录单文件白名单：这些是换机重建的"指令"，不在任何目录清单里，最容易漏。
// package.json / lock 是 npm i 的必需输入（恢复文档就叫用户跑 npm i），
// 少了它们换机连依赖都装不上——2026-11-19 审计发现此前从未进包。
const ROOT_FILES = ['package.json', 'package-lock.json', 'config.example.json'];

// 项目外的凭据类文件（2026-11-23 用户要求入包）：绝对路径，统一放进包内 credentials/。
// 为什么不塞进 HOT_ITEMS：那些是相对 ROOT 的路径，这些在项目外；目标名带前缀目录，
// 避免与包内同名文件（mcp.json / state.json / .env）混淆。只复制文件，不读内容。
const EXTERNAL_FILES = [
  { name: 'apple-profile/AppleID-凭据.txt', src: '/srv/\Apps\\apple-profile\\AppleID-凭据.txt' },
  { name: 'dsh/.credentials.yaml', src: path.join(process.env.USERPROFILE || '', '.dsh', '.credentials.yaml') },
  { name: 'dsh/alibaba-ak.json', src: path.join(process.env.USERPROFILE || '', '.dsh', 'alibaba-ak.json') },
  { name: 'dsh/dashscope-key.txt', src: path.join(process.env.USERPROFILE || '', '.dsh', 'dashscope-key.txt') },
  { name: 'dsh/hfapi-key.txt', src: path.join(process.env.USERPROFILE || '', '.dsh', 'hfapi-key.txt') },
  { name: 'dsh/tokenhub-key.txt', src: path.join(process.env.USERPROFILE || '', '.dsh', 'tokenhub-key.txt') },
  { name: 'dsh/secrets/secrets.dpapi', src: path.join(process.env.USERPROFILE || '', '.dsh', 'secrets', 'secrets.dpapi') },
  { name: 'dsh/secrets/volc-ark-api-key.txt', src: path.join(process.env.USERPROFILE || '', '.dsh', 'secrets', 'volc-ark-api-key.txt') },
  { name: 'deepai/.env', src: '/srv/\Apps\\DeepAICode2API\\.env' },
  { name: 'deepai/state.json', src: '/srv/\Apps\\DeepAICode2API\\state.json' },
  { name: 'workbuddy/mcp.json', src: path.join(process.env.USERPROFILE || '', '.workbuddy', 'mcp.json') }
];

// 状态型 jsonl 白名单：SKIP_ROTATED 原本把所有 .jsonl 当流水日志一刀切，
// 但这些是"活状态/成长记忆"，没有 DB 兜底或有但仅作增量，丢了换机就失忆。
// 判定口径：被业务代码读取、用于重建人格/经验/亲密度/摘要/账本 = 状态；
// 只做审计/监控/归档（ops-audit、token-usage、tool-calls…）= 流水，仍按 SKIP_ROTATED 排除。
const STATE_JSONL = new Set([
  'persona-history.jsonl',        // persona-lib：人格成长轨迹（87KB，无兜底）
  'intimacy-history.jsonl',       // bridge.js：亲密度历史（无兜底）
  'food-ledger.jsonl',            // food-bank：红包账本（无兜底）
  'history.jsonl',                // state/experience/history.jsonl：经验学习历史（policy.json 只有策略，无数据兜底）
  'session-digest.jsonl',         // 会话摘要（1MB，独一份）
  'slang-session-summaries.jsonl' // 俚语学习语料（slang-archive 有分片，但这是未归档增量）
]);
const SKIP_EXT = new Set([
  '.mp4', '.mov', '.gif', '.wav', '.mp3', '.ogg', '.webm', '.amr',
  '.png', '.jpg', '.jpeg', '.webp', '.bmp'
]);
// 日志/流水：*.log、*.jsonl 以及它们轮转出来的 *.log.1、*.jsonl.3。
// 早先只看 path.extname，`.jsonl.1` 的 ext 是 `.1`，于是三个几百 KB 的旧日志
// 一直在包里混着（tool-calls.jsonl.1 一个就 572KB）。改成用正则压住。
const SKIP_ROTATED = /\.(log|jsonl|tmp)(\.\d+)?$/i;
// 运行时痕迹：锁、pid、心跳戳、进度戳。换机带过去会让 ops 以为桥还活着。
const SKIP_RUNTIME = /\.(lock|pid|stamp)$|\.last$/i;

function shouldSkip(srcPath, isDir, base, relName) {
  const name = base || path.basename(srcPath);
  if (name.startsWith('backup-stage-')) return true;
  if (isDir) return SKIP_DIRS.has(name.toLowerCase());
  // 状态型 jsonl 优先放行：必须先于 SKIP_ROTATED 判断，否则会被"所有 .jsonl 都排掉"误杀。
  // relName 是相对项目根的路径（如 state/persona-history.jsonl）；
  // 白名单两种口径都存：根目录项用纯文件名，子目录项用 state/xxx。同时匹配避免错配。
  if (relName && (STATE_JSONL.has(relName) || STATE_JSONL.has(name) || STATE_JSONL.has('state/' + name))) return false;
  if (SKIP_EXT.has(path.extname(name).toLowerCase())) return true;
  if (SKIP_ROTATED.test(name)) return true;
  if (SKIP_RUNTIME.test(name)) return true;
  if (name.includes('.bak-') || /\.bak$/i.test(name)) return true; // 历史快照：带着会把包越滚越大
  if (name.endsWith('-shm')) return true; // SQLite 内存索引，恢复时自动重建
  return false;
}

function readCfg() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    return c?.backup && typeof c.backup === 'object' ? c.backup : {};
  } catch {
    return {};
  }
}

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const day = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
};

function gitHead() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return '';
  }
}

function walkStats(dir, acc = { files: 0, bytes: 0 }) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkStats(p, acc);
    else if (ent.isFile()) {
      acc.files += 1;
      try { acc.bytes += fs.statSync(p).size; } catch { /* 忽略统计失败 */ }
    }
  }
  return acc;
}

function listBackups(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.zip'))
      .map((f) => {
        const p = path.join(dir, f);
        let st;
        try { st = fs.statSync(p); } catch { return null; }
        return { name: f, path: p, bytes: st.size, at: st.mtimeMs };
      })
      .filter(Boolean)
      .sort((a, b) => (a.name < b.name ? 1 : -1)); // 文件名带时间戳，倒序即最新在前
  } catch {
    return [];
  }
}

function prune(dir, cfg, out) {
  const keep = Math.max(1, Number(cfg.keep) || 48);
  const dailyKeep = Math.max(1, Number(cfg.keepDaily) || 14);
  const list = listBackups(dir);
  const hot = list.filter((b) => b.name.startsWith('bridge-'));
  const daily = list.filter((b) => b.name.startsWith('daily-'));
  for (const b of hot.slice(keep)) {
    try { fs.unlinkSync(b.path); out.pruned.push(b.name); } catch { /* 删不掉就留着 */ }
  }
  for (const b of daily.slice(dailyKeep)) {
    try { fs.unlinkSync(b.path); out.pruned.push(b.name); } catch { /* 同上 */ }
  }
}

function packStage(stageDir, zipPath) {
  const files = walkFiles(stageDir).sort((a, b) => (a.name < b.name ? -1 : 1));
  if (!files.length) throw new Error('暂存目录是空的，没什么可打包');
  // 空目录不进包（zip 不需要目录条目，解压时按路径自动建）。
  const r = writeZip(zipPath, files.map((f) => ({ name: f.name, abs: f.abs })));
  return { ...r, files: files.length };
}

function verifyZip(zipPath, expectFiles, extraMust = []) {
  let names;
  try {
    names = listZip(zipPath);
  } catch (error) {
    return { ok: false, reason: `打包后无法读取目录：${error.message}` };
  }
  const entries = names.filter((n) => n && !n.endsWith('/')).length;
  if (entries <= 0) return { ok: false, reason: '包内没有文件' };
  // 一次全读：能读出来说明中央目录与本地头对得上，不只是"能列名字"。
  // 允许少量差异（manifest 本身），但不能少太多——少了说明拷贝阶段出过错。
  if (expectFiles > 0 && entries < Math.floor(expectFiles * 0.9)) {
    return { ok: false, reason: `包内文件数偏少：期望约 ${expectFiles}，实际 ${entries}` };
  }
  // 关键文件抽查：这几个不在包里，这份备份就没有意义了。
  const must = ['BACKUP-MANIFEST.json', 'config.json', 'constitution/constitution.md', 'state/emotion.db', ...extraMust];
  const missing = must.filter((m) => !names.includes(m));
  if (missing.length) return { ok: false, reason: `关键文件缺失：${missing.join('、')}`, entries };
  return { ok: true, entries };
}

function installSchedule() {
  const nodeExe = process.env.QQ_BRIDGE_NODE || '/srv/\tools\\node\\node.exe';
  const script = path.join(ROOT, 'scripts', 'backup.mjs');
  const tasks = [
    { name: 'qq-bridge-backup-hot', tr: `"${nodeExe}" "${script}" --quiet`, sc: ['/SC', 'HOURLY', '/MO', '2'] },
    { name: 'qq-bridge-backup-full', tr: `"${nodeExe}" "${script}" --full --quiet`, sc: ['/SC', 'DAILY', '/ST', '04:10'] }
  ];
  const created = [];
  for (const t of tasks) {
    try {
      execFileSync(EXE('schtasks'), ['/Create', '/TN', t.name, '/TR', t.tr, ...t.sc, '/F', '/IT'], { stdio: ['ignore', 'pipe', 'pipe'] });
      created.push(t.name);
    } catch (error) {
      return { ok: false, created, error: String(error?.stderr || error?.message || error) };
    }
  }
  return { ok: true, created, node: nodeExe };
}

// ---- 暂存目录双保险：退出钩子 + 启动自愈 ----
// 社区共识：信号处理器里只能做同步清理（不能 await）；用 process.once + 标志防重复触发；
// 超时兜底这里不需要——rmSync 是同步的，不会挂起。
// 本机 Windows 坑（kb case 20261102）：SIGTERM 被翻译成 TerminateProcess，
// process.on('SIGTERM') 收不到事件 —— 所以「启动自愈」才是 Windows 上的真正兜底：
// 不管上次是信号中断、强杀还是崩溃，下次启动都把超限的残留暂存清掉。
// 2 小时：备份正常几十秒完成，2h 足够区分「正在跑」和「残留」；
// 太宽（初版 6h）会让桥接自动备份因文件占用漏清的 stage 一直堆在冗余待查里。
const STALE_STAGE_HOURS = 2;

function cleanupStaleStages() {
  const tmpDir = path.join(ROOT, 'tmp');
  let entries;
  try { entries = fs.readdirSync(tmpDir, { withFileTypes: true }); } catch { return 0; }
  const cutoff = Date.now() - STALE_STAGE_HOURS * 3600_000;
  let cleared = 0;
  for (const d of entries) {
    if (!d.isDirectory() || !d.name.startsWith('backup-stage-')) continue;
    const p = path.join(tmpDir, d.name);
    try {
      const st = fs.statSync(p);
      if (st.mtimeMs > cutoff) continue; // 6 小时内动过：可能正在备份，跳过
      fs.rmSync(p, { recursive: true, force: true });
      cleared++;
    } catch { /* 删不掉就留着，下次启动再试，不阻断备份 */ }
  }
  if (cleared) console.log(`  ⚠ 启动自愈：清掉 ${cleared} 个崩溃残留的暂存目录（>${STALE_STAGE_HOURS}h）`);
  return cleared;
}

// 同步清理函数：信号处理器 / exit 钩子 / finally 三处共用，靠 state.cleared 保证幂等。
function cleanupStageSync(stage, state) {
  if (!stage || state.cleared) return;
  state.cleared = true; // 先置位再删，防止重入
  try {
    fs.rmSync(stage, { recursive: true, force: true });
  } catch (e) {
    console.warn(`  ⚠ 暂存目录清理失败（不影响备份结果，但会堆积）：${stage} · ${e.message}`);
  }
}

async function main() {
  cleanupStaleStages(); // 启动即自愈：所有分支（含 --status/--upload-now）都先扫残留
  const cfg = readCfg();
  if (has('--install-schedule')) {
    const r = installSchedule();
    if (!QUIET) {
      if (r.ok) {
        console.log(`✓ 已装自动备份：${r.created.join('、')}`);
        console.log(`  每 2 小时一次 hot；每天 04:10 一次 full（含代码）。用的是 ${r.node}`);
        console.log('  查看：schtasks /Query /TN qq-bridge-backup-hot');
        console.log('  取消：schtasks /Delete /TN qq-bridge-backup-hot /F 与 /TN qq-bridge-backup-full /F');
      } else {
        console.log(`✗ 装计划任务失败：${r.error}`);
        console.log(`  已创建：${r.created.join('、') || '无'}`);
        console.log('  —— 桥自己已经在自动备（每 2 小时，见 src/bridge.js startBackupLoop），');
        console.log('     系统计划任务只是"桥没跑时也备"的补充，装不上不影响数据安全。');
        console.log('     真要装：双击 scripts/backup-auto.bat（或先关掉安全软件的拦截）。');
      }
    }
    process.exit(r.ok ? 0 : 1);
  }

  if (has('--status')) {
    const dir = path.resolve(ROOT, val('--dir', cfg.dir || 'backups'));
    const list = listBackups(dir);
    console.log(`备份目录：${dir}`);
    if (!list.length) {
      console.log('（还没有备份）');
    } else {
      const total = list.reduce((s, b) => s + b.bytes, 0);
      console.log(`共 ${list.length} 份，合计 ${(total / 1048576).toFixed(1)} MB`);
      for (const b of list.slice(0, 12)) {
        console.log(`  ${b.name}  ${(b.bytes / 1048576).toFixed(2)} MB  ${new Date(b.at).toLocaleString('zh-CN', { hour12: false })}`);
      }
      if (list.length > 12) console.log(`  …… 另有 ${list.length - 12} 份`);
    }
    // 云端状态：onedrive 通道逐份查「接手确认」——占位符属性(ReparsePoint)出现才算被客户端接管。
    // 这比"包在目录里"强得多：客户端没跑/同步暂停/目录配错时，占位符不会出现。
    const u = cfg.upload || {};
    if (u.enabled !== false && String(u.channel || 'onedrive') === 'onedrive') {
      const cdir = (u.onedrive?.dir || '${OneDrive}/qq-bridge-backup').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => process.env[k] ?? m);
      const ins = fs.existsSync(cdir)
        ? fs.readdirSync(cdir).filter((n) => /\.zip$/.test(n)).sort().reverse()
        : [];
      console.log(`云端同步目录：${cdir}  ${ins.length ? `（${ins.length} 份包）` : '（无包 / 目录不存在）'}`);
      if (ins.length) {
        console.log('接手确认（✓=OneDrive 已转云占位符；?=读不到属性）：');
        for (const n of ins.slice(0, 6)) {
          const r = await checkCloudAccept(path.join(cdir, n));
          const mark = r.accepted === true ? '✓' : r.accepted === false ? '✗ 未接手' : '?';
          console.log(`  ${mark}  ${n}${r.attrs ? '  ' + r.attrs : ''}`);
        }
      }
    } else if (u.enabled !== false) {
      console.log(`云端通道：${u.channel}（远端不可本地查看）`);
    }
    process.exit(0);
  }

  // 补传：只上传一个已存在的包（上云失败后不用重新打包）。
  // node scripts/backup.mjs --upload-now backups/bridge-hot-20261117-014325.zip
  if (has('--upload-now')) {
    const target = val('--upload-now');
    if (!target) {
      console.error('用法：node scripts/backup.mjs --upload-now backups/<包名>.zip');
      process.exit(1);
    }
    const abs = path.isAbsolute(target) ? target : path.resolve(ROOT, target);
    const m = /^bridge-(hot|full|assets)-/.exec(path.basename(abs)) ? /^bridge-(hot|full|assets)-/.exec(path.basename(abs))[1] : 'hot';
    const up = await uploadBackup(abs, m, cfg);
    console.log(JSON.stringify(up, null, 2));
    process.exit(up.ok ? 0 : 1);
  }

  const backupDir = path.resolve(ROOT, val('--dir', cfg.dir || 'backups'));
  fs.mkdirSync(backupDir, { recursive: true });

  const items = [...ROOT_FILES, ...HOT_ITEMS, ...(MODE === 'hot' ? [] : FULL_ITEMS), ...(MODE === 'assets' ? ASSET_ITEMS : [])];
  const stage = path.join(ROOT, 'tmp', `backup-stage-${stamp()}`);
  fs.mkdirSync(stage, { recursive: true });

  // 信号钩子：SIGINT（Ctrl+C，Windows 有效）+ SIGTERM（POSIX 有效）。
  // Windows 上外部 SIGTERM 收不到，靠上面的 cleanupStaleStages 兜底。
  const stageState = { cleared: false };
  let shuttingDown = false;
  const onSignal = (sig) => {
    if (shuttingDown) { process.exit(sig === 'SIGINT' ? 130 : 143); }
    shuttingDown = true;
    cleanupStageSync(stage, stageState);
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', () => onSignal('SIGINT'));
  process.once('SIGTERM', () => onSignal('SIGTERM'));
  process.on('exit', () => cleanupStageSync(stage, stageState));

  const copied = [];
  const skippedMissing = [];
  try {
    for (const item of items) {
      const src = path.join(ROOT, item);
      if (!fs.existsSync(src)) { skippedMissing.push(item); continue; }
      const dst = path.join(stage, item);
      fs.cpSync(src, dst, {
        recursive: true,
        filter: (s) => {
          let st;
          try { st = fs.statSync(s); } catch { return false; }
          // 第二个参数必须是布尔：早先直接把 Stats 对象传进去，任何文件都被当成目录，
          // 结果只走了 SKIP_DIRS 那一支，SKIP_EXT / SKIP_ROTATED 全被跳过——
          // 日志、图片、旋转日志因此一路混进包。
          // relName：相对项目根的路径，供 STATE_JSONL 白名单识别 state/ 子目录项。
          const rel = path.relative(ROOT, s).replace(/\\/g, '/');
          return !shouldSkip(s, st.isDirectory(), null, rel);
        }
      });
      copied.push(item);
    }

    // 项目外凭据：显式清单，不走 shouldSkip 过滤，原样拷进包内 credentials/
    const externalCopied = [];
    const externalMissing = [];
    const credStage = path.join(stage, 'credentials');
    for (const f of EXTERNAL_FILES) {
      try {
        if (!f.src || !fs.existsSync(f.src)) { externalMissing.push(f.src || f.name); continue; }
        const dst = path.join(credStage, f.name);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(f.src, dst);
        externalCopied.push({ name: f.name, src: f.src });
      } catch (error) {
        externalMissing.push(`${f.src} (${error.message})`);
      }
    }
    if (externalCopied.length) {
      fs.writeFileSync(path.join(credStage, '_origins.json'), JSON.stringify(externalCopied, null, 2) + '\n', 'utf8');
    }

    const stats = walkStats(stage);
    const manifest = {
      format: 1,
      createdAt: new Date().toISOString(),
      mode: MODE,
      root: ROOT,
      items: copied,
      missing: skippedMissing,
      credentials: externalCopied.map((e) => `credentials/${e.name}`),
      credentialsMissing: externalMissing,
      files: stats.files,
      bytes: stats.bytes,
      git: gitHead(),
      node: process.version
    };
    fs.writeFileSync(path.join(stage, 'BACKUP-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    const zipName = `bridge-${MODE}-${stamp()}.zip`;
    const zipPath = path.join(backupDir, zipName);
    const packed = packStage(stage, zipPath);
    const zipBytes = fs.statSync(zipPath).size;
    const check = verifyZip(zipPath, stats.files + 1, externalCopied.map((e) => `credentials/${e.name}`));

    // 每日一份留存：换电脑多半是"某天想起来"，日包比小时包更好挑。
    const dailyName = `daily-${day()}.zip`;
    const dailyPath = path.join(backupDir, dailyName);
    if (!fs.existsSync(dailyPath) || MODE !== 'hot') {
      // 2026-11-27：日包和小时包内容逐字节相同，以前用 copyFileSync 等于每天多占一份磁盘
      // （冗余扫描连续三天报「重复备份包」共 37MB）。改用硬链接：NTFS 上同一份数据只占一份
      // 空间，恢复/上传/轮转行为不变（删任一链接只是少一个名字）。跨盘或不支持链接时退回复制。
      try {
        if (fs.existsSync(dailyPath)) fs.rmSync(dailyPath, { force: true });
        try { fs.linkSync(zipPath, dailyPath); } catch { fs.copyFileSync(zipPath, dailyPath); }
      } catch { /* 存不下就只留小时包 */ }
    }

    const out = { ok: check.ok, file: zipPath, bytes: zipBytes, sourceBytes: stats.bytes, files: stats.files, mode: MODE, packer: 'builtin-utf8', packed: { count: packed.files }, check, daily: dailyPath, pruned: [] };
    prune(backupDir, cfg, out);

    // 上云（2026-11-17）：本地只防手滑，不防硬盘挂。--no-upload 可临时跳过。
    // 失败不回滚、不改退出码——包已经在盘上且刚校验过，少一份异地不等于备份失败。
    let up = null;
    if (!has('--no-upload')) {
      up = await uploadBackup(zipPath, MODE, cfg);
      if (!up.skipped) out.upload = up;
    }

    if (has('--json')) {
      console.log(JSON.stringify(out, null, 2));
    } else if (!QUIET) {
      console.log(`✓ 备份完成 ${MODE}：${zipName}`);
      console.log(`  ${stats.files} 个文件，源 ${(stats.bytes / 1048576).toFixed(1)} MB → 压缩后 ${(zipBytes / 1048576).toFixed(2)} MB`);
      console.log(`  凭据 ${externalCopied.length}/${EXTERNAL_FILES.length} 个已入包${externalMissing.length ? `；缺 ${externalMissing.length} 个（${externalMissing.join('、')}）` : ''}`);
      console.log(`  目录：${backupDir}`);
      if (!check.ok) console.log(`  ⚠ 校验异常：${check.reason}`);
      if (out.pruned.length) console.log(`  清理旧包 ${out.pruned.length} 份（保留策略：${Number(cfg.keep) || 48} 份小时包 + ${Number(cfg.keepDaily) || 14} 份日包）`);
      console.log('  恢复：node scripts/restore.mjs --file ' + zipPath + ' --to D:/qq-bridge-new');
      if (up && up.ok) {
        console.log(`  ☁ 已上云（${up.channel}）：${up.target}${up.pruned?.length ? `，清掉云端旧包 ${up.pruned.length} 份` : ''}`);
        if (up.verify) {
          const v = up.verify;
          if (v.state === 'accepted') {
            console.log(`  ✓ OneDrive 已接手（${(v.ms / 1000).toFixed(1)}s，属性 ${v.attrs}）——包已进入同步管线`);
          } else {
            console.log(`  ⚠ 上云待确认：${v.reason || v.state}（本地包正常，仅云端存疑）`);
          }
        }
      } else if (up && up.ok === false) {
        console.log(`  ⚠ 上云失败（${up.channel}）：${up.error}`);
        console.log('    —— 本地包不受影响。修好后补传：node scripts/backup.mjs --upload-now ' + zipName);
      }
    } else if (!check.ok) {
      console.error(`[备份] 校验异常：${check.reason}`);
    } else if (up && up.ok === false) {
      console.error(`[备份] 上云失败：${up.channel} ${up.error}`);
    }
    // 2026-11-20：这里原来调的是 process.exit() —— process.exit 不会走 finally，
    // 于是下面 rmSync(stage) 永远不执行，每跑一次备份就漏一个暂存目录
    // （实测 2026-11-19~20 每 2 小时一次、每次 17~26MB，累积 21 个目录 ≈390MB，
    //  且冗余待查清单每天都把它们重新列出来、清了还会再长）。
    // 改成设退出码后正常返回，让 finally 的清理真正跑起来。
    process.exitCode = check.ok ? 0 : 2;
  } finally {
    // 与信号钩子 / exit 钩子共用同一个幂等清理函数（stageState.cleared 防重入）。
    cleanupStageSync(stage, stageState);
  }
}

// main 是 async（要等上传），用顶层 await 接住异常，避免 unhandledRejection 直接崩。
await main();
