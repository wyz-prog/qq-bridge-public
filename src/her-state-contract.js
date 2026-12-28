/**
 * 她的状态契约 her.state.v1 —— 2026-12-28（第二版：按真实数据修正）
 *
 * 【第一版错在哪，必须记下来】
 * 第一版是照着 /srv/agent-data\her\state.json 的字段写的（doing / mood / plan），
 * 结果写完才发现那份文件 18 小时没被写过——是设计过但没接上写入方的空壳。
 * 而真正在用的状态在 D:/qq-bridge/state/shared-runtime-state.json，3 分钟前刚写，
 * 里面是 activity:"在游乐场写了一张便签"、presence:"PRESENT"、venue、generation。
 * 也就是说：同一件事有两份状态，一份活的、一份死的，我把死的写进了契约。
 *
 * 教训（这条来自 fisharium，他的 validator 591 行也是从真实数据长出来的）：
 * **契约不能凭空设计，要照着正在被写入的那份数据长。**
 *
 * 【这一版怎么处理这件事】
 * 一份契约同时容纳两种形态：
 *   - shared-runtime 形态（活的）：identity / venue / presence / activity / generation /
 *     lastObservedAt / lastActionSucceeded / lastOutage
 *   - her-state 形态（半死）：doing / mood / plan / dayPlan / sleeping / sleepSince
 * 每格给四级状态，照 fisharium 的 live / partial / design_only / unavailable：
 *   - live        ：有值，且 6 小时内更新过
 *   - partial     ：有值，但超过 6 小时（数据是旧的，不是没有）
 *   - design_only ：契约里定义了这个概念，但这份数据里是空的、也从没接上写入方
 *   - unavailable ：这份数据形态里压根没有这个概念
 *
 * 为什么把 design_only 和 unavailable 分开：以前两者都显示成空，于是"她没事"
 * 和"这格没接上"分不开——这正是用户说的"她的一天只是做给我看"。
 *
 * 【与 fisharium 的差异（故意的）】
 *   - 他的白名单遇未知键整份拒收；我们改成警告 + 丢弃该键，因为她的状态文件被
 *     两个写入方交替写过，历史遗留字段一定存在，整份拒收会让生活线当场写不进去。
 *   - 嵌套对象（lastActionSucceeded / lastOutage）只做"是不是对象"的浅校验，
 *     不深校验内部字段：写入方就是我们自己的桥接，深校验会把将来新加的字段挡掉。
 *   - 他 15 个"规范器官"是给鲸鱼面板定制的，不通用；我们保持扁平字段，
 *     怎么分组交给展示层。
 */

export const HER_STATE_SCHEMA = 'her.state.v1';

/** 四级状态。UPDATE 顺序即"数据新鲜度"，展示层按这个决定文案。 */
export const HER_STATE_STATUS = Object.freeze({
  live: 'live',
  partial: 'partial',
  designOnly: 'design_only',
  unavailable: 'unavailable',
});

/** 超过多久算"数据是旧的"（不是没有）。6 小时：比任何一次睡眠都长，比一天短。 */
const STALE_MS = 6 * 3600_000;

/** 字符串字段与硬上限。上限是硬约束：超了就截断并记警告，不让状态无限长。 */
const STRING_FIELDS = {
  identity: 24,        // 她叫什么
  venue: 32,           // 她在哪个场所（qq / group / home …）
  presence: 16,        // PRESENT / AWAY …
  activity: 120,       // 她此刻在做什么（「在游乐场写了一张便签」）
  doing: 120,          // 旧形态：她在做什么
  mood: 60,            // 旧形态：心情
  plan: 200,           // 旧形态：下一步打算
  planFor: 40,
  dayLoggedFor: 10,
  pendingReflectFor: 10,
  lastPresenceReason: 80,   // 「桥接回合在途，不判离开」
  lastEventSource: 32,      // qq-message
};
const MAX_DAY_PLAN_ITEMS = 12;
const MAX_DAY_PLAN_ITEM_CHARS = 80;

/**
 * 真实文件的字段分两层：顶层是 identity/venue/presence/generation/updatedAt，
 * 而 activity / lastOutage / lastActionSucceeded / lastObservedAt 都埋在 fields 里。
 * 第一次改契约时只读了顶层，结果最关键的 activity 读不到——这是"契约要照真实数据长"
 * 的第二次教训。这里把 fields 摊平，顶层优先（同名字段以顶层为准）。
 */
export function flattenState(doc) {
  if (!isPlainObject(doc)) return doc;
  const fields = isPlainObject(doc.fields) ? doc.fields : null;
  if (!fields) return doc;
  const flat = { ...fields };
  for (const [k, v] of Object.entries(doc)) {
    if (k === 'fields') continue;
    flat[k] = v;
  }
  return flat;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function clipString(v, max) {
  if (v == null) return { value: '', clipped: false };
  const s = String(v).replace(/\s+/g, ' ').trim();
  if (s.length <= max) return { value: s, clipped: false };
  return { value: s.slice(0, max), clipped: true };
}

/** ISO 时间串 → 毫秒；认不出就 0（不猜）。 */
function isoToMs(text) {
  if (typeof text !== 'string' || !text) return 0;
  const ms = Date.parse(text);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * 校验并规整一份她的状态。永不抛错：脏数据只记 warning，能用的部分照用。
 * @returns {{ok:boolean, errors:string[], warnings:string[], normalized:object}}
 */
export function validateHerState(doc) {
  const errors = [];
  const warnings = [];
  const normalized = {
    schema: HER_STATE_SCHEMA,
    ts: 0,
    // shared-runtime 形态（活的那份）
    identity: '',
    venue: '',
    presence: '',
    activity: '',
    generation: 0,
    lastActionSucceeded: null,
    lastOutage: null,
    lastPresenceReason: '',
    lastEventSource: '',
    // her-state 形态（半死的那份）
    doing: '',
    mood: '',
    plan: '',
    planFor: '',
    dayPlan: [],
    dayPlanFor: '',
    dayLoggedFor: '',
    pendingReflectFor: '',
    sleeping: false,
    sleepSince: 0,
  };

  if (!isPlainObject(doc)) {
    errors.push('状态不是对象');
    return { ok: false, errors, warnings, normalized };
  }
  // 真实文件是"顶层 + fields"两层，先摊平（见 flattenState 的注释）。
  doc = flattenState(doc);

  // 版本：缺省按 v1 收（历史文件没写 schema）；写了但不是 v1 记警告，仍按 v1 尽力读。
  if (doc.schema != null && doc.schema !== HER_STATE_SCHEMA) {
    warnings.push(`schema 是 ${String(doc.schema)}，按 ${HER_STATE_SCHEMA} 尽力读`);
  }

  // 未知键：软忽略（不整份拒收，见文件头"与 fisharium 的差异"）。
  // updatedAt / lastObservedAt 不是"未知"——它们是时间戳别名，下面单独认。
  const aliases = new Set(['updatedAt', 'lastObservedAt']);
  const allowed = new Set([...Object.keys(normalized)]);
  for (const k of Object.keys(doc)) {
    if (!allowed.has(k) && !aliases.has(k)) warnings.push(`未知字段 ${k} 已忽略`);
  }

  // 时间：取 ts / updatedAt / lastObservedAt 里最新的那个，作为"这份数据多新"的统一判据。
  const candidates = [
    Number(doc.ts),
    Number(doc.updatedAt),
    isoToMs(doc.lastObservedAt),
  ].filter((n) => Number.isFinite(n) && n > 0);
  normalized.ts = candidates.length ? Math.floor(Math.max(...candidates)) : 0;
  if (!normalized.ts && (doc.ts != null || doc.updatedAt != null || doc.lastObservedAt != null)) {
    warnings.push('时间戳认不出，按 0 处理（数据新鲜度未知）');
  }

  for (const [field, max] of Object.entries(STRING_FIELDS)) {
    const { value, clipped } = clipString(doc[field], max);
    normalized[field] = value;
    if (clipped) warnings.push(`${field} 超过 ${max} 字已截断`);
  }

  const gen = Number(doc.generation);
  if (Number.isFinite(gen) && gen >= 0) normalized.generation = Math.floor(gen);
  else if (doc.generation != null) warnings.push('generation 不是非负整数，按 0 处理');

  // 嵌套对象只做浅校验（见文件头第三条差异）。
  for (const key of ['lastActionSucceeded', 'lastOutage']) {
    const v = doc[key];
    if (v == null) continue;
    if (!isPlainObject(v)) {
      warnings.push(`${key} 不是对象，已忽略`);
      continue;
    }
    normalized[key] = v;
  }

  const dayPlanRaw = doc.dayPlan;
  if (dayPlanRaw == null) {
    normalized.dayPlan = [];
  } else if (!Array.isArray(dayPlanRaw)) {
    warnings.push('dayPlan 不是数组，按空处理');
  } else {
    normalized.dayPlan = dayPlanRaw
      .map((item) => clipString(typeof item === 'string' ? item : (item?.text ?? item?.label ?? ''), MAX_DAY_PLAN_ITEM_CHARS).value)
      .filter(Boolean)
      .slice(0, MAX_DAY_PLAN_ITEMS);
    if (dayPlanRaw.length > MAX_DAY_PLAN_ITEMS) warnings.push(`dayPlan 超过 ${MAX_DAY_PLAN_ITEMS} 项已截断`);
  }

  if (doc.sleeping != null && typeof doc.sleeping !== 'boolean') {
    warnings.push('sleeping 不是布尔，按 false 处理');
  }
  normalized.sleeping = doc.sleeping === true;

  const sleepSince = Number(doc.sleepSince);
  // 0 是合法值（"没在睡"），不是脏数据——用真实状态文件跑出来才发现这条：
  // 之前写成 >0 才算有效，结果她的 sleepSince:0 每次都被报一条假警告。
  if (Number.isFinite(sleepSince) && sleepSince >= 0) normalized.sleepSince = Math.floor(sleepSince);
  else if (doc.sleepSince != null) warnings.push('sleepSince 不是有效时间戳，按 0 处理');

  return { ok: errors.length === 0, errors, warnings, normalized };
}

/**
 * 她的状态有几种"形态"，决定一个空字段是"没接上"还是"根本没这个概念"。
 *   runtime  ：shared-runtime 形态（identity/venue/presence/activity/generation）
 *   her      ：her-state 形态（doing/mood/plan/dayPlan/sleeping）
 */
function shapeOf(doc, normalized) {
  // 注意：不能看 normalized.schema——它在规整后永远是 her.state.v1，判断会恒真。
  // 只能看原始文档里到底有没有这个键。
  const hasRuntime = Boolean(normalized.activity || normalized.presence || normalized.venue || normalized.identity);
  const hasHer = Boolean(
    normalized.doing || normalized.mood || normalized.plan || normalized.dayPlan.length
    || doc?.sleeping != null || doc?.doing != null || doc?.mood != null || doc?.plan != null
    || doc?.dayPlan != null || doc?.sleepSince != null,
  );
  if (hasRuntime && !hasHer) return 'runtime';
  if (hasRuntime && hasHer) return 'mixed';
  return 'her';
}

/**
 * 给展示层看的诚实视图：每个格子标 live / partial / design_only / unavailable。
 *
 * 关键：没上报不是"她无事发生"，是"这格没接上"——展示层必须能把这两件事分开，
 * 否则就会出现"她的一天看起来只是做给我看"。
 *
 * @param {object} doc 一份状态（shared-runtime 或 her-state 都行）
 * @param {{now?:number}} [opts]
 */
export function describeHerState(doc, { now = Date.now() } = {}) {
  const flat = flattenState(doc);
  const { normalized, warnings, errors } = validateHerState(flat);
  const shape = shapeOf(flat, normalized);
  const ageMs = normalized.ts > 0 ? Math.max(0, now - normalized.ts) : null;
  const stale = ageMs != null && ageMs > STALE_MS;
  const S = HER_STATE_STATUS;

  /** 有值：新鲜→live，陈旧→partial；没值：由调用方决定是 design_only 还是 unavailable。 */
  const filled = (value) => {
    if (!value) return null;
    if (ageMs == null) return { status: S.live, value, updatedAt: null, ageMs: null };
    return { status: stale ? S.partial : S.live, value, updatedAt: normalized.ts, ageMs };
  };
  const blank = (kind) => ({ status: kind, value: null, updatedAt: null, ageMs: null });

  // runtime 形态的字段：这份数据里没有 activity 这个概念时才算 unavailable。
  const runtimeField = (value) => filled(value) ?? blank(shape === 'her' ? S.unavailable : S.designOnly);
  // her-state 形态的字段：这份数据里是 her/runtime 都可能有，空就给 design_only（设计过、没接上）。
  const herField = (value) => filled(value) ?? blank(shape === 'runtime' ? S.unavailable : S.designOnly);

  const cells = {
    activity: runtimeField(normalized.activity),
    presence: runtimeField(normalized.presence),
    venue: runtimeField(normalized.venue),
    identity: runtimeField(normalized.identity),
    doing: herField(normalized.doing),
    mood: herField(normalized.mood),
    plan: herField(normalized.plan),
    dayPlan: normalized.dayPlan.length
      ? filled(normalized.dayPlan)
      : herField(null),
    sleeping: flat?.sleeping != null
      ? { status: stale ? S.partial : S.live, value: normalized.sleeping, updatedAt: normalized.ts || null, ageMs }
      : blank(shape === 'runtime' ? S.unavailable : S.designOnly),
  };

  return {
    schema: HER_STATE_SCHEMA,
    shape,
    ok: errors.length === 0,
    warnings,
    stale,
    ageMs,
    updatedAt: normalized.ts || null,
    cells,
  };
}

/** 给人看的一句话（控制台/日志用）：挑最重要的两格说清楚。 */
export function herStateLine(doc, opts) {
  const view = describeHerState(doc, opts);
  const S = HER_STATE_STATUS;
  const parts = [];
  const recent = (ageMs) => (ageMs == null ? '时间未知' : ageMs < 60_000 ? '刚刚' : ageMs < 3600_000 ? `${Math.round(ageMs / 60_000)} 分钟前` : `${Math.round(ageMs / 3600_000)} 小时前`);

  const act = view.cells.activity;
  const doing = view.cells.doing;
  const doingOk = doing.status === S.live || doing.status === S.partial;
  if (act.status === S.live || act.status === S.partial) parts.push(`此刻：${act.value}（${recent(act.ageMs)}）`);
  else if (!doingOk) parts.push('这份状态里没有「她在做什么」');
  if (doingOk) parts.push(`在做：${doing.value}`);
  if (doing.status === S.designOnly) parts.push('心情/打算：设计过未接上');
  if (view.stale && view.ageMs != null) parts.push(`⚠️ 数据 ${recent(view.ageMs)}没更新`);
  return parts.join('｜');
}
