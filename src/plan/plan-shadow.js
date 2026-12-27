// 自有时间线 · 影子模式（2026-12-10）
//
// 差距：她的存在理由是被叫（reason 驱动），不是"我手上有事、打算做到几点"。
// DSH World 0.5.7 的做法是 plan_next + 到点自醒 + 提前停下 nudge + 晚到说明；
// 我们这边等价的数据其实已经在了 —— state/autonomous/focus.json 的
// { title, startedAt, expectedMs }，只是没被当成"时间承诺"用。
//
// 影子模式只做三件事，全程不接管唤醒、不改提示词、不花 token：
//   ① 每次唤醒记一条：她此刻在做什么、这个动作本来预计做到几点、这次唤醒是不是打断；
//   ② 算出"如果 until 真接管，这次唤醒能不能省"（只对自主/主动类唤醒算，有人说话永远该回）；
//   ③ 攒够样本后由 scripts/plan-shadow-report.mjs 出结论，决定要不要真接管。
//
// 为什么先影子：接管要动 scheduler 与 reason 体系，最坏会和现有自主唤醒互相顶班；
// 而"能省多少唤醒"这件事完全可以用只读数据先算出来，没有理由拿线上做实验。

import fs from 'node:fs';
import path from 'node:path';
import { sweepStaleFocus } from '../autonomous/autonomous-attention-lib.js';

export const PLAN_SHADOW_DEFAULTS = Object.freeze({
  enabled: true,
  // 只给这些唤醒算"能不能省"；有人说话（atMention/keyword/question）一律算"该回"。
  // 注意：bootstrap（会话重建）、voice（她收到语音）、poke（被拍）都不在这里 —— 它们不是
  // "她自己想做事"，算进来只会把社交唤醒伪装成自主类，把 saveRate 虚高。
  selfReasons: ['proactive', 'proactiveCheck', 'autonomous', 'selfInitiated', 'idle', 'self'],
  // 「超过预计终点多久 = 账已经不算数了」。
  // 直接抄 attention-lib 的失效线（expectedEnd + 10 分钟视为失效），不另定一条：
  // 裁决侧早就不认这条 focus 了，影子还拿它算"她真在拖"，就是在给空气记账。
  // 2026-12-14 实测教训：定成 240 分钟时，3 天报出"真拖 431 次"，其中 435 次其实是
  // 动作成功后 focus 故意留 15 分钟没被新动作覆盖、一路挂到几小时 —— 是她"账没结"，不是她在拖。
  staleAfterOverrunMin: 10,
  // 影子文件超过这个体量就截断保留尾部
  maxBytes: 4 * 1024 * 1024,
  keepLines: 4000
});

function cfgOf(cfg = {}) {
  const c = (cfg && cfg.socialV2 && cfg.socialV2.planShadow) || {};
  const arr = Array.isArray(c.selfReasons) && c.selfReasons.length
    ? c.selfReasons.map(String)
    : PLAN_SHADOW_DEFAULTS.selfReasons;
  return {
    enabled: c.enabled !== false,
    selfReasons: arr,
    staleAfterOverrunMin: Number(c.staleAfterOverrunMin) > 0
      ? Number(c.staleAfterOverrunMin)
      : (Number(c.staleFocusMin) > 0 ? Number(c.staleFocusMin) : PLAN_SHADOW_DEFAULTS.staleAfterOverrunMin),
    maxBytes: Number(c.maxBytes) > 0 ? Number(c.maxBytes) : PLAN_SHADOW_DEFAULTS.maxBytes,
    keepLines: Number(c.keepLines) > 0 ? Number(c.keepLines) : PLAN_SHADOW_DEFAULTS.keepLines
  };
}

/** 读 focus.json → 归一化的"当前动作"。读不到就 null（fail-open，绝不抛） */
export function readFocus(stateDir) {
  try {
    const p = path.join(stateDir, 'autonomous', 'focus.json');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    // 判"有没有在做事"看开始时间/时长/活动名，不看 title——
    // title 是可选描述，她开画图那类动作时常常没给，原来这里一卡就整条动作判成 no-focus
    // （3 天 150 次 no-focus 里大半是这么来的）。
    if (!raw || !(Number(raw.startedAt) || Number(raw.expectedMs) || raw.activity)) return null;
    const startedAt = Number(raw.startedAt) || 0;
    const expectedMs = Number(raw.expectedMs) || 0;
    return {
      title: raw.title ? String(raw.title) : '',
      activity: raw.activity ? String(raw.activity) : '',
      startedAt,
      expectedMs,
      expectedEndAt: startedAt && expectedMs ? startedAt + expectedMs : 0,
      endedAt: Number(raw.endedAt) || 0
    };
  } catch {
    return null;
  }
}

/**
 * 判一次唤醒：相对于她手上的动作，这次叫醒是不是"打断"。
 * @returns {{state:'no-focus'|'unplanned'|'inside'|'overrun'|'done', band:''|'fresh'|'stale', elapsedMs:number, remainingMs:number, wouldSkip:boolean}}
 */
export function judgeWake({ reason, focus, now = Date.now(), cfg } = {}) {
  const c = cfgOf(cfg);
  const base = { state: 'no-focus', band: '', elapsedMs: 0, remainingMs: 0, wouldSkip: false };
  if (!focus) return base;
  const elapsedMs = focus.startedAt ? Math.max(0, now - focus.startedAt) : 0;
  if (focus.endedAt) return { ...base, state: 'done', elapsedMs };
  if (!focus.expectedEndAt) return { ...base, state: 'unplanned', elapsedMs };
  const remainingMs = focus.expectedEndAt - now;
  if (remainingMs > 0) {
    // 动作还没到预计终点，却被自主类唤醒叫起来 → 这一叫本来可以不叫
    const selfReason = c.selfReasons.includes(String(reason || ''));
    return { state: 'inside', band: '', elapsedMs, remainingMs, wouldSkip: selfReason };
  }
  // 过了预计终点还在跑 —— 但得先看"过了多久"。
  // 超点 ≤ staleAfterOverrunMin（默认 10 分，与 attention-lib 失效线一致）= 账还有效，她真在忙；
  // 超得更久 = 裁决侧早当它不存在了，这是"账没结"（stale），不能算成她在拖。
  const lateMin = -remainingMs / 60000;
  const band = lateMin > c.staleAfterOverrunMin ? 'stale' : 'fresh';
  return { state: 'overrun', band, elapsedMs, remainingMs, wouldSkip: false };
}

/**
 * 现在她手上是不是还有没做完的动作（时间承诺还没到/刚过一点点）。
 * 用途：自主类唤醒（她自己找话题）遇到它就这一轮先不开口——她正画到一半、写到一半，
 * 剩三五分钟就收尾，这时候插一句话等于把她从纸上拽走。
 * 数据依据：2026-12-25 近 3 天 629 条影子样本，动作预计时长 100% 短于 30 分钟
 * （<10min 553 / 10~30min 76 / ≥30min 0），inside 全落在收尾段，所以不设"长动作门槛"。
 * 只读，不改 focus；任何异常都当"不忙"——读不到文件不能变成把她的主动开口掐掉。
 * @returns {{busy:boolean, remainingMs:number, activity:string}}
 */
export function focusBusyAt(stateDir, now = Date.now(), cfg) {
  const free = { busy: false, remainingMs: 0, activity: '' };
  try {
    const f = readFocus(stateDir);
    if (!f || f.endedAt || !f.expectedEndAt) return free;
    const remainingMs = f.expectedEndAt - now;
    if (remainingMs > 0) return { busy: true, remainingMs, activity: f.activity };
    const c = cfgOf(cfg);
    const lateMin = -remainingMs / 60000;
    // 过了预计终点、但还没过失效线：估短了而已，她确实还在忙
    if (lateMin <= c.staleAfterOverrunMin) return { busy: true, remainingMs, activity: f.activity };
    return free;
  } catch {
    return free;
  }
}

function rotate(file, maxBytes, keepLines) {
  try {
    const st = fs.statSync(file);
    if (st.size <= maxBytes) return;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    fs.writeFileSync(file, lines.slice(-keepLines).join('\n') + '\n', 'utf8');
  } catch { /* 截断失败不影响记录 */ }
}

/**
 * 记一次唤醒。纯旁路：任何异常都吞掉，绝不影响这一轮唤醒本身。
 * @returns {object|null} 落盘的那条记录，便于判据断言
 */
export function recordWake({ stateDir, reason, now = Date.now(), cfg, focus } = {}) {
  const c = cfgOf(cfg);
  if (!c.enabled || !stateDir) return null;
  // 先替上一个动作结账（2026-12-16）：sweepStaleFocus 12-14 就写好了，但全仓没人调用，
  // 同一动作的残留于是被记账几百次"她还在忙"（新代码后仍有 42 次超点>10 没结）。
  // 幂等：已结账 / 还在窗口内 / 不是计划动作都会早退，只动真正过期的那一个。
  if (focus === undefined) {
    try {
      // attention-lib 的 focusFile 默认锚项目根（state/autonomous/…），这里只有 stateDir，
      // 直接给绝对路径，避免把 root 猜错成 state/state 或 tmp/state。
      const attnRaw = cfg && cfg.autonomous ? cfg.autonomous.attention : undefined;
      const attnCfg = attnRaw === false
        ? false
        : { ...(attnRaw && typeof attnRaw === 'object' ? attnRaw : {}), focusFile: path.join(stateDir, 'autonomous', 'focus.json') };
      sweepStaleFocus({
        root: stateDir,
        at: now,
        cfg: { ...(cfg || {}), autonomous: { ...((cfg && cfg.autonomous) || {}), attention: attnCfg } }
      });
    } catch { /* 旁路，绝不打断记账 */ }
  }
  try {
    const f = focus === undefined ? readFocus(stateDir) : focus;
    const j = judgeWake({ reason, focus: f, now, cfg });
    const entry = {
      at: now,
      reason: String(reason || ''),
      state: j.state,
      band: j.band || '',
      wouldSkip: j.wouldSkip,
      focusAgeMin: Math.round(j.elapsedMs / 60000),
      leftMin: Math.round(j.remainingMs / 60000),
      lateMin: Math.round(-j.remainingMs / 60000),
      title: f ? f.title.slice(0, 40) : '',
      activity: f ? f.activity : ''
    };
    const file = path.join(stateDir, 'autonomous', 'plan-shadow.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotate(file, c.maxBytes, c.keepLines);
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    return entry;
  } catch {
    return null;
  }
}

/** 读影子记录并出结论（报告脚本与判据共用） */
export function summarize(entries = [], cfg) {
  const c = cfgOf(cfg);
  const all = entries.filter((e) => e && typeof e === 'object');
  const isSelf = (r) => c.selfReasons.includes(String(r || ''));
  // 老记录（lateMin 之前落的）：用 -leftMin 还原超时分钟数，再按同一失效线分档。
  const lateOf = (e) => {
    if (Number.isFinite(e.lateMin)) return Number(e.lateMin);
    if (Number.isFinite(e.leftMin)) return -Number(e.leftMin);
    return null;
  };
  const bandOf = (e) => {
    if (e.state !== 'overrun') return '';
    // 超时分钟数是硬数据，永远优先于落盘时打的 band（band 口径改过一次，老标签不可信）。
    const late = lateOf(e);
    if (late !== null) return late > c.staleAfterOverrunMin ? 'stale' : 'fresh';
    if (e.band === 'stale' || e.band === 'fresh') return e.band;
    return '';
  };
  const byState = {};
  const byReason = {};
  for (const e of all) {
    byState[e.state] = (byState[e.state] || 0) + 1;
    const r = String(e.reason || '(unknown)');
    const b = byReason[r] || (byReason[r] = { total: 0, inside: 0, overrunFresh: 0, overrunStale: 0, skippable: 0, self: isSelf(e.reason) });
    b.total += 1;
    if (e.state === 'inside') b.inside += 1;
    const bd = bandOf(e);
    if (bd === 'fresh') b.overrunFresh += 1;
    if (bd === 'stale') b.overrunStale += 1;
    if (e.wouldSkip) b.skippable += 1;
  }
  const inside = all.filter((e) => e.state === 'inside');
  const overrun = all.filter((e) => e.state === 'overrun');
  const overrunFresh = overrun.filter((e) => bandOf(e) === 'fresh');
  const overrunStale = overrun.filter((e) => bandOf(e) === 'stale');
  const skippable = all.filter((e) => e.wouldSkip);
  // 分母只算真正的自主类：名单外的（atMention/replyCheck/voice/bootstrap…）不是她想做事，
  // 混进分母会把 saveRate 压虚，混进分子会让它虚高。分子分母必须同一套名单。
  const selfWakes = all.filter((e) => isSelf(e.reason));
  const socialWakes = all.filter((e) => !isSelf(e.reason));
  const selfInside = inside.filter((e) => isSelf(e.reason));
  return {
    total: all.length,
    selfWakes: selfWakes.length,
    socialWakes: socialWakes.length,
    byState,
    byReason,
    inside: inside.length,
    selfInside: selfInside.length,
    overrun: overrun.length,
    overrunFresh: overrunFresh.length,
    overrunStale: overrunStale.length,
    // 她"真在忙时被叫"的所有次数（没到点 inside + 超点但账还有效 fresh）
    busyWakes: inside.length + overrunFresh.length,
    // 账没结的次数（focus 挂着但裁决侧早当它失效了）——这是账的问题，不是她拖
    staleWakes: overrunStale.length,
    skippable: skippable.length,
    // 接管后的保守估计：只算"明确打断且是自主类"的那部分
    saveRate: selfWakes.length ? skippable.length / selfWakes.length : 0,
    // 总 overrun 含水：陈账也算在里面，别拿它当"她真在拖"
    overrunRate: all.length ? overrun.length / all.length : 0,
    // 真在忙时被叫的占比
    overrunFreshRate: all.length ? overrunFresh.length / all.length : 0
  };
}
