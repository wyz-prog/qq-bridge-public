// 积压唤醒队列的折叠/过期逻辑测试（2026-10-29）
// 复刻 bridge.js 中 enqueuePendingWakeReasonV2 + replayPendingWakeReasonsV2 的判定，
// 防止「繁忙期积压 20 条 → 每回合只补一条 → 半小时前的旧唤醒被反复重放」回归。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { retainSeenSeqs } from '../src/repeat-guard.js';
import { readAllSrc } from './_src-all.mjs';
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const TTL = 10 * 60 * 1000;
const PRIORITY = {
  private: 100, atMention: 90, feed: 85, beg: 85, question: 80,
  speaker: 75, nameMention: 70, keyword: 60, anyMessage: 50,
  replyCheck: 40, timeout: 30, proactiveCheck: 20, morningRitual: 15
};
const TIMER = new Set(['timeout', 'replyCheck', 'proactiveCheck', 'bootstrap', 'admin', 'morningRitual']);
const isTimer = (r) => TIMER.has(String(r ?? '').split(':')[0]);
const priority = (r) => PRIORITY[String(r ?? '').split(':')[0]] ?? 0;

function makeSt() {
  return {
    pendingWakeReasons: [],
    unread: [],
    lastUnreadSeq: 0,
    lastReadThroughSeq: 0,
    modelSeenSeqs: new Set()
  };
}
function readThrough(st) {
  let through = st.lastReadThroughSeq || 0;
  const seqs = st.unread.map((m) => m.seq).filter((n) => Number.isSafeInteger(n) && n > 0);
  const lowest = seqs.length ? Math.min(...seqs) : Infinity;
  const reachable = (seq) => st.modelSeenSeqs.has(seq) || (seq < lowest && seq <= st.lastUnreadSeq);
  while (through < st.lastUnreadSeq && reachable(through + 1)) through += 1;
  return through;
}
function enqueue(st, reason, seq, now = Date.now()) {
  st.pendingWakeReasons = st.pendingWakeReasons.filter((r) => {
    if (!r || typeof r !== 'object') return false;
    if (isTimer(r.reason)) return true;
    const at = Number(r.at) || 0;
    return at > 0 && now - at <= TTL;
  });
  const hit = st.pendingWakeReasons.find((r) => r.reason === reason);
  if (hit) {
    hit.seq = Math.max(Number(hit.seq) || 0, Number(seq) || 0);
    // 2026-11-30：firstAt 是首次入队锚点，不能被后续消息刷新，
    // 否则「刚回过 + 一直来消息」会让排队超时永远不触发。
    hit.firstAt = Number(hit.firstAt) || Number(hit.at) || now;
    hit.at = now;
  } else {
    st.pendingWakeReasons.push({ reason, seq, at: now, firstAt: now });
  }
  if (st.pendingWakeReasons.length > 20) st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
}

// 2026-11-30 C 方案：与 bridge.js 同口径的排队让位判据
const MAX_WAIT = 90 * 1000;
function oldestWait(st, now = Date.now()) {
  let oldest = 0;
  for (const r of st.pendingWakeReasons) {
    if (!r || typeof r !== 'object' || isTimer(r.reason)) continue;
    const t = Number(r.firstAt || r.at) || 0;
    if (t > 0 && (!oldest || t < oldest)) oldest = t;
  }
  return oldest ? now - oldest : 0;
}

// 返回 { wake, timer, expired, dropped }
function replay(st, now = Date.now()) {
  const queue = st.pendingWakeReasons.filter((x) => x && typeof x === 'object');
  st.pendingWakeReasons = [];
  const through = readThrough(st);
  let expired = 0, timeout = false, reply = false, best = null;
  let dropped = 0;
  const consider = (reason, seq) => {
    const p = priority(reason);
    if (!best || p > best.priority || (p === best.priority && seq >= best.seq)) best = { reason, seq, priority: p };
  };
  for (const item of queue) {
    const reason = String(item.reason ?? '');
    const seq = Number(item.seq) || 0;
    const at = Number(item.at) || 0;
    if (isTimer(reason)) {
      const base = reason.split(':')[0];
      if (base === 'timeout') timeout = true;
      else if (base === 'replyCheck') reply = true;
      else if (base !== 'proactiveCheck') consider(reason, seq);
      continue;
    }
    if (!at || now - at > TTL) { expired += 1; dropped += 1; continue; }
    const stillUnread = st.unread.some((m) => Number(m.seq) >= seq);
    if (seq <= through || !stillUnread) { dropped += 1; continue; }
    consider(reason, seq);
  }
  if (best) return { wake: best.reason, timer: null, expired, dropped };
  if (timeout) return { wake: null, timer: 'timeout', expired, dropped };
  if (reply) return { wake: null, timer: 'replyCheck', expired, dropped };
  return { wake: null, timer: null, expired, dropped };
}

console.log('\n【场景1】同一原因在新消息下重复入队 → 只保留最新一条');
{
  const st = makeSt();
  const now = Date.now();
  for (let seq = 1; seq <= 8; seq += 1) enqueue(st, 'anyMessage', seq, now + seq);
  check('队列折叠为 1 条', st.pendingWakeReasons.length === 1, `got ${st.pendingWakeReasons.length}`);
  check('seq 更新为最新', st.pendingWakeReasons[0].seq === 8);
}

console.log('\n【场景2】超过 TTL 的消息唤醒不再补发');
{
  const st = makeSt();
  const now = Date.now();
  st.lastUnreadSeq = 20;
  st.unread = Array.from({ length: 20 }, (_, i) => ({ seq: i + 1 }));
  enqueue(st, 'anyMessage', 19, now - 31 * 60 * 1000);
  const r = replay(st, now);
  check('没有安排唤醒', r.wake === null);
  check('计为过期', r.expired === 1, `got ${r.expired}`);
  check('队列已清空', st.pendingWakeReasons.length === 0);
}

console.log('\n【场景3】10 条积压 → 只唤醒一次且取最高优先级');
{
  const st = makeSt();
  const now = Date.now();
  st.lastUnreadSeq = 30;
  st.unread = Array.from({ length: 30 }, (_, i) => ({ seq: i + 1 }));
  enqueue(st, 'anyMessage', 21, now - 60 * 1000);
  enqueue(st, 'keyword:小鲸鱼', 22, now - 50 * 1000);
  enqueue(st, 'question', 23, now - 40 * 1000);
  enqueue(st, 'atMention', 24, now - 30 * 1000);
  enqueue(st, 'speaker:小明', 25, now - 20 * 1000);
  const r = replay(st, now);
  check('只安排一次唤醒', r.wake === 'atMention', `got ${r.wake}`);
  check('队列一次性清空', st.pendingWakeReasons.length === 0);
}

console.log('\n【场景4】已被当前回合读完的 seq 不再补发');
{
  const st = makeSt();
  const now = Date.now();
  st.lastUnreadSeq = 30;
  st.unread = [{ seq: 30 }];
  st.lastReadThroughSeq = 30;
  enqueue(st, 'question', 25, now);
  const r = replay(st, now);
  check('不补发已处理消息', r.wake === null, `got ${r.wake}`);
}

console.log('\n【场景5】只有 timeout 积压时恢复睡眠定时器');
{
  const st = makeSt();
  const now = Date.now();
  enqueue(st, 'timeout', 10, now - 60 * 60 * 1000);
  const r = replay(st, now);
  check('恢复 timeout 定时器', r.timer === 'timeout');
  check('timeout 不按消息 TTL 丢弃', r.expired === 0, `got ${r.expired}`);
}

console.log('\n【场景6】真实消息与 timeout 同时积压 → 唤醒优先，不死守定时器');
{
  const st = makeSt();
  const now = Date.now();
  st.lastUnreadSeq = 12;
  st.unread = [{ seq: 12 }];
  enqueue(st, 'timeout', 10, now - 60 * 60 * 1000);
  enqueue(st, 'atMention', 12, now - 5000);
  const r = replay(st, now);
  check('按 atMention 唤醒', r.wake === 'atMention', `got ${r.wake}`);
}

console.log('\n【场景7】持续来消息刷新 at，但 firstAt 锚点不刷新 → 排队超时仍成立');
{
  const st = makeSt();
  const now = Date.now();
  enqueue(st, 'private', 1, now - 200 * 1000);
  for (let i = 2; i <= 10; i += 1) enqueue(st, 'private', i, now - 200 * 1000 + i * 15000);
  const item = st.pendingWakeReasons[0];
  check('折叠为 1 条', st.pendingWakeReasons.length === 1);
  check('at 被刷新到最新', now - item.at < 60000, `at 距今 ${Math.round((now - item.at) / 1000)}s`);
  check('firstAt 保留首次到达时间', now - item.firstAt > 190000, `firstAt 距今 ${Math.round((now - item.firstAt) / 1000)}s`);
  check('排队等待按 firstAt 计算仍超 90s', oldestWait(st, now) > MAX_WAIT, `got ${Math.round(oldestWait(st, now) / 1000)}s`);
}

console.log('\n【场景8】定时器类积压不算「消息在等待」，不该触发让位');
{
  const st = makeSt();
  const now = Date.now();
  enqueue(st, 'timeout', 1, now - 200 * 1000);
  check('只有 timeout 时无排队等待', oldestWait(st, now) === 0, `got ${oldestWait(st, now)}`);
}

// 2026-11-30 优化：消掉「排队让位定时器没在真实积压触发过」的局限。
// 镜像 bridge.js:35778 drainPendingWakeV2 的三态判据，再用静态核对证明生产代码真接上了。
function drainDecision(st, now, inflight) {
  const waited = oldestWait(st, now);
  if (!waited) return 'none';
  if (waited < MAX_WAIT) return 'arm';
  if (inflight) return 'defer';
  return 'drain';
}

console.log('\n【场景9】排队超 90s 且无真实在途 → 让位强制回放');
{
  const st = makeSt();
  const now = Date.now();
  enqueue(st, 'private', 1, now - 200 * 1000);
  for (let i = 2; i <= 8; i += 1) enqueue(st, 'private', i, now - 200 * 1000 + i * 20000);
  check('持续来消息仍按 firstAt 判超时', oldestWait(st, now) > MAX_WAIT, `${Math.round(oldestWait(st, now) / 1000)}s`);
  check('无在途 → drain', drainDecision(st, now, false) === 'drain', `got ${drainDecision(st, now, false)}`);
}

console.log('\n【场景10】超 90s 但真在途 → 延后复查，不打断模型');
{
  const st = makeSt();
  const now = Date.now();
  enqueue(st, 'private', 1, now - 200 * 1000);
  check('promptQueues.running → defer', drainDecision(st, now, true) === 'defer');
  check('qq_wait 长轮询 → defer', drainDecision(st, now, 'qq_wait') === 'defer');
}

console.log('\n【场景11】未超 90s → 只挂定时器，不立即让位');
{
  const st = makeSt();
  const now = Date.now();
  enqueue(st, 'private', 1, now - 30 * 1000);
  check('30s 等待 → arm', drainDecision(st, now, false) === 'arm', `got ${drainDecision(st, now, false)}`);
}

console.log('\n【场景12】只有定时器类积压 → 不算消息等待，不触发让位');
{
  const st = makeSt();
  const now = Date.now();
  enqueue(st, 'timeout', 1, now - 200 * 1000);
  check('纯 timeout → none', drainDecision(st, now, false) === 'none', `got ${drainDecision(st, now, false)}`);
}

console.log('\n【场景13】生产代码接线静态核对（防「镜像对、bridge.js 没接」）');
{
  const src = readAllSrc();
  const lines = src.split(/\r?\n/);
  const code = lines.filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const has = (needle) => code.some((l) => l.includes(needle));
  const armCalls = code.filter((l) => l.includes('armPendingWakeDrainV2(key, st);')).length;
  check('firstAt 首次锚点不被刷新', has('existing.firstAt = Number(existing.firstAt) || Number(existing.at) || now;'));
  check('暂存时挂排水定时器', armCalls >= 3, `调用点 ${armCalls} 处`);
  check('排水超时强制回放', has('replayPendingWakeReasonsV2(key, { force: true });'));
  check('在途认 promptQueues', has('q.running || (q.queue && q.queue.length > 0)'));
  // 2026-12-17：函数搬进 stage 后走 scope，正文变成 `return scope.isWaitBusyV2(key);`。
  // 判据不变（在途必须认 qq_wait 的繁忙），只是允许 scope. 前缀。
  check('在途认 qq_wait', code.some((l) => /return\s+(?:scope\.)?isWaitBusyV2\(key\);/.test(l)));
  check('让位前拆软标记', has('dropPendingWakeKey(key);') && has('disarmPendingWakeLease(key);'));
}



// ── 折叠补发「已处理」判据（2026-12-05 回复错位）────────────────────────────
// 复刻 bridge.js replayPendingWakeReasonsV2 的私聊判据。
// 现场：20:41:09 seq2638「怎么谢」到达时会话繁忙→暂存 pendingWakeKey；
// 20:41:21 回复的是上一轮（20:40:47 快照）的绣球花/广西；
// 20:42:41 折叠补发用「回过话」把它判已处理丢掉 → 20:43:14 才补回。
// 根因：readPast 分支只看 repliedAfter，不看 seenByModel——模型从没见过这条。
function handledPrivate({ seq, at, lastAiReplyAt, readThrough, unreadSeqs, modelSeenSeqs, strict = true }) {
  const repliedAfter = Number(lastAiReplyAt) > Number(at) - 8000;
  const stillUnread = (unreadSeqs || []).includes(seq);
  const readPast = seq <= readThrough || !stillUnread;
  const seen = (modelSeenSeqs || []).includes(seq);
  return strict
    ? (repliedAfter && seen)
    : (readPast ? repliedAfter : (repliedAfter && seen));
}
console.log('\n【场景14】私聊「回过话但模型没见过这条」→ 不许判已处理（20:41 回复错位）');
{
  const now = Date.now();
  const at = now - 92 * 1000;            // 20:41:09
  const replied = now - 80 * 1000;       // 20:41:21，回的是上一轮
  check('旧判据会吞掉 seq2638（红：证明 bug 存在）',
    handledPrivate({ seq: 2638, at, lastAiReplyAt: replied, readThrough: 2638, unreadSeqs: [], modelSeenSeqs: [2635, 2636, 2637], strict: false }) === true);
  check('新判据：没见过这条 → 未处理，补唤醒',
    handledPrivate({ seq: 2638, at, lastAiReplyAt: replied, readThrough: 2638, unreadSeqs: [], modelSeenSeqs: [2635, 2636, 2637], strict: true }) === false);
  check('新判据：见过且回过话（且仍在未读）→ 已处理，不重复叫醒',
    handledPrivate({ seq: 2636, at, lastAiReplyAt: replied, readThrough: 2635, unreadSeqs: [2636], modelSeenSeqs: [2636], strict: true }) === true);
  check('新判据：见过且回过话（已被 mark_read 推出未读）→ 已处理',
    handledPrivate({ seq: 2636, at, lastAiReplyAt: replied, readThrough: 2637, unreadSeqs: [], modelSeenSeqs: [2636], strict: true }) === true);
  check('新判据：见过但没回过话 → 未处理，补唤醒',
    handledPrivate({ seq: 2637, at, lastAiReplyAt: at - 60 * 1000, readThrough: 2635, unreadSeqs: [2637], modelSeenSeqs: [2637], strict: true }) === false);
  check('新判据：没见过也没回过话 → 未处理',
    handledPrivate({ seq: 2638, at, lastAiReplyAt: at - 60 * 1000, readThrough: 2638, unreadSeqs: [], modelSeenSeqs: [], strict: true }) === false);
}
console.log('\n【场景16】seq2647 现场复现：mark_read 后 seen 收据不再被清，折叠补发判已处理（23:34~23:37 重复回根修）');
{
  const now = Date.now();
  const at = now - 200 * 1000;           // 23:34:57 seq2647 到达
  const replied = now - 150 * 1000;      // 23:35:46 模型回过（接住了插话）
  // 旧链路：noteModelMessagesV2 按当前 unread 重建 → mark_read 推出 2647 后 seen 被清空
  const oldSeenAfterMarkRead = [2645, 2646, 2647].filter((s) => [].includes(s)); // unread 已空
  check('旧链路：mark_read 后 seen 被清 → seenByModel=false → 误判漏回（红：证明 bug 存在）',
    handledPrivate({ seq: 2647, at, lastAiReplyAt: replied, readThrough: 2647, unreadSeqs: [], modelSeenSeqs: oldSeenAfterMarkRead, strict: true }) === false);
  // 新链路：retainSeenSeqs 保留已读收据（真代码，不是镜像）
  const newSeen = Array.from(retainSeenSeqs({ seen: [2645, 2646, 2647], unreadSeqs: [], retention: 200 }));
  check('新链路：retainSeenSeqs 保留 seq2647 收据',
    newSeen.includes(2647));
  check('新链路：seenByModel=true + 回过话 → 折叠补发判已处理，不再重复唤醒',
    handledPrivate({ seq: 2647, at, lastAiReplyAt: replied, readThrough: 2647, unreadSeqs: [], modelSeenSeqs: newSeen, strict: true }) === true);
  check('新链路：没回过话仍判未处理（不误吞真正漏回）',
    handledPrivate({ seq: 2647, at, lastAiReplyAt: at - 60 * 1000, readThrough: 2647, unreadSeqs: [], modelSeenSeqs: newSeen, strict: true }) === false);
}
console.log('\n【场景15】生产代码接线静态核对（防「镜像对、bridge.js 没接」）');
{
  const src = readAllSrc();
  check('私聊判据收紧为 repliedAfter && seenByModel',
    src.includes('? (repliedAfter && seenByModel)'));
  check('不再有 readPast ? repliedAfter 的宽松分支',
    !src.includes('(readPast ? repliedAfter : (repliedAfter && seenByModel))'));
}

console.log(`
结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
