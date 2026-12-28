/**
 * 投影层：从 activity.jsonl 算出"她此刻的账"，一并算出一段短的 brief 给唤醒用。
 *
 * 铁律（ESAA-Conversational 表 1）：
 *   activity.jsonl 是真相；state.md / commitments.md / index.json 全是**可重建的投影，不许手改**。
 * 所以这里所有输出都只依赖日志内容，不含"现在几点""几分钟前"这类相对时间——
 * 同样的日志重算两次，必须逐字一致（有测试卡着）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteTextSync } from '../atomic-write-sync.js';
import { venueOf } from '../bridge-pure-utils-misc.js';
import { readSelfEvents, reduceSelf, selfLogPaths } from './self-log.js';

const LOCK_STALE_MS = 15 * 1000;

// 固定 +08:00 输出，别让"换台机器/换时区"改变投影文本。
function fmtTime(ts) {
  const n = Number(ts) || 0;
  if (!n) return '—';
  const d = new Date(n + 8 * 3600 * 1000);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function placeLabel(place) {
  const s = String(place || '');
  const v = venueOf(s);
  if (v.isGroup) return `群 ${s.slice(6)}`;
  if (v.isPrivate) return `私聊 ${s.slice(8)}`;
  return s || '不知道哪';
}

function renderStateMd(state = {}) {
  const lines = [];
  lines.push('# 我此刻的账');
  lines.push('');
  lines.push('> 从 activity.jsonl 算出来的，别手改；日志才是真相。');
  lines.push('');
  const places = Object.values(state.places || {}).sort((a, b) => Number(b.lastAt) - Number(a.lastAt));
  if (state.currentPlace) lines.push(`- 现在在：${placeLabel(state.currentPlace)}`);
  if (state.lastAt) lines.push(`- 最后有动静：${fmtTime(state.lastAt)}`);
  if (places.length) {
    lines.push('- 最近待过的地方：');
    for (const p of places.slice(0, 6)) {
      const who = p.lastWho ? `${p.lastWho}：` : '';
      lines.push(`  - ${placeLabel(p.place)} · ${p.count} 条 · ${fmtTime(p.lastAt)} · ${who}「${String(p.lastText || '').slice(0, 60)}」`);
    }
  }
  const open = (state.commitments || []).filter((x) => !x.doneAt);
  lines.push('');
  lines.push('## 我答应过、还没做完的');
  if (!open.length) lines.push('- 没有（空的也是账）');
  for (const x of open.slice(0, 12)) {
    lines.push(`- [ ] ${x.text}（${fmtTime(x.madeAt)} · ${placeLabel(x.place)}${x.due ? ` · 说了 ${x.due}` : ''}）`);
  }
  lines.push('');
  lines.push('## 最近发生（最新 8 条）');
  const recent = (state.recent || []).slice(-8);
  if (!recent.length) lines.push('- 还没有记录');
  for (const r of recent) {
    const tag = r.kind === 'turn.out' ? '我说' : r.kind === 'turn.in' ? `${r.who || '有人'}说` : '记一笔';
    lines.push(`- ${fmtTime(r.at)} ${placeLabel(r.place)} · ${tag}：${String(r.text || '').slice(0, 80)}`);
  }
  lines.push('');
  return `${lines.join('\n')}`;
}

function renderCommitmentsMd(state = {}) {
  const all = state.commitments || [];
  const open = all.filter((x) => !x.doneAt);
  const done = all.filter((x) => x.doneAt);
  const lines = ['# 我答应过的事', '', '> 从日志算出来的。答应就落一行，做完销一行。', ''];
  lines.push(`## 没做完（${open.length}）`);
  if (!open.length) lines.push('- 无');
  for (const x of open) lines.push(`- [ ] ${x.text} ｜应于 ${fmtTime(x.madeAt)} 在${placeLabel(x.place)}${x.due ? ` ｜说了 ${x.due}` : ''}`);
  lines.push('');
  lines.push(`## 做完了（${done.slice(-30).length}）`);
  if (!done.length) lines.push('- 无');
  for (const x of done.slice(-30)) lines.push(`- [x] ${x.text} ｜${fmtTime(x.madeAt)} → ${fmtTime(x.doneAt)}`);
  lines.push('');
  return `${lines.join('\n')}`;
}

function buildBrief(state = {}, { maxChars = 600 } = {}) {
  const parts = [];
  const places = Object.values(state.places || {}).sort((a, b) => Number(b.lastAt) - Number(a.lastAt));
  if (state.lastAt) {
    const p = places[0];
    parts.push(`最后一次动静 ${fmtTime(state.lastAt)}（${p ? placeLabel(p.place) : '哪里都算'}）`);
  }
  if (places.length > 1) {
    parts.push(`最近待过 ${places.length} 个地方：${places.slice(0, 4).map((p) => `${placeLabel(p.place)} ${p.count} 条`).join('、')}`);
  }
  const open = (state.commitments || []).filter((x) => !x.doneAt);
  if (open.length) parts.push(`欠着 ${open.length} 件：${open.slice(0, 3).map((x) => x.text).join('；')}`);
  // 挂太久的账单独拎出来说一句，比列总数更能让她想起"这事我拖了"
  const stale = state.stale || [];
  if (stale.length) parts.push(`有一件挂了 ${stale[0].hours} 小时还没销：${String(stale[0].text || '').slice(0, 40)}`);
  const last = (state.recent || []).slice(-1)[0];
  if (last) parts.push(`刚才 ${placeLabel(last.place)} ${last.kind === 'turn.out' ? '我说' : `${last.who || '有人'}说`}「${String(last.text || '').slice(0, 50)}」`);
  let s = parts.join('；');
  if (!s) s = '账本还是空的';
  if (s.length > maxChars) s = `${s.slice(0, maxChars - 1)}…`;
  return s;
}

function sha1(text) {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16);
}

function acquireLock(lockFile) {
  try {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  } catch { /* ignore */ }
  try {
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
    return true;
  } catch {
    try {
      const st = fs.statSync(lockFile);
      if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        fs.unlinkSync(lockFile);
        fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
        return true;
      }
    } catch { /* 锁文件刚好被别人删了，再试一次 */ }
    return false;
  }
}

// 只为了 mkdir，别让 path.dirname 引入额外 import 混乱
function releaseLock(lockFile) {
  try { fs.unlinkSync(lockFile); } catch { /* 已经没了就算了 */ }
}

/**
 * 重算全部投影。返回 {ok, files, counts, hash}。
 * 幂等：同样的日志跑两次，state.md / commitments.md 逐字一致。
 */
export function projectSelf(stateDir, { events = null, now = Date.now() } = {}) {
  const p = selfLogPaths(stateDir);
  if (!acquireLock(p.projectLock)) return { ok: false, reason: 'locked' };
  try {
    const rows = events || readSelfEvents(stateDir, { limit: 0 });
    const state = reduceSelf(rows, { now });
    const stateMd = renderStateMd(state);
    const commitmentsMd = renderCommitmentsMd(state);
    const brief = buildBrief(state);
    const hash = sha1(`${stateMd}\n---\n${commitmentsMd}`);
    const index = {
      generatedAt: now,
      total: rows.length,
      lastEventId: rows.length ? rows[rows.length - 1].id : '',
      counts: state.counts,
      places: Object.values(state.places).map((x) => ({ place: x.place, count: x.count, lastAt: x.lastAt })),
      openCommitments: state.commitments.filter((x) => !x.doneAt).length,
      stale: state.stale || [],
      brief,
      hash
    };
    fs.mkdirSync(p.dir, { recursive: true });
    atomicWriteTextSync(p.stateMd, stateMd);
    atomicWriteTextSync(p.commitmentsMd, commitmentsMd);
    atomicWriteTextSync(p.indexJson, `${JSON.stringify(index, null, 2)}\n`);
    return { ok: true, files: [p.stateMd, p.commitmentsMd, p.indexJson], counts: state.counts, hash, brief };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  } finally {
    releaseLock(p.projectLock);
  }
}

/** 给唤醒用：只读 index.json 里的 brief，读不到就返回空串（绝不拖慢唤醒）。 */
export function readSelfBrief(stateDir, { maxChars = 600 } = {}) {
  try {
    const idx = JSON.parse(fs.readFileSync(selfLogPaths(stateDir).indexJson, 'utf8'));
    let s = String(idx?.brief || '');
    if (!s) return '';
    if (s.length > maxChars) s = `${s.slice(0, maxChars - 1)}…`;
    const open = Number(idx?.openCommitments) || 0;
    if (open > 0 && !s.includes('欠着')) s = `${s}（还有 ${open} 件没做完）`;
    return s;
  } catch {
    return '';
  }
}
