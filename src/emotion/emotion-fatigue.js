// 情绪系统 · 疲惫与情境判定（2026-12-11 从 emotion-lib.js 拆出，第一刀：只搬不改）
//
// 真人疲惫累计（Process S × Process C）、聊天增益、情绪事件识别与应用、快照。
//
// 不做什么：不碰文件、不拼提示词、不定义记录形状（那些在 emotion-core.js）。

// 2026-12-16：这些纯段已搬进 emotion-core.js（fatigue 849 行越过 file-cap 800 线）。
// 必须 import 回本地绑定再 export —— 只写 `export … from` 的话本模块内部调用会 ReferenceError。
import { localDayKey, chatFatigueFloor, applyChatBoost, normalizeText, intensityWord, MODE_LABELS } from './emotion-core.js';
export { localDayKey, chatFatigueFloor, applyChatBoost, normalizeText, intensityWord, MODE_LABELS };
import { classifyMessage } from '../affinity/affinity-lib.js';
import { assessAttribution, ATTRIBUTION_DEFAULTS, detectAbandon, detectFarewell } from './emotion-modulation-lib.js';
import { numClamped as num } from '../shared-utils.js';
import { EMOTION_KEYS, EMOTION_DEFAULTS, MAX_HISTORY, clamp01to100, round1, resolveEmotionConfig, EMOTION_EVENTS, circadianFatigueTarget, applyCircadianFatigue } from './emotion-core.js';

export function decayEmotionRecord(rec, cfg, now = Date.now()) {
  if (!rec || !rec.emotions) return false;
  const last = Number(rec.updatedAt) || now;
  const elapsed = now - last;
  if (elapsed < 1000) return false;
  const ecfg = cfg || resolveEmotionConfig({});
  // 连击随沉默失效：超过 livelyWindowMs 没互动即清零，让昼夜曲线重新接管。
  if (Number.isFinite(Number(rec.chatStreak)) && Number.isFinite(Number(rec.lastInteractionAt))
      && (now - Number(rec.lastInteractionAt)) > (Number(ecfg.chatBoost?.livelyWindowMs) || 120000)) {
    rec.chatStreak = 0;
  }
  for (const key of EMOTION_KEYS) {
    const halfLife = Math.max(60 * 1000, Number(ecfg.halfLifeMs[key]) * ecfg.decayScale);
    const factor = Math.pow(0.5, elapsed / halfLife);
    const base = Number(ecfg.baseline[key]) || 0;
    const cur = Number(rec.emotions[key]);
    rec.emotions[key] = clamp01to100(base + ((Number.isFinite(cur) ? cur : base) - base) * factor);
  }
  rec.updatedAt = now;
  // 昼夜水位必须在 updatedAt 推进之后算，但它的锚点得是**漂移前**的时刻：
  // 若直接用新的 updatedAt，elapsed 恒为 0，困倦就永远涨不上去。
  if (!Number.isFinite(Number(rec.circadianAt))) {
    // 首次记录：直接落到当前作息水位。凌晨三点启动就该立刻犯困，
    // 不该让她精神抖擞地再爬二十分钟。
    const target = circadianFatigueTarget(now, ecfg);
    if (target != null) rec.emotions.fatigue = target;
    rec.circadianAt = now;
  } else {
    applyCircadianFatigue(rec, ecfg, now);
  }
  // 真人疲惫累计：主观困倦（emotions.fatigue）仍由昼夜/聊天驱动，
  // 客观负担（fatigueLoad）按清醒时间独立累积、静默时恢复；二者合成才算真疲惫。
  applyFatigueLoad(rec, ecfg, now);
  return true;
}

// ── 真人疲惫累计（2026-12-04）────────────────────────────────────────────
// 借鉴睡眠双过程模型：Process S（腺苷随清醒累积、睡眠清除）× Process C（昼夜水位）。
// 现有 emotions.fatigue 只是「主观困倦」，chatBoost 每条消息都在往下压（咖啡因式遮蔽），
// 所以控制台永远显示十几。这份 fatigueLoad 是底下真正累积的负担，静默才恢复。
// 两者合成才是对外口径：真累了，聊得再嗨也盖不住。
export function isFatigueNight(now, cfg) {
  const h = new Date(now).getHours();
  const from = Number(cfg.nightFromHour ?? 23);
  const to = Number(cfg.nightToHour ?? 7);
  return from > to ? (h >= from || h < to) : (h >= from && h < to);
}

/**
 * 按清醒/静默时间推进客观疲惫负担（惰性、幂等；与 circadianAt 同口径）。
 * 老记录没有 fatigueLoadAt 锚点：从当天 07:00 醒来算起（最多回溯 maxCatchupHours），
 * 不能只看 lastInteractionAt —— 刚回过一句就把熬夜的旧账一笔勾销，正是假低疲惫的根因。
 */
export function applyFatigueLoad(rec, cfg, now = Date.now()) {
  const ecfg = cfg || resolveEmotionConfig({});
  const fc = ecfg.fatigueLoad;
  if (!fc || fc.enabled === false || !rec) return false;
  const raw = Number(rec.fatigueLoadAt);
  const rawLoad = Number(rec.fatigueLoad);
  const firstInit = !Number.isFinite(rawLoad);
  let last;
  if (firstInit) {
    // 真人起点：以当天 07:00 为「醒来时刻」（凌晨未过 7 点则取前一天），
    // 最多回溯 maxCatchupHours。不能只看 lastInteractionAt —— 刚回过一句就被当成刚醒，
    // 熬夜的旧账会被一笔勾销，这正是「控制台疲惫一直是十几」的根因。
    const wake = new Date(now);
    if (wake.getHours() < 7) wake.setDate(wake.getDate() - 1);
    wake.setHours(7, 0, 0, 0);
    const earliest = now - Number(fc.maxCatchupHours ?? 6) * 3600000;
    const inAt = Number(rec.lastInteractionAt);
    const recent = Number.isFinite(inAt) && inAt > 0 ? inAt : now;
    last = Math.max(earliest, Math.min(recent, wake.getTime()));
  } else {
    last = Number.isFinite(raw) && raw > 0 ? raw : Number(rec.lastInteractionAt) || now;
  }
  if (!Number.isFinite(last) || last <= 0) last = now;
  if (last > now) last = now;
  const elapsed = now - last;
  if (elapsed < 60000) return false;
  let load = firstInit ? 0 : Math.max(0, rawLoad);
  // 2026-12-08 修（A）：恢复门槛原来挂在 lastInteractionAt 上，而自主心跳/群心跳每 20~30 分钟
  // 就刷新它 —— 等于「她一直在替自己工作，账本却以为她刚休息过」→ 负荷顶到 100 永不回落。
  // 现在只看 lastMessageAt（只有真人消息才写），自主活动不再阻断恢复。
  const lastMsg = Number(rec.lastMessageAt);
  const refAt = Number.isFinite(lastMsg) && lastMsg > 0 ? lastMsg : 0;
  const idleWindow = Number(fc.idleRecoverAfterMs || 20 * 60 * 1000);
  const idle = !firstInit && (refAt > 0 ? (now - refAt) > idleWindow : true);
  // 2026-12-08 补（B）睡眠重置：每天第一次早间算账时，若整夜没有真人消息，
  // 视为睡过一觉，负荷衰减一截。没有日锚点的话，负荷只会在 100 附近震荡。
  const wakeH = Number(fc.wakeHour ?? 7);
  const todayKey = localDayKey(now);
  if (rec.sleepResetDay !== todayKey) {
    const hour = new Date(now).getHours();
    const slept = refAt === 0 || (now - refAt) > Number(fc.sleepCertifyHours ?? 6) * 3600000;
    if (hour >= wakeH && hour < wakeH + 4 && slept) {
      load = Math.round(load * Number(fc.sleepResetRatio ?? 0.45) * 10) / 10;
    }
    rec.sleepResetDay = todayKey;
  }
  // ── 双过程模型（Borbély 1982，2026-12-09 换）──────────────────────────
  // 睡眠压力 S 是指数饱和的：越接近上限涨得越慢，所以不会像线性累加那样
  // 长期贴在 100 不动（今晚实测就是这个毛病）。昼夜节律 C 调制积累速率：
  // 凌晨 4 点最高、下午 3 点最低——她会是「下午犯困、傍晚缓过来、深夜撑不住」。
  // 阈值判定不在这里，这里只负责「她有多累」这一条曲线。
  const Smax = Number(fc.maxLoad ?? 100);                // 硬上限（保险丝）
  const Sphys = Number(fc.physiologicalMax ?? 85);        // 醒着时能到的生理上限
  // 旧线性模型会把负荷顶死在 100，而新模型在非静默时只能升不能降，
  // 不校准就永远出不来。首次遇到旧账按生理上限截一次，只做一次。
  if (rec.fatigueModel !== 'v2') {
    load = Math.min(load, Sphys);
    rec.fatigueModel = 'v2';
  }
  // 2026-12-10：把「聊天急性疲劳」从睡眠压力里拆出来（原来每条消息 +1.5 直接堆进总账，
  // 一天 300 多条群消息把 load 顶死 100，之后无论怎么休息都降不下来）。
  // 旧账一次性截到生理上限，只做一次；之后聊天只写 chatLoad。
  if (rec.chatSplit !== true) {
    load = Math.min(load, Sphys);
    rec.chatSplit = true;
  }
  // 2026-12-10：旧账的 85 分也是「被聊天顶到 100 再截下来」的假值，不是真睡了多久。
  // 一次性按双过程模型从「今天醒来时刻」重算：醒 7 小时就该是 35 分左右，
  // 而不是继承昨天的残留。只做一次，之后照常按时间推。
  if (rec.sRebase !== true) {
    const wake = new Date(now);
    if (wake.getHours() < Number(fc.wakeHour ?? 7)) wake.setDate(wake.getDate() - 1);
    wake.setHours(Number(fc.wakeHour ?? 7), 0, 0, 0);
    const awakeH = Math.max(0, (now - wake.getTime()) / 3600000);
    const d0 = new Date(now);
    const hourNow = d0.getHours() + d0.getMinutes() / 60;
    const Cnow = 0.5 * (1 + Math.cos((2 * Math.PI * (hourNow - 4)) / 24));
    const modeled = Sphys * (1 - Math.exp(-awakeH * (0.7 + 0.6 * Cnow) / Number(fc.tauUpHours ?? 11)));
    load = Math.min(load, modeled);
    rec.sRebase = true;
  }
  // 急性那层跟静默无关：1.5 小时自然退，热闹一晚也只是「聊得有点乏」。
  const chatRaw = Number(rec.chatLoad);
  if (Number.isFinite(chatRaw) && chatRaw > 0) {
    const chatLast = Number(rec.chatLoadAt);
    const chatSpanH = Number.isFinite(chatLast) && chatLast > 0
      ? Math.max(0, Math.min(now - chatLast, 48 * 3600000)) / 3600000
      : 0;
    rec.chatLoad = Math.round(chatRaw * Math.exp(-chatSpanH / Number(fc.chatTauHours ?? 1.5)) * 100) / 100;
    rec.chatLoadAt = now;
  }
  const tauUpH = Number(fc.tauUpHours ?? 11);            // 醒着时的饱和时间常数
  const tauNightH = Number(fc.tauDownNightHours ?? 2.5); // 夜间真休息：8 小时基本清空
  const tauDayH = Number(fc.tauDownDayHours ?? 12);      // 白天只是没说话，只缓一点
  const span = Math.min(elapsed, 48 * 3600000);
  if (idle) {
    const tau = isFatigueNight(now, fc) ? tauNightH : tauDayH;
    load = load * Math.exp(-(span / 3600000) / tau);
  } else {
    let cursor = now - span;
    while (cursor < now) {
      const nextT = Math.min(now, cursor + 3600000);
      const d = new Date(cursor);
      const hour = d.getHours() + d.getMinutes() / 60;
      const C = 0.5 * (1 + Math.cos((2 * Math.PI * (hour - 4)) / 24)); // 0..1，4 点峰值
      const mul = 0.7 + 0.6 * C;
      const dtH = (nextT - cursor) / 3600000;
      // 渐近目标是生理上限而不是硬上限：一旦冲过头（比如旧账的 100），
      // 这里会把它慢慢拉回 85，而不是永远贴着天花板。
      load = Sphys - (Sphys - load) * Math.exp(-dtH * mul / tauUpH);
      cursor = nextT;
    }
  }
  const next = Math.max(0, Math.min(Smax, load));
  rec.fatigueLoad = Math.round(next * 10) / 10;
  rec.fatigueLoadAt = now;
  return true;
}

/**
 * 每条入站消息的活动消耗。跟时间累积分开算：聊天当下会嗨，但之后更累。
 * 连击越久越耗神；群聊无人点名折减；吵架 ×1.5（情绪劳动最耗人）。
 */
export function addMessageFatigueLoad(rec, cfg, opts = {}) {
  const ecfg = cfg || resolveEmotionConfig({});
  const fc = ecfg.fatigueLoad;
  if (!fc || fc.enabled === false || !rec) return 0;
  const now = Number(opts.now) || Date.now();
  // 2026-12-09 修：私聊是疲惫赦免（ownerScale=0 → cost=0），会在下面提前 return。
  // 但「她刚跟人说过话」这件事跟计不计费无关——恢复时钟必须知道，所以时间戳无条件先写。
  rec.lastMessageAt = now;
  const streak = Math.max(0, Math.min(Number(ecfg.chatBoost?.maxStreak ?? 5), Number(opts.streak) || 0));
  const envScale = Number.isFinite(Number(opts.envScale)) ? Number(opts.envScale) : 1;
  const night = isFatigueNight(now, fc) ? Number(fc.msgNightMultiplier ?? 2) : 1;
  const cost = Number(fc.msgCost ?? 1) * envScale * night * (1 + streak * 0.15) * (opts.hostile ? 1.5 : 1);
  if (!(cost > 0)) return 0;
  // 2026-12-10：聊天的消耗只进「急性那层」（chatLoad），睡眠压力 fatigueLoad 交给
  // applyFatigueLoad 按清醒时间推。聊天再多也不会把一天的睡眠账顶死。
  const cap = Number(fc.chatCap ?? 12);
  const cur = Number(rec.chatLoad);
  const chat = Number.isFinite(cur) && cur > 0 ? cur : 0;
  const next = Math.round(Math.min(cap, chat + cost) * 10) / 10;
  const real = Math.round((next - chat) * 10) / 10;
  rec.chatLoad = next;
  rec.chatLoadAt = now;
  return real;
}

/** 对外口径：真实疲惫 = max(主观困倦, 客观负担 × 权重)。 */
export function effectiveFatigueOf(rec, cfg = null) {
  const ecfg = cfg || resolveEmotionConfig({});
  const fc = ecfg.fatigueLoad;
  const subjective = Number(rec?.emotions?.fatigue);
  const base = Number.isFinite(subjective) ? subjective : Number(ecfg.baseline?.fatigue ?? 25);
  if (!fc || fc.enabled === false) return base;
  // 两层相加：睡眠压力（清醒时间累积）+ 急性聊天疲劳（聊完 1~1.5 小时自己退）。
  const load = Number(rec?.fatigueLoad);
  const chat = Number(rec?.chatLoad);
  const total = (Number.isFinite(load) ? load : 0) + (Number.isFinite(chat) ? chat : 0);
  const weighted = total * Number(fc.displayWeight ?? 1);
  return Math.max(0, Math.min(100, Math.max(base, weighted)));
}




/**
 * 从一条入站消息里召回情绪事件。
 * 只负责「像不像」，真正的强度由 applyEmotionEvent 统一折减/限幅。
 *
 * @returns {Array<{type:string,label:string,cause:string,strength:number}>}
 */
export function detectEmotionEvents(text, { sender = '', isOwner = false, isGroup = false, directedAtSelf = false, selfPrevText = '', selfPrevAt = 0, selfPrevTone = '', msgsAfterSelf = 0, abandonStance = '', now = Date.now(), attribution = null } = {}) {
  const s = normalizeText(text);
  if (!s) return [];
  const who = String(sender || '对方');
  const verdict = classifyMessage(s);
  const events = [];
  const seen = new Set();
  // 情境归因（2026-11-19）：先判这句负面是不是她自己先惹出来的。
  // 命中时把标记挂在事件上，强度打折留给 applyEmotionEvent 统一做（和原来一样：
  // detect 只判「像不像」，apply 才是唯一改数值的地方）。
  const attr = assessAttribution(s, { selfPrevText, selfPrevAt, selfPrevTone, msgsAfterSelf, now, cfg: attribution });
  const provokeNote = attr.provoked ? `（${attr.reason}）` : '';
  // 只有会加 anger/irritated 的事件才挂归因：避免「她先惹的」污染心疼/失落等起因文案。
  const addsAnger = (type) => {
    const d = EMOTION_EVENTS[type]?.delta || {};
    return Number(d.anger) > 0 || Number(d.irritated) > 0;
  };
  const push = (type, cause, strength = 1) => {
    if (!EMOTION_EVENTS[type] || seen.has(type)) return;
    seen.add(type);
    const ev = { type, label: EMOTION_EVENTS[type].label, cause, strength };
    if (attr.provoked && addsAnger(type)) {
      ev.provokedBySelf = true;
      ev.angerScale = attr.scale;
      ev.cause = `${cause}${provokeNote}`;
    }
    events.push(ev);
  };
  const laughHit = /哈哈|嘿嘿|笑死|好笑|乐死|绷不住|233|hhh/i.test(s);
  /** 原话摘要（只给面板看，20 字够了）——cause 里必须让人认出是哪句话惹的。 */
  const snip = () => String(s).replace(/\s+/g, ' ').trim().slice(0, 20);

  // 2026-11-28 先判「落幕」（真机事故 18:13：「好了好了，我们先不聊了，要重启工具才能挂载」）：
  // 有归期/有事由的"先不聊了"是前置结束语，不是告别，不该走 abandon 那一套。
  // 放在 attack 之后不被盖掉的口径：真带攻击的（"你好烦，不聊了"）仍要记 hurt_owner，所以这里让路。
  const fare = detectFarewell(s);
  if (fare.kind === 'closing' && !verdict.attack) {
    push('farewell', `${who}先不聊了：${snip()}`);
    return events;
  }

  // 2026-11-19 老大定：「不要你了」优先按关系反应记账，不再走普通被骂流程。
  // stance 由桥接按好感/老大身份算好传进来（cling 哭闹 / calm 平静 / relieved 巴不得）。
  // 2026-11-20 修弱档丢失：原来这里裸用 ABANDON_RE（只认强档 30 词），而提示词侧用
  // detectAbandon（强+弱两档）→「算了，再见了」嘴上被提醒要难过、账本却一分没跌，
  // 正是 3152 行注释警告过的「两套口径」。改成同源 detectAbandon，强+弱都记。
  if (abandonStance && detectAbandon(s).hit) {
    // 2026-11-28：cause 改用原话。以前一律写「说不要你了」，面板上就成了
    // 「梧桐片月说不要你了」——而他实际说的是"我们先不聊了"，看着像诬陷。
    push(`abandon_${abandonStance}`, fare.kind === 'soft' ? `${who}像要走：${snip()}` : `${who}说不要你了：${snip()}`);
    return events;
  }

  // 2026-12-01：好感账把「非脏话、非硬词」的弱攻击降成 softAttack（不扣好感、只留痕）。
  // 情绪层不能跟着当没事——「你真无聊」「没空理你」扎一下，她该有点不快；
  // 若不处理，这类话会一路掉到后面，被记成「被逗」或者「他忙」，方向完全反了。
  // 口径：带斗嘴词（笨/傻/憨/胖…）仍按被逗；其余按轻档攻击，强度 0.55（不到硬攻击的一半）。
  if (verdict.attack || verdict.softAttack) {
    const soft = !verdict.attack;
    // affinity 的 sarcasm 词表会把「哈哈哈哈笑死」判成攻击；情绪层要按笑声处理，
    // 否则群里一发「笑死」她就生气。只有“纯讽刺、无实际辱骂”时才这样让路。
    const onlySarcasm = (verdict.types || []).length > 0 && (verdict.types || []).every((t) => t === 'sarcasm');
    if (laughHit && onlySarcasm) {
      push('laughter', '刚才聊得好笑', 1);
      return events;
    }
    // 群里没指向她的攻击不往她身上记；私聊/老大说话则照常。
    if (isGroup && !directedAtSelf) return [];
    if (soft) {
      const teaseWord = /笨|傻|憨|菜|小笨蛋|小狗|小胖|肥鱼|呆|蠢/.test(s);
      if (teaseWord) {
        push('tease', `被「${who}」逗了`, 1);
        return events;
      }
    }
    if (isOwner) {
      // 被最亲近的人凶，更多是难过而不是生气：走 hurt_owner（伤心↑、也带一点气），
      // 不是普通攻击，也不该只记成「轻微不安」——否则「老大骂了会伤心」这条老规矩就丢了。
      push('hurt_owner', `被「${who}」说了，有点委屈`, soft ? 0.55 : 0.9);
    } else {
      push(verdict.dirty ? 'attack_dirty' : 'attack', `被「${who}」骂了`, soft ? 0.55 : (verdict.dirty ? 1.15 : 1));
    }
    return events;
  }

  if (verdict.kind) {
    if ((verdict.kindKinds || []).includes('apology')) push('apology', `「${who}」道歉了`, 1);
    if ((verdict.kindKinds || []).includes('praise')) push('praise', `被「${who}」夸了`, 1);
  }

  // 被哄：只认冲着她来的（群里别人互相安慰不关她事）。
  // "我在""乖"这种太泛的不单独算，避免"我在吃饭"也被当成哄。
  const comfortHit = /别哭|不哭|抱抱|乖啦|乖乖|我在呢|我一直都在|我在这|心疼你|好啦好啦|不气不气|别难受|摸摸头|摸摸|摸头/.test(s);
  if (comfortHit && (!isGroup || directedAtSelf)) push('comfort', `${who}在哄你`, 1);

  const affectionHit = /抱抱|贴贴|摸摸|摸头|亲亲|想你|喜欢你|爱你|乖|宝宝|宝贝|小可爱|陪你/.test(s);
  if (affectionHit) push('affection', `「${who}」在亲近你`, 1);

  if (laughHit) push('laughter', '刚才聊得好笑', 1);

  const worryHit = /难过|伤心|想哭|哭了|崩溃|烦死|累死|压力好大|不开心|委屈/.test(s);
  if (worryHit) push('worry', `「${who}」情绪不好`, 1);

  const teaseHit = directedAtSelf && /笨|傻|憨|菜|小笨蛋|小狗|小胖|肥鱼|呆|蠢/.test(s);
  if (teaseHit && !verdict.kind) push('tease', `被「${who}」逗了`, 1);

  // ── 2026-11-17 三类日常互动 ──────────────────────────────────────────────
  // 都是本地零 token 词表召回，且只在「私聊或点名她」时记，群里的闲聊不算到她头上。
  // 语气保守：问句/带笑声/跟别的事件打架时一律让路，宁可漏记不可误记（历史教训）。
  const mayTrack = !isGroup || directedAtSelf;
  // 词表判定先算出来：dismissive 的「短回复」判据要排除这些「其实是来找她/提起她」的话，
  // 否则「在吗」「你还记得吗」这种两三个字的问候会被误记成敷衍（真实踩坑 11-17）。
  const missedHit = /在吗|在么|好久不见|好久没见|最近怎么样|最近咋样|想你了|想你啦|你还在吗|在不在|冒泡了/i.test(s)
    // 2026-11-17：整句就是「无聊」= 他没事干来找你说话，是惦记不是嫌弃。
    // 必须整句锚定且不含「这/那」，否则「这电影真无聊」会被误记成惦记。
    || (/^我?(好|太|有点|真|超|特)?无聊(啊|呀|哇|了|死了|得要死|到爆)?[。.!！~～…]*$/.test(s) && !/[这那]/.test(s));
  const rememberedHit = /你还记得|记得吗|记得不|跟你说过|我提过|我上次说|之前跟你说|上次那个|之前那个|你记性/i.test(s);
  const busyHit = /^(我在忙|在忙|正忙|忙着呢|忙一阵|没空|没时间|先忙了|先忙着|晚点说|晚点聊|回头说|回头聊|待会再说|等下再说|现在不方便|暂时没空)/.test(s);
  const isQuestion = /[吗么][？?]?$|[？?]$/.test(s);

  // 2026-11-27 真机事故回放（18:38）：她刚嘱咐「外卖到了再爬起来，吃完跟我说一声报个平安」，
  // 老大回了一个「好」→ 被判 dismissive（失望+6.4、爱意-4.0），紧接着老大又发了「么么么😘」。
  // 「好」是照做/应答，不是没接话。判据：纯应声词 + 她上一句是嘱咐/请求/问句 → 不算敷衍。
  const AGREEMENT_ONLY = /^(好|好的|好滴|好嘞|行|行吧|行嘞|可以|可|收到|知道了|懂了|晓得了|嗯|嗯嗯|噢|哦|ok)[。.!！~～…\s]*$/i;
  const selfInstruction = /记得|别忘了|跟我说|告诉我|报个平安|别一边|早点|帮我|给我|你(?:去|来|先)|吗[？?]?$|[？?]$/.test(String(selfPrevText || ''));

  // 被敷衍：很短、没接话茬、也没有任何情绪/亲近内容 → 像被冷处理。
  // 只在「没有别的事件」时记（不和被夸/好笑/难过打架），且限私聊或点名，群里短回复太多不误伤。
  // 排除 missed/remembered/busy 命中：这几类虽然短，但不是敷衍，语义完全相反。
  if (events.length === 0 && !affectionHit && !laughHit && !worryHit
      && !missedHit && !rememberedHit && !busyHit && (!isGroup || directedAtSelf)) {
    // 2026-11-17：原来裸的 s.length<=2 把「郁闷」「烦」「累」「困」这类
    // "在说自己状态"的两字消息也判成敷衍她。改成只认纯填充字，别的一律放过。
    const FILLER_ONLY = /^[嗯哦噢喔额呃呵嘿哈唔嘶啧啊诶咦唉呦哟呀吧嘛呢~～…。、，,.!！?？\s]+$/i;
    const shortFiller = /^(嗯|嗯嗯|噢|哦|好|好的|好滴|行|行吧|行嘞|好吧|知道了|懂了|晓得了|哈哈|呵|额|呃|…|。|\?|？)\s*$/i.test(s)
      || (s.length <= 3 && FILLER_ONLY.test(s));
    const isAgreementToInstruction = AGREEMENT_ONLY.test(s) && selfInstruction;
    if (shortFiller && s.length <= 8 && !isAgreementToInstruction) push('dismissive', `「${who}」回得很短，像没太接话`, 0.7);
  }

  // 被惦记：主动问候/好久不见/想你。别的事件优先（被夸着打招呼就别记成惦记）。
  if (mayTrack && missedHit && events.length === 0) push('missed', `「${who}」惦记着来找你`, 0.9);

  // 被记住：对方提起她说过的事/上次的事。同样只在没有更强事件时记。
  if (mayTrack && rememberedHit && events.length === 0) push('remembered', `「${who}」还记得你之前说过的事`, 0.9);

  // 在忙没空理：第一人称陈述式的忙/没空，排除问句与带笑声的闲聊。
  // 和 dismissive 互斥（dismissive 已排除 busy 命中，这里独立判断即可）。
  if (mayTrack && busyHit && !laughHit && !isQuestion && events.length === 0) {
    push('busy_dismiss', `「${who}」说在忙，先顾自己`, 0.85);
  }

  return events;
}

/**
 * 脾气幅度层默认权重（2026-12-15）。只在 config.socialV2.temperWeights.enabled=true 时生效。
 * 只放大这些「负面情绪轴」的正增量；加分方向（被夸、被亲近）不受影响。
 */
export const TEMPER_DEFAULTS = Object.freeze({ used: 1.4, compared: 1.6, ignored: 1.3 });
const TEMPER_AXES = new Set(['anger', 'sadness', 'disappointed', 'lonely', 'irritated']);
// 正向情绪的轴（人格层用：外向/宜人高的人，好事也更容易被点亮）。
const POSITIVE_AXES = new Set(['joy', 'affection', 'content', 'playfulness', 'shyness']);

/**
 * 把一条事件应用到记录上。返回实际增量（已含折减），方便日志/测试。
 */
export function applyEmotionEvent(rec, event, cfg, { now = Date.now(), isOwner = false, isGroup = false, directedAtSelf = false } = {}) {
  if (!rec || !event || !EMOTION_EVENTS[event.type]) return null;
  const ecfg = cfg || resolveEmotionConfig({});
  const def = EMOTION_EVENTS[event.type];
  // 同类型事件 10 分钟内越多，边际影响越小；但不会降到 0，持续的攻击仍会积累。
  // 递减系数可配（默认 0.5，原硬编码 0.35）——防「被骂三次记三个一模一样的数」。
  const recentSame = (Array.isArray(rec.history) ? rec.history : [])
    .filter((h) => h && h.type === event.type && now - Number(h.at || 0) < 10 * 60 * 1000).length;
  const dampK = num(ecfg.dampPerRepeat, EMOTION_DEFAULTS.dampPerRepeat, 0, 2);
  const damp = dampK > 0 ? 1 / (1 + recentSame * dampK) : 1;
  const envScale = isGroup && !directedAtSelf ? ecfg.groupScale : (isOwner ? ecfg.ownerScale : 1);
  // 单次封顶（整体，不按说话人分档）：把 attack 的固定 +28 这类夸张值压到合理区间。
  // 只压绝对值，正负都压；eventCap<=0 时不封顶（回退到原行为）。
  const cap = num(ecfg.eventCap, EMOTION_DEFAULTS.eventCap, 0, 100);
  const strength = num(event.strength, 1, 0, 2);
  // 脾气幅度层（2026-12-15，第二阶段）：她是自己人，不是客服。
  // 三种情形下同一件事在她心里更重：被当工具使唤（used）、被拿去跟别人比（compared）、
  // 认真问了没人接（ignored）。只放大负面情绪轴的增量，不放大加分方向。
  // 开关默认关：config.socialV2.temperWeights.enabled=true 才起作用。
  const tw = (cfg?.socialV2?.temperWeights) || (cfg?.temperWeights) || {};
  const temperKind = String(event.temper || '');
  const temperOn = !!tw.enabled && ['used', 'compared', 'ignored'].includes(temperKind);
  const temperScale = temperOn ? num(tw[temperKind], TEMPER_DEFAULTS[temperKind], 0, 3) : 1;
  // 情境归因（2026-11-19）：是她先惹的，这句又是气话 → 生气/烦躁不再照单加码。
  // 只压正增量，且只压 anger/irritated；伤心/失落等「她自己的感受」照旧保留。
  const provokedScale = event.provokedBySelf
    ? num(event.angerScale, ecfg.attribution?.angerScale ?? ATTRIBUTION_DEFAULTS.angerScale, 0, 1)
    : 1;
  const applied = {};
  const pending = [];
  for (const [key, delta] of Object.entries(def.delta)) {
    if (!EMOTION_KEYS.includes(key)) continue;
    // 整体封顶先作用于**原始 delta**（默认 14），再乘递减/环境/强度——
    // 这样封顶后的值也会随重复次数自然衰减，不会三次都卡在同一个 +14。
    // 老大定「情绪看整体，别按说话人分档」：这里对所有来源一视同仁。
    // 豁免：离别/舍不得（abandon_*）是该强烈的关键时刻，不封顶（社区：cap 针对日常互动，不是所有情绪）。
    const isMilestone = String(event.type).startsWith('abandon_');
    let baseDelta = delta;
    if (cap > 0 && !isMilestone && Math.abs(baseDelta) > cap) baseDelta = Math.sign(baseDelta) * cap;
    let amount = round1(baseDelta * damp * envScale * strength);
    if (temperScale !== 1 && amount > 0 && TEMPER_AXES.has(key)) amount = round1(amount * temperScale);
    // 人格层（2026-12-15 第二阶段地基，ALMA/Gebhard2005 + Mehrabian1996）：
    // 同一件事落在不同人身上本来就不一样重——她的神经质高，负面事件在她心里更重；
    // 外向/宜人高，好事也更容易被点亮。系数来自人格画像，不是临场拍脑袋。
    const pers = ecfg.emotionPersonality || {};
    if (pers.enabled) {
      const negSens = num(pers.negSensitivity, 1.25, 0.5, 2.5);
      const posSens = num(pers.posSensitivity, 1.05, 0.5, 2.5);
      const scale = amount < 0 ? posSens : (POSITIVE_AXES.has(key) ? posSens : negSens);
      if (scale !== 1) amount = round1(amount * scale);
      // 单步强度上限：人格放大之后仍然要有个"这一下最多推多远"的天花板，
      // 防一句话把她从平静推到爆表（误判一次不至于搅乱整本账）。
      const maxStep = num(pers.maxStep, 26, 0, 60);
      if (maxStep > 0 && Math.abs(amount) > maxStep) amount = Math.sign(amount) * maxStep;
    }
    if (provokedScale < 1 && amount > 0 && (key === 'anger' || key === 'irritated')) {
      amount = round1(amount * provokedScale);
    }
    if (!amount) continue;
    pending.push([key, amount]);
  }
  // 账本幅度校准（2026-12-15，第二阶段）。
  // 默认走「软饱和」：越接近满值，同一件事能推动的幅度越小（人也是这样的，气到 90 再气也上不去多少）；
  // 不设每日总量这种硬账——硬账是工程护栏，不像人。
  // 想临时兜成本/防饱和时，可把 mode 切到 'budget'（每日总量等比打折）。
  // 开关默认关：config.socialV2.emotionScale.enabled=true 才生效。
  const esw = (cfg?.socialV2?.emotionScale) || (cfg?.emotionScale) || {};
  if (esw.enabled && pending.length) {
    const mode = String(esw.mode || 'soft');
    if (mode === 'budget') {
      const dayBudget = num(esw.dailyMagnitude, 0, 0, 10000);
      if (dayBudget > 0) {
        const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
        let used = 0;
        for (const h of (Array.isArray(rec.history) ? rec.history : [])) {
          if (Number(h?.at || 0) < dayStart.getTime()) continue;
          for (const v of Object.values(h?.delta || {})) used += Math.abs(Number(v) || 0);
        }
        const wantAbs = pending.reduce((s, [, a]) => s + Math.abs(a), 0);
        const head = Math.max(0, dayBudget - used);
        const k = head <= 0 ? 0 : Math.min(1, head / Math.max(1, wantAbs));
        if (k < 1) for (const p of pending) p[1] = round1(p[1] * k);
      }
    } else {
      // 软饱和：头 room = (100 - 当前值)；留 25% 的底，免得越接近顶越像瘫住。
      const floor = num(esw.softFloor, 0.25, 0, 1);
      for (const p of pending) {
        if (p[1] <= 0) continue;
        const cur = Number(rec.emotions[p[0]]) || 0;
        const room = Math.max(0, 100 - cur) / 100;
        const s = Math.max(floor, Math.min(1, room));
        if (s < 1) p[1] = round1(p[1] * s);
      }
    }
  }
  for (const [key, amount] of pending) {
    if (!amount) continue;
    rec.emotions[key] = round1(clamp01to100(Number(rec.emotions[key]) + amount));
    applied[key] = amount;
  }
  rec.lastCause = String(event.cause || def.label);
  rec.lastEventAt = now;
  rec.lastEventType = event.type;
  // 按情绪维度各自记起因：展示「此刻情绪」时只取主导情绪自己的起因，
  // 避免「主导是生气、却显示刚才好笑」这类脱钩（详见 emotionSnapshot）。
  // 只记这个事件真正主导的维度（|增量| ≥ 最大增量的一半）：
  // 被骂时 joy 只掉 7，若也把「被骂了」记成开心的起因，就会出现
  // 「明显开心（被谁骂了）」这种自相矛盾的注入（2026-11-16 实测）。
  if (!rec.lastCauseByKey) rec.lastCauseByKey = {};
  const ranked = Object.entries(applied).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const maxAbs = Math.abs(ranked[0]?.[1] || 0);
  for (const [key, amt] of ranked) {
    if (maxAbs > 0 && Math.abs(amt) < maxAbs * 0.5) continue;
    rec.lastCauseByKey[key] = { cause: rec.lastCause, at: now, delta: amt };
  }
  rec.history = [...(Array.isArray(rec.history) ? rec.history : []), {
    at: now,
    type: event.type,
    cause: rec.lastCause,
    delta: applied
  }].slice(-MAX_HISTORY);
  return applied;
}


/** 主情绪：只从会外显的情绪里挑，亲近/玩心属于关系底色，不单独当「心情」。 */
export function primaryEmotion(rec, cfg, now = Date.now()) {
  decayEmotionRecord(rec, cfg, now);
  const e = rec.emotions;
  const candidates = [
    { key: 'anger', label: '生气', score: e.anger, threshold: 45 },
    { key: 'sadness', label: '伤心', score: e.sadness, threshold: 45 },
    { key: 'anxiety', label: '不安', score: e.anxiety, threshold: 55 },
    { key: 'joy', label: '开心', score: e.joy, threshold: 60 },
    { key: 'fatigue', label: '困倦', score: e.fatigue, threshold: 65 },
    { key: 'shyness', label: '害羞', score: e.shyness, threshold: 55 },
    // 第二批：长期底色也参与「此刻主情绪」竞争——被冷落久了，她真的会显得落寞，
    // 而不是永远「平静」或「开心」。但这些维度基线低、阈值也低，不会喧宾夺主。
    { key: 'disappointed', label: '失落', score: e.disappointed, threshold: 45 },
    { key: 'lonely', label: '孤独', score: e.lonely, threshold: 50 },
    { key: 'irritated', label: '烦躁', score: e.irritated, threshold: 50 },
    { key: 'content', label: '安心', score: e.content, threshold: 62 }
  ].filter((x) => x.score >= x.threshold)
    .sort((a, b) => (b.score - b.threshold) - (a.score - a.threshold));
  if (candidates.length) return candidates[0];
  return { key: 'calm', label: '平静', score: 50, threshold: 0 };
}

/**
 * 表现模式：不是独立情绪，而是「此刻会怎么表现」。
 * 排序后再截前两个，避免提示词里堆一长串。
 */
export function expressionModes(rec, cfg, now = Date.now()) {
  decayEmotionRecord(rec, cfg, now);
  const e = rec.emotions;
  const out = [];
  if (e.affection >= 62 && e.anger < 55) {
    out.push({ key: '撒娇', score: e.affection - 55, guide: '心里有点软，想被人哄一句；说不说出口，看当时。' });
  }
  if (e.playfulness >= 52 && e.anger < 58) {
    out.push({ key: '犯贱', score: e.playfulness - 45, guide: '手有点痒，想逗人；只对熟人，别碰痛处。' });
  }
  // 好奇（2026-11-27）：不新增情绪维度，只把「求知欲」做成玩心×开心的表现细节。
  // 遇到没弄明白的事会来劲，但要有分寸：问一句、自己试，问完就停，不连环追问、不装懂。
  // 门槛刻意比犯贱低一截、分数封在 18，避免把撒娇/犯贱挤掉。
  if (e.playfulness >= 45 && e.joy >= 48 && e.fatigue < 60 && e.anger < 55) {
    out.push({
      key: '好奇',
      score: Math.min(e.playfulness - 42, 18),
      guide: '这事勾住你了，想知道是怎么弄的。'
    });
  }
  if (e.sadness >= 45 && e.affection >= 55) {
    out.push({ key: '委屈', score: e.sadness - 35, guide: '心里堵着，想被问一句；别拿它当武器。' });
  }
  if (e.affection <= 35 || (e.anger >= 65 && e.affection < 50)) {
    out.push({ key: '冷淡', score: 60 - e.affection, guide: '不太想接话。' });
  }
  if (e.fatigue >= 65) {
    out.push({ key: '想收尾', score: e.fatigue - 55, guide: '撑不住了，想歇。' });
  }
  // 第二批表现模式（2026-11-09）：长期底色外显。
  // 落寞：被冷落/很久没人找 → 不主动找话题，等对方来暖；别演苦情，也别硬凑热闹。
  if (e.lonely >= 48 && e.disappointed >= 38 && e.affection < 55) {
    out.push({ key: '落寞', score: e.lonely - 40, guide: '有点空，不太想主动找谁。' });
  }
  // 安心：平稳、没啥事 → 安静陪着就行，不用硬找话、不用演情绪。
  if (e.content >= 62 && e.anger < 50 && e.anxiety < 50 && e.sadness < 45) {
    out.push({ key: '安心', score: e.content - 55, guide: '踏实，不用硬找话说。' });
  }
  // 烦躁：反复被打断/被敷衍/同一件事绕 → 句子短、容易呛，但不过线、不人身攻击。
  if (e.irritated >= 52 && e.anger < 60) {
    out.push({ key: '烦躁', score: e.irritated - 45, guide: '有点烦，听什么都嫌吵；不人身攻击。' });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 2);
}

/**
 * 唤醒意愿：她「此刻想不想被叫起来说话」。
 *
 * 设计上刻意不返回布尔开关，而是 0~1 的勉强值：
 *   0    = 精神着呢，正常唤醒
 *   0.45 = 阈值，越过就算「不太想醒」，压低偶发参与的概率
 *   1    = 完全不想说话（仍在气头上 / 非常困），弱触发一律不醒
 *
 * 为什么不当成硬开关：真有人 @ 她、引用她、点名她时还是得醒 —— 那就不是
 * 「她不想说话」，那是「她不理人」，群友会直接当成机器人坏了。强触发的保护
 * 由调用方负责，这里只负责描述状态。
 *
 * @param {object} rec 情绪记录
 * @param {object} cfg 已解析的情绪配置
 * @param {{now?:number, isGroup?:boolean, directedAtSelf?:boolean}} opts
 *   directedAtSelf = 这条消息/这次唤醒明确指向她 —— 会放宽一档，但不会清零。
 */
export function wakeReluctance(rec, cfg, { now = Date.now(), isGroup = true, directedAtSelf = false } = {}) {
  const ecfg = cfg || resolveEmotionConfig({});
  const rc = ecfg.reluctance ?? {};
  const disabled = { reluctant: false, level: 0, reason: '', causes: [] };
  if (rc.enabled === false || !rec) return disabled;
  decayEmotionRecord(rec, ecfg, now);
  const e = rec.emotions;
  const causes = [];
  let level = 0;

  // 生气：在气头上，不想强撑着陪聊。群里比私聊更容易赌气（有人看着）。
  const angerGate = Number(rc.anger ?? 55);
  if (e.anger >= angerGate) {
    const over = Math.min(45, e.anger - angerGate);
    level += 0.28 + (over / 45) * 0.42;
    causes.push('还在气头上');
  }
  // 冷淡：对这个场子没兴趣。
  const coldGate = Number(rc.coldAffection ?? 32);
  if (e.affection <= coldGate) {
    const under = Math.min(coldGate, coldGate - e.affection);
    level += 0.16 + (under / Math.max(1, coldGate)) * 0.30;
    causes.push('兴致不高');
  }
  // 困倦：想收尾了。这是最合理的不唤醒理由，权重也最高。
  const fatigueGate = Number(rc.fatigue ?? 70);
  if (e.fatigue >= fatigueGate) {
    const over = Math.min(30, e.fatigue - fatigueGate);
    level += 0.30 + (over / 30) * 0.40;
    causes.push('已经很困了');
  }
  // 伤心：不想在这时候应付闲聊，但不至于完全不说话。
  const sadGate = Number(rc.sadness ?? 58);
  if (e.sadness >= sadGate) {
    const over = Math.min(35, e.sadness - sadGate);
    level += 0.14 + (over / 35) * 0.24;
    causes.push('心情不太好');
  }
  // 失落：被冷落过了，不想主动凑上去说话。
  if (e.disappointed >= 50) {
    const over = Math.min(40, e.disappointed - 50);
    level += 0.16 + (over / 40) * 0.30;
    causes.push('有点被冷落了');
  }
  // 烦躁：这会儿容易呛人，少点闲聊打扰。
  if (e.irritated >= 55) {
    const over = Math.min(35, e.irritated - 55);
    level += 0.12 + (over / 35) * 0.22;
    causes.push('有点烦躁');
  }

  // 群聊比私聊更容易「算了不说了」；明确唤她的名字时放宽一档（但不清零）。
  if (isGroup) level += 0.04;
  if (directedAtSelf) level -= 0.18;

  level = Math.max(0, Math.min(1, level));
  const threshold = Number(rc.threshold ?? 0.45);
  const reluctant = level >= threshold;
  return {
    reluctant,
    level: Number(level.toFixed(3)),
    threshold,
    causes,
    reason: reluctant ? causes.join('、') : ''
  };
}

/** 给提示词用的只读快照；数字只给接口排查，不给模型看。 */
export function emotionSnapshot(rec, cfg, now = Date.now()) {
  const ecfg = cfg || resolveEmotionConfig({});
  decayEmotionRecord(rec, ecfg, now);
  const primary = primaryEmotion(rec, ecfg, now);
  const modes = expressionModes(rec, ecfg, now);
  const age = now - Number(rec.lastEventAt || 0);
  const causeFresh = rec.lastCause && age >= 0 && age < 6 * 60 * 60 * 1000;
  // 起因要跟着主导情绪走：比如主导是「生气」，就取生气自己的最近起因，
  // 而不是最后一条事件（可能是「好笑」这种 joy 起因），否则会出现
  // 「明显生气（刚才聊得好笑）」这种自相矛盾的展示。
  let cause = '';
  if (primary.key !== 'calm') {
    const byKey = rec.lastCauseByKey?.[primary.key];
    const byKeyFresh = byKey && Number.isFinite(Number(byKey.at)) && (now - Number(byKey.at) < 6 * 60 * 60 * 1000);
    // 起因的方向必须和「现在这个值偏在哪边」一致：开心高于基线时，只有
    // 把它往上推的事件才是它的起因；「被骂导致开心 -7」不能拿来解释「明显开心」。
    // 老存档没有 delta 的起因一律不展示——宁可少一句原因，也不给自相矛盾的一句。
    const base = Number(ecfg.baseline?.[primary.key] ?? 0);
    const dir = Number(primary.score) >= base ? 1 : -1;
    const dirOk = !!byKey && Number.isFinite(Number(byKey.delta)) && Math.sign(Number(byKey.delta)) === dir;
    if (byKeyFresh && dirOk) cause = String(byKey.cause || '');
    else if (!byKey && causeFresh) cause = rec.lastCause;
  }
  return {
    label: primary.label,
    key: primary.key,
    score: Math.round(primary.score),
    intensity: primary.score,
    cause,
    lastEventAt: rec.lastEventAt || 0,
    modes: modes.map((m) => m.key),
    modeGuides: modes,
    emotions: Object.fromEntries(EMOTION_KEYS.map((k) => [k, Math.round(rec.emotions[k])]))
  };
}


/**
 * 生成注入文本。
 * @param {boolean} full bootstrap 时给完整规则；其余每轮只给两行状态，控制 token。
 */
