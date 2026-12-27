// 她的「所在」（2026-12-14）：一个身体同一时刻只能在一个地方。
// 依据：Generative Agents（Park et al. 2023）里 agent 一个时刻只在一个 area，走位要通过移动动作；
// Cognition《Don't Build Multi-Agents》"单一写者"：对外说话这种改变世界的事必须单线程。
// 所以这里管的不是「准不准说」，而是「人在哪儿」——先说一句再走，和真人一样。
import fs from 'node:fs';
import path from 'node:path';

export const WHERE_DEFAULTS = {
  file: 'state/autonomous/where.json',
  start: 'group',         // 初始：在群里（她的常驻地）
  dwellMs: 600000,        // 在一个地方至少待 10 分钟再挪窝（不含被人叫走）
  file0: null
};

export const PLACES = ['room', 'group', 'owner', 'out'];

export const PLACE_TEXT = {
  room: '自己房间',
  group: '群里',
  owner: '老大的对话框里',
  out: '外面（逛网页）'
};

export function resolveWhereConfig(cfg = {}) {
  const r = cfg?.autonomous?.where ?? {};
  const num = (v, d, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  return {
    file: String(r.file || WHERE_DEFAULTS.file),
    start: PLACES.includes(r.start) ? r.start : WHERE_DEFAULTS.start,
    dwellMs: num(r.dwellMs, WHERE_DEFAULTS.dwellMs, 0, 86400000)
  };
}

function wherePath(root, cfg) {
  const c = resolveWhereConfig(cfg);
  return path.isAbsolute(c.file) ? c.file : path.join(root || '', c.file);
}

export function whereAmI({ root = '', cfg = {}, fsImpl = fs, now = Date.now() } = {}) {
  const c = resolveWhereConfig(cfg);
  let rec = null;
  try { rec = JSON.parse(String(fsImpl.readFileSync(wherePath(root, cfg), 'utf8'))); } catch { /* 第一次没有 */ }
  if (!rec || !PLACES.includes(rec.where)) {
    return { where: c.start, since: 0, why: '还没挪过窝', moved: false };
  }
  return {
    where: rec.where,
    since: Number.isFinite(Number(rec.since)) ? Number(rec.since) : Number(now),
    why: String(rec.why || ''),
    moved: false
  };
}

export function moveTo({ root = '', cfg = {}, to = '', why = '', now = Date.now(), fsImpl = fs } = {}) {
  if (!PLACES.includes(to)) return { moved: false, where: '', reason: 'bad-place' };
  const cur = whereAmI({ root, cfg, fsImpl, now });
  if (cur.where === to) return { moved: false, from: cur.where, to, since: cur.since, why };
  const rec = { where: to, since: Number(now), why: String(why || '').slice(0, 120) };
  const f = wherePath(root, cfg);
  try {
    fsImpl.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.tmp-${process.pid}`;
    fsImpl.writeFileSync(tmp, JSON.stringify(rec));
    fsImpl.renameSync(tmp, f);
  } catch { return { moved: false, from: cur.where, to, reason: 'write-failed' }; }
  return { moved: true, from: cur.where, to, since: rec.since, why: rec.why };
}

/** 走的时候说一句（真人不会一声不响就消失）。同地不吭声。 */
export function departureLine(from = '', to = '') {
  if (!from || from === to) return '';
  if (to === 'owner') return '老大找我了，群里先不聊，我过去一下～';
  if (to === 'group') return '我回来了，刚在老大那儿。';
  if (to === 'out') return '我出去转一圈，看看网上有什么。';
  if (to === 'room') return '我回屋待会儿。';
  return '';
}

/**
 * 被叫走 / 自己回去：算出这一刻她该在哪，必要时挪过去并给一句转场话。
 * privateBusyAt：老大最近一条私聊的时间戳（有人叫她，她就过去）。
 */
export function settleWhere({ root = '', cfg = {}, now = Date.now(), privateBusyAt = null, fsImpl = fs } = {}) {
  const _c = resolveWhereConfig(cfg);
  const cur = whereAmI({ root, cfg, fsImpl, now });
  // 头一回：把她现在站的地方记下来（之后就有"我一直在这"的连续性）。
  if (!cur.since) {
    try {
      const f = wherePath(root, cfg);
      fsImpl.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.tmp-${process.pid}`;
      fsImpl.writeFileSync(tmp, JSON.stringify({ where: cur.where, since: Number(now), why: '第一次记下自己在哪' }));
      fsImpl.renameSync(tmp, f);
    } catch { /* 记不下也不妨碍她活着 */ }
  }
  const invited = (privateBusyAt && typeof privateBusyAt === 'object') ? privateBusyAt : { awaiting: false };
  // 被叫走：有人找她，她过去（其实等于真人被打断，但这是"有事"，不是"必须待多久"）。
  if (invited && invited.awaiting && cur.where !== 'owner') {
    const mv = moveTo({ root, cfg, to: 'owner', why: '老大发了私聊，还没回', now, fsImpl });
    return { ...mv, where: 'owner', line: mv.moved ? departureLine(cur.where, 'owner') : '' };
  }
  // 回完了就走：不看她在这儿待了多久，只看她是不是还欠一句回复。
  if (cur.where === 'owner' && !invited.awaiting) {
    const mv = moveTo({ root, cfg, to: 'group', why: '回完了，去群里', now, fsImpl });
    return { ...mv, where: 'group', line: mv.moved ? departureLine('owner', 'group') : '' };
  }
  return { moved: false, where: cur.where, since: cur.since, line: '' };
}

/** 在这个地方能不能对外说话：人在群才在群里说话，在别处就不在这儿说。 */
export function canSpeakAt(where = '', place = 'group') {
  return String(where) === String(place);
}

const T = (h, m, s, now) => {
  const d = new Date(Number(now));
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, s).getTime();
};

/**
 * 她跟老大的私聊还欠不欠一句回复（2026-12-14，事件驱动，不看时长）。
 * 数据源：state/qq-activity.log —— 入站行带「消息已入未读」，她自己发出去的行（表情/回复）不带。
 * 判法：最后一条入站比最后一条"她说过话"更晚 ⇒ 还欠回复（她该过去）。
 * 读不到 / 解析失败一律当"不欠"（宁可让她回群，也别拿计时器冒充判断）。
 */
export function privateTurn({ root = '', now = Date.now(), file = 'state/qq-activity.log', fsImpl = fs, key = 'private:' } = {}) {
  const f = path.isAbsolute(file) ? file : path.join(root || '', file);
  let lines = [];
  try { lines = String(fsImpl.readFileSync(f, 'utf8')).split(/\r?\n/); } catch { return { awaiting: false, lastInAt: 0, lastOutAt: 0 }; }
  let lastInAt = 0;
  let lastOutAt = 0;
  // 只看今天的 400 行（日志只有时分秒，跨零点没法可靠还原）
  for (const line of lines.slice(-400)) {
    const m = line.match(new RegExp(`^\\[(\\d{2}):(\\d{2}):(\\d{2})\\]\\s+${key}`));
    if (!m) continue;
    const at = T(Number(m[1]), Number(m[2]), Number(m[3]), now);
    if (at > Number(now) + 120000) continue;      // 跨零点残留
    const body = line.slice(line.indexOf(m[0]) + m[0].length);
    if (body.includes('消息已入未读')) { if (at > lastInAt) lastInAt = at; continue; }
    if (/处理出错|模型侧失败|自动重试|换 .* 重试|换档/.test(body)) continue;  // 报错不是"她说过话"
    if (at > lastOutAt) lastOutAt = at;            // 其余（发消息、发表情、已回）都算她说过了
  }
  return { awaiting: lastInAt > lastOutAt, lastInAt, lastOutAt };
}