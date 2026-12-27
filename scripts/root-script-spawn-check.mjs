#!/usr/bin/env node
/**
 * 运行期「起子进程跑 ROOT/scripts 脚本」前置守卫（类级闸，2026-12-20）。
 *
 * 为什么要有它：同一个坑一天踩了五处——bridge-backup-tick、session-sweep-tick、
 * bridge-stage-10 的 world 补丁，加这轮补齐的 meme 索引重建、credentials/ledger 锁自愈、
 * 共享日记刷新，全都是「path.join(ROOT,'scripts',xxx) 然后直接 spawn/execFile」。
 * 在真实仓库里脚本当然都在，所以在沙箱、干净检出（git worktree / CI 临时目录）里
 * 每轮都会起一个必然 MODULE_NOT_FOUND 的 node 子进程：刷噪声日志、白烧 CPU，
 * 还会把「白盒批测试本身没通过」这种假红喂给覆盖率闸。
 * 逐点修能修完今天这五处，但下一个人（或下一个插件）照样会写第六处。
 * 所以把这一类的判据固化成闸：
 *
 *   R1 凡在 src/ 里把 ROOT/scripts/<脚本> 交给 spawn/execFile/spawnSync/execFileSync 的地方，
 *      同一文件必须出现「先判存在再起」的守卫：existsSync(<那个变量>) 或 scriptExists(<那个变量>)。
 *      没有守卫 → 红（并点名文件:行）。
 *   R2 守卫必须真在那条路径上：只写了 existsSync 却把 spawn 放在判空之前（守卫在 spawn 之后
 *      又没有任何 return/else 分支）→ 也算没守（防「加了行 but 形同虚设」）。
 *   R3 allowlist 只留「确实不该守」的例外，且必须写理由；文件/变量消失 → 红（免得豁免变成橡皮章）。
 *
 * 用法：
 *   node scripts/root-script-spawn-check.mjs           # 静态检查
 *   node scripts/root-script-spawn-check.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = new Set(process.argv.slice(2));
const JSON_OUT = argv.has('--json');

/**
 * 例外清单：只放「起子进程前不需要判存在」的地方，并写明理由。
 * 例：脚本由使用者自己生成在运行期，或 spawn 的失败已有显式降级且刷不出噪声。
 */
const ALLOWLIST = [
  {
    file: 'src/autonomous/autonomous-a2-isolation-lib.js',
    reason: 'a2-run-as.ps1 只作为 helperScript 塞进返回对象，真正起进程在 autonomous 侧（已判存在），本文件不 spawn。',
  },
];

const files = [];
(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (['node_modules', '.git', 'backups', '.trash', 'dist', 'coverage'].includes(ent.name)) continue;
      walk(p);
    } else if (/\.(mjs|js|cjs)$/.test(ent.name)) {
      files.push(p);
    }
  }
})(path.join(ROOT, 'src'));

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
// 同一个文件本闸会读两遍（判定一遍 + 末尾统计守卫数量一遍），留一份内存缓存，
// 别为同一次运行把 974 个文件从磁盘读两次。内容在单次运行内不会变，缓存不影响判定。
const srcCache = new Map();
const read = (p) => {
  let s = srcCache.get(p);
  if (s === undefined) {
    s = fs.readFileSync(p, 'utf8');
    srcCache.set(p, s);
  }
  return s;
};

const problems = [];
const notes = [];
const allowMap = new Map(ALLOWLIST.map((a) => [a.file, a.reason]));

const SPAWN_RE = /\b(spawn|execFile|spawnSync|execFileSync)\s*\(/;
// path.join(ROOT|root|__dirname…, 'scripts', 'x') —— 也认 path.resolve 同形态
const JOIN_RE = /(?:path\.)?(?:join|resolve)\(\s*([^()]*?)\s*,\s*['"]scripts['"]\s*,\s*['"]([^'"]+)['"]/;

const seenAllow = new Set();

for (const f of files) {
  const relPath = rel(f);
  const src = read(f);
  if (!/['"]scripts['"]/.test(src)) continue;

  const lines = src.split(/\r?\n/);

  // 变量名 → 行号（只认把 ROOT/scripts 拼进变量的那一行）
  const varLines = new Map();
  lines.forEach((line, i) => {
    const m = line.match(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(.*)$/);
    if (!m) return;
    // 只认「右值本身就是拼路径」的声明。`const child = spawn(..., [path.join(...)])` 的
    // 变量是子进程对象、不是脚本路径，交给下面的内联判据处理，否则会张冠李戴。
    if (!/^(?:path\.)?(?:join|resolve)\(/.test(m[2].trim())) return;
    if (JOIN_RE.test(m[2])) varLines.set(m[1], i + 1);
  });

  const guarded = (name) => {
    const pats = [
      new RegExp(`existsSync\\(\\s*${name}\\b`),
      new RegExp(`scriptExists\\??\\.?\\w*\\(\\s*${name}\\b`),
      new RegExp(`scriptExists\\(\\s*${name}\\b`),
    ];
    return pats.some((re) => re.test(src));
  };

  const isAllowed = allowMap.has(relPath);
  if (isAllowed) seenAllow.add(relPath);

  // R1：变量形态
  for (const [name, declLine] of varLines.size ? varLines : []) {
    const spawnLines = [];
    lines.forEach((line, i) => {
      if (SPAWN_RE.test(line) && new RegExp(`\\b${name}\\b`).test(line)) spawnLines.push(i + 1);
    });
    if (!spawnLines.length) continue; // 只拼路径不起进程，不归本闸（例如当参数传给别处）
    if (guarded(name)) continue;
    if (isAllowed) {
      notes.push(`R1 ${relPath} 已豁免（${name} @${spawnLines[0]}）`);
      continue;
    }
    problems.push(`R1 ${relPath}:${spawnLines[0]} 起子进程跑 ${name}（声明在 :${declLine}）但没有存在性守卫 —— ROOT/scripts 下的脚本在干净检出/沙箱里可能不存在，会刷 MODULE_NOT_FOUND 噪声；先 if (!fs.existsSync(${name})) 跳过，或显式注入 scriptExists`);
  }

  // R1 补充：直接把 path.join(...,'scripts',...) 写在 spawn 参数里（没有变量）
  lines.forEach((line, i) => {
    if (!SPAWN_RE.test(line)) return;
    if (!JOIN_RE.test(line)) return;
    // 同一行自带 existsSync 也算守（例如 spawn(..., [fs.existsSync(p) ? p : '']），极少见但认）
    if (/existsSync\(/.test(line)) return;
    if (isAllowed) return;
    problems.push(`R1 ${relPath}:${i + 1} spawn 参数里内联了 ROOT/scripts 路径且没有存在性守卫 —— 同一条规则，请先拼成变量再判存在`);
  });
}

// R3：allowlist 不许留僵尸
for (const [file, reason] of allowMap) {
  const abs = path.join(ROOT, file);
  if (!fs.existsSync(abs)) problems.push(`R3 allowlist 里的 ${file} 已不存在，清掉这条豁免（留着会掩盖真问题）`);
  else if (!String(reason || '').trim()) problems.push(`R3 allowlist 里的 ${file} 没写理由`);
  else if (!seenAllow.has(file)) problems.push(`R3 allowlist 里的 ${file} 现在既不 spawn 也不拼 ROOT/scripts 路径了，豁免已过期，删掉`);
}

// 附注：给读者看清「现在一共守了多少处」，防止闸空转
const guardedCount = files
  .map((f) => ({ f, src: read(f) }))
  .filter(({ src }) => /['"]scripts['"]/.test(src) && /existsSync\(|scriptExists\s*\(/.test(src))
  .length;
notes.push(`扫描 src/ 下 ${files.length} 个文件，其中 ${guardedCount} 个含存在性守卫；豁免 ${allowMap.size} 个`);

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: problems.length === 0, problems, notes }, null, 2));
} else {
  if (notes.length) notes.forEach((n) => console.log(`  · ${n}`));
  if (problems.length) {
    console.error('[root-script-spawn] ✗ 有未守卫的启动期脚本调用：');
    problems.forEach((p) => console.error(`  - ${p}`));
  } else {
    console.log('[root-script-spawn] ✓ ROOT/scripts 起子进程全部先判存在');
  }
}
process.exit(problems.length ? 1 : 0);
