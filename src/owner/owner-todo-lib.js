/**
 * 「要老大定的事」统一收件箱（核心库，零依赖、可离线测试）
 *
 * ## 为什么要有这个
 * 以前这些事散在三处：聊天里的一段话、项目卡里的一行、butler 报告的「待拍板」段。
 * 老大得一个个翻才能凑齐「今天该决定什么」，结果就是「我说了但你不知道」。
 * 2026-11-20 老大定规矩：**所有要他看/拍板的事，统一放控制台，他只看那一个地方。**
 *
 * 因此：凡是要老大决定/确认/知情的，都往这里写一条。不写进来=没告诉他。
 *
 * ## 存储
 * `state/owner-todo.json` —— bridge 只读展示，CLI 与 bridge 都可通过本库写。
 *
 * ## 三个设计约束（都是踩过的坑）
 * 1. **原子写**：控制台勾选与命令行新增可能同时发生，直接 writeFile 会让后写者吃掉先写者的条目
 *    —— 和 kb 戳文件被多 agent 互相覆盖是同一类 bug。这里用 tmp + rename。
 * 2. **id 不用自增序号**：序号会随 prune 漂移，老大按序号勾会勾错条。用 时间戳+随机后缀。
 * 3. **不留全量历史**：已处理只留最近 MAX_DONE 条，否则文件无限长，控制台读一次几百 KB。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inferKind, scoreOf, compareForOwner, sweepExits, KIND_META as _KIND_META, KIND_ORDER, TERMINAL_KINDS, isOwnerFacing, gateForOwner, shouldExpireExpired } from './owner-todo-triage.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STATE_DIR = process.env.OWNER_TODO_DIR || path.join(ROOT, 'state');
export const FILE = path.join(STATE_DIR, 'owner-todo.json');

const PRIORITIES = new Set(['high', 'normal', 'low']);
const MAX_DONE = 40;
export const KEEP_DONE_DAYS = 14;

function nowMs() { return Date.now(); }

function emptyState() {
  return { version: 1, updatedAt: 0, items: [] };
}

export function readState() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!j || typeof j !== 'object') return emptyState();
    return {
      version: 1,
      updatedAt: Number(j.updatedAt) || 0,
      items: Array.isArray(j.items) ? j.items.filter((x) => x && typeof x === 'object' && x.id) : []
    };
  } catch {
    // 文件不存在或半截损坏 → 退回空表。这是提醒清单不是账本，重建成本为零；
    // 若在这里抛错，控制台整块会空白，老大反而以为「没有待办」。
    return emptyState();
  }
}

function writeState(st) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const done = st.items.filter((x) => x.status === 'done').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  const keepDone = new Set(done.slice(0, MAX_DONE).map((x) => x.id));
  st.items = st.items.filter((x) => x.status !== 'done' || keepDone.has(x.id));
  st.updatedAt = nowMs();

  const tmp = `${FILE}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, FILE);
}

/**
 * 读-改-写。
 *
 * 只有 tmp+rename 是不够的 —— 实测 8 个进程并发 add，只活下来 6 条：
 * tmp+rename 保证「文件不会半截」，但保证不了「我读到的快照没被别人改过」，
 * 两个进程各读 v1 → 各写 v2 → 后写的覆盖先写的，静默丢一条。
 *
 * 所以必须先抢一把文件锁（O_EXCL 原子创建），把「读→改→写」整段锁住。
 * 锁超过 5 秒视为进程崩溃留下的残骸，直接清掉 —— 否则一次崩溃会把收件箱永久锁死。
 */
const LOCK = `${FILE}.lock`;
const LOCK_STALE_MS = 5000;

function spinSleep(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) { /* 同步等待：这里是短临界区，不值得改成异步 */ }
}

function acquireLock(timeoutMs = 3000) {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); } catch { /* 目录已在 */ }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = fs.openSync(LOCK, 'wx'); // O_CREAT|O_EXCL：只有一个进程能创建成功
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') {
        // 不是「已被占用」，是路径/权限问题——不能假装拿到锁继续写
        throw e;
      }
      try {
        const st = fs.statSync(LOCK);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { fs.rmSync(LOCK, { force: true }); continue; }
      } catch { /* 对方刚好释放，下一轮就能抢到 */ }
      if (Date.now() > deadline) return false;
      spinSleep(10);
    }
  }
}

function releaseLock() {
  try { fs.rmSync(LOCK, { force: true }); } catch { /* 已经没了就算了 */ }
}

/**
 * @param {{lockTimeoutMs?: number}} [opts]
 *
 * 2026-11-20 02:5x 修两个真实缺陷：
 * ① 原来抢不到锁会 `continue` 重试 4 次、每次最多 3 秒 —— 最坏 12 秒。
 *    这条路径会被控制台的「勾掉待办」调用，而它跑在桥接主进程里，同步自旋
 *    期间整个消息循环停摆（群消息不回、定时器不跑）。现在抢不到就立刻失败，
 *    由调用方降级（桥接返回 409「清单正在写入」，老大再点一次即可）。
 * ② 重试只该覆盖「写文件偶发失败」（Windows 上对方正在 rename 时 EPERM），
 *    不该覆盖「拿不到锁」——那是另一个语义，混在一起就会无限拖时间。
 */
function mutate(fn, opts = {}) {
  const lockTimeout = Math.max(0, Number(opts.lockTimeoutMs) || 3000);
  let lastErr;
  for (let i = 0; i < 4; i++) {
    if (!acquireLock(lockTimeout)) {
      const e = new Error('待办清单正被另一个进程写入，请稍后重试');
      e.code = 'LOCK_BUSY';
      throw e;
    }
    try {
      const st = readState();
      const out = fn(st);
      writeState(st);
      return out;
    } catch (e) {
      lastErr = e;
      spinSleep(30 * (i + 1));
    } finally {
      releaseLock();
    }
  }
  throw lastErr;
}

function newId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeOptions(v) {
  if (v == null) return [];
  const list = Array.isArray(v) ? v : [v];
  return list.map((s) => String(s).trim()).filter(Boolean).slice(0, 8);
}

const _WEIGHT = { high: 0, normal: 1, low: 2 };

/** 新增一条。同名且未处理的视为同一条（同一天里容易被报两次）。 */
export function addItem({ title, why = '', options = [], priority = 'normal', links = [], source = '' }) {
  const t = String(title || '').trim();
  if (!t) throw new Error('标题不能为空');
  const pr = PRIORITIES.has(priority) ? priority : 'normal';
  return mutate((st) => {
    const dup = st.items.find((x) => x.status === 'open' && x.title === t);
    if (dup) {
      dup.updatedAt = nowMs();
      if (why) dup.why = String(why);
      const extra = normalizeOptions(options);
      if (extra.length) dup.options = extra;
      if (pr !== 'normal') dup.priority = pr;
      return dup;
    }
    const item = {
      id: newId(),
      title: t,
      why: String(why || ''),
      options: normalizeOptions(options),
      priority: pr,
      links: normalizeOptions(links),
      source: String(source || ''),
      status: 'open',
      createdAt: nowMs(),
      updatedAt: nowMs(),
      doneAt: null,
      doneNote: ''
    };
    st.items.push(item);
    return item;
  });
}

/** 开放项按 优先级→创建时间 排序；includeDone 时附最近已处理 */
/**
 * 显示顺序的**唯一来源**：列表、控制台、按序号定位都必须用它。
 * 以前 listItems 排了序、resolveItem 没排，结果「看到的第 4 条」和「勾掉的第 4 条」不是同一条。
 */
function sortPool(items, status) {
  const arr = items.slice();
  if (status === 'done') return arr.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  // 2026-11-28：排序主键从「人肉 priority」换成「分诊池 + 可计算分数」。
  // 老大原话：「应该是出大问题需要改的才放上面，而不是改完了的还在上面」。
  // priority 仍在但降级为偏置，见 owner-todo-triage.js scoreOf。
  return arr.sort((a, b) => compareForOwner(a, b));
}

export function listItems({ includeDone = false, limitDone = 10 } = {}) {
  const st = readState();
  const open = sortPool(st.items.filter((x) => x.status === 'open'), 'open');
  if (!includeDone) return { open, done: [] };
  const done = sortPool(st.items.filter((x) => x.status === 'done'), 'done').slice(0, limitDone);
  return { open, done };
}

/**
 * 按 完整 id / id 前缀 / 序号(1 起) / 标题片段 定位。
 *
 * prefer 决定「序号」和「优先命中」落在哪个池子：
 *  - markDone 用 open（控制台/CLI 列出来的序号就是开放项的顺序）
 *  - reopen  用 done（撤销的对象必然已经处理过，只在 open 里找永远找不到 —— 这是实测出来的坑）
 * 两个池子都找不到才算失败，避免「状态刚被别人改过就报找不到」。
 */
export function resolveItem(idOrIndex, { prefer = 'open' } = {}) {
  const q = String(idOrIndex || '').trim();
  if (!q) return null;
  const st = readState();
  // 2026-11-20 03:0x 修「按序号勾会勾错条」：
  //   序号以前取的是 st.items 的原始写入顺序，而 listItems()/控制台显示的是
  //   「优先级 → 创建时间」排序后的顺序。两套顺序一旦不同，用户看到的是第 4 条，
  //   程序标掉的是第 1 条 —— 而且是静默的，只在事后看清单才发现少了一条、多了一条。
  //   （实测：让脚本标第 4 条，它标掉了第 1 条。）
  //   现在序号一律走与显示完全相同的排序函数，单一来源，不许再各排各的。
  const pool = q && /^\d+$/.test(q)
    ? sortPool(st.items.filter((x) => x.status === prefer), prefer)
    : st.items.filter((x) => x.status === prefer);
  const other = q && /^\d+$/.test(q)
    ? sortPool(st.items.filter((x) => x.status !== prefer), prefer === 'open' ? 'done' : 'open')
    : st.items.filter((x) => x.status !== prefer);
  if (/^\d+$/.test(q)) {
    const it = pool[Number(q) - 1];
    if (it) return it;
  }
  for (const list of [pool, other]) {
    const hit = list.find((x) => x.id === q)
      || list.find((x) => x.id.startsWith(q))
      || list.find((x) => String(x.title || '').includes(q));
    if (hit) return hit;
  }
  return null;
}

export function markDone(idOrIndex, note = '', opts = {}) {
  const target = resolveItem(idOrIndex, { prefer: 'open' });
  if (!target) throw new Error(`找不到待办：${idOrIndex}`);
  return mutate((st) => {
    const it = st.items.find((x) => x.id === target.id);
    if (!it) throw new Error('条目在写入前被移除了');
    it.status = 'done';
    it.doneAt = nowMs();
    it.doneNote = String(note || '').slice(0, 500);
    return it;
  }, opts);
}

export function reopen(idOrIndex, opts = {}) {
  const target = resolveItem(idOrIndex, { prefer: 'done' });
  if (!target) throw new Error(`找不到待办：${idOrIndex}`);
  return mutate((st) => {
    const it = st.items.find((x) => x.id === target.id);
    if (!it) throw new Error('条目在写入前被移除了');
    it.status = 'open';
    it.doneAt = null;
    it.doneNote = '';
    return it;
  }, opts);
}

/** 清掉 N 天前处理完的条目，返回清掉的条数 */
export function prune(days = KEEP_DONE_DAYS) {
  const cutoff = nowMs() - days * 86400_000;
  return mutate((st) => {
    const before = st.items.length;
    st.items = st.items.filter((x) => x.status !== 'done' || (x.doneAt || 0) >= cutoff);
    return before - st.items.length;
  });
}

/** 控制台角标用：只数开放项，尽量便宜 */

/**
 * 「改完了就不该继续挂着」的机制保证（2026-11-28）。
 * 不靠人记得去勾——靠可核验的结果自己出池：
 *   ① verify.lastResult === 'pass'  → 转 done（自证结束）
 *   ② 我自己该办完的事滞留超期        → 标 stale，退出主区（不清账，可查可撤销）
 * 返回 { done:[id], stale:[id] }，幂等：重复调用不会重复改。
 */
export function sweepStatus(opts = {}) {
  const result = { done: [], stale: [] };
  return mutate((st) => {
    const { toDone, toStale } = sweepExits(st.items, opts);
    for (const it of toDone) {
      const t = st.items.find((x) => x.id === it.id);
      if (!t || t.status !== 'open') continue;
      const wasSettled = inferKind(it) === 'settled';
      const expiry = shouldExpireExpired(it, nowMs());
      t.status = 'done';
      t.doneAt = nowMs();
      // 归档原因分开写：混成一句，事后翻记录就分不清「核验过了」「判过了」「超期未决」
      t.doneNote = t.doneNote || (expiry.expire
        ? '自动出池：' + expiry.reason
        : wasSettled
          ? '自动归档：正文已有结论（已判），出池不再占位'
          : '自动出池：verify 最近一次 pass');
      result.done.push(t.id);
    }
    for (const it of toStale) {
      const t = st.items.find((x) => x.id === it.id);
      if (!t) continue;
      t.stale = true;
      t.updatedAt = nowMs();
      result.stale.push(t.id);
    }
    return result;
  }, opts);
}

/**
 * 控制台主区视图：只给 decision/blocked，按分诊顺序排。
 * silent「等结果」「我该办完」不占老大的版面，但**不消失**——另给 buckets 供折叠区显示，
 * 这样「我看不到」和「它被我自己悄悄结案了」不会混为一谈。
 */
export function ownerView() {
  const st = readState();
  const now = nowMs();
  const open = st.items.filter((x) => x.status === 'open');
  // 没有 settled 桶：判过的不留在任何列表里。
  const buckets = { decision: [], blocked: [], observe: [], selffix: [] };
  const deferred = []; // 低收益/低风险：不删，但不占主区（老大可展开「暂缓区」查）
  for (const it of open) {
    const k = inferKind(it);
    if (TERMINAL_KINDS.includes(k)) continue; // 已判：归档去，别占版面
    const row = { ...it, kind: k, score: scoreOf(it) };
    if (!isOwnerFacing(it, now)) {
      const g = gateForOwner(it, now);
      deferred.push({ ...row, deferReason: g.reason });
      continue;
    }
    (buckets[k] || buckets.decision).push(row);
  }
  for (const k of KIND_ORDER) buckets[k].sort((a, b) => compareForOwner(a, b));
  const main = [...buckets.decision, ...buckets.blocked];
  return {
    main,
    buckets,
    deferred,
    counts: Object.fromEntries(KIND_ORDER.map((k) => [k, buckets[k].length])),
    silent: buckets.observe.length + buckets.selffix.length,
    deferredCount: deferred.length,
  };
}

export function openCount() {
  try {
    return readState().items.filter((x) => x.status === 'open').length;
  } catch {
    return 0;
  }
}
