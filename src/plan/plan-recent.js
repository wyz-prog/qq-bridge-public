// 刚才在做什么（2026-12-14）—— 对标 DSH World 0.5.7 的 late explanation
//
// 差距：她"醒来"的时候不知道自己刚才在忙什么。人有连续性 —— 隔了一小时回来，
// 会先说一句"我刚才在弄那个东西"，而不是像刚被开机一样直接接话。
//
// 我们其实已经有数据：focus.json 里 { title, startedAt, expectedMs, endedAt }。
// 只是从来没人把它在她回来时读给她听。
//
// 这里只做一件事：她这次醒来时，如果上一个动作已经收尾、且到现在空了一段
// （默认 20 分钟 ~ 6 小时），就给她一句事实：「你刚才在做 X，14:20 收的手」，
// 要不要提一句由她自己定 —— 不命令、不表演、不替她编理由。
// 同一个动作只给一次（去重戳），失败一律吞掉。

import { readFocus } from './plan-shadow.js';
import { readPlanStamp, writePlanStamp } from './plan-stamp.js';

export const PLAN_RECENT_DEFAULTS = Object.freeze({
  enabled: true,
  // 收手到现在至少空这么久才提，不然"刚做完还在说话"也要被提醒一次，很啰嗦
  minGapMin: 20,
  // 再久就没意义了：六小时前的事，跟她现在的状态没关系
  maxGapMin: 360,
  maxChars: 200
});

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
}

export function resolveRecentConfig(cfg = {}) {
  const c = (cfg && cfg.socialV2 && cfg.socialV2.planRecent) || {};
  const minGap = num(c.minGapMin, PLAN_RECENT_DEFAULTS.minGapMin);
  return {
    enabled: c.enabled !== false,
    minGapMin: minGap,
    maxGapMin: Math.max(minGap, num(c.maxGapMin, PLAN_RECENT_DEFAULTS.maxGapMin)),
    maxChars: Math.max(80, num(c.maxChars, PLAN_RECENT_DEFAULTS.maxChars))
  };
}

/**
 * 判这一轮该不该告诉她"你刚才在做什么"。纯计算。
 * @returns {{fire:boolean, why:string, gapMin:number}}
 */
export function judgeRecent({ focus, now = Date.now(), cfg, lastStampStart } = {}) {
  const c = resolveRecentConfig(cfg);
  const no = (why) => ({ fire: false, why, gapMin: 0 });
  if (!c.enabled) return no('off');
  if (!focus) return no('no-focus');
  if (!focus.endedAt) return no('still-running');
  // 标题空不挡：只要记了 activity，就说明确实收过一件事。原来这里挡掉一半的记录。
  if (!focus.title && !focus.activity) return no('no-title');
  const gapMin = Math.round((Number(now) - Number(focus.endedAt)) / 60000);
  if (!Number.isFinite(gapMin) || gapMin < c.minGapMin) return no('too-soon');
  if (gapMin > c.maxGapMin) return no('too-old');
  // 同一个动作只提一次：以 startedAt 认动作
  if (Number(lastStampStart) && Number(lastStampStart) === Number(focus.startedAt)) return no('already');
  return { fire: true, why: 'gap', gapMin };
}



/**
 * 拼成可注入的段落。
 * @returns {string} 形如「【你刚才在做的事】…\n\n」；不需要时 ''
 */
export function buildPlanRecentBlock({ stateDir, focus, now = Date.now(), cfg, clockText } = {}) {
  const f = focus === undefined ? (stateDir ? readFocus(stateDir) : null) : focus;
  const st = stateDir ? readPlanStamp(stateDir, 'plan-recent.json') : {};
  const j = judgeRecent({ focus: f, now, cfg, lastStampStart: st.startedAt });
  if (!j.fire) return '';
  const clock = typeof clockText === 'function' ? clockText : (ts) => {
    const d = new Date(Number(ts));
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const c = resolveRecentConfig(cfg);
  const title = String(f.title || '').replace(/\s+/g, ' ').trim().slice(0, 40) || '手上那件事';
  const gapText = j.gapMin < 60 ? `${j.gapMin} 分钟` : `${Math.round(j.gapMin / 60)} 小时`;
  const lines = [
    `【你刚才在做的事】「${title}」，${clock(f.endedAt)} 收的手，到现在过了 ${gapText}。`,
    `- 这段空档是你自己的，不用向谁交代。只是别把自己当成刚开机——你知道自己刚才在忙什么。`,
    `- 有人问你去哪了，想提就提一句；不想提就不提，别编。`
  ];
  const kept = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > c.maxChars) break;
    kept.push(line);
    used += line.length + 1;
  }
  if (!kept.length) return '';
  if (stateDir) writePlanStamp(stateDir, 'plan-recent.json', f, 'at', now);
  return kept.join('\n') + '\n\n';
}
