/**
 * 人际情绪整合层（2026-10-30）
 *
 * 把三层缝成桥接能直接用的一层：
 *   emotion-lib   算法 —— 事件识别、半衰期衰减、昼夜节律、唤醒意愿
 *   emotion-db    存储 —— 按人记账、整体心情、事件流水、可 SQL 查询
 *   emotion-tiers 档位 —— 0~100 每 20 分一档，跨档才有话要说
 *
 * 为什么要有这一层，而不是让桥接直接调三个模块：
 *   一次「被骂」牵动四处 —— 对那个人的情绪要涨、整体心情要漏一点、事件要落流水、
 *   档位要重算。把这套编排散在 bridge.js 里，等于把「情绪到底怎么运作」埋进一个
 *   三万行的文件；单独一层才能离线测、才能在出错时整块降级。
 *
 * 桥接只需要三个入口：
 *   recordInbound() 每条入站消息记一笔（唯一写入口）
 *   emotionLine()   生成本轮注入给模型的情绪文本（只读）
 *   selfQuery()     她自己查「谁惹我生气了」「我今天被夸了几次」
 *
 * 硬约束：任何异常都降级成空字符串 / 空数组，绝不连累消息流。
 */
import {
  EMOTION_KEYS,
  resolveEmotionConfig,
  createEmotionRecord,
  decayEmotionRecord,
  applyFatigueLoad,
  detectEmotionEvents,
  applyEmotionEvent,
  applyChatBoost,
  addMessageFatigueLoad,
  effectiveFatigueOf,
  buildEmotionPrompt,
  wakeReluctance,
  softGain
} from './emotion-lib.js';
import { createEmotionDb, effectiveEmotion, splitDeltas } from './emotion-db.js';
import { syncEmotionTiers, tierOneLine, buildTierPrompt } from './emotion-tiers.js';
// 情绪自评（2026-11-27）：把模型自己写的 [[feel:...]] 落成事件，替代/补充词表归因。
import { resolveAppraisalConfig, applyAppraisalDeltas } from './emotion-appraisal.js';

/** 漏到整体心情的比例上限；具体还会按亲疏再打折（见 splitDeltas）。 */
const DEFAULT_LEAKAGE = 0.3;

function clamp01to100(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

/** 自查面统一按整数展示，和注入用的 emotionSnapshot 同一口径。 */
function roundedEmotions(emotions) {
  const out = {};
  for (const key of EMOTION_KEYS) out[key] = Math.round(Number(emotions?.[key]) || 0);
  return out;
}

/**
 * 按「记仇账本」（affinity）的好感分调制情绪读数（2026-10-30）。
 *
 * 两套账本原本各记各的：affinity 记「这人对她好不好」（0~100，被骂掉分、被哄涨分），
 * emotion 记「她对这人什么感觉」（8 维含 affection）。互不通信会出现明显违和：
 * 「一个刚骂过她的人，情绪行照样活泼欢快」——affinity 已判敌对，emotion 却还在加温。
 *
 * 这里只在**注入文本那一刻**做一次按人的温度调制：敌对/警惕档压低愉悦与亲近，
 * 高好感档加温。刻意不合并存储：
 *   · 调制只作用于喂给模型的合成值，personRec 真值与 affinity.json 一个字都不动；
 *   · 这样既消掉了矛盾信号，又守住「affinity 是独立账本、按人隔离」的铁律。
 *
 * @param {object} eff   effectiveEmotion 的读数（8 维）
 * @param {number|null} score 该人的 affinity 分；null/undefined 表示不调（老大豁免 / 没打过交道）
 * @param {object} [tiers] { hostile, wary, warm } 档位阈值
 */
export function modulateByAffinity(eff, score, tiers = {}) {
  const out = { ...eff };
  // 没打过交道 / 老大（owner 恒不入账）→ 完全不调。
  // 必须先挡 null/''：Number(null) 是 0 而不是 NaN，直接 Number() 会把「老大豁免」
  // 判成好感 0 的敌对档——那等于把老大当仇人压情绪，正是本函数最不该犯的错。
  if (score === null || score === undefined || score === '') return out;
  const s = Number(score);
  if (!Number.isFinite(s)) return out;
  const hostile = Number(tiers.hostile ?? 20);
  const wary = Number(tiers.wary ?? 40);
  const warm = Number(tiers.warm ?? 78);
  const shift = (k, d) => { out[k] = clamp01to100(Number(out[k] ?? 0) + d); };
  if (s < hostile) {
    // 敌对：明显冷下来、带抵触，不再活泼
    shift('joy', -18); shift('affection', -22); shift('playfulness', -12); shift('anger', 6);
  } else if (s < wary) {
    // 警惕：降温、保持距离
    shift('joy', -9); shift('affection', -13);
  } else if (s > warm) {
    // 暖：加温，可以黏人/撒娇
    shift('joy', 7); shift('affection', 9); shift('playfulness', 4);
  }
  return out;
}

/**
 * 亲疏 0~1：互动次数打底，好感修正。
 * 为什么不用「认识多久」：时间只说明存在，互动次数才说明在意。
 * 为什么好感要参与：一个聊了一百句但天天互怼的人，不该被当成挚友。
 */
export function closenessOf(personRow, personRec) {
  if (!personRow) return 0;
  const n = Math.max(0, Math.min(1, Number(personRow.interactions || 0) / 40));
  const aff = Number(personRec?.emotions?.affection);
  const a = Number.isFinite(aff) ? Math.max(0, Math.min(1, (aff - 20) / 60)) : 0.6;
  // 乘法而非加法：没互动就没有亲疏（n=0 → 0），好感只是在「已经聊过」的基础上加权。
  // 加法会把「从未互动 + 默认好感」算成 0.25，等于给陌生人凭空发一半关系分。
  return Math.max(0, Math.min(1, n * (0.5 + 0.5 * a)));
}

/** 整体心情相对基线偏了多少 —— 用来告诉模型「这股情绪不是针对你」。 */
function moodNote(moodEmotions, ecfg) {
  if (!moodEmotions) return '';
  const b = ecfg.baseline;
  const cands = [];
  // 阈值贴着基线走：基线的两倍左右就算「这天的底色变了」。
  // 定太高会导致「明明被三个人骂过，情绪行还是说心情平稳」——那这个提示就白给了。
  const addUp = (text, value, base, need, polarity) => {
    const v = Number(value);
    const r = Number(base);
    if (!Number.isFinite(v) || !Number.isFinite(r)) return;
    const delta = v - r;
    if (delta < need) return;
    cands.push({ text, polarity, mag: delta / Math.max(1, need) });
  };
  const addDown = (text, value, base, need, polarity) => {
    const v = Number(value);
    const r = Number(base);
    if (!Number.isFinite(v) || !Number.isFinite(r)) return;
    const delta = r - v;
    if (delta < need) return;
    cands.push({ text, polarity, mag: delta / Math.max(1, need) });
  };
  addUp('有点烦', moodEmotions.anger, b.anger, 8, 'neg');
  addUp('情绪低沉', moodEmotions.sadness, b.sadness, 8, 'neg');
  addUp('心里不踏实', moodEmotions.anxiety, b.anxiety, 10, 'neg');
  addUp('很累', moodEmotions.fatigue, b.fatigue, 18, 'neg');
  // 第二批底色（2026-11-10）：被冷落 / 平稳 / 被打断也会渗进整体心情，
  // 否则「整体心情」那句永远只报喜怒哀乐，新情绪在提示词里根本看不见。
  addUp('有点孤单', moodEmotions.lonely, b.lonely, 10, 'neg');
  addUp('有点失落', moodEmotions.disappointed, b.disappointed, 10, 'neg');
  addUp('有点烦躁', moodEmotions.irritated, b.irritated, 10, 'neg');
  addUp('心情不错', moodEmotions.joy, b.joy, 15, 'pos');
  addUp('想亲近人', moodEmotions.affection, b.affection, 15, 'pos');
  addDown('提不起劲', moodEmotions.joy, b.joy, 15, 'neg');
  addDown('心里不太安稳', moodEmotions.content, b.content, 12, 'neg');
  if (!cands.length) return '';

  // 只留最强的两条；且不允许「心情不错 + 情绪低沉」这种正负对撞并列。
  // 2026-11-16 实测事故：一段注入里同时出现「明显开心」和「整体情绪低沉、心情不错」，
  // 模型读到互相打架的两句，通常会把整段情绪提示一起丢掉。
  cands.sort((x, y) => y.mag - x.mag);
  const hardNeg = new Set(['情绪低沉', '提不起劲', '有点烦', '心里不太安稳', '有点失落']);
  let chosen = cands.slice(0, 2);
  if (chosen.some((c) => c.polarity === 'pos')) {
    const kept = chosen.filter((c) => !hardNeg.has(c.text));
    chosen = kept.length ? kept : chosen.filter((c) => c.polarity === 'pos');
  }
  if (!chosen.length) return '';
  return `【整体心情】今天整体${chosen.map((c) => c.text).join('、')}。这不是针对某个人，但会不自觉地带到跟所有人的相处里。`;
}

export function createPeopleEmotion({ dbPath, getConfig = null, log = () => {}, readOnly = false } = {}) {
  const db = createEmotionDb(dbPath, { log, readOnly });
  const ecfgOf = () => resolveEmotionConfig(getConfig ? getConfig() : {});

  function loadPersonRec(qq, ecfg, now) {
    const saved = qq ? db.loadPersonRecord(qq) : null;
    if (saved) return saved;
    return createEmotionRecord(ecfg, now);
  }

  function loadMoodRec(ecfg, now) {
    const saved = db.loadMoodRecord();
    if (saved) return saved;
    return createEmotionRecord(ecfg, now);
  }

  return {
    get available() {
      return db.available;
    },

    /**
     * 记一笔「对方此刻的情绪」到 event_log（2026-11-19，纯本地、零 token）。
     * 与 recordInbound 的区别：那条算的是「她自己被带动的情绪」，这条记的是客观观测——
     * 谁常焦虑、谁爱发火，日积月累成可查的长期印象。只写事件流水，不碰 feeling/mood，
     * 因此不影响她自己的情绪账与好感/亲密轴；异常一律降级，不连累消息流。
     * @returns {boolean} 是否写入成功
     */
    recordPeerEmotion(read = null, { qq = '', name = '', conv = '', at = Date.now() } = {}) {
      try {
        if (!db.available || !read || !read.key) return false;
        db.recordEvent({
          at,
          qq: qq ? String(qq) : null,
          name: name ? String(name) : '',
          conv: conv ? String(conv) : null,
          type: 'peer_emotion',
          cause: String(read.label || read.key),
          deltas: {
            key: read.key,
            intensity: Number(read.intensity) || 0,
            valence: Number(read.valence) || 0,
            arousal: Number(read.arousal) || 0,
            polarity: String(read.polarity || ''),
            negated: !!read.negated,
            uncertain: !!read.uncertain
          }
        }, at);
        return true;
      } catch (error) {
        log(`[情绪·人际] 记对方情绪失败：${error?.message ?? error}`);
        return false;
      }
    },

    /**
     * 把「时间驱动的被冷落心跳」同步进整体心情主账本。
     * 为什么必须有这个入口：emotionStore（state/emotion.json）是旧账本，有 qq 时
     * 提示词走的是这里的 SQLite mood 账本；只写旧账本的话，孤独/失落数值再涨，
     * 模型看到的情绪行也永远不变。上一轮靠纯文本注记绕开了，这里修到根因。
     * 只读写 mood，不碰按人记录与 affinity；异常一律降级，不连累消息流。
     */
    applyMoodDeltas(deltas = {}, opts = {}) {
      try {
        if (!db.available || !deltas || typeof deltas !== 'object') return false;
        const ecfg = ecfgOf();
        const now = Number(opts.at) || Date.now();
        const rec = loadMoodRec(ecfg, now);
        if (!rec.emotions) rec.emotions = {};
        const cap = Number(opts.cap) || 100;
        for (const [k, v] of Object.entries(deltas)) {
          if (!EMOTION_KEYS.includes(k)) continue;
          const d = Number(v);
          if (!Number.isFinite(d) || d === 0) continue;
          const cur = clamp01to100(Number(rec.emotions[k] ?? ecfg.baseline[k] ?? 0));
          // 正增量受 tickCap 钳住；负增量只做 0~100 归一，避免「歇久了反而无限冷」。
          rec.emotions[k] = d > 0 ? Math.min(cap, clamp01to100(cur + d)) : clamp01to100(cur + d);
        }
        rec.updatedAt = now;
        db.saveMoodRecord(rec, now);
        return true;
      } catch (error) {
        log(`[情绪·人际] 整体心情同步异常（不影响消息流）：${error?.message ?? error}`);
        return false;
      }
    },

    /**
     * 一条入站消息记一笔。唯一写入口。
     *
     * @param {object} m
     * @param {string} m.qq    说话人 QQ（群聊传成员，不是群号）
     * @param {string} [m.name] 显示名
     * @param {string} [m.conv] 会话 key，仅供流水追溯
     * @param {string} [m.text] 正文
     * @param {boolean} [m.isOwner]
     * @param {boolean} [m.isGroup]
     * @param {boolean} [m.directedAtSelf]
     * @param {boolean} [m.hasMedia] 发了图/语音（无文字时的轻互动）
     * @param {string} [m.selfPrevText] 她本会话上一条自己说的话（情境归因用）
     * @param {number} [m.selfPrevAt] 那条话的时间戳
     * @param {string} [m.selfPrevTone] 那条话的情绪标签（message-aim.detectTone）
     * @param {number} [m.msgsAfterSelf] 她说完后对方插过几条话（>1 不算紧接着的反应）
     * @param {number} [m.at]
     * @returns {{events:any[], applied:any[], crossed:any[], tiers:object, person:object|null, mood:object|null}}
     */
    recordInbound(m = {}) {
      const empty = { events: [], applied: [], crossed: [], tiers: {}, person: null, mood: null };
      try {
        // 库不可用就别记账：没有持久化，记了也是每轮归零的假数据。
        if (!db.available) return empty;
        const ecfg = ecfgOf();
        if (!ecfg.enabled) return empty;
        const now = Number(m.at) || Date.now();
        const qq = m.qq ? String(m.qq) : '';
        const name = m.name ? String(m.name) : '';
        if (!qq) return empty;

        // 先落档案：interactions +1，同名/改名都能刷新。
        db.touchPerson(qq, name, now);
        const personRow = db.personRow(qq);

        const personRec = loadPersonRec(qq, ecfg, now);
        const moodRec = loadMoodRec(ecfg, now);
        decayEmotionRecord(personRec, ecfg, now);
        decayEmotionRecord(moodRec, ecfg, now);

        const body = m.hasMedia && !m.text ? '发来一张图' : String(m.text || '');
        // 灰度：appraisal.replaceRules=true 时词表事件下线，情绪改由模型自评驱动。
        const events = resolveAppraisalConfig(ecfg).replaceRules ? [] : detectEmotionEvents(body, {
          sender: name || '对方',
          isOwner: !!m.isOwner,
          isGroup: !!m.isGroup,
          directedAtSelf: !!m.directedAtSelf,
          // 情境归因（2026-11-19）：她本会话上一条自己说的话，用来判「这句气话是不是她先惹的」。
          selfPrevText: m.selfPrevText || '',
          selfPrevAt: Number(m.selfPrevAt) || 0,
          selfPrevTone: m.selfPrevTone || '',
          msgsAfterSelf: Number(m.msgsAfterSelf) || 0,
          // 关系分档后的「不要你了」反应（cling/calm/relieved），由桥接算好传入。
          abandonStance: m.abandonStance || '',
          now,
          attribution: ecfg.attribution
        });

        const closeness = closenessOf(personRow, personRec);
        const applied = [];
        for (const event of events) {
          const delta = applyEmotionEvent(personRec, event, ecfg, {
            now,
            isOwner: !!m.isOwner,
            isGroup: !!m.isGroup,
            directedAtSelf: !!m.directedAtSelf
          });
          if (!delta) continue;
          applied.push({ type: event.type, cause: event.cause, delta });

          // 大部分留在这个人身上（personRec 已经拿满额），少部分漏进整体心情。
          // 越在意的人，越能把她的整体心情搅动起来 —— 这不是 bug，是「波及」的来源。
          const { global } = splitDeltas(delta, { closeness, leakage: DEFAULT_LEAKAGE });
          for (const [dim, d] of Object.entries(global)) {
            if (!EMOTION_KEYS.includes(dim) || !Number(d)) continue;
            moodRec.emotions[dim] = clamp01to100(Number(moodRec.emotions[dim]) + Number(d));
          }
          moodRec.updatedAt = now;

          db.recordEvent({
            at: now,
            qq,
            conv: m.conv || null,
            type: event.type,
            cause: event.cause,
            deltas: delta
          }, now);
        }

        // 2026-12-09：私聊是疲惫赦免（ownerScale=0 → 消耗为 0），但「她刚跟人说过话」
        // 跟计不计费无关——疲惫恢复时钟只认这个时间戳，所以在这里无条件写。
        // （addMessageFatigueLoad 里也写了一次，这是兜住它提前 return 的路径。）
        moodRec.lastMessageAt = now;

        // ── 越聊越嗨（2026-10-30）──────────────────────────────────────────
        // 互动本身就把困倦压下去、把精神抬起来；曲线只是空闲时的作息锚点。
        // 连击：距上次互动不超过 livelyWindowMs 就累加，否则归零（对话停下后
        // 由昼夜曲线接管）。连击状态存在整体心情记录上（它是跨会话的共享时钟）。
        // 被骂/吵架不算「聊嗨了」：命中攻击类事件就打断连击，这一条不加油。
        {
          const cb = ecfg.chatBoost;
          if (cb && cb.enabled !== false) {
            const hostile = events.some((e) => e.type === 'attack' || e.type === 'attack_dirty' || e.type === 'hurt_owner');
            const since = now - Number(moodRec.lastInteractionAt || 0);
            const win = Number(cb.livelyWindowMs || 120000);
            let streak = Number.isFinite(Number(moodRec.chatStreak)) ? Number(moodRec.chatStreak) : 0;
            if (!(since >= 0) || since > win) streak = 0;
            moodRec.lastInteractionAt = now;
            const envScaleNow = (m.isGroup && !m.directedAtSelf) ? ecfg.groupScale : (m.isOwner ? ecfg.ownerScale : 1);
            // 2026-12-04 真人口径：聊得再嗨，客观负担照常累积；吵架是情绪劳动，×1.5。
            // chatBoost 压的只是主观困倦（咖啡因式遮蔽），不能把它当成「没累」。
            const loadCost = addMessageFatigueLoad(moodRec, ecfg, { now, streak, envScale: envScaleNow, hostile });
            if (loadCost > 0) {
              applied.push({ type: 'fatigueLoad', cause: hostile ? '争执耗神' : '聊天耗神', delta: { fatigueLoad: loadCost } });
              try {
                db.recordEvent({ at: now, qq, conv: m.conv || null, type: 'fatigueLoad',
                  cause: hostile ? '争执耗神' : '聊天耗神', deltas: { fatigueLoad: loadCost } }, now);
              } catch {}
            }
            if (hostile) {
              // 被骂/吵架不是「聊嗨了」：打断连击，这一条不加油。
              moodRec.chatStreak = 0;
            } else {
              streak = Math.min(Number(cb.maxStreak || 5), streak + 1);
              moodRec.chatStreak = streak;

              // 正在生气/伤心/不安时聊天不会「嗨」，反而更耗神：正性系数压低。
              const pe = personRec.emotions;
              const negative = Number(pe.anger) + Number(pe.sadness) + Number(pe.anxiety);
              const posFactor = Math.max(0, Math.min(1, 1 - negative / 120));
              const envScale = envScaleNow;

              const boost = applyChatBoost(personRec, ecfg, { now, streak, envScale, posFactor });
              if (boost && boost.applied && Object.keys(boost.applied).length) {
                applied.push({ type: 'chatBoost', cause: '越聊越精神', delta: boost.applied });
                // 整体心情也漏一点（沿用 splitDeltas 的漏法理念），让她全局都「被聊嗨了」。
                if (posFactor > 0.05) {
                  const fatigueFloor = Number(cb.floorFatigue ?? 10);
                  for (const [dim, d] of Object.entries(boost.applied)) {
                    let g = Number(d) * DEFAULT_LEAKAGE;
                    // 整体心情同样有软上限：否则 joy/playfulness 会被每条消息顶在 100。
                    if (g > 0) g = softGain(moodRec.emotions[dim], g);
                    let next = clamp01to100(Number(moodRec.emotions[dim]) + g);
                    // 个人层一直有 floor 保护，整体层原来漏了 —— 负增量会把 fatigue 一路压到 0。
                    if (dim === 'fatigue' && g < 0) next = Math.max(fatigueFloor, next);
                    const real = round1(next - Number(moodRec.emotions[dim]));
                    if (!real) continue;
                    moodRec.emotions[dim] = next;
                  }
                  moodRec.updatedAt = now;
                }
              }
            }
          }
        }

        // 档位重算：跨档信息返回给调用方决定要不要注入完整描述。
        const tierRes = syncEmotionTiers(personRec, {});

        // 落盘：完整记录（含 history / circadianAt）+ 8 维镜像（供 SQL 查询）。
        db.savePersonRecord(qq, personRec, now);
        db.writeFeeling(qq, personRec.emotions, ecfg, now);
        db.saveMoodRecord(moodRec, now);
        db.writeMood(moodRec.emotions, ecfg, now);

        return {
          events,
          applied,
          crossed: tierRes.crossed,
          tiers: tierRes.tiers,
          person: personRec,
          mood: moodRec
        };
      } catch (error) {
        log(`[情绪·人际] 记账异常（不影响消息流）：${error?.message ?? error}`);
        return empty;
      }
    },

    /**
     * 撤销一笔按人账（2026-11-28）：语义判定说「这话没这回事」时，把 recordInbound 写进去的
     * 数值原样减回来，并在 event_log 落一条 type=revoke 的流水（不删原行，要留证）。
     *
     * 只减不减零：整体心情那边原来对正增量做过 softGain 削弱、对负增量做过 0~100 归一，
     * 反向算不出精确原值，所以这里**宁可多减一点**——方向是「撤销冤枉」，
     * 多减的幅度受漏出比例（≤30%）限制，比让她带着-48 的难过过日子划算得多。
     *
     * @param {object} p
     * @param {string} p.qq 说话人 QQ
     * @param {Array}  p.applied recordInbound 返回的 applied（含实际写入的 delta）
     * @param {string[]} p.types 要撤销的事件类型
     */
    revokeInbound({ qq = '', conv = '', applied = [], types = [], reason = '', at = Date.now() } = {}) {
      const out = { revoked: [] };
      try {
        if (!db.available) return out;
        const q = String(qq || '');
        const want = new Set((Array.isArray(types) ? types : []).map(String));
        const items = (Array.isArray(applied) ? applied : [])
          .filter((a) => a && a.delta && want.has(String(a.type)));
        if (!q || !items.length) return out;
        const ecfg = ecfgOf();
        const now = Number(at) || Date.now();
        const personRec = loadPersonRec(q, ecfg, now);
        const moodRec = loadMoodRec(ecfg, now);

        for (const it of items) {
          const back = {};
          for (const [dim, amount] of Object.entries(it.delta)) {
            if (!EMOTION_KEYS.includes(dim)) continue;
            const a = Number(amount);
            if (!Number.isFinite(a) || !a) continue;
            // 按人层：直接减回去。
            personRec.emotions[dim] = round1(clamp01to100(Number(personRec.emotions[dim]) - a));
            back[dim] = round1(-a);
            // 整体层：当初是 value*DEFAULT_LEAKAGE 漏出来的（正增量还被 softGain 削过一次），
            // 这里按同口径减回，负增量保留 fatigue 地板。
            let g = -a * DEFAULT_LEAKAGE;
            let next = clamp01to100(Number(moodRec.emotions[dim]) + g);
            if (dim === 'fatigue' && g < 0) next = Math.max(Number(ecfg.chatBoost?.floorFatigue ?? 10), next);
            moodRec.emotions[dim] = next;
          }
          if (!Object.keys(back).length) continue;
          out.revoked.push({ type: it.type, delta: back });
        }
        if (!out.revoked.length) return out;

        personRec.updatedAt = now;
        moodRec.updatedAt = now;
        try { syncEmotionTiers(personRec, {}); } catch { /* 档位重算失败不影响数值 */ }
        db.savePersonRecord(q, personRec, now);
        db.writeFeeling(q, personRec.emotions, ecfg, now);
        db.saveMoodRecord(moodRec, now);
        db.writeMood(moodRec.emotions, ecfg, now);
        for (const r of out.revoked) {
          db.recordEvent({
            at: now,
            qq: q,
            conv: conv || null,
            type: 'revoke',
            cause: String(reason || '语义否决：这句话不成立').slice(0, 120),
            deltas: { ...r.delta, revokedType: r.type }
          }, now);
        }
        return out;
      } catch (error) {
        log(`[情绪·人际] 撤销记账失败（不影响消息流）：${error?.message ?? error}`);
        return out;
      }
    },

    /**
     * 模型自评写入（2026-11-27）：出站前从回复里解析出 [[feel:...]] 后调用。
     * 与 recordInbound 相反：那条记「对方的话让她怎样」，这条记「她自己承认被怎样触动」。
     * 群聊拿不到发送者 QQ 时只记整体心情，不硬塞给某个人。
     * @returns {{applied: object, entry: object|null}}
     */
    recordAppraisal({ qq = '', name = '', conv = '', items = [], cause = '', isOwner = false, isGroup = false, directedAtSelf = true, at = Date.now() } = {}) {
      try {
        if (!db.available) return { applied: {}, entry: null };
        const ecfg = ecfgOf();
        if (!ecfg.enabled) return { applied: {}, entry: null };
        const acfg = resolveAppraisalConfig(ecfg);
        if (!acfg.enabled || !Array.isArray(items) || !items.length) return { applied: {}, entry: null };
        const now = Number(at) || Date.now();
        const q = qq ? String(qq) : '';
        const moodRec = loadMoodRec(ecfg, now);
        decayEmotionRecord(moodRec, ecfg, now);
        let applied = {};
        if (q) {
          db.touchPerson(q, name, now);
          const personRec = loadPersonRec(q, ecfg, now);
          decayEmotionRecord(personRec, ecfg, now);
          applied = applyAppraisalDeltas(personRec, { items, cause }, ecfg, { now, isOwner, isGroup, directedAtSelf });
          if (Object.keys(applied).length) {
            // 和入站同一条漏法：大部分留在本人账上，少部分波及整体心情。
            const closeness = closenessOf(db.personRow(q), personRec);
            const { global } = splitDeltas(applied, { closeness, leakage: DEFAULT_LEAKAGE });
            for (const [dim, d] of Object.entries(global)) {
              if (!EMOTION_KEYS.includes(dim) || !Number(d)) continue;
              moodRec.emotions[dim] = clamp01to100(Number(moodRec.emotions[dim]) + Number(d));
            }
            moodRec.updatedAt = now;
            syncEmotionTiers(personRec, {});
            db.savePersonRecord(q, personRec, now);
            db.writeFeeling(q, personRec.emotions, ecfg, now);
          }
        } else {
          // 群聊/拿不到人：只记整体心情，按群聊折减（不冒充某个人的账）。
          applied = applyAppraisalDeltas(moodRec, { items, cause }, ecfg, { now, isOwner: false, isGroup: true, directedAtSelf: false });
        }
        if (!Object.keys(applied).length) return { applied: {}, entry: null };
        db.saveMoodRecord(moodRec, now);
        db.writeMood(moodRec.emotions, ecfg, now);
        db.recordEvent({ at: now, qq: q || null, conv: conv || null, type: 'appraisal', cause, deltas: applied }, now);
        return { applied, entry: { type: 'appraisal', cause, delta: applied } };
      } catch (error) {
        log(`[情绪·自评] 记账异常（不影响发送）：${error?.message ?? error}`);
        return { applied: {}, entry: null };
      }
    },

    /**
     * 生成这一轮注入给模型的情绪文本。只读，不写库。
     *
     * @param {object} o
     * @param {string} o.qq
     * @param {string} [o.reason] bootstrap 时给完整规则
     * @param {any[]} [o.crossed] recordInbound 返回的跨档信息（有则给完整描述）
     * @param {number} [o.at]
     */
    emotionLine(o = {}) {
      try {
        // 库不可用就闭嘴：否则每轮都会吐一条「心情比较平」的基线假情绪，
        // 既没信息量，又会盖掉本该由记忆/关系带来的真实语气。
        if (!db.available) return '';
        const ecfg = ecfgOf();
        if (!ecfg.enabled || ecfg.includeInPrompt === false) return '';
        const now = Number(o.at) || Date.now();
        const qq = o.qq ? String(o.qq) : '';
        const personRec = loadPersonRec(qq, ecfg, now);
        const moodRec = loadMoodRec(ecfg, now);
        decayEmotionRecord(personRec, ecfg, now);
        decayEmotionRecord(moodRec, ecfg, now);

        const personRow = qq ? db.personRow(qq) : null;
        const closeness = closenessOf(personRow, personRec);
        const effectiveRaw = effectiveEmotion(personRec, moodRec, { closeness, cfg: ecfg });
        // 按这个人的好感度做一次温度调制（只读，不落库）——见 modulateByAffinity 注释。
        // 只对喂给模型的合成值生效，personRec 真值与 affinity 账本都不动。
        const effective = (o.affinityScore === undefined || o.affinityScore === null)
          ? effectiveRaw
          : modulateByAffinity(effectiveRaw, o.affinityScore, o.affinityTiers || {});

        // 用 effective 造一条只读记录喂给既有格式化函数；updatedAt 设成 now，
        // 避免 buildEmotionPrompt 内部再衰减一次（它已经在上面衰减过了）。
        // fatigueLoad 一起带上：困倦档要用「合成疲惫」算，不然私聊里
        // 聊嗨把主观困倦压下去后，她就永远显不出「累了还在应你」。
        const synthetic = { ...personRec, emotions: effective, updatedAt: now, fatigueLoad: moodRec.fatigueLoad };
        const lines = [];
        const head = buildEmotionPrompt(synthetic, ecfg, { full: o.reason === 'bootstrap', now });
        if (head) lines.push(head);

        const tierRes = syncEmotionTiers(synthetic, {});
        const tierFull = buildTierPrompt(Array.isArray(o.crossed) ? o.crossed : [], tierRes.tiers, { now });
        if (tierFull) lines.push(tierFull);
        else if (Object.keys(tierRes.tiers).length) {
          const one = tierOneLine(tierRes.tiers);
          if (one) lines.push(`【此刻情绪档】${one}`);
        }

        // 个人情绪已由上面的 buildEmotionPrompt 表达（它读的是 blend 后的 effective）。
        // 这里只额外补一句「整体心情」：她需要对「对这个人有点冲」有解释，
        // 否则会误以为是这人招她 —— 而实际上她今天只是被别的事拖低了。
        const globalNote = moodNote(moodRec.emotions, ecfg);
        if (globalNote) lines.push(globalNote);

        return lines.join('\n');
      } catch (error) {
        log(`[情绪·人际] 生成情绪行失败：${error?.message ?? error}`);
        return '';
      }
    },

    /** 唤醒意愿：困/烦到一定程度，她自己决定这条群消息不接。 */
    reluctance(o = {}) {
      try {
        const ecfg = ecfgOf();
        const now = Number(o.at) || Date.now();
        const qq = o.qq ? String(o.qq) : '';
        const personRec = loadPersonRec(qq, ecfg, now);
        const moodRec = loadMoodRec(ecfg, now);
        // 只读路径也要先衰减：否则疲劳/生气停在最后一次写入的时刻，
        // 凌晨三点还拿下午的困倦值去判「该不该说话」。
        decayEmotionRecord(personRec, ecfg, now);
        decayEmotionRecord(moodRec, ecfg, now);
        const personRow = qq ? db.personRow(qq) : null;
        const closeness = closenessOf(personRow, personRec);
        const effective = effectiveEmotion(personRec, moodRec, { closeness, cfg: ecfg });
        const synthetic = { ...personRec, emotions: effective, updatedAt: now };
        return wakeReluctance(synthetic, ecfg, {
          now,
          isGroup: o.isGroup !== false,
          directedAtSelf: !!o.directedAtSelf
        });
      } catch (error) {
        log(`[情绪·人际] 唤醒意愿计算失败：${error?.message ?? error}`);
        return { reluctant: false, level: 0, reason: '' };
      }
    },

    /** 她对某个人的当前情绪（含整体心情波及后的实际值）。 */
    snapshot(o = {}) {
      try {
        const ecfg = ecfgOf();
        const now = Number(o.at) || Date.now();
        const qq = o.qq ? String(o.qq) : '';
        const personRec = loadPersonRec(qq, ecfg, now);
        const moodRec = loadMoodRec(ecfg, now);
        decayEmotionRecord(personRec, ecfg, now);
        decayEmotionRecord(moodRec, ecfg, now);
        // decay 在「距上次落盘 <1s」时会早退，老账首次读会错过负荷初始化；
        // 这里显式补一次（同一时刻幂等，不会重复累积）。
        applyFatigueLoad(moodRec, ecfg, now);
        const personRow = qq ? db.personRow(qq) : null;
        const closeness = closenessOf(personRow, personRec);
        // 2026-12-04 真人口径：对外 fatigue 取「主观困倦 vs 客观负担」的合成值；
        // 原始主观值另留 moodRaw，避免排障时看不出 chatBoost 把困倦压了多少。
        const eff = effectiveEmotion(personRec, moodRec, { closeness, cfg: ecfg });
        const fatigue = Math.round(effectiveFatigueOf(moodRec, ecfg) * 10) / 10;
        return {
          person: qq ? db.personRow(qq) : null,
          closeness,
          feeling: personRec.emotions,
          mood: { ...moodRec.emotions, fatigue },
          moodRaw: moodRec.emotions,
          fatigueLoad: Math.round(Number(moodRec.fatigueLoad) || 0),
          effective: eff ? { ...eff, fatigue } : null
        };
      } catch {
        return null;
      }
    },

    /**
     * 她自己的查询入口。给工具面用：
     *   events  谁最近惹我 / 被夸 / 被亲近（事件流水）
     *   people  最近跟谁说过话
     *   feeling 我对某个人什么感觉
     *   mood    我现在整体什么状态
     */
    selfQuery(q = {}) {
      const action = String(q.action || 'events');
      const ecfg = ecfgOf();
      const now = Number(q.at) || Date.now();
      try {
        if (action === 'people') {
          return { action, people: db.recentPeople(q.limit ?? 10) };
        }
        if (action === 'feeling') {
          const qq = q.qq ? String(q.qq) : '';
          const personRow = qq ? db.personRow(qq) : null;
          if (!personRow) return { action, person: null, feeling: null };
          // 自查必须和注入同源：feeling 表存的是写入瞬间的原值、读取不衰减，
          // 直接读会告诉她「我对这人怒气 99」，而实际语气早已回落（2026-11-16 实测）。
          const rec = loadPersonRec(qq, ecfg, now);
          decayEmotionRecord(rec, ecfg, now);
          return { action, person: personRow, feeling: { emotions: roundedEmotions(rec.emotions), updatedAt: now } };
        }
        if (action === 'mood') {
          const rec = loadMoodRec(ecfg, now);
          decayEmotionRecord(rec, ecfg, now);
          applyFatigueLoad(rec, ecfg, now);
          const fatigueShown = Math.round(effectiveFatigueOf(rec, ecfg) * 10) / 10;
          return {
            action,
            mood: {
              emotions: { ...roundedEmotions(rec.emotions), fatigue: fatigueShown },
              // 真人口径拆解：load=客观累积负担，subjective=被 chatBoost 压过的主观困倦，
              // shown=对外显示/唤醒判定用的合成值。三者分开，免得再把「低疲惫」误读成没累。
              fatigueLoad: Math.round((Number(rec.fatigueLoad) || 0) * 10) / 10,
              fatigueSubjective: Number(rec.emotions?.fatigue) || 0,
              fatigueShown,
              // 2026-11-24：这里原写 updatedAt: now，把「刚查了一次」当成「刚记了一笔」。
              // 控制台据此显示「状态更新于 刚刚」，看着像账本一直在动，其实只是在读。
              // 改成账本自己的落盘时间；checkedAt 保留查询时刻，语义别混。
              updatedAt: Number(rec.updatedAt) || now,
              checkedAt: now
            }
          };
        }
        if (action === 'count') {
          return { action, count: db.peopleCount() };
        }
        return {
          action: 'events',
          events: db.queryEvents({
            qq: q.qq || undefined,
            type: q.type || undefined,
            since: q.since,
            until: q.until,
            limit: q.limit ?? 20
          })
        };
      } catch (error) {
        log(`[情绪·人际] 查询失败：${error?.message ?? error}`);
        return { action, error: true, events: [] };
      }
    },

    close() {
      try { db.close(); } catch {}
    }
  };
}
