// 结构化身份事实（S3，2026-12-08）
// 目的：把事件真相源（runtime-events.jsonl）投影成可检索的身份三元组，
//       让第一人称锚点建立在「事实」上，而不是读 state.json 缓存写死一句话。
// 借鉴社区（已查证，不重查）：
//   - arXiv 2509.25299 / ID-RAG：结构化身份知识图谱（values/believes/experiences）+ 按问句检索身份三元组；
//   - 本机 runtime-event-log.mjs：事件日志是真相源，state.json 是可重建缓存；
//   - 状态分级：observed/confirmed 进真相，inferred 只留证据。
// 红线：
//   - 只投影事实，不编造第四种场所；
//   - inferred 事件不进身份事实；
//   - 确定性：同日志两次投影逐字一致（不掺 Date.now()）；
//   - 缺文件/坏行降级，不抛异常。
import { readRuntimeEvents, rebuildStateFromEvents } from '../runtime/runtime-event-log.mjs';
import { buildUnsettled, pickForAnchor, isRealPlace } from '../unsettled.mjs';

/** venue 文案单一源：identity-anchor 也 import 这份，不复制。 */
export const VENUE_TEXT = Object.freeze({
  qq: 'QQ',
  home: '家',
  playground: '电脑里（游乐场）'
});

const FACT_STATUS = Object.freeze(['observed', 'confirmed']);
const PRESENCE_TEXT = Object.freeze({ PRESENT: '醒着', AWAY: '走开了' });
// P2 冲突消解可信度阶梯：confirmed > observed > inferred。
const STATUS_RANK = Object.freeze({ confirmed: 3, observed: 2, inferred: 1 });

/**
 * 断档（outage）事实的保鲜期（2026-12-16）。
 * 为什么要有保鲜期：她确实坏过很多次，但不是每次醒来都要念一遍昨天的故障——
 * 那会变成另一种表演。断档结束 6 小时内提一次（够覆盖一次重启/一次黑窗口），
 * 更早的留在事件流里，她自己翻得到，锚点不主动塞。
 */
export const OUTAGE_FRESH_MS = 6 * 60 * 60 * 1000;
/**
 * 动作失败事实的保鲜期（2026-12-16）——刻意短。
 * 断档可以提 6 小时（「我刚回来」是一件事），但「我刚才没发出去」不能挂 6 小时：
 * 她会以为现在还在失败，反复道歉或反复重发。10 分钟够她接上话，够了就过期。
 */
export const ACTION_FAIL_FRESH_MS = 10 * 60 * 1000;

/**
 * 真场所判定（2026-12-23）。实现只有一处，在 src/unsettled.mjs 里（它也在投影未结清的事），
 * 这里只做转发，别在两边各写一份正则——两把尺子迟早量出两个答案。
 */
export { isRealPlace };

/** 毫秒 → 人话时长（"不到一分钟" / "12 分钟" / "3 小时 20 分钟" / "2 天"）。 */
export function humanDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '一会儿';
  if (n < 60_000) return '不到一分钟';
  const min = Math.round(n / 60000);
  if (min < 1) return '不到一分钟';
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh ? `${d} 天 ${rh} 小时` : `${d} 天`;
}

/**
 * P2 跨源事实冲突消解：多条同 predicate 事实竞争时，显式裁决胜者。
 * 规则（成文、可测、纯函数）：
 *   1) status：confirmed > observed > inferred（可信度优先于时间）；
 *   2) 同 status：时间戳新 > 旧；
 *   3) 同 status 同时间：有 source_ref（事件真相源）> 无（手改/缓存）；
 *   4) 不改输入数组与候选对象。
 * @param {Array} candidates 候选事实数组
 * @returns {object|null} 胜者；空数组返回 null
 */
export function resolveConflict(candidates = []) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const rank = (f) => STATUS_RANK[String(f?.status || '').toLowerCase()] ?? 0;
  const trust = (f) => (String(f?.source_ref || '').trim() ? 1 : 0);
  return candidates.slice().sort((a, b) => {
    const byStatus = rank(b) - rank(a);
    if (byStatus !== 0) return byStatus;
    const byTime = (Number(b?.at) || 0) - (Number(a?.at) || 0);
    if (byTime !== 0) return byTime;
    return trust(b) - trust(a);
  })[0];
}

/**
 * P0 场所事实时效阈值（毫秒，2026-12-08）。
 * QQ 每 20 秒一条事件，超过 5 分钟没新消息说明确实离开了；
 * home / playground 是独处任务写的，久无活动正常，阈值放宽到 6 小时。
 * 借鉴 MOMENTO 2606.00832（历史不可当可靠代理）与 Memora 2604.20006（FAMA）。
 */
export const VENUE_STALE_MS = Object.freeze({
  qq: 5 * 60 * 1000,
  home: 6 * 60 * 60 * 1000,
  playground: 6 * 60 * 60 * 1000,
  DEFAULT: 6 * 60 * 60 * 1000
});

/**
 * 从事件真相源投影结构化身份事实。
 * @param {string} eventsFile runtime-events.jsonl 路径；空值走默认路径
 * @param {object} [opts] now=显式时间戳（毫秒）才判 stale；不传保持 S3 确定性（不掺 Date.now()）
 * @returns {Array<{subject,predicate,object,at,source_ref,status,kind,...}>}
 */
export function buildIdentityFacts(eventsFile, opts = {}) {
  const now = Number.isFinite(Number(opts?.now)) ? Number(opts.now) : null;
  let events = [];
  let state = {};
  try { events = readRuntimeEvents(eventsFile); } catch { events = []; }
  try { state = rebuildStateFromEvents(eventsFile); } catch { state = {}; }

  const name = String(state?.identity || '小吉').trim() || '小吉';
  const baseAt = events.length ? (Number(events[0].at) || 0) : 0;
  const facts = [{
    subject: '我',
    predicate: '名叫',
    object: name,
    at: Number(state?.updatedAt) || baseAt,
    source_ref: 'identity-core',
    status: 'observed',
    kind: 'identity'
  }];

  // P2：收集所有候选，最后用 resolveConflict 显式裁决——不再靠「循环覆盖」的隐式行为。
  const venueCandidates = [];
  const presenceCandidates = [];
  const outageCandidates = [];
  const actionCandidates = [];
  for (const e of events) {
    if (!FACT_STATUS.includes(e.status)) continue; // inferred 不进真相
    if (e.type === 'venue-enter') {
      const v = String(e.venue || '');
      if (!VENUE_TEXT[v]) continue; // 不编第四种场所
      const at = Number(e.at) || 0;
      const threshold = VENUE_STALE_MS[v] ?? VENUE_STALE_MS.DEFAULT;
      // 只有显式传 now 才判 stale；不传时 stale 恒 false，保证同日志逐字一致。
      const stale = now !== null && at > 0 && (now - at) > threshold;
      venueCandidates.push({
        subject: '我',
        predicate: '此刻在',
        object: VENUE_TEXT[v],
        venue: v,
        at,
        stale,
        source_ref: String(e.source_ref || ''),
        status: e.status,
        kind: 'venue'
      });
    } else if (e.type === 'presence-change') {
      const p = String(e.presence || '').trim().toUpperCase();
      if (!Object.hasOwn(PRESENCE_TEXT, p)) continue;
      presenceCandidates.push({
        subject: '我',
        predicate: '状态是',
        object: PRESENCE_TEXT[p],
        presence: p,
        at: Number(e.at) || 0,
        source_ref: String(e.source_ref || ''),
        status: e.status,
        kind: 'presence'
      });
    } else if (e.type === 'outage') {
      const from = Number(e.from);
      const to = Number(e.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
      // 保鲜：不传 now 时一律 fresh（保持确定性，供测试逐字比对）。
      const fresh = now === null ? true : (now - to) <= OUTAGE_FRESH_MS;
      outageCandidates.push({
        subject: '我',
        predicate: '刚离开过',
        object: humanDuration(to - from),
        from,
        to,
        ms: to - from,
        at: to,
        fresh,
        source_ref: String(e.source_ref || ''),
        status: e.status,
        kind: 'outage'
      });
    } else if (e.type === 'action-failed') {
      // 动作失败（2026-12-16）：她在场、她做了、没够着。与断档不同，这条必须回到她手里。
      const at = Number(e.at) || 0;
      if (!at) continue;
      // 2026-12-23：假场所（group:1/group:456/private:2）不算她的动作，见 isRealPlace 注释。
      if (e.channel && !isRealPlace(e.channel)) continue;
      const fresh = now === null ? true : (now - at) <= ACTION_FAIL_FRESH_MS;
      actionCandidates.push({
        subject: '我',
        predicate: '刚没做成',
        object: String(e.action || '发消息'),
        detail: String(e.detail || ''),
        channel: String(e.channel || ''),
        at,
        fresh,
        source_ref: String(e.source_ref || ''),
        status: e.status,
        kind: 'action'
      });
    }
  }
  const venueFact = resolveConflict(venueCandidates);
  const presenceFact = resolveConflict(presenceCandidates);
  // 断档取「最近结束的那一次」：按 to 排序，同 to 用状态阶梯裁决。
  const outageFact = resolveConflict(
    outageCandidates.slice().sort((a, b) => (b.to - a.to) || (STATUS_RANK[b.status] - STATUS_RANK[a.status]))
  );
  if (venueFact) facts.push(venueFact);
  if (presenceFact) facts.push(presenceFact);
  if (outageFact) facts.push(outageFact);
  // 动作失败只留最近一条：这是「手感」，不是账本；连续失败合并成一句话就够。
  const actionFact = actionCandidates.slice().sort((a, b) => b.at - a.at)[0] || null;
  if (actionFact) facts.push(actionFact);

  // 未结清的事（2026-12-16）：不再是「又一条失败事件」，而是「这件事还没办成」本身——
  // 带第几次、挂了多久、自己还剩什么路。这是她有情绪的原料；她怎么反应是她的事。
  // 不传 now 时用日志最后时刻当"现在"，保持确定性（逐字可比的测试才跑得动）。
  const effNow = now !== null
    ? now
    : events.reduce((mx, e) => Math.max(mx, Number(e.at) || 0), 0);
  if (effNow > 0) {
    let loops = [];
    try { loops = pickForAnchor(buildUnsettled(eventsFile, effNow), effNow); } catch { loops = []; }
    for (const l of loops) {
      facts.push({
        subject: '我',
        predicate: '没办成的事',
        object: l.action,
        detail: l.detail,
        channel: l.channel,
        attempts: l.attempts,
        sinceText: l.sinceText,
        outOfReach: l.outOfReach,
        paths: l.paths,
        urgency: l.urgency,
        at: l.lastAt,
        fresh: true,
        kind: 'unsettled'
      });
    }
  }
  return facts;
}

/**
 * 按问句检索身份事实（ID-RAG 做法）：问"在哪"→venue 事实，问"是谁"→identity 事实。
 * 没命中关键词时返回全部（让锚点拿到完整上下文）。
 */
export function queryIdentityFacts(facts = [], question = '') {
  const q = String(question ?? '');
  if (/谁|叫什么|名字|身份|你是/.test(q)) {
    const id = facts.filter((f) => f.predicate === '名叫');
    if (id.length) return id;
  }
  if (/在哪|哪里|哪儿|地方|场所|QQ|家|游乐场|电脑/.test(q)) {
    const where = facts.filter((f) => f.predicate === '此刻在');
    if (where.length) return where;
  }
  return facts;
}

/** 事实 → 锚点可用的 state 片段（venue/presence 用真相源，不用缓存）。 */
export function identityFactsToState(facts = []) {
  const name = facts.find((f) => f.predicate === '名叫');
  const venue = facts.find((f) => f.predicate === '此刻在');
  const presence = facts.find((f) => f.predicate === '状态是');
  const outage = facts.find((f) => f.predicate === '刚离开过');
  const out = {};
  if (name) out.identity = name.object;
  if (venue) {
    out.venue = venue.venue;
    // P0：带上时效标记给锚点消费——stale 时降时态，不许再说「我现在在…」。
    out.venueStale = venue.stale === true;
  }
  if (presence) out.presence = presence.presence;
  // 断档事实（2026-12-16）：她坏过就带上去，但只在保鲜期内提。
  if (outage && outage.fresh !== false) {
    out.outage = { ms: outage.ms, from: outage.from, to: outage.to, object: outage.object };
  }
  // 动作失败（2026-12-16）：她刚伸出去的手没够着——短保鲜，过了就不再提。
  const action = facts.find((f) => f.predicate === '刚没做成');
  if (action && action.fresh !== false) {
    out.actionFailure = { action: action.object, detail: action.detail, channel: action.channel, at: action.at };
  }
  // 未结清的事（2026-12-16）：带次数、时长、还有没有路。锚点据此说事实，不说感想。
  const unsettled = facts.filter((f) => f.kind === 'unsettled' && f.fresh !== false);
  if (unsettled.length) {
    out.unsettled = unsettled.map((f) => ({
      action: f.object,
      detail: f.detail,
      channel: f.channel,
      attempts: f.attempts,
      sinceText: f.sinceText,
      outOfReach: f.outOfReach === true,
      paths: Array.isArray(f.paths) ? f.paths : [],
      urgency: f.urgency,
      at: f.at
    }));
  }
  return out;
}

/** 兼容：直接读事件文件渲染第一人称场所（不经过 state.json）。 */
export function renderIdentityFactsLine(eventsFile, now) {
  const facts = buildIdentityFacts(eventsFile, now === undefined ? undefined : { now });
  const v = facts.find((f) => f.predicate === '此刻在');
  if (!v) return '';
  return v.stale ? `我刚才在${v.object}。` : `我现在在${v.object}。`;
}
