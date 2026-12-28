// oracle-drift.mjs — 检测「测试/基线的断言停在旧状态」（社区称 oracle 过期 / stale oracle）
//
// 为什么单独做：2026-11-23 一个晚上手工修了两条红，根因都不是产品坏，而是断言停在旧状态——
//   ① verify-dsh-models 默认期望还验 11-21 已退役的 hy4/deepseek-v4-pro；
//   ② config 声明基线停在 00:18 配置演进之前。
// 这类问题靠「重启 / 盲 accept」是掩盖，正确做法是检测出来 + 给出精确修复命令 + 留痕。
//
// 设计约束（对齐社区 self-healing 准则 + 本机 20261111-butler / 20261122-kb-auto-followup 案例）：
//   - 本脚本【只读】，不改任何文件、不连外部副作用、不重启；修复由人/白名单流程执行。
//   - 判定逻辑是纯函数，--selftest 带阳性对照（构造过期场景必须报）+ 阴性对照（健康必须不报）。
//   - 一个从没被观察到失败的检查不算被证明有效 —— 没有阳性对照就不算完成。
//   - 不碰红线：模型链策略 / 重启 / 外部副作用一律不在检测范围（属 owner-todo）。
//
// 用法：
//   node scripts/oracle-drift.mjs            # 只读巡检，人读输出
//   node scripts/oracle-drift.mjs --json     # 结构化输出（供 butler 消费）
//   node scripts/oracle-drift.mjs --selftest # 纯函数自检，含阳性/阴性对照
//   node scripts/oracle-drift.mjs --quick    # 跳过 DSH 实时查询（轻量，进启动路径）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshotOf } from './config-verify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const QUICK = args.includes('--quick');
const AS_JSON = args.includes('--json');
const SELFTEST = args.includes('--selftest');

// ── 纯判定函数（导出供单测，全部无副作用）────────────────────────────────

/**
 * 从 verify-dsh-models 源码里抽出默认期望档数组。
 * 只认 `const wanted = expect.length ? expect : [...]` 这一行的字面量数组。
 */
export function parseDefaultWanted(src) {
  const m = String(src).match(/const\s+wanted\s*=\s*expect\.length\s*\?\s*expect\s*:\s*\[([^\]]*)\]/);
  if (!m) return null;
  return [...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => x[1] || x[2]).filter(Boolean);
}

/**
 * 【核心判定】默认期望里哪些档在当前在册档里不存在。
 * 阳性对照：期望 ['hy4','glm'] 、在册 ['glm'] → 报 hy4 过期。
 * 阴性对照：期望全部在册 → 空数组。
 * 注意：这是「测试侧过期」的候选信号，不是直接结论——真回归也会表现为缺失，
 * 所以调用方必须结合「是否已在 cordis 退役」二次确认，本函数只给候选。
 */
export function staleWantedCandidates(wanted, liveIds) {
  if (!Array.isArray(wanted) || !Array.isArray(liveIds)) return [];
  const live = new Set(liveIds.map(String));
  return wanted.filter((w) => !live.has(String(w)));
}

/**
 * 【核心判定】声明基线漂移：当前 snapshot 与基线 keys 是否一致。
 * 返回 { drifted, added, removed, changed }。只判形态，不改基线。
 */
export function baselineDrift(baseKeys, curSnapshot) {
  if (!baseKeys || typeof baseKeys !== 'object' || !curSnapshot || typeof curSnapshot !== 'object') {
    return { drifted: false, added: [], removed: [], changed: [] };
  }
  const added = Object.keys(curSnapshot).filter((k) => !(k in baseKeys));
  const removed = Object.keys(baseKeys).filter((k) => !(k in curSnapshot));
  const changed = Object.keys(curSnapshot).filter((k) => k in baseKeys && !Object.is(baseKeys[k], curSnapshot[k]));
  return { drifted: !!(added.length || removed.length || changed.length), added, removed, changed };
}

/**
 * 【核心判定】案例 symptom 字段类型是否合法（必须是字符串数组）。
 */
export function badSymptomFields(cases) {
  if (!Array.isArray(cases)) return [];
  return cases.filter((c) => c.symptom != null && !Array.isArray(c.symptom)).map((c) => c.id || '(no id)');
}

/**
 * 【二次确认】一个缺失档是否属于「已退役」（测试侧过期）而非「真回归」。
 * 依据：源码/配置里出现明确的退役标记（注释退役 / 从在册档移除）。
 * 返回 'retired' | 'unknown'。unknown 一律按真回归处理（宁可漏报不可误判）。
 */
export function retireVerdict(modelId,退役标记文本) {
  const text = String(退役标记文本 || '');
  const id = String(modelId || '');
  if (!id) return 'unknown';
  const patterns = [
    new RegExp(`${id.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}[^\\n]{0,80}(退役|实测不可用|已下线|注释掉)`),
    new RegExp(`(退役|实测不可用|已下线)[^\\n]{0,80}${id.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}`),
  ];
  return patterns.some((re) => re.test(text)) ? 'retired' : 'unknown';
}

// ── 读盘辅助 ──────────────────────────────────────────────────────────────

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } }
function readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }

async function checkWanted() {
  const src = readText(path.join(ROOT, 'scripts/verify-dsh-models.mjs'));
  const wanted = parseDefaultWanted(src);
  if (!wanted) return { id: 'wanted-default', state: 'SKIP', detail: '无法从 verify-dsh-models.mjs 解析默认期望档' };
  if (QUICK) return { id: 'wanted-default', state: 'SKIP', detail: `轻量模式跳过实时档查询（默认期望 ${wanted.length} 档）` };

  // 实时在册档：复用 DSH 客户端，鉴权口径与桥一致
  let liveIds = null;
  try {
    const { NodeApiClient } = await import('../src/dsh/dsh-client.js');
    const cfg = readJson(path.join(ROOT, 'config.json')) || {};
    const api = new NodeApiClient(cfg.dsh?.baseUrl || 'http://127.0.0.1:3000', undefined, {
      token: cfg.dsh?.authToken,
      tokenExplicit: cfg.dsh?.authTokenExplicit === true,
      header: cfg.dsh?.authHeader,
      prefix: cfg.dsh?.authPrefix,
      allowRemote: cfg.dsh?.allowRemote === true,
    });
    const catalog = api && typeof api.callUnary === 'function' ? await api.callUnary('session.modelCatalog', {}) : null;
    const groups = catalog?.result?.value?.groups ?? catalog?.value?.groups ?? catalog?.groups ?? [];
    liveIds = groups.flatMap((g) => (g.models ?? []).map((m) => String(m?.id ?? ''))).filter(Boolean);
  } catch { /* 连不上就当 SKIP，绝不误报成红 */ }

  if (!liveIds || !liveIds.length) {
    return { id: 'wanted-default', state: 'SKIP', detail: 'DSH 实时档目录不可达，跳过（避免假红）' };
  }
  const missing = staleWantedCandidates(wanted, liveIds);
  if (!missing.length) {
    return { id: 'wanted-default', state: 'OK', detail: `默认期望 ${wanted.length} 档全部在册` };
  }
  // 二次确认：只把有明确退役标记的判定为 oracle 过期；其余可能是真回归，交 owner-todo
  const retireText = readText(path.join(ROOT, 'knowledge-base/cases/20261109-dsh-not-running-bridge-empty-stream.md'))
    + readText('/home/user/.dsh/profiles/desktop/cordis.patch.yml');
  const retired = missing.filter((m) => retireVerdict(m, retireText) === 'retired');
  const unknown = missing.filter((m) => !retired.includes(m));
  const parts = [];
  if (retired.length) parts.push(`已退役却仍被默认期望校验：${retired.join(', ')}（应改默认期望为在册档）`);
  if (unknown.length) parts.push(`在册缺失且未见退役标记：${unknown.join(', ')}（可能真回归，勿改断言）`);
  return {
    id: 'wanted-default',
    state: retired.length ? 'WARN' : 'INFO',
    detail: parts.join('；'),
    retired, unknown,
  };
}

function checkBaseline() {
  const cfg = readJson(path.join(ROOT, 'config.json'));
  const base = readJson(path.join(ROOT, 'state/config-declared.json'));
  if (!cfg || !base || !base.keys) {
    return { id: 'config-baseline', state: 'SKIP', detail: 'config 或声明基线读不到' };
  }
  // 复用 config-verify 的脱敏快照口径——绝不内联近似实现。
  // 实测教训：内联版把数组递归展开成上百个键、密钥正则也偏窄，刚 accept 过的基线被误报
  // 「新增143/删除40」，属社区讲的「假报淹掉真腐化」。口径必须只有一份实现。
  const snap = snapshotOf(cfg);
  const d = baselineDrift(base.keys, snap);
  if (!d.drifted) return { id: 'config-baseline', state: 'OK', detail: '声明基线与当前配置一致' };
  return {
    id: 'config-baseline', state: 'WARN',
    detail: `声明基线漂移：新增 ${d.added.length} / 删除 ${d.removed.length} / 变更 ${d.changed.length} 键 —— 先确认配置是合法演进，再 node scripts/config-verify.mjs --accept（有 FAIL 时脚本会拒绝）`,
    added: d.added.length, removed: d.removed.length, changed: d.changed.length,
  };
}

function checkSymptoms() {
  const idx = readJson(path.join(ROOT, 'knowledge-base/index.json'));
  const bad = badSymptomFields(idx?.cases);
  if (!bad.length) return { id: 'symptom-fields', state: 'OK', detail: '案例 symptom 字段类型全部合法' };
  return { id: 'symptom-fields', state: 'WARN', detail: `${bad.length} 条 symptom 非数组（搜索永远命中不到）：${bad.slice(0, 6).join(', ')}`, bad };
}

// ── 自检：阳性对照 + 阴性对照 ─────────────────────────────────────────────

function selftest() {
  const results = [];
  const t = (name, ok) => results.push({ name, pass: !!ok });

  // parseDefaultWanted
  t('解析默认期望档', JSON.stringify(parseDefaultWanted("const wanted = expect.length ? expect : ['a', 'b'];")) === '["a","b"]');
  t('解析不到返回 null', parseDefaultWanted('const x = 1;') === null);

  // staleWantedCandidates —— 阳性对照
  t('阳性对照：退役档被检出', JSON.stringify(staleWantedCandidates(['hy4', 'glm'], ['glm'])) === '["hy4"]');
  // 阴性对照
  t('阴性对照：全部在册不误报', staleWantedCandidates(['glm', 'qwen'], ['glm', 'qwen']).length === 0);
  t('空输入不报错', staleWantedCandidates(null, null).length === 0);

  // baselineDrift
  t('基线一致判无漂移', !baselineDrift({ a: 1 }, { a: 1 }).drifted);
  const d = baselineDrift({ a: 1, b: 2 }, { a: 1, c: 3 });
  t('基线删除+新增被检出', d.removed.includes('b') && d.added.includes('c'));
  t('基线变更被检出', baselineDrift({ a: 1 }, { a: 2 }).changed.includes('a'));

  // badSymptomFields
  t('symptom 字符串被判坏', badSymptomFields([{ id: 'x', symptom: 'abc' }]).includes('x'));
  t('symptom 数组判合法', badSymptomFields([{ id: 'y', symptom: ['a'] }]).length === 0);
  t('symptom 缺失不误报', badSymptomFields([{ id: 'z' }]).length === 0);

  // retireVerdict —— 阳性/阴性对照
  const retireText = 'hy4 已于 11-21 退役并从 cordis.patch.yml 清掉';
  t('阳性对照：退役标记被识别', retireVerdict('hy4', retireText) === 'retired');
  t('阴性对照：无标记判 unknown', retireVerdict('glm-5.3-flash', retireText) === 'unknown');

  // 口径一致性对照：真实 snapshotOf 的形状必须是「数组压成 [n] + 密钥脱敏」。
  // 这条专门防「内联近似实现」把数组展开导致刚 accept 的基线被误报漂移。
  const shape = snapshotOf({ arr: [1, 2, 3], dsh: { authToken: 'abc123' }, port: 3100 });
  t('快照口径：数组压成 [长度]', shape.arr === '[3]');
  t('快照口径：密钥脱敏', String(shape['dsh.authToken']).startsWith('<redacted:'));
  const cfgNow = readJson(path.join(ROOT, 'config.json'));
  const baseNow = readJson(path.join(ROOT, 'state/config-declared.json'));
  if (cfgNow && baseNow?.keys) {
    t('真实基线零漂移（口径一致对照）', !baselineDrift(baseNow.keys, snapshotOf(cfgNow)).drifted);
  }

  const pass = results.filter((r) => r.pass).length;
  const fail = results.length - pass;
  console.log(`oracle-drift 自检：${pass} PASS / ${fail} FAIL`);
  for (const r of results.filter((x) => !x.pass)) console.log(`  ❌ ${r.name}`);
  process.exitCode = fail ? 1 : 0;
}

// ── 主流程 ────────────────────────────────────────────────────────────────

if (SELFTEST) {
  selftest();
} else {
  const checks = [await checkWanted(), checkBaseline(), checkSymptoms()];
  const warn = checks.filter((c) => c.state === 'WARN').length;
  const info = checks.filter((c) => c.state === 'INFO').length;
  if (AS_JSON) {
    console.log(JSON.stringify({ ok: warn === 0, warn, info, checks }, null, 2));
  } else {
    console.log(`oracle 漂移巡检：${checks.length} 项 · WARN ${warn} · INFO ${info}`);
    for (const c of checks) {
      const tag = { OK: '✅', WARN: '⚠️ ', INFO: '·', SKIP: '⏭' }[c.state] || '·';
      console.log(`${tag} [${c.id}] ${c.state} — ${c.detail}`);
    }
    if (warn) console.log('提示：以上 WARN 是「断言停在旧状态」候选，先确认真实行为再修，勿直接放宽断言。');
  }
  process.exitCode = warn ? 1 : 0;
}
