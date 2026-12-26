// 情绪系统 · 持久化（2026-12-11 从 emotion-lib.js 拆出，第一刀：只搬不改）
//
// state/emotion.json 的读写、按会话的 cache、可选后端（旧账迁 SQLite 用）。
//
// 不做什么：不定义记录形状、不判情境。

import fs from 'node:fs';
import path from 'node:path';
import { syncEmotionTiers } from './emotion-tiers.js';
import { EMOTION_KEYS, EMOTION_DEFAULTS, MAX_HISTORY, MAX_CONVERSATIONS, clamp01to100, round1, resolveEmotionConfig, createEmotionRecord, SHARED_EMOTION_KEY, peerOutreach, ensureEmotionShape } from './emotion-core.js';
import { decayEmotionRecord, detectEmotionEvents, applyEmotionEvent, emotionSnapshot } from './emotion-fatigue.js';

export function createEmotionStore(filePath, { log = () => {}, backend = null } = {}) {
  let cache = null;
  let loaded = false;
  const dirty = new Set();
  const useBackend = !!(backend && typeof backend.loadAll === 'function' && typeof backend.save === 'function');

  function load() {
    if (loaded) return cache;
    loaded = true;
    try {
      let conversations = null;
      if (useBackend) {
        conversations = backend.loadAll();
      } else if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.conversations && typeof parsed.conversations === 'object') {
          conversations = parsed.conversations;
        }
      }
      if (conversations && typeof conversations === 'object') {
        cache = { version: 1, conversations };
        const ecfg0 = resolveEmotionConfig({});
        for (const rec of Object.values(cache.conversations)) ensureEmotionShape(rec, ecfg0);
        return cache;
      }
    } catch (error) {
      log(`[情绪] 状态读取失败，按新状态处理：${error?.message ?? error}`);
    }
    cache = { version: 1, conversations: {} };
    return cache;
  }

  function save() {
    if (!cache) return;
    if (useBackend) {
      // 只写本次改过的会话：钩子每轮都调 save，全表写会把 emotion.db 写爆。
      const keys = dirty.size ? [...dirty] : Object.keys(cache.conversations);
      dirty.clear();
      for (const k of keys) {
        const rec = cache.conversations[k];
        if (rec) {
          try { backend.save(k, rec); }
          catch (error) { log(`[情绪] 状态写入失败(${k})：${error?.message ?? error}`); }
        }
      }
      return;
    }
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (error) {
      log(`[情绪] 状态写入失败：${error?.message ?? error}`);
    }
  }

  function recordOf(key, cfg, now = Date.now()) {
    const store = load();
    const k = String(key || '?');
    let rec = store.conversations[k];
    if (!rec || !rec.emotions) {
      rec = createEmotionRecord(cfg, now);
      store.conversations[k] = rec;
    }
    if (useBackend) dirty.add(k);
    // 容量护栏：只保留最近活跃的会话。
    const keys = Object.keys(store.conversations);
    if (keys.length > MAX_CONVERSATIONS) {
      keys.sort((a, b) => (store.conversations[a].updatedAt || 0) - (store.conversations[b].updatedAt || 0));
      for (const old of keys.slice(0, keys.length - MAX_CONVERSATIONS)) delete store.conversations[old];
    }
    return rec;
  }

  return {
    get(key, cfg, now = Date.now()) {
      const rec = recordOf(key, cfg, now);
      decayEmotionRecord(rec, cfg, now);
      return rec;
    },
    applyMessage(key, { sender = '', text = '', isOwner = false, isGroup = false, directedAtSelf = false, selfPrevText = '', selfPrevAt = 0, selfPrevTone = '', msgsAfterSelf = 0, abandonStance = '' } = {}, cfg, now = Date.now()) {
      const rec = recordOf(key, cfg, now);
      decayEmotionRecord(rec, cfg, now);
      // 灰度：appraisal.replaceRules=true 时词表事件下线，情绪完全由模型自评驱动。
      const events = cfg?.appraisal?.replaceRules ? [] : detectEmotionEvents(text, {
        sender, isOwner, isGroup, directedAtSelf,
        selfPrevText, selfPrevAt, selfPrevTone, msgsAfterSelf, abandonStance, now, attribution: cfg?.attribution
      });
      const applied = [];
      for (const event of events) {
        const delta = applyEmotionEvent(rec, event, cfg, { now, isOwner, isGroup, directedAtSelf });
        if (delta) applied.push({ event: event.type, cause: event.cause, delta });
      }
      if (applied.length) save();
      return { events, applied, record: rec };
    },
    /**
     * 事后回滚一笔账（2026-11-28）：语义判定否决词表时，把当时**实际写入**的增量减回去。
     * 为什么是「事后减法」而不是「判前拦截」：判前要等模型，拖慢首响；事后回滚让老大
     * 先看到回复，账本几秒后自己订正。代价是这几秒里提示词读到的是旧心情，可接受；
     * 而「因为一句『先不聊了』冤她难过一整天」不可接受。
     * 减 applied.delta 而不是名义值——封顶、递减、环境系数都已经算在里面了。
     */
    revokeApplied(key, items = [], cfg, { reason = '', now = Date.now() } = {}) {
      const list = (Array.isArray(items) ? items : []).filter(Boolean);
      if (!list.length) return { revoked: [] };
      const rec = recordOf(key, cfg || resolveEmotionConfig({}), now);
      const revoked = [];
      for (const it of list) {
        const delta = it.delta && typeof it.delta === 'object' ? it.delta : {};
        const back = {};
        for (const [dim, amount] of Object.entries(delta)) {
          if (!EMOTION_KEYS.includes(dim)) continue;
          const a = Number(amount);
          if (!Number.isFinite(a) || !a) continue;
          rec.emotions[dim] = round1(clamp01to100(Number(rec.emotions[dim]) - a));
          back[dim] = round1(-a);
        }
        if (!Object.keys(back).length) continue;
        const type = String(it.event || it.type || 'event');
        revoked.push({ type, delta: back });
        rec.history = [...(Array.isArray(rec.history) ? rec.history : []), {
          at: now,
          type: 'revoke',
          revokedType: type,
          cause: String(reason || '语义否决').slice(0, 80),
          delta: back
        }].slice(-MAX_HISTORY);
      }
      if (!revoked.length) return { revoked: [] };
      rec.lastCause = String(reason || '订正了一笔误记').slice(0, 80);
      rec.updatedAt = now;
      save();
      return { revoked };
    },
    snapshot(key, cfg, now = Date.now()) {
      const rec = recordOf(key, cfg, now);
      return emotionSnapshot(rec, cfg, now);
    },
    /**
     * 档位同步：算出当前 20 分档，并回报相比上次跨了哪几档。
     * 只在实际跨档时落盘 —— 平时每轮调用不会反复写同一句话。
     */
    syncTiers(key, cfg, opts = {}, now = Date.now()) {
      const rec = recordOf(key, cfg, now);
      decayEmotionRecord(rec, cfg, now);
      const result = syncEmotionTiers(rec, opts);
      if (result.crossed.length) save();
      return { ...result, record: rec };
    },
    reset(key) {
      const store = load();
      delete store.conversations[String(key || '?')];
      save();
    },
    /**
     * 把若干会话的情绪并进一个「自我」记录，并把来源删掉（2026-10-30）。
     *
     * 为什么需要：老大反馈「家、私聊、群聊像三个人」。情绪按会话记账是原因之一——
     * 群里被骂得火大，私聊里她照样心情很好，同一个时刻两副心情，当然不像一个人。
     * 并成一份之后，走到哪个场景都带着同一份底色。
     *
     * 取值口径刻意选「各维度取最大」而不是平均：
     *   强情绪不该因为换了个场景就被稀释掉（群里被骂的气，回家还该在）。
     *   底色（其它字段）取最近更新的那一份，因为它代表她此刻的状态。
     */
    mergeInto(targetKey, sourceKeys = [], cfg = null, now = Date.now()) {
      const store = load();
      const target = String(targetKey || '?');
      const sources = [];
      for (const k of sourceKeys) {
        const rec = store.conversations[String(k)];
        if (rec && rec.emotions) sources.push({ key: String(k), rec });
      }
      if (!sources.length) return { merged: 0, target };
      const ecfg = cfg || resolveEmotionConfig({});
      for (const { rec } of sources) ensureEmotionShape(rec, ecfg);
      sources.sort((a, b) => (Number(a.rec.updatedAt) || 0) - (Number(b.rec.updatedAt) || 0));
      const latest = sources[sources.length - 1].rec;
      const existing = store.conversations[target];
      const base = existing && existing.emotions
        ? existing
        : JSON.parse(JSON.stringify(latest));
      for (const { rec } of sources) {
        for (const k of EMOTION_KEYS) {
          const v = Number(rec.emotions?.[k]);
          if (Number.isFinite(v)) base.emotions[k] = Math.max(Number(base.emotions[k]) || 0, v);
        }
      }
      base.updatedAt = Math.max(
        Number(base.updatedAt) || 0,
        ...sources.map((s) => Number(s.rec.updatedAt) || 0)
      );
      base.lastCause = latest.lastCause || base.lastCause || '';
      base.lastEventType = latest.lastEventType || base.lastEventType || '';
      base.lastEventAt = Math.max(Number(latest.lastEventAt) || 0, Number(base.lastEventAt) || 0);
      const history = [];
      if (Array.isArray(base.history)) history.push(...base.history);
      for (const { rec } of sources) if (Array.isArray(rec.history)) history.push(...rec.history);
      history.sort((a, b) => (Number(a?.at) || 0) - (Number(b?.at) || 0));
      base.history = history.slice(-60);
      // 合并各维度的「最近起因」：同一维度取更近的那条，避免并完情绪后起因错配。
      const mergedCauseByKey = {};
      if (existing && existing.lastCauseByKey) Object.assign(mergedCauseByKey, existing.lastCauseByKey);
      for (const { rec } of sources) {
        if (rec.lastCauseByKey && typeof rec.lastCauseByKey === 'object') {
          for (const [k, v] of Object.entries(rec.lastCauseByKey)) {
            const cur = mergedCauseByKey[k];
            if (!cur || Number(v?.at) > Number(cur.at)) mergedCauseByKey[k] = v;
          }
        }
      }
      base.lastCauseByKey = mergedCauseByKey;
      base.circadianAt = Math.max(Number(base.circadianAt) || 0, ...sources.map((s) => Number(s.rec.circadianAt) || 0));
      store.conversations[target] = base;
      for (const { key } of sources) if (key !== target) delete store.conversations[key];
      save();
      // 顺手记一笔：并完之后是什么心情，便于日志核对
      const snap = emotionSnapshot(base, ecfg, now);
      return { merged: sources.length, target, label: snap?.label ?? '' };
    },
    /**
     * 记一笔「对方来消息了」：重置该会话的连续被冷落计数，并被主动找让孤独回落、安心略升。
     * 计数按会话分桶（outreachByPeer[peerKey]），情绪增量落在共享的整体心情上——
     * 给 A 发没回不该连累给 B 的主动，但「被冷落」确实是她此刻整体的心情。
     */
    recordInboundAt(key, now = Date.now()) {
      const rec = recordOf(SHARED_EMOTION_KEY, resolveEmotionConfig({}), now);
      const st = peerOutreach(rec, key);
      st.lastInboundAt = now;
      st.coldStreak = 0;
      st.heldAt = 0;
      st.lastIdleTickAt = 0;
      rec.emotions.lonely = clamp01to100(Number(rec.emotions.lonely) - 10);
      rec.emotions.content = clamp01to100(Number(rec.emotions.content) + 6);
      if (Number(rec.emotions.disappointed) > 0) rec.emotions.disappointed = clamp01to100(Number(rec.emotions.disappointed) - 8);
      save();
      return st;
    },
    /** 读取某会话的主动联系被冷落状态（只读，不落盘）。 */
    getOutreach(key, now = Date.now()) {
      const rec = recordOf(SHARED_EMOTION_KEY, resolveEmotionConfig({}), now);
      return peerOutreach(rec, key);
    },
    /**
     * 记一次「她主动发起」的发送（距上次收到对方消息超过 initGapMs 才算发起）。
     * 连续次数 +1，用于判断是否该歇一阵。
     */
    markOutreachInitiation(key, now = Date.now()) {
      const rec = recordOf(SHARED_EMOTION_KEY, resolveEmotionConfig({}), now);
      const st = peerOutreach(rec, key);
      st.lastOutboundAt = now;
      st.coldStreak = Math.min(99, (Number(st.coldStreak) || 0) + 1);
      save();
      return st;
    },
    /**
     * 被冷落达到上限、本次主动发送被拦下：记时间点，并把「被冷落」沉淀成整体情绪
     * （失落 +、孤独 +、亲近 -），让她真的「不想发了」，而不是只在机制层静默。
     * 情绪只在一个窗口内加一次，避免 AI 连续重试把失落堆爆。
     */
    markOutreachHeld(key, cfg, now = Date.now()) {
      const ecfg = cfg || resolveEmotionConfig({});
      const rec = recordOf(SHARED_EMOTION_KEY, ecfg, now);
      const st = peerOutreach(rec, key);
      // 只在首次进入「长歇」时记时间点：冷却窗口内被反复拦下不刷新 heldAt，
      // 否则软恢复的计时器会被一次次重置，永远等不到「歇够了愿意再试一次」。
      const firstHold = !Number(st.heldAt || 0);
      if (firstHold) {
        st.heldAt = now;
        rec.emotions.disappointed = clamp01to100(Number(rec.emotions.disappointed) + 10);
        rec.emotions.lonely = clamp01to100(Number(rec.emotions.lonely) + 8);
        rec.emotions.affection = clamp01to100(Number(rec.emotions.affection) - 4);
      }
      save();
      return st;
    },
    /**
     * 软恢复：被冷落后歇够了（距上次被拦超过 recoverMs），把该会话的连续没回音计数清零，
     * 让她愿意再试着主动找一次；不是非要「对方理了」才恢复，而是情绪自己慢慢缓过来。
     * @returns {boolean} 是否真的恢复了
     */
    tryRecoverOutreach(key, ocfg, now = Date.now()) {
      const gap = Number(ocfg?.recoverMs) || EMOTION_DEFAULTS.outreach.recoverMs;
      const rec = recordOf(SHARED_EMOTION_KEY, resolveEmotionConfig({}), now);
      const st = peerOutreach(rec, key);
      const heldAt = Number(st.heldAt || 0);
      if (!heldAt || now - heldAt < gap) return false;
      st.coldStreak = 0;
      st.heldAt = 0;
      st.lastIdleTickAt = 0;
      save();
      return true;
    },
    /**
     * 时间驱动的「被晾着」心跳：由生成提示词时顺带调用，不需要定时器。
     * 主动发起后过了 noReplyMs 仍没回音 → 按 tickCooldownMs 的节流渐进抬孤独/失落、
     * 轻压亲近；有上限、不重复堆叠。对方一来消息 recordInboundAt 就清零，立刻回暖。
     */
    noteOutreachIdle(key, oc, now = Date.now()) {
      const cfgOc = oc || EMOTION_DEFAULTS.outreach;
      const rec = recordOf(SHARED_EMOTION_KEY, resolveEmotionConfig({}), now);
      const st = peerOutreach(rec, key);
      const lastOut = Number(st.lastOutboundAt || 0);
      const lastIn = Number(st.lastInboundAt || 0);
      const idle = !!lastOut && lastIn <= lastOut && Number(st.coldStreak || 0) > 0;
      if (!idle) return { idle: false, ticked: false, coldStreak: Number(st.coldStreak || 0) };
      const noReply = Number(cfgOc.noReplyMs) || EMOTION_DEFAULTS.outreach.noReplyMs;
      if (now - lastOut < noReply) return { idle: false, ticked: false, coldStreak: Number(st.coldStreak || 0) };
      const cool = Number(cfgOc.tickCooldownMs) || EMOTION_DEFAULTS.outreach.tickCooldownMs;
      const lastTick = Number(st.lastIdleTickAt || 0);
      if (now - lastTick < cool) return { idle: true, ticked: false, coldStreak: Number(st.coldStreak || 0) };
      st.lastIdleTickAt = now;
      const e = rec.emotions;
      const cap = Number(cfgOc.tickCap) || EMOTION_DEFAULTS.outreach.tickCap;
      const dLonely = Number(cfgOc.tickLonely ?? EMOTION_DEFAULTS.outreach.tickLonely);
      const dDisappointed = Number(cfgOc.tickDisappointed ?? EMOTION_DEFAULTS.outreach.tickDisappointed);
      const dAffection = Number(cfgOc.tickAffection ?? EMOTION_DEFAULTS.outreach.tickAffection);
      e.lonely = Math.min(cap, clamp01to100(Number(e.lonely) + dLonely));
      e.disappointed = Math.min(cap, clamp01to100(Number(e.disappointed) + dDisappointed));
      e.affection = clamp01to100(Number(e.affection) + dAffection);
      save();
      // deltas 交给桥接同步进「整体心情」主账本（peopleEmotion / emotion-db）。
      // 有 qq 时提示词读的是那份 SQLite 账本，只写这里数值根本进不了模型看到的文本。
      return {
        idle: true, ticked: true, coldStreak: Number(st.coldStreak || 0), cap,
        deltas: { lonely: dLonely, disappointed: dDisappointed, affection: dAffection }
      };
    },
    raw() {
      return JSON.parse(JSON.stringify(load()));
    }
  };
}
