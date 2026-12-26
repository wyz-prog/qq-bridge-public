#!/usr/bin/env node
// 记忆库日常维护（2026-12-12）：把"反复回头检查"变成一条命令 + 一个定时任务。
//
// 用法：
//   node scripts/memory-upkeep.mjs              # 只体检，不动数据
//   node scripts/memory-upkeep.mjs --fix        # 体检 + 低风险自修（TTL 归档、同族升级、到压 GC）
//   node scripts/memory-upkeep.mjs --json       # 给定时任务/控制台吃
//   node scripts/memory-upkeep.mjs --quiet      # 只在不健康时输出（定时任务用）
//   node scripts/memory-upkeep.mjs --state=<dir>
//
// 退出码：0 = 健康或只有告警；1 = 有病（面板 bad / 存储到线）；2 = 自修失败（写盘没成）。
//
// 边界（别把它当万灵药）：
//   · 只做**不需要判断**的活：过期归档、压力回收、把淘汰条目的 expiredAt 补齐。
//   · 改正文、改信任、删用户明确要留的条目——一律不做，那些要人拍板。
//   · 旧归档（archive.jsonl 里历史写入的条目）不回填 expiredAt：当时没记，现在补就是编。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  loadExperiences, liveAt, resolveExperienceConfig, promoteExperiences, gcExperiences
} from '../src/experience/experience-lib.js';
import { memoryMetrics, healthOf, formatMetrics } from '../src/experience/experience-metrics.js';
import { measureScale, assessScale, formatScale } from '../src/memory/memory-scale.js';
// 原句库（episode）只读一行面板，2026-12-14 夜：条数/来源/坏行，影子对照另跑脚本。
import { episodeStats, shadowStats, MAX_ITEMS as EPISODE_MAX } from './memory-episode-store.mjs';
import { writeClashStats } from '../src/experience/experience-write-clash.js';
import { revivalStats } from '../src/experience/experience-revive.js';
import { layerAudit } from '../src/experience/experience-layer-audit.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const FIX = args.includes('--fix');
const JSON_OUT = args.includes('--json');
const QUIET = args.includes('--quiet');

function resolveStateDir() {
  const explicit = flag('state', '');
  if (explicit) return explicit;
  if (process.env.QQ_BRIDGE_STATE) return process.env.QQ_BRIDGE_STATE;
  const a = path.join(ROOT, 'state');
  if (fs.existsSync(path.join(a, 'experience'))) return a;
  const b = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'state');
  return fs.existsSync(path.join(b, 'experience')) ? b : a;
}

const stateDir = resolveStateDir();
const cfgPath = path.join(ROOT, 'config.json');
// 注意：resolveExperienceConfig 取的是 cfg.experience，必须传整个 config，
// 传 .experience 子对象会让它整段落默认值（2026-12-17 修）。
let rawCfg = {};
try { rawCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch { /* 没配置就用默认 */ }
const ecfg = resolveExperienceConfig(rawCfg);
const out = { stateDir, fix: FIX, at: new Date().toISOString(), repairs: [], problems: [] };

// ① 自修：只跑"机器能判"的那几件
if (FIX) {
  try {
    const pr = promoteExperiences(stateDir, { ecfg });
    if (pr && pr.ok !== false) {
      out.repairs.push({ action: 'promote', promoted: pr.promoted || 0, expired: pr.expired || 0, mergedObserve: pr.mergedObserve || 0, toStrategy: pr.toStrategy || 0 });
    } else {
      out.problems.push({ where: 'promote', detail: pr?.error || '返回失败' });
    }
  } catch (e) {
    out.problems.push({ where: 'promote', detail: String(e?.message || e) });
  }
  try {
    const gc = gcExperiences(stateDir, { ecfg });
    if (gc && gc.ok !== false) {
      out.repairs.push({ action: 'gc', removed: gc.removed || 0, reason: gc.reason || gc.skipped || '' });
    } else {
      out.problems.push({ where: 'gc', detail: gc?.error || '返回失败' });
    }
  } catch (e) {
    out.problems.push({ where: 'gc', detail: String(e?.message || e) });
  }
  // 样本有效度（2026-12-20）：先算「哪几天是工程期」，面板读它才知道率值该不该当真。
  // 必须在体检（②）之前跑——metrics 是在②里读这份文件的。
  try {
    const sq = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sample-quality.mjs')], { encoding: 'utf8', timeout: 60000 });
    const hit = /有效 (\d+) 天 \/ 工程期 (\d+) 天/.exec(sq.stdout || '');
    if (sq.status === 0 && hit) {
      out.repairs.push({ action: 'sample', valid: Number(hit[1]), engineering: Number(hit[2]) });
    } else {
      out.problems.push({ where: 'sample', detail: `样本有效度失败：${String(sq.stderr || sq.stdout || '').slice(0, 200)}` });
    }
  } catch (e) {
    out.problems.push({ where: 'sample', detail: String(e?.message || e) });
  }
  // 兴趣锚点自我生长（2026-12-20）：纯统计、零模型调用（PMI + 左右邻接熵 + 跨天共现），
  // 每天长一次，auto 锚点连续 14 天 0 命中自动退场。挂这里而不是 derive 里——
  // derive 没有任何定时触达点，挂它等于锚点永远不会长，还是得人改代码。
  try {
    const g = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'interest-anchor-grow.mjs')], { encoding: 'utf8', timeout: 60000 });
    const grew = /候选 (\d+) 个 · auto 锚点 (\d+) 个/.exec(g.stdout || '');
    if (g.status === 0 && grew) {
      out.repairs.push({ action: 'anchors', candidates: Number(grew[1]), auto: Number(grew[2]) });
      const d = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'derive-interest-seeds.mjs')], { encoding: 'utf8', timeout: 60000 });
      if (d.status !== 0) out.problems.push({ where: 'anchors', detail: `种子池重算失败：${String(d.stderr || d.stdout || '').slice(0, 200)}` });
    } else {
      out.problems.push({ where: 'anchors', detail: `锚点生长失败：${String(g.stderr || g.stdout || '').slice(0, 200)}` });
    }
  } catch (e) {
    out.problems.push({ where: 'anchors', detail: String(e?.message || e) });
  }
}

// ② 体检：面板 + 存储四条线 + 双时态分布
const m = memoryMetrics(stateDir, { ecfg });
const h = healthOf(m, { ecfg });
const scale = measureScale({ stateDir });
const verdict = assessScale(scale);

const { items } = loadExperiences(stateDir, ecfg);
const now = Date.now();
let live = 0;
let expired = 0;
let notYet = 0;
for (const it of items) {
  if (liveAt(it, now)) { live++; continue; }
  const start = Number(it.validAt || it.createdAt) || 0;
  if (start > now) notYet++; else expired++;
}

out.health = h.level;
out.metrics = {
  wake: m.wake, coverage: m.coverage, activeQuery: m.activeQuery,
  semDegraded: m.semDegraded, vectorCoverage: m.vectorCoverage, cost: m.cost
};
out.scale = { level: verdict.level, lines: scale };
out.items = { total: items.length, live, expired, notYet };

if (h.level === 'bad') out.problems.push({ where: 'panel', detail: (h.reasons || []).join('；') || '面板判 bad' });
if (verdict.level === 'breach') out.problems.push({ where: 'scale', detail: '存储到硬线' });

// ④ 拒答基准（2026-12-12，ADR-0030）：能力退化得自己喊，不能等哪天有人回头查。
// 阈值故意留余量（正例 ≥90%、对抗 ≥85%），锁的是"大退化"而不是"每条都一模一样"——
// 库每天都在长，锁死精确值会天天误红，最后没人看。当前实测：正例 100%、对抗 94.7%。
// 放在 upkeep 而不是 verify：verify 要能在没有 state 的环境跑，这里必须吃真实库。
const BASE_MIN_POS = 0.9;
const BASE_MIN_ABS = 0.85;
function runAbsBench() {
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'memory-abs-bench.mjs'), '--json'], { encoding: 'utf8', timeout: 60000 });
    if (!r || r.status !== 0 || !r.stdout) return null;
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}
const bench = runAbsBench();
if (bench) {
  const posRate = Number(bench.positive?.hitRate);
  const absRate = Number(bench.adversarial?.abstainRate);
  out.baseline = {
    positive: { n: bench.positive?.n, hit: bench.positive?.hit, rate: posRate, min: BASE_MIN_POS },
    adversarial: { n: bench.adversarial?.n, abstained: bench.adversarial?.abstained, rate: absRate, min: BASE_MIN_ABS }
  };
  if (Number.isFinite(posRate) && posRate < BASE_MIN_POS) {
    out.problems.push({ where: 'baseline', detail: `正例命中掉到 ${(posRate * 100).toFixed(1)}%（下限 ${BASE_MIN_POS * 100}%）` });
  }
  if (Number.isFinite(absRate) && absRate < BASE_MIN_ABS) {
    out.problems.push({ where: 'baseline', detail: `对抗拒答掉到 ${(absRate * 100).toFixed(1)}%（下限 ${BASE_MIN_ABS * 100}%）` });
  }
}

// ③ 输出
// 归档规模（写入维出口，ADR-0056）：过期/合并掉的条目不是硬删，都在 archive.jsonl 里，
// 但此前只有文件、没有入口，等于"存了但找不回来"。这里把条数摆到日报上，附回溯命令。
const archivePath = path.join(stateDir, 'experience', 'archive.jsonl');
const archiveShardDir = path.join(stateDir, 'experience', 'archive');
let archiveCount = 0;
let shardCount = 0;
try {
  if (fs.existsSync(archivePath)) archiveCount = fs.readFileSync(archivePath, 'utf8').split(/\r?\n/).filter((l) => l.trim()).length;
  if (fs.existsSync(archiveShardDir)) {
    for (const n of fs.readdirSync(archiveShardDir).filter((x) => x.endsWith('.jsonl'))) {
      shardCount += fs.readFileSync(path.join(archiveShardDir, n), 'utf8').split(/\r?\n/).filter((l) => l.trim()).length;
    }
  }
} catch { /* 读不出就当 0，不挡体检 */ }
const archiveCap = Math.max(200, Number(ecfg?.historyMaxEntries) || 1000);
out.archive = { count: archiveCount, shards: shardCount, cap: archiveCap, recall: 'node scripts/archive-recall.mjs "<原话>"' };

// ⑤ 分层对账（2026-12-14）：ADR-0042 的 layer-map 此前只在 verify 里跑，等于"只有提交时才看"，
// 日检看不见——正好违背"自动维护、别等人回头看"。这里每轮跑一次（实测 120ms），
// 只报三个数（有落盘 / 可解析 / 30 天内写过）+ 缺席域名；老化只摆出来、不刷红
// （好恶这类低频层本来就该慢慢写，30 天阈值卡它会天天误红）。
function runLayerMap() {
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'layer-map.mjs'), '--json'], { encoding: 'utf8', timeout: 60000 });
    if (!r || !r.stdout) return null;
    return JSON.parse(r.stdout);
  } catch { return null; }
}
const lm = runLayerMap();
if (lm) {
  const rowsL = Array.isArray(lm.rows) ? lm.rows : [];
  // 已知空层：ADR-0042 里已用 --probe 验过通路可用，只是从来没人调用（数据 0 条），
  // 落盘文件自然不存在。把它当缺账会天天刷红，所以只标注、不推 problem。
  const OPTIONAL_LAYERS = new Set(['学习']);
  const missing = rowsL.filter((x) => !x.exists).map((x) => x.domain);
  const missingSerious = missing.filter((d) => !OPTIONAL_LAYERS.has(d));
  const stale = rowsL.filter((x) => x.exists && !x.fresh).map((x) => x.domain);
  out.layers = { total: lm.total, present: lm.present, parseOk: lm.parseOk, fresh: lm.fresh, maxAge: lm.maxAge, missing, optional: [...OPTIONAL_LAYERS].filter((d) => missing.includes(d)), stale };
  if (missingSerious.length) out.problems.push({ where: 'layers', detail: `多层没有落盘文件：${missingSerious.join('、')}` });
}

// ⑥ 记忆质量（2026-12-14，ADR-0061 落地）：补社区四层评估栈 Layer 2——陈旧分布与矛盾率。
// 此前只量效率（延迟/条数/token），"库里有没有互相打架的结论、多少条内容已经旧了"一个字都没数。
// 只读脚本，24k 对 bigram 比较在本机约 60~120ms，放日检里划算。
function runQualityAudit() {
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'memory-quality-audit.mjs'), '--json'], { encoding: 'utf8', timeout: 30000 });
    if (!r || !r.stdout) return null;
    return JSON.parse(r.stdout);
  } catch { return null; }
}
const qa = runQualityAudit();
if (qa) {
  const totalQ = Number(qa.total) || 0;
  const gt90 = Number(qa.staleness?.ageBuckets?.gt90) || 0;
  const conflicts = Number(qa.contradiction?.conflicts) || 0;
  const sameTopic = Number(qa.contradiction?.sameTopicPairs) || 0;
  const rate = Number(qa.contradiction?.rate);
  out.quality = { total: totalQ, sameTopicPairs: sameTopic, conflicts, rate, contentGt90: gt90, staleHigh: Number(qa.staleness?.staleHighCount) || 0, recency: qa.recency || null };
  // 阈值：矛盾率 >5% 才算"该人看一眼"（0 对是常态，1 对不应刷红）；内容 >90 天的条目超过 10% 说明库在长但没人复核。
  if (Number.isFinite(rate) && rate > 0.05) out.problems.push({ where: 'quality', detail: `同题结论相反 ${conflicts}/${sameTopic} 对（${(rate * 100).toFixed(1)}%），建议人工看一眼哪条作废` });
  if (totalQ >= 20 && gt90 / totalQ > 0.1) out.problems.push({ where: 'quality', detail: `内容超过 90 天的条目 ${gt90}/${totalQ}（>10%），建议抽查是否已失效` });
}

// ⑥b 文本级矛盾抽检（2026-12-14，补 ADR-0062 的已知局限）：outcome 标签判不出的「同题、都写 good、
// 正文却互相打架」，用「该做/不该做」极性别 + 动作词两步筛，0 次模型调用。只报数，进 problems 的门槛与 ⑥ 同为 >5%。
function runTextConflict() {
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'memory-conflict-text-audit.mjs'), '--json', '--limit=0'], { encoding: 'utf8', timeout: 30000 });
    if (!r || !r.stdout) return null;
    return JSON.parse(r.stdout);
  } catch { return null; }
}
const tc = runTextConflict();
if (tc) {
  const tcPairs = Number(tc.sameTopicPairs) || 0;
  const tcCand = Number(tc.textCandidates) || 0;
  out.textConflict = { sim: tc.sim, pairs: tcPairs, candidates: tcCand, samePolarity: Number(tc.samePolarityPairs) || 0 };
  if (tcPairs && tcCand / tcPairs > 0.05) out.problems.push({ where: 'quality', detail: `文本级矛盾候选 ${tcCand}/${tcPairs} 对（>5%），建议人工读正文确认` });
}

// ⑥c 同场景扇出（2026-12-14，ADR-0066）：矛盾率两把尺子都是 0，真正的问题是"一个场景囤了几条做法"。
// 场景按 bigram 0.6 归并、做法按向量余弦 0.7 归族（与注入侧 dedupeByVector 同阈值），只报数。
function runSceneFanout() {
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'memory-scene-fanout.mjs'), '--json'], { encoding: 'utf8', timeout: 30000 });
    if (!r || !r.stdout) return null;
    return JSON.parse(r.stdout);
  } catch { return null; }
}
const fo = runSceneFanout();
if (fo) {
  out.fanout = { scenes: Number(fo.scenes) || 0, multiFam: Number(fo.multiFamScenes) || 0, compressible: Number(fo.compressible) || 0, sizeDist: fo.sizeDist, top: fo.top };
  // 阈值：多族场景 ≥3 个才提示（同一场景出现两族以上做法才算"该挑一条"）；单组 ≥10 条说明场景被反复记。
  if (out.fanout.multiFam >= 3) out.problems.push({ where: 'quality', detail: `多族场景 ${out.fanout.multiFam} 个（同一场景有两族以上做法），建议人工挑留哪族` });
  if ((Number(fo.sizeDist?.tenPlus) || 0) > 0) out.problems.push({ where: 'quality', detail: `有场景被记了 10 条以上做法，建议合并或抽象` });
}

// ⑥d 整合候选（2026-12-14，ADR-0067）：社区「睡眠期整合」的轻量版第一步是可跑性盘点——
// 同场景同族、且跨 ≥7 天的多条，才能拿来蒸馏。候选 0 组时不硬跑，只报数，攒够了再试。
function runConsolidateProbe() {
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'memory-experience-consolidate.mjs'), '--json'], { encoding: 'utf8', timeout: 30000 });
    if (!r || !r.stdout) return null;
    return JSON.parse(r.stdout);
  } catch { return null; }
}
const cprobe = runConsolidateProbe();
if (cprobe) {
  out.consolidate = { candidates: Number(cprobe.candidates) || 0, items: Number(cprobe.candidateItems) || 0, saveIfMerged: Number(cprobe.saveIfMerged) || 0, rejected: cprobe.rejected, minGapDays: cprobe.minGapDays };
  // 候选 ≥3 组才值得试跑一次蒸馏（1~2 组的收益还不够看，宁可等）
  if (out.consolidate.candidates >= 3) out.problems.push({ where: 'quality', detail: `整合候选 ${out.consolidate.candidates} 组（涉及 ${out.consolidate.items} 条），可试跑一次蒸馏` });
}


// ⑥e 注入面口径（2026-12-14，ADR-0068 的前提）：账本行补了 ids，才能回答"这次真注入了哪几条、
// 它们还在不在库、同一次注入有没有同族重复塞进来"。只审计已有新行，不造样本（造样本要跑召回，会往真账本里写）。
function runInjectAudit() {
  try {
    const r = spawnSync(process.execPath, [path.join(HERE, 'memory-inject-audit.mjs'), '--json'], { encoding: 'utf8', timeout: 30000 });
    if (!r || !r.stdout) return null;
    return JSON.parse(r.stdout);
  } catch { return null; }
}
const ia = runInjectAudit();
if (ia) {
  out.injectAudit = { sampledRows: ia.sampledRows, injected: ia.injected, found: ia.found, pct: ia.pct, dupPairs: ia.dupPairs, dead: ia.dead, layer: ia.layer, archivedRefs: ia.archivedRefs, unknown: ia.unknown, reconciledPct: ia.reconciledPct };
  // 阈值（2026-12-16 改口径）：只看「未知」——既不在库也不在归档，才是账本真写错。
  // 「已归档」是当时在库、后被 GC 掉的正常淘汰，归档留了原文，不该算失配；
  // 原先要求「现存 ≥95%」会把正常淘汰误报成 bug（本机 255 次失配全是 3 条已归档条目）。
  if (ia.sampledRows > 0 && ia.injected > 0 && ia.unknown / ia.injected > 0.01) {
    out.problems.push({ where: 'observe', detail: `注入条目 id 有 ${ia.unknown}/${ia.injected} 条既不在库也不在归档（>1%），账本 ids 写错了` });
  }
  if (ia.dupPairs > 0) out.problems.push({ where: 'observe', detail: `单次注入里同族重复 ${ia.dupPairs} 对，注入侧去冗余可能失效` });
  if (ia.dead > 0) out.problems.push({ where: 'observe', detail: `注入了 ${ia.dead} 条已失效/过期条目，召回过滤有问题` });
}
// ⑥f 注入延迟账（2026-12-14 夜）：inject-stats 从本轮起带 recallMs，量的是"取配置→写完账本"整段
// （含 semanticRecall 的远端 embed）。离线 bench（scripts/recall-bench.mjs）只测字面通道，
// 两套账要分开看：bench 3ms 是下限，真流量的 p95 才是用户实际等的那个数。
function recallLatency() {
  try {
    const p = path.join(stateDir, 'experience', 'inject-stats.jsonl');
    const rows = fs.readFileSync(p, 'utf8').trim().split('\n')
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const msRows = rows.filter((r) => Number.isFinite(Number(r.recallMs)) && Number(r.recallMs) >= 0);
    const all = msRows.map((r) => Number(r.recallMs)).sort((a, b) => a - b);
    if (!all.length) return { n: 0, rows: rows.length, spanDays: 0 };
    // 2026-12-15：极端样本单列。一条 694857ms（≈11.6 分钟，像 embed 卡死或重启瞬间）把 p95
    // 从几百毫秒拉到 3 秒，再等跨天也只是在量同一个异常。社区口径（Gil Tene 的 coordinated
    // omission / ClickHouse 分位说明）：尾部分位数只该用正常样本算，超时单列计数、max 是样本量
    // 依赖的噪声。这里 >10s 记 timeout，不参与 p50/p95。
    const SLOW_MS = 10000;
    const normal = all.filter((v) => v <= SLOW_MS);
    const timeouts = all.length - normal.length;
    // 2026-12-15 下午：>10s 样本再拆两类。查实依据——三条巨型样本（466s / 666s / 694s ≈
    // 7.8 / 11.1 / 11.6 分钟）全都出现在"写入断档"之后的第一条，断档长度与计时同量级
    // （23:36→23:52 断 16 分钟记 7.8 分钟；01:43→02:03 断 20 分钟记 11.1 分钟；
    // 02:04→02:23 断 19 分钟记 11.6 分钟），且都在深夜 → 机器休眠/进程挂起把挂起时间算进了
    // recallMs，不是 embed 慢。判据：本条 recallMs 与"上一行写入间隔"同量级（gap ≥0.7×ms）判挂起，
    // 否则才是真慢（那 7 条 10~47s 的白天的才归这里）。两类分开才不会把休眠当事故反复查网关。
    const atsAllRows = rows.map((r) => Number(r.at) || 0).filter((x) => x > 0).sort((a, b) => a - b);
    let suspend = 0;
    let slowOnly = 0;
    for (const r of msRows) {
      const ms = Number(r.recallMs);
      if (ms <= SLOW_MS) continue;
      const at = Number(r.at) || 0;
      const prev = at ? (atsAllRows.filter((x) => x < at).pop() || 0) : 0;
      // 休眠判据要同时满足：断档 ≥2 分钟（白天正常轮询间隔是几十秒到一两分钟，被前一条慢行
      // 占住也就几十秒）且与耗时同量级（≥0.5×ms）。只按 0.7×ms 会把"被前一条慢行占住"的
      // 连续慢样本互相自证成休眠（实测 12-14 白天 8 条 10~47s 全被误判挂起）。
      if (prev && at - prev >= 120000 && at - prev >= ms * 0.5) suspend += 1; else slowOnly += 1;
    }
    const ats = msRows.map((r) => Number(r.at) || 0).filter((x) => x > 0);
    // 2026-12-14 夜补：只报 n 会骗人——inject-stats 有过 500 行上限，一天就滚满，
    // n=121 可能只是四个小时的样本。跨度必须一起报，判据才是"≥100 轮且 ≥3 天"。
    // 同夜已把写入侧上限提到 3000 行（bridge.js recordInjectStat keep），按 25 行/小时跨度可达 5 天。
    const spanDays = ats.length ? Math.round(((Math.max(...ats) - Math.min(...ats)) / 86400000) * 10) / 10 : 0;
    if (!normal.length) return { n: 0, rows: rows.length, spanDays, timeouts, suspend, slowOnly };
    const pick = (arr, pct) => arr[Math.min(arr.length - 1, Math.max(0, Math.ceil((pct / 100) * arr.length) - 1))];
    // 冷热分账（2026-12-16 夜）：inject-stats 本轮起带 cacheHit（mem/disk = 查询向量走本地，空 = 真跑远端 embed）。
    // 为什么必须分：一档是"本地查表有多快"（个位数毫秒），一档是"接口往返有多慢"（约 243ms 起）。
    // 混着一档算 p50，等于把两个不同问题平均成一个既定位不了缓存、也定位不了接口的中间数。
    const grp = (arr) => {
      if (!arr.length) return null;
      const s = arr.map((r) => Number(r.recallMs)).filter((v) => v <= SLOW_MS).sort((a, b) => a - b);
      if (!s.length) return null;
      return { n: s.length, p50: Math.round(pick(s, 50)), p95: Math.round(pick(s, 95)), max: Math.round(s[s.length - 1]) };
    };
    // 三档必须互斥：新口径写的是字符串（'mem'/'disk'/'result' 或 '' = 真跑远端），
    // 老行没有这个字段（undefined）只能单列成"口径前旧样本"，不能混进任何一档里重复计数。
    const hot = grp(msRows.filter((r) => r.cacheHit));
    const cold = grp(msRows.filter((r) => r.cacheHit === ''));
    const unknown = grp(msRows.filter((r) => r.cacheHit === undefined));
    // 2026-12-22 夜加：近 24 小时窗口 + 按注入原因分桶。
    // 为什么必需：全窗口是 8 天滚动，尾部修好之后旧样本仍把 p95 压在线上，告警会一直红；
    // 那种红不指向任何可行动项，只会训练人忽略告警（同 2026-12-16 把 500ms 提到 1200ms 的理由）。
    // 判据不放宽：仍然 1200ms，只是要求"最近也还慢"才报；近 24h 样本不足 50 条时退回全窗口口径，
    // 不许因为样本少就自动变绿。
    const RECENT_MS = 24 * 3600 * 1000;
    const RECENT_MIN_N = 50;
    const nowMs = Date.now();
    const recentRows = msRows.filter((r) => Number(r.at) > 0 && nowMs - Number(r.at) <= RECENT_MS);
    const recent = grp(recentRows);
    // 分桶只看原因：bootstrap/staleUnread 是启动与补未读的批量注入，replyCheck/private 是对话当轮，
    // 两档的"什么算慢"不该共用一个数——混在一档算 p95，等于两个问题互相掩盖。
    const byReason = {};
    for (const r of msRows) {
      const k = String(r.reason || 'unknown');
      (byReason[k] = byReason[k] || []).push(r);
    }
    for (const k of Object.keys(byReason)) byReason[k] = grp(byReason[k]);
    // ── 分段归因（2026-12-22 夜）──────────────────────────────────────────
    // 光报 p95 没有可行动项：p95 超线只说明"有尾"，不说明尾在谁身上。这一节把近 24h 的
    // seg 五段（cfg/recall/decayBlock/ep/pre）与 eld（事件循环占用）一起算出来，判读口径：
    //   ① 慢样本里 seg 某一段自己占大头 → 修那段逻辑；
    //   ② 慢样本里 seg 各段都小、但"recallMs − 段和"很大 → 时间不在注入自己身上，
    //      是被别的活/调度占住了（eld.activeMs 小还能佐证"没跑到 CPU"）。
    // 只读账、不改账；老行没有 seg/eld 字段就跳过，不拿缺失当 0。
    const segKeys = ['cfg', 'recall', 'decayBlock', 'ep', 'pre'];
    const segRows = recentRows.filter((r) => r.seg && typeof r.seg === 'object');
    let seg = null;
    if (segRows.length) {
      const med = {};
      for (const k of segKeys) {
        const vs = segRows.map((r) => Number(r.seg[k])).filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
        med[k] = vs.length ? Math.round(pick(vs, 50)) : 0;
      }
      const sumOf = (r) => segKeys.reduce((a, k) => a + (Number(r.seg[k]) || 0), 0);
      const slowSeg = segRows.filter((r) => Number(r.recallMs) >= 1500 && Number(r.recallMs) <= SLOW_MS);
      // 慢样本自己的分段中位：不能拿全量中位去挑"最贵那段"——正常样本把每段都拉平到几十毫秒，
      // 挑出来的会是最常出现的那段，而不是真正拖慢尾部的那段（离线造样本实测过这个误判）。
      const slowMed = {};
      for (const k of segKeys) {
        const vs = slowSeg.map((r) => Number(r.seg[k])).filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
        slowMed[k] = vs.length ? Math.round(pick(vs, 50)) : 0;
      }
      const gaps = slowSeg.map((r) => Number(r.recallMs) - sumOf(r)).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
      const eldAct = slowSeg.map((r) => Number(r.eld?.activeMs)).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
      seg = {
        n: segRows.length,
        median: med,
        slowMedian: slowMed,
        slowN: slowSeg.length,
        // 慢样本里"总量减段和"的中位数：这就是没被任何一段认领的时间。
        slowGapMedian: gaps.length ? Math.round(pick(gaps, 50)) : null,
        // 慢样本里事件循环真正在跑的中位毫秒；远小于 recallMs 说明在等而不是在算。
        slowEldActiveMedian: eldAct.length ? Math.round(pick(eldAct, 50)) : null
      };
    }
    return {
      n: normal.length, rows: rows.length, spanDays, timeouts, suspend, slowOnly,
      recent, recentN: recent ? recent.n : 0, recentMinN: RECENT_MIN_N, byReason, seg,
      p50: Math.round(pick(normal, 50)), p95: Math.round(pick(normal, 95)),
      max: Math.round(normal[normal.length - 1]),
      // 全样本口径留一份，方便对照"剔除前/后差多少"，但不作判据。
      p95All: Math.round(pick(all, 95)),
      hot, cold, unknown
    };
  } catch { return null; }
}
out.recallLatency = recallLatency();
// 召回通道账（2026-12-16 夜）：d查 recall.jsonl（每轮召回一行，带 sem/degrade/cache）。
// 为什么单列：inject-stats 只说"这轮注入跑了多久"，看不出语义通道到底真跑了没有、
// 降级率多少、结果缓存有没有在赚。12-16 实测 2000 行里 cache=result 命中 0——
// 这个事实以前没人看得见，只能靠翻文件。现在让它变成一个每轮日检都会报的数。
function recallChannel() {
  try {
    const p = path.join(stateDir, 'experience', 'recall.jsonl');
    if (!fs.existsSync(p)) return null;
    const rows = fs.readFileSync(p, 'utf8').trim().split('\n')
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    if (!rows.length) return null;
    const n = rows.length;
    const sem = rows.filter((r) => r.sem === true).length;
    const degrade = rows.filter((r) => r.degrade === true).length;
    const resultHit = rows.filter((r) => r.cache === 'result').length;
    const qHit = rows.filter((r) => r.cacheHit).length;
    const zero = rows.filter((r) => Number(r.n) === 0).length;
    // 零命中拆两段（2026-12-17）：2000 行实测 qlen<80 的零命中率 58.7%、>=80 只有 17.5%
    // （0-40 / 40-80 / 80-150 / 150+ 四档分别是 58.6 / 59.1 / 17.5 / 17.4），断崖在 80 字。
    // 短句本来就不该触发召回，混进"检索失败"会把 30.7% 里约六成虚报成库缺口。
    const ql = (r) => Number(r.qlen) || 0;
    const zeroShort = rows.filter((r) => Number(r.n) === 0 && ql(r) < 80).length;
    const zeroLong = rows.filter((r) => Number(r.n) === 0 && ql(r) >= 80).length;
    const pct = (a) => Math.round((a / n) * 1000) / 10;
    return { n, sem, degrade, resultHit, qHit, zero, zeroShort, zeroLong,
      semPct: pct(sem), degradePct: pct(degrade), resultHitPct: pct(resultHit), qHitPct: pct(qHit), zeroPct: pct(zero),
      skipN: zeroShort, skipPct: pct(zeroShort), missN: zeroLong, missPct: pct(zeroLong),
      shortN: rows.filter((r) => ql(r) < 80).length, longN: rows.filter((r) => ql(r) >= 80).length };
  } catch { return null; }
}
out.recallChannel = recallChannel();
// 补账读数（2026-12-17）：只读 usage-backfill 落的 backfill-last.json，不在这里重算对齐——
// 对齐要把 inject-stats 和对话档配对，面板再写一遍必然跑偏。这里只回答"最近一次补账的信够不够"。
function lastBackfill() {
  try {
    const p = path.join(stateDir, 'experience', 'backfill-last.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch { return null; }
}
out.lastBackfill = lastBackfill();
// 写入查重影子（2026-12-14 夜）：只读 write-clash.jsonl，看"很像却没到 dedupe 阈值"的分布。
out.writeClash = writeClashStats(stateDir);
// 归档再激活账本（2026-12-14 夜）：只报"过去真复活了多少次/多少条"，影子读数看 scripts/revive-shadow.mjs。
out.revival = revivalStats(stateDir);
// 分层审计（2026-12-14 夜）：层是不是真在起作用、注入面有多宽。只读，不改库。
out.layer = layerAudit(stateDir, { probe: true });
// 延迟红线（2026-12-16，与 baseline-clean 的 1bfda77 同口径）：500 → 1200ms。
// 依据：单次远端 text-embedding-v4 embed 实测 243ms（512 维），一轮注入至少要它 + 读账本 +
// 7.8MB 查询向量缓存的 parse（约 51ms）+ 余弦与写账。500ms 线会把"接口正常"也判红，
// 继续拿它报红只会训练人忽略告警。1200ms = 243ms 的 5 倍余量，仍能抓住"两次 embed 叠加 /
// 接口退化到秒级"。冷热已分账（8fb3e35 起 inject-stats 记 cacheHit），热链路慢另看 recallChannel。
const LAT_P95_MAX = 1200;
// 2026-12-22 夜：判据口径从"全窗口 p95"改成"近 24h p95"（阈值仍 1200，不是放宽）。
// 只认全窗口的话，一场修好之后的旧样本会把红一直挂 8 天，红点跟现状脱钩；
// 只认近 24h 又太薄（样本不够时会误绿）——所以近 24h 不足 50 条时退回全窗口口径，
// 什么时候都不许因为样本稀疏自动变绿。
if (out.recallLatency && out.recallLatency.n > 0) {
  const lat = out.recallLatency;
  const recentN = lat.recentN || 0;
  const useRecent = recentN >= (lat.recentMinN || 50);
  const judged = useRecent ? lat.recent : lat;
  const scope = useRecent ? `近 24h ${recentN} 轮` : `全窗口 ${lat.n} 轮（近 24h 样本只 ${recentN} 条，不够判）`;
  if (judged.p95 > LAT_P95_MAX) {
    // 带上分段归因：p95 只说"有尾"，分段才说"尾在谁身上"。
    // 两种结论分开写，避免又滑回"看到慢就去查 embed"那种没有落点的判断。
    const s = lat.seg;
    // 兜底不再喊「查 embed」：2026-12-22 实测 hot（本地命中，不跑 embed）p95 4156ms ≈ cold 4310ms，
    // embed 已被证伪不是主因，照旧这么写只会把下一个看日志的人（含我自己）带偏。
    let why = '这批慢行还没有分段账可归因（seg 从 16:20 才上线），先等带 seg 的慢样本再定位；embed 已实测非主因，别去动它的超时';
    if (s && s.slowN > 0) {
      const top = Object.entries(s.slowMedian || s.median).sort((a, b) => b[1] - a[1])[0] || ['', 0];
      const gap = s.slowGapMedian;
      const act = s.slowEldActiveMedian;
      if (gap !== null && gap >= 500 && (act === null || act < gap)) {
        why = `慢样本 ${s.slowN} 条里段和之外还有约 ${gap}ms 没人认领${act === null ? '' : `，而事件循环只跑了 ${act}ms`}——时间不在注入自己身上（被别的活/调度占住），别再去改 embed`;
      } else {
        why = `慢样本 ${s.slowN} 条里最贵的一段是 ${top[0]}（中位 ${top[1]}ms），先修这一段`;
      }
    }
    out.problems.push({ where: 'observe', detail: `注入延迟 p95 ${judged.p95}ms > ${LAT_P95_MAX}ms（${scope}）；${why}` });
  }
  // 分桶提示（不判红）：按原因把尾部分开，报数量级差异，便于一眼看出慢在交互还是批量。
  const br = lat.byReason || {};
  const fmt = (k) => (br[k] ? `${k} n=${br[k].n} p95=${br[k].p95}` : '');
  const parts = ['replyCheck', 'private', 'bootstrap', 'staleUnread'].map(fmt).filter(Boolean);
  if (parts.length) out.latencyByReason = parts.join(' ｜ ');
}
if (out.recallLatency && out.recallLatency.slowOnly >= 3) {
  out.problems.push({ where: 'observe', detail: `注入延迟真慢 ${out.recallLatency.slowOnly} 条 >10s（已扣挂起）；先看这几条的 seg 与 eld——段和远小于总时长就说明是事件循环被别的活占住，不是 embed 慢` });
}
// 挂起不再报红（2026-12-16，与 baseline-clean 的 1bfda77 同口径）：已查实是机器休眠把挂起时间
// 算进 recallMs，不是代码也不是网关；它每天稳定出现几条，进 problems 只会把红当背景音。
// 改成只在人读行与 --json 的 suspendNote 里报数。
if (out.recallLatency && out.recallLatency.suspend >= 1) {
  out.suspendNote = out.recallLatency.suspend;
}
if (JSON_OUT) {
  // 原句库只读摘要（2026-12-14 夜）：--json 也要有，别只留在人读的那一行。
  try {
    const epDir = path.join(ROOT, 'state', 'experience');
    const E = episodeStats(epDir);
    out.episode = { items: E.items, max: EPISODE_MAX, watermark: EPISODE_MAX ? Number((E.items / EPISODE_MAX).toFixed(3)) : null, bySource: E.bySource, corrupt: E.corrupt, oldestDays: E.oldestDays, shadow: shadowStats(epDir) };
  } catch { /* 读不到就不塞，不挡面板 */ }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
} else if (!QUIET || out.problems.length) {
  const lines = [];
  lines.push(`记忆库维护 · ${stateDir}`);
  lines.push(`  时间 ${out.at}${FIX ? '（含自修）' : '（只体检）'}`);
  if (out.repairs.length) {
    lines.push('  自修：' + out.repairs.map((r) => `${r.action}(${Object.entries(r).filter(([k]) => k !== 'action').map(([k, v]) => `${k}=${v}`).join(' ').trim()})`).join(' · '));
  }
  lines.push(`  条目 ${out.items.total} · 算数 ${out.items.live} · 失效/过期 ${out.items.expired} · 未生效 ${out.items.notYet}`);
  lines.push('  ' + formatMetrics(m, h).split('\n').join('\n  '));
  lines.push('  ' + formatScale(scale, verdict).split('\n').join('\n  '));
  if (out.baseline) {
    const b = out.baseline;
    lines.push(`  基准：正例 ${b.positive.hit}/${b.positive.n}（${(b.positive.rate * 100).toFixed(1)}%，下限 ${(b.positive.min * 100).toFixed(0)}%）· 对抗拒答 ${b.adversarial.abstained}/${b.adversarial.n}（${(b.adversarial.rate * 100).toFixed(1)}%，下限 ${(b.adversarial.min * 100).toFixed(0)}%）`);
  }
  if (out.layers) {
    const L = out.layers;
    lines.push(`  分层 ${L.present}/${L.total} 有落盘 · 可解析 ${L.parseOk}/${L.total} · ${L.maxAge} 天内写过 ${L.fresh}/${L.total}${L.missing.length ? ' · 缺：' + L.missing.join('、') : ''}${L.stale.length ? ' · 偏老：' + L.stale.join('、') : ''}`);
  }
  if (out.quality) {
    const Q = out.quality;
    lines.push(`  质量 同题对 ${Q.sameTopicPairs} · 结论相反 ${Q.conflicts}${Q.rate === null ? '' : `（${(Q.rate * 100).toFixed(1)}%）`} · 内容 >90 天 ${Q.contentGt90}/${Q.total} · 高价值≥30 天未动 ${Q.staleHigh}`);
    if (Q.recency) {
      const R = Q.recency;
      lines.push(`  时效 未压 ${R.untouched + R.boosted} · 轻度 ${R.mild} · 深压 ${R.deep} · 触地板 ${R.floor}（recency 乘子按 age 算：<9 天≈1.0、90 天 0.5）`);
    }
  }
  if (out.textConflict) {
    const T = out.textConflict;
    lines.push(`  文本级矛盾 ${T.candidates}/${T.pairs} 对（极性+动作词两步筛，同题阈值 ${T.sim}）· 同题同极性 ${T.samePolarity}（同场景多话术，非矛盾）`);
  }
  if (out.fanout) {
    const F = out.fanout;
    const d = F.sizeDist || {};
    lines.push(`  场景扇出 ${F.scenes} 组（1 条 ${d.one} · 2 条 ${d.two} · 3~4 条 ${d.threeTo4} · ≥5 条 ${(d.fiveTo9 || 0) + (d.tenPlus || 0)}）· 多族场景 ${F.multiFam} · 仅族内压缩可省 ${F.compressible} 条`);
  }
  if (out.consolidate) {
    const C = out.consolidate;
    const R = C.rejected || {};
    lines.push(`  整合候选 ${C.candidates} 组（涉及 ${C.items} 条，合并可省 ${C.saveIfMerged}）· 被挡：单条 ${R.single} · 多族 ${R.multiFam} · 跨度不足 ${R.shortGap}（<${C.minGapDays} 天）`);
  }
  if (out.injectAudit) {
    const I = out.injectAudit;
    lines.push(I.sampledRows ? `  注入面 带 ids ${I.sampledRows} 行 · 注入 ${I.injected} 条 · 现存 ${I.found}（${I.pct}%）· 已归档 ${I.archivedRefs || 0}（淘汰可追溯）· 未知 ${I.unknown || 0} · 对账合计 ${I.reconciledPct || I.pct}% · 单次同族重复 ${I.dupPairs} 对 · 失效/过期 ${I.dead} · 层 strategy/candidate/observe = ${I.layer.strategy}/${I.layer.candidate}/${I.layer.observe}`
      : '  注入面 带 ids 0 行（ids 刚落地，等桥接出真行）');
  }
  if (out.recallLatency) {
    const L = out.recallLatency;
    const hotTxt = L.hot ? `本地命中 ${L.hot.n} 轮 p50 ${L.hot.p50}ms · p95 ${L.hot.p95}ms` : '本地命中 暂无';
    const coldTxt = L.cold ? `真跑远端 ${L.cold.n} 轮 p50 ${L.cold.p50}ms · p95 ${L.cold.p95}ms` : '真跑远端 暂无';
    lines.push(L.n ? `  注入延迟 ${L.n} 轮 · p50 ${L.p50}ms · p95 ${L.p95}ms · max ${L.max}ms（含远端 embed）· 覆盖 ${L.spanDays} 天（${L.n}/${L.rows} 行带延迟）${L.timeouts ? ` · 超时剔除 ${L.timeouts} 条(>10s：挂起 ${L.suspend} / 真慢 ${L.slowOnly}；不参与分位；全样本 p95 ${L.p95All}ms)` : ''}`
      : '  注入延迟 暂无（recallMs 刚接上，等下一轮真注入）');
    // 冷热两档单列（2026-12-16 夜）：上面那行是合账，定位问题时看这两档——
    // 热档在涨说明缓存写盘/解析拖了，冷档在涨才是接口的事。
    if (L.n) lines.push(`  延迟分账 ${hotTxt} · ${coldTxt}${L.unknown && L.unknown.n ? ` · 口径前旧样本 ${L.unknown.n} 轮` : ''}`);
  }
  if (out.recallChannel) {
    const C = out.recallChannel;
    lines.push(`  召回通道 ${C.n} 行 · 语义真跑 ${C.semPct}% · 降级 ${C.degrade}（${C.degradePct}%）· 查询向量命中 ${C.qHit}（${C.qHitPct}%）· 结果缓存命中 ${C.resultHit}（${C.resultHitPct}%）· 零命中 ${C.zeroPct}%（该召回未召回 ${C.missPct}%/${C.missN} 轮 · 短句skip ${C.skipPct}%/${C.skipN} 轮）`);
  }
  if (out.lastBackfill) {
    const B = out.lastBackfill;
    const t = new Date(B.at);
    const stamp = `${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    // 对齐率是 BoR 的可信度前提：对齐 <25% 时 BoR 再高也只是小样本运气
    const warn = B.alignPct < 25 ? ' · 对齐偏低，BoR 别当能力' : '';
    lines.push(`  最近补账 ${stamp} · 对齐 ${B.alignPct}% · BoR ${B.bor} bit · 迟到(>120s) ${B.latePct}%${warn}`);
  }
  if (out.writeClash) {
    const W = out.writeClash;
    lines.push(W.n ? `  写入查重影子 ${W.n} 次 · 近族(≥0.35) ${W.near}（${Math.round((W.near / W.n) * 100)}%）· 最高 ${W.max} · 明细 node scripts/write-clash-audit.mjs`
      : '  写入查重影子 暂无（新条都没碰到相似度 ≥0.25 的老条）');
  }
  if (out.revival) {
    const R = out.revival;
    lines.push(R.n ? `  归档复活 ${R.n} 次 · ${R.items} 条 · 最高分 ${R.maxScore}（影子读数 node scripts/revive-shadow.mjs）`
      : '  归档复活 暂无（还没真复活过；影子读数 node scripts/revive-shadow.mjs）');
  }
  if (out.layer?.ok) {
    const G = out.layer;
    const bad = G.checks.filter((c) => c.level === 'bad').map((c) => c.id);
    const watch = G.checks.filter((c) => c.level === 'watch').map((c) => c.id);
    lines.push(`  分层审计 ${G.layers.strategy.n}/${G.layers.candidate.n}/${G.layers.observe.n}（活 ${G.layers.strategy.live}/${G.layers.candidate.live}/${G.layers.observe.live}）· 注入面 ${G.injectable}/${G.total}（${G.cover}%）· 判据 ${bad.length ? '告警 ' + bad.join('+') : (watch.length ? '观察 ' + watch.join('+') : '通过')}${G.crossLayer ? ` · 跨层竞争 ${Math.round(G.crossLayer.ratio * 100)}%` : ''}${G.useLoop ? ` · 召回-印证 ${Math.round(G.useLoop.ratio * 100)}%` : ''}`);
  }
  try {
    const E = episodeStats(path.join(ROOT, 'state', 'experience'));
    const srcs = Object.keys(E.bySource || {});
    const bad = E.corrupt ? ` · 坏行 ${E.corrupt}（跑 --doctor 摘出）` : '';
    // 容量水位（2026-12-14 夜）：episode 是唯一会按天线性涨的库，之前只报「N/3000」，
    // "快超限"全靠人看数字。这里把 ≥80% 直接标出来，并说明 prune 已改成"先归档再裁"。
    const epPct = EPISODE_MAX ? Math.round((E.items / EPISODE_MAX) * 100) : 0;
    const water = epPct >= 80 ? ` · 水位 ${epPct}%（≥80%，下次 prune 先归档再裁，不用停机）` : '';
    lines.push(`  原句库 episode ${E.items}/${EPISODE_MAX} 条（${epPct}%）${water} · 来源 ${srcs.join('/') || '空'}${bad} · 影子对照 node scripts/memory-episode-shadow.mjs`);
  } catch { /* 原句库读不到不影响主面板 */ }
  if (out.problems.length) lines.push('  ⚠ ' + out.problems.map((p) => `${p.where}: ${p.detail}`).join(' / '));
  if (archiveCount || shardCount) {
    const pct = Math.round((archiveCount / archiveCap) * 100);
    lines.push(`  归档 ${archiveCount} 条（上限 ${archiveCap}·用 ${pct}%，超限自动滚进分片 ${shardCount} 条）仍可回溯（node scripts/archive-recall.mjs "<原话>"）`);
  }
  process.stdout.write(lines.join('\n') + '\n');
}

const failedRepair = out.problems.some((p) => p.where === 'promote' || p.where === 'gc');
if (failedRepair) process.exit(2);
if (out.problems.length) process.exit(1);
