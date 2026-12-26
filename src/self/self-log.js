/**
 * 她的账本：append-only 活动日志（真相层）。
 *
 * 为什么要这一层（2026-12-19 调研结论）：
 * - 会话只是她待的地方，会话关掉，她不能连"我刚在群里说了啥"都没了。真相必须活在会话外面。
 * - 多会话同时写同一个 state.json 会互相覆盖（agent-graph 设计文档原话：两次写叠上就丢一次）。
 *   这里改成**每个地方一个分片文件**，每行一次 append（O_APPEND 单次写），不抢锁、不丢行。
 * - 真相只追加，派生文件（state.md / commitments.md）一律算出来，不许手改（ESAA-Conversational）。
 *
 * 事件词汇很小，够用就行：turn.in / turn.out / commitment.made / commitment.done /
 * place.enter / place.leave / note。不认识的事件类型只计数、不报错（向前兼容）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SELF_LOG_DEFAULTS = Object.freeze({
  textMaxChars: 800,     // 单条正文上限，保证一行远小于 4KB
  noteMaxChars: 2000,
  readLimit: 5000,
  keepShards: 60,
  // 单个分片涨到 4MB 就滚进 archive/（OpenHands 也把事件拆成单文件，就是怕一份大账越读越慢）
  maxShardBytes: 4 * 1024 * 1024
});

export const SELF_EVENT_TYPES = Object.freeze([
  'turn.in', 'turn.out', 'commitment.made', 'commitment.done',
  'place.enter', 'place.leave', 'note'
]);

export function selfLogPaths(stateDir) {
  const dir = path.join(stateDir, 'self');
  return {
    dir,
    activityDir: path.join(dir, 'activity'),
    stateMd: path.join(dir, 'state.md'),
    commitmentsMd: path.join(dir, 'commitments.md'),
    indexJson: path.join(dir, 'index.json'),
    projectLock: path.join(dir, 'project.lock')
  };
}

function shardName(place) {
  const s = String(place || 'self').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${s || 'self'}.jsonl`;
}

// 时间有序、不撞车：毫秒 base36 打头，后面跟随机尾巴。
let lastIdMs = 0;
export function newEventId(at = Date.now()) {
  const ms = Math.max(Number(at) || Date.now(), lastIdMs);
  lastIdMs = ms;
  return `${ms.toString(36).padStart(9, '0')}-${crypto.randomBytes(4).toString('hex')}`;
}

function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

/**
 * 追加一条事件。失败只返回 {ok:false}，绝不抛给调用方（收发消息不能被账本拖垮）。
 */
export function appendSelfEvent(stateDir, ev = {}, { cfg = {} } = {}) {
  const c = { ...SELF_LOG_DEFAULTS, ...(cfg.selfLog || {}) };
  try {
    const type = String(ev.event || '').trim();
    if (!type) return { ok: false, reason: 'no-event' };
    const at = Number(ev.at) || Date.now();
    const place = String(ev.place || 'self');
    const max = type === 'note' ? c.noteMaxChars : c.textMaxChars;
    const row = {
      id: ev.id || newEventId(at),
      ts: at,
      event: type,
      place,
      actor: String(ev.actor || (type === 'turn.in' ? 'human' : 'self')),
      ...(ev.who ? { who: clip(ev.who, 40) } : {}),
      ...(ev.text ? { text: clip(ev.text, max) } : {}),
      // 重要度 1~5：检索时跟"新鲜度""相关度"一起算分（Generative Agents 的三信号打分，本地化版）。
      ...(Number(ev.w) > 0 ? { w: Math.min(5, Math.max(1, Math.round(Number(ev.w)))) } : {}),
      ...(ev.ref ? { ref: String(ev.ref) } : {}),
      ...(ev.due ? { due: String(ev.due) } : {}),
      ...(ev.src ? { src: String(ev.src) } : {})
    };
    const p = selfLogPaths(stateDir);
    fs.mkdirSync(p.activityDir, { recursive: true });
    const file = path.join(p.activityDir, shardName(place));
    // 分片涨到上限就滚进 archive/：真相不丢，也别让单个文件越读越慢。
    try {
      const st = fs.statSync(file);
      if (st.size > c.maxShardBytes) {
        fs.mkdirSync(path.join(p.activityDir, 'archive'), { recursive: true });
        fs.renameSync(file, path.join(p.activityDir, 'archive', `${shardName(place).replace(/\.jsonl$/, '')}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jsonl`));
      }
    } catch { /* 文件还不存在/滚动失败：照常追加，别挡记账 */ }
    // 单次 append，O_APPEND：并发写同一个分片也不会截断别人的行。
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
    return { ok: true, event: row };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}

function parseShard(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && row.id && row.event) out.push(row);
    } catch { /* 坏行跳过，坏一行不能废掉整本账 */ }
  }
  return out;
}

/**
 * 读全部分片、按时间合并、按 id 去重。
 * 不去重的话，同一条被两个入口写两次（比如补历史 + 实时）就会重复。
 */
export function readSelfEvents(stateDir, { limit = SELF_LOG_DEFAULTS.readLimit, since = 0, place = '' } = {}) {
  const p = selfLogPaths(stateDir);
  let files = [];
  try {
    for (const f of fs.readdirSync(p.activityDir)) {
      const fp = path.join(p.activityDir, f);
      if (f.endsWith('.jsonl')) { files.push(fp); continue; }
      // 滚进 archive 的也是真相，读全量时必须一起读
      if (f === 'archive') {
        for (const g of fs.readdirSync(fp)) if (g.endsWith('.jsonl')) files.push(path.join(fp, g));
      }
    }
  } catch { return []; }
  const seen = new Set();
  const rows = [];
  for (const f of files) {
    for (const row of parseShard(f)) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      if (since && Number(row.ts) < since) continue;
      if (place && String(row.place) !== place) continue;
      rows.push(row);
    }
  }
  rows.sort((a, b) => (Number(a.ts) - Number(b.ts)) || String(a.id).localeCompare(String(b.id)));
  return limit > 0 ? rows.slice(-limit) : rows;
}

/**
 * 把事件折叠成"她此刻的账"。纯函数，不碰磁盘，方便测。
 */
export function reduceSelf(events = [], { now = Date.now() } = {}) {
  const state = {
    counts: {},
    places: {},
    recent: [],
    commitments: [],
    currentPlace: '',
    lastAt: 0
  };
  for (const ev of events) {
    const type = String(ev.event);
    state.counts[type] = (state.counts[type] || 0) + 1;
    const at = Number(ev.ts) || 0;
    if (at > state.lastAt) state.lastAt = at;
    const place = String(ev.place || 'self');
    if (type === 'turn.in' || type === 'turn.out' || type === 'note') {
      const rec = state.places[place] || { place, lastAt: 0, count: 0, lastText: '', lastWho: '' };
      rec.count += 1;
      if (at >= rec.lastAt) {
        rec.lastAt = at;
        rec.lastText = String(ev.text || '');
        rec.lastWho = String(ev.who || (type === 'turn.out' ? '我' : ''));
      }
      state.places[place] = rec;
      state.recent.push({ kind: type, place, at, who: rec.lastWho, text: String(ev.text || '') });
    } else if (type === 'commitment.made') {
      state.commitments.push({
        id: String(ev.id), text: String(ev.text || ''), place,
        madeAt: at, due: ev.due ? String(ev.due) : '', doneAt: 0
      });
    } else if (type === 'commitment.done') {
      const ref = String(ev.ref || '');
      const target = state.commitments.find((x) => !x.doneAt && (x.id === ref));
      if (target) target.doneAt = at;
    } else if (type === 'place.enter') {
      state.currentPlace = place;
    } else if (type === 'place.leave') {
      if (state.currentPlace === place) state.currentPlace = '';
    }
  }
  // 只留最近 8 条做投影，全量留给检索
  state.recent = state.recent.slice(-8);
  // 挂太久没销的账（12 小时以上）：不写进 state.md（那要保持逐字可重算），
  // 只给 index.json 的 brief 和 self_state 工具用，让她自己看见"这事我拖了"。
  state.stale = state.commitments
    .filter((x) => !x.doneAt && now - Number(x.madeAt) > 12 * 3600 * 1000)
    .map((x) => ({ id: x.id, text: x.text, madeAt: x.madeAt, hours: Math.round((now - x.madeAt) / 3600000) }));
  return state;
}

/**
 * 在她自己的账里找东西：关键词命中 + 新鲜度 + 重要度，三路加起来排。
 * （Generative Agents 的 recency/relevance/importance；这里 relevance 用字面命中代替，本地不烧模型。）
 */
export function searchSelfEvents(stateDir, { query = '', limit = 8, now = Date.now() } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const rows = readSelfEvents(stateDir, { limit: 0 });
  const scored = [];
  for (const r of rows) {
    const text = String(r.text || '');
    const hit = text.includes(q) ? 2 : 0;
    if (!hit) continue;
    const hours = Math.max(0, (now - Number(r.ts)) / 3600000);
    const recency = Math.exp(-hours / 72);           // 三天半衰
    const importance = (Number(r.w) || 1) / 5;
    scored.push({ row: r, score: hit * 2 + recency * 0.5 + importance * 1.5 });
  }
  scored.sort((a, b) => b.score - a.score || Number(b.row.ts) - Number(a.row.ts));
  return scored.slice(0, limit).map((x) => ({ ...x.row, _score: Number(x.score.toFixed(3)) }));
}

export function selfLogStats(stateDir) {
  const rows = readSelfEvents(stateDir, { limit: 0 });
  return { total: rows.length, first: rows[0]?.ts || 0, last: rows[rows.length - 1]?.ts || 0 };
}
