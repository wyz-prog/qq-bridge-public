#!/usr/bin/env node
/**
 * 文件行数天花板（per-file cap）—— 防「巨型文件再出现」的那道闸。
 *
 * 为什么还要单独一个闸（arch-guard 已经在拦上帝/巨型文件了）：
 *   arch-guard 判定的是「这个文件现在算不算巨石」，只拦**新生**的；
 *   它管不了「已经很大的文件继续长」——bridge.js 当年就是从一万行一路长到三万四，
 *   中间没有任何一道闸喊停过。所以这里换一个问法：
 *   不是「你算不算巨石」，而是「你比上次又多了几行」。
 *
 * 社区同类做法：
 *   · OmniRoute 的 file-size-baseline.json：每个文件一个 cap，超一点（×1.2）就红；
 *   · Cliquet 内置 file size 门，单一版本化基线，只许变好；
 *   · @geonosis/ratchet 的 exit 2 约定：量不出来 ≠ 干净，测不到东西要单独报错，不能报绿。
 *
 * 规则：
 *   1. 基线里有记录的文件 → 不许超过记录那行的数（cap 只能降不能升）；
 *   2. 基线里没有的新文件 → 不许超过默认上限（src 800 / scripts 1200）；
 *   3. 目录总行数 → 不许超过基线记录的总量（防「拆是拆了，总量还涨」）；
 *   4. 量不到（git 失败、目录不存在）→ exit 2，不是 0；
 *   5. 首次登记不许"原样合法化"：一个从没进过基线的文件如果已经超线，
 *      --update 会**拒绝**登记，必须先拆到线下（或显式 --adopt 认领成历史欠账）。
 *      这一条是 2026-12-17 补的：在此之前 1500 行的文件第一次进基线就记 1500，
 *      从此永久合规，于是"闸一直在、巨石一直长"。
 *
 * 用法：
 *   node scripts/file-cap-gate.mjs              # 量工作树
 *   node scripts/file-cap-gate.mjs --committed  # 量 HEAD（脏树里要判红先跑这个）
 *   node scripts/file-cap-gate.mjs --json
 *   node scripts/file-cap-gate.mjs --update     # 按当前实测收紧基线（只许降）
 *   node scripts/file-cap-gate.mjs --staged     # 只看暂存区（给 pre-commit 用，秒级）
 */
import { spawnSync } from 'node:child_process';
import { gitBin, repoRootOf } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 仓根：先问 git，问不到才退回脚本相对位置（装成 npm 包时脚本上一级是 node_modules/<包名>）
const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = repoRootOf() || SCRIPT_ROOT;
const BASELINE = path.join(ROOT, 'scripts', 'file-cap-baseline.json');
// git 里认的路径（相对仓库根），提交口拿 `git show :<path>` 取暂存版内容要用它
const BASELINE_REL = 'scripts/file-cap-baseline.json';
const DIRS = ['src', 'scripts'];
// 2026-12-17：全量只量 src/scripts（省时间、也算得准），但提交口要更狠一点：
// 只要暂存区里有 .js/.mjs/.cjs，不管在哪个目录都量 —— 否则下次新建一个 lib/ 或 tools/
// 把巨石塞进去，闸一句"不在统计范围"就放过去了。备份/归档目录除外（那是历史副本，不是活代码）。
const GATE_ANY_DIR = true;
const NOT_CODE_DIR = /^(backups|archive|node_modules|\.git)\//;
// bridge.js 不归这里管：arch-gate 已经有一条针对它的单文件上限（当前 33806，只许收紧），
// 两套 cap 同时盯同一个文件，判红时人不知道该信哪条，最后一定是两边都放着不管。
// 2026-12-17：清空。原先豁免 src/bridge.js 是拆分期间的手段（那时它 3 万行，豁免是为了
// 不让闸在拆分过程中先炸）。现在它 760 行、低于 800 默认线，豁免反而成了「它偷偷长回去
// 也没人管」的通道 —— 最该防的那个文件恰恰最不受防。豁免一撤，它和别的文件同等待遇。
const SKIP = new Set();

// 拆分本身有容器开销：新文件要写头注释、import 行、导出语句，一次纯搬迁下来总量常常涨几十行。
// 2026-12-20 从 0.1% 放宽到 2%：src 已到 14.3 万行，0.1% 只有 144 行余量，而同期一个正常功能
// 批次就能加 150 行（实测 143445 → 143596），于是闸天天红、红的原因还都是别人正常加的代码，
// 人就开始习惯性 --update 认账 —— 那才是真失效。真正挡住巨石的是「按文件 cap」（src 800 /
// scripts 1200），总量这一条只该管「整体别失控」，所以给到 2%（约 2870 行）：
// 够一个季度正常迭代，超了仍然红，而且会点出净增最多的三个文件。
const TOTAL_TOLERANCE = 0.02;
const DEFAULT_CAP = { src: 800, scripts: 1200 };
const ARGS = process.argv.slice(2);
const JSON_OUT = ARGS.includes('--json');
const UPDATE = ARGS.includes('--update');
const COMMITTED = ARGS.includes('--committed');
// 2026-12-17：--staged 给 pre-commit 用。只量暂存区的代码文件，秒级返回，
// 判据与全量模式一致（超 cap 就拒）。在这之前这个闸只在手动 gate/verify 里跑，
// 8 道提交钩子里没有它 —— 于是"闸在、没人跑、巨石照长"。
const STAGED = ARGS.includes('--staged');
const ADOPT = ARGS.includes('--adopt');
// 总量要涨必须带理由。对齐 ratchet（krishansubudhi/ratchet）的 grant 机制：
// 不禁止提额，但提额要显式、带 reason、留痕进 diff —— 让人看得见"这次为什么允许长大"。
const REASON = (() => {
  const i = ARGS.indexOf('--reason');
  return i >= 0 ? String(ARGS[i + 1] || '').trim() : '';
})();
// .cjs 也算：换扩展名不等于换语言，绕过闸的第一招通常是改后缀。
const EXT = /\.(js|mjs|cjs)$/;

const die = (msg) => { console.error(`[file-cap] ✗ ${msg}`); process.exit(2); };

// git 不一定在 PATH 里（本机是 /srv/…，我这边 shell 里 'git' 直接 ENOENT）。
// pre-commit 由 git 自己调起时 PATH 里有，但手动跑 gate 常常没有 —— 两种环境都要能用。
// tar 同理：Windows 上 node 拿到的是系统 PATH，本机既没有独立 tar，Git2 自带的又在 usr/bin 下。
const resolveBin = (cands) => {
  for (const bin of cands) {
    if (!bin) continue;
    if (spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0) return bin;
  }
  return cands.filter(Boolean).pop();
};
const GIT = resolveBin([process.env.GIT_BIN, 'git', 'D:/Tools/Git2/cmd/git.exe', 'C:/Program Files/Git/cmd/git.exe']);
// bsdtar（Windows 自带）排第一：Git 那个 GNU tar 会把 `/srv/tmp\x.tar` 里的 `D:` 当成远程主机名，
// 直接 "Cannot connect to D: resolve failed"（exit 128）。bsdtar 认盘符，不需要 --force-local。
const TAR = resolveBin([process.env.TAR_BIN, 'C:/Windows/System32/tar.exe', 'D:/Tools/Git2/usr/bin/tar.exe', 'C:/Program Files/Git/usr/bin/tar.exe', 'tar']);

// 量 HEAD 时把 src+scripts 导到临时目录：脏树里有别人没提交的文件，
// 直接量工作树会把「别人加的新文件」算到他身上（arch-gate 2026-12-11 踩过同款）。
function headCopy() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-cap-head-'));
  const arch = spawnSync(GIT, ['archive', '--format=tar', 'HEAD', ...DIRS], { cwd: ROOT, maxBuffer: 512 * 1024 * 1024 });
  if (arch.status !== 0) { fs.rmSync(tmp, { recursive: true, force: true }); return null; }
  // 不能把 27MB 的 tar 从 stdin 喂给 tar：Windows 上 spawnSync 的管道会在中途 EOF
  // （"Error: spawnSync ... EOF"，status 2）。先落盘再 -f 读文件，稳。
  const tarball = path.join(tmp, '_head.tar');
  fs.writeFileSync(tarball, arch.stdout);
  const untar = spawnSync(TAR, ['-xf', tarball, '-C', tmp], { maxBuffer: 512 * 1024 * 1024 });
  fs.rmSync(tarball, { force: true });
  if (untar.status !== 0) { fs.rmSync(tmp, { recursive: true, force: true }); return null; }
  return tmp;
}

function measure(base) {
  const files = {};
  const totals = {};
  for (const dir of DIRS) {
    const abs = path.join(base, dir);
    if (!fs.existsSync(abs)) { files[`${dir}/`] = null; continue; }
    totals[dir] = 0;
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (!EXT.test(e.name)) continue;
        const n = fs.readFileSync(p, 'utf8').split('\n').length;
        const rel = path.relative(base, p).replace(/\\/g, '/');
        // SKIP 只跳过「单文件上限」这一条，总量照记。
        // 2026-12-15 修：原先把 SKIP 文件整个 continue 掉，等于把它从总量里也摘了 ——
        // 于是从 bridge.js 往新模块拆，删掉的行不计、加出来的行全计，拆得越干净总量涨得越凶，
        // 闸反过来惩罚正确的事。社区口径一致：新文件允许存在，但要计入 total ceiling
        // （fict compiler-complexity-budget: "New files are allowed, but they still count
        // toward the total ceiling"；entrix 的 legacy_hotspot_budget_guard 也是同一思路）。
        if (!SKIP.has(rel)) files[rel] = n;
        totals[dir] += n;
      }
    };
    walk(abs);
  }
  return { files, totals };
}

const tmp = COMMITTED ? headCopy() : null;
if (COMMITTED && !tmp) die('导不出 HEAD 的 src/scripts（git archive 失败），量不到就不报绿');
if (STAGED) {
  // 提交口专用：只看暂存区，不量全仓（2172 个文件全量量一遍要几秒，提交时不能等）。
  // 2026-12-17 修：这里原来读的是**工作区**文件（fs.readFileSync + 工作区 baseline），
  // 于是「暂存区里是干净的、工作区还有别人没暂存的改动」时会误判——
  // 自己的工作区被并行线抬高 cap，提交就被算成"我在放宽基线"。提交口要量的是
  // 将要进库的那份内容，一律走 `git show :<path>`（index 版本），读不到再回落到 HEAD。
  const readIndex = (f) => {
    const r = spawnSync(GIT, ['show', `:${f}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  };
  const baseRaw = readIndex(BASELINE_REL) ?? (() => {
    const r = spawnSync(GIT, ['show', `HEAD:${BASELINE_REL}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  })();
  let prevStaged = null;
  try { prevStaged = baseRaw ? JSON.parse(baseRaw) : null; } catch { prevStaged = null; }
  const list = spawnSync(GIT, ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: ROOT, encoding: 'utf8' });
  if (list.status !== 0) die('git diff --cached 失败，量不到就不报绿');
  const rawStaged = String(list.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const staged = rawStaged
    .filter((f) => EXT.test(f) && !SKIP.has(f) && !(GATE_ANY_DIR ? NOT_CODE_DIR.test(f) : !/^(src|scripts)\//.test(f)));
  const bad = [];
  const warn = [];
  for (const f of staged) {
    const content = readIndex(f);
    if (content == null) continue; // 暂存区里已删除/读不到 blob：没有内容可量
    const n = content.split('\n').length;
    const dir = f.split('/')[0];
    const cap = typeof prevStaged?.files?.[f] === 'number' ? prevStaged.files[f] : (DEFAULT_CAP[dir] || DEFAULT_CAP.src);
    if (n > cap) bad.push(`${f} ${n} 行 > 上限 ${cap}${typeof prevStaged?.files?.[f] === 'number' ? `（比基线多 ${n - cap} 行）` : '（新文件超默认线）'}`);
    else if (n >= 400) warn.push(`${f} ${n} 行（离 ${cap} 只剩 ${cap - n} 行）`);
  }
  // 防"拆闸"：暂存区里改了基线本身、且任何 cap 变大 → 拒。
  // 没有这条，任何人（含 agent）遇到红线第一反应都是改基线，而不是拆代码。
  if (rawStaged.includes('scripts/file-cap-baseline.json')) {
    const oldRaw = spawnSync(GIT, ['show', `HEAD:scripts/file-cap-baseline.json`], { cwd: ROOT, encoding: 'utf8' });
    if (oldRaw.status === 0) {
      try {
        const before = JSON.parse(oldRaw.stdout).files || {};
        const after = prevStaged?.files || {};
        for (const [f, cap] of Object.entries(after)) {
          if (typeof before[f] === 'number' && cap > before[f]) bad.push(`基线被放宽：${f} ${before[f]} → ${cap}（上限只能降不能升，要涨请走 --adopt 并写理由）`);
        }
      } catch { /* 旧基线读不动就不判这条，别把提交卡在解析错误上 */ }
    }
  }
  if (bad.length) {
    console.error('[file-cap] ✗ 提交被拒：这些文件超了行数上限');
    for (const b of bad) console.error(`  · ${b}`);
    console.error('  解法（按优先级）：① 把要加的东西拆成新模块（src 800 / scripts 1200 以内）；');
    console.error('           ② 从这个文件里搬点东西出去，顺带把 cap 一起降下来；');
    console.error('           ③ 确实是历史欠账，走 node scripts/file-cap-gate.mjs --update --adopt --reason "<为什么>"');
    console.error('  说明：这道闸 2026-12-17 才挂进 pre-commit。此前它只在手动 gate 里跑，所以"闸一直在、巨石一直长"。');
    process.exit(1);
  }
  for (const w of warn) console.log(`[file-cap] 留意：${w}`);
  process.exit(0);
}
const { files, totals } = measure(tmp || ROOT);
if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
if (!Object.keys(files).length) die('一个文件都没量到（路径或扩展名写错了？）');

const prev = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null;

if (UPDATE) {
  // 基线只记「已经越过默认线的文件」，小文件靠默认线兜着。
  // 全量记 1402 条会把每个文件都钉死在当前行数上——加一行注释就红，没人受得了，
  // 最后一定是把闸关掉。只盯该盯的那几十个。
  const over = [];
  const next = {};
  let adoptNote = null;
  // 2026-12-17：首次登记不许"原样合法化"。
  // 旧逻辑是 `prev 里没有就记当前值`，于是 1548 行的文件第一次进基线就记 1548，
  // 从此永久合规 —— 这就是"闸一直在、巨石一直长"的真正漏洞（regression-check 1548 /
  // restart-dsh-when-idle 1463 / dsh-guard 1423 都是这么进来的）。
  // 现在：首次登记且已超默认线的，直接拒；确实要先欠着，必须显式 --adopt + --reason。
  const fresh = [];
  for (const [f, n] of Object.entries(files)) {
    const dir = f.split('/')[0];
    const cap = DEFAULT_CAP[dir] || 0;
    if (n > cap) {
      const recorded = typeof prev?.files?.[f] === 'number' ? prev.files[f] : null;
      if (recorded === null && !ADOPT) fresh.push(`${f} ${n} 行（默认线 ${cap}）`);
      next[f] = recorded === null ? n : Math.min(n, recorded);
    } else if (typeof prev?.files?.[f] === 'number') {
      next[f] = n; // 已降到线下的保留记录，继续压着
    }
  }
  if (fresh.length) {
    die(`这些文件从没进过基线，且一进来就已经超线：\n  ${fresh.join('\n  ')}\n`
      + '  先拆到线下再 --update；确实是历史欠账要认领，带 --adopt --reason "<为什么先欠着>" 重来。\n'
      + '  （2026-12-17 起这条是硬的：首次登记等于给一个巨石发永久通行证。）');
  }
  if (ADOPT) {
    const now0 = new Date();
    const at0 = `${now0.getFullYear()}-${String(now0.getMonth() + 1).padStart(2, '0')}-${String(now0.getDate()).padStart(2, '0')} `
      + `${String(now0.getHours()).padStart(2, '0')}:${String(now0.getMinutes()).padStart(2, '0')}`;
    if (!REASON) die('--adopt 必须带 --reason：认领历史欠账要留一句话，否则下一个人不知道这笔债是哪来的');
    console.log(`[file-cap] 认领历史欠账（${fresh.length ? '含新登记' : '无新登记'}）：${REASON}`);
    adoptNote = { at: at0, reason: REASON };
  }
  for (const [f, cap] of Object.entries(next)) {
    if (files[f] > cap) over.push(`${f} 实测 ${files[f]} > 基线 ${cap}`);
  }
  if (over.length) die(`有文件已经超过自己的上限，先拆小再 --update：\n  ${over.join('\n  ')}`);
  const limited = { src: totals.src };
  const totalCap = typeof prev?.totals?.src === 'number' ? Math.ceil(prev.totals.src * (1 + TOTAL_TOLERANCE)) : null;
  const grants = Array.isArray(prev?.grants) ? prev.grants.slice() : [];
  if (totalCap !== null && totals.src > totalCap) {
    if (!REASON) {
      die(`src 总行数 ${prev.totals.src} → ${totals.src}（容差 ${totalCap - prev.totals.src} 行），--update 不能静默放水。\n`
        + '  确实该涨就带理由重来：node scripts/file-cap-gate.mjs --update --reason "<为什么这几百行必须存在>"\n'
        + '  理由会写进基线的 grants，跟代码一起进 diff，评审看得见。');
    }
    const now = new Date();
    const at = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} `
      + `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    grants.push({ at, from: prev.totals.src, to: totals.src, delta: totals.src - prev.totals.src, reason: REASON });
    console.log(`[file-cap] 总量提额已记账（+${totals.src - prev.totals.src} 行）：${REASON}`);
  }
  const doc = {
    note: '文件行数天花板：只记越过默认线的文件（src 800 / scripts 1200），小文件靠默认线兜。'
      + 'cap 只能降不能升；src 总行数默认只许降，要涨必须 --reason 留痕（记进 grants）。'
      + '首次登记不许"原样合法化"：从没进过基线的文件若已超线，--update 直接拒，必须先拆（或 --adopt --reason 认领）。'
      + '2026-12-17 起这道闸同时挂在 pre-commit 的 --staged 模式上，不再只靠手动跑。'
      + 'SKIP 名单 2026-12-17 已清空：src/bridge.js 拆到 760 行后回到 800 默认线下，不再豁免。'
      + '提交口（--staged）量的是全仓任意目录的 .js/.mjs/.cjs（备份/归档除外），全量才只量 src/scripts —— '
      + '否则新建一个 lib/ 把巨石塞进去，闸会一句"不在统计范围"放过去。',
    defaultCap: DEFAULT_CAP,
    files: next,
    totals: limited,
    ...(grants.length ? { grants } : {}),
    ...(typeof adoptNote !== 'undefined' && adoptNote ? { adopts: [...(Array.isArray(prev?.adopts) ? prev.adopts : []), adoptNote] } : {}),
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  console.log(`[file-cap] 基线已收紧：盯 ${Object.keys(next).length} 个大文件；src ${totals.src} 行 / scripts ${totals.scripts} 行`);
  process.exit(0);
}

if (!prev) die('还没有基线，先跑 node scripts/file-cap-gate.mjs --update');

const fails = [];
const warns = [];
for (const [f, n] of Object.entries(files)) {
  const dir = f.split('/')[0];
  const line = DEFAULT_CAP[dir];
  if (typeof line !== 'number') continue;
  const recorded = prev.files?.[f];
  const cap = typeof recorded === 'number' ? recorded : line;
  if (n > cap) {
    fails.push(`${f} ${n} 行 > 上限 ${cap}（${typeof recorded === 'number' ? '比上次又多了 ' + (n - cap) + ' 行' : '新文件超过默认线'}）`);
  } else if (cap - n <= 20 && cap >= 500) {
    warns.push(`${f} ${n} 行，离上限 ${cap} 只剩 ${cap - n} 行`);
  }
}
// 只对 src 做总量闸：scripts 是工具+测试的住所，加测试天然会涨，
// 拿总量卡它等于禁止写测试。src 是产品代码，总量该收敛。
// 「这 150 行是谁加的」：总行数一超标，光说「多了 151 行」等于让人从 950 个文件里自己找。
// 2026-12-20 加：按基线最后一笔放宽的时间点跑一次 git log --numstat，把净增最多的几个文件点出来。
// 拿不到 git / 基线 / 时间就返回空串，判定不变。
function grownSince(sinceText) {
  const last = (prev?.grants || []).slice(-1)[0];
  const since = sinceText || last?.at;
  if (!since) return '';
  const d = new Date(String(since).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return '';
  try {
    const r = spawnSync(GIT_BIN, ['log', `--since=${d.toISOString()}`, '--numstat', '--format=', '--', 'src'], {
      cwd: ROOT, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    });
    if (r.status !== 0 || !r.stdout) return '';
    const per = new Map();
    for (const line of String(r.stdout).split(/\r?\n/)) {
      const m = /^(\d+)\t(\d+)\t(.+)$/.exec(line);
      if (!m) continue;
      const delta = Number(m[1]) - Number(m[2]);
      per.set(m[3], (per.get(m[3]) || 0) + delta);
    }
    const top = [...per.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (!top.length) return '';
    return '　[自 ' + String(since).slice(0, 10) + ' 起净增最多：' + top.map(([f, v]) => `${f} +${v}`).join('、') + ']';
  } catch { return ''; }
}

{
  const old = prev.totals?.src;
  const cap = typeof old === 'number' ? Math.ceil(old * (1 + TOTAL_TOLERANCE)) : null;
  if (cap !== null && (totals.src || 0) > cap) {
    fails.push(`src 总行数 ${old} → ${totals.src}（超过 ${Math.ceil(old * TOTAL_TOLERANCE)} 行容差）${grownSince()}。`
      + '拆分本身有容器开销（头注释/import/空行），先从压注释、合并 import 里省；'
      + '确实该涨就跑 node scripts/file-cap-gate.mjs --update --reason "<为什么>"，理由会进 diff');
  }
}

const biggest = Object.entries(files).sort((a, b) => b[1] - a[1]).slice(0, 5);

if (JSON_OUT) {
  console.log(JSON.stringify({ pass: fails.length === 0, files: Object.keys(files).length, totals, fails, warns, biggest }, null, 2));
  process.exit(fails.length ? 1 : 0);
}

console.log(`[file-cap] ${Object.keys(files).length} 个文件 · src ${totals.src} 行 · scripts ${totals.scripts} 行`);
if (warns.length) {
  console.log('  ── 快到线了（提醒，不判红）──');
  for (const w of warns.slice(0, 6)) console.log(`  · ${w}`);
}
if (fails.length) {
  console.log('  ── 必须处理 ──');
  for (const f of fails) console.log(`  ✗ ${f}`);
  console.log('  （确实要放宽就得显式改 scripts/file-cap-baseline.json 并写清理由，--update 不会替你放水）');
  process.exit(1);
}
console.log(`  ✓ 没有文件越过天花板。最大的五个：${biggest.map(([f, n]) => `${f} ${n}`).join(' / ')}`);
// 见 ADR-0037：bridge.js 触顶的处置是抽模块，不抬上限。
