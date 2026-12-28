/**
 * memory-episode-store —— 原句留存（episode）库（ADR-0073）。
 * 2026-12-18 从 scripts/ 搬到 src/：src 是运行时层，bridge 要 import 它，库不该住在 scripts；
 * CLI 薄壳仍在 scripts/memory-episode-store.mjs（用法不变）。
 *
 * 本轮补两件事：
 *   ① 可被 bridge 复用的导出函数（appendEpisode / searchEpisodes / redact）
 *   ② 写入前脱敏（密钥/Cookie 形态、长串、手机号），开 EPISODE_INJECT=on 之前必须先过这一步
 *
 * 仍不接主链路：默认只由 CLI 调用或被显式 import；不进提示词。
 *
 * 用法：
 *   node scripts/memory-episode-store.mjs --add "原句文本" --source=manual [--dir=tmp/ep]
 *   node scripts/memory-episode-store.mjs --search "当时怎么说的" --top=5
 *   node scripts/memory-episode-store.mjs --stats
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MAX_ITEMS = 3000;
export const RETENTION_DAYS = 90;

export const redact = (t) => String(t)
  .replace(/((?:token|key|secret|password|pwd|cookie|authorization|bearer)\s*[=:]\s*)([^\s，。；,]{4,})/gi, '$1***')
  .replace(/[A-Za-z0-9_-]{28,}/g, '[长串已脱敏]')
  .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '1**********');

// 句子索引粒度：整句（≥6 字，保上下文）+ 逗号子句（≥4 字，抬精度）。
// 以往只有整句，长句整段参与打分，命中句又长又糊；细分子句后，"哪个时间/哪个端口"
// 这类短答案更容易被单独命中。上限 12 条，避免一条长消息把索引撑爆。
const sentencesOf = (t) => {
  const out = [];
  for (const whole of String(t).split(/[。！？；\n]+/)) {
    const w = whole.trim();
    if (w.length >= 6) out.push(w);
    for (const part of w.split(/[，,]+/)) {
      const s = part.trim();
      if (s.length >= 4 && s !== w) out.push(s);
    }
  }
  return [...new Set(out)].slice(0, 12);
};

// 10 分钟内的同 key 同文本不重复落库：桥接重连会把同一句历史回补两遍，
// 不去重会让库里堆重复原句、影子命中率虚高。进程内 Map 足够（单实例运行），
// 超过 2000 条时顺手清过期。
const recentSeen = new Map();
const dedupWindowMs = 10 * 60 * 1000;
const isDuplicate = (key, text, now) => {
  if (recentSeen.size > 2000) {
    for (const [k, at] of recentSeen) if (now - at > dedupWindowMs) recentSeen.delete(k);
  }
  const k = `${key}|${text}`;
  const last = recentSeen.get(k);
  if (last != null && now - last < dedupWindowMs) return true;
  recentSeen.set(k, now);
  return false;
};
const grams = (s) => {
  const t = String(s).toLowerCase().replace(/[\s，。、；：！？"'（）()《》【】…—-]+/g, '');
  // 去重（2026-12-18）：以前是数组，重复的 2 字块被重复计数，Dice 能算出 >1
  // （抽检里出现过 score=1.333，来源是 `[动画表情] | [动画表情]` 这种重复文本）。
  // 相似度必须落在 [0,1]，否则门槛（0.15/0.30）失去语义。步长保持 2，不改匹配粒度。
  const out = new Set();
  for (let i = 0; i + 2 <= t.length; i += 2) out.add(t.slice(i, i + 2));
  return [...out];
};

// 候选句清洗（2026-12-18 抽检发现）：库里混着表情占位符、@全体、语音转写前缀，
// 直接注入等于往提示词里塞「[动画表情]」。读时洗，不改已落盘数据，可随时回退。
const PLACEHOLDER = /^(\[[^\]\n]{0,20}\])+$/;
// 系统异常/报错文本不是对话（2026-12-20 抽检）：入站管道会把桥接自身的失败通知
// （形如「…失败：RuntimeError: …」）当成消息录进 episode。抽检 25 条里 14 条是同一句报错，
// 而且被反复注入十几轮。这类文本没有对话价值，直接判噪音，不进候选。
const ERROR_NOISE = /(RuntimeError|Traceback \(most recent|TypeError|ReferenceError|SyntaxError|UnhandledPromiseRejection|ECONNREFUSED|ETIMEDOUT|ENOENT|失败：\s*[A-Za-z])/;
const cleanSentence = (s) => {
  let t = String(s || '').trim();
  if (!t) return '';
  if (ERROR_NOISE.test(t)) return '';
  // 引用头先剥（里面可能带"语音"字样，别让下面的规则误伤）
  t = t.replace(/^\[引用[^\]]*\]\s*/, '');
  // 表情/图片类占位符：剥标记本身，别整句丢掉（"不想任性一下吗[QQ表情:偷笑]"剥完还有效）
  t = t.replace(/\[[^\]]{0,4}表情[^\]]*\]/g, '');
  t = t.replace(/\[[^\]]{0,2}(图片|视频|文件|语音|动画表情)[^\]]{0,2}\]/g, '');
  t = t.replace(/^@\S+\s*/, '');
  // 语音转写前缀：（语音·女声·…）「真正内容」。句级切分会把左右引号切到不同子句，
  // 所以优先按左引号切，切不到再按括号前缀切。
  const q = t.indexOf('「');
  if (q >= 0) t = t.slice(q + 1);
  else {
    const m = t.match(/^[[（(][^\]）)]{0,80}[\]）)]/);
    if (m) t = t.slice(m[0].length);
  }
  t = t.replace(/[」』"]+$/, '').trim();
  // 救不回来的 TTS 参数碎片：句级切分会把「（语音·女声·青年·偏高｜调侃带笑，语速中等）」
  // 切成没有右括号的残片（如「（语音·女声·青年·偏高｜调侃带笑」），这类只剩合成参数、
  // 没有任何语义，注入进去就是噪音。这一步必须在按「」切之后再判，否则会连有效正文一起丢。
  if (/语音·|[男女]声·|语速|尾音|（语音|\(语音/.test(t)) return '';
  if (PLACEHOLDER.test(t)) return '';
  if (/^@\s*(all|everyone|全体成员|所有人)/i.test(t)) return '';
  // 4→6（2026-12-20 抽检）：Dice 在短文本上天然偏高，"我不确定啊"这种 5 字碎片
  // 能以 0.333 过 0.30 门槛，但没有任何语境锚定价值。6 字起才留。
  return t.length >= 6 ? t : '';
};
const bsim = (a, b) => {
  const A = grams(a), B = grams(b);
  if (!A.length || !B.length) return 0;
  const S = new Set(B);
  let n = 0;
  for (const g of A) if (S.has(g)) n += 1;
  return (2 * n) / (A.length + B.length);
};

const fileOf = (dir) => path.join(dir, 'episodes.jsonl');
// 坏行不能连坐整库：以前整文件 JSON.parse 一次，一行损坏（写到一半被强杀、
// 并发交错写）就让 loadEpisodes 返回 []，stats/检索/影子全部假空。
// 现在逐行解析、坏行跳过并计数，其余照常可用；坏行数由 --doctor 报。
let lastCorrupt = 0;
export const corruptRows = () => lastCorrupt;
// 解析缓存（2026-12-23）：episodes.jsonl 满 3000 条时，每轮注入都要为影子查询把整份文件
// 读一遍 + 逐行 JSON.parse，分段账上 ep 段 p50 229ms、慢轮 1094ms——而内容在两条入站消息之间
// 根本不会变。社区口径（RAG 生产实践：结果缓存 / 避免重复解析、按数据源失效）正是这一层。
// 判据用 mtime+size：文件被 append（入站一消息一条）或全量重写都会变，变了才重读；
// 写入侧另显式 evict，防"同一毫秒内改写且长度恰好相同"这种极端情况。
const EP_CACHE = new Map(); // file -> { mtimeMs, size, rows, corrupt }
const evictEpisodeCache = (dir) => { try { EP_CACHE.delete(fileOf(dir)); } catch { /* 忽略 */ } };
export const loadEpisodes = (dir) => {
  const f = fileOf(dir);
  let st;
  try { st = fs.statSync(f); } catch { lastCorrupt = 0; return []; }
  const hit = EP_CACHE.get(f);
  // 新鲜判据是 **mtime 与 size 两个都比**（审查 458b9dfa 问的就是这条）：只比 mtime 的话，
  // 别的进程追加后本进程可能拿旧数组；只比 size 的话，同长度重写会漏。两个都比才不会。
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    lastCorrupt = hit.corrupt;
    return hit.rows;
  }
  let raw;
  try {
    raw = fs.readFileSync(f, 'utf8');
  } catch { lastCorrupt = 0; return []; }
  const rows = [];
  lastCorrupt = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      lastCorrupt += 1;
    }
  }
  EP_CACHE.set(f, { mtimeMs: st.mtimeMs, size: st.size, rows, corrupt: lastCorrupt });
  return rows;
};
// 跨进程互斥（2026-12-14 夜）：append 是单行 O_APPEND 追加，本身原子，不需要锁；
// 真正的窗口在**全量重写**（prune / doctor / reindex 写回）——重写那一瞬，别的进程追加的行
// 会被整份覆盖掉。所以只锁写回：抢不到就等，等不到就报错让调用方稍后再试。
// 2026-12-23 夜改两处（并发用例 6 跑 1 次超时的根因）：
// ①固定 sleep(25) 换成带抖动的指数退避：25ms 远大于持锁时长（µs 级），6 个进程同时等时
//   每次都要空转 25ms，且同时醒来抢锁总有倒霉的一个连续抢不到（饿死），实测 6 进程×40 次里
//   有 1 次撞到 2s 上限直接抛错（子进程 exit 1、丢掉后续行）。
// ②等待上限 2s → 5s：上限必须明显小于 LOCK_TTL 才有意义（否则会把活锁当死锁清掉），
//   但也得容得下一次 prune 全量重写的排队时间。
const LOCK_TTL_MS = 10000;
const LOCK_WAIT_MAX_MS = 5000;
// 硬线（2026-12-23 夜）：活着的持有者也不看 mtime 了——改成「先看持锁进程还在不在」。
// 为什么不用心跳（审查建议的那版）：prune 的全量重写是纯同步循环，事件循环被占满，
// setInterval 根本不会触发——实测 1ms 定时器在同步忙 400ms 期间触发 0 次，心跳恰好死在最需要的场景。
// pid 存活检查没有这个问题：进程崩了 pid 就查不到，mtime 再新也能回收。
// 剩下的风险是 pid 复用（老锁里的 pid 恰好被新进程占上），用 HARD_STALE 兜底：mtime 老过它一律强制回收。
const LOCK_HARD_STALE_MS = 600000;
const lockOf = (dir) => path.join(dir, 'episodes.lock');
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 忽略 */ }
}
// 持锁进程是否已不在（true=可回收）。pid 读不出来/内容非法 → 当可回收（宁清不错卡）。
export function lockIsReclaimable(lockPath, now = Date.now()) {
  let st;
  try { st = fs.statSync(lockPath); } catch { return false; } // 锁已经没了，没有回收动作可做
  const age = now - st.mtimeMs;
  if (age > LOCK_HARD_STALE_MS) return true;
  if (age <= LOCK_TTL_MS) return false; // 刚写下的锁，先当活的
  let raw = '';
  try { raw = fs.readFileSync(lockPath, 'utf8'); } catch { return true; }
  const pid = Number(String(raw).trim());
  if (!Number.isInteger(pid) || pid <= 0) return true;
  if (pid === process.pid) return false; // 自己持的锁（重入）绝不清
  try {
    process.kill(pid, 0);
    return false; // 进程还在 → 不许动（这正是「大库重写超过 10s 被误清」的修法）
  } catch (e) {
    return e && e.code === 'EPERM' ? false : true; // EPERM=活着但没权限；ESRCH=已退出
  }
}
function withWriteLock(dir, fn) {
  fs.mkdirSync(dir, { recursive: true });
  const lock = lockOf(dir);
  const t0 = Date.now();
  const deadline = t0 + LOCK_WAIT_MAX_MS;
  let held = false;
  let backoff = 1;
  while (!held && Date.now() < deadline) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      held = true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (lockIsReclaimable(lock)) { fs.unlinkSync(lock); continue; }
      } catch { /* 锁刚被释放 */ }
      // 退避 1~2ms 起、翻倍到 16ms 封顶，每次都带抖动，避免所有等待者同拍醒来互相踩
      sleepSync(backoff + Math.floor(Math.random() * backoff));
      backoff = Math.min(backoff * 2, 16);
    }
  }
  if (!held) {
    let holder = '';
    try { holder = fs.readFileSync(lock, 'utf8').slice(0, 16).trim(); } catch { /* 锁刚好没了 */ }
    throw new Error(`episode 写锁超时（等了 ${Date.now() - t0}ms）：有进程正在重写库，稍后再试${holder ? `（持锁 pid=${holder}）` : ''}`);
  }  try {
    return fn();
  } finally {
    try { fs.unlinkSync(lock); } catch { /* 已被人清掉 */ }
  }
}

const archiveFileOf = (dir) => path.join(dir, 'episodes-archive.jsonl');
const ARCHIVE_KEEP = 10000;
// 归档而非删除（2026-12-14 夜，对齐 MemGPT / Hindsight / mem0 的共识）：
// 三家都说"淘汰只是把内容移出可检索的主层，不是从系统里物理删掉"——MemGPT 被逐出的消息
// 进 recall storage 永久可查，mem0 的 Memory Decay 一条都不删，Hindsight 直接讲 eviction
// 是"最不可逆、对多数负载最不必要"的一步。我们原来的 prune 是重写文件直接丢行，
// 等于把原句证据烧了；现在被裁的先追加进 episodes-archive.jsonl（不进检索、不进影子，
// 但随时能人工查/复活）。归档失败不拖垮 prune 主流程。
const appendArchive = (dir, rows) => {
  try {
    const f = archiveFileOf(dir);
    let n = 0;
    try { n = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length; } catch { /* 还没有归档文件 */ }
    if (n >= ARCHIVE_KEEP) { try { fs.renameSync(f, `${f}.1`); } catch { /* 滚动失败就继续追加 */ } }
    fs.appendFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    return rows.length;
  } catch { return 0; }
};

const saveEpisodes = (dir, rows) => {
  fs.mkdirSync(dir, { recursive: true });
  const cut = Date.now() - RETENTION_DAYS * 86400000;
  // 按 at 排过再裁（2026-12-14 夜，容量单测暴露）：文件顺序不一定等于时间顺序（补历史按 msg.time
  // 写入时可能与追加顺序错位），直接 slice(-MAX_ITEMS) 会把**最新的**裁掉、留下最老的。
  const alive = rows.filter((r) => (Number(r.at) || 0) >= cut)
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0))
    .slice(-MAX_ITEMS);
  const aliveIds = new Set(alive.map((r) => r.id));
  const dropped = rows.filter((r) => !aliveIds.has(r.id));
  const archived = dropped.length ? appendArchive(dir, dropped) : 0;
  fs.writeFileSync(fileOf(dir), alive.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  evictEpisodeCache(dir); // 重写后长度可能恰好不变，别让 mtime+size 判据漏掉
  return { kept: alive.length, archived };
};

export function pruneEpisodes(dir) {
  // 锁内重读：锁外读到的 rows 可能已经落后于别的进程刚追加的行，全量重写会把它抹掉。
  return withWriteLock(dir, () => {
    const rows = loadEpisodes(dir);
    const r = saveEpisodes(dir, rows);
    return { before: rows.length, after: r.kept, archived: r.archived };
  });
}

export function appendEpisode(dir, { text, source = 'manual', key = '', at = Date.now() }) {
  const clean = redact(text).slice(0, 4000);
  if (isDuplicate(key, clean, at)) return { row: null, dedup: true };
  const ss = sentencesOf(clean);
  const row = { id: crypto.randomBytes(6).toString('hex'), at, source, key, text: clean, sentences: ss, n: ss.length };
  const file = fileOf(dir);
  // 追加也持写锁（2026-12-14 夜）：单行 O_APPEND 本身原子，但**重写那一瞬**读到的是半行，
  // 重写会把这条新行永久删掉。append 频率低（一条入站消息一次），多两次 open/unlink 约 0.2ms。
  withWriteLock(dir, () => {
    const line = JSON.stringify(row) + '\n';
    const bytes = Buffer.byteLength(line, 'utf8');
    // 审查 62ff2ca5 / 458b9dfa 三条（2/3/5）：长度相等 ≠ 缓存里的 rows 就是磁盘上那 S 字节。
    // 外部进程若在这中间全量重写（prune）成别的历史、而字节数恰好相等，增量分支会把被删掉的
    // 旧行留在缓存里、把外部新增的行永久遮住，且长度一直对得上 → 永远不自愈。
    // 判据不能用「追加后读尾巴」：那时尾巴必然是自己这行，外部重写发生在其之前就查不出来。
    // 改用「追加前」的 stat 与缓存记录比对 —— 缓存记的就是它看到文件时的 size+mtime，
    // 外部只要重写过，mtime 一定变；两次 stat 之间有别人追加，长度也对不上。
    // 文件可能还不存在（首条记忆）：stat 失败就当「没有可信基线」，一定走整份失效。
    // 只在确实有缓存项时才 stat：没有缓存项时这两个 stat 一次也用不上（下面整个分支要求 !!hit），
    // 冷启动/刚 evict 的路径每轮白付两次 syscall（审查可选改进 1/1）。
    const cached = EP_CACHE.get(file) || null;
    let st0 = null;
    if (cached) { try { st0 = fs.statSync(file); } catch { st0 = null; } }
    fs.appendFileSync(file, line, 'utf8');
    // 追加后刷新缓存（2026-12-23）：以前是整份失效，下一轮 searchEpisodes 又要把 1.4MB / 3500 行
    // 重读重解析一遍——而每轮入站消息都会追加一条，等于“缓存刚建就被打掉”。
    // 现在只在本进程「追加前文件与缓存记录完全一致、且长度刚好多了这一条」时做增量 push；
    // 尺寸/mtime 对不上（别的进程也写过 / 被重写）就退回整份失效，宁慢不错。
    const hit = cached;
    const st1 = hit ? fs.statSync(file) : null;
    const cacheMatchesDisk = !!hit && !!st0
      && hit.size === st0.size
      && Math.abs((hit.mtimeMs || 0) - st0.mtimeMs) < 1
      && st1.size === st0.size + bytes;
    if (cacheMatchesDisk) {
      // 增量入缓存：只 push 这一条，size/mtime 取**这一次** stat 的值（不 stat 第二次）。
      // 审查 a39af342 指出的正是「取第二次 stat 的 size」这种写法：若在两次 stat 之间别的进程
      // 也追加了一条，缓存会记下含那条的 size 却没有那条的行，新鲜判据从此永远成立、缺行补不回来。
      // 反过来只记「自己的那次 stat」：中间若有别人写过，磁盘 size 会比缓存大，下次 load 必然整份重读。
      hit.rows.push(row);
      hit.size = st1.size;
      hit.mtimeMs = st1.mtimeMs;
    } else {
      evictEpisodeCache(dir);
    }
  });
  // 只追加不重写（每轮都写，不能全量读改写）；超上限/超 TTL 的裁剪交给 pruneEpisodes，
  // 由日检或 CLI --prune 触发，避免每轮做一次 3000 条的读写。
  // 这里也不回读条数（回读就是全量读），条数以 --stats 为准。
  return { row, kept: null };
}

/**
 * @param {{top?:number, minScore?:number, before?:number}} opts
 *   before：只在这个时刻之前入库的原句才参与（2026-12-18 抽检发现的致命问题）——
 *   对方刚说的话几毫秒后就被 appendEpisode 写进库，拿它当 query 查必然 top1 命中它自己，
 *   分数=1、句子与来话逐字相同，真注入等于把对方的话原样复述回去。默认不限（离线对照要全库）。
 */
export function searchEpisodes(dir, q, { top = 5, minScore = 0.08, before = Infinity } = {}) {
  const rows = loadEpisodes(dir);
  const scored = [];
  for (const r of rows) {
    if (Number(r.at) >= before) continue;
    let best = 0;
    let bestSentence = '';
    for (const s0 of r.sentences || []) {
      const s = cleanSentence(s0);
      if (!s) continue;
      const v = bsim(q, s);
      if (v > best) { best = v; bestSentence = s; }
    }
    if (best >= minScore) scored.push({ id: r.id, at: r.at, source: r.source, score: Number(best.toFixed(3)), sentence: bestSentence });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, top));
}

export function episodeStats(dir) {
  const rows = loadEpisodes(dir);
  const tot = rows.reduce((a, r) => a + (Number(r.n) || 0), 0);
  const oldest = rows.length ? Math.round((Date.now() - Number(rows[0].at)) / 86400000) : 0;
  const bySource = {};
  for (const r of rows) bySource[r.source || '?'] = (bySource[r.source || '?'] || 0) + 1;
  return { items: rows.length, sentences: tot, oldestDays: oldest, bySource, corrupt: lastCorrupt, file: fileOf(dir) };
}

// 真流量影子统计（2026-12-14 夜）：只看 inject-stats 里带 epShadow 的行——那才是"开了影子之后
// 每轮真算过一次"的记录。回答的是「若真开，会有多少轮命中、命中的分有多高」，与离线 26 题
// 影子对照（memory-episode-shadow.mjs）是两套账：后者拿历史经验当问题，前者是真实来话。
export function shadowStats(dir, { limit = 500 } = {}) {
  let rows = [];
  try {
    rows = fs.readFileSync(path.join(dir, 'inject-stats.jsonl'), 'utf8').split('\n').filter(Boolean)
      .slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    return { lines: 0, withField: 0, hit: 0, hitRate: 0, avgScore: 0, maxScore: 0, strong: 0 };
  }
  const withField = rows.filter((r) => Object.prototype.hasOwnProperty.call(r, 'epShadow'));
  const hits = withField.filter((r) => r.epShadow);
  const scores = hits.map((r) => Number(r.epShadow.score) || 0).sort((a, b) => b - a);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  return {
    lines: rows.length,
    withField: withField.length,
    hit: hits.length,
    hitRate: withField.length ? Math.round((hits.length / withField.length) * 1000) / 10 : 0,
    avgScore: Math.round(avg * 1000) / 1000,
    maxScore: scores.length ? scores[0] : 0,
    strong: scores.filter((s) => s >= 0.15).length
  };
}


// 给 scripts 的薄 CLI 用到的内部件（对外主接口见上面的 export）
export { sentencesOf, withWriteLock, saveEpisodes, fileOf };
