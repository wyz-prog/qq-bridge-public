// ㉕ 测试「断言本机事实」必须收口成 SKIP —— 否则这份测试只在本机绿、一进 CI 就红。
//
// 起因（2026-12-20）：scripts/test-dsh-auth.mjs 断言"读到 browser-session 签名密钥"，
// 干净检出/CI 上没有 ~/.dsh，这条必然失败。它平时不在验证清单里，所以没人发现；
// 一登记进覆盖率清单（commit fc80ca7）就把 CI 打红：run 50595611550 `not ok 45 - scripts/test-dsh-auth.mjs`。
// 同类的高风险写法还有：直接读 config.json（不入库）、读 D:/… 本机绝对路径、连本地 3080 端口。
//
// 规则：scripts/test-*.mjs 里出现"读取本机事实"的写法，同一文件必须出现 SKIP（说明有跳过分支），
// 否则算违规。存量为债，按文件冻结在 scripts/test-local-fact-baseline.json，只许减不许增；
// 新增一处即红，不会又变成"以后新增又踩同一个坑"。
//
// 用法：node scripts/test-local-fact-guard-check.mjs [--json] [--update] [--report]
//
// --report（2026-12-20 加）：存量 243 个文件，一刀切「都要写 SKIP」不现实——一大半其实是自建夹具、
// 或者早就用 existsSync/try 兜住了。这个模式不判红，只把存量按「硬断言 / 有兜底」分个类，
// 列出真正会在 CI 上假红的行号，省得挨个文件读。
// 唯一的判据实现：逐行看「这一行是否读到本机事实、周围有没有兜底」。
// 2026-12-21 统一：原来 scan()（提交闸用）另有一套更粗的判法——「全文出现任一 PATTERN
// 且全文没有字面 SKIP 就算违规」，既不认 try/existsSync 兜底，也不认自建夹具，
// 于是同一个文件在 --report 里是「有兜底」、在提交闸里却是「新增违规」，两套阈值必然漂移。
// 现在两边都调 judgeFile()，只有这一份判据。
function judgeFile(text) {
  const lines = text.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!PATTERNS.some(([re]) => re.test(line))) continue;
    if (/^\s*(\/\/|\*)/.test(line)) continue; // 注释里提到不算
    const ctx = [lines[i - 2] || '', lines[i - 1] || '', line].join('\n');
    // config.json 只当「自建临时夹具」用时不算本机事实——文件先 mkdtempSync 造临时根、
    // 再用 path.join(root,'config.json') 写一份假配置，这种写法在干净检出/CI 上照样绿。
    // 现场：scripts/test-bridge-stage-10-startup.mjs、scripts/test-fns-store-unit.mjs（root 在 130 行外）。
    // 2026-12-23 修（审查挑出）：原来用 /mkdtempSync/(text) 判「全文任意位置出现过」，
    // 同一文件里别处有 mkdtempSync 就会给本文件所有 config.json 行整片豁免 → 真有硬读的行被漏报。
    // 改成认「临时根变量」：只有 path.join(<mkdtempSync 赋出来的变量>, 'config.json') 才算夹具
    // （窗口式判断会漏掉 test-fns-store-unit 这种 root 在 130 行外定义的写法）。
    const tmpRoots = [...text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*fs\.mkdtempSync\s*\(/g)].map((m) => m[1]);
    // 常见包装：const mk = () => fs.mkdtempSync(...) 然后 const root = mk() / opts.root ?? mk()。
    // 不认这一层就会把 butler 那两个「本来就全程临时目录」的测试误报成硬读本机事实。
    const tmpFns = [...text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\([^)]*\)\s*=>\s*fs\.mkdtempSync\s*\(/g)].map((m) => m[1]);
    for (const fn of tmpFns) {
      const call = new RegExp(`(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:[^;]*?\\b${fn}\\s*\\()`, 'g');
      for (const m of text.matchAll(call)) tmpRoots.push(m[1]);
    }
    const cfgFixture = /config\.json/.test(line)
      && tmpRoots.some((v) => new RegExp(`path\\.join\\(\\s*${v}\\b`).test(line));
    const guarded = cfgFixture || /SKIP|if\s*\(|\?\.|existsSync|try\s*\{|\|\||\?\?/.test(ctx);
    hits.push({ line: i + 1, guarded, text: line.trim().slice(0, 90) });
  }
  return hits;
}

// 2026-12-26：按文件指纹缓存扫描结果。这道闸每次提交都跑，899 个测试文件逐个
// readFileSync + 6 条预筛正则 + 逐行判（实测 1.3~2.1 秒），而其中 99% 这一笔根本没动。
// 缓存键 = 文件名，值 = { fp: "mtime:size", total: 命中总数, bad: 无兜底的命中, reason: 判据说明 }；
// 指纹不符才重扫。缓存的是「单个文件的扫描结果」而不是最终结论，基线变了、汇总口径变了都不受影响。
const scanCachePath = () => path.join(ROOT, 'state', 'gate-scan-cache', 'test-local-fact.json');
function readScanCache() {
  try { return JSON.parse(fs.readFileSync(scanCachePath(), 'utf8')); } catch { return {}; }
}
function writeScanCache(obj) {
  try {
    fs.mkdirSync(path.dirname(scanCachePath()), { recursive: true });
    fs.writeFileSync(scanCachePath(), JSON.stringify(obj));
  } catch { /* 写不进缓存不影响判定，下次重扫就是了 */ }
}
function fingerprintOf(abs) {
  try { const s = fs.statSync(abs); return `${Math.round(s.mtimeMs)}:${s.size}`; } catch { return 'gone'; }
}
// 扫一个测试文件；指纹与缓存一致就直接复用，不读盘、不跑正则。
function scanOneFile(f, read, cached) {
  const rel = `scripts/${f}`;
  const fp = fingerprintOf(path.join(ROOT, rel));
  const hit = cached[f];
  if (hit && hit.fp === fp) return hit;
  const text = read(rel);
  const hits = judgeFile(text);
  return {
    fp,
    total: hits.length,
    bad: hits.filter((h) => !h.guarded),
    reason: hits.length ? ((PATTERNS.find(([re]) => re.test(text)) || [])[1] || '读本机事实') : '',
  };
}

function classify() {
  const dir = path.join(ROOT, 'scripts');
  const files = fs.readdirSync(dir).filter((f) => /^test-.*\.mjs$/.test(f)).sort();
  const cached = readScanCache();
  const fresh = {};
  const hard = [];   // 读到本机事实、周围没有兜底
  const soft = [];   // 有 if/existsSync/try/|| 兜底
  for (const f of files) {
    if (f === 'test-local-fact-guard-check.mjs') continue;
    const rec = scanOneFile(f, (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'), cached);
    fresh[f] = rec;
    if (!rec.total) continue;
    (rec.bad.length ? hard : soft).push({ file: `scripts/${f}`, hard: rec.bad, guarded: rec.total - rec.bad.length });
  }
  writeScanCache(fresh);
  return { hard, soft };
}

const args = new Set(process.argv.slice(2));

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(?:[A-Za-z]:)/, (m) => m.slice(1))), '..');
const BASELINE = path.join(ROOT, 'scripts', 'test-local-fact-baseline.json');

// 每条：为什么是「本机事实」
const PATTERNS = [
  [/'\.\.\/config\.json'|"\.\.\/config\.json"|config\.json/, 'config.json 不入库，干净检出没有'],
  [/readBrowserSessionSecret\s*\(/, '~/.dsh 下的签名密钥，CI 没有'],
  [/resolveDshHome\s*\(\s*\)/, '~/.dsh 目录', ],
  [/127\.0\.0\.1:\d{2,5}/, '连本机端口，CI 上没有进程在听'],
  [/['"`][A-Za-z]:[\\/]/, '写死本机盘符路径'],
  [/\bDSH_BASE_URL\b/, '依赖本机环境变量'],
];

// 只看「这一笔会提交的那些测试」：未入库的工作树文件（别的会话正在写的半成品）不在判据里。
// 现场 2026-12-21：别人新建了 scripts/test-her-qq-send-egress.mjs 还没 add，我提交任何东西
// 都被判「新增 1 个测试断言本机事实」——红的是别人的半成品，不是我这笔。
// 读「本笔要落库的那一份」：commitScopeFiles 会把它换成索引优先的版本；没走过那道就退回工作树读。
let scopeReader = (rel) => {
  const abs = path.join(ROOT, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
};

function commitScopeFiles(dir) {
  // git 定位不到 / 命令失败 → 硬错，不许退化成「0 个文件 → 绿」。
  const r = spawnSync(gitBin(), ['ls-files', '-z', '--', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ls-files 失败：${(r.stderr || r.error?.message || '').trim()}`);
  const tracked = new Set((r.stdout || '').split('\0').filter(Boolean));
  const files = fs.readdirSync(dir).filter((f) => /^test-.*\.mjs$/.test(f)).sort();
  // 2026-12-22 夜补：上面只挡了「未入库」，没挡「已入库、别人正在改、还没 add」——
  // 这类文件 tracked 所以进集合，读的却是工作树内容，别人草稿里的硬断就算到我这笔头上。
  // 现场：scripts/test-fns-store-unit.mjs 被别人加了 2 处本机盘符路径还没提交，我这笔无关提交被拦。
  // 与 fixture-hostpath 那个检查器同一处漏法，一起修，别只补一边。
  const dirty = runGit(['diff', '--name-only', '-z', '--', 'scripts']);
  const staged = runGit(['diff', '--cached', '--name-only', '-z', '--', 'scripts']);
  // 已 add 的那份从索引读（提交时真正落库的内容）。先 add、之后又往工作树追加草稿时，
  // 光靠上面那道过滤放行了它，但读工作树会把没暂存的草稿算进本笔——审查 2026-12-22 抓到的第二半。
  scopeReader = (rel) => {
    if (staged.has(rel)) {
      const rr = spawnSync(gitBin(), ['show', `:${rel}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      if (rr.status === 0 && typeof rr.stdout === 'string') return rr.stdout;
    }
    const abs = path.join(ROOT, rel);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  };
  return files
    .filter((f) => tracked.has(`scripts/${f}`))
    .filter((f) => !(dirty.has(`scripts/${f}`) && !staged.has(`scripts/${f}`)));
}

function runGit(a) {
  const r = spawnSync(gitBin(), a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} 失败：${(r.stderr || r.error?.message || '').trim()}`);
  return new Set((r.stdout || '').split('\0').filter(Boolean));
}

function scan() {
  const dir = path.join(ROOT, 'scripts');
  const files = commitScopeFiles(dir);
  const cached = readScanCache();
  const fresh = {};
  const offenders = []; // { file, hits: [reason] }
  for (const f of files) {
    if (f === 'test-local-fact-guard-check.mjs') continue;
    // 与 --report 共用同一份 per-file 缓存：判据都是 judgeFile，只是一个只看 hard 一个分 hard/soft。
    const rec = scanOneFile(f, scopeReader, cached);
    fresh[f] = rec;
    if (!rec.bad.length) continue;
    offenders.push({ file: `scripts/${f}`, hits: rec.reason ? [rec.reason] : ['读本机事实'] });
  }
  writeScanCache(fresh);
  return { files: files.length, offenders };
}

if (args.has('--report')) {
  const { hard, soft } = classify();
  console.log(`[local-fact] 存量分类：硬断言 ${hard.length} 个文件 / 有兜底 ${soft.length} 个文件`);
  for (const h of hard.slice(0, 30)) {
    console.log(`  ✗ ${h.file}（${h.hard.length} 行硬读数）`);
    for (const l of h.hard.slice(0, 2)) console.log(`      L${l.line}: ${l.text}`);
  }
  if (hard.length > 30) console.log(`  … 另有 ${hard.length - 30} 个`);
  process.exit(0);
}

const { files, offenders } = scan();

// ── 判据 ⑯（2026-12-22）：整体 skip 假绿 ────────────────────────────────
// 现场：test-wake-life-inject.mjs 依赖私有真源（state/life-line/store.json 不入库），
// 第一版修法是 const t = (n, fn) => HAS_STORE ? test(n, fn) : test(n, { skip }, () => {});
// 结果 CI 上 10 条用例 0 通过、全 skip，文件照样显示绿 —— 等于把测试关掉换绿灯。
// 审查判 FAIL，判得对。正确做法是给缺失的源造等价 fixture 让用例真跑
// （该文件的 makeStateDir 现在有真库用真库、没有就写 fixture，CI 上 10/10 真跑）。
// 所以这里判死一类写法：文件里直接写的顶层 test( 为 0，而所有用例都经同一个
// 「条件 ? test(...) : test(..., { skip })」包装 → 红，要求 fixture 化或按用例逐个 skip。
function wholeSkipProblems() {
  const dir = path.join(ROOT, 'scripts');
  const bad = [];
  for (const n of fs.readdirSync(dir)) {
    if (!/^test-.*\.mjs$/.test(n) || n === 'test-local-fact-guard-check.mjs') continue;
    const text = fs.readFileSync(path.join(dir, n), 'utf8');
    if ((text.match(/^test\(/gm) || []).length > 0) continue;
    if (/\?\s*test\(/.test(text) && /\{\s*skip\s*:/.test(text)) bad.push(`scripts/${n}`);
  }
  return bad;
}
const wholeSkip = wholeSkipProblems();
if (wholeSkip.length) {
  console.error(`✗ 有 ${wholeSkip.length} 个测试把全部用例包进同一个条件 skip（整份文件在 CI 上一条不跑还显示绿）：${wholeSkip.join('、')}`);
  console.error('  改法：给缺失的源造等价 fixture（本机有真源就用真源），让用例真跑；确实无法 fixture 才按用例逐个 skip。');
  process.exit(1);
}

if (args.has('--update')) {
  fs.writeFileSync(BASELINE, JSON.stringify({
    note: '测试断言本机事实却没写 SKIP 的存量清单，只许减不许增；--update 才写',
    at: new Date().toISOString(),
    files: offenders.map((o) => o.file),
  }, null, 2) + '\n');
  console.log(`[local-fact] 基线已写：${offenders.length} 个文件`);
  process.exit(0);
}

let base = [];
try { base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).files ?? []; } catch { /* 没有基线就按空处理，宁红不绿 */ }
const baseSet = new Set(base);
const added = offenders.filter((o) => !baseSet.has(o.file));
const fixed = base.filter((f) => !offenders.some((o) => o.file === f));

if (args.has('--json')) {
  console.log(JSON.stringify({ scanned: files, offenders, baseline: base.length, added: added.map((a) => a.file), fixed }, null, 2));
} else {
  console.log(`[local-fact] 扫了 ${files} 个测试文件，${offenders.length} 个断言本机事实却没 SKIP（基线 ${base.length}）`);
  for (const o of offenders) console.log(`  ${baseSet.has(o.file) ? '（存量）' : '✗ 新增'} ${o.file} — ${o.hits.join(' / ')}`);
  if (fixed.length) console.log(`  ↓ 已收口可下调基线：${fixed.join('、')}（跑 --update 或先删基线里这几行）`);
}

if (added.length) {
  console.error(`✗ 有 ${added.length} 个测试新断言本机事实却没有 SKIP 分支：${added.map((a) => a.file).join('、')}`);
  console.error('  改法：读不到就 results.push(`SKIP …`) 并跳过这段，别用 check() 记 FAIL —— 环境缺失不是产品缺陷。');
  process.exit(1);
}
process.exit(0);
