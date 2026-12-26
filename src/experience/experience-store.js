// 经验库 · 存取原语（2026-12-11 拆出）
//
// 路径、锁、记录规整、读、写前合并、history、归档、gc 账本。
// 这里只做"把东西安全地落到磁盘上"，不判业务。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteText as atomicWrite } from '../shared-utils.js';
import { EXPERIENCE_DEFAULTS } from './experience-core.js';

export function storePath(stateDir) {
  return path.join(stateDir, 'experience', 'policy.json');
}
export function historyPath(stateDir) {
  return path.join(stateDir, 'experience', 'history.jsonl');
}
// 她自己调过的容量写这里，不改 config.json（config 是管理员的地盘，也避免并发写盘）。
export function capacityPath(stateDir) {
  return path.join(stateDir, 'experience', 'capacity.json');
}
export function statsPath(stateDir) {
  return path.join(stateDir, 'experience', 'inject-stats.jsonl');
}
export function storeLockPath(stateDir) {
  return path.join(stateDir, 'experience', '.policy.lock');
}

// ── 跨进程写保护（2026-12-11，多 agent 一致性）─────────────────────────────
// 病因：经验库是"整文件读 → 改 → 整文件写回"。两个 agent（或两个 node 进程）
// 同时落一条，后写的用自己那份快照覆盖前者，先写的那条凭空消失，history 里也
// 看不出少过。这不是"偶发"，是结构性的。
// 治法两层：
//   1) 互斥：写前抢 lockfile（O_EXCL），拿不到就短等重试，超时按陈旧锁抢占；
//   2) 兜底合并：抢到锁后把磁盘上的那份再读一遍，只把"磁盘有、我这份没有"的
//      条目并回来（按 id）。这样即使上一层的读发生在别人写之前，也不会丢别人的新增。
// 只并"新增"不并"删除"：判据是 createdAt > 我这份快照的 updatedAt，所以我在这次
// 改里淘汰/删掉的旧条目一定不会被复活。
export function sleepMs(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* 忙等兜底 */ }
  }
}

export function acquireStoreLock(stateDir, { waitMs = 3000, staleMs = 10000 } = {}) {
  const file = storeLockPath(stateDir);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* 目录在就行 */ }
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      fs.closeSync(fd);
      return { ok: true, file };
    } catch (e) {
      if (e?.code !== 'EEXIST') return { ok: false, file, error: e?.message ?? String(e) };
      let stale = false;
      try { stale = Date.now() - fs.statSync(file).mtimeMs > staleMs; } catch { stale = false; }
      if (stale) { try { fs.unlinkSync(file); } catch { /* 被人先删了 */ } continue; }
      if (Date.now() >= deadline) return { ok: false, file, error: '锁等待超时' };
      // 退避加抖动：固定 20ms 会让 8 个进程排成整齐的队列反复撞同一时刻（活锁）。
      sleepMs(10 + Math.floor(Math.random() * 40));
    }
  }
}

export function releaseStoreLock(lock) {
  if (!lock?.ok) return;
  try { fs.unlinkSync(lock.file); } catch { /* 已释放 */ }
}

// ── 三层：observe（只记，不注入）/ candidate（软注入"倾向"）/ strategy（逐字给做法）──
// 旧库没有 layer 字段，一律按 strategy 读（D1 的"零迁移"）：老条目不因为升级被当成草稿，
// 也不会因为缺字段被过滤掉——缺字段 = 已经验证过的老经验。
export const EXPERIENCE_LAYERS = ['observe', 'candidate', 'strategy'];
export function normalizeLayer(item) {
  const l = String(item?.layer || '').trim();
  return EXPERIENCE_LAYERS.includes(l) ? l : 'strategy';
}

// ── 来源与信任（2026-12-11）：防投毒 ────────────────────────────────
// 社区口径（Zylos 2026-05）：任何读外部内容又写持久记忆的 agent 都有投毒面，
// 先做 provenance 标注与信任分级，再谈召回质量。
// trust 只影响两件事：① 排序降权 ② <0.4 的来源不得进 strategy/candidate，只能进 observe。
export const SOURCE_KINDS = ['self', 'user', 'chat', 'file', 'web', 'unknown'];
export const SOURCE_TRUST_DEFAULT = Object.freeze({
  self: 0.9,   // 自己复盘出来的
  user: 0.85,  // 管理员当面说的
  chat: 0.6,   // 群聊/私聊里别人说的
  file: 0.5,   // 本地文档读来的
  web: 0.3,    // 网页/外部资料
  unknown: 0.5
});

/**
 * 规整来源。没传就返回 unknown（trust 0.5），**老条目行为不变**。
 * @returns {{kind:string, ref:string, trust:number}}
 */
export function normalizeSource(input) {
  if (!input || typeof input !== 'object') {
    return { kind: 'unknown', ref: '', trust: SOURCE_TRUST_DEFAULT.unknown };
  }
  const kind = SOURCE_KINDS.includes(String(input.kind || '').trim()) ? String(input.kind).trim() : 'unknown';
  const ref = typeof input.ref === 'string' ? input.ref.trim().slice(0, 200) : '';
  const t = Number(input.trust);
  const trust = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : SOURCE_TRUST_DEFAULT[kind];
  return { kind, ref, trust };
}

// 作用域（2026-12-11，多 agent 读侧）：写侧已经不会互相覆盖了，但召回还是"一个大池子"，
// DSH 群的聊天经验会被 WorkBuddy 的代码上下文召回。scope 就是给条目挂一个可见范围：
//   global（默认）  谁都能召回——老条目没这字段，读时一律当 global，零迁移；
//   channel:qq     只在指定通道召回；
//   agent:dsh      只给指定 agent。
// 判据：调用方不传 scope 时**不过滤**（保持旧行为），传了才只放行 global + 同名 scope。
export const SCOPE_GLOBAL = 'global';

export function normalizeScope(input) {
  const s = typeof input === 'string' ? input.trim().slice(0, 40) : '';
  return s || SCOPE_GLOBAL;
}

// 来源会话（2026-12-14 深夜，origin）：scope 是"谁有资格看见"，origin 是"这条是哪个会话里发生的"。
// 先只做计量、不做限制——实测 226 条全是 global，写入侧一条 scope 都没带，闸门等于空转；
// 但直接按会话收紧 scope 会把通用策略切碎（群里学的话术多半在别处也能用）。
// 所以 origin 只存 kind + 会话键的哈希短码：能统计"群里/私聊各写了多少"、能分辨"同源与否"，
// 不落原始群号/QQ 号。
export function normalizeOrigin(input) {
  const s = typeof input === 'string' ? input.trim() : '';
  if (!s) return null;
  const kind = /^(?:group|g)[:_-]?\d/i.test(s) ? 'group'
    : /^(?:private|friend|user|u)[:_-]?\d/i.test(s) ? 'user' : 'channel';
  return { kind, ref: crypto.createHash('sha1').update(s).digest('hex').slice(0, 8) };
}

export function scopeAllows(itemScope, callerScope) {
  const it = normalizeScope(itemScope);
  if (it === SCOPE_GLOBAL) return true;
  if (!callerScope) return true; // 调用方没声明身份 → 不过滤，保持向后兼容
  const c = normalizeScope(callerScope);
  if (it === c) return true;
  // 层级（2026-12-12，N5）：`#` 之后是更细的身份，如 channel:qq#group:123 / channel:qq#user:456。
  //   上级条目（channel:qq）→ 下级调用者可见（群里的通用经验，群里的人都该拿到）；
  //   下级条目（channel:qq#group:123）→ 上级调用者**不可见**（某群的事不外溢到整个通道）。
  // 只做前缀包含，不引入通配符：多一点表达力就多一种"说不清谁该看见"的可能。
  return c.startsWith(it + '#');
}

// 召回作用域审计（2026-12-12，N9）：光有闸不够——出事时要能回答"谁在什么时候被挡了什么"。
// 一行一次召回，只记 scope / 放行数 / 被挡数 / 被挡 id（最多 5 个），不记查询正文（隐私）。
// 体积护栏：>2MB 轮转成 .1，只留一代——这正是第 8 条提醒过的坑，自己别再踩。
export function recordScopeAudit(stateDir, payload) {
  try {
    const f = path.join(stateDir, 'recall-scope-audit.jsonl');
    try { if (fs.statSync(f).size > 2 * 1024 * 1024) fs.renameSync(f, `${f}.1`); } catch { /* 首次没有这个文件 */ }
    fs.appendFileSync(f, `${JSON.stringify({ ts: new Date().toISOString(), ...payload })}\n`);
  } catch { /* 观测失败不挡召回 */ }
}

export function normalizeItem(it) {
  if (!it || typeof it !== 'object') return it;
  return {
    ...it,
    layer: normalizeLayer(it),
    when: typeof it.when === 'string' ? it.when : '',
    conf: Number.isFinite(Number(it.conf)) ? Number(it.conf) : 0.5,
    noInject: it.noInject === true,
    // 双时态（2026-12-12）：三个时间点，缺就是缺（null），不要补 0——
    // 0 会被当成"1970 年就生效"，历史查询会凭空多出一堆老条目。
    validAt: Number(it.validAt) > 0 ? Number(it.validAt) : null,
    invalidAt: Number(it.invalidAt) > 0 ? Number(it.invalidAt) : null,
    expiredAt: Number(it.expiredAt) > 0 ? Number(it.expiredAt) : null,
    // 老条目没有 source：读出来补 unknown，不因缺字段被过滤。
    source: normalizeSource(it.source)
  };
}

/**
 * 双时态的核心判据（2026-12-12）：这条经验在 at 这个时刻是否「算数」。
 *
 * 三个时间点各管一段：
 *   validAt   事实开始生效（缺省＝createdAt；补录旧事时可以早于 createdAt）
 *   invalidAt 被后来更可信的证据推翻（墓碑，2026-12-12 早先已有）
 *   expiredAt 记录本身过期（数据层，例如归档/主动作废，不代表事实错）
 *
 * 「算数」= validAt ≤ at 且 at 早于 invalidAt / expiredAt 中更早的那个。
 * 传 at 就得到"那一刻的库"，不传就是"现在"——这才叫时间旅行，而不是只有一条墓碑。
 * 只判时间，不判 layer/scope/noInject：那几条各有各的入口，混进来会让判据说不清。
 */
export function liveAt(item, at = Date.now()) {
  if (!item) return false;
  const start = Number(item.validAt) > 0
    ? Number(item.validAt)
    : Number(item.createdAt) > 0 ? Number(item.createdAt) : 0;
  // 连 createdAt 都没有的对象不是"从 1970 年就算数"，是"不知道它算什么"——不猜。
  if (!start) return false;
  const ends = [item.invalidAt, item.expiredAt]
    .map((v) => Number(v) || 0)
    .filter((v) => v > 0);
  const end = ends.length ? Math.min(...ends) : Infinity;
  return at >= start && at < end;
}

export function loadExperiences(stateDir, ecfg = EXPERIENCE_DEFAULTS) {
  const file = storePath(stateDir);
  // readIds 是"我这份快照当时读到过哪些 id"，不可枚举（不进 JSON、不影响比较）。
  // 写前合并要靠它区分两件看起来一样的事：别人在我读完之后新写的（要并回来）、
  // 我这次主动删/淘汰的（不许复活）。时间戳判不出来——条目是先造对象后读盘的，
  // createdAt 可能比快照的 updatedAt 还早（2026-12-11 实测漏一条的根因）。
  const stash = (store) => {
    Object.defineProperty(store, 'readIds', { value: new Set(store.items.map((i) => i.id)), enumerable: false });
    return store;
  };
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const items = Array.isArray(d?.items) ? d.items.map(normalizeItem) : [];
    return stash({ version: 1, updatedAt: Number(d?.updatedAt) || 0, items });
  } catch {
    return stash({ version: 1, updatedAt: 0, items: [] });
  }
}

/**
 * 读原始条目时给她看的版本（2026-11-21）。
 * 为什么需要：条目里存的是「她写的时候怎么想的」，措辞是按当时的复盘视角写的，
 * 直接注入等于让她**每轮重读一遍自己的决定**——「不演不哭」「顶一句就收」这类祈使句
 * 读多了会变成自我指令，把"这次要不要有情绪"也一起管掉。
 * 所以注入侧只挑事实（场景 / 做法 / 结果 / 原话），并把手法性的祈使句换成中性陈述；
 * 存储侧一个字不动（审计、控制台看到的都是她原话）。
 * 是否照办仍然由她自己判断——原话后面紧跟「不是命令」那句，不是空话。
 */
export function loadCapacity(stateDir) {
  try {
    const d = JSON.parse(fs.readFileSync(capacityPath(stateDir), 'utf8'));
    const n = Number(d?.maxItems);
    return {
      maxItems: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0,
      updatedAt: Number(d?.updatedAt) || 0,
      note: String(d?.note || '')
    };
  } catch {
    return { maxItems: 0, updatedAt: 0, note: '' };
  }
}

export function clampCapacity(target, ecfg) {
  const hardCap = Math.max(1, Number(ecfg?.maxItemsHardCap) || EXPERIENCE_DEFAULTS.maxItemsHardCap);
  const floor = Math.max(1, Number(ecfg?.minItemsFloor) || EXPERIENCE_DEFAULTS.minItemsFloor);
  const want = Math.floor(Number(target));
  const n = Math.min(hardCap, Math.max(floor, want));
  return { n, hardCap, floor, clamped: Number.isFinite(want) && n !== want };
}

/** 当前生效的条数上限：她调过就用她的（夹在 [floor, hardCap]），没调过就照 config 用。 */
export function effectiveMaxItems(stateDir, ecfg = EXPERIENCE_DEFAULTS) {
  const c = loadCapacity(stateDir);
  const base = Math.floor(Number(ecfg?.maxItems) || EXPERIENCE_DEFAULTS.maxItems);
  const hardCap = Math.max(1, Number(ecfg?.maxItemsHardCap) || EXPERIENCE_DEFAULTS.maxItemsHardCap);
  // 没调过：管理员配多少就是多少（天花板仍然拦着，防止 config 写飞）。
  if (!(c.maxItems > 0)) return Math.max(1, Math.min(hardCap, base));
  return clampCapacity(c.maxItems, ecfg).n;
}

/**
 * 她自己调存储容量。
 * 只动 maxItems，不碰注入预算——她想记更多条可以，想每轮塞更多字不行。
 */
export function setCapacity(stateDir, target, { ecfg = EXPERIENCE_DEFAULTS, at = Date.now(), note = '' } = {}) {
  if (ecfg.enabled === false) return { ok: false, error: '策略经验层现在是关着的。' };
  if (!Number.isFinite(Number(target))) return { ok: false, error: '容量得给个数字。' };
  const { n, hardCap, floor, clamped } = clampCapacity(target, ecfg);
  try {
    atomicWrite(capacityPath(stateDir), JSON.stringify({
      maxItems: n,
      updatedAt: at,
      note: norm(note, 200)
    }, null, 2) + '\n');
    appendHistory(stateDir, { at, action: 'capacity', maxItems: n, requested: Math.floor(Number(target)), note: norm(note, 200) }, ecfg);
    const store = loadExperiences(stateDir, ecfg);
    return { ok: true, maxItems: n, hardCap, floor, clamped, itemCount: store.items.length };
  } catch (error) {
    return { ok: false, error: `改容量失败：${error?.message ?? error}` };
  }
}

// ── 注入观测：每轮记一条，出问题的（顶到预算）能被翻出来 ──────────
export function recordInjectStat(stateDir, entry = {}, { keep = 500 } = {}) {
  const file = statsPath(stateDir);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const max = Math.max(50, Number(keep) || 500);
    if (lines.length > max) fs.writeFileSync(file, lines.slice(-max).join('\n') + '\n', 'utf8');
  } catch {
    /* 观测失败不影响提示词 */
  }
}

export function readInjectStats(stateDir, { limit = 50 } = {}) {
  try {
    const lines = fs.readFileSync(statsPath(stateDir), 'utf8').split('\n').filter(Boolean);
    const rows = lines
      .slice(-Math.max(1, Number(limit) || 50))
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
    const n = rows.length;
    const sum = (f) => rows.reduce((a, r) => a + (Number(r?.[f]) || 0), 0);
    const peak = (f) => rows.reduce((a, r) => Math.max(a, Number(r?.[f]) || 0), 0);
    return {
      count: n,
      avgExpChars: n ? Math.round(sum('expChars') / n) : 0,
      peakExpChars: peak('expChars'),
      avgMemChars: n ? Math.round(sum('memChars') / n) : 0,
      peakMemChars: peak('memChars'),
      avgTotalChars: n ? Math.round(sum('totalChars') / n) : 0,
      peakTotalChars: peak('totalChars'),
      budget: peak('budget'),
      overBudget: rows.filter((r) => r?.overBudget).length,
      squeezed: rows.filter((r) => r?.squeezed).length,
      // 自省提示出现次数（2026-10-30）：用来确认"提醒"真的发出来了，而不是被冷却永远挡住。
      nudge: rows.filter((r) => r?.nudge === true).length,
      rows
    };
  } catch {
    return {
      count: 0, avgExpChars: 0, peakExpChars: 0, avgMemChars: 0, peakMemChars: 0,
      avgTotalChars: 0, peakTotalChars: 0, budget: 0, overBudget: 0, squeezed: 0, nudge: 0, rows: []
    };
  }
}

export function appendHistory(stateDir, entry, ecfg) {
  const file = historyPath(stateDir);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = JSON.stringify(entry);
    fs.appendFileSync(file, line + '\n', 'utf8');
    // 历史太长就压掉最老的（保留最近 N 条）
    try {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      const max = Number(ecfg?.historyMaxEntries) || EXPERIENCE_DEFAULTS.historyMaxEntries;
      if (lines.length > max) {
        fs.writeFileSync(file, lines.slice(-max).join('\n') + '\n', 'utf8');
      }
    } catch {
      /* 压缩失败不影响主流程 */
    }
  } catch {
    /* 审计失败不阻断——经验本身已经落盘 */
  }
}

// ── 中文友好的轻量相似度 ────────────────────────────────────
// 不引分词器：用「字 bigram 集合」算重叠，中文短句上效果接近关键词匹配，
// 且不受分词词典影响（群里的黑话、错字、缩写都能对上）。
export function norm(s, max) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 合并/去重时保留信息量更大的证据：取更长的，不盲目用新条覆盖旧条。 */
export function pickLongerEvidence(cur, incoming) {
  const a = typeof cur === 'string' ? cur : '';
  const b = typeof incoming === 'string' ? incoming : '';
  return b.length > a.length ? b : a;
}

export function mergeTags(a = [], b = []) {
  const set = new Set(
    [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]
      .map((t) => String(t).trim()).filter(Boolean)
  );
  return [...set].slice(0, 6);
}

/**
 * 记一条经验。
 * @param {{scene:string, action:string, outcome?:'good'|'bad'|'neutral', evidence?:string, tags?:string[], note?:string}} input
 */
export function persist(stateDir, store, ecfg, hist = {}) {
  const lock = acquireStoreLock(stateDir);
  try {
    // 兜底合并：只把"别人在我读完之后新写的条目"按 id 并回来。
    // 判据优先用 readIds（我读盘时见过的 id 集合）：不在 mine、也不在 readIds 的 = 别人后写的；
    // 在 readIds 里但我这次删掉了的 = 我主动淘汰的，不复活。
    // 合并**与锁无关**：锁超时是 fail-open 照写，那一笔如果不合并，就是整段覆盖别人的新增
    //（2026-12-11 CI 偶发丢 1 条的第二个来源）。
    const baseUpdatedAt = Number(store.updatedAt) || 0;
    const readIds = store.readIds instanceof Set ? store.readIds : null;
    let mergedFromDisk = 0;
    const mergeFrom = (diskItems) => {
      if (!Array.isArray(diskItems)) return 0;
      const mine = new Set(store.items.map((i) => i.id));
      const extra = diskItems.filter((i) => {
        if (!i || !i.id || mine.has(i.id)) return false;
        if (readIds) return !readIds.has(i.id); // 快照口径：读的时候没有 = 别人后写的
        return (Number(i.createdAt) || 0) > baseUpdatedAt; // 没有快照的旧调用方退回时间戳口径
      });
      if (extra.length) store.items.push(...extra);
      return extra.length;
    };
    try {
      mergedFromDisk += mergeFrom(JSON.parse(fs.readFileSync(storePath(stateDir), 'utf8'))?.items);
    } catch { /* 文件不存在/半截：按我这份写 */ }

    // 读回校验 + 重放（无锁也可能并行）：锁超时 fail-open 时两个进程都拿到锁之外的机会，
    // A 读完盘、B 也读完盘、A 先写、B 后写 —— B 那笔合并发生在 A 写之前，于是 A 的条目被覆盖。
    // 兜法：写完立刻读回来，只要"我这份里的 id 有缺"就说明被盖了，把盘上的并进来再写一遍。
    // 每次重放都会带上对手那笔，所以最多 3 次必然收敛。
    let replayed = 0;
    for (let pass = 0; pass < 4; pass += 1) {
      store.updatedAt = Date.now();
      atomicWrite(storePath(stateDir), JSON.stringify(store, null, 2) + '\n');
      let disk = null;
      try { disk = JSON.parse(fs.readFileSync(storePath(stateDir), 'utf8')); } catch { break; }
      const onDisk = new Set((Array.isArray(disk?.items) ? disk.items : []).map((i) => i?.id));
      const lost = store.items.some((i) => !onDisk.has(i.id));
      if (!lost) break;
      replayed += 1;
      mergedFromDisk += mergeFrom(disk?.items);
    }
    appendHistory(stateDir, {
      at: store.updatedAt,
      ...hist,
      ...(mergedFromDisk ? { mergedFromDisk } : {}),
      ...(replayed ? { replayed } : {}),
      ...(lock.ok ? {} : { lockTimeout: true }),
      total: store.items.length,
      ids: store.items.map((i) => i.id)
    }, ecfg);
    return { ok: true, total: store.items.length, ...(mergedFromDisk ? { mergedFromDisk } : {}), ...(replayed ? { replayed } : {}) };
  } catch (error) {
    return { ok: false, error: `保存失败：${error?.message ?? error}` };
  } finally {
    releaseStoreLock(lock);
  }
}

/**
 * 每轮唤醒调一次：维护权重。
 *
 * D7（2026-12-06）：权重改由**使用信号**决定，去掉匀速衰减。
 * 旧口径（每条每轮 -0.02）实测把所有权重压到地板：18 条经验里 12 条 weight<0.31，
 * 不是"用得少"，是"没人有机会用"。现在：
 *   · 有回流记录的条目 → 权重 = 0.5 + repeat×0.15 − bad×0.2（纯本地，零模型调用）；
 *   · 有命中但没结算的 → 命中时小幅回升（旧行为保留）；
 *   · 两者都没有 → 不动（decayPerWake=0）；想看旧行为把 decayPerWake 调回 >0 即可。
 * 低于地板的进 archive.jsonl（不是硬删），质量差也不会凭空消失。
 */
export function archivePath(stateDir) {
  return path.join(stateDir, 'experience', 'archive.jsonl');
}
export function gcNotesPath(stateDir) {
  return path.join(stateDir, 'experience', 'gc-notes.jsonl');
}
export function proposalsPath(stateDir) {
  return path.join(stateDir, 'experience', 'proposals.json');
}

// ── 精炼/回滚域已搬到 experience-refine.js（工厂注入，避开反向依赖）；__refine 缓存留在门面 ──
// 分片目录：archive/archive-YYYY-MM.jsonl。超过 historyMaxEntries 时把最老的行滚进分片，
// **不再静默丢弃**（2026-12-13，ADR-0056 第二轮：原来超限直接 writeFileSync 覆盖掉最老那一截，
// 冷层等于有保质期，而且丢的时候一声不响）。
export function archiveShardDir(stateDir) {
  return path.join(stateDir, 'experience', 'archive');
}

function monthKeyOf(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shardOverflow(stateDir, overflowLines) {
  const dir = archiveShardDir(stateDir);
  fs.mkdirSync(dir, { recursive: true });
  const groups = new Map();
  for (const line of overflowLines) {
    let mk = 'unknown';
    try { mk = monthKeyOf(JSON.parse(line).at); } catch { /* 坏行按 unknown 归桶，不丢 */ }
    if (!groups.has(mk)) groups.set(mk, []);
    groups.get(mk).push(line);
  }
  const written = [];
  for (const [mk, lines] of groups) {
    fs.appendFileSync(path.join(dir, `archive-${mk}.jsonl`), lines.join('\n') + '\n', 'utf8');
    written.push(`${mk}:${lines.length}`);
  }
  return written;
}

export function archiveItems(stateDir, items, { at = Date.now(), reason = 'archive', ecfg = EXPERIENCE_DEFAULTS } = {}) {
  if (!Array.isArray(items) || !items.length) return { ok: true, count: 0 };
  try {
    const file = archivePath(stateDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, items.map((it) => JSON.stringify({ at, reason, item: it })).join('\n') + '\n', 'utf8');
    const all = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const keep = Math.max(200, Number(ecfg?.historyMaxEntries) || 2000);
    let sharded = [];
    if (all.length > keep) {
      sharded = shardOverflow(stateDir, all.slice(0, all.length - keep));
      fs.writeFileSync(file, all.slice(-keep).join('\n') + '\n', 'utf8');
    }
    return { ok: true, count: items.length, sharded };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

export function readArchive(stateDir, { limit = 200 } = {}) {
  try {
    const lines = fs.readFileSync(archivePath(stateDir), 'utf8').split('\n').filter(Boolean);
    const rows = lines.slice(-Math.max(1, Number(limit) || 200))
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
    return { count: rows.length, rows };
  } catch {
    return { count: 0, rows: [] };
  }
}

/** 同场景族分组：中文 bigram 重叠 ≥ 门槛即同族（dsh-dafeiyu-life 的合并口径）。 */
export function readGcState(stateDir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'gc-state.json'), 'utf8'));
    return { lastGcAt: Number(d?.lastGcAt) || 0 };
  } catch {
    return { lastGcAt: 0 };
  }
}

export function readGcNotes(stateDir, { limit = 20 } = {}) {
  try {
    const lines = fs.readFileSync(gcNotesPath(stateDir), 'utf8').split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Number(limit) || 20))
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * D8/D9：压力触发 GC（STRATA）+ 先诊断后处方（AEL）。
 * 不到阈值一律不动；到了阈值也不立刻清——先写一行可读诊断，再合并同族、清过期草稿，
 * 仍然过密才按价值分淘汰（进归档）。
 */
