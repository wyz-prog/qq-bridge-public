#!/usr/bin/env node
// 散装测试全量体检（2026-11-18）——「盲区」的系统性巡检工具，已接进主回归（regression-check 的 K 组）。
//
// 背景：主回归 regression-check.mjs 只点名十几个脚本（纪律：纯函数、不写真实 state、不联网、
// 不碰桥）。scripts/ 下 179 个 test-*.mjs 的其余部分靠人手动跑 = 天然盲区。11-17 那次
// "主回归全绿但散装红了 18 个"就是这么来的（见 knowledge-base/cases/20261117-...）。
//
// 本脚本的定位：**全量巡检 + 分诊**，既是人工体检工具，也是主回归的一环。
//   · 默认只跑「安全脚本」（源码无环境依赖、无真实 state 写入）——逐个实跑，退出码即结果。
//   · 环境依赖类（DSH/Playwright/SnowLuma/网络）默认标 SKIP-ENV，可用 --all 强制跑（大概率红，
//     属已知环境缺失，不是产品回归）。
//   · 写真实 state / 起桥类标 SKIP-SIDE，绝不在体检里跑。
//   · --exclude= 排除「主回归已点名」的脚本：同一脚本不跑两遍、也不报两处红。
//   · 并发跑（--conc=，默认 4）；并发下偶发失败的**串行重跑确认一次**：过了记 FLAKY（不算红），
//     仍红才算真红 —— 免得把并发噪声当成回归。
//   · exit 1 = 有真红/超时需要分诊；0 = 全绿（含 FLAKY 与跳过项）。
//
// 用法：
//   node scripts/sweep-tests.mjs                    # 默认：跑安全脚本（并发 8）
//   node scripts/sweep-tests.mjs --all              # 连环境依赖一起跑（诊断用）
//   node scripts/sweep-tests.mjs --json             # JSON 输出，便于归档/比对
//   node scripts/sweep-tests.mjs --only=emotion     # 只跑文件名含 emotion 的
//   node scripts/sweep-tests.mjs --exclude=a.mjs,b.mjs
//   node scripts/sweep-tests.mjs --conc=8
//
// 纪律：本脚本只读源码 + 子进程跑测试，不改任何项目文件。测试脚本自身写 os.tmpdir() 属允许范围。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const ALL = argv.includes('--all');
const JSON_OUT = argv.includes('--json');
const onlyArg = argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? onlyArg.slice('--only='.length).toLowerCase() : '';
// 分层（2026-11-19）：fast = 每次回归跑（实测 <=1s）；slow = 慢层，交给巡检层；all = 两层都跑。
// 为什么分：实测 170 份里 30 份 >1s，吃掉 2/3 的 CPU 时间，而它们守的都是
// 「慢但重要」的东西（等 DSH、抽帧、等回复）—— 每次回归都等一遍是纯浪费。
const LAYER = (argv.find((a) => a.startsWith('--layer='))?.slice('--layer='.length) || 'fast').toLowerCase();
const concArg = argv.find((a) => a.startsWith('--conc='));
// 并发度按层给：fast 层 8 路（都是毫秒级纯函数）；slow 层 2 路 ——
// 慢脚本普遍在等端口/等 DSH/等回复，挤在一起会互相干扰（实测慢层 8 路时墙钟 54s，
// 且并发失败要靠串行重跑兜底）。--conc= 可覆盖。
const CONC = Math.max(1, Math.min(16, Number(concArg ? concArg.slice('--conc='.length) : (LAYER === 'slow' ? 2 : 8)) || (LAYER === 'slow' ? 2 : 8)));
const exclArg = argv.find((a) => a.startsWith('--exclude='));
const EXCLUDE = new Set((exclArg ? exclArg.slice('--exclude='.length) : '').split(',').map((s) => s.trim()).filter(Boolean));
const TIMEOUT_MS = 30_000;

// 环境依赖特征：命中即默认 SKIP-ENV（这些脚本要么连服务、要么要浏览器）
const ENV_RE = /playwright|chromium|puppeteer|\bCDP\b|snowluma|websocket|localhost:\d+|127\.0\.0\.1:\d+|\bfetch\s*\(|\bhttps?:\/\//i;
// 副作用特征：写真实 state 或起桥。注意 test 脚本常写 os.tmpdir()——那不算。
const SIDE_RE = /(?:writeFileSync|appendFileSync|unlinkSync|rmSync|mkdirSync)\s*\([^)]*(?:state|\\|\/)/i;
const BRIDGE_RE = /spawn\s*\([^)]*bridge|restart.*bridge|ops\.mjs\s+restart/i;

// 环境豁免名单 = ① 早年确认过的纯函数测试 3 份 ② 实测生成名单（见下）。
// ② 的来源是 node scripts/sweep-tests.mjs --all --json 的**实跑结果**，不是源码猜测：
// 源码里出现 https:// 或 fetch( 就判 ENV 太粗（很多测试只是拿常量做断言），
// 结果 47 份「环境依赖」里其实有 36 份在本机跑得通且 <=2s —— 收回来才是真的提覆盖。
const ENV_EXEMPT = new Set([
  'test-stickers.mjs', 'test-tts-speak.mjs', 'test-md-to-plain.mjs'
]);
const EXEMPT_SLOW = new Set();
const EXEMPT_ENV = new Set();
try {
  const exemptFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'sweep-env-exempt.json'), 'utf8'));
  // 名单字段名两代并存：旧版叫 safe（2026-11-18），新版叫 fast（2026-11-19 分层）。两个都读。
  for (const f of exemptFile.fast || exemptFile.safe || []) ENV_EXEMPT.add(f);
  for (const f of exemptFile.slow || []) EXEMPT_SLOW.add(f);
  for (const f of exemptFile.env || []) EXEMPT_ENV.add(f);
} catch { /* 名单文件缺失时按硬编码三项走，体检照常能跑 */ }

const scriptsDir = path.join(ROOT, 'scripts');
let files = fs.readdirSync(scriptsDir)
  .filter((f) => /^test-.*\.mjs$/.test(f) && !f.includes('.bak'))
  .sort();
if (ONLY) files = files.filter((f) => f.toLowerCase().includes(ONLY));

// 分类缓存 + 递归继承（2026-11-18 第 2 版）：
// 教训——只看一层会误判。test-doctor-summary-channel 自己一个网络字样都没有，
// 但它 execFileSync 跑 scripts/doctor.mjs，而 doctor 会真去探针连厂商 → 它其实是 ENV 类。
// 只看一层的结果：它被当成 SAFE 跑，每次回归白等 27.5 秒，还把「体检会联网」这件事藏住了。
// 所以：脚本若调起其它脚本，继承被调脚本的性质（ENV/SIDE）。
// 继承方向是「宁可少跑不可假红」：判成 ENV 只会少覆盖，不会造红。
const SCRIPT_SET = new Set(fs.readdirSync(scriptsDir).filter((f) => f.endsWith('.mjs') && !f.includes('.bak')));
const CALL_RE = /(?:execFileSync|execFile|spawnSync|spawn)\s*\(/g;

/** 找出这个脚本「调起来」的其它脚本（只看调用点附近的文件名，避免注释里提到就误判）。 */
function referencedScripts(src2) {
  const out = new Set();
  CALL_RE.lastIndex = 0;
  let m;
  while ((m = CALL_RE.exec(src2)) !== null) {
    const win = src2.slice(m.index, m.index + 260);
    for (const mm of win.matchAll(/['"]([A-Za-z0-9._-]+\.mjs)['"]/g)) out.add(mm[1]);
  }
  return [...out].filter((n) => SCRIPT_SET.has(n));
}

const kindCache = new Map();
function classify(file, seen = new Set()) {
  if (kindCache.has(file)) return kindCache.get(file);
  if (seen.has(file)) return 'FAST';
  seen.add(file);
  const src2 = fs.readFileSync(path.join(scriptsDir, file), 'utf8');
  let kind;
  // 名单优先，且**不再被递归改写**（2026-11-19 修的 bug）：
  // 名单是实测结论，比源码启发式准。此前名单里的 fast 脚本会因「调起了被源码判 ENV 的脚本」
  // 被递归继承成 ENV → 明明实测能跑却被跳过（SKIP-ENV 一度从 8 涨到 34）。
  if (ENV_EXEMPT.has(file)) { kindCache.set(file, 'FAST'); return 'FAST'; }
  if (EXEMPT_SLOW.has(file)) { kindCache.set(file, 'SLOW'); return 'SLOW'; }
  if (EXEMPT_ENV.has(file)) { kindCache.set(file, 'ENV'); return 'ENV'; }
  if (BRIDGE_RE.test(src2) || SIDE_RE.test(src2)) kind = 'SIDE';
  else if (ENV_RE.test(src2)) kind = 'ENV';
  else kind = 'FAST';
  if (kind === 'FAST') {
    for (const ref of referencedScripts(src2)) {
      const rk = classify(ref, seen);
      if (rk === 'ENV') { kind = 'ENV'; break; }
      if (rk === 'SIDE') kind = 'SIDE';
    }
  }
  kindCache.set(file, kind);
  return kind;
}

async function run(file) {
  const t0 = Date.now();
  try {
    const { stdout } = await execFileP(process.execPath, [path.join(scriptsDir, file)], {
      cwd: ROOT, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024
    });
    const tail = (stdout || '').trim().split('\n').slice(-1)[0] || '';
    return { status: 'PASS', ms: Date.now() - t0, detail: tail.slice(0, 100) };
  } catch (e) {
    const raw = String(e?.stderr || e?.stdout || e?.message || '').trim();
    const lines = raw.split('\n').filter(Boolean);
    // 失败摘录取「最有信息量」的那行：优先带 ❌/✗ 的断言失败行，其次 Error 行，
    // 最后才退到末行（末行常常只是 'Node.js v24.14.1' 这种没信息量的）。
    const marked = lines.find((l) => l.includes('❌') || l.includes('✗'));
    const errLine = lines.find((l) => /\bError\b|错误|失败/.test(l));
    const tail = marked || errLine || ('退出码非 0（末行：' + (lines.slice(-1)[0] || '(无输出)') + '）');
    const timedOut = e?.killed || e?.code === 'ETIMEDOUT' || /ETIMEDOUT|timed out/i.test(raw);
    return { status: timedOut ? 'TIMEOUT' : 'FAIL', ms: Date.now() - t0, detail: tail.slice(0, 140) };
  }
}

/** 并发跑一批脚本：limit 路 worker 抢同一个游标，谁空谁拿下一个。 */
async function runPool(list, limit) {
  const out = new Array(list.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= list.length) return;
      out[idx] = { file: list[idx], ...(await run(list[idx])) };
    }
  });
  await Promise.all(workers);
  return out;
}

const results = [];
const todo = [];
for (const f of files) {
  if (EXCLUDE.has(f)) {
    results.push({ file: f, kind: 'EXCLUDED', status: 'SKIP-EXCLUDED', ms: 0, detail: '主回归已点名，不重复跑' });
    continue;
  }
  const kind = classify(f);
  if (kind === 'SIDE') {
    results.push({ file: f, kind, status: 'SKIP-SIDE', ms: 0, detail: '写真实 state / 起桥，体检不跑' });
    continue;
  }
  if (kind === 'ENV' && !ALL) {
    results.push({ file: f, kind, status: 'SKIP-ENV', ms: 0, detail: '环境依赖（服务/浏览器/网络），--all 可强制跑' });
    continue;
  }
  // 分层选择：fast 每次回归跑；slow 交给巡检层；all 两层都跑。
  const inLayer = LAYER === 'all' || (LAYER === 'fast' && kind === 'FAST') || (LAYER === 'slow' && kind === 'SLOW');
  if (!inLayer) {
    results.push({ file: f, kind, status: 'SKIP-LAYER', ms: 0, detail: '不在本次层（' + LAYER + '）' + (kind === 'SLOW' ? '；慢层由巡检跑' : '') });
    continue;
  }
  todo.push(f);
}

const wall0 = Date.now();
const ran = await runPool(todo, CONC);
results.push(...ran);
// 并发噪声复核：失败/超时的**串行重跑一次**。过了记 FLAKY（报告但不算红），
// 仍红才算真红 —— 否则并发偶发会被当成回归，把人引到错方向。
for (const r of ran) {
  if (r.status === 'PASS') continue;
  const first = r.detail;
  const again = await run(r.file);
  if (again.status === 'PASS') {
    r.status = 'FLAKY';
    r.detail = `并发下偶发失败，串行重跑通过（${again.detail}）`;
    r.firstDetail = first;
  } else {
    r.detail = again.detail;
    r.firstDetail = first;
    r.ms += again.ms;
  }
}
const wallMs = Date.now() - wall0;

const count = (s) => results.filter((r) => r.status === s).length;
const reds = results.filter((r) => r.status === 'FAIL' || r.status === 'TIMEOUT');
const flaky = results.filter((r) => r.status === 'FLAKY');
const summary = {
  total: results.length,
  PASS: count('PASS'),
  FAIL: count('FAIL'),
  TIMEOUT: count('TIMEOUT'),
  FLAKY: count('FLAKY'),
  'SKIP-ENV': count('SKIP-ENV'),
  'SKIP-SIDE': count('SKIP-SIDE'),
  'SKIP-EXCLUDED': count('SKIP-EXCLUDED'),
  'SKIP-LAYER': count('SKIP-LAYER')
};
summary.wallMs = wallMs;

if (JSON_OUT) {
  console.log(JSON.stringify({ summary, results }, null, 2));
} else {
  console.log('══ 散装测试全量体检（sweep-tests）══');
  console.log(`范围: ${ONLY ? '--only=' + ONLY : '全部'} | 模式: ${ALL ? '--all（含环境依赖）' : '默认（跳过环境依赖）'} | 并发 ${CONC} | 墙钟 ${(wallMs / 1000).toFixed(1)}s\n`);
  const w = Math.max(...results.map((r) => r.file.length));
  for (const r of results) {
    const tag = r.status.padEnd(13);
    const ms = r.ms ? String(r.ms + 'ms').padEnd(7) : ''.padEnd(7);
    console.log(`${tag}${ms}${r.file.padEnd(w)}  ${r.detail}`);
  }
  console.log('\n── 汇总 ──');
  console.log(`总计 ${summary.total} | PASS ${summary.PASS} | FAIL ${summary.FAIL} | TIMEOUT ${summary.TIMEOUT} | FLAKY ${summary.FLAKY} | SKIP-ENV ${summary['SKIP-ENV']} | SKIP-SIDE ${summary['SKIP-SIDE']} | SKIP-EXCLUDED ${summary['SKIP-EXCLUDED']} | SKIP-LAYER ${summary['SKIP-LAYER']} | 层 ${LAYER} | 墙钟 ${(wallMs / 1000).toFixed(1)}s`);
  if (flaky.length) {
    console.log('\n── 偶发失败（串行重跑已通过，不算红，但要看是不是并发干扰）──');
    for (const r of flaky) console.log(`  ${r.file}: ${r.detail}`);
  }
  if (reds.length) {
    console.log('\n── 红灯（需人工分诊：环境缺失 / 断言过期 / 真回归）──');
    for (const r of reds) console.log(`  ${r.file}: ${r.detail}`);
  }
}

// 只有真红/超时才 exit 1；跳过不算错（A 类环境依赖是已知条件，不硬修）；偶发也不算红。
process.exit(reds.length ? 1 : 0);