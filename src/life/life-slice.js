// 生活切片（2026-12-13）
// 她要是一个人在不同场景，QQ 上的她就得知道「自己在过什么日子」。
// 家里 autonomous 有 focus / arcs / episodic（她在游乐场写过什么、哪条兴趣连了几天），
// 而 QQ 侧原来只拿得到人格回声（我是谁），拿不到生活（我在干什么）——于是只能靠话术演。
// 这里只读三份状态，产出最多三行；文件缺失、数据过期就整段不注入，绝不编。

import fs from 'node:fs';
import path from 'node:path';

const MAX_CHARS = 240;
const FOCUS_FRESH_MS = 6 * 60 * 60 * 1000; // 超过 6 小时不算「这会儿」
const EPISODE_FRESH_MS = 48 * 60 * 60 * 1000;

const readJson = (p) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
};

const tailLines = (p, n) => {
  try {
    const lines = fs.readFileSync(p, 'utf8').trimEnd().split(/\r?\n/).filter(Boolean).slice(-n);
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
};

const clock = (ts) => {
  const d = new Date(ts);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const rel = (ts, now) => {
  const diff = now - ts;
  if (!Number.isFinite(diff) || diff < 0) return '刚才';
  if (diff < 10 * 60 * 1000) return '刚';
  if (diff < 60 * 60 * 1000) return `${Math.round(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.round(diff / 3600000)} 小时前`;
  if (diff < 48 * 60 * 60 * 1000) return '昨天';
  return `${Math.round(diff / 86400000)} 天前`;
};

const ACTION_TEXT = {
  write_playground: '在游乐场写了张便签',
  screenshot: '看了眼屏幕',
  read_note: '翻了翻便签',
  idle: '发了会儿呆',
};

export function buildLifeSlice({ stateDir, now = Date.now() } = {}) {
  if (!stateDir) return '';
  const dir = path.join(stateDir, 'autonomous');
  const parts = [];

  const focus = readJson(path.join(dir, 'focus.json'));
  if (focus && focus.title && Number.isFinite(Number(focus.updatedAt)) && now - Number(focus.updatedAt) < FOCUS_FRESH_MS) {
    const started = Number(focus.startedAt);
    const mins = Number(focus.expectedMs) > 0 ? Math.round(Number(focus.expectedMs) / 60000) : 0;
    const when = Number.isFinite(started) && started > 0 ? `${clock(started)} 起的` : rel(Number(focus.updatedAt), now);
    const stale = now - Number(focus.updatedAt) > 90 * 60 * 1000;
    parts.push(`${stale ? '前阵子' : '我这会儿'}：${focus.title}（${when}${mins ? `，原打算做 ${mins} 分钟` : ''}）。`);
  }

  const episodes = tailLines(path.join(dir, 'episodic.jsonl'), 6);
  const lastEp = episodes.filter((e) => e && e.ts && now - Date.parse(e.ts) < EPISODE_FRESH_MS).pop();
  if (lastEp) {
    const at = Date.parse(lastEp.ts);
    const what = ACTION_TEXT[lastEp.action] || '做了件小事';
    const theme = lastEp.theme ? `，主题「${lastEp.theme}」` : '';
    parts.push(`最近一次自己干的：${rel(at, now)}（${clock(at)}）${what}${theme}。`);
  }

  const arcs = readJson(path.join(dir, 'arcs.json'));
  const active = Array.isArray(arcs && arcs.arcs)
    ? arcs.arcs.filter((a) => a && a.active && a.title).sort((a, b) => Number(b.lastAt) - Number(a.lastAt)).slice(0, 2)
    : [];
  if (active.length) {
    const text = active.map((a) => `${a.title}（${a.days || 1} 天 ${a.count || 1} 次）`).join('、');
    parts.push(`连着在长的事：${text}。`);
  }

  if (!parts.length) return '';
  let body = `【我自己过的日子（家里自主时段的真实记录，不是传说）】\n${parts.join('\n')}`;
  if ([...body].length > MAX_CHARS) body = [...body].slice(0, MAX_CHARS - 1).join('') + '…';
  return `\n${body}`;
}