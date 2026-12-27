// 逐条对话日档（2026-11-29）
//
// 为什么：记忆库只收每日摘要（每天 200 字）和家会话归档，QQ 群聊一天几千条
// 只活在会话窗口里；睡前写日记时 recentMessages 最多 300 条，早上说的早就滚没了。
// 社区成熟做法（MemMachine / openreverie）都是先把原始 episode 全量落盘，再谈摘要与检索。
// 这里只做两件事：按天 append-only 落盘 + 给出「够短的时间线」；不改摘要、不进 prompt。
//
// 存储：state/chat-days/YYYY-MM-DD.jsonl，一行一条 {t,key,who,text,id?,seq?}
// 只记人话，跳过系统播报（⚠️ 开头）；同一条按 messageId / seq / 时间+文本去重。
import fs from 'node:fs';
import path from 'node:path';

// 2026-12-18：落点改成按需解析。以前是模块级常量，只在进程启动读一次 env，测试夹具
// （audit-bridge-harness 用 os.tmpdir 建临时 state）就算不出来，测试跑起来照样往生产
// D:/qq-bridge/state/chat-days 追加 fixture 行（实测 12-17 一天 955 条）。现在按调用时
// 取：globalThis.__QQ_CHAT_DAY_DIR（夹具注入）→ env → 默认路径。
const DEFAULT_ROOT = 'D:/qq-bridge/state/chat-days';
function root() {
  const over = globalThis.__QQ_CHAT_DAY_DIR;
  if (over) return String(over);
  return process.env.QQ_CHAT_DAY_DIR || DEFAULT_ROOT;
}
const TZ = 'Asia/Shanghai';
const MAX_TEXT = 1500;

let seenDay = '';
const seen = new Set();

export function archiveDir() {
  return root();
}

export function dayOf(ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(Number(ts) || Date.now()));
}

function clockOf(ts) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(Number(ts) || Date.now()));
}

/** 落一条。self=true 表示她发出去的。返回是否真的写入。 */
export function noteMessage(key, msg, { self = false } = {}) {
  if (!/^(private|group):\d+$/.test(String(key || ''))) return false;
  const text = String(msg?.text ?? msg?.plain ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) return false;
  if (/^⚠️/.test(text)) return false; // 系统播报不算她的一天
  const t = Number(msg?.time) || Date.now();
  const day = dayOf(t);
  if (day !== seenDay) { seenDay = day; seen.clear(); }
  const id = msg?.messageId != null ? String(msg.messageId) : '';
  const seq = Number.isSafeInteger(msg?.seq) ? String(msg.seq) : '';
  const dk = `${key}|${id || seq || `${t}:${text.slice(0, 40)}`}`;
  if (seen.has(dk)) return false;
  seen.add(dk);
  const rec = { t, key, who: self ? 'self' : String(msg?.sender || ''), text };
  if (id) rec.id = id;
  if (seq) rec.seq = Number(seq);
  try {
    fs.mkdirSync(root(), { recursive: true });
    fs.appendFileSync(path.join(root(), `${day}.jsonl`), `${JSON.stringify(rec)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 读某一天的全部条目（按时间升序）。 */
export function readDay(day) {
  const file = path.join(root(), `${String(day || '').trim()}.jsonl`);
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && rec.text) out.push(rec);
    } catch { /* 坏行跳过，不阻塞其他 */ }
  }
  return out.sort((a, b) => Number(a.t) - Number(b.t));
}

/** 某天有记录的会话 key 列表（按条数降序）。 */
export function listKeys(day) {
  const map = new Map();
  for (const rec of readDay(day)) map.set(rec.key, (map.get(rec.key) || 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ key, n }));
}

/**
 * 某天某个窗口的时间线（带采样，保证不超 maxChars）。
 * 原则：她自己说的话全留；别人的话均匀抽样，头尾必留。
 */
export function buildTimeline(day, { key = '', maxChars = 6000 } = {}) {
  const all = readDay(day).filter((r) => (key ? r.key === key : true));
  if (!all.length) return { day, key, count: 0, chars: 0, timeline: '' };
  const label = (r) => (r.who === 'self' ? '我' : (r.who || '?'));
  const line = (r) => `${clockOf(r.t)} ${label(r)}：${r.text}`;
  const full = all.map(line).join('\n');
  if (full.length <= maxChars) {
    return { day, key, count: all.length, chars: full.length, timeline: full };
  }
  // 太长：先按字数估一个可容纳的行数，自己说的优先，别人的均匀抽样；最后从中间删，
  // 保证「早上开头」和「刚发生」都在，砍掉的是中间最不独特的闲聊。
  const avgLen = Math.max(20, Math.floor(full.length / all.length));
  const allowed = Math.max(5, Math.floor(maxChars / avgLen));
  const selfRows = all.filter((r) => r.who === 'self');
  const otherRows = all.filter((r) => r.who !== 'self');
  const sampleEven = (arr, n) => {
    if (n >= arr.length) return arr.slice();
    if (n <= 0) return [];
    const step = arr.length / n;
    const out = [];
    for (let i = 0; i < n; i++) out.push(arr[Math.min(arr.length - 1, Math.floor(i * step))]);
    return out;
  };
  const selfQuota = selfRows.length <= Math.max(2, Math.floor(allowed * 0.6))
    ? selfRows.length
    : Math.max(2, Math.floor(allowed * 0.6));
  const pickedSelf = sampleEven(selfRows, selfQuota);
  const pickedOther = sampleEven(otherRows, Math.max(0, allowed - pickedSelf.length));
  const merged = [...pickedSelf, ...pickedOther].sort((a, b) => Number(a.t) - Number(b.t));
  // 头尾必留：抽样可能漏掉当天第一句和最后一句，而这两句最不能丢。
  const firstRow = all[0];
  const lastRow = all[all.length - 1];
  if (!merged.includes(firstRow)) merged.unshift(firstRow);
  if (!merged.includes(lastRow)) merged.push(lastRow);
  merged.sort((a, b) => Number(a.t) - Number(b.t));
  const lines = merged.map(line);
  // 估偏了也不会截掉结尾：从中间往外删，头和尾始终保留。
  const totalLen = () => lines.reduce((n, s) => n + s.length + 1, 0);
  let guard = 0;
  while (totalLen() > maxChars && lines.length > 2 && guard++ < 10000) {
    lines.splice(Math.max(1, Math.floor(lines.length / 2)), 1);
  }
  let text = lines.join('\n');
  if (text.length > maxChars) text = `${text.slice(0, Math.max(0, maxChars - 20))}\n…（略）`;
  return {
    day, key, count: all.length, sampled: lines.length, chars: text.length, timeline: text,
  };
}

/** 清掉超过保留天数的日档（默认 30 天）。 */
export function pruneOldDays(keepDays = 30) {
  let names = [];
  try { names = fs.readdirSync(root()).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)); } catch { return 0; }
  const cutoff = Date.now() - Math.max(7, Number(keepDays) || 30) * 86400_000;
  let removed = 0;
  for (const name of names) {
    const t = Date.parse(`${name.slice(0, 10)}T23:59:59+08:00`);
    if (!Number.isFinite(t) || t >= cutoff) continue;
    try { fs.unlinkSync(path.join(root(), name)); removed++; } catch { /* 单个失败不影响其他 */ }
  }
  return removed;
}
