#!/usr/bin/env node
/**
 * verify-compaction-policy.mjs —— 压缩策略体检
 *
 * 防的就是 2026-11-04 那个坑：
 *   1M 档的 thresholdRatio 设 0.5 → 500K 才触发压缩；
 *   但摘要模型只有 131K → 摘要请求自己先 1261 → 压缩永远失败
 *   → 上下文继续涨到真实窗口上限 → 1261 → 被迫换会话。
 *
 * 四条硬约束，逐档检查：
 *   ① 触发点（窗口 × thresholdRatio）必须有对应策略，不能落到全局 0.8 兜底
 *   ② 触发点 + maxTokens ≤ 摘要模型窗口 × 0.9（留 10% 给正文/工具）
 *   ③ 触发点 + maxTokens ≤ 自身窗口（压缩那一刻还得发得出去）
 *   ④ 摘要模型不能是付费档（2026-11-04 20:50 补）：「群聊禁付费」只管主对话，
 *      摘要走 bailian/qwen-flash 时既扣钱、又在大请求下撞 429003 TPM 限额 →
 *      压缩全失败 → 上下文不缩减 → 主模型 400003/1261 超窗口 → 死循环。
 *   ⑤ 固定触发点（2026-11-11 老大要求「按 128K 上限设固定压缩值」）：
 *      真实触发点 = min(窗口×ratio, 窗口−输出预留−headroom)，不是单纯 窗口×ratio。
 *      所有 ≥128K 档的有效触发点必须统一到 config.json > fixedCompactionTokens，
 *      否则切到小模型时上下文会超目标档阈值 → compactPressure 临时压缩 → 失败即报错。
 *
 *      ⚠️ 2026-11-14 分组（老大原话「私聊走231k」）：
 *      私聊链跑的是 router/loomy-glm（1M 窗口、router 免费档），128K 上限那个推导前提
 *      在它身上不成立。故 config.json 加了 privateFixedCompactionTokens / privateFixedCompactionTiers，
 *      名单内档位按 230686(≈231K) 校验，其余档仍按 98304(96K)。
 *      离散度也分组算 —— 混算会把「分组本来就是两档值」误报成「固定值未生效」。
 *      名单从 config 读，不硬编码：档位改名而名单没跟，必须报红（见下方「查不到窗口」检查），
 *      否则跳过校验等于悄悄失守。
 *   ⑥ retention 不能吃掉触发点：compaction-basic 要求 retainTokens < thresholdTokens，
 *      且默认 retainRatio(0.16) 必须 < thresholdRatio（否则插件加载期直接抛错）。
 *
 *      ⚠️ 2026-11-15：按档豁免表（config.json > fixedCompactionExceptionTiers）。
 *      codearts/openpangu-2.0-pro 是 262K 窗口、触发点故意设 157286（0.6），
 *      既不该按非私聊 98304 判，也不该塞进私聊那组（那组必须单值，混进来只会把离散度弄红）。
 *      豁免表里的档按自己的值硬校验，且**不参与任何分组离散度**——
 *      值仍然被钉住（防手改 yml 的 ratio 悄悄漂走），只是承认「大窗口档本来就该更宽松」。
 *      名单里写了却查不到窗口的档照样报红（改名/删档后名单没跟 = 该档悄悄跳过校验）。
 *
 * 用法：
 *   node scripts/verify-compaction-policy.mjs
 *   node scripts/verify-compaction-policy.mjs --json
 *   node scripts/verify-compaction-policy.mjs --patch <path>
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
// 2026-11-24：DSH 会往 patch 里写 `!!js` 行（平台判定式），原生 js-yaml 不认就抛
// unknown tag，整套断言假红。统一走带 schema 的解析器，见 scripts/lib/cordis-yaml.mjs。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const optOf = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const PATCH =
  optOf('--patch', '') ||
  process.env.DSH_PATCH ||
  path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');

if (!fs.existsSync(PATCH)) {
  console.error(`找不到 patch 文件：${PATCH}`);
  process.exit(1);
}
let parsed;
try {
  parsed = loadCordisYaml(fs.readFileSync(PATCH, 'utf8'));
} catch (e) {
  console.error(`YAML 解析失败：${e.message}`);
  process.exit(1);
}
const flat = Array.isArray(parsed) ? parsed : [];
const findBlock = (id) => flat.find((x) => x && x.id === id);

const llm = findBlock('llm-pi-ai');
const compaction = findBlock('compaction-basic');
if (!llm || !compaction) {
  console.error(`解析失败：llm-pi-ai=${!!llm} compaction-basic=${!!compaction}（YAML 结构可能变了）`);
  process.exit(1);
}

// 桥的 config.json：付费档名单 + 固定触发点 + modelWindows（单一来源）
let cfg = null;
try {
  cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
} catch { /* config 不存在时只做前三条检查 */ }

// provider -> model -> contextWindow
const windows = {};
const provs = llm.config?.providers || {};
for (const [pid, p] of Object.entries(provs)) {
  const models = Array.isArray(p?.models) ? p.models : [];
  for (const m of models) {
    const mid = m?.id;
    if (!mid) continue;
    windows[`${pid}/${mid}`] = Number(m.contextWindow) || 0;
  }
}

// 2026-11-12：插件自带目录的档位（如 dsh-router 的 `router/<组合名>`）不在
// llm-pi-ai.providers 里声明 —— 它们由插件 registerModelDiscovery 动态注册。
// 不补这一层，这两档的 modelPolicies 会「写了但体检扫不到、折算不进去」。
// 口径以 config.json 的 dsh.modelWindows 为准（桥接选档用的就是它）；providers 优先。
//
// `X-vision/model` 是 dsh-vision-router 动态克隆出来的孪生档，运行时窗口与源档完全一致，
// 所以先取源档窗口，源档也没有才用 modelWindows —— 否则 config.json 里两处数值不一致时
// （如 1048576 vs 1000000）会算出假的「触发点超标」，把真问题淹掉。
const missingFromProviders = [];
const mw = cfg?.dsh?.modelWindows || {};
const derivedFromSource = [];
for (const [tier, w] of Object.entries(mw)) {
  if (windows[tier] !== undefined) continue;
  const m = /^(.+)-vision\/(.+)$/.exec(tier);
  if (m && windows[`${m[1]}/${m[2]}`] !== undefined) {
    windows[tier] = windows[`${m[1]}/${m[2]}`];
    derivedFromSource.push(tier);
    missingFromProviders.push(tier);
    continue;
  }
  windows[tier] = Number(w) || 0;
  missingFromProviders.push(tier);
}

const policies = Array.isArray(compaction.config?.modelPolicies) ? compaction.config.modelPolicies : [];
const globalRatio = Number(compaction.config?.thresholdRatio) || 0.8;
const globalSumProv = compaction.config?.summarizationProvider;
const globalSumModel = compaction.config?.summarizationModel;
const globalRetainTokens = Number(compaction.config?.retainTokens ?? 0);
const globalRetainRatio = Number(compaction.config?.retainRatio ?? 0.16);

// ④ 付费档名单从桥的 config.json 读（单一来源）。读不到就跳过，不阻断 --patch 单测。
let paidTiers = new Set();
let paidProviders = new Set();
let fixedTokens = 0;
// 2026-11-14：私聊档单独一个固定值（老大「私聊走231k」）。默认 0 = 未启用分组。
let privateFixedTokens = 0;
let privateFixedTiers = new Set();
// 2026-11-15：按档豁免（大窗口、触发点故意放宽的档）。见文件头 ⑥ 之后那段注释。
let exceptionTiers = new Map();
if (cfg) {
  const pol = cfg.dsh?.modelChainPolicy || {};
  paidTiers = new Set(pol.paidTiers || []);
  paidProviders = new Set(pol.paidProviders || []);
  fixedTokens = Number(pol.fixedCompactionTokens || 0);
  privateFixedTokens = Number(pol.privateFixedCompactionTokens || 0);
  privateFixedTiers = new Set(Array.isArray(pol.privateFixedCompactionTiers) ? pol.privateFixedCompactionTiers : []);
  const ex = pol.fixedCompactionExceptionTiers;
  if (ex && typeof ex === 'object' && !Array.isArray(ex)) {
    for (const [t, v] of Object.entries(ex)) {
      const n = Number(v);
      if (n > 0) exceptionTiers.set(t, n);
    }
  }
}
const isPrivateTier = (tier) => privateFixedTiers.has(tier);
const isExceptionTier = (tier) => exceptionTiers.has(tier);
const isPaidSum = (t) => paidTiers.has(t) || paidProviders.has(String(t).split('/')[0]);

// ⑤ 运行时真实触发点：两版插件（asar 内建 compaction-basic / dsh-world/compaction）公式一致。
const RESERVED_COMPLETION = 8192; // 实测 request/header.config.maxTokens
const effectiveTrigger = (win, ratio, headroom) =>
  win > 0 ? Math.floor(Math.min(win * ratio, win - RESERVED_COMPLETION - headroom)) : 0;
const FIXED_WINDOW = 131072; // 128K：只有 ≥128K 的档参与「固定值」口径
const FIXED_TOLERANCE = 2048; // ratio 四位小数下取整带来的离散度容许值

const rows = [];
const problems = [];
// 不致命但值得看一眼的（目前只有一条：摘要走付费档 —— 老大 11-05 已同意，只留提示）。
const warns = [];

for (const [tier, win] of Object.entries(windows)) {
  const pol = policies.find((x) => `${x?.provider}/${x?.model}` === tier);
  const ratio = pol ? Number(pol.thresholdRatio) || globalRatio : globalRatio;
  const trigger = Math.round(win * ratio);
  const maxTokens = Number(pol?.maxTokens) || 0;
  const headroom = Number(pol?.headroomTokens) || 0;
  const sumProv = pol?.summarizationProvider || globalSumProv || '?';
  const sumModel = pol?.summarizationModel || globalSumModel || '?';
  const sumKey = `${sumProv}/${sumModel}`;
  const sumWin = windows[sumKey] || 0;
  const sumBudget = Math.round(sumWin * 0.9);
  const need = trigger + maxTokens;
  const effective = effectiveTrigger(win, ratio, headroom);
  const retainTokens = Number(pol?.retainTokens ?? globalRetainTokens);
  const retainRatio = Number(pol?.retainRatio ?? globalRetainRatio);

  const errs = [];
  // 2026-12-12：原来这里写「没有独立策略，吃全局兜底 0.8」，并且算 err。
  // 但全局 thresholdRatio 早已改成固定值 0.098304（98K@1M），"0.8 兜底"是不存在的风险：
  // 1M 窗口档现在拿到的是 98K 触发点，正是我们要的值。真正的错——比如 131K 窗口的档
  // 也吃这个 ratio（触发点只有 12.9K、每 13K 就压缩一次）——由下面的分组离散度抓到，
  // 那才是该拦的。所以"没单列策略"降为提示，并且照实念全局值，不再念那个过时的 0.8。
  if (!pol) warns.push({ tier, msg: `没有单列策略，跟随全局 thresholdRatio ${globalRatio}（触发点 ${(trigger / 1024).toFixed(0)}K）` });
  if (!win) errs.push('没配 contextWindow');
  if (sumWin > 0 && need > sumBudget) {
    errs.push(`摘要装不下：需要 ${(need / 1000).toFixed(0)}K > ${sumKey} 可用 ${(sumBudget / 1000).toFixed(0)}K`);
  }
  if (!sumWin) errs.push(`摘要模型 ${sumKey} 未在 providers 里定义`);
  // ④ 2026-11-10 23:20 口径反转（老大明令「群聊压缩摘要不要走付费」）：
  //   11-05 曾允许摘要走付费的 bailian/qwen-flash（嫌免费档慢），代价是群聊每次压缩都扣钱，
  //   而且压缩这一步**不受桥接「群聊禁付费」天花板管辖**（摘要模型由 DSH 的
  //   compaction-basic 自己选，桥接只管主对话档位）。现在改回硬约束：摘要必须是免费档。
  //   TPM 那条仍然保留 —— 免费档也会撞限流，单次摘要越大越容易。
  const NEED_TPM = 1_000_000;
  if (isPaidSum(sumKey)) {
    if (need > NEED_TPM * 0.8) {
      errs.push(`摘要走付费档 ${sumKey}，且单次 ${(need / 1000).toFixed(0)}K 已超 TPM 80%（${(NEED_TPM * 0.8 / 1000).toFixed(0)}K），并发会撞 429003`);
    } else {
      errs.push(`摘要走付费档 ${sumKey}——2026-11-10 起硬约束：摘要必须用免费档（群聊压缩也要零付费）`);
    }
  }
  if (win > 0 && need > win) {
    errs.push(`触发点+输出 ${(need / 1000).toFixed(0)}K > 自身窗口 ${(win / 1000).toFixed(0)}K`);
  }
  if (pol && !headroom) errs.push('没配 headroomTokens');
  // ⑤ 固定触发点：≥128K 档的有效触发点必须落在「本档/本组目标值」附近
  //   2026-11-14 分组：私聊档（router 系 1M 窗口免费档）走 privateFixedCompactionTokens，
  //   其余档仍走 fixedCompactionTokens。目标值为 0 表示该组未启用，跳过。
  //   2026-11-15：按档豁免优先于分组（豁免档不属于任何组，见文件头注释）。
  const exempt = isExceptionTier(tier) ? exceptionTiers.get(tier) : 0;
  const target = exempt > 0 ? exempt : (isPrivateTier(tier) ? privateFixedTokens : fixedTokens);
  if (target > 0 && win >= FIXED_WINDOW) {
    const label = exempt > 0 ? '本档豁免值' : (isPrivateTier(tier) ? '私聊固定值' : '固定值');
    if (effective > target) errs.push(`有效触发点 ${effective} 超过${label} ${target}`);
    if (effective < target - FIXED_TOLERANCE) errs.push(`有效触发点 ${effective} 低于${label} ${target} 过多（压缩过频）`);
  }
  // ⑥ retention 不能吃掉触发点（compaction-basic 加载期 / 运行期硬约束）
  if (pol && win > 0) {
    if (retainTokens > 0 && retainTokens >= effective) {
      errs.push(`retainTokens ${retainTokens} ≥ 有效触发点 ${effective}，插件会抛 "retainTokens must be less than threshold tokens"`);
    } else if (retainTokens <= 0 && retainRatio > 0 && retainRatio >= ratio) {
      errs.push(`retainRatio ${retainRatio} ≥ thresholdRatio ${ratio}，插件加载期会抛 "must be less than"`);
    }
  }

  rows.push({ tier, win, ratio, trigger, effective, maxTokens, headroom, retainTokens, sumKey, sumWin, sumBudget, need, exempt, errs });
  if (errs.length) problems.push({ tier, errs });
}

// ⑤ 分组离散度：同组内 ≥128K 档的有效触发点必须彼此一致（「固定值」的定义）
//   2026-11-14：分两组算。混算时「私聊 231K + 其余 96K」的差值恒 > 2048，
//   会一直报「固定值未生效」，把人练成无视这条告警 —— 那才是真风险。
//   名单里写了却查不到窗口的档必须报红：档位改名/删档后名单没跟，等于该档悄悄跳过校验。
const orphanPrivate = [...privateFixedTiers].filter((t) => windows[t] === undefined);
if (orphanPrivate.length) {
  problems.push({
    tier: '(私聊分组)',
    errs: [`config 的 privateFixedCompactionTiers 里这些档查不到窗口：${orphanPrivate.join(', ')}（改名/删档后名单没跟，该档等于跳过校验）`],
  });
}
const groups = [
  { name: '非私聊档', target: fixedTokens, rows: rows.filter((r) => r.win >= FIXED_WINDOW && !r.exempt && !isPrivateTier(r.tier)) },
  { name: '私聊档', target: privateFixedTokens, rows: rows.filter((r) => r.win >= FIXED_WINDOW && !r.exempt && isPrivateTier(r.tier)) },
];
// 2026-11-15：豁免档单独报一行（值已在上面的 ⑤ 里硬校验过，这里只是让人看得见它没被漏掉）。
const orphanExempt = [...exceptionTiers.keys()].filter((t) => windows[t] === undefined);
if (orphanExempt.length) {
  problems.push({
    tier: '(按档豁免)',
    errs: [`config 的 fixedCompactionExceptionTiers 里这些档查不到窗口：${orphanExempt.join(', ')}（改名/删档后名单没跟，该档等于跳过校验）`],
  });
}
const groupStats = [];
for (const g of groups) {
  if (!g.target || !g.rows.length) continue;
  const effs = g.rows.map((r) => r.effective);
  const lo = Math.min(...effs), hi = Math.max(...effs), spread = hi - lo;
  groupStats.push({ name: g.name, target: g.target, count: effs.length, lo, hi, spread });
  if (spread > FIXED_TOLERANCE) {
    problems.push({ tier: `(${g.name})`, errs: [`${g.name} ≥128K 档触发点离散度 ${spread} > ${FIXED_TOLERANCE}，固定值未生效`] });
  }
}
const fixedEff = rows.filter((r) => r.win >= FIXED_WINDOW).map((r) => r.effective);
const fixedSpread = fixedEff.length ? Math.max(...fixedEff) - Math.min(...fixedEff) : 0;

rows.sort((a, b) => b.win - a.win);

if (argv.includes('--json')) {
  console.log(JSON.stringify({ patch: PATCH, globalRatio, rows, problems }, null, 2));
} else {
  const pad = (s, n) => String(s).padEnd(n);
  const k = (v) => (v >= 1000 ? `${(v / 1000).toFixed(0)}K` : String(v));
  console.log('');
  console.log('══ 压缩策略体检 ═══════════════════════════════════════════════════');
  console.log(`   patch: ${PATCH}`);
  console.log(`   全局兜底 ratio: ${globalRatio}｜固定触发点: ${fixedTokens ? `${fixedTokens} (${(fixedTokens / 1024).toFixed(0)}K)` : '(未启用)'}` +
    (privateFixedTokens ? `｜私聊固定触发点: ${privateFixedTokens} (${(privateFixedTokens / 1000).toFixed(0)}K，${[...privateFixedTiers].join(', ')})` : ''));
  if (missingFromProviders.length) {
    console.log(`   插件目录档位（窗口取自 config.json dsh.modelWindows）: ${missingFromProviders.join(', ')}`);
  }
  console.log('');
  console.log(pad('档位', 32) + pad('窗口', 8) + pad('ratio', 8) + pad('触发点', 9) + pad('有效', 9) + pad('输出', 7) + pad('摘要模型', 34) + pad('摘要可用', 9) + '状态');
  console.log('─'.repeat(137));
  for (const r of rows) {
    console.log(
      pad(r.tier, 32) + pad(k(r.win), 8) + pad(r.ratio, 8) + pad(k(r.trigger), 9) + pad(k(r.effective), 9) + pad(k(r.maxTokens), 7) +
      pad(r.sumKey, 34) + pad(r.sumWin ? k(r.sumBudget) : '—', 9) +
      (r.errs.length ? '✗ ' + r.errs[0] : '✓')
    );
  }
  console.log('─'.repeat(137));
  for (const g of groupStats) {
    console.log(`   固定值校验·${g.name}：目标 ${g.target}，≥128K 档 ${g.count} 个，有效触发点 ${g.lo}~${g.hi}，离散度 ${g.spread} tokens ${g.spread <= FIXED_TOLERANCE ? '✓ 统一' : '✗ 不统一'}`);
  }
  if (exceptionTiers.size) {
    console.log(`   固定值校验·按档豁免（不参与离散度）：${[...exceptionTiers].map(([t, v]) => `${t}=${v}(${k(v)})`).join('、')}`);
  }
  if (problems.length) {
    console.log('');
    console.log(`✗ ${problems.length} 个档位有问题：`);
    for (const p of problems) for (const e of p.errs) console.log(`   · ${p.tier}：${e}`);
  } else {
    console.log('✓ 全部通过：每档触发点都装得进自己的摘要模型，也没有超过自身窗口。');
  }
  if (warns.length) {
    console.log('');
    console.log(`· ${warns.length} 条提示（不影响通过）：`);
    for (const w of warns) console.log(`   · ${w.tier}：${w.msg}`);
  }
  reportSecondRegistration();
  console.log('');
}

/**
 * 2026-11-20：补一条「另一个同名注册」的可见性。
 *
 * 背景：cordis.patch.yml 里 `dsh-world/compaction` 注册了两次——
 *   顶层 `- id: compaction-basic`（本脚本一直查的就是它）和
 *   独立插入的 `- insert: - id: world-compaction`。
 * 实测家会话（router/loomy-glm）真实触发点 = 356K = 0.34 × 1M，而顶层写的是 0.2199，
 * 说明**真正生效的是插入块**；本脚本却只查顶层，于是出现「体检全绿、线上跑的参数没人校验」。
 *
 * 这里只做陈述，不判红：哪块最终生效取决于 cordis 的加载顺序，不由本脚本裁定；
 * 判红会把「结构没搞清」变成「假故障」，那比漏查更坏。
 */
function reportSecondRegistration() {
  const kk = (n) => (n >= 1024 ? Math.round(n / 1024) + 'K' : String(n));
  const insB = Array.isArray(parsed)
    ? parsed.flatMap((x) => (x && Array.isArray(x.insert) ? x.insert : [])).filter((x) => x && x.name === 'dsh-world/compaction')
    : [];
  if (!insB.length) return;
  console.log('');
  console.log(`· 另有 ${insB.length} 处同名插件注册（本脚本上表查的是顶层 compaction-basic）：`);
  for (const b of insB) {
    const cfg = b.config || {};
    const win = Number(cfg.defaultContextWindow) || 0;
    const ratio = Number(cfg.thresholdRatio) || 0;
    const trig = win && ratio ? Math.floor(win * ratio) : 0;
    const pols = Array.isArray(cfg.modelPolicies) ? cfg.modelPolicies : [];
    console.log(`   · id=${b.id}｜块级 ratio=${ratio}｜窗口=${win ? kk(win) : '未声明'}｜块级触发点=${trig ? kk(trig) : '—'}｜自带策略 ${pols.length} 条`);
    for (const p of pols) {
      const r = Number(p.thresholdRatio) || 0;
      const w = Number(p.defaultContextWindow) || win;
      console.log(`       ${(p.provider || '?') + '/' + (p.model || '?')}  ratio=${r}  触发点=${w && r ? kk(Math.floor(w * r)) : '—'}`);
    }
  }
  console.log('   实测依据：家会话触发点 356K = 0.34×1M 出自插入块的 modelPolicies，不是块级 0.75。改家会话压缩参数要改插入块里的那条策略。');
}

process.exit(problems.length ? 1 : 0);
