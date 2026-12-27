#!/usr/bin/env node
/**
 * 私料泄露面闸（2026-12-22）。
 *
 * 起因：仓库索引里曾经躺着 302 条「已经 git add、从来没提交」的私料条目
 * （knowledge-base 250 条真实群聊案例、identity 6 张身份内核卡、roles/constitution、
 * config 4 个本机配置、.workbuddy、archive、dsh-autonomous-mvp…），而 HEAD 里一条都没有。
 * 也就是说：公开库当时是干净的，但任何一次 `git add -A && git commit` 都会把本机的私料
 * 一次性推上 GitHub。这不是"某个人手滑"，是**这些路径从来没被写进 .gitignore**，
 * 所以「不小心 add」不报错、也没人提交，于是一直躺在索引里，没人看得见。
 *
 * 这一闸问的不是"这次改了啥"，而是三件更硬的事：
 *   ① 私料路径**现在**仍被 .gitignore 挡住吗（规则还在不在）；
 *   ② 索引和 HEAD 里**有没有**私料（已经泄露没有）；
 *   ③ pre-commit 的 forbidden 数组里那几条对应规则还在吗（第二道闸没被删）；
 * 外加反向一条：公开文件**不能**被误伤忽略——否则会悄悄漏掉真该入库的东西。
 *
 * 为什么要三重：单靠 .gitignore 挡不住 `git add -f`；单靠钩子挡不住 `--no-verify`；
 * 单靠这一闸挡不住"提交前那一刻"。三层判据不同、失效方式不同，才叫防复发。
 *
 * 用法：
 *   node scripts/private-path-gate.mjs            全树判定（verify / CI 跑这个）
 *   node scripts/private-path-gate.mjs --staged   额外查本次暂存区新增里有没有私料
 *   node scripts/private-path-gate.mjs --json     机器读
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const rootAt = argv.indexOf('--root');
const ROOT = rootAt >= 0 && argv[rootAt + 1]
  ? path.resolve(argv[rootAt + 1])
  : path.resolve(import.meta.dirname, '..');
const FLAGS = new Set(
  argv.filter((a, i) => a.startsWith('--') && a !== '--root' && argv[i - 1] !== '--root'),
);
const JSON_OUT = FLAGS.has('--json');
const STAGED = FLAGS.has('--staged');

const HOOK = '.githooks/pre-commit';

/**
 * 私料清单：一律是「本机的她 / 本机的运行时」，不是可交付的产品代码。
 * mode=dir 走目录前缀，mode=file 走单文件。mustIgnore 是 .gitignore 里应该有的规则
 * （CI 干净检出里这些目录根本不存在，靠 mustIgnore 才能判定"规则还在"，不会空跑）。
 */
const PRIVATE = [
  { p: 'knowledge-base', mode: 'dir', why: '真实群聊案例语料（含隐私）', rule: '/knowledge-base/' },
  { p: 'identity', mode: 'dir', why: '6 张身份内核卡', rule: '/identity/' },
  { p: 'roles', mode: 'dir', why: '角色人格设定', rule: '/roles/' },
  { p: 'constitution', mode: 'dir', why: '行为准则原文', rule: '/constitution/' },
  { p: '.workbuddy', mode: 'dir', why: '本机工具与凭据目录', rule: '/.workbuddy/' },
  { p: 'archive', mode: 'dir', why: '历史归档（旧版全文）', rule: '/archive/' },
  { p: 'config', mode: 'dir', why: '本机运行时配置', rule: '/config/' },
  { p: 'dsh-autonomous-mvp', mode: 'dir', why: '自治 MVP 本机数据', rule: '/dsh-autonomous-mvp/' },
  { p: 'daemons.json', mode: 'file', why: '含本机绝对路径与内部业务备注', rule: '/daemons.json' },
  { p: 'tools/set-video-endpoint.cmd', mode: 'file', why: '写死本机盘符/端口', rule: '/tools/set-video-endpoint.' },
];

/** 这些必须**不被**忽略：抽一批在仓库里存在的公开文件，防规则写太宽把真东西吞了。 */
const PUBLIC_PROBE = [
  'SECURITY.md',
  'CONTRIBUTING.md',
  '.gitignore',
  'scripts/verify.mjs',
  'scripts/private-path-gate.mjs',
  'daemons/README.md',
  'tools/modal_ltx.py',
  'src/bridge.js',
];

/** pre-commit 的 forbidden 数组里，私料对应的正则原样文本（改钩子规则名要同步改这里）。 */
const HOOK_PATTERNS = [
  '^knowledge-base/',
  '^identity/',
  '^roles/',
  '^constitution/',
  '\\.workbuddy/',
  '^archive/',
  '^config/',
  '^dsh-autonomous-mvp/',
  '^tools/set-video-endpoint\\.',
  '^[^/]+\\.(bat|cmd|vbs)$',
];

function git(args, opts = {}) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts, windowsHide: true }).trim();
  } catch (e) {
    return { error: (e.stdout || '').toString() + (e.stderr || '').toString(), status: e.status };
  }
}

/** check-ignore 命中返回命中的规则行，未命中返回 null（exit 1 是"没被忽略"，属正常）。 */
function ignoreRule(rel) {
  try {
    const out = execFileSync('git', ['check-ignore', '-v', rel], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    return out || null;
  } catch {
    return null;
  }
}

// ── 批量版（2026-12-26）────────────────────────────────────────────────────
// 为什么加：本闸原来给每条路径各 spawn 一次 git check-ignore / git ls-files，
// 55 次判定就是 55+ 次进程创建（Windows 上每次约 70ms），单道闸实测 6.8 秒。
// git 这两个子命令都支持一次传多个 pathspec，合并成 2 次调用即可，判定口径一字不改。
// 坑：check-ignore 只要**有一个**路径未被忽略就以 1 退出，但 stdout 里已命中的行照旧输出，
// 所以非零退出时必须从 e.stdout 取结果，不能当成失败把整批结果丢掉。
function parseIgnoreOut(txt, into) {
  for (const line of String(txt || '').split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const ruleLine = line.slice(0, tab).trim();
    const p = line.slice(tab + 1).trim();
    if (ruleLine && p) into.set(p, ruleLine);
  }
}

/** 一次问完所有路径 → Map<pathname, 规则行>；批量失败时返回 null，调用方回退逐条。 */
function ignoreRulesFor(rels) {
  const uniq = [...new Set(rels.filter(Boolean))];
  if (!uniq.length) return new Map();
  const into = new Map();
  try {
    const txt = execFileSync('git', ['check-ignore', '-v', '--', ...uniq], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    parseIgnoreOut(txt, into);
    return into;
  } catch (e) {
    // 有未命中项时必然非零退出：stdout 里的命中行仍然可信。
    parseIgnoreOut((e && e.stdout) || '', into);
    if (typeof (e && e.status) === 'number') return into; // 正常语义：1=有未命中
    return null; // 真失败（git 缺失/仓库不可用）→ 让调用方回退
  }
}

/** 一次取完这些路径下的已跟踪文件 → Map<probe, 行数组>；失败返回 null（回退逐条）。 */
function trackedUnder(probes) {
  const uniq = [...new Set(probes.filter(Boolean))];
  if (!uniq.length) return new Map();
  let txt;
  try {
    txt = execFileSync('git', ['ls-files', '--', ...uniq], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return null;
  }
  const all = txt ? txt.split('\n').filter(Boolean) : [];
  const out = new Map();
  for (const probe of uniq) {
    const p = probe.replace(/\/$/, '');
    out.set(probe, all.filter((f) => f === p || f.startsWith(p + '/')));
  }
  return out;
}

const results = [];
const add = (ok, id, why) => results.push({ ok, id, why });

// ① .gitignore 规则还在，且 ② 索引/HEAD 里没有私料
// 2026-12-22 实测：`git check-ignore` 对**不存在**的路径不做"它是不是目录"的推断，
// 带尾斜杠的规则（`/archive/`）必须传 `archive/` 才命中，传 `archive` 一律不命中。
// 本机这些目录是存在的所以老代码看着全过，干净检出（CI）里会整片误红。
const probeOf = (item) => (item.mode === 'dir' ? `${item.p}/` : item.p);
// 根目录真实存在的本机启动脚本（不靠猜名字，扫一遍）——提前到批量查询之前，好并进同一次 check-ignore。
const rootScripts = fs.readdirSync(ROOT).filter((f) => /\.(bat|cmd|vbs)$/i.test(f));
// 一次问完所有需要判定的路径；批量拿不到（git 异常）就退回逐条，宁可慢也不改判据。
const PROBES = PRIVATE.map(probeOf);
const ruleMap = ignoreRulesFor([...PROBES, ...rootScripts, ...PUBLIC_PROBE]);
const lsMap = trackedUnder(PROBES);
const ruleOf = (p) => (ruleMap ? (ruleMap.get(p) ?? null) : ignoreRule(p));
for (const item of PRIVATE) {
  const probe = probeOf(item);
  const rule = ruleOf(probe);
  if (!rule) {
    add(false, `ignored/${item.p}`, `.gitignore 没挡住 ${item.p}（${item.why}）——规则丢了，任何一次 git add -A 都能带上去`);
  } else if (!rule.includes(item.rule.replace(/^\//, '').replace(/\/$/, ''))) {
    // 命中了别的规则也算挡住，只是提示规则位置变过（不判红，只留痕）
    add(true, `ignored/${item.p}`, `被「${rule}」挡住（期望含 ${item.rule}，不判红但规则可能被改过）`);
  } else {
    add(true, `ignored/${item.p}`, item.why);
  }

  const tracked = lsMap ? (lsMap.get(probe) || []) : git(['ls-files', '--', probe]);
  if (Array.isArray(tracked)) {
    if (tracked.length) {
      const n = tracked.length;
      add(false, `index/${item.p}`, `索引里还有 ${n} 条私料（${item.why}）：${tracked.slice(0, 3).join(', ')}${n > 3 ? ' …' : ''}`);
    } else {
      add(true, `index/${item.p}`, '索引为空');
    }
  } else if (tracked && tracked.error) {
    add(false, `index/${item.p}`, `git ls-files 跑失败：${tracked.error.slice(0, 120)}`);
  } else {
    add(true, `index/${item.p}`, '索引为空');
  }
}

// 根目录真实存在的本机启动脚本（定义已提前到批量查询之前，这里只做判定）
for (const f of rootScripts) {
  const rule = ruleOf(f);
  add(Boolean(rule), `ignored-root/${f}`, rule ? '已忽略' : '根目录启动脚本没被忽略（写死本机盘符/端口）');
}

// ③ pre-commit 的 forbidden 还在
const hookPath = path.join(ROOT, HOOK);
if (!fs.existsSync(hookPath)) {
  add(false, `hook/${HOOK}`, '提交钩子文件不存在——第二道闸整个没了');
} else {
  const hookText = fs.readFileSync(hookPath, 'utf8');
  const arr = (hookText.match(/forbidden=\(([\s\S]*?)\n\)/) || [, ''])[1];
  for (const pat of HOOK_PATTERNS) {
    add(arr.includes(pat), `hook-forbidden/${pat}`, arr.includes(pat) ? '在 forbidden 数组里' : 'forbidden 数组里没有这条：git add -f 能绕过 .gitignore');
  }
}

// ④ 反向：公开文件没被误伤
for (const rel of PUBLIC_PROBE) {
  if (!fs.existsSync(path.join(ROOT, rel))) continue; // 干净检出里可能还没生成，跳过不判红
  const rule = ruleOf(rel);
  add(!rule, `public/${rel}`, rule ? `被误忽略（规则 ${rule}）——公开文件进不了库` : '可正常入库');
}

// ⑤ --staged：本次暂存的新增里有没有私料
if (STAGED) {
  const staged = git(['diff', '--cached', '--name-only', '--diff-filter=A']);
  if (typeof staged === 'string' && staged) {
    const files = staged.split('\n').filter(Boolean);
    const re = new RegExp(
      '^(?:' + HOOK_PATTERNS.join('|') + ')',
    );
    const bad = files.filter((f) => re.test(f));
    add(bad.length === 0, 'staged/private', bad.length ? `暂存区新增了私料：${bad.slice(0, 5).join(', ')}` : `新增 ${files.length} 个文件，无私料`);
  } else {
    add(true, 'staged/private', '暂存区没有新增文件');
  }
}

const bad = results.filter((r) => !r.ok);
if (JSON_OUT) {
  console.log(JSON.stringify({ ok: bad.length === 0, total: results.length, bad, results }, null, 2));
} else {
  for (const r of bad) console.log(`  ✗ [private-path] ${r.id}：${r.why}`);
  const head = bad.length ? `${bad.length} 项未过` : `${results.length} 项全过`;
  console.log(`[private-path] ${head}（私料 ${PRIVATE.length} 组 / 根脚本 ${rootScripts.length} 个 / 钩子规则 ${HOOK_PATTERNS.length} 条${STAGED ? ' / 含暂存区' : ''}）`);
}
process.exit(bad.length === 0 ? 0 : 1);
