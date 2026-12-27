#!/usr/bin/env node
/**
 * 测试夹具「写死本机绝对路径」棘轮（类级闸，2026-12-20）。
 *
 * 为什么要有它：今天 CI 连红两次，其中一次是 scripts/test-micro-factories-batch20.mjs 把
 * ROOT 写成 '/srv/\qq-bridge'——Windows 上那目录当然在，Linux runner 上没有。同一天还有
 * src/dsh/probe-failure-classify.mjs 没入库、本地能 import 的坑。两个都是同一类：
 * 「测试拿本机环境当事实」，本地全绿、CI 全红，而且看不出原因（跑 42ms 就死）。
 * 全库现在还有几十处这种字面量，一次性清完风险大（很多是给路径归一函数当纯字符串夹具，
 * 不碰盘、删了反而丢覆盖），所以这里做成棘轮：
 *
 *   R1 每个测试文件的命中数不许超过基线（新增一处就红）。
 *   R2 基线里的文件不存在了 → 红（删测试不能顺手把债抹掉，得显式 --update）。
 *   R3 命中数低于基线 → 提示可收紧（跑 --update 把基线降下来）。
 *
 * 判据只看「字面量出现在 fs 调用同一行/同一表达式」吗？不看——静态猜语义不可靠。
 * 棘轮只管「不许变多」，把判断留给写测试的人：要么改成 mkdtemp / import.meta.url，
 * 要么明确 --update 记债。
 *
 * 用法：
 *   node scripts/test-fixture-hostpath-check.mjs            # 查（CI/钩子用）
 *   node scripts/test-fixture-hostpath-check.mjs --json
 *   node scripts/test-fixture-hostpath-check.mjs --update    # 收紧/立基线
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBin } from './lib/git-bin.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BASELINE = path.join(HERE, 'test-fixture-hostpath-baseline.json');
const argv = new Set(process.argv.slice(2));
const JSON_OUT = argv.has('--json');
const UPDATE = argv.has('--update');

// 入库脚本清单：git 定位不到 / 命令失败一律当硬错（fail closed），
// 否则「过滤未入库文件」会把空集合当成「没东西要查」照常报绿。
function listTracked(root) {
  const r = spawnSync(gitBin(), ['ls-files', '-z', '--', 'scripts'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ls-files 失败：${(r.stderr || r.error?.message || '').trim()}`);
  return (r.stdout || '').split('\0').filter(Boolean);
}

// 本机专属绝对路径：仓库盘符路径、开发机用户目录、历史拆分目录。
const PATTERNS = [
  /[A-Za-z]:[\\/]qq-bridge(?![-\w])/g,
  /[A-Za-z]:[\\/]qq-bridge-split/g,
  /C:[\\/]Users[\\/]user/g,
  /D:[\\/]agent-data/g,
];

// 只扫「会进库的测试」：未入库的工作树新文件（别的会话的半成品）不算新增。
// 现场 2026-12-21：别人刚写的 scripts/test-her-qq-send-egress.mjs 还没 add，
// 就让我的提交被判「有新的本机路径写死」——判据不该跟着别人的草稿跑。
const trackedTests = new Set(
  listTracked(ROOT).map((p) => p.replace(/^scripts\//, '')),
);

// 2026-12-22 夜补：上一版只按「是否入库」过滤，漏了「已入库、别人正在改、还没 add」这一种——
// 文件 tracked 所以进集合，内容读的是工作树，于是别人草稿里的路径算到我这笔头上。
// 现场：scripts/test-fns-store-unit.mjs 已入库，隔壁会话往里加了 2 处本机盘符路径还没提交，
// 我这笔毫不相干的提交就被判「有新的本机路径写死」，和 2026-12-21 那次同源。
// 现在只认「这一笔真要落库的内容」= 工作树与索引一致的文件 ∪ 本笔已 add 的文件。
function selfScope(root) {
  const run = (a) => {
    const r = spawnSync(gitBin(), a, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')} 失败：${(r.stderr || r.error?.message || '').trim()}`);
    return new Set((r.stdout || '').split('\0').filter(Boolean));
  };
  return {
    dirty: run(['diff', '--name-only', '-z', '--', 'scripts']),          // 工作树 vs 索引：别人的半成品
    staged: run(['diff', '--cached', '--name-only', '-z', '--', 'scripts']), // 本笔已 add
  };
}
const SCOPE = selfScope(ROOT);

// 读「这一笔要落库的那一份」：已 add 的文件从索引读（git show :文件），否则读工作树。
// 为什么不能一律读工作树（2026-12-22 夜，审查提的第二半）：文件可以先 add、之后再往工作树追加草稿，
// 这时它既在 dirty 又在 staged，上面那道过滤放行它，但读工作树就把没暂存的草稿也算进本笔了。
// 判据要盯的是「索引里那份」，那才是提交时真正落库的内容。
function readScoped(rel) {
  if (SCOPE.staged.has(rel)) {
    const r = spawnSync(gitBin(), ['show', `:${rel}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status === 0) return r.stdout || '';
    // 索引里拿不到（例如删除了一半）就退回工作树，别把文件当成空内容放过。
  }
  const abs = path.join(ROOT, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
}

const files = fs.readdirSync(path.join(ROOT, 'scripts'))
  .filter((n) => /^test-.*\.m?js$/.test(n) && trackedTests.has(n))
  // 已入库但工作树有未暂存改动、又不在本笔暂存里的文件 = 别人的草稿，不进本笔判据。
  .filter((n) => {
    const rel = `scripts/${n}`;
    return !(SCOPE.dirty.has(rel) && !SCOPE.staged.has(rel));
  })
  .sort();

const counts = {};
for (const name of files) {
  const src = readScoped(`scripts/${name}`);
  let n = 0;
  for (const re of PATTERNS) n += (src.match(re) || []).length;
  if (n) counts[name] = n;
}

const loadBaseline = () => {
  if (!fs.existsSync(BASELINE)) return null;
  try {
    return JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  } catch (e) {
    console.error(`[fixture-hostpath] 基线读不动：${e.message}`);
    process.exit(2);
  }
};

const saveBaseline = () => {
  const doc = {
    at: new Date().toISOString(),
    note: '测试夹具里写死本机绝对路径（D:/qq-bridge、/home/user 等）的逐文件计数。只许减不许增：新增一处就红。收紧后跑 --update。由 scripts/test-fixture-hostpath-check.mjs 维护。',
    counts,
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return doc;
};

const prev = loadBaseline();
if (UPDATE || !prev) {
  const doc = saveBaseline();
  const total = Object.values(doc.counts).reduce((a, b) => a + b, 0);
  if (JSON_OUT) {
    console.log(JSON.stringify({ mode: UPDATE ? 'update' : 'bootstrap', pass: true, files: Object.keys(doc.counts).length, total }));
    process.exit(0);
  }
  console.log(`【fixture-hostpath】${UPDATE ? '基线已更新' : '首次运行，已生成基线'}：${Object.keys(doc.counts).length} 个测试文件 / ${total} 处`);
  process.exit(0);
}

const base = prev.counts || {};
const problems = [];
const notes = [];
let curTotal = 0;
for (const [file, n] of Object.entries(counts)) {
  curTotal += n;
  const b = base[file] || 0;
  if (n > b) problems.push(`R1 scripts/${file} 写死本机路径 ${b}→${n} 处：测试要能在 Linux runner 跑，改成 mkdtemp / import.meta.url 解析仓库根`);
}
for (const file of Object.keys(base)) {
  if (!fs.existsSync(path.join(ROOT, 'scripts', file))) problems.push(`R2 基线里的 scripts/${file} 已不存在：删测试不能顺手抹债，确认后跑 --update`);
}
const baseTotal = Object.values(base).reduce((a, b) => a + b, 0);
if (curTotal < baseTotal) notes.push(`R3 写死本机路径比基线少 ${baseTotal - curTotal} 处（${baseTotal}→${curTotal}），可跑 --update 收紧`);
notes.push(`扫描 ${files.length} 个测试文件，命中 ${curTotal} 处（基线 ${baseTotal} 处 / ${Object.keys(base).length} 个文件）`);

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: problems.length === 0, problems, notes, counts }, null, 2));
} else {
  notes.forEach((n) => console.log(`  · ${n}`));
  if (problems.length) {
    console.error('[fixture-hostpath] ✗ 有新的本机路径写死：');
    problems.forEach((p) => console.error(`  - ${p}`));
  } else {
    console.log('[fixture-hostpath] ✓ 没有新增写死本机路径（存量按基线冻结）');
  }
}
process.exit(problems.length ? 1 : 0);
