// 检查项体检（2026-11-20）：把「检查体系自己有没有烂掉」变成一条只读命令。
//
// 背景：本机检查体系 = 主回归点名 ~30 份 + 散装 test 脚本 200+ 份 + 监察组 48 条 +
// 但ler 巡检 34 项。社区借鉴（mutation testing / alert fatigue / postmortem）后确认：
// 不装 Stryker 全套（对 202 份散装脚本太重），只取三个低成本内核——
//   ① 检查项有元数据（owner / 最近决策时间 / 触发条件 / action-rate 分桶）
//   ② 会僵死的东西要能被标记（stale / zombie / documented-non-action 复审到期）
//   ③ process rule 要变 system guardrail（本脚本的哨兵自检挂进主回归）
//
// 纪律（经验第 8 条「字段名不对称=静默失效」）：
//   · 纯只读：只读源码/state/stat，不写文件、不删条目、不碰在途桥接。
//   · 元断言：启动时若关键字段名/挂载点找不到 → 直接 FAIL 退出，绝不输出假绿报告。
//   · --selftest 哨兵自检：喂合成样本，证明 stale 能变红、documented-non-action 不误报。
//   · 口径诚实：mtime 只标「源码最近改动」，不冒充 last_tested（本机没有逐项测试时间戳）；
//     K1 散装体检已覆盖未点名脚本，故「未点名」不等于「没人查」。
//
// 用法：
//   node scripts/audit-check-inventory.mjs            # 人类可读报告
//   node scripts/audit-check-inventory.mjs --json     # 机器可读
//   node scripts/audit-check-inventory.mjs --selftest # 哨兵自检
// 出口码：报告恒 0（发现问题是输出不是失败）｜元断言/自检失败 1。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const WATCH_FILE = path.join(REPO, 'state', 'watchlist.json');
const REG_FILE = path.join(REPO, 'scripts', 'regression-check.mjs');
const SCRIPTS_DIR = path.join(REPO, 'scripts');
const DAY = 86400000;

// 阈值：社区口径 >6 月未改 / >3 月未触发；本机没有逐项 last_tested，
// 故「未改」用登记时间（startedAt），「未触发」用最后一次真实决策时间（verdictAt / nonAction.at）。
export const THRESHOLDS = {
  staleAgeDays: 180,
  staleIdleDays: 90,
  overdueDays: 30,
  zombieVerdictDays: 180,
  quarterlyBudgetPct: 10,
};

export const META_MARKERS = [
  { file: 'scripts/regression-check.mjs', needle: 'for (const [name, file] of [' },
  { file: 'scripts/regression-check.mjs', needle: 'sweep-tests.mjs' },
  { file: 'scripts/regression-check.mjs', needle: 'check(name, true, tail)' },
  { file: 'scripts/watchlist.mjs', needle: "status: 'observing'" },
  { file: 'scripts/watchlist.mjs', needle: 'verdictAt: null' },
  { file: 'scripts/audit-cross-agent-search.mjs', needle: 'export function selftest()' },
  { file: 'scripts/audit-check-inventory.mjs', needle: 'export function classifyItem(' },
];

export function parseArgs(argv) {
  const o = { _: [] };
  for (const a of argv) {
    const m = /^--([^=]+)=?(.*)$/.exec(a);
    if (m) o[m[1]] = m[2] === '' ? true : m[2];
    else o._.push(a);
  }
  return o;
}

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const days = (now, at) => (at > 0 ? Math.max(0, Math.round(((now - at) / DAY) * 10) / 10) : null);

/** 元断言：字段名/挂载点任一漂移就 FAIL（不是「报告里提示」，是根本不出报告）。 */
export function metaAssert(readSource = (rel) => {
  try { return fs.readFileSync(path.join(REPO, rel), 'utf8'); } catch { return ''; }
}) {
  const failures = [];
  for (const m of META_MARKERS) {
    const src = readSource(m.file);
    if (!src || !src.includes(m.needle)) failures.push(`${m.file} 找不到 ${m.needle}`);
  }
  return { ok: failures.length === 0, failures, checked: META_MARKERS.length };
}

/**
 * 单条监察项的元数据 + stale 判定（纯函数，喂合成样本即可自检）。
 * 只记事实与建议，不改状态、不删条目。
 */
export function classifyItem(item, now = Date.now(), t = THRESHOLDS) {
  const status = ['observing', 'passed', 'failed', 'retired'].includes(item?.status) ? item.status : 'unknown';
  const startedAt = num(item?.startedAt);
  const dueAt = num(item?.dueAt);
  const verdictAt = num(item?.verdictAt);
  const escalatedAt = num(item?.escalatedAt);
  const nonAction = item?.nonAction && typeof item.nonAction === 'object' ? item.nonAction : null;
  const nonActionAt = num(nonAction?.at);
  const reviewAt = num(nonAction?.reviewAt);

  // 真实决策时间：结案 / documented-non-action / 登记。escalatedAt 是系统自动转办，不算人的决策。
  const lastDecisionAt = Math.max(verdictAt, nonActionAt, startedAt);
  const lastActivityAt = Math.max(lastDecisionAt, escalatedAt);
  const overdueDays = status === 'observing' && dueAt > 0 && now > dueAt
    ? Math.round(((now - dueAt) / DAY) * 10) / 10 : 0;

  const reasons = [];
  if (status === 'observing' && startedAt > 0 && days(now, startedAt) > t.staleAgeDays) {
    reasons.push(`登记超 ${t.staleAgeDays} 天未结案`);
  }
  if (status === 'observing' && days(now, lastDecisionAt) > t.staleIdleDays) {
    reasons.push(`超 ${t.staleIdleDays} 天无真实决策`);
  }
  if (overdueDays > t.overdueDays) {
    reasons.push(`到期超 ${t.overdueDays} 天未复查`);
  }
  if ((status === 'passed' || status === 'failed') && verdictAt > 0 && days(now, verdictAt) > t.zombieVerdictDays) {
    reasons.push(`结论超 ${t.zombieVerdictDays} 天未复审（zombie）`);
  }
  if (status === 'retired' && reviewAt > 0 && now > reviewAt) {
    reasons.push('documented-non-action 复审日已过');
  }

  const quality = [];
  if ((status === 'passed' || status === 'failed') && !String(item?.note ?? '').trim()) {
    quality.push('结案无证据 note');
  }
  if (status === 'retired' && !String(nonAction?.reason ?? '').trim()) {
    quality.push('合法退出无理由');
  }

  return {
    id: String(item?.id ?? ''),
    title: String(item?.title ?? ''),
    project: String(item?.project ?? '未归项目'),
    status,
    ownerMissing: !String(item?.owner ?? '').trim(),
    owner: String(item?.owner ?? '').trim() || '未标注',
    trigger: String(item?.criteria ?? '').slice(0, 160),
    startedAt,
    dueAt,
    verdictAt,
    lastDecisionAt,
    lastActivityAt,
    ageDays: days(now, startedAt),
    idleDays: days(now, lastDecisionAt),
    overdueDays,
    nonActionReason: String(nonAction?.reason ?? ''),
    reviewAt,
    stale: reasons.length > 0,
    reasons,
    quality,
  };
}

/** alert fatigue 分桶：只算「已过观察期」的项目，避免把刚登记的新项误判成低行动率。 */
export function actionRateBucket(judged, eligible, now = Date.now(), items = []) {
  // judged/eligible 必须同口径（已过观察期的条目里有多少已结案），否则会出现 >100% 的假率。
  const n = Math.max(0, Math.min(Number(eligible) || 0, Number(judged) || 0));
  const matured = Math.max(0, Number(eligible) || 0);
  if (matured < 3) return { bucket: '样本不足', rate: null, matured };
  const rate = Math.round((n / matured) * 1000) / 10;
  const bucket = rate >= 80 ? '保留' : rate >= 20 ? '调判据' : '复核是否退出';
  return { bucket, rate, matured };
}

/** 回归挂载覆盖：点名脚本 vs 散装脚本。K1 散装体检覆盖后者，故只提示不判红。 */
export function mountCoverage(regSource, scriptFiles) {
  const mounted = new Set();
  for (const m of regSource.matchAll(/\[\s*'[^']*'\s*,\s*'(scripts\/test-[^']+\.mjs)'\s*\]/g)) {
    mounted.add(path.basename(m[1]));
  }
  for (const m of regSource.matchAll(/rel\(\s*'(scripts\/test-[^']+\.mjs)'\s*\)/g)) {
    mounted.add(path.basename(m[1]));
  }
  const all = scriptFiles.filter((f) => /^test-.*\.mjs$/.test(f) && !/\.bak/.test(f));
  const unmounted = all.filter((f) => !mounted.has(f));
  return { mounted: [...mounted].sort(), total: all.length, unmounted: unmounted.sort() };
}

function readJsonSafe(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(j?.items) ? j.items : [];
  } catch { return null; }
}

/** 全量体检（只读）。 */
export function auditInventory({ now = Date.now(), watchFile = WATCH_FILE, regFile = REG_FILE, scriptsDir = SCRIPTS_DIR, thresholds = THRESHOLDS } = {}) {
  const meta = metaAssert();
  if (!meta.ok) return { ok: false, meta, error: '元断言失败，拒绝输出可能失真的报告' };

  const items = readJsonSafe(watchFile);
  if (items === null) return { ok: false, meta, error: `监察组台账读不出来：${watchFile}` };
  let regSource = '';
  try { regSource = fs.readFileSync(regFile, 'utf8'); } catch { return { ok: false, meta, error: '主回归源码读不出来' }; }
  let scriptFiles = [];
  try { scriptFiles = fs.readdirSync(scriptsDir); } catch { scriptFiles = []; }

  const classified = items.map((i) => classifyItem(i, now, thresholds));
  const stale = classified.filter((i) => i.stale);
  const qualityIssues = classified.filter((i) => i.quality.length > 0);
  const byProject = {};
  for (const i of classified) {
    if (!byProject[i.project]) byProject[i.project] = { total: 0, judged: 0, eligible: 0 };
    byProject[i.project].total += 1;
    // 同口径：分母＝已过观察期的全部条目（含仍在观察的），分子＝其中已结案的。
    if (i.dueAt > 0 && i.dueAt <= now) {
      byProject[i.project].eligible += 1;
      if (['passed', 'failed', 'retired'].includes(i.status)) byProject[i.project].judged += 1;
    }
  }
  const action = Object.fromEntries(Object.entries(byProject).map(([k, v]) => [k, actionRateBucket(v.judged, v.eligible, now, items.filter((i) => (i.project || '未归项目') === k))]));
  const coverage = mountCoverage(regSource, scriptFiles);
  const budget = Math.max(1, Math.floor((items.length * thresholds.quarterlyBudgetPct) / 100));

  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    meta,
    summary: {
      items: items.length,
      observing: classified.filter((i) => i.status === 'observing').length,
      judged: classified.filter((i) => ['passed', 'failed', 'retired'].includes(i.status)).length,
      stale: stale.length,
      qualityIssues: qualityIssues.length,
      ownerMissing: classified.filter((i) => i.ownerMissing).length,
      testsMounted: coverage.mounted.length,
      testsScattered: coverage.total,
      testsUnmounted: coverage.unmounted.length,
      quarterlyBudget: budget,
    },
    stale,
    qualityIssues,
    action,
    coverage,
    thresholds,
  };
}

export function fmtReport(r) {
  if (!r.ok) return `检查项体检失败：${r.error}`;
  const s = r.summary;
  const lines = [
    `检查项体检（${r.generatedAt}）`,
    `  监察组：${s.items} 条（观察中 ${s.observing} / 已结案 ${s.judged}）`,
    `  回归挂载：点名 ${s.testsMounted} 份；散装 ${s.testsScattered} 份，其中未点名 ${s.testsUnmounted} 份（K1 散装体检覆盖，不等于没人查）`,
    `  元数据缺口：owner 未标注 ${s.ownerMissing} 条；数据质量问题 ${s.qualityIssues} 条`,
  ];
  const rates = Object.entries(r.action).filter(([, v]) => v.rate !== null);
  lines.push(rates.length
    ? `  action-rate（已过观察期项目）：${rates.map(([k, v]) => `${k} ${v.rate}%→${v.bucket}`).join('；')}`
    : '  action-rate：成熟样本不足 3 条，不出结论（不拿新登记项凑数）');
  if (r.stale.length) {
    lines.push(`  stale 候选 ${r.stale.length} 条（仅建议，不自动删；季度退出预算 ≤${s.quarterlyBudget} 条）：`);
    for (const i of r.stale.slice(0, 12)) lines.push(`    - ${i.id} [${i.status}] ${i.title}：${i.reasons.join('；')}`);
    if (r.stale.length > 12) lines.push(`    … 另 ${r.stale.length - 12} 条，详见 --json`);
  } else {
    lines.push('  stale 候选：0（无到期僵死项）');
  }
  for (const i of r.qualityIssues.slice(0, 5)) lines.push(`  [数据质量] ${i.id}：${i.quality.join('；')}`);
  lines.push('→ 本脚本只读；退出建议需老大拍板后走 watchlist retire，不自动删除。');
  return lines.join('\n');
}

/** 哨兵自检：合成样本证明「能变红 + 不误报 + 坏数据不崩 + 元断言能拦字段名漂移」。 */
export function selftest() {
  const results = [];
  const check = (name, ok) => results.push({ name, pass: !!ok });
  const now = Date.parse('2026-11-20T12:00:00Z');
  const d = (n) => now - n * DAY;
  const base = { id: 'w-x', title: '测试项', project: 'P', status: 'observing', startedAt: d(2), dueAt: d(1), verdictAt: null, note: '' };

  check('新登记项不 stale', !classifyItem(base, now).stale);
  check('观察中超180天→stale', classifyItem({ ...base, startedAt: d(200), dueAt: d(190) }, now).stale);
  check('超90天无决策→stale', classifyItem({ ...base, startedAt: d(100), dueAt: d(1), escalatedAt: d(2) }, now).reasons.some((x) => x.includes('无真实决策')));
  check('系统转办不算人的决策', classifyItem({ ...base, startedAt: d(100), dueAt: d(1), escalatedAt: d(2) }, now).idleDays === 100);
  check('结案超180天→zombie', classifyItem({ ...base, status: 'passed', verdictAt: d(200), note: '证据' }, now).reasons.some((x) => x.includes('zombie')));
  check('documented-non-action 未到复审日不 stale', !classifyItem({ ...base, status: 'retired', nonAction: { reason: '不追了', at: d(10), reviewAt: d(-80) } }, now).stale);
  check('documented-non-action 复审到期→stale', classifyItem({ ...base, status: 'retired', nonAction: { reason: '不追了', at: d(100), reviewAt: d(1) } }, now).stale);
  check('合法退出无理由→数据质量红', classifyItem({ ...base, status: 'retired' }, now).quality.some((x) => x.includes('无理由')));
  check('结案无证据→数据质量红', classifyItem({ ...base, status: 'passed', verdictAt: d(1) }, now).quality.some((x) => x.includes('无证据')));
  check('owner 缺失被标出', classifyItem(base, now).owner === '未标注');
  check('owner 有值被保留', classifyItem({ ...base, owner: '老大' }, now).owner === '老大');
  check('坏数据不崩', classifyItem(null, now).status === 'unknown');
  check('未到期不误报逾期', classifyItem({ ...base, dueAt: d(-1) }, now).overdueDays === 0);

  const items3 = [0, 1, 2].map((n) => ({ dueAt: d(10), status: 'passed' }));
  check('成熟样本<3 不出行动率', actionRateBucket(2, 2, now, items3.slice(0, 2)).rate === null);
  check('行动率不会超过100%', actionRateBucket(9, 3, now, items3).rate === 100);
  check('行动率>=80 保留', actionRateBucket(8, 10, now, items3).bucket === '保留');
  check('行动率 20-80 调判据', actionRateBucket(5, 10, now, items3).bucket === '调判据');
  check('行动率<20 复核退出', actionRateBucket(1, 10, now, items3).bucket === '复核是否退出');

  const cov = mountCoverage("for (const [name, file] of [\n['a','scripts/test-a.mjs'],\n] ... rel('scripts/test-b.mjs') ... sweep-tests.mjs", ['test-a.mjs', 'test-b.mjs', 'test-c.mjs']);
  check('回归点名解析', cov.mounted.includes('test-a.mjs') && cov.mounted.includes('test-b.mjs'));
  check('散装未点名被列出', cov.unmounted.length === 1 && cov.unmounted[0] === 'test-c.mjs');
  check('备份脚本不算散装', mountCoverage('', ['test-x.mjs.bak-1']).total === 0);

  check('元断言真源码全过', metaAssert().ok);
  check('元断言字段名漂移能变红', !metaAssert((rel) => (rel.endsWith('watchlist.mjs') ? '' : 'anything')).ok);

  const pass = results.filter((r) => r.pass).length;
  const fail = results.length - pass;
  for (const r of results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'} ${r.name}`);
  console.log(`哨兵自检：${pass} PASS / ${fail} FAIL`);
  return { ok: fail === 0, pass, fail, results };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selftest) {
    const r = selftest();
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  const r = auditInventory();
  console.log(args.json ? JSON.stringify(r, null, 1) : fmtReport(r));
  process.exitCode = r.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
