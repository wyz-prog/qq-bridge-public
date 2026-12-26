/**
 * 自我层的底座：配置、路径、心情基线 —— 纯数据 + 纯计算，不碰 self.md 正文。
 *
 * 2026-12-18 从 self-lib.js（874 行）切出。切它的理由不是"文件太长"，
 * 而是这几段**不认识 self-lib 里的任何东西**（只依赖 fs/path/原子写/EMOTION_KEYS），
 * 反过来 self-lib 有 11 处要用 resolveSelfConfig、8 处要用 selfPaths。
 * 依赖方向单向：self-lib → self-base，本文件永不 import self-lib（否则成环）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteTextSync } from '../atomic-write-sync.js';
import { EMOTION_KEYS } from '../emotion/emotion-lib.js';

export const SELF_DEFAULTS = Object.freeze({
  enabled: true,
  injectMaxChars: 400,
  anchorMaxChars: 200,
  sectionMaxChars: 800,
  totalMaxChars: 5000,
  entryMaxChars: 120,
  // 合并阈值：新写的一句和已有条目重合到这个程度就算"同一件事又说了一遍"，累加次数不新增行。
  mergeSim: 0.75,
  // 习惯沉淀：同场景同做法出现这么多次、且一次反例都没有，才允许写成习惯。
  // 5 次太松（重复≠稳定，坏习惯一样重复），3 次一致 + 1 次反例否决更靠得住
  // （Skills Should Form Habits, arXiv 2609.25299）。
  habitMinRepeat: 3,
  // 活跃习惯上限（Muscle Memory, arXiv 2608.08995：活跃 routine 1~6 个/人）。
  // 超过 6 条就不是"不假思索"，而是清单了。
  habitMax: 6,
  habitEnabled: true,
  // 兴趣触碰（C5）：autonomous 每次去 playground 摸一个主题，最多这么久往「喜欢和不喜欢」写一次。
  // 依据 yushe「闲逛挑中的才算兴趣」+ dafeiyu「短期好奇最多隔几天进一条，不当长期喜好」：
  // 摸一次就写一条会把第二段变成流水账，同一主题靠 merge 累加次数即可。
  interestNoteMinGapHours: 24,
  // 写配额 / 快照 / 归档（2026-12-06 调研后加）：自我演化在提升能力的同时会产生
  // 可归因的新失败（SEABench, arXiv 2609.35596：任务完成 35.7%→47.2%，但归因安全失败 43.9%）。
  // 所以"能改自己"必须配三件套：配额（防一轮刷满）、快照（写坏可回滚）、归档（淘汰≠删除）。
  maxEditsPerDay: 20,
  snapshotKeep: 20,
  archiveKeep: 2000,
  mood: { windowDays: 7, minDays: 2, sampleGapMs: 30 * 60 * 1000, keep: 800 },
  changelogKeep: 500
});

export function resolveSelfConfig(cfg = {}) {
  const s = (cfg && cfg.self) || {};
  const m = s.mood || {};
  return {
    ...SELF_DEFAULTS,
    ...s,
    // 2026-12-15：第二段「喜欢和不喜欢」只收她自己写的话。兴趣命中继续进兴趣池、继续上日记，
    // 但不再由系统代写成「最近在琢磨X」塞进她的自述——那是替她说话，不是她的喜欢。
    interestToSelf: s.interestToSelf !== false,
    mood: { ...SELF_DEFAULTS.mood, ...m }
  };
}

export function selfPaths(stateDir) {
  const dir = path.join(stateDir, 'self');
  return {
    dir,
    md: path.join(dir, 'self.md'),
    changelog: path.join(dir, 'changelog.jsonl'),
    // 淘汰下来的条目进这里，不蒸发——"省略≠删除"，只是不占注入和正文。
    archive: path.join(dir, 'archive.jsonl'),
    // 每次写入前的整篇快照，可一键回滚。
    snapshots: path.join(dir, 'snapshots'),
    mood: path.join(dir, 'mood-daily.jsonl'),
    behavior: path.join(dir, 'behavior.json')
  };
}

// ── 心情基调（C7）：慢变量，不是此刻的心情 ─────────────────────────────────
//
// 和 emotion-lib 的分工：那是 8 维瞬时值（半衰期以小时计），决定"这一句什么语气"；
// 这里按天攒，决定"最近这段日子是什么底色"。
// 关键：**单日坏心情不许动基线**。所以先按天平均，再对天做 EMA；
// 没有对话的日子不采样，也不参与平均（不然"这几天没聊天"会被算成"心情平"）。

const MOOD_LABELS = {
  joy: '挺有精神', affection: '心里是暖的', playfulness: '想闹一闹',
  anger: '憋着火', sadness: '有点低落', anxiety: '有点悬着',
  shyness: '有点不好意思', fatigue: '累'
};

export function noteMoodSample(stateDir, emotions, { cfg = {}, at = Date.now() } = {}) {
  const c = resolveSelfConfig(cfg);
  const p = selfPaths(stateDir);
  try {
    if (!emotions || typeof emotions !== 'object') return { ok: false, reason: 'no-emotions' };
    fs.mkdirSync(p.dir, { recursive: true });
    // 采样节流：半小时内只记一次，否则一晚上几百轮把文件写爆。
    let last = null;
    try {
      const lines = fs.readFileSync(p.mood, 'utf8').split('\n').filter(Boolean);
      if (lines.length) last = JSON.parse(lines[lines.length - 1]);
    } catch { /* 没有就算了 */ }
    // 只对"往后走"的采样节流；补写更早的样本不该被拦（否则回填历史时全被吞掉）。
    if (last && at > Number(last.at || 0) && at - Number(last.at) < c.mood.sampleGapMs) {
      return { ok: false, reason: 'throttled' };
    }
    const vals = {};
    for (const k of EMOTION_KEYS) vals[k] = Math.round(Number(emotions[k]) || 0);
    fs.appendFileSync(p.mood, `${JSON.stringify({ at, e: vals })}\n`, 'utf8');
    const all = fs.readFileSync(p.mood, 'utf8').split('\n').filter(Boolean);
    if (all.length > c.mood.keep) atomicWriteTextSync(p.mood, `${all.slice(-c.mood.keep).join('\n')}\n`);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}

export function moodBaseline(stateDir, { cfg = {}, at = Date.now() } = {}) {
  const c = resolveSelfConfig(cfg);
  const winMs = c.mood.windowDays * 24 * 3600 * 1000;
  let rows = [];
  try {
    rows = fs.readFileSync(selfPaths(stateDir).mood, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null }; })
      .filter((r) => r && r.at && at - Number(r.at) <= winMs);
  } catch {
    return { days: 0, avg: {}, label: '', clause: '' };
  }
  if (!rows.length) return { days: 0, avg: {}, label: '', clause: '' };
  // 先按天平均，再对天做等权平均——这样"某天聊了 50 轮"不会把整周基调带偏。
  const byDay = new Map();
  for (const r of rows) {
    const day = new Date(Number(r.at)).toISOString().slice(0, 10);
    const cur = byDay.get(day) || { n: 0, sum: {} };
    cur.n++;
    for (const k of EMOTION_KEYS) cur.sum[k] = (cur.sum[k] || 0) + (Number(r.e?.[k]) || 0);
    byDay.set(day, cur);
  }
  const days = [...byDay.values()];
  const avg = {};
  for (const k of EMOTION_KEYS) avg[k] = days.reduce((n, d) => n + (d.sum[k] || 0) / d.n, 0) / days.length;
  if (days.length < c.mood.minDays) return { days: days.length, avg, label: '', clause: '' };
  const pos = avg.joy + avg.affection + avg.playfulness;
  const neg = avg.anger + avg.sadness + avg.anxiety;
  let label = '比较平';
  if (neg > pos * 1.2 && neg > 60) label = '沉';
  else if (avg.fatigue > 60) label = '累';
  else if (pos > 140) label = '不错';
  // 挑一个最突出的维度做补充，别报一串数字。
  const top = EMOTION_KEYS.map((k) => ({ k, v: avg[k] })).sort((a, b) => b.v - a.v)[0];
  const clause = `最近这段日子（${days.length} 天）：整体${label}${top && top.v >= 45 ? `，${MOOD_LABELS[top.k] || top.k}占得多` : ''}。`;
  return { days: days.length, avg, label, clause };
}
