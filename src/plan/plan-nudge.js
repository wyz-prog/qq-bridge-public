// 提前停下 nudge（2026-12-13，2026-12-14 重定门槛）
//
// 3 天影子数据（1214 次唤醒 / 自主类 61）：
//   overrun 465 次，但按"超时分钟数"拆开是：超点 ≤10 分 30 次、>10 分 435 次。
//   后面这 435 次里 9 个动作占满 —— 都是动作成功做完后 focus 故意留 15 分钟、
//   没被新动作覆盖，一路挂到几小时。attention-lib 超 10 分钟就不认这条 focus 了，
//   所以那不是"她在拖"，是"账没结"。真正她还在忙时被叫，3 天只有 30 次。
//
// 所以这里不碰调度、不新增唤醒（until 接管的前提不成立），只做一件事：
// 她【自己醒来】的时候，如果手上那件事刚超出预计终点、账还作数的这段窗口里，
// 就给她一句话让她自己决定收不收。World 0.5.7 的 earlyStop 也是这个口径：
// 给事实 + 决定权在她，不是命令她停。
//
// 门槛为什么是 5~10 分钟：下限太早会打断"故意多花点时间"，上限必须卡在
// attention 的 10 分钟失效线之前 —— 过了那条线提醒就是给空气记账。
// 2026-12-14 之前写的是 30 分钟，正好整段落在失效区里，所以 19 小时一次没触发。
//
// 边界：
//   · 纯函数判定 + 一个去重时间戳，零模型调用；
//   · 同一个 focus 只提醒一次（不然她连醒十次就被念十次，比不说更糟）；
//   · 有人说话（有未读）、bootstrap、focus 已 ends 或没计划 —— 一律不注入；
//   · 超点超过 maxOverrunMin 也不注入，那是账没清，不是真拖；
//   · 任何异常吞掉，绝不因为 nudge 挂掉一轮唤醒。

import { readFocus } from './plan-shadow.js';
import { readPlanStamp, writePlanStamp } from './plan-stamp.js';
import { clockHHMM } from '../shared-utils.js';

export const PLAN_NUDGE_DEFAULTS = Object.freeze({
  enabled: true,
  // 超出预计终点多久才提醒。
  // 2026-12-14 改：30 → 5。原来 30 分钟等于把提醒放在"账已经失效"的区间里
  // （attention-lib 超点 10 分钟就不认这条 focus 了），所以她醒来时读到的永远不是"有效在忙"，
  // 3 天一次没触发。窗口只有「超点 5~10 分钟」这段是真的"还该收没收"。
  afterMin: 5,
  // 超点超过这个数就不提醒：账已失效，再念就是给空气记账。与 plan-shadow 的
  // staleAfterOverrunMin 同源（都抄 attention-lib 的 10 分钟失效线）。
  maxOverrunMin: 10,
  maxChars: 240
});

function numOr(v, d) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
}

export function resolveNudgeConfig(cfg = {}) {
  const c = (cfg && cfg.socialV2 && cfg.socialV2.planNudge) || {};
  return {
    enabled: c.enabled !== false,
    afterMin: numOr(c.afterMin, PLAN_NUDGE_DEFAULTS.afterMin),
    // 兼容旧键 maxFocusAgeMin：语义已从"focus 年龄"改成"超点分钟数"
    maxOverrunMin: Math.max(
      numOr(c.afterMin, PLAN_NUDGE_DEFAULTS.afterMin),
      numOr(c.maxOverrunMin, numOr(c.maxFocusAgeMin, PLAN_NUDGE_DEFAULTS.maxOverrunMin))
    ),
    maxChars: Math.max(60, numOr(c.maxChars, PLAN_NUDGE_DEFAULTS.maxChars))
  };
}

/**
 * 判这一轮该不该 nudge。纯计算，不读写文件。
 * @returns {{fire:boolean, why:string, overrunMin:number, focusAgeMin:number}}
 */
export function judgeNudge({ focus, now = Date.now(), cfg, lastNudgedAt, lastNudgedStart } = {}) {
  const c = resolveNudgeConfig(cfg);
  const no = (why) => ({ fire: false, why, overrunMin: 0, focusAgeMin: 0 });
  if (!c.enabled) return no('off');
  if (!focus) return no('no-focus');
  // 没给标题不等于没在做事：画图那类动作常常只记了 activity。标题空就给个中性称呼，
  // 不要因此把提醒整条吞掉（原来 3 天一次没触发，有一半是这个门挡的）。
  if (!focus.title && !focus.activity) return no('no-focus');
  if (focus.endedAt) return no('done');
  if (!focus.expectedEndAt) return no('unplanned');
  const overrunMs = Number(now) - focus.expectedEndAt;
  if (!Number.isFinite(overrunMs) || overrunMs < 0) return no('inside');
  const overrunMin = Math.round(overrunMs / 60000);
  if (overrunMin < c.afterMin) return no('inside');
  // 超点太久 = 账已失效（attention-lib 超 10 分钟就不认这条 focus），提醒只会制造噪音
  if (overrunMin > c.maxOverrunMin) return no('stale');
  const focusAgeMin = focus.startedAt ? Math.round(Math.max(0, Number(now) - focus.startedAt) / 60000) : 0;
  // 同一个动作只提醒一次：以 startedAt 认动作，动作换了才重新提醒
  if (Number(lastNudgedStart) && Number(lastNudgedStart) === Number(focus.startedAt)) return no('already');
  return { fire: true, why: 'overrun', overrunMin, focusAgeMin };
}



/**
 * 拼成可注入的段落。
 * @returns {string} 形如「【你手上这件事超时了】…\n\n」；不需要时 ''
 */
export function buildPlanNudgeBlock({ stateDir, focus, now = Date.now(), cfg, clockText } = {}) {
  const f = focus === undefined ? (stateDir ? readFocus(stateDir) : null) : focus;
  const st = stateDir ? readPlanStamp(stateDir, 'plan-nudge.json') : {};
  const j = judgeNudge({ focus: f, now, cfg, lastNudgedAt: st.nudgedAt, lastNudgedStart: st.startedAt });
  if (!j.fire) return '';
  const clock = typeof clockText === 'function' ? clockText : clockHHMM;
  const c = resolveNudgeConfig(cfg);
  const title = String(f.title || '').replace(/\s+/g, ' ').trim().slice(0, 40) || '手上那件事';
  const planned = clock(f.expectedEndAt);
  const lines = [
    `【你手上这件事超时了】「${title}」原打算做到 ${planned}，现在 ${clock(now)}，已经超出 ${j.overrunMin} 分钟，还没收尾。`,
    `- 先停一下想想：是真有必须现在做完的，还是前面跑偏了、本来就该收了。继续、换方向、还是收掉，你自己定。`,
    `- 真要收就收干净：一句话记下做完了什么、剩下什么留到下次，别悬在半空。`,
    `- 也不用为了显得忙而接着做，更不用跟谁报备。`
  ];
  // 按整行收，不做半句切
  const kept = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > c.maxChars) break;
    kept.push(line);
    used += line.length + 1;
  }
  if (!kept.length) return '';
  if (stateDir) writePlanStamp(stateDir, 'plan-nudge.json', f, 'nudgedAt', now);
  return kept.join('\n') + '\n\n';
}
