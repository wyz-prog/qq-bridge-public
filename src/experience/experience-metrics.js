// 记忆面板（2026-12-11 晚，可观测短板）——把散在四个账本里的数，收成一张能判死的表。
//
// 为什么要有这一层：
//   之前 inject-stats 记"这轮注入了多少字"、usage 记"后来对没对上"，但没人把它们
//   摆在一起看。结果是"记忆到底有没有用"这个问题只能靠翻文件回答，属于有数据、没指标。
//   社区（LangSmith / Mem0 的 observability 口径、Anthropic 的记忆评测文）把可观测拆成
//   两个必答项：① 命中率（召回的东西有多少真的被用上）② 主动查询率（agent 自己想
//   起来查记忆的比例）。前者我们靠 usage 的三个信号能算，后者此前**根本没有分母**。
//
// 本地优先级（第一版只做能直接判死的，不做画图）：
//   coverage    注入覆盖率 = 有命中的唤醒轮 / 总唤醒轮
//   conversion  复查命中率 = repeat / (repeat + bad + silent)
//   proactive   主动查询率 = 她自己调 qq_learn_recall 的次数 / 百轮唤醒
//   semantic    语义通道可用率 / 降级次数 / 向量覆盖
//   safety      锁超时、观测截断这类"静默降级"的出现次数
//
// 边界：纯读本地账本，零模型调用、零网络；任何一项读不到就记 0，不抛异常。

import fs from 'node:fs';
import path from 'node:path';
import { readJsonl } from '../shared-utils.js';

function expDir(stateDir) {
  return path.join(stateDir, 'experience');
}

// 注入侧召回 p95 的报慢线（毫秒）。与 scripts/memory-upkeep.mjs 的 LAT_P95_MAX 同值。
// 导出给测试用：样本按 SLOW_RECALL_MS + 200 造，阈值挪了样本自动跟着走。
export const SLOW_RECALL_MS = 1200;

/** 每次召回记一行：谁发起的（inject=唤醒注入 / tool=她自己查）、召回几条、走没走语义。 */
export function recallLogPath(stateDir) {
  return path.join(expDir(stateDir), 'recall.jsonl');
}

export function recordRecall(stateDir, entry = {}, { keep = 2000 } = {}) {
  try {
    const file = recallLogPath(stateDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const row = {
      at: Number(entry.at) || Date.now(),
      via: entry.via === 'inject' ? 'inject' : 'tool',
      n: Number(entry.n) || 0,
      sem: entry.sem === true,
      degrade: entry.degrade === true,
      // vec = 带向量的条目数，items = 库里总条目数。**分开记**：面板里现算覆盖率，
      // 否则一旦把"条数"当"比例"，就会出现 12800% 这种数。
      vec: Number(entry.vec) || 0,
      items: Number(entry.items) || 0,
      qlen: Number(entry.qlen) || 0,
      // 零命中兜底（2026-12-12，ADR-0023）：这一条不是字面/语义按正常门槛命中的，
      // 是"一条都没召回时垫的那一条"。必须单记，否则注入覆盖率会虚高，
      // 也看不出"兜底给的这条后来有用没用"。
      fb: entry.fallback === true,
      // 降级原因（2026-12-12，ADR-0025）：压了查询超时后降级率会涨，
      // 要能分清"我们主动放弃（timeout）"和"接口坏了（error）"，否则没法判断门槛是否该松。
      dw: entry.degradeWhy || '',
      // 检索耗时（2026-12-12）：Zep 把 p95 延迟当一等指标，我们以前只有"召回几条"没有"花了多久"。
      // 单位毫秒，0 表示这次没量（老账本的行都是 0，统计时按有值的样本算分位）。
      ms: Math.max(0, Math.round(Number(entry.ms) || 0)),
      // 召回结果条目的 id（2026-12-14，ADR-0068）：给注入面口径对账用；上限 8 个防账本变胖，老行无此字段按跳过处理。
      ids: Array.isArray(entry.ids) ? entry.ids.slice(0, 8).map((x) => String(x)) : [],
      // 查询标识（2026-12-17）：sha1(model|dim|规范化查询) 前 16 位，**不是原文**。
      // 没它，事后复算只能从 chat-days 猜当时那句话——猜错就量出另一组余弦，
      // 12-17 的 bigram 版和向量版两次诊断就是这么互相打架的。有了它，
      // 直接用 vectors-query.json 同 key 取回当时那个向量，复算才叫复算。
      // 注意：白名单在这里，semantic 那边传了但这里不收就等于没记（这坑踩过一次）。
      qh: String(entry.qh || ''),
      // 向量模型版本（2026-12-17）：换模型/换维度会让全库余弦系统性偏低，
      // 那种"零命中暴增"不是库缺口也不是门槛问题，是索引与查询不同源。
      qm: String(entry.qm || ''),
      // 候选层最近的一条（2026-12-17）：id + 余弦。只记 n=0 分不清
      // 「库里真没有」和「最近的那条被 0.50/0.45 两道门挡在外面」，
      // 而这两种要的解法完全相反（补库 vs 调门）。只留 1 条，体积可控。
      nearId: String(entry.nearId || ''),
      nearCos: Number(entry.nearCos) || 0
    };
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const max = Math.max(200, Number(keep) || 2000);
    if (lines.length > max) fs.writeFileSync(file, lines.slice(-max).join('\n') + '\n', 'utf8');
    return { ok: true };
  } catch {
    return { ok: false }; // 观测失败不影响召回
  }
}

function pct(a, b) {
  return b ? Number((a / b).toFixed(3)) : null;
}

/** 分位数（最近邻取值，不插值）。空数组回 null——"没量"和"量出来是 0"必须分开。 */
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)));
  return sorted[idx];
}

/**
 * 成本侧汇总（2026-12-12）。
 * - 延迟：注入侧（含 embed 网络调用）与主动查询侧分开报，p50/p95 各一份。
 * - 上下文 token：按注入字符数估算，汉字≈1 token（宁高勿低，用来防"每轮塞一大段还自我感觉良好"）。
 */
function latencyOf(recall, inject) {
  const ms = (rows) => rows.map((r) => Number(r?.ms) || 0).filter((v) => v > 0).sort((a, b) => a - b);
  const pick = (rows) => {
    const arr = ms(rows);
    return { n: arr.length, p50: quantile(arr, 0.5), p95: quantile(arr, 0.95), max: arr.length ? arr[arr.length - 1] : null };
  };
  const tokensPerRound = inject.length
    ? Math.round(inject.reduce((a, r) => a + (Number(r?.expChars) || 0), 0) / inject.length)
    : 0;
  // 整链延迟（2026-12-27）：注入侧那一路（recall.jsonl 的 ms）只量到「检索完」，
  // 而用户等的是整条注入链——inject-stats 的 recallMs 含 decay 块、episode、embed 等全部段。
  // 实测两套数差一个数量级（12-27：检索段 p95 2713ms vs 整链 p95 6453ms），只报前者会低估体验。
  // 只取 >0 的样本，与 ms 同一套口径；>3s 的占比单列，方便看长尾有没有变厚。
  // 审查 1eb5e78（perf·收低）：原来先 filter>0 排序，再对排好的数组 filter>3000 求长度——
  // 多走一遍全量 + 多留一个中间数组。改成一遍算出来，排序后再算就不必再筛。
  const chainArr = inject.map((r) => Number(r?.recallMs) || 0).filter((v) => v > 0).sort((a, b) => a - b);
  let slow3sCount = 0;
  for (const v of chainArr) if (v > 3000) slow3sCount++;
  const chain = {
    n: chainArr.length,
    p50: quantile(chainArr, 0.5),
    p95: quantile(chainArr, 0.95),
    max: chainArr.length ? chainArr[chainArr.length - 1] : null,
    slow3s: chainArr.length ? Number((slow3sCount / chainArr.length).toFixed(3)) : null
  };
  return {
    inject: pick(recall.filter((r) => r.via === 'inject')),
    tool: pick(recall.filter((r) => r.via === 'tool')),
    chain,
    tokensPerRound,
    // 预算上限也折成 token，方便和实测并排看（注入侧本来就按字符封顶）。
    tokensBudget: null
  };
}

/**
 * 汇总面板。所有字段都能直接判死，不做修饰。
 * @param {string} stateDir
 * @param {{window?:number, ecfg?:object}} [opt] window = 看最近多少轮（默认全部，账本本身有界）
 */
// 语义去冗余的读数（并行线 ADR-0057 第二轮）：同族最多留 2 条，
// 这里回答「这种同义条目占满名额的事发生过几轮、删掉几条」。
// 分子是删掉的条数，分母是这批注入的候选总数（保留 n + 删掉 dd）。没删过的行不进分母。
// 单独成函数而不是内联 IIFE：内联会把 memoryMetrics 顶过 100 有效行，撞函数体量棘轮。
function dedupeStat(recall) {
  const rows = recall.filter((r) => r?.via === 'inject' && Number(r?.dd) > 0);
  const dropped = rows.reduce((s, r) => s + Number(r.dd || 0), 0);
  const cands = rows.reduce((s, r) => s + Number(r.n || 0) + Number(r.dd || 0), 0);
  return { rows: rows.length, dropped, cands, rate: pct(dropped, cands) };
}

// 注入侧计数（2026-12-20 从 memoryMetrics 抽出：函数体量棘轮 ≥100 行）。
function countInject(inject) {
  let rounds = 0; let hitRounds = 0; let overBudget = 0; let squeezed = 0;
  for (const r of inject) {
    rounds++;
    if ((Number(r?.expHits) || 0) > 0) hitRounds++;
    if (r?.overBudget) overBudget++;
    if (r?.squeezed) squeezed++;
  }
  const avgChars = rounds
    ? Math.round(inject.reduce((a, r) => a + (Number(r?.expChars) || 0), 0) / rounds)
    : 0;
  return { rounds, hitRounds, overBudget, squeezed, avgChars };
}

// 回流侧计数（分母：有效判定 = repeat + bad + silent）。
// 2026-12-12 口径修正：bad 分严格/宽松两种。只有"否定词落在与注入场景同题的上下文里"
// （strict=true）才算判错；其余是"群里有人随口说了句不对/又来了"，留着留痕但不进判错率。
// 老账本行没有 strict 字段（写在口径修正前，也没存原话、无法重判），一律按宽松处理。
function countUsage(usage) {
  let repeat = 0; let bad = 0; let silent = 0;
  let badLoose = 0;
  const byId = {};
  for (const r of usage) {
    const ids = Array.isArray(r?.ids) ? r.ids : [];
    if (r?.signal === 'repeat') repeat++;
    else if (r?.signal === 'bad') {
      if (r.strict === true) bad++; else badLoose++;
    } else if (r?.signal === 'silent') silent++;
    else continue;
    for (const id of ids) {
      const cur = byId[id] || { repeat: 0, bad: 0, silent: 0 };
      cur[r.signal]++;
      byId[id] = cur;
    }
  }
  return { repeat, bad, silent, badLoose, byId, judged: repeat + bad + silent };
}

// 提示之后 15 分钟内真去查了几次。提示过夜再查不能算这条提示的功劳。
function countNudgeConverted(nudgeFired, toolCalls) {
  const WINDOW = 15 * 60 * 1000;
  let converted = 0;
  for (const n of nudgeFired) {
    const at = Number(n?.at) || 0;
    if (!at) continue;
    if (toolCalls.some((r) => { const t = Number(r?.at) || 0; return t >= at && t - at <= WINDOW; })) converted++;
  }
  return converted;
}

// 样本有效度（2026-12-20）：近 14 天里哪几天是工程期（聊得少或系统自己报错），
// 由 scripts/sample-quality.mjs 离线算好写成 state/sample-quality.json，这里只读摘要。
// 为什么要它：工程改造期聊天量腰斩，率值会掉，但那是分母缩了、不是能力退化；
// 不把这件事标出来，面板天天报「她不肯查」，久了没人看。
function sampleValidity(stateDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(stateDir, 'sample-quality.json'), 'utf8'));
    return {
      validDays: Number(j?.validDays) || 0,
      engineeringDays: Number(j?.engineeringDays) || 0,
      medianVolume: Number(j?.medianVolume) || 0,
      at: Number(j?._at) || 0
    };
  } catch {
    return null;
  }
}

export function memoryMetrics(stateDir, { window = 500, ecfg = {}, trust = null, reuse = null, corroboration = null } = {}) {
  const w = Math.max(20, Number(window) || 500);
  const inject = readJsonl(path.join(expDir(stateDir), 'inject-stats.jsonl'), { limit: w });
  const usage = readJsonl(path.join(expDir(stateDir), 'usage.jsonl'), { limit: 4000 });
  const recall = readJsonl(recallLogPath(stateDir), { limit: 4000 });
  const nudges = readJsonl(path.join(expDir(stateDir), 'recall-nudge.jsonl'), { limit: 2000 });

  // ── 注入侧（分母：唤醒轮）──────────────────────────────────────────
  const { rounds, hitRounds, overBudget, squeezed, avgChars } = countInject(inject);

  // ── 回流侧（分母：有效判定 = repeat + bad + silent）─────────────────
  const { repeat, bad, silent, badLoose, byId, judged } = countUsage(usage);

  // ── 主动查询侧（分母仍是唤醒轮，这样两个率能直接比）────────────────
  const toolCalls = recall.filter((r) => r.via === 'tool');
  const toolHits = toolCalls.filter((r) => (Number(r.n) || 0) > 0).length;
  const injectCalls = recall.filter((r) => r.via === 'inject');

  // 回流只覆盖"注入过"的轮次；主动查询那部分 2026-12-12 补上了（recall-use.jsonl，
  // 由调用方算好传进来，理由同上：这个模块只报数，不去依赖 recall-usage 模块）。
  const perHundred = rounds ? Number(((toolCalls.length / rounds) * 100).toFixed(1)) : 0;

  // ── 提示侧（2026-12-11 晚）：提了"可以现查"，她真的去查了吗 ────────────
  // 只认 15 分钟内的查询：提示过夜再查不能算这条提示的功劳。
  // 2026-12-12：账本里开始混进 fired:false 的抑制行（cue 命中但被冷却/日上限/概率挡掉）。
  // 它们**不是提示**，是分母——有分母才谈得上"该查的场合她查没查"，否则 0 次永远判不出对错。
  const nudgeFired = nudges.filter((n) => n?.fired !== false);
  // 2026-12-20：fired 行现在有两种——mode:'prefetch'（系统替她查好、直接给内容）
  // 和旧的无 mode / mode:'nudge'（软提示"你可以查"）。软提示那条路已证明走不通
  // （17 次 0 调用），所以判"她不肯查"要看**软提示**剩几次，不能把代查也扔进分母。
  const nudgePrefetched = nudgeFired.filter((n) => n?.mode === 'prefetch');
  const converted = countNudgeConverted(nudgeFired, toolCalls);

  const top = Object.entries(byId)
    .map(([id, s]) => ({ id, ...s, score: s.repeat - s.bad }))
    .sort((a, b) => b.score - a.score || b.repeat - a.repeat)
    .slice(0, 5);

  // ── 成本侧（2026-12-12）：Zep 把"p95 延迟"和"上下文 token"当一等指标，我们以前两个都没量。
  // 延迟只取有 ms 的样本（老账本行与未改的调用点都是 0，不能当 0 毫秒混进分位数里）。
  const cost = latencyOf(recall, inject);
  cost.tokensBudget = Number(ecfg?.injectMaxChars) || null;

  return {
    at: Date.now(),
    window: w,
    inject: {
      rounds, hitRounds, coverage: pct(hitRounds, rounds), avgChars, overBudget, squeezed,
      // 兜底注入（ADR-0023）：正常门槛一条没进、靠"最接近那条"垫上的次数。
      // 单列出来才能回答"覆盖率涨的那几个点是真命中还是垫出来的"。
      // 来源是 recall.jsonl（语义召回每次一行），不是 inject-stats——后者记的是"最后注进去几条"，
      // 分不清那条是门槛命中还是垫的。
      fallback: recall.filter((r) => r?.via === 'inject' && r?.fb === true).length,
      // 语义去冗余（2026-12-13）：同族最多留 2 条，这种"同义条目占满 5 个名额"的事有没有发生、去掉几条。
      // 读数在 dedupeStat()，这里只取结果。
      dedupe: dedupeStat(recall)
    },
    usage: {
      repeat, bad, silent, judged, badLoose,
      // 主指标：召回里真被用上的比例。把 silent 放进分母是刻意的——
      // 只算 repeat/(repeat+bad) 会把"库里的东西多数没人用"这件事藏起来。
      conversion: pct(repeat, judged),
      wrongRate: pct(bad, judged)
    },
    proactive: {
      calls: toolCalls.length, hitCalls: toolHits,
      hitRate: pct(toolHits, toolCalls.length),
      perHundredRounds: perHundred,
      // 查回来的东西有没有用上（批次级 + 条目级），由调用方从 recall-use 账本算好传入。
      reuse: reuse || null,
      ratio: toolCalls.length + injectCalls.length
        ? pct(toolCalls.length, toolCalls.length + injectCalls.length)
        : null
    },
    nudge: {
      fired: nudgeFired.length,
      // 代查次数：这些轮不算"她该查没查"，因为内容是本系统替她查好直接给她的。
      prefetched: nudgePrefetched.length,
      // 软提示次数：只会"提示她自己查"的那些轮，转化率的分母用它才有意义。
      soft: nudgeFired.length - nudgePrefetched.length,
      converted,
      rate: pct(converted, nudgeFired.length),
      // 分母：cue 命中（出现了"该现查"的场面）的总次数，含被节流挡掉的。
      eligible: nudges.length,
      suppressed: nudges.length - nudgeFired.length
    },
    semantic: {
      injectCalls: injectCalls.length,
      withSem: injectCalls.filter((r) => r.sem).length,
      degraded: injectCalls.filter((r) => r.degrade).length,
      // 降级分因（ADR-0025）：timeout = 我们主动放弃（压了查询超时），error = 接口真坏。
      degradedByTimeout: injectCalls.filter((r) => r.degrade && r.dw === 'timeout').length,
      degradedByError: injectCalls.filter((r) => r.degrade && r.dw === 'error').length,
      vectorCoverage: (() => {
        const vec = injectCalls.reduce((a, r) => a + (Number(r.vec) || 0), 0);
        const items = injectCalls.reduce((a, r) => a + (Number(r.items) || 0), 0);
        return items ? Number(Math.min(1, vec / items).toFixed(3)) : null;
      })(),
      vectorCount: injectCalls.length ? Number(injectCalls[injectCalls.length - 1].vec) || 0 : 0
    },
    // 改库前信任复核（2026-12-12）：队列里堆了多少、多少条被降过级。
    // 由调用方算好传进来 —— 这个模块只负责"报数"，不该反过来依赖 trust 模块。
    trust,
    // 来源独立性（2026-12-13，ADR-0045）：单来源却高信任的条数 / 占比。
    // 全部单来源时它恒等于库规模，涨跌就是"写入端有没有拿到第二个投票人"的度量。
    corroboration,
    // 成本侧（2026-12-12）：注入/主动查询两侧的 p50·p95 延迟 + 每轮注入 token 估算。
    cost,
    top,
    // 样本有效度：只报「有效几天 / 工程期几天」，天表留在 state 文件里，别塞进面板。
    validity: sampleValidity(stateDir)
  };
}

/** 召回用上率是否「结构上不可算」：recall-use 只在主动查询（via=tool）时记账，主动查询 0 次就没有账可算。
 *  healthOf 与 formatMetrics 共用这一处判据（审查 a5a82c7），别再各写一份。 */
export function reuseUncomputable(m) {
  const ru = m?.proactive?.reuse;
  return !!ru && (ru.withIds ?? 0) === 0 && (m?.proactive?.calls ?? 0) === 0;
}

/** 阈值告警：只报能动手的，不报"可以更好"。 */
export function healthOf(m, { ecfg = {} } = {}) {
  const alerts = [];
  const add = (level, code, msg) => alerts.push({ level, code, msg });
  // 工程期（2026-12-20）：近 14 天里有 ≥3 天聊得少或系统自己报错时，把「能力类」告警
  // 从 warn 降成 info——分母缩了不等于她退化，红着喊只会训练人忽略告警。
  const engDays = Number(m.validity?.engineeringDays) || 0;
  const validDays = Number(m.validity?.validDays) || 0;
  const engineering = engDays >= 3;
  if (engineering) {
    add('info', 'engineering-window', `近 ${engDays + validDays} 天里 ${engDays} 天是工程期（聊得少或系统报错），能力类读数按有效 ${validDays} 天看`);
  }

  if (m.inject.rounds < 20) {
    add('info', 'sample-thin', `样本只有 ${m.inject.rounds} 轮，率值先别当真`);
  }
  const conv = m.usage.conversion;
  // 判据要挑"能被复现"的样本：repeat 与 bad 都是"这条经验真的又碰上了场景"，
  // silent 只是"没再碰上"。我们的经验全是技术排障场景，日常对话基本不复现，
  // silent 天然占大头——拿它当分母，命中率会结构性为 0，久了没人看告警（alert fatigue）。
  const recurring = m.usage.repeat + m.usage.bad;
  // 只有"确实复现过至少 3 次"时，命中率才有统计意义；0 次复现是另一条信息（no-recurrence），
  // 由 high-wrong 单独报"判错多"，不在这里重复喊同一件事。
  if (m.usage.repeat >= 3 && recurring >= 8 && conv !== null && conv < 0.25) {
    add(engineering ? 'info' : 'warn', 'low-conversion', `复查命中率 ${(conv * 100).toFixed(1)}%，注入的多数没派上用场${engineering ? '（工程期样本，先别当能力）' : ''}`);
  }
  if (m.usage.repeat === 0 && m.usage.judged >= 20) {
    add('info', 'no-recurrence', `样本里 0 次场景复现（silent ${m.usage.silent}/${m.usage.judged}）——经验场景与日常对话不重叠，命中率这条暂时不能当主指标`);
  }
  // 兜底占比（ADR-0023）：如果"命中"里多数是垫出来的，说明正常门槛对真实对话几乎无效，
  // 覆盖率那个数就成了假繁荣。样本够 20 轮命中才判。
  if (m.inject.hitRounds >= 20 && m.inject.fallback / Math.max(1, m.inject.hitRounds) > 0.5) {
    add('warn', 'fallback-heavy', `注入命中里 ${m.inject.fallback}/${m.inject.hitRounds} 是零命中兜底——正常门槛对真实对话几乎没命中，该看场景表述而不是继续垫`);
  } else if (m.inject.fallback > 0) {
    add('info', 'fallback-used', `兜底垫了 ${m.inject.fallback} 轮（命中 ${m.inject.hitRounds} 轮里的少数）——正常门槛仍是主力`);
  }
  if (m.usage.judged >= 20 && m.usage.wrongRate !== null && m.usage.wrongRate > 0.2) {
    add('warn', 'high-wrong', `判错率 ${(m.usage.wrongRate * 100).toFixed(1)}%，召回时机有问题`);
  }
  // 宽松口径的 bad 只做留痕：以前拿它算判错率，结果是"群里有人说句不对"就算她错，
  // 22.9% 那条警报就是这么来的（2026-12-12 查明，11 条没有一条与注入条目同题）。
  if (m.usage.badLoose > 0) {
    add('info', 'loose-negation', `另有 ${m.usage.badLoose} 条口水否定（不对/又来了，但跟注入条目不同题）——只留痕，不计入判错率`);
  }
  // 主动查询（2026-12-12 口径修正）：以前只要有 50 轮就判"她一次没查过"=warn。
  // 但分母从来没记过——上线一天提示账本 0 行，谁也说不清是"她不肯查"还是"根本没这种场合"。
  // 现在只认"出现过该现查的场面"（nudge.eligible）才判；一场面都没有时降成 info，明说没量到。
  if (m.inject.rounds >= 50 && m.proactive.calls === 0) {
    if (m.nudge.eligible >= 10) {
      add(engineering ? 'info' : 'warn', 'no-proactive', `该现查的场面出现 ${m.nudge.eligible} 次，她一次都没查过（qq_learn_recall 0 次）${engineering ? '（工程期样本，先别当能力）' : ''}`);
    } else {
      add('info', 'no-occasion', `这 ${m.inject.rounds} 轮里没量到"该现查"的场面（提示账本 ${m.nudge.eligible} 行）——主动查询 0 次是没机会，不是不肯查`);
    }
  }
  if (m.inject.rounds >= 50 && m.proactive.perHundredRounds < 1 && m.proactive.calls > 0) {
    add('info', 'low-proactive', `主动查询 ${m.proactive.perHundredRounds} 次/百轮，偏低（场面 ${m.nudge.eligible} 次）`);
  }
  // 提示了却一次没查：说明"提示"没有变成动作，得换触发条件或换措辞，不是加更多提示。
  // 2026-12-20：只拿**软提示**（soft）判，代查（prefetch）那部分内容已经直接给她了，
  // 再把它们算进"她不肯查"的分母，这条告警会永远亮着、且失去意义。
  if (m.nudge.soft >= 10 && m.nudge.converted === 0) {
    add(engineering ? 'info' : 'warn', 'nudge-ignored', `软提示她现查 ${m.nudge.soft} 次，一次都没去查（代查 ${m.nudge.prefetched} 次已接管）${engineering ? '（工程期样本，先别当能力）' : ''}`);
  } else if (m.nudge.fired >= 10 && m.nudge.rate !== null && m.nudge.rate < 0.2) {
    add('info', 'nudge-low', `现查转化率 ${(m.nudge.rate * 100).toFixed(0)}%（${m.nudge.converted}/${m.nudge.fired}，其中代查 ${m.nudge.prefetched}）`);
  }
  if (m.semantic.injectCalls >= 20 && m.semantic.degraded / Math.max(1, m.semantic.injectCalls) > 0.1) {
    const t = m.semantic.degradedByTimeout;
    const e = m.semantic.degradedByError;
    const why = t > e
      ? `其中 ${t} 次是我们主动超时放弃（查询超时），不是接口坏了`
      : `其中 ${e} 次是接口真错`;
    add('warn', 'semantic-degrade', `语义通道降级 ${m.semantic.degraded} 次，占注入轮 >10%——${why}`);
  }
  // 主动查询的「用上了」（2026-12-12）：查得勤不等于查得有用。样本够 5 批才判。
  // 2026-12-27：账本 recall-use.jsonl 只由 via='tool' 的召回写入（experience-lib.js 的 recallExperiences），
  // 主动查询为 0 时它根本不会产生行 → 这个率天然是 0/0，不是"结账坏了"。
  // 周报曾按"补账没跑"去查，实际补的是 usage.jsonl，两份账本不相干；这里直接把口径印出来。
  // 审查 a5a82c7（simplify·收低）：这条判据在 healthOf 与 formatMetrics 各写一遍，抽成一个函数，两边同源。
  const ru = m.proactive?.reuse;
  if (reuseUncomputable(m)) {
    add('info', 'reuse-no-ledger', '召回后用上率不可算：recall-use 只在主动查询时记账，本期主动查询 0 次（不是结账坏）');
  }
  if (ru && (ru.withIds ?? 0) >= 5 && ru.batchRate !== null && ru.batchRate < 0.15) {
    add('warn', 'recall-unused', `主动查询给了 ${ru.withIds} 批经验，只有 ${ru.batchesUsed} 批后来被用上——召回选得不准`);
  } else if (ru && (ru.withIds ?? 0) >= 5 && ru.empty >= (ru.withIds ?? 0)) {
    add('info', 'recall-empty', `主动查询空手 ${ru.empty} 次（给过结果的 ${ru.withIds} 次）——她查的词和库里场景对不上`);
  }
  // 信任复核队列：堆着没人处理才算问题；刚堆几小时不用喊。
  if (m.trust?.pending >= 3 && (m.trust.days ?? 0) >= 7) {
    add('warn', 'trust-queue-aging', `信任复核队列 ${m.trust.pending} 条待处理，最老一条 ${m.trust.days} 天——低信任经验在等裁决`);
  } else if (m.trust?.pending > 0) {
    add('info', 'trust-queue', `信任复核队列 ${m.trust.pending} 条待处理（最老 ${m.trust.days ?? 0} 天）`);
  }
  if (m.inject.overBudget > 0) {
    add('info', 'over-budget', `${m.inject.overBudget} 轮注入超预算被压`);
  }
  // 延迟（2026-12-12 建，2026-12-20 改口径）：注入链路的 p95 是用户能感知的那一段。
  // 原先这条线是 300ms，但远端 text-embedding-v4 单次 embed 实测下限就有 243ms，
  // 光它一项就吃掉 81%——300 线在真实链路上不可能通过，只会把「接口正常」也判红。
  // 与 scripts/memory-upkeep.mjs 的 LAT_P95_MAX 统一到 1200ms（243ms 的 5 倍余量），
  // 同一个读数不能一个闸判红、另一个判绿。
  // 2026-12-20：抽成导出常量。今天这条线挪过一次（300 → 1200），结果两份测试各自写死样本
  // （scripts/test-experience-metrics.mjs、test-experience-metrics-direct.mjs），阈值挪了样本没挪，
  // CI 连着红两轮，报错长得像产品回归。测试改为 import 这个常量，样本按 SLOW_RECALL_MS + 200 造，
  // 以后再挪阈值，样本自动跟着走，不可能再出现「断言在测旧阈值」。
  const p95 = m.cost?.inject?.p95;
  if ((m.cost?.inject?.n ?? 0) >= 20 && p95 !== null && p95 > SLOW_RECALL_MS) {
    add('warn', 'slow-recall', `注入侧召回 p95 ${p95}ms（样本 ${m.cost.inject.n}），首字延迟会被它拖`);
  }
  // 上下文成本：每轮注入的 token 估算，超过预算一半要提醒（预算封顶不等于不贵）。
  const tok = m.cost?.tokensPerRound ?? 0;
  const budget = m.cost?.tokensBudget ?? 0;
  if (budget > 0 && tok > budget * 0.5) {
    add('info', 'heavy-inject', `每轮注入约 ${tok} token，已过半预算（${budget}）`);
  }
  const ecfgOn = ecfg?.enabled !== false;
  if (!ecfgOn) add('warn', 'disabled', '经验层被配置关掉了');

  const worst = alerts.some((a) => a.level === 'warn') ? 'warn' : alerts.length ? 'info' : 'ok';
  return { level: worst, alerts };
}

/** 给人看的一段（控制台/终端共用一套措辞，避免两处说法不一致）。 */
function fmtMs(part) {
  if (!part || !part.n) return '没量（n=0）';
  return `p50 ${part.p50}ms / p95 ${part.p95}ms（n ${part.n}）`;
}

export function formatMetrics(m, h) {
  const p = (v) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
  const lines = [
    `唤醒轮 ${m.inject.rounds} · 注入覆盖率 ${p(m.inject.coverage)} · 平均注入 ${m.inject.avgChars} 字${m.inject.fallback ? ` · 其中兜底 ${m.inject.fallback} 轮` : ''}`,
    ...(m.inject.dedupe && m.inject.dedupe.rows
      ? [`语义去冗余：${m.inject.dedupe.rows} 轮删掉 ${m.inject.dedupe.dropped} 条同族（删/候选 ${m.inject.dedupe.rate}）`]
      : []),
    `复查命中率 ${p(m.usage.conversion)}（repeat ${m.usage.repeat} / bad ${m.usage.bad} / silent ${m.usage.silent}）${m.usage.badLoose ? ` · 另有口水否定 ${m.usage.badLoose} 条不计` : ''}`,
    `主动查询 ${m.proactive.calls} 次（${m.proactive.perHundredRounds}/百轮，命中率 ${p(m.proactive.hitRate)}）`,
    ...(m.proactive.reuse
      ? [`召回后用上 ${m.proactive.reuse.batchesUsed ?? 0}/${m.proactive.reuse.withIds ?? 0} 批（批次 ${p(m.proactive.reuse.batchRate)} · 条目 ${p(m.proactive.reuse.itemRate)} · 空手 ${m.proactive.reuse.empty ?? 0} 次）${reuseUncomputable(m) ? '—— 不可算：recall-use 只在主动查询（via=tool）时记账，本期主动查询 0 次' : ''}`]
      : []),
    `现查提示 ${m.nudge.fired} 次 · 真去查 ${m.nudge.converted} 次（转化 ${p(m.nudge.rate)}）${m.nudge.suppressed ? ` · 另有 ${m.nudge.suppressed} 次场面被节流挡下（共 ${m.nudge.eligible} 次）` : ''}`,
    `语义通道：降级 ${m.semantic.degraded} 次${m.semantic.degradedByTimeout ? `（超时 ${m.semantic.degradedByTimeout}${m.semantic.degradedByError ? ` / 错 ${m.semantic.degradedByError}` : ''}）` : ''} · 向量覆盖 ${p(m.semantic.vectorCoverage)}`,
    // 成本侧（2026-12-12）：延迟与上下文成本是 Zep 的一等指标，没量就别吹"生产可用"。
    ...(m.cost
      ? [`成本：注入侧 ${fmtMs(m.cost.inject)} · 整链 ${fmtMs(m.cost.chain)}${m.cost.chain?.slow3s != null ? `（>3s ${p(m.cost.chain.slow3s)}）` : ''} · 主动查 ${fmtMs(m.cost.tool)} · 每轮注入 ≈${m.cost.tokensPerRound} token${m.cost.tokensBudget ? `（预算 ${m.cost.tokensBudget}）` : ''}`]
      : []),
    // 没传就不印 —— 内核侧调用方不给这段，屏上不该凭空多一行 0。
    ...(m.trust
      ? [`信任复核：待处理 ${m.trust.pending ?? 0} 条 · 降级 ${m.trust.demoted ?? 0} 条（账本 ${m.trust.total ?? 0} 行）`]
      : []),
    ...(m.corroboration
      ? [`来源独立性：单来源却高信任 ${m.corroboration.singleHighTrust}/${m.corroboration.total} 条（${Math.round((m.corroboration.ratio || 0) * 100)}%）${m.corroboration.ratio >= 1 ? '——全部单来源，交叉验证还没有第二个投票人' : ''}`]
      : []),
    `健康：${h.level === 'ok' ? '正常' : h.level}`
  ];
  for (const a of h.alerts) lines.push(`  · [${a.level}] ${a.msg}`);
  return lines.join('\n');
}

export function _paths(stateDir) {
  return {
    inject: path.join(expDir(stateDir), 'inject-stats.jsonl'),
    usage: path.join(expDir(stateDir), 'usage.jsonl'),
    recall: recallLogPath(stateDir)
  };
}