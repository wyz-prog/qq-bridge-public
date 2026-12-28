// 共享运行态真相（single source of truth）——「一个她、四个场所」的地基（2026-12-05）。
//
// 背景：小吉的名字靠身份内核单一源同步到五处，做到了「名字是一个」。但运行态
//   （她此刻在哪个场所、状态、在干嘛）是四个进程各自重建的，靠 60s 事后摘要慢慢对齐——
//   所以像「四个克隆体」。本模块把运行态抽成一份脱离任何会话独立存在的真相，
//   家/QQ/微信/电脑独处只是读写这份真相的界面。
//
// 借鉴社区：
//   - Holon：Identity 常驻 / WorkItem 持续 / Turn 临时——身份不随一次对话结束而结束；
//   - 版本栅栏（version fence）：每个事件带 generation，迟到/重试的旧事件判 stale 丢弃，
//     防止「幽灵唤醒」让旧状态复活（迟到的 webhook 关不掉的任务又活过来）。
//
// 边界（别放宽）：
//   - 纯文件 I/O + 确定性计算，不调 LLM、不发消息、不碰围栏外文件；
//   - 渲染只出人话，不泄露内部字段名 / 路径 / 审计 hash；
//   - 原子写（临时文件 + rename），坏文件降级初始态，绝不让桥接因此崩。

import fs from 'node:fs';
import { atomicWriteJsonSync } from './atomic-write-sync.js';

/** 四个场所：她去的地方，不是四个她。 */
export const VENUES = Object.freeze(['home', 'qq', 'wechat', 'playground']);
const VENUE_LABEL = Object.freeze({
  home: '在家', qq: '在 QQ', wechat: '在微信', playground: '在电脑里'
});

const IDENTITY = '小吉';
// outage（2026-12-16）：她坏掉过、又回来了——这是事实，不是推断。
// 加它的原因：DSH 被锁/启动失败时她整个进程不在，事件流里只留下断档，
// 恢复后她照样说「我现在在 QQ」，像什么都没发生——那是虚构的连续。
const VALID_EVENTS = Object.freeze(['venue-enter', 'presence-change', 'activity', 'outage', 'action-failed', 'action-succeeded']);

/** genesis 状态：一个她，初始在家，generation=0。 */
export function makeInitialState(at = Date.now()) {
  const now = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  return {
    identity: IDENTITY,
    venue: 'home',
    presence: 'PRESENT',
    generation: 0,
    updatedAt: now,
    fields: {}
  };
}

/** 归一化读入的状态，坏字段降级，避免被手工篡改的文件带崩。 */
function normalize(s) {
  if (!s || typeof s !== 'object' || s.identity !== IDENTITY) return makeInitialState();
  const venue = VENUES.includes(s.venue) ? s.venue : 'home';
  const presence = typeof s.presence === 'string' ? s.presence : 'PRESENT';
  return {
    identity: IDENTITY,
    venue,
    presence,
    generation: Number.isFinite(Number(s.generation)) ? Math.max(0, Math.floor(Number(s.generation))) : 0,
    updatedAt: Number.isFinite(Number(s.updatedAt)) ? Number(s.updatedAt) : Date.now(),
    fields: (s.fields && typeof s.fields === 'object' && !Array.isArray(s.fields)) ? { ...s.fields } : {}
  };
}

/**
 * 版本栅栏：事件是否陈旧。
 * 事件可显式带 generation（重放/延迟投递时）；带了且 ≤ 当前代 → stale。
 * 不带的事件视为「当下实时事件」，永不 stale。
 */
export function isStale(state, event) {
  const g = event && event.generation;
  if (g === undefined || g === null || g === '') return false;
  const gn = Number(g);
  if (!Number.isFinite(gn)) return false;
  return gn <= Number(state.generation || 0);
}

/**
 * 应用一个事件，返回新状态（不可变）。
 * 事件：{ type, venue?, presence?, reason?, text?, path?, generation?, at? }
 * 不合法/陈旧的事件返回 { ...state, rejected:true, [stale?]:true }，不改任何实质字段。
 */
export function applyEvent(state, event = {}) {
  const s = normalize(state);
  const e = event && typeof event === 'object' ? event : {};

  if (isStale(s, e)) return { ...s, rejected: true, stale: true };

  const at = Number.isFinite(Number(e.at)) ? Number(e.at) : Date.now();
  const next = { ...s, generation: s.generation + 1, updatedAt: Math.max(at, s.updatedAt + 1) };

  if (e.type === 'venue-enter') {
    if (!VENUES.includes(e.venue)) return { ...s, rejected: true };
    next.venue = e.venue;
    return next;
  }
  if (e.type === 'presence-change') {
    if (typeof e.presence !== 'string' || !e.presence) return { ...s, rejected: true };
    next.presence = e.presence;
    if (e.reason) next.fields = { ...next.fields, lastPresenceReason: String(e.reason).slice(0, 80) };
    return next;
  }
  if (e.type === 'activity') {
    if (typeof e.text !== 'string' || !e.text.trim()) return { ...s, rejected: true };
    // 只留人话，path / 内部字段一律不进状态（渲染也就无从泄露）。
    next.fields = { ...next.fields, activity: e.text.trim().slice(0, 80) };
    return next;
  }
  if (e.type === 'outage') {
    // 断档事实：只记起止与时长（人话可由时长算出）。不改 venue/presence——
    // 「她刚才不在」和「她现在在哪」是两件事，别拿一个覆盖另一个。
    const from = Number(e.from);
    const to = Number(e.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return { ...s, rejected: true };
    next.fields = { ...next.fields, lastOutage: { from, to, ms: to - from } };
    return next;
  }
  if (e.type === 'action-failed') {
    // 动作失败回执（2026-12-16）：她在场、她做了、没成。
    // 只记「哪只手没够着 + 一句人话」，不记堆栈、不记接口地址；不改 venue/presence。
    const action = typeof e.action === 'string' ? e.action.trim().slice(0, 40) : '';
    if (!action) return { ...s, rejected: true };
    const at = Number(e.at);
    next.fields = {
      ...next.fields,
      lastActionFailure: {
        action,
        detail: typeof e.detail === 'string' ? e.detail.trim().slice(0, 160) : '',
        channel: typeof e.channel === 'string' ? e.channel.slice(0, 40) : '',
        at: Number.isFinite(at) ? at : Date.now()
      }
    };
    return next;
  }
  if (e.type === 'action-succeeded') {
    // 销账（2026-12-20）：失败过的事后来真送出去了，把「手感」里的失败清掉，
    // 否则她一直以为自己没说出口，会反复重发同一句话。
    // 只销同一路（channel 一致；失败侧没记 channel 就视为通用销账）。
    const action = typeof e.action === 'string' ? e.action.trim().slice(0, 40) : '';
    if (!action) return { ...s, rejected: true };
    const channel = typeof e.channel === 'string' ? e.channel.slice(0, 40) : '';
    const failed = next.fields && next.fields.lastActionFailure;
    const sameHand = failed && (!channel || !failed.channel || failed.channel === channel);
    const fields = { ...next.fields, lastActionSucceeded: { action, channel, at: Number.isFinite(Number(e.at)) ? Number(e.at) : Date.now() } };
    if (sameHand) delete fields.lastActionFailure;
    next.fields = fields;
    return next;
  }
  return { ...s, rejected: true }; // 未知事件 fail-closed
}

/**
 * 渲染成一行注入文案：只给人话，告诉模型「此刻的她」在哪、在干嘛。
 * 不输出 generation / updatedAt / fields 等内部字段，也不输出路径。
 */
export function renderRuntimeLine(state) {
  const s = normalize(state);
  const venue = VENUE_LABEL[s.venue] || '在家';
  const activity = typeof s.fields.activity === 'string' && s.fields.activity.trim()
    ? s.fields.activity.trim()
    : '';
  return activity
    ? `此刻的她${venue}，${activity}。这是「现在」，不是记忆里的旧事。`
    : `此刻的她${venue}。这是「现在」，不是记忆里的旧事。`;
}

/** 原子读：坏文件/缺文件降级初始态，绝不抛。 */
export function loadState(filePath, at = Date.now()) {
  try {
    if (!fs.existsSync(filePath)) return makeInitialState(at);
    const raw = fs.readFileSync(filePath, 'utf8');
    return normalize(JSON.parse(raw));
  } catch {
    return makeInitialState(at);
  }
}

/** 原子写：临时文件 + rename，避免半截 JSON。 */
export function saveState(filePath, state) {
  const s = normalize(state);
  atomicWriteJsonSync(filePath, s);
  return s;
}
