// 性情沉淀层（nurture / disposition）：模拟"人的后天影响"。
//
// 和已有层人的区别（这是补的缺口，不是重复造轮子）：
//   L1 策略经验（experience-lib）：场景→做法→效果，记的是"下次怎么办"。
//   L2 动态人格（persona-lib）：【最近的我】流水账，14 天过期，记的是"今晚发生了什么"。
//   情绪（emotion-lib/people）：此刻的心情，来得快去得快。
//   本层：**反复的经历，一小步一小步地把稳定的性情磨偏**——被善待久了更肯软，
//         被冷落久了更竖刺。像人的后天性格，慢、方向明确、攒够证据才显形。
//
// 设计依据（2026-11-21 社区调研）：
//   · BFI-Adapt(arXiv 2608.06485)：生活事件会让 Big Five 特质发生方向性变化，
//     但当前 agent 变化幅度太小、离散度被压缩 3~4 倍 → 所以这里步长小但可累积，还带离散度（第4维）。
//   · Hindsight(Vectorize.io)：观察层把多条事实合并成"信念"，每条带证据计数，新证据做增量修正 →
//     这里每维带 evidence 计数，够 minEvidence 才注入，证据越足越可信。
//   · Linger/AnotherMe(隐式强化)：重复反馈才沉淀成规则，不感兴趣就沉默 →
//     这里重复同事件有递减（dampPerRepeat），低频事件不显形。
//   · 连续性钝化（本项目 11-21 情绪结论）：同类刺激边际递减，避免"三次一模一样"。
//
// 硬边界：
//   · 纯本地计算，零模型调用（用户级"能本地化就本地化"）；只把算好的一句话送进 prompt。
//   · 维度值封顶 [0.08, 0.92]，且极慢回归基线 0.5 —— 不会变成另一个人。
//   · 全局一条（不分人），符合老大"情绪看整体别分开，不然太割裂"。
//   · 被动积累，只有 admin 脚本能重置；她侧没有写入工具，谈不上越权。

import fs from 'node:fs';
import path from 'node:path';

export const DISPOSITION_DEFAULTS = {
  enabled: true,
  step: 0.03,              // 单次基础步长（小步慢磨）
  dampPerRepeat: 0.6,      // 同事件在窗口内重复：1/(1+n*0.6) 递减
  repeatWindowMs: 1800000, // 30 分钟内算"同类连续"
  minEvidence: 2,          // 攒够 2 次才注入；六维后单维事件更稀疏，3 次会让新维几乎不显形
  floor: 0.08,             // 维度下限
  ceil: 0.92,              // 维度上限（不许极端）
  driftThreshold: 0.06,    // |value-0.5| 超过才显形
  halfLifeDays: 60,        // 无新证据时极慢回归 0.5（60 天半衰期）
  injectTopN: 2,           // 每轮最多讲 2 个最偏的维度
  injectMaxChars: 180,
  historyMaxEntries: 400
};

export function resolveDispositionConfig(cfg) {
  const c = cfg?.socialV2?.disposition ?? cfg?.disposition ?? {};
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const positive = (v, d) => (Number(v) > 0 ? Number(v) : d);
  return {
    enabled: c.enabled !== false,
    step: positive(c.step, DISPOSITION_DEFAULTS.step),
    dampPerRepeat: Math.max(0, num(c.dampPerRepeat, DISPOSITION_DEFAULTS.dampPerRepeat)),
    repeatWindowMs: positive(c.repeatWindowMs, DISPOSITION_DEFAULTS.repeatWindowMs),
    minEvidence: Math.max(1, Math.floor(num(c.minEvidence, DISPOSITION_DEFAULTS.minEvidence))),
    floor: Math.min(0.5, Math.max(0, num(c.floor, DISPOSITION_DEFAULTS.floor))),
    ceil: Math.max(0.5, Math.min(1, num(c.ceil, DISPOSITION_DEFAULTS.ceil))),
    driftThreshold: Math.max(0, num(c.driftThreshold, DISPOSITION_DEFAULTS.driftThreshold)),
    halfLifeDays: positive(c.halfLifeDays, DISPOSITION_DEFAULTS.halfLifeDays),
    injectTopN: Math.max(1, Math.floor(num(c.injectTopN, DISPOSITION_DEFAULTS.injectTopN))),
    injectMaxChars: Math.max(80, Math.floor(num(c.injectMaxChars, DISPOSITION_DEFAULTS.injectMaxChars))),
    historyMaxEntries: Math.max(20, Math.floor(num(c.historyMaxEntries, DISPOSITION_DEFAULTS.historyMaxEntries)))
  };
}

// 维度贴合她的真实人设（角色卡：会闹、心软藏不住、被戳穿一秒破功、依赖不黏、吵完递台阶）。
// 2026-11-27 从 4 维扩到 6 维（社区调研：陪伴类普遍 5~6 维，HEXACO 六维；见
//   Turing CETAS《Patterns, Not People》、AgentOS companion 用例）。
// 新增的两维补的是"人"的一半：
//   · sensitivity 对应神经质/情绪性——以前她被骂只会竖刺，不会往心里去；
//   · curiosity 对应开放性——以前只有 mind 的即时好奇，没有长期倾向。
// 仍不抄 Big Five 全套：尽责性在她身上没有信号源（不上班不交作业），加了就是死维度。
export const AXES = Object.freeze({
  tenderness:  { name: '心软', high: '肯撒娇服软、把软话说出口', low: '不太肯先低头了' },
  guard:       { name: '竖刺', high: '先竖起刺、嘴上不饶人',     low: '没那么急着竖刺了' },
  trust:       { name: '信任', high: '肯信、肯等着他说',         low: '没那么肯轻信了' },
  playfulness: { name: '玩心', high: '爱贫嘴斗嘴了',             low: '没那么想闹了' },
  sensitivity: { name: '敏感', high: '越来越往心里去、被冷落会闷', low: '大大咧咧、不太放心上' },
  curiosity:   { name: '好奇', high: '遇到新鲜事就想问想看',     low: '只想待在熟悉的话题里' }
});

// 情绪事件 → 维度方向。只有已存在的事件类型（emotion-lib 的 EMOTION_EVENTS）才进映射，
// 不认识的一律忽略——宁可少沉淀，不要凭空猜。
//
// 2026-11-27 配平：老大问"没让她接触啥不好的，为啥一直往下走"。
// 原因不是她真被欺负，是**负向源有 6 种（attack×2 + abandon×4）、正向源只有 comfort 1 种**，
// 而 abandon（对方忙/先睡/离开）是日常高频，被当成"被抛弃"持续压 trust/tenderness。
// 修法：
//   · abandon 系腰斩——对方去忙不等于不要她了；
//   · chatBoost（日常被接住聊天，此前完全没进映射）给一个小正向，让"好好聊天"也能长；
//   · 自评增量在 appraisalAxisWeights 里同样把冷暖校准成对称。
const EVENT_MAP = Object.freeze({
  // playfulness 随"被接住/被哄"↑、"被呛/被骂"↓——它是玩闹兴致，不是撒娇(tenderness)本身，
  // 所以权重更小且方向独立；六维都要有真实信号源，不能有"永远不动"的死维度。
  attack:             { guard: 1, tenderness: -0.6, trust: -0.4, playfulness: -0.4, sensitivity: 0.8 },
  attack_dirty:       { guard: 1.15, tenderness: -0.7, trust: -0.4, playfulness: -0.5, sensitivity: 0.9 },
  comfort:            { tenderness: 1, guard: -0.7, trust: 0.5, playfulness: 0.5, sensitivity: -0.6, curiosity: 0.05 },
  // 日常被接住：她愿意聊、对方也愿意接，这是正向信号。权重刻意小（0.25）：
  // 它比 comfort 频繁得多，给大了会让她几天就"变得特别甜"，反而不像她。
  chatBoost:          { tenderness: 0.25, guard: -0.15, trust: 0.2, playfulness: 0.2, sensitivity: -0.1, curiosity: 0.1 },
  // 敏感：被"忙/先睡/离开"戳到会往心里去，但比 attack 轻得多（0.2~0.4）
  abandon_cling:      { trust: -0.25, guard: 0.2, tenderness: 0.15, sensitivity: 0.3 },
  abandon_cling_hard: { trust: -0.35, guard: 0.3, tenderness: 0.15, sensitivity: 0.4 },
  abandon_calm:       { trust: -0.15, guard: 0.1, sensitivity: 0.2 },
  abandon_detach:     { trust: -0.15, guard: 0.15, sensitivity: 0.25 }
});

// 2026-11-27 修「性情看着像死的」：chatBoost 是日常底噪，不是「同一个刺激反复打」。
// 原来的 damp 按次数递减，一晚聊 15 轮就把单次增量压到 1/(1+15*0.6)=0.1，
// 15 轮总共只推 0.012，永远够不到 driftThreshold 0.06 —— 面板曲线是一条直线。
// 现在改成「每天最多计 N 次」：聊多聊少都不会暴走，但每一天都真的往前挪一小步。
const DAILY_CAPPED_EVENTS = Object.freeze({ chatBoost: 2 });

function dayKey(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function storePath(stateDir) {
  return path.join(stateDir, 'disposition.json');
}
function historyPath(stateDir) {
  return path.join(stateDir, 'disposition-history.jsonl');
}

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function blankAxis() {
  return { value: 0.5, evidence: 0, lastAt: 0, eventCounts: {} };
}

/** 读状态。任何损坏都退回全基线，绝不throw（沉淀失败不能拖垮消息流）。 */
export function loadDisposition(stateDir, dcfg = DISPOSITION_DEFAULTS) {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(storePath(stateDir), 'utf8'));
  } catch {
    /* 文件不存在/损坏：全基线 */
  }
  const axes = {};
  for (const key of Object.keys(AXES)) {
    const a = raw?.axes?.[key];
    const v = Number(a?.value);
    axes[key] = {
      value: Number.isFinite(v) ? Math.min(dcfg.ceil, Math.max(dcfg.floor, v)) : 0.5,
      evidence: Math.max(0, Math.floor(Number(a?.evidence) || 0)),
      lastAt: Number(a?.lastAt) || 0,
      eventCounts: (a?.eventCounts && typeof a.eventCounts === 'object') ? a.eventCounts : {}
    };
  }
  return { version: 1, updatedAt: Number(raw?.updatedAt) || 0, axes, dailyCounts: (raw?.dailyCounts && typeof raw.dailyCounts === 'object') ? raw.dailyCounts : {} };
}

function appendHistory(stateDir, entry, dcfg) {
  try {
    const file = historyPath(stateDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const max = Math.max(20, Number(dcfg.historyMaxEntries) || 400);
    if (lines.length > max) fs.writeFileSync(file, lines.slice(-max).join('\n') + '\n', 'utf8');
  } catch {
    /* 留痕失败不影响主流程 */
  }
}

function persist(stateDir, st, dcfg, hist = {}) {
  st.updatedAt = Date.now();
  atomicWrite(storePath(stateDir), JSON.stringify(st, null, 2) + '\n');
  appendHistory(stateDir, { at: st.updatedAt, ...hist, axes: Object.fromEntries(
    Object.entries(st.axes).map(([k, a]) => [k, { value: Number(a.value.toFixed(3)), evidence: a.evidence }])
  ) }, dcfg);
}

function driftTowardBaseline(axis, now, dcfg) {
  if (!axis.lastAt) return 0;
  const dtDays = Math.max(0, now - axis.lastAt) / 86400000;
  if (dtDays <= 0) return 0;
  const keep = Math.pow(0.5, dtDays / dcfg.halfLifeDays);
  const before = axis.value;
  axis.value = 0.5 + (axis.value - 0.5) * keep;
  if (Math.abs(axis.value - 0.5) < 0.001) axis.value = 0.5;
  return Math.abs(axis.value - before);
}

/**
 * 情绪自评增量 → 性情四轴的推力（2026-11-27）。
 * 词表事件是离散类型，EVENT_MAP 一张表就够；自评是连续 12 维增量，
 * 这里按「暖 / 刺 / 玩」三组把幅度折成方向，与情绪层同向。
 * 返回空对象表示这次自评不足以改性情（不会写盘）。
 */
function appraisalAxisWeights(delta = {}) {
  const g = (k) => Number(delta?.[k]) || 0;
  const warm = g('affection') + g('joy') + g('content') + g('shyness') * 0.5 + g('playfulness') * 0.3;
  const harsh = g('anger') + g('irritated') + g('sadness') * 0.5 + g('disappointed') * 0.5 + g('lonely') * 0.3;
  const playful = g('playfulness') + g('joy') * 0.3;
  // 敏感：难过/孤独/不安/失落往心里去；被哄就消。好奇：有兴致时想探索，累/不安时收回来。
  const hurt = g('sadness') + g('lonely') + g('anxiety') + g('disappointed') * 0.5;
  const eager = g('joy') + g('playfulness') + g('content') * 0.3;
  const out = {};
  const add = (axis, v) => {
    if (Math.abs(v) < 0.05) return;
    out[axis] = (out[axis] || 0) + v;
  };
  // 2026-11-27 校准：原系数是 warm/20 vs harsh/25、trust 两侧都 /25——
  // 但日常里 sad/lonely/irritated 比 affection/joy 出现得多，等权就等于慢性下压。
  // 现在正向略放大、负向略收，两端在"正常的一天"里大致打平。
  add('tenderness', warm / 15 - harsh / 30);
  add('guard', harsh / 25 - warm / 25);
  add('trust', warm / 20 - harsh / 30);
  add('playfulness', playful / 16 - harsh / 48);
  add('sensitivity', hurt / 20 - warm / 30);
  add('curiosity', eager / 25 - (g('fatigue') + g('anxiety') * 0.5) / 30);
  for (const k of Object.keys(out)) out[k] = Math.max(-1.15, Math.min(1.15, out[k]));
  return out;
}

/**
 * 把本次入站情绪事件沉淀进性情。自动积累，无模型调用。
 * @param applied Array<{type:string, strength?:number, label?:string, delta?:object}>
 */
export function applyEmotionEvents(stateDir, applied, { dcfg = DISPOSITION_DEFAULTS, at = Date.now() } = {}) {
  if (dcfg.enabled === false) {
    return { ok: true, changed: false, touched: [] };
  }
  const st = loadDisposition(stateDir, dcfg);
  // 先对所有维度做时间回归（只有真过了一段时间才动）——即使本次没有新事件也要回归，
  // 否则"放着不管"永远不会慢慢淡，只能靠新事件顺带触发，语义就错了。
  let changed = false;
  for (const a of Object.values(st.axes)) {
    if (driftTowardBaseline(a, at, dcfg) > 0) changed = true;
  }
  const events = Array.isArray(applied) ? applied : [];
  if (!events.length) {
    if (changed) persist(stateDir, st, dcfg, { action: 'drift' });
    return { ok: true, changed, touched: [] };
  }

  const touched = [];
  for (const ev of events) {
    const type = String(ev?.type || '');
    // 自评事件没有离散类型，用增量现算四轴方向；算空就跳过（不凭空沉淀）。
    const map = EVENT_MAP[type] || (type === 'appraisal' ? appraisalAxisWeights(ev?.delta) : null);
    if (!map || !Object.keys(map).length) continue;
    const strength = Math.min(1.5, Math.max(0.5, Number(ev?.strength) || 1));
    // 日限额事件（日常底噪，如 chatBoost）：同一天最多计 N 次，且不吃 repeat damp。
    // 高频日常若按「同一刺激连续递减」处理，会越聊越推不动；按天限额才像「日子一天天过」。
    const cap = DAILY_CAPPED_EVENTS[type];
    if (cap) {
      const dk = dayKey(at);
      const seen = st.dailyCounts || (st.dailyCounts = {});
      const cur = seen[type] && seen[type].day === dk ? (Number(seen[type].n) || 0) : 0;
      if (cur >= cap) continue;
      seen[type] = { day: dk, n: cur + 1 };
    }
    // 同事件在窗口内重复 → 递减（连续被骂三次，第三次影响小得多）
    let any = false;
    for (const [key, dir] of Object.entries(map)) {
      const axis = st.axes[key];
      if (!axis) continue;
      const ec = axis.eventCounts || (axis.eventCounts = {});
      const prev = Number(ec[ev.type]) || 0;
      // 日限额事件不参与递减：它已经在「每天 N 次」这一层限过了。
      const recent = !cap && at - prev <= dcfg.repeatWindowMs;
      // 关键：只有"上次同类型就在窗口内"才算重复。prev 是上次该事件的时间戳。
      const repeatN = recent ? (Number(ec[`${ev.type}:n`]) || 0) : 0;
      const damp = 1 / (1 + repeatN * dcfg.dampPerRepeat);
      const delta = dcfg.step * dir * strength * damp;
      axis.value = Math.min(dcfg.ceil, Math.max(dcfg.floor, axis.value + delta));
      axis.evidence += 1;
      axis.lastAt = at;
      ec[ev.type] = at;
      ec[`${ev.type}:n`] = repeatN + 1;
      any = true;
      touched.push({ axis: key, type: ev.type, delta: Number(delta.toFixed(4)), value: Number(axis.value.toFixed(3)) });
    }
    if (any) changed = true;
  }
  if (changed) persist(stateDir, st, dcfg, { action: 'emotion', applied: events.map((e) => e?.type).filter(Boolean), touched });
  return { ok: true, changed, touched };
}

/**
 * 注入文本：取偏离基线最大的 1~2 个维度，第一人称短句，加法不替换。
 * 证据不够或没偏离就整段为空（零 token）。
 */
export function buildDispositionLine(stateDir, dcfg = DISPOSITION_DEFAULTS, now = Date.now()) {
  if (dcfg.enabled === false) return '';
  const st = loadDisposition(stateDir, dcfg);
  const ranked = Object.entries(st.axes)
    .map(([key, a]) => ({ key, a, dev: Math.abs(a.value - 0.5), value: a.value }))
    .filter((x) => x.a.evidence >= dcfg.minEvidence && x.dev >= dcfg.driftThreshold)
    .sort((x, y) => y.dev - x.dev)
    .slice(0, dcfg.injectTopN);
  if (!ranked.length) return '';
  const parts = ranked.map(({ key, value }) => {
    const def = AXES[key];
    return value >= 0.5 ? def.high : def.low;
  });
  const text = `【这些天慢慢攒下的性子】你待人的感觉有点变了：${parts.join('；')}。（这是一天天的经历攒出来的，不是谁的命令，顺着你自己的感觉来。）`;
  return text.slice(0, dcfg.injectMaxChars) + '\n\n';
}

/** 管理员读视图（脚本用）。 */
export function describeDisposition(stateDir, dcfg = DISPOSITION_DEFAULTS) {
  const st = loadDisposition(stateDir, dcfg);
  const axes = {};
  for (const [key, a] of Object.entries(st.axes)) {
    axes[key] = {
      value: Number(a.value.toFixed(3)),
      deviation: Number((a.value - 0.5).toFixed(3)),
      evidence: a.evidence,
      lastAt: a.lastAt,
      visible: a.evidence >= dcfg.minEvidence && Math.abs(a.value - 0.5) >= dcfg.driftThreshold
    };
  }
  return { updatedAt: st.updatedAt, axes, line: buildDispositionLine(stateDir, dcfg) };
}

/** 管理员重置某个维度到基线（留痕）。 */
export function resetDisposition(stateDir, keys, { dcfg = DISPOSITION_DEFAULTS, note = '', at = Date.now() } = {}) {
  const st = loadDisposition(stateDir, dcfg);
  const targets = Array.isArray(keys) && keys.length ? keys.filter((k) => AXES[k]) : Object.keys(AXES);
  if (!targets.length) return { ok: false, error: '没有合法的维度名。' };
  for (const k of targets) st.axes[k] = blankAxis();
  persist(stateDir, st, dcfg, { action: 'reset', keys: targets, note: String(note || '').slice(0, 200), at });
  return { ok: true, reset: targets };
}

/**
 * 生长轨迹（2026-11-27，控制台用）：把 history 里的四轴快照抽成一条曲线。
 *
 * 只取"真的动了"的记录：history 里大量 action=emotion 但 touched 为空的条目
 * （比如 chatBoost 没碰到四轴）不代表性格变化，画进去只会是一条噪声直线。
 * 抽样到 maxPoints，保证控制台一次拉取不背回 400 条。
 *
 * @returns {{ points: Array<{at:number, values:object}>, axes: object, changed: number }}
 */
export function buildDispositionGrowth(stateDir, dcfg = DISPOSITION_DEFAULTS, { maxPoints = 60 } = {}) {
  let rows = [];
  try {
    rows = fs.readFileSync(historyPath(stateDir), 'utf8')
      .split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch {
    rows = [];
  }
  // 只取"真的动了"的记录：history 里大量 action=emotion 但四轴快照与上一条完全一致
  // （比如 chatBoost 没碰到四轴），那不是性格变化，画进去只会是一条噪声直线。
  // 用相邻快照差分而不是看 touched：drift（时间回归）也算变化，且不受单条记录字段差异影响。
  const real = [];
  let prev = null;
  for (const r of rows) {
    if (!r || !r.axes) continue;
    if (r.action === 'reset' || !prev) { real.push(r); prev = r; continue; }
    let diff = 0;
    for (const k of Object.keys(r.axes)) {
      diff = Math.max(diff, Math.abs((Number(r.axes[k]?.value) || 0.5) - (Number(prev.axes[k]?.value) || 0.5)));
    }
    if (diff >= 0.002) { real.push(r); prev = r; }
  }
  const limit = Math.max(2, Math.min(400, Number(maxPoints) || 60));
  const step = real.length > limit ? real.length / limit : 1;
  const picked = [];
  for (let i = 0; i < real.length; i += Math.max(1, Math.floor(step))) picked.push(real[i]);
  if (real.length && picked[picked.length - 1] !== real[real.length - 1]) picked.push(real[real.length - 1]);
  const points = picked.map((r) => ({
    at: Number(r.at) || 0,
    action: r.action || '',
    values: Object.fromEntries(Object.entries(r.axes || {}).map(([k, a]) => [k, Number(a?.value) || 0.5]))
  }));
  return {
    points,
    axes: Object.fromEntries(Object.entries(AXES).map(([k, v]) => [k, v])),
    changed: real.length
  };
}
