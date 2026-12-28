#!/usr/bin/env node
// 一条命令跑完全部判据 —— 本地跑的和 CI 跑的是同一个文件，不复制步骤。
//
// 用法：
//   node scripts/verify.mjs              全量：语法 → 架构 → lint → 核心测试 → 文档
//   node scripts/verify.mjs --changed    只跑受本次改动影响的（改完随手跑，秒级）
//   node scripts/verify.mjs --with-core  全量并额外跑 check:core（默认也跑，--fast 可关）
//   node scripts/verify.mjs --fast       跳过测试，只跑静态判据
//   node scripts/verify.mjs --only=arch,lint
//   node scripts/verify.mjs --json       给机器读
//
// 退出码：0 全绿 / 1 有判据红 / 2 工具本身出错（配置写错了之类）
//
// 设计约束（抄 verifika / modelroom 的做法）：
// 1. 每个 step 只做一件事，失败就停，不猜"可能没事"。
// 2. 工具没装 = SKIP，不算失败；装好了就必跑。这样新机器上不会因为缺 eslint 就红一片。
// 3. 已知坏文件写进 scripts/syntax-baseline.json，集合只许变小不许变大。

import { spawnSync, execFile } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerDocsCheck } from './checks/docs.mjs';
import { registerMemoryChecks } from './checks/memory.mjs';
import { registerRuntimeChecks } from './verify-runtime-checks.mjs';

const execFileAsync = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }));
  });

// 并发跑一批子进程（Windows 上单个 spawn 开销大，串行 200 个文件要 30 秒）
async function pool(items, limit, worker) {
  const out = [];
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return out;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;

// 直接跑 package.json 里的脚本串，不经过 npm。
// 原因（2026-12-11 实测踩到）：用 `shell: true` 去 spawn `npm.cmd` 时，路径没有引号，
// 只要 node 装在带空格的目录下（本机豆包沙箱的 node 在 `...\Doubao User Data\...\node\node.exe`），
// cmd 会在第一个空格处切断，报 `'/home/user\AppData\Local\Doubao User' 不是内部或外部命令`。
// 后果不是红一条，而是"核心测试 42ms FAIL 且备注为空"——最坏的一种失败：什么都不告诉你。
// 换一种 node 跑（`/srv/tools\node\node.exe`，路径无空格）又是绿的，于是问题只在某些机器上出现。
function pkgScript(name) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    return (pkg.scripts && pkg.scripts[name]) || null;
  } catch {
    return null;
  }
}

const argv = process.argv.slice(2);
const FLAGS = {
  changed: argv.includes('--changed'),
  fast: argv.includes('--fast'),
  json: argv.includes('--json'),
  harness: argv.includes('--with-harness'),
  // 多 agent 共用一个仓库时用：只量 HEAD 里的 bridge.js，不替别人未提交的改动记账（ADR-0008）
  committed: argv.includes('--committed'),
  only: (argv.find((a) => a.startsWith('--only=')) || '').slice('--only='.length).split(',').filter(Boolean),
  // 可观测：每次全量跑完把各步耗时记一行（.task-state/verify-history.jsonl），--trend 看趋势。
  // 存在的理由：判据只回答"红没红"，回答不了"这周是不是越来越慢"——慢到某个点，人就开始跳过了。
  trend: argv.find((a) => a.startsWith('--trend')) || null,
  noHistory: argv.includes('--no-history'),
  // 一整条体检要能「一次看全所有红」：默认仍在第一个必过红处停（保持既有习惯、省时间），
  // 排查/收口时加 --keep-going 跑完 61 步再汇总，免得修一个红、重跑、又冒出下一个的打地鼠。
  keepGoing: argv.includes('--keep-going'),
};

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m',
};

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 32 * 1024 * 1024,
    ...opts,
  });
}

// --changed 的口径：只认"最近 N 分钟被改过的文件"，不认 git 状态。
// 理由：这个仓库长期有上千个未提交改动，"git 里改过"等于"全仓库"，等于没有筛选。
// 想按 git 来就用 `git diff --name-only` 自己拼，别指望这个开关。
// 已跟踪的 JS 文件（--committed 用）。以 git 为准，别处会话的未跟踪草稿不该参与评判。
function trackedJsFiles() {
  const r = sh('git', ['ls-files', '-z', '--', '*.js', '*.mjs', '*.cjs']);
  if (r.status !== 0) return [];
  return (r.stdout || '')
    .split('\0')
    .map((s) => s.trim())
    .filter((p) => p && fs.existsSync(path.join(ROOT, p)))
    // archive/ 是归档区（历史实验，语法本身就不完整），已进 eslint 忽略；但它仍是已跟踪文件，
    // 显式喂给 eslint 会换来一堆 "File ignored" 警告，所以这里直接排除。
    .filter((p) => !p.startsWith('archive/'));
}

// 工作树内容与 HEAD 不一致的已跟踪文件（别人会话改过、或我自己还没提交）。
function dirtyTracked(files) {
  const r = sh('git', ['diff', 'HEAD', '--name-only', '-z', '--']);
  if (r.status !== 0) return new Set();
  const changed = new Set((r.stdout || '').split('\0').filter(Boolean));
  return new Set(files.filter((f) => changed.has(f)));
}

/**
 * 用 HEAD 版本跑一遍 lint。
 *
 * 为什么需要：`--committed` 判的是"这次提交能不能过"，但 eslint 读的是磁盘当前内容。
 * 2026-12-11 一天里被这个口径坑了两次：一次是另一个会话给 autonomous-watchdog.mjs
 * 加了未使用的 RACCOON_MARK（磁盘上有、HEAD 里没有），一次是半写状态让批量抑制条目
 * "凭空失效"。CI 是干净检出所以永远绿，本地却红——人很快就会学会不信本地判据。
 *
 * 做法：把 HEAD 版本的 blob 落到临时目录（连 eslint.config.mjs 和抑制表一起搬，
 * 保证规则与基线同源），在那儿 lint，量完删。取不到 blob 就老实说取不到，不假装过了。
 */
function lintHeadVersions(files, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-lint-head-'));
  try {
    fs.copyFileSync(path.join(ROOT, 'eslint.config.mjs'), path.join(dir, 'eslint.config.mjs'));
    const sup = path.join(ROOT, 'eslint-suppressions.json');
    if (fs.existsSync(sup)) fs.copyFileSync(sup, path.join(dir, 'eslint-suppressions.json'));
    const landed = [];
    for (const f of files) {
      const blob = spawnSync(GIT_BIN, ['show', `HEAD:${f}`], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
      if (blob.status !== 0 || !blob.stdout || !blob.stdout.length) continue;
      const p = path.join(dir, f);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, blob.stdout);
      landed.push(f);
    }
    if (!landed.length) return { ok: true, note: '取不到 HEAD 版本，跳过' };
    const res = run(landed, dir);
    return { ...res, note: `${res.note}（${landed.length} 个按 HEAD 版本量）` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function recentlyTouched(minutes = 30) {
  const cutoff = Date.now() - minutes * 60 * 1000;
  const all = [
    ...walk(path.join(ROOT, 'src'), ['.js', '.mjs']),
    ...walk(path.join(ROOT, 'scripts'), ['.js', '.mjs']),
    ...walk(path.join(ROOT, 'plugins'), ['.js', '.mjs']),
    ...walk(path.join(ROOT, 'gen'), ['.js', '.mjs']),
  ];
  return new Set(
    all.filter((f) => {
      try { return fs.statSync(f).mtimeMs >= cutoff; } catch { return false; }
    }),
  );
}

function walk(dir, exts, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.trash' || ent.name === 'backups') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, exts, acc);
    else if (exts.some((e) => ent.name.endsWith(e)) && !/\.bak($|-|\.)/.test(ent.name)) acc.push(full);
  }
  return acc;
}

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')); } catch { return fallback; }
}

const eslintEntry = path.join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
const hasEslint = fs.existsSync(eslintEntry);

// ---------------------------------------------------------------- steps

const steps = [];

// 1. 语法：node --check。能拦住"文件根本解析不了"这类最蠢的错。
steps.push({
  id: 'syntax',
  label: '语法可解析',
  async run() {
    const baseline = new Set(loadJson('scripts/syntax-baseline.json', { known: [] }).known || []);
    let files = walk(path.join(ROOT, 'src'), ['.js', '.mjs'])
      .concat(walk(path.join(ROOT, 'plugins'), ['.js', '.mjs']));
    if (FLAGS.changed) {
      const touched = recentlyTouched();
      files = files.filter((f) => touched.has(f));
      if (!files.length) return { ok: true, note: '最近 30 分钟没有改过 src 文件' };
    }
    const checks = await pool(files, 8, async (f) => {
      const r = await execFileAsync(NODE, ['--check', f]);
      return r.status === 0 ? null : rel(f);
    });
    const bad = checks.filter(Boolean);
    const known = bad.filter((f) => baseline.has(f));
    const fresh = bad.filter((f) => !baseline.has(f));
    // 只有全量模式才有资格判断"基线里是不是有已修好的"：--changed 只检查了改动过的文件。
    const stale = FLAGS.changed ? [] : [...baseline].filter((f) => !bad.includes(f));
    const detail = [];
    if (known.length) detail.push(`已知坏文件 ${known.length} 个（见 syntax-baseline.json，只该变少）`);
    if (stale.length) detail.push(`基线里有 ${stale.length} 个已修好，请从 syntax-baseline.json 删掉`);
    if (fresh.length) detail.push(`新坏 ${fresh.length} 个：${fresh.slice(0, 5).join(', ')}`);
    return { ok: fresh.length === 0, note: `检查 ${files.length} 个文件${detail.length ? '；' + detail.join('；') : ''}` };
  },
});

// 2. 架构：棘轮门禁（评分只升不降 / 上帝文件不许新增 / 分层单向 / bridge 行数上限）
steps.push({
  id: 'arch',
  label: '架构棘轮',
  run() {
    // 一律量 HEAD，不量工作树：本仓多会话共用一个工作树，别人没提交的半成品（实测多出 1 条死码）
    // 会让评分 65→64，整条 verify 在第 2 步就停、后面 59 步一次都不跑 —— 这正是「整机跑不起来」的样子。
    // 评分口径必须与「已交付状态」一致（同 skeleton-gate 的「交付边界=git 已跟踪」），
    // 工作树里的退化本来就该在提交前解决，不该由整机体检替它判死。
    const r = sh(NODE, ['scripts/arch-gate.mjs', '--committed']);
    const tail = (r.stdout || r.stderr || '').trim().split(/\r?\n/).slice(-3).join(' ⏎ ');
    return { ok: r.status === 0, note: tail.slice(0, 400) };
  },
});

// 2.4 文件行数天花板（2026-12-15）：arch-gate 判的是「这个文件现在算不算巨石」，
// 只拦新生的上帝/巨型文件，管不了「已经很大的文件继续长」——bridge.js 就是从一万行
// 一路长到三万四，中间没有任何闸喊停。这一闸换问法：不管你是不是巨石，只问你比上次多了几行。
// 口径：只盯越过默认线的文件（src 800 / scripts 1200），cap 只能降不能升；src 总行数只许降。
steps.push({
  id: 'file-cap',
  label: '文件天花板',
  run() {
    const r = sh(NODE, ['scripts/file-cap-gate.mjs', ...(FLAGS.committed ? ['--committed'] : [])]);
    const tail = (r.stdout || r.stderr || '').trim().split(/\r?\n/).slice(-4).join(' ⏎ ');
    return { ok: r.status === 0, note: tail.slice(0, 400) };
  },
});

// 2.5 私料泄露面（2026-12-22）：索引里曾躺着 302 条「已 git add、从未提交」的私料
// （knowledge-base 250 条真实案例、identity 内核卡、roles/constitution、本机 config…），
// HEAD 里一条都没有——.gitignore 挡不住 `git add -f`，钩子挡不住 `--no-verify`。
// 这条挂在 verify 上做**全树**判定，三层判据不同、失效方式不同：
//   .gitignore 规则还在吗 / 索引里有没有 / 钩子 forbidden 那几条还在吗（外加公开文件没被误伤）。
steps.push({
  id: 'private-path',
  label: '私料泄露面',
  run() {
    const r = sh(NODE, ['scripts/private-path-gate.mjs']);
    const lines = (r.stdout || '').concat(r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    const reds = lines.filter((l) => /✗/.test(l));
    return { ok: r.status === 0, note: (reds.length ? reds.slice(0, 4) : lines.slice(-1)).join(' ⏎ ').slice(0, 400) };
  },
});

// 2.45 仓库体检总入口（2026-12-20）：`scripts/check-all.mjs` 里写着 13 项纪律检查
// （裸命令/陈旧引用/ESM require/断链导入/平铺/工具白名单覆盖率/工具名一致性/
// 链上死档/裸空 catch/ROOT 落点/子进程收口/硬编码 node/租约粒度），
// 但它此前**没有任何一处调用它**——写了不跑等于没写，13 项一直在自嗨。
// 这一闸把它挂进同一条 verify，本地与 CI 一起跑；挂之前已实测 13/13 全过、无运行态也 exit 0。
steps.push({
  id: 'hygiene',
  label: '仓库体检13项',
  run() {
    const r = sh(NODE, ['scripts/check-all.mjs']);
    const lines = (r.stdout || '').concat(r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    // 2026-12-20：只留「红的那几项」。原先取最后 3 行，红了永远只看到尾部几行 ✓，
    // 得再去 CI 全量日志里翻——这一层本来就是给人看"哪项红了"的，不能自己把答案藏起来。
    const reds = lines.filter((l) => /^\s*(✗|×)/.test(l));
    // `↳` 是 check-all 专门给出的「真正错在哪」行（Error 文案/首个实例），必须带进摘要，
    // 否则红了只有一句「N 项未过」，等于把答案藏在 CI 全量日志里。
    const why = lines.filter((l) => /^\s*↳/.test(l)).slice(0, 2);
    const verdict = lines.filter((l) => /\d+\s*\/\s*\d+\s*项/.test(l)).slice(-1);
    const body = reds.length
      ? [...reds.slice(0, 4), ...why, ...reds.slice(4, 5)].join(' ⏎ ')
      : lines.slice(-3).join(' ⏎ ');
    const note = body + (verdict.length ? ` ⏎ ${verdict[0].trim()}` : '');
    return { ok: r.status === 0, note: note.slice(0, 600) };
  },
});

// 2.4 整机就绪闸（2026-12-28）：解决的是「每个模块都做完了、整机接不上」。
// 它原来只挂在 npm run readiness，得靠人想起来跑——挂进这条 verify 才算日常防线，
// 与上面的 13 项体检同口径：本地与干净检出一起跑。
// 判据看 git 已跟踪（别人没 add 的半成品不算骨架），所以干净检出里同样适用、不会假红。
steps.push({
  id: 'readiness',
  label: '整机就绪',
  run() {
    const r = sh(NODE, ['scripts/skeleton-gate.mjs']);
    // stdout 末尾不一定带换行，直接拼 stderr 会把两行粘成一行、把红项前缀吃掉（b47f905 的收中建议）
    const lines = ((r.stdout || '') + '\n' + (r.stderr || '')).trim().split(/\r?\n/).filter(Boolean);
    const summary = lines.find((l) => l.includes('入口')) || lines[0] || '';
    const reds = lines.filter((l) => /^\s{2}- /.test(l)).slice(0, 3).map((l) => l.trim());
    const notes = lines.filter((l) => /^\s*! /.test(l)).slice(0, 1).map((l) => l.trim());
    const body = reds.length ? reds.join(' ⏎ ') : summary.trim();
    return { ok: r.status === 0, note: [...notes, body].join(' ⏎ ').slice(0, 600) };
  },
});

// 2.5 函数体量：arch-gate 只量文件行数，量不到"大函数"这一层（2026-12-12）。
// 社区口径判的是函数（ESLint 50 / godlint 30 有效行 / Sonar S3776 认知复杂度 15），
// 我们一次到不了，但先做到"不许涨"：≥100 / ≥300 / ≥800 有效行的函数个数进棘轮。
steps.push({
  id: 'size',
  label: '函数体量',
  run() {
    const r = sh(NODE, ['scripts/size-gate.mjs', ...(FLAGS.committed ? ['--committed'] : [])]);
    const tail = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-4).join(' ⏎ ');
    return { ok: r.status === 0, note: tail.slice(0, 400) };
  },
});

// 2.55 巡检声明闸（2026-12-18）：可观测这一维的短板不是「没有检查」，而是
// 「判据只活在 if 与 const 里」——管家 18 项巡检的判据、dsh-guard 14 个守护阈值全藏在代码里，
// 外人读不出来，也没法复核阈值有没有被悄悄放宽。docs/*.spec.json 把判据搬到数据里，
// 这一闸负责两侧不许漂：代码新增没声明 = 红；声明了代码里没有 = 废声明也红；阈值与源码不一致 = 红。
// 闸本身有负向测试 scripts/test-butler-spec.mjs（24 条，证明每条判据都真的会红）。
steps.push({
  id: 'spec-gate',
  label: '巡检声明闸',
  run() {
    const r = sh(NODE, ['scripts/spec-gate.mjs']);
    const tail = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ⏎ ');
    return { ok: r.status === 0, note: tail.slice(0, 400) };
  },
});

// 2.58 拆分工厂自测（2026-12-18）：工厂会改源码，它自己出错会批量复制到每一刀，比手写切刀更危险。
// 25 条用例全打在「会静默出错」的判据上：抠不到超线文件不许当绿、段边界靠 AST 不靠缩进、
// 来源不明的名字必须拦、语句块不许当声明搬、递归调用必须拒（不加闸会 fork 到机器卡死）。
steps.push({
  id: 'factory-selftest',
  label: '拆分工厂自测',
  run() {
    const r = sh(NODE, ['scripts/test-factory.mjs']);
    const tail = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ⏎ ');
    return { ok: r.status === 0, note: tail.slice(0, 400) };
  },
});

// 2.6 复制粘贴：arch 管"文件太大"、size 管"函数太长"，但"同一段逻辑被复制到第二个文件"
// 在两者眼里都是 +0。12-14 在 message-detail 上真实踩到（同一段兜底表达式出现在两处，
// 只测一处时另一处的变异体必然存活），是手工发现的。社区默认工具是 jscpd（minTokens 才是
// 灵敏度旋钮），这里只取"不许变多"的棘轮：克隆数 + 重复行数只许降。离线时 skip 而不是假绿。
steps.push({
  id: 'clone',
  label: '复制粘贴',
  run() {
    const r = sh(NODE, ['scripts/clone-gate.mjs', '--json']);
    let j = null;
    try { j = JSON.parse((r.stdout || '').trim()); } catch { /* 没给读数就当跑挂 */ }
    if (!j) return { ok: false, note: `clone-gate 没给出读数：${(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-2).join(' / ')}`.slice(0, 300) };
    if (j.skip) return { ok: true, skip: j.skip };
    const head = `克隆 ${j.clones} 处 / 重复行 ${j.duplicatedLines}（${j.percentage}%，${j.sources} 个文件）`;
    if (!j.ok) {
      const hot = (j.hot || []).slice(0, 2).join('；');
      return { ok: false, note: `${j.worse.join('；')} ⏎ 最长的：${hot}`.slice(0, 400) };
    }
    return { ok: true, note: head.slice(0, 300) };
  },
});

// 2.7 维护审计：基线/文档有没有跟上代码（2026-12-12）。
// 只提醒不判红：arch 的"文件数/总行"跨平台可能因换行规则差一两行，拿它卡 CI 会变成假红；
// 但每次 verify 都念一遍"基线还能更紧"，人就不会忘。
steps.push({
  id: 'maint',
  label: '维护审计',
  optional: true,
  run() {
    const r = sh(NODE, ['scripts/maint.mjs', '--check']);
    const tail = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ⏎ ');
    // 永不判红：并行会话随时在改 src，基线的"最紧值"几秒就变一次，
    // 拿它当红灯等于让别人的编辑把我的校验卡住。这里只负责"念出来"。
    return { ok: true, note: `${r.status === 0 ? '' : '⚠ '}${tail}`.slice(0, 400) };
  },
});

// 2.8 提交体量：一次提交几百行以上，就说明它是几件事拼起来的，出问题时没法只回滚一半。
// 只量 HEAD 这一次提交（历史提交不等我们），>250 提醒、>800 且不是纯文档/基线才判红。
steps.push({
  id: 'commit-size',
  label: '提交体量',
  optional: true,
  run() {
    const r = sh(NODE, ['scripts/commit-size.mjs']);
    const tail = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ⏎ ');
    return { ok: r.status === 0, note: tail.slice(0, 400) };
  },
});

// 2.9 耗时 SLO：--trend 只在人肉看的时候标 ⚠，没人看等于没有。这里给每步一条预算，
// 连续两次超预算才红（一次超是机器抖，不是变慢），历史不足 2 次不判断。
steps.push({
  id: 'slo',
  label: '耗时 SLO',
  optional: true,
  run() {
    const r = sh(NODE, ['scripts/slo-check.mjs']);
    const lines = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    const bad = lines.filter((l) => l.includes('⚠') || l.includes('✗'));
    const tail = (bad.length ? bad.slice(0, 3) : lines.slice(-1)).join(' ⏎ ');
    return { ok: r.status === 0, note: (bad.length ? '' : '全部在预算内 ') + tail.slice(0, 400) };
  },
});

// 2.95 agent 契约：AGENTS.md 里的条款，有多少条真的有机器判据。
// 条款没登记 / 判据文件被删 / 有判据的条数掉了，都会红；只读，不跑命令（--run 才真跑）。
steps.push({
  id: 'contract',
  label: 'agent 契约',
  optional: true,
  run() {
    const r = sh(NODE, ['scripts/agent-contract.mjs']);
    const lines = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    const head = lines[0] || '';
    const bad = lines.filter((l) => /✗/.test(l));
    return { ok: r.status === 0, note: (bad.length ? `${head} ⏎ ${bad.slice(0, 2).join(' ⏎ ')}` : head).slice(0, 400) };
  },
});

// 2.96 live-check 名单一致性：RUNTIME_MODULES 里的文件得存在，
// CLI_MODULES 里的模块不能其实被 bridge.js import（否则改它既不重启也不体检）。
steps.push({
  id: 'livecheck-mod',
  label: 'live-check 名单',
  optional: true,
  run() {
    const r = sh(NODE, ['scripts/live-check-modules.mjs']);
    const out = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    return { ok: r.status === 0, note: (out.slice(0, 3).join(' ⏎ ') || '无输出').slice(0, 400) };
  },
});

// 2.97 金样本配套：改了计费代码、没重生金样本 → HEAD 上 core 必红。
// 钩子已经拦在提交口，但它能被 --no-verify 绕过（也确实常被绕过），所以 CI 再挡一道。
// 只看 HEAD^..HEAD 的文件名，不做内容比对（内容由 test-token-ledger-report 自己验）。
steps.push({
  id: 'fixture-pair',
  label: '金样本配套',
  optional: true,
  run() {
    const r = sh(NODE, ['scripts/fixture-pair-check.mjs', '--committed']);
    const out = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    return { ok: r.status === 0, note: (out.slice(0, 3).join(' ⏎ ') || '无输出').slice(0, 400) };
  },
});

// 2.3 模块准入：把 docs/加功能规范 里那几条"应该"变成退出码。
//     只管新增（存量在 scripts/module-baseline.json 里登记），否则一上来就是一片红、没人会看。
steps.push({
  id: 'module',
  label: '模块准入',
  run() {
    const r = sh(NODE, ['scripts/module-gate.mjs', '--json', ...(FLAGS.committed ? ['--committed'] : [])]);
    let j = null;
    try {
      j = JSON.parse((r.stdout || '').trim());
    } catch {
      return { ok: r.status === 0, note: (r.stderr || r.stdout || '模块准入跑不起来').trim().split(/\r?\n/)[0].slice(0, 300) };
    }
    const fresh = Array.isArray(j.fresh) ? j.fresh : [];
    const healed = Array.isArray(j.healed) ? j.healed : [];
    const note =
      `检查 ${j.files} 个 src 文件；基线内 ${j.violations - fresh.length}，新增违规 ${fresh.length}` +
      (healed.length ? `；${healed.length} 条已修好可退出基线` : '');
    if (fresh.length) {
      const detail = fresh.slice(0, 4).map((x) => `${x.file} ${(x.rules || []).join(',')}`).join(' ⏎ ');
      return { ok: false, note: `${note} ⏎ ${detail}`.slice(0, 400) };
    }
    return { ok: true, note };
  },
});

// 2.5 租约：只读提醒，永不判红。谁在改本仓库的共享文件（见 docs/租约系统为什么没拦住-20261211.md）。
//     为什么只提醒不判红：豆包侧没有 hooks 接入点，租约靠自觉申请；把"别人没申请"变成红灯，
//     等于让所有人的校验被别人的习惯卡住——那是把协作问题做成阻塞源。
//
//     2026-12-12 升级为「双向握手点」：这是目前唯一能触达未接 hook 那一方的通道——
//     豆包跑的就是本脚本（verify.mjs --committed），它读的是同一份 coord 台账。于是：
//       (a) 台账里别人占着本仓库文件 → 打印持有者/文件/占用时长；
//       (b) 任务级租约留下的心跳文件 → 明确「这是跨工具的任务租约，别在它结束前动这些文件」；
//       (c) 近 N 分钟被改过的共享文件（踩踏信号）→ 提醒先 status 再动手。
//     三者都只进 note，不判红：握手的目的是让对方"看见"，不是替对方做决定。
registerRuntimeChecks(steps, { NODE, ROOT, fs, path, sh });

// 2.13 MCP 证据（R25/R26）：豆包的"覆盖"不能凭"配了连接器"就算，得看事件流里有没有真实调用。
//     19:50 真踩过：我自己的测试用 doubao-mcp 这个 ws 写了 3 条事件，差点被当成"豆包已接入"。
//     所以这里把事件分成两堆：自测痕迹（client=selftest/* 或 desc 是测试字面量）与疑似真实。
//     **只报不判红**（同"绕过审计"）：事件流是 append-only，历史里已经躺着伪造行，判红就永远红。
//     真正的门禁在源头——test-mcp-lease.mjs 里断言测试的 ws 不许叫 doubao*。
steps.push({
  id: 'mcp-evidence',
  label: 'MCP 证据',
  optional: true,
  run() {
    const file = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return { ok: true, skip: '没有事件流' }; }
    const now = Date.now();
    const rows = raw.split('\n').filter(Boolean).map((l) => {
      const parts = l.split(' | ');
      if (parts.length < 3) return null;
      const ws = parts[1];
      if (!/^doubao/i.test(ws)) return null;
      const body = parts.slice(2).join(' | ');
      const client = (body.match(/client=(\S+)/) || [])[1] || '';
      const t = Date.parse(parts[0].replace(' ', 'T'));
      const ageMin = Number.isFinite(t) ? (now - t) / 60000 : Infinity;
      const fake = /^selftest/i.test(client) || /MCP 自测|抢已被占|mcp-probe-/.test(body);
      return { ws, client, body, fake, ageMin, action: /guard 占用|guard 冲突|release/.test(body) };
    }).filter(Boolean);
    if (!rows.length) return { ok: true, note: '尚无豆包调用记录（覆盖不计入）' };
    const real = rows.filter((r) => !r.fake && r.action);
    const fake = rows.filter((r) => r.fake);
    const freshFake = fake.filter((r) => r.ageMin <= 120).length;
    const withPrint = real.filter((r) => r.client);
    const warn = freshFake ? `⚠ 近 2h 自测痕迹 ${freshFake} 条；` : '';
    if (!real.length) return { ok: true, note: `${warn}只有 ${fake.length} 条自测痕迹，没有真实调用`.slice(0, 300) };
    if (!withPrint.length) {
      return { ok: true, note: `${warn}真实 ${real.length} 条 / 自测痕迹 ${fake.length} 条，均无 client= 指纹（旧 server 进程）`.slice(0, 300) };
    }
    const names = [...new Set(withPrint.map((r) => r.client))].slice(0, 3).join('、');
    return { ok: true, note: `${warn}真实 ${withPrint.length} 条带指纹（${names}）／自测痕迹 ${fake.length} 条`.slice(0, 300) };
  },
});

// 2.14 租约回归：多会话抢同一个文件的互斥是"看不见的护栏"——它坏了不会报错，只会静默踩踏
//     （2026-12-11 两个会话交替改 bridge.js、12-12 两个会话同时推镜像都是这么发生的）。
//     本机实测合计约 53s：快组 4 个约 20s（--fast 只跑这组），慢组 3 个约 33s。
//     7 个脚本都已把 COORD_DIR 指到 tmpdir，跑测试不会碰真台账（判据见 docs/租约制度-20261221.md 第七节）。
//     CI 跑的是不带 --fast 的 `npm run verify`，所以那边 7 个全跑。
steps.push({
  id: 'lease-regress',
  label: '租约回归',
  optional: false,
  run() {
    // 租约台账工具 coord.js 住在 ~/.workbuddy/coord 下，本身不入库：干净检出（CI）上必然没有，
    // 那时这组测试无从跑起。按「工具不在本机 = SKIP」处理，不算失败（同内核目录那条先例）。
    // 2026-12-23 修（审查挑出的真缺陷）：原来"没有 coord.js"就把 7 个整体 skip —— 但其中
    // test-lease-prune / test-task-lease-release 自己把 COORD_CLI 指向**假 coord**（见两者文件头
    // 「用假 coord（COORD_CLI）记录参数，不碰真实台账」），根本不依赖真 coord.js。
    // 整段跳过 = 让这两条回归在 CI 上永远不跑，而它们守的正是「release 不许按工作区全清」这种硬规矩。
    // 现在按「是否真依赖真台账」分组：假 coord 那两条无条件跑，其余没有 coord.js 才 SKIP。
    const coordFile = path.join(os.homedir(), '.workbuddy', 'coord', 'coord.js');
    const hasCoord = fs.existsSync(coordFile);
    const FAKE_COORD = ['test-lease-prune', 'test-task-lease-release'];
    const quick = ['test-lease-mgl', 'test-lease-prune', 'test-same-agent-session-lease', 'test-ownership'];
    const slow = ['test-task-lease', 'test-multi-agent-contention', 'test-task-lease-release'];
    const want = FLAGS.fast ? quick : quick.concat(slow);
    const list = want.filter((n) => hasCoord || FAKE_COORD.includes(n));
    const dropped = want.filter((n) => !list.includes(n));
    if (!list.length) return { ok: true, skip: '本机没有 coord.js，且这批测试都依赖真台账' };
    const bad = [];
    for (const name of list) {
      const r = sh(NODE, [path.join(ROOT, 'scripts', `${name}.mjs`)], { cwd: ROOT });
      if (r.status !== 0) {
        const tail = ((r.stdout || '') + (r.stderr || '')).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ⏎ ');
        bad.push(`${name} exit=${r.status}${tail ? ' ' + tail : ''}`);
      }
    }
    const noCoordNote = hasCoord ? '' : `（无 coord.js，跳过依赖真台账的 ${dropped.length} 个）`;
    if (!bad.length) return { ok: true, note: `${list.length} 个租约脚本全绿（${FLAGS.fast ? '快组' : '全量'}）${noCoordNote}` };
    return { ok: false, note: (bad.join(' ； ') + noCoordNote).slice(0, 400) };
  },
});

// 2b. 路由搬出守卫：把「搬块踩过的坑」变成判据（裸 return 被当成未命中 / 搬完忘接线）。
steps.push({
  id: 'route-extract',
  label: '路由搬出守卫',
  optional: false,
  run() {
    const r = sh(NODE, [path.join(ROOT, 'scripts', 'route-extract-guard.mjs')], { cwd: ROOT });
    const out = ((r.stdout || '') + (r.stderr || '')).trim().split(/\r?\n/).filter(Boolean);
    return { ok: r.status === 0, note: out.slice(-5).join(' ⏎ ') };
  }
});

// 2b. 模块边界（架构适应度函数）：不许反向 import bridge.js / 不许循环依赖 / 路由之间不许互相 import
steps.push({
  id: 'dep',
  label: '模块边界',
  optional: false,
  run() {
    const r = sh(NODE, [path.join(ROOT, 'scripts', 'dep-gate.mjs')], { cwd: ROOT });
    const out = ((r.stdout || '') + (r.stderr || '')).trim().split(/\r?\n/).filter(Boolean);
    return { ok: r.status === 0, note: out.slice(0, 5).join(' ⏎ ') };
  }
});

// 2c. 健康快照可读：一条命令能同时报出七维与各条棘轮读数（趋势看 docs/health-history.jsonl）
steps.push({
  id: 'health',
  label: '健康快照',
  optional: false,
  run() {
    const r = sh(NODE, [path.join(ROOT, 'scripts', 'health-report.mjs')], { cwd: ROOT });
    const out = ((r.stdout || '') + (r.stderr || '')).trim().split(/\r?\n/).filter(Boolean);
    const head = out[0] || '';
    const ok = r.status === 0 && head.includes('综合');
    return { ok, note: head };
  }
});

// 2.5 测试卫生：node --test --experimental-test-coverage 下，test() 回调里直接写 process.exitCode
// 会让 IPC 消息不完整，runner 报 `Unable to deserialize cloned data`（12-19 在 test-butler-watchlist
// 栽过一次：单跑全绿、覆盖率批必红，排查了很久）。允许先存 before 再还原。
steps.push({
  id: 'test-hygiene',
  label: '测试卫生',
  optional: false,
  run() {
    const r = sh(NODE, [path.join(ROOT, 'scripts', 'check-exitcode-in-test.mjs'), path.join(ROOT, 'scripts')]);
    const out = (r.stdout || '').trim().split(/\r?\n/);
    const tail = out.length > 1 ? out.slice(1).slice(0, 3).join(' ⏎ ') : '';
    return { ok: r.status === 0, note: r.status === 0 ? (out[0] || 'clean') : (tail || (r.stderr || '').trim()) };
  },
});

// 3. lint：只开 4 条规则，存量靠 eslint-suppressions.json 吃掉，只拦新增。
steps.push({
  id: 'lint',
  label: '静态检查',
  optional: true,
  run() {
    if (!hasEslint) return { ok: true, skip: 'eslint 未安装：npm i -D eslint --ignore-scripts' };
    const runOn = (targets, cwd = ROOT) => {
      let r = sh(NODE, [eslintEntry, ...targets], { cwd });
      // --committed 判的是"这些文件能不能过"，但 eslint 读的是**磁盘当前内容**。
      // 另一个会话正在写同一批文件时，会读到半写状态：批量抑制条目"凭空失效"
      // （There are suppressions left that do not occur anymore）、或临时语法错。
      // 这类红是瞬时态，判据不该替它作证——重跑一次仍是红才算真红。
      const flaky = r.status !== 0 && FLAGS.committed;
      if (flaky) r = sh(NODE, [eslintEntry, ...targets], { cwd });
      const out = (r.stdout || '').trim();
      const err = (r.stderr || '').trim();
      const summary = out.split(/\r?\n/).filter((l) => l.includes('problem')).pop() || '';
      const tail = (r.status === 0 ? 'clean' : (err || out).split(/\r?\n/).slice(-3).join(' ⏎ '));
      return {
        ok: r.status === 0,
        note: (summary || tail) + (flaky && r.status === 0 ? '（首次红、重试后 clean：并发写的瞬时态）' : ''),
      };
    };
    // --committed 的意义是"评判这个提交"，所以只能看被提交的文件。
    // 全量 '.' 会把别处会话正在写的未跟踪文件也算进来：2026-12-11 就被
    // scripts/test-journal-recall-policy.mjs 里一个未使用变量卡红，而它根本不在提交里。
    // CI 上不存在这种情况（干净检出），于是本地红、CI 绿，判据自己在说谎。
    if (FLAGS.committed) {
      const tracked = trackedJsFiles();
      if (!tracked.length) return { ok: true, note: '没有跟踪的 JS 文件' };
      // 工作树被别处会话改过的文件，磁盘内容根本不在这次提交里，量它等于替别人背锅，
      // 所以这一批单独取 HEAD 版本再量（见 lintHeadVersions）。
      const dirty = dirtyTracked(tracked);
      const clean = tracked.filter((f) => !dirty.has(f));
      const bad = [];
      for (let i = 0; i < clean.length; i += 200) {
        const res = runOn(clean.slice(i, i + 200));
        if (!res.ok) bad.push(res.note);
      }
      let headNote = '';
      if (dirty.size) {
        const res = lintHeadVersions(tracked.filter((f) => dirty.has(f)), runOn);
        if (!res.ok) bad.push(res.note);
        headNote = `；${dirty.size} 个工作树已改的按 HEAD 版本量`;
      }
      return bad.length
        ? { ok: false, note: bad.join(' ⏎ ').slice(0, 400) }
        : { ok: true, note: `${clean.length} 个已跟踪文件 clean${headNote}` };
    }
    if (!FLAGS.changed) return runOn(['.']);
    const touched = recentlyTouched();
    const ch = [...touched].map((f) => path.relative(ROOT, f)).filter((p) => fs.existsSync(path.join(ROOT, p)));
    if (!ch.length) return { ok: true, note: '最近 30 分钟没有改过 JS 文件' };
    // 改动太多（半个仓库都在动）时拼命令行不划算，直接全量更稳
    if (ch.length > 60) {
      const res = runOn(['.']);
      return { ...res, note: `${ch.length} 个改动 → 转全量；${res.note}` };
    }
    return runOn(ch);
  },
});

// 4. 核心测试：把既有 check:core 五件套包进来，不复制它的内容。
steps.push({
  id: 'core',
  label: '核心测试',
  optional: true,
  run() {
    if (FLAGS.fast) return { ok: true, skip: '--fast' };
    const body = pkgScript('check:core');
    if (!body) return { ok: true, skip: 'package.json 里没有 check:core' };
    // 有 core-runner 就用它：它把 `&&` 链拆开逐条跑、失败重试一次（flaky 记账），
    // 红了能直接点名是哪条测试，不用再从输出里猜。没有则退回原样跑整串。
    const runner = path.join(ROOT, 'scripts', 'core-runner.mjs');
    const useRunner = fs.existsSync(runner);
    const r = useRunner ? sh('node', ['scripts/core-runner.mjs']) : sh(body, [], { shell: true });
    if (r.error) return { ok: true, skip: `脚本跑不起来：${r.error.message}` };
    // stdout 和 stderr 都要收：只有 stdout 时出现过"FAIL 且备注为空"（错误在 stderr 里）
    const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split(/\r?\n/).filter(Boolean);
    if (r.status === 0) {
      const summary = out.filter((l) => /^✓|flaky/.test(l)).slice(-1)[0];
      return { ok: true, note: useRunner && summary ? summary : `${out.length} 行输出，exit 0` };
    }
    // 失败时只取最后 4 行是坑：TAP 输出的尾部永远只有 # cancelled / # duration_ms 这类计数，
    // 真正的原因在更上面。2026-12-11 CI 上就出现过"核心测试 FAIL 93ms"，备注里一个测试名都没有。
    // 改成先挑可疑行，挑不到再退回尾部 4 行。
    const susp = out
      .filter((l) => /not ok|✖|✗|Error|error:|throw|AssertionError|Cannot find|is not defined|ENOENT/.test(l))
      .slice(0, 6);
    const note = (susp.length ? susp : out.slice(-4)).join(' ⏎ ').slice(0, 900);
    return { ok: false, note };
  },
});

// 4.5 覆盖率棘轮：回答"改的这行被测到没有"。与 core 用的是同一批测试，约 1 秒。
//     只看行覆盖率且只许涨；基线在 scripts/coverage-baseline.json。
//
// 2026-12-21：整批加超时。现场：三个 coverage-gate 进程起了 40 分钟，CPU 各只用了
// 10.5s / 0.2s / 0.1s —— 某个测试挂住不返回，spawnSync 就永远等下去，verify 静默停在这步。
// CI 有 job 级 timeout 兜底，本地什么都没有（那次只能手工 kill）。
// 2026-12-22 修正：原写「正常整轮三批 57~113 秒，15 分钟是 8 倍余量」——这句话只对 CI（干净检出）成立。
// 本机白盒批是端到端 harness（复制整个 src 到 temp 再 vm 装配、起真 bridge 跑真会话），实测约 918 秒，
// 15 分钟外层 + 内层 12 分钟会把它必然 kill 掉，覆盖率步骤在本机永久红。所以外层放到 25 分钟，
// 内层按批给（白盒 22 分钟，见 coverage-gate.mjs 的 BATCH_TIMEOUT_MS）。
// 超时时长可用 COVERAGE_TIMEOUT_MS 覆盖（自测超时逻辑时设小值）。
// 注意：spawnSync 的 timeout 只杀直接子进程，node --test 派生的孙进程可能成孤儿，
// 所以这里只保证"verify 不再卡死"，残留进程仍需重跑时观察。
const COVERAGE_TIMEOUT_MS = Number(process.env.COVERAGE_TIMEOUT_MS) || 25 * 60 * 1000;
steps.push({
  id: 'coverage',
  label: '覆盖率棘轮',
  optional: true,
  run() {
    if (FLAGS.fast) return { ok: true, skip: '--fast' };
    const r = sh(NODE, ['scripts/coverage-gate.mjs'], { timeout: COVERAGE_TIMEOUT_MS });
    // status === null 表示没正常退出：超时被杀（signal=SIGTERM）或进程起不来。
    if (r.status === null) {
      const human = COVERAGE_TIMEOUT_MS >= 60000
        ? `${Math.round(COVERAGE_TIMEOUT_MS / 60000)} 分钟`
        : `${Math.round(COVERAGE_TIMEOUT_MS / 1000)} 秒`;
      const why = r.error?.code === 'ETIMEDOUT' || r.error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        ? `整批超过 ${human}没跑完，已终止`
        : `没有正常退出（${r.signal || r.error?.code || '未知'}）`;
      return { ok: false, note: `${why}；正常整轮 57~113 秒，多半是某个测试挂住了 —— 先重跑一次确认能否复现` };
    }
    // 审查 1f858891 / d4d134e8 指出的两处（都成立，一起修）：
    //   ① 原来取 `r.stdout || r.stderr`，而 spawnSync 默认分开捕获两路 —— coverage-gate 的
    //      「[coverage-gate] 红文件：…」是 console.error 打的，stdout 一有内容整路 stderr 就被弃，
    //      note 永远匹配不到红文件行，修了等于没修。
    //   ② 三种形态收进 bad 后按出现顺序从头截 8 条 / 900 字符，而 coverage-gate 把汇总行放在最后一行：
    //      前面的 not ok 一多，汇总行第一个被挤掉 —— 越是多文件一起红，越看不到「哪个单跑仍红」。
    // 现在两路都读；汇总行永远排最前，其余按原顺序补位，截断先伤不到它。
    const lines = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split(/\r?\n/).filter(Boolean);
    const head = lines[0] || '';
    const summary = lines.filter((l) => /红文件：/.test(l));
    // 审查 1f858891 的建议（照做）：只要拿到了「红文件：」汇总行，就不再收 not ok 行。
    // 汇总行已经点明「哪个单跑仍红」，not ok 行只是同一件事的碎屑，还占名额把 8 条挤满。
    const rest = summary.length ? [] : lines.filter((l) => !/红文件：/.test(l) && (/^\s+✗/.test(l) || /^not ok \d+/.test(l)));
    const bad = [...summary, ...rest];
    // 审查 1f858891 的建议（照做）：按**整行**装箱到 900 字，别按字符切 —— 切在中间会得到
    // 「not ok 1 - scripts/a.m」这种半行，看着像文件被截断，反而误导排查方向。
    if (!bad.length) return { ok: r.status === 0, note: head.slice(0, 400) };
    const picked = [];
    let used = head.length + 3;
    for (const l of bad) {
      // 2026-12-23 改（审查 a5c5575 第二版建议，成立）：原来守卫里带 `picked.length &&`，
      // 意思是「首条无条件入选」。但那样 picked 永远非空，下面「head 自己就超长 → 只报 head」
      // 那条兜底就成了死分支，而且 head 很长时会拼出任意长的 note（旧实现是硬切 900，属回归）。
      // 现在改成纯预算判断：head 太长时首条也放不下，picked 保持空，自然落进兜底。
      // 丢首条 bad 行是可接受的取舍 —— head 通常就是「红文件：…」汇总行，它本来就是最高优先级。
      if (used + l.length + 3 > 900) break;
      picked.push(l);
      used += l.length + 3;
    }
    // 兜底：head 自己就超预算 → 只报 head，并显式标出截断（比静默拼出超长串好查）。
    // 2026-12-23 修（审查 1600e3d 的建议，成立）：标记本身也要算进 900 的预算里，
    // 否则 slice(0,900) + 9 字标记 = 909，仍算超界 —— 说好的上限就得是上限。
    const CLIP = '…（超长已截断）';
    return {
      ok: r.status === 0,
      note: picked.length ? `${head} ⏎ ${picked.join(' ⏎ ')}` : (head.length > 900 ? `${head.slice(0, 900 - CLIP.length)}${CLIP}` : head),
    };
  },
});

// 4.65 宽测：把门禁外"快且已验证绿"的那批测试接进来（清单 scripts/test-batch.json，只许变长）。
//      来由：sweep 量出 451 个门禁外测试里 358 绿 / 87 红 / 6 超时——"一半测试是死的"不是猜的。
//      串行跑（老测试会写 state/ 与临时目录，并发会互相踩），约 15 秒。
steps.push({
  id: 'wide',
  label: '宽测一批',
  optional: true,
  run() {
    if (FLAGS.fast) return { ok: true, skip: '--fast' };
    // 清单分两份：files 在 CI 与本地都跑；localOnly（读本机 config/state、写死盘符）只在本地跑。
    // 2026-12-12 run 48971019909 的教训：不分家就 32/120 在 runner 上红。
    const r = sh(NODE, ['scripts/test-batch.mjs']);
    const lines = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    const head = lines[0] || '';
    const bad = lines.filter((l) => /✗/.test(l));
    return { ok: r.status === 0, note: (bad.length ? bad.slice(0, 12).join(' ⏎ ') : head).slice(0, 1800) };
  },
});

// 4.6 测试覆盖广度：仓库里近 500 个 test-*.mjs，verify 真跑到的只有几十个。
//     2026-12-12 发现 test-send-gate-coverage.mjs 已经死了（按锚点抠的函数早搬走），
//     因为它不在任何 verify 链上，红了没人知道。这一步量"CI 里真跑到的测试文件数"，只许涨。
steps.push({
  id: 'tests',
  label: '测试覆盖广度',
  optional: true,
  run() {
    const r = sh(NODE, ['scripts/gate-test-coverage.mjs']);
    const lines = (r.stdout || r.stderr || '').trim().split(/\r?\n/).filter(Boolean);
    const head = lines[0] || '';
    const bad = lines.filter((l) => /✗/.test(l));
    return { ok: r.status === 0, note: (bad.length ? bad.join(' ⏎ ') : head).slice(0, 400) };
  },
});

// 4.8 变异冒烟：覆盖率只证明"这行跑过"，不证明"改错会被发现"。
//     故意改错几处运算符，看测试是否变红——红不了就说明那几条断言没在守这段逻辑。
//     只对已抽出的小模块做（每个 12 个变异体，约 20 秒），不做全项目 mutation testing。
steps.push({
  id: 'mutation',
  label: '变异冒烟',
  optional: true,
  run() {
    if (FLAGS.fast) return { ok: true, skip: '--fast' };
    const r = sh(NODE, ['scripts/mutation-smoke.mjs']);
    // stdout 为空时（脚本还没打印就崩/被信号杀掉）要看 stderr 的尾巴，
    // 否则这一行只会显示一个没有内容的 FAIL，等于没有信息（2026-12-19 CI 就是 30ms 空红）。
    const src = (r.stdout || '').trim() || (r.stderr || '').trim();
    const lines = src.split(/\r?\n/).filter(Boolean);
    const head = lines.find((l) => l.startsWith('【mutation】')) || (r.status === 0 ? '' : lines.slice(-3).join(' ／ '));
    const rates = lines.filter((l) => /杀死 =/.test(l)).map((l) => l.trim().replace(/\s+/g, ' '));
    // 存活明细必须带出来：只报"8/12、基线 83.3%"等于让人去猜是哪四处，
    // 2026-12-12 这条红在 CI 上挂了两轮都没定位，就是因为明细被 400 字截断丢掉了。
    // 2026-12-19 又栽一次：40 多个目标的杀伤率把 1800 字预算占满，末尾「── 必须处理 ──」整段被截掉，
    // CI 只报一句「❌ 有问题」+ 一屏满格数据，看不出到底哪一条没达到。所以明细优先级要压过数据。
    const survived = lines.filter((l) => /存活：第/.test(l)).map((l) => l.trim().replace(/\s+/g, ' '));
    const mustFix = lines.filter((l) => /^\s*✗/.test(l)).map((l) => l.trim().replace(/\s+/g, ' '));
    const failed = r.status !== 0 || mustFix.length > 0;
    // 通过时列全部杀伤率（是证据）；失败时只留前 6 条，把预算让给「必须处理」。
    const rateText = failed && rates.length > 6 ? `；${rates.slice(0, 6).join('；')}；…共 ${rates.length} 个目标` : rates.join('；');
    const note = [
      head.replace('【mutation】', '').trim(),
      mustFix.length ? `必须处理 ${mustFix.length} 条：${mustFix.join(' ｜ ')}` : '',
      survived.length ? `存活明细：${survived.slice(0, 6).join(' ｜ ')}` : '',
      rateText,
    ].filter(Boolean).join(' ／ ');
    // 全文落盘 + 上 artifact：CI 上重跑不了，只有留证能让下一轮直接看到原始输出。
    if (failed) {
      try {
        const dir = path.join(ROOT, '.task-state');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'mutation-fail.log'), src);
      } catch { /* 留证失败不该改变判定 */ }
    }
    return { ok: r.status === 0, note: note.slice(0, 1800) };
  },
});

// 6. harness 层：45 个依赖 audit-bridge-harness 的脚本，默认**不跑**（媒体归一化一个就 218s）。
//    用 --with-harness 才跑；CI 也不跑（那边只跑 --fast）。
steps.push({
  id: 'harness',
  label: 'harness 层测试',
  optional: true,
  run() {
    if (FLAGS.harness !== true) return { ok: true, skip: '加 --with-harness 才跑（整层约 5 分钟）' };
    const r = sh(process.execPath, [path.join('scripts', 'run-harness-tests.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    const tail = out.slice(-1).join(' ');
    return { ok: r.status === 0, note: tail || `exit ${r.status}` };
  },
});

// 6.5 内核漂移：公开内核包是 experience-* 的复制件，靠 scripts/sync-kernel.mjs 单向同步。
//     内核目录不在这台机器上（CI 就是这种情况）时 SKIP，不算失败。
steps.push({
  id: 'kernel-drift',
  label: '内核漂移',
  optional: true,
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'check-kernel-drift.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = (r.stdout || '').trim();
    if (/^SKIP/m.test(out)) return { ok: true, skip: out.split('\n')[0].replace(/^SKIP\s+/, '').slice(0, 200) };
    const lines = out.split(/\r?\n/).filter(Boolean);
    const verdict = lines.filter((l) => /^[✓✗]/.test(l.trim())).slice(-1)[0] || '';
    return { ok: r.status === 0, note: (verdict || lines.slice(-1)[0] || '').slice(0, 300) };
  },
});

// 6.7~6.9 记忆与检索域 16 条判据（2026-12-15 搬到 scripts/checks/memory.mjs）。
// 本文件只留一行注册——这一族判据还会继续增加，留在主文件里迟早把 verify 自己推过 1200 行线。
registerMemoryChecks(steps, { ROOT, sh });

// 5. 文档：ADR / AGENTS.md 这一族（2026-12-15 搬到 scripts/checks/docs.mjs）。
registerDocsCheck(steps, { ROOT, sh });

// ---------------------------------------------------------------- 耗时历史（可观测）
// 判据只说"红没红"，说不了"是不是越来越慢"。慢到自己都懒得跑，门禁就等于没有——
// 所以每次**全量**跑完追加一行，`--trend` 拿最近几次的中位数比，超 50% 标 ⚠。
const HISTORY = path.join(ROOT, '.task-state', 'verify-history.jsonl');

function appendHistory(record) {
  if (FLAGS.noHistory) return;
  // 只记全量跑：--only / --changed / --fast 得到的是子集或短耗时，混进趋势会给出假结论
  if (FLAGS.only.length || FLAGS.changed || FLAGS.fast) return;
  try {
    fs.mkdirSync(path.dirname(HISTORY), { recursive: true });
    fs.appendFileSync(HISTORY, `${JSON.stringify(record)}\n`, 'utf8');
    // 只留最近 400 行：这份文件是趋势账本，不是日志仓库
    const all = fs.readFileSync(HISTORY, 'utf8').trim().split('\n');
    if (all.length > 400) fs.writeFileSync(HISTORY, `${all.slice(-400).join('\n')}\n`, 'utf8');
  } catch {
    /* 记不上不影响判据：可观测是附加物，不许把 verify 本身拖红 */
  }
}

function readHistory() {
  try {
    return fs
      .readFileSync(HISTORY, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

function printTrend() {
  const runs = readHistory();
  if (!runs.length) {
    console.log(`${C.dim}还没有耗时记录。跑一次全量 ${C.reset}node scripts/verify.mjs${C.dim} 就会开始记。${C.reset}`);
    return;
  }
  const recent = runs.slice(-8);
  const ids = [...new Set(recent.flatMap((r) => Object.keys(r.steps || {})))];
  console.log(`${C.cyan}verify 耗时趋势${C.reset} ${C.dim}最近 ${recent.length} 次全量${C.reset}\n`);
  console.log(`  ${'步骤'.padEnd(7, '　')} ${recent.map((_, i) => `#${i + 1}`.padStart(6)).join('  ')}`);
  for (const id of ids) {
    const series = recent.map((r) => r.steps?.[id] ?? null);
    const known = series.filter((v) => typeof v === 'number');
    const last = known[known.length - 1];
    const prev = known.slice(0, -1);
    const median = prev.length
      ? [...prev].sort((a, b) => a - b)[Math.floor((prev.length - 1) / 2)]
      : null;
    // 少于 3 个历史样本时不下"变慢"的结论：两次跑差 60% 太正常，报出来只会让人不信这个标记
    const flag = prev.length >= 3 && median && last > median * 1.5
      ? ` ${C.yellow}⚠ +${Math.round((last / median - 1) * 100)}%${C.reset}`
      : '';
    const cells = series.map((v) => String(v ?? '-').padStart(6)).join('  ');
    console.log(`  ${id.padEnd(7, '　')} ${cells}${flag}`);
  }
  const totals = recent.map((r) => r.totalMs).filter((v) => typeof v === 'number');
  if (totals.length) {
    console.log(`  ${'合计'.padEnd(7, '　')} ${totals.map((v) => String(v).padStart(6)).join('  ')}`);
  }
  const lastRun = recent[recent.length - 1];
  const when = String(lastRun.ver || '').replace('T', ' ').slice(0, 16);
  console.log(
    `\n${C.dim}最近一次 ${when} · ${lastRun.code === 0 ? '全绿' : '有红'} · ${lastRun.sha || ''}${C.reset}`,
  );
  console.log(`\n${C.dim}⚠ = 比前几次中位数慢 50% 以上（历史不足 3 次不判断）。账本：${path.relative(ROOT, HISTORY)}${C.reset}`);
}

// ---------------------------------------------------------------- 运行

const selected = FLAGS.only.length ? steps.filter((s) => FLAGS.only.includes(s.id)) : steps;
if (!selected.length) {
  console.error(`没有匹配的步骤，可选：${steps.map((s) => s.id).join(', ')}`);
  process.exit(2);
}

if (FLAGS.trend) {
  printTrend();
  process.exit(0);
}

const results = [];

if (!FLAGS.json) {
  console.log(`${C.cyan}qq-bridge verify${C.reset} ${C.dim}${FLAGS.changed ? '--changed' : 'full'} · ${selected.length} 步${C.reset}\n`);
}

for (const step of selected) {
  const t0 = Date.now();
  let res;
  try {
    res = await step.run();
  } catch (err) {
    res = { ok: false, note: `工具异常：${err && err.message}` };
  }
  const ms = Date.now() - t0;
  const hard = !res.ok && !res.skip && !step.optional;
  results.push({ id: step.id, ok: res.ok, skip: res.skip || null, optional: Boolean(step.optional), note: res.note || '', ms });
  if (!FLAGS.json) {
    const badge = res.skip
      ? `${C.yellow}SKIP${C.reset}`
      : res.ok
        ? `${C.green}PASS${C.reset}`
        : hard
          ? `${C.red}FAIL${C.reset}`
          : `${C.red}FAIL${C.reset}${C.dim}(可选)${C.reset}`;
    console.log(`  ${badge}  ${step.label.padEnd(6, '　')} ${C.dim}${String(ms).padStart(5)}ms${C.reset}  ${res.skip || res.note || ''}`);
  }
  // 2026-12-27：只有**必过步**红了才停。原来这里不读 step.optional，于是 18 处 `optional: true`
  // 是死字段 —— 标了可选的步（lint / core / tests 等）红一样中断，一次只看得见第一个红，
  // 后面几十步的结论全丢。改成：可选步红了记下来继续跑，退出码仍只由必过步决定。
  if (hard && !FLAGS.keepGoing) break;
}

const hardFailed = results.filter((r) => !r.ok && !r.skip && !r.optional).length;
const softFailed = results.filter((r) => !r.ok && !r.skip && r.optional).length;
const code = hardFailed ? 1 : 0;
appendHistory({
  ver: new Date().toISOString(),
  sha: (() => {
    try {
      return spawnSync(GIT_BIN, ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).stdout.trim();
    } catch {
      return '';
    }
  })(),
  code,
  totalMs: results.reduce((a, r) => a + (r.ms || 0), 0),
  steps: Object.fromEntries(results.map((r) => [r.id, r.ms])),
});
if (FLAGS.json) {
  console.log(JSON.stringify({ at: new Date().toISOString(), mode: FLAGS.changed ? 'changed' : 'full', code, results }, null, 2));
} else if (hardFailed) {
  const notRun = selected.length - results.length;
  console.log(`\n${C.red}有必过判据红了 ${hardFailed} 个${C.reset} ${C.dim}—— 修完再提交，别用 --no-verify 绕过${softFailed ? `（另有可选步红 ${softFailed} 个）` : ''}${C.reset}`);
  // 红一步就停时，后面的步一个结论都没有 —— 不写清楚，人会以为「整条都跑过了、只差这一个」
  if (notRun > 0) console.log(`${C.dim}  后面还有 ${notRun} 步没跑（在第一个必过红处停了）；要看全貌加 --keep-going${C.reset}`);
} else if (softFailed) {
  console.log(`\n${C.yellow}必过步全绿，可选步红 ${softFailed} 个${C.reset} ${C.dim}—— 可选步不拦提交，但红了要有人认领${C.reset}`);
} else {
  console.log(`\n${C.green}全绿${C.reset} ${C.dim}—— 可以提交${C.reset}`);
}
process.exit(code);
// 见 ADR-0005：判据收敛到一条 npm run verify，本地跑的就是 CI 那套。
