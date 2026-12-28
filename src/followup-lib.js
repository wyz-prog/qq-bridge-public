/**
 * followup-lib.js — 「聊完之后该不该回去说一句」的判定（2026-11-20 设计，2026-11-22 接上影子）
 *
 * 社区对标 mishl-dev/marinai 的 afterthoughts：聊完 30 分钟+，若真有没说完的事，
 * 主动回去补一句「刚才在想你说的…」。这是"人味"里很真的一环，但风险也最高：
 * 桥里有 preSleep 沉睡闸（潜水/收尾），贸然接上会跟它打架，且容易变成半夜骚扰。
 *
 * 2026-11-22 修正了一个判断错误：上一版把"会不会跟 preSleep 抢何时开口"当成上线门槛，
 * 那是假门槛——preSleep 管的是"她已醒着、这一轮聊完要不要再观察 90 秒"，
 * 回访管的是"安静一小时之后主动回去说一句"，两者在时间轴上不重叠。
 * 现在改成：`followupCandidate` 判"该不该"，`buildFollowupPlan` 再叠三道"能不能"，
 * 影子（mode=shadow）先跑数据，真开口（mode=live）由配置决定，随时可退回。
 *
 * 三道硬闸（缺一不可，防骚扰）：
 *   ① 有够格的未续话题（weight×衰减 过线）；
 *   ② 距最后互动在 [minMs, maxMs] 窗口内——太近像没走、太远像翻旧账；
 *   ③ 不在深夜（作息闸）。
 */

export const FOLLOWUP_DEFAULTS = Object.freeze({
  enabled: true,
  mode: 'shadow',                 // shadow = 只判定只记账；live = 真回去说一句
  minQuietMs: 30 * 60 * 1000,   // 安静满 30 分钟才算"聊完了"
  maxQuietMs: 8 * 60 * 60 * 1000, // 超过 8 小时就算翻旧账，不回
  minUrgency: 30,                // 待续话题热度线（同 wake-score proactive）
  maxUnanswered: 3,              // 主动开口连续这么多次没人接就停
  minSinceProactiveMs: 60 * 60 * 1000, // 距上次主动开口至少一小时
  cooldownMs: 6 * 60 * 60 * 1000,      // 同一条回访同一会话的冷却
  maxPerHour: 2,                 // 一小时内最多回访几次
  nightFrom: 0,
  nightTo: 7
});

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function isNight(now, cfg) {
  const from = num(cfg.nightFrom, 0), to = num(cfg.nightTo, 7);
  const h = ((new Date(num(now, Date.now())).getHours() % 24) + 24) % 24;
  return from <= to ? h >= from && h < to : h >= from || h < to;
}

/** 单话题紧急度：weight × 7天半衰期 × 6小时冷却（与 wake-score.topicUrgency 同口径）。 */
function urgency(topic, now) {
  const nowMs = num(now, Date.now());
  const weight = Math.max(0, Math.min(100, num(topic?.weight, 50)));
  const lastAt = num(topic?.lastMentionedAt, 0) || 0;
  const createdAt = num(topic?.createdAt, 0) || nowMs;
  const decay = Math.pow(0.5, Math.max(0, (nowMs - createdAt) / 86400000) / 7);
  const sinceMentionH = lastAt ? (nowMs - lastAt) / 3600000 : 999;
  return weight * decay * (sinceMentionH < 6 ? 0 : 1);
}

/**
 * 判定"此刻该不该回访一句"。
 * @param {object} p
 * @param {number} p.now              当前毫秒
 * @param {number} p.lastInteractionAt 最后一次互动时间
 * @param {Array}  p.pendingTopics    待续话题（status done/dropped 会被跳过）
 * @param {object} [p.config]
 * @returns {{shouldFollowUp:boolean, quietMs:number, bestTopic:object|null, urgency:number, reason:string}}
 */
export function followupCandidate({ now, lastInteractionAt, pendingTopics = [], config } = {}) {
  const cfg = { ...FOLLOWUP_DEFAULTS, ...(config ?? {}) };
  const nowMs = num(now, Date.now());
  const last = num(lastInteractionAt, 0);
  const quietMs = last ? Math.max(0, nowMs - last) : 0;
  const base = { shouldFollowUp: false, quietMs, bestTopic: null, urgency: 0, reason: '' };
  if (cfg.enabled === false) return { ...base, reason: '关闭' };
  if (!last) return { ...base, reason: '无最后互动时间' };
  if (quietMs < num(cfg.minQuietMs, 1800000)) return { ...base, reason: '安静不够久' };
  if (quietMs >= num(cfg.maxQuietMs, 28800000)) return { ...base, reason: '隔太久，算翻旧账' };
  if (isNight(nowMs, cfg)) return { ...base, reason: '深夜不回访' };

  let best = null, bestU = 0;
  for (const t of Array.isArray(pendingTopics) ? pendingTopics : []) {
    if (!t || t.status === 'done' || t.status === 'dropped') continue;
    const u = urgency(t, nowMs);
    if (u > bestU) { bestU = u; best = t; }
  }
  if (bestU < num(cfg.minUrgency, 30)) {
    return { ...base, bestTopic: best, urgency: Math.round(bestU), reason: '没有够格的待续话题' };
  }
  return {
    shouldFollowUp: true, quietMs, bestTopic: best,
    urgency: Math.round(bestU),
    reason: `安静 ${Math.round(quietMs / 60000)} 分钟，有未续的事「${String(best?.topic ?? '').slice(0, 12)}」`
  };
}

/** 供审计/排查：当前判定口径。 */
export function followupCatalog() {
  return { defaults: FOLLOWUP_DEFAULTS };
}

// ── 能不能由她开口：三道否决闸（2026-11-22 新增，取代"整条回访先别上"的旧结论） ──
//
// 上一版把"跟 preSleep 沉睡闸抢什么时候开口"当成上线与否的门槛，那是个假门槛：
// preSleep 管的是「她已经醒着、聊完这一轮要不要再观察 90 秒」，回访管的是
// 「安静一小时之后主动回去说一句」——两件事在时间轴上不重叠，硬等它等于永远不上。
//
// 真正决定"现在让不让她开口"的是这三件，全部复用既有状态，不另起账本：
//   ① 她这会儿是不是自己能开口（潜水/无限睡/静音）；
//   ② 群聊频控：主动开口 30 分钟没人接就记一次，连续 3 次就停（社区里 ElliQ 用同一策略）；
//   ③ 刚主动开过口不马上再来（借 proactiveCheckMin 那档间隔）。
// 这三道**只读状态**，不写、不发、不设唤醒；判定本身仍是纯函数，可离线回归。

/**
 * 她说此刻能不能自己开口：与 isSleepingConfigV2 同义，但只认这一次判定用得到的字段。
 *
 * 静音**必须看 until 有没有过期**，不能只看对象在不在。`social-v2.json` 里 mute 会留着
 * `{until: 0, scope: '', groupName: '大善人的养鱼群'}` 这种历史痕迹，线上 bridge 的判定是
 * `mute && until > now`，`until: 0` 等于没静音。这里如果只判真假，一个从没静音过的会话
 * 会被永久判成"会话被静音"，而且日志写的是"被静音"——排查时会往完全反的方向找。
 * （2026-11-22 由审计脚本对账时发现：群里没人静音，判定却说静音。）
 */
function canSheSpeak({ wakeConfig, mute }, nowMs) {
  if (mute) {
    const until = Number(mute.until) || 0;
    // 有 until 就按过期判；万一上游只给了 true 这种布尔值，仍当静音处理（宁可不动）
    if (typeof mute !== 'object' || until > nowMs) return '会话被静音';
  }
  const wc = wakeConfig ?? {};
  const ignoreSleep = wc.infinite === true || String(wc.mode ?? '') === 'infinite';
  // 线上 sleepUntil 是 ISO 字符串（bridge 用 toISOString 落库，social-v2.json 实测），
  // 旧写法 Number() 得到 NaN，真睡期间照样判「能开口」。两种格式都认：数字时间戳或 ISO 字符串。
  const sleepUntilMs = typeof wc.sleepUntil === 'number' ? wc.sleepUntil : Date.parse(String(wc.sleepUntil ?? ''));
  if (!ignoreSleep && Number.isFinite(sleepUntilMs) && sleepUntilMs > nowMs) return '她正在睡';
  return '';
}

/**
 * 回访的总判定：先跑 followupCandidate 的"该不该"，再叠这三道"能不能"。
 *
 * @param {object} p
 * @param {number} p.now
 * @param {number} p.lastInteractionAt 最后一次互动（收或发）
 * @param {Array}  p.pendingTopics
 * @param {object} [p.state] 会话语义状态子集：{ wakeConfig, mute, lastProactiveAt, proactiveUnanswered }
 * @param {object} [p.config]
 * @returns {{shouldFollowUp:boolean, viable:boolean, quietMs:number, bestTopic:object|null, urgency:number, reason:string}}
 */
export function buildFollowupPlan({ now, lastInteractionAt, pendingTopics = [], state = {}, config } = {}) {
  const base = followupCandidate({ now, lastInteractionAt, pendingTopics, config });
  const plan = { ...base, viable: false };
  if (!base.shouldFollowUp) return plan;

  const cfg = { ...FOLLOWUP_DEFAULTS, ...(config ?? {}) };
  const nowMs = Number(now) || Date.now();
  const why = canSheSpeak({ wakeConfig: state?.wakeConfig, mute: state?.mute }, nowMs);
  if (why) return { ...plan, reason: why };

  // 连续没人接就停：第 3 次起不再主动回访（这和"她脸皮薄"也是一致的）
  const unanswered = Math.max(0, Number(state?.proactiveUnanswered) || 0);
  if (unanswered >= Number(cfg.maxUnanswered ?? 3)) {
    return { ...plan, reason: `主动开口连续 ${unanswered} 次没人接，先歇着` };
  }

  // 刚主动开过口别马上再来
  const lastPro = Number(state?.lastProactiveAt) || 0;
  if (lastPro && nowMs - lastPro < Number(cfg.minSinceProactiveMs ?? 3600000)) {
    return { ...plan, reason: `上次主动开口才 ${Math.round((nowMs - lastPro) / 60000)} 分钟` };
  }

  return { ...plan, viable: true, reason: `可以开口：${base.reason}` };
}
