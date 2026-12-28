// createEmotionConsoleRoutes：由 AST 切段器从 bridge.js 搬出的端点族（/api/console/emotion）
// 依赖全部走 deps.*（按引用注入；let 状态请传 getter）；返回 { 'METHOD /path': handler }，命中即已处理。
//
// 2026-12-14 第四十三刀下半：整块搬出来时 handler 是一个 296 行的大函数，
// 函数体量判据（≥100 行只许变少）当场报「多了 1 个」。搬出文件不等于变健康——
// 把一段 296 行代码换个文件放，它还是 296 行。所以在这里按语义切成小函数：
// 旧账 → 感情账表 → 亲密度 → 好感度 → 对方情绪余温 / 观测。
// 切法只动结构不动逻辑：每段都是原样搬进函数、参数就是它原本闭包用到的外层变量。

import { venueOf } from '../bridge-pure-utils-misc.js';

export function createEmotionConsoleRoutes(deps) {
  return {
    'GET /api/console/emotion': (ctx) => H0(deps, ctx),
  };
}

// ── 旧账 ─────────────────────────────────────────────────────────────
// 旧账本已迁 SQLite（2026-11-23）：emotion.json 改名留档，不再存在。
// 面板要的「主导情绪 / 最近触动 / 失联对象 / 事件时间线」全在 self 会话里，
// 所以先从 emotion_legacy 读；文件还在（未迁移的老部署）再回退读文件。
// 两条都拿不到也不能整页报错——新账本（moodV2 / people / peerResidual）是独立账，
// 旧账缺失只该让这几格显示「—」，不该把新账本面板一起打成「情绪数据不可用」。
function readLegacySelf(deps) {
  let self = null;
  try { if (deps.legacyBackendReady) self = deps.legacyDb.loadLegacy(deps.SHARED_EMOTION_KEY); } catch {}
  if (!self) {
    try {
      const j = JSON.parse(deps.fs.readFileSync(deps.EMOTION_FILE, 'utf8'));
      self = (j && j.conversations && j.conversations.self) || null;
    } catch {}
  }
  return self || {};
}

// 失联对象：从没来过消息的排最后，超过一天标 stale。
function buildOutreach(self, now) {
  const rows = Object.entries(self.outreachByPeer || {}).map(([k, v]) => {
    const lastIn = v.lastInboundAt || 0;
    const ageMin = lastIn ? Math.round((now - lastIn) / 60000) : null;
    return {
      peer: k,
      lastInboundAt: lastIn,
      lastOutboundAt: v.lastOutboundAt || 0,
      coldStreak: v.coldStreak || 0,
      ageMin,
      stale: ageMin != null && ageMin > 1440
    };
  });
  return rows.sort((a, b) => (a.ageMin ?? 1e9) - (b.ageMin ?? 1e9));
}

// ── 顶上三格跟下面 12 维读同一本账 ──────────────────────────────────
// 2026-11-24 现场：控制台顶上「当前主导情绪 满足 100」，正下方卡片里「满足 50」，用户一眼看出对不上。
// 不是渲染错位，是 payload 里塞了两本账：顶上读 self（emotion_legacy 旧账，按会话、
// 会被顶到 100 上限），卡片读 moodV2（emotion.db 的 mood 表，提示词真正用的那本）。
// 两本账每次入站都各记一笔，数值天然不同——所以「对不齐」是必然，不是偶发。
// 现在：新账有数就用新账；读不到才退回旧账（未迁移的老部署照旧能显示）。
function pickTop3(deps, legacyTop3) {
  let moodV2Now = null;
  let moodUpdatedAt = 0;
  try {
    const m = deps.peopleEmotion.selfQuery({ action: 'mood' });
    moodV2Now = (m && m.mood && m.mood.emotions) || null;
    moodUpdatedAt = Number(m && m.mood && m.mood.updatedAt) || 0;
  } catch { moodV2Now = null; }
  const newTop3 = moodV2Now
    ? Object.entries(moodV2Now).sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, 3).map(([k, v]) => ({ key: k, val: Number(v) }))
    : [];
  return { moodV2Now, moodUpdatedAt, top3: newTop3.length ? newTop3 : legacyTop3, fromMood: newTop3.length > 0 };
}

// 「最近一次触动」：旧账记在 self.lastEvent*，新账记在 event_log 流水里。
// peer_emotion 是她「读到别人的心情」，不算她自己被触动，跳过。
function lastTouchOf(deps) {
  try {
    const ev = deps.peopleEmotion.selfQuery({ action: 'events', limit: 80 }).events || [];
    const hit = ev.find((x) => x && x.type && x.type !== 'peer_emotion');
    return hit ? { at: Number(hit.at) || 0, type: hit.type, cause: hit.cause || '' } : null;
  } catch { return null; }
}

// ── 亲密度 ───────────────────────────────────────────────────────────
// 2026-11-16：只读展示「她跟每个人的关系冷暖」，含各分项来源，
// 方便一眼看出分数是聊出来的、还是被骂掉的。
function buildIntimacyRows(deps) {
  try {                  const rows = [];
    for (const [k, st] of deps.socialV2.conversations) {
      if (!venueOf(k).isPrivate) continue;
      const d = deps.intimacyDetailOfV2(k, st);
      // 2026-11-19 验证可视化：重算 gate 前分数，标出「有账本但好感未达标被压档」。
      // 只做只读推断，不改算分公式；close 档位改按新阈值最深档（原写死 70 与新六档不符）。
      const pr = d.parts || {};
      const ungatedScore = Math.round(Math.max(0, Math.min(pr.owner > 0 ? 100 : 80,
        (pr.peerTalk || 0) + (pr.selfTalk || 0) + (pr.affinity || 0) + (pr.impression || 0) + (pr.owner || 0) + (pr.cold || 0))));
      const deepMin = ((deps.resolveIntimacyEmotionConfig(deps.cfg).tiers) || []).slice(-1)[0]?.min ?? 78;
      const curScore = Math.round(deps.intimacyCurrentOfV2(st, d.score) * 10) / 10;
      rows.push({ key: k, name: st.displayName || String(k), score: curScore, target: d.score,
        close: curScore >= deepMin, parts: d.parts, gated: d.score < ungatedScore });
    }
    return rows.sort((a, b) => b.score - a.score);
  } catch { return []; }
}

// 亲密度变动流水（2026-11-16）：给亲密度卡片下方的「变化细节」用，最近 40 条、新的在上。
function buildIntimacyHistory(deps) {
  try {
    const txt = deps.fs.readFileSync(deps.path.join(deps.STATE_DIR, 'intimacy-history.jsonl'), 'utf8');
    return txt.split('\n').filter(Boolean).slice(-40).reverse()
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
}

// ── 好感度 ───────────────────────────────────────────────────────────
// 2026-11-17：目标值 vs 平滑当前值，含升降流水。
// 2026-11-27 老大拍板：**只显示前十，账本全量保留**——
// 截断只在这一层做（存储层不裁不删），并带上总数让面板能说明白。
function buildAffinityRows(deps) {
  try {
    const acfgNow = deps.resolveAffinityConfig(deps.cfg);
    const snap = deps.affinityStore.snapshot();
    const rows = Object.entries(snap.people || {}).map(([id, rec]) => {
      const sep = id.indexOf('::');
      const key = sep < 0 ? '' : id.slice(0, sep);
      const sender = sep < 0 ? id : id.slice(sep + 2);
      const cur = deps.affinityStore.displayOf(key, sender, acfgNow);
      // 2026-12-01：面板不再只显示「被夸/被骂」——带上真实态度分（记仇+五轴合成）、
      // 五轴现状、非夸正信号条数与最后记账时间，让「有变动优先」和判定依据都能看见。
      const axRead = (() => { try { return deps.axesStore.read(key, sender); } catch { return null; } })();
      const axVals = axRead?.axes || null;
      const composed = deps.composeAttitudeScore({
        grudgeScore: cur, axes: axVals,
        thresholds: { hostile: acfgNow.hostile, wary: acfgNow.wary, base: acfgNow.base }
      });
      const axisBrief = axVals ? Object.fromEntries(Object.entries(axVals)
        .map(([k, v]) => [k, Math.round((Number(v?.base || 5) + Number(v?.dyn || 0)) * 10) / 10])) : null;
      return { key, sender, name: sender,
        score: Math.round(Number(cur) * 10) / 10,
        target: Math.round(Number(rec.score) * 10) / 10,
        attitude: composed.score, attitudeSource: composed.source, attitudeReason: composed.reason,
        axes: axisBrief,
        lastSeen: Number(rec.lastSeen || rec.lastTouch || 0),
        lastTouch: Number(rec.lastTouch || 0),
        attackTotal: rec.attackTotal || 0, kindTotal: rec.kindTotal || 0,
        nurtureTotal: rec.nurtureTotal || 0 };
    });
    const ranked = deps.rankAffinityRows(rows, 10);
    return ranked.top;
  } catch { return []; }
}

// 账本总人数（面板用来说明「只显示前十，账本全量保留」）
function countAffinityPeople(deps) {
  try { return Object.keys(deps.affinityStore.snapshot().people || {}).length; } catch { return 0; }
}

function buildAffinityHistory(deps) {
  try {
    const txt = deps.fs.readFileSync(deps.AFFINITY_HISTORY_FILE, 'utf8');
    const all = txt.split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
    // 2026-11-26：真账（被夸/被骂）优先显示。
    // 旧口径只取最后 60 行，而流水里 97% 是平滑推进噪声 → 面板看不到账。
    const targets = all.filter((h) => h.type === 'target').reverse();
    const displays = all.filter((h) => h.type !== 'target').reverse();
    return [...targets, ...displays].slice(0, 60);
  } catch { return []; }
}

// 好感度判定链路（2026-11-26）：控制台具现化用。
// · judge：现在生产用的到底是哪一层在定罪（词表 / 语义引擎状态）。
// · recompute：最近一次「按新规则重算历史账」的报告（口径 + 仲裁统计 + 洗账前后对比）。
function buildAffinityJudge(deps) {
  try {
    const scfg = deps.resolveSemanticConfig(deps.cfg);
    return {
      live: '词表（P0 止血版）',
      liveNote: '生产判定仍是本地词表：转发/机器文本不判、昵称豁免、冲突词判中性、明说开玩笑不扣分。',
      semantic: { enabled: scfg.enabled, shadow: scfg.shadow, llmModel: scfg.llmModel, embedModel: scfg.embedModel, minSim: scfg.minSim, minMargin: scfg.minMargin },
      semanticNote: scfg.enabled
        ? (scfg.shadow ? '语义引擎已启用但仍是影子模式：只记录不改账。' : '语义引擎已接管生产判定。')
        : '语义引擎未接线（默认关）：向量近邻 + LLM 兜底已建好，切生效需先过评测门禁。',
      layers: [
        { name: '① 召回层', what: '旧词表/新词表命中即进候选，只负责「值得看」', live: true },
        { name: '② 向量近邻', what: '带最近 1~2 条上下文做 text-embedding-v4 近邻投票', live: false },
        { name: '③ LLM 兜底', what: '灰区交 qwen-plus / deepseek-v4.1-flash 双模型交叉定罪', live: false },
        { name: '④ 灰区处理', what: '判不出就不记账——宁可漏记不可误记', live: true }
      ],
      // 影子模式现状（2026-11-26）：生产入站并行跑语义判定，只记录不改账。
      shadow: (() => { try { return deps.affinityShadow ? deps.affinityShadow.stats() : null; } catch { return null; } })(),
      shadowNote: '影子模式：语义判定已在生产入站并行跑，只写影子流水、**不改账**（账本与记仇提示仍由词表决定）。攒够真实分布再谈切生效。'
    };
  } catch { return null; }
}

function buildAffinityRecompute(deps) {
  try {
    const p = deps.path.join(deps.STATE_DIR, 'affinity-recompute-report.json');
    if (!deps.fs.existsSync(p)) return null;
    return JSON.parse(deps.fs.readFileSync(p, 'utf8'));
  } catch { return null; }
}

// ── 新账本（peopleEmotion / 对方情绪余温）─────────────────────────────
// 2026-11-19 情绪系统三批优化同步到控制台：上面 emotions/sorted 读的是旧账本
// state/emotion.json（12 维，按会话）；提示词侧此时已切到 peopleEmotion（SQLite 按人 +
// 整体心情），外加对方情绪余温账。这里把新账本只读聚合出来，避免控制台显示的是
// 「已经不用了的那本账」。
// 注意：不调用会写盘的 current()/snapshot()，衰减按半衰期现算，保持 GET 纯只读。
function listPeople(deps, limit) {
  try { return deps.peopleEmotion.selfQuery({ action: 'people', limit }).people || []; }
  catch { return []; }
}

function buildPeerResidual(deps, now) {
  if (now - deps.__peerResidualCache.at < 60000) return deps.__peerResidualCache.data;
  try {
    const raw = deps.fs.readFileSync(deps.path.join(deps.STATE_DIR, 'peer-emotion-state.json'), 'utf8');
    const j = JSON.parse(raw);
    const nameOf = new Map();
    for (const p of listPeople(deps, 100)) nameOf.set(String(p.qq), p.name || '');
    try {
      for (const [k, st] of deps.socialV2.conversations) {
        const m = String(k).match(/^private:(\d+)/);
        if (m && st && st.displayName) nameOf.set(m[1], st.displayName);
      }
    } catch {}
    const pcfg = deps.resolvePeerStateConfig(deps.cfg);
    const out = [];
    for (const [qq, rec] of Object.entries((j && j.peers) || {})) {
      const rows = [];
      for (const [key, e] of Object.entries((rec && rec.emotions) || {})) {
        // 与 lib 的 current() 同一套投影（渐起分段 → 升到位后按半衰期退），只读不写盘。
        const level = deps.projectPeerEmotion(e, now, pcfg).level;
        if (!(level >= 0.5)) continue; // 余温 <0.5 视为已散，不占屏
        const hl = Number(e.halfLifeMs) || 0;
        const ttlMs = hl > 0 ? hl * Math.log2(level / 0.5) : 0;
        rows.push({
          key,
          level: Math.round(level * 10) / 10,
          peak: Math.round((Number(e.peak) || 0) * 10) / 10,
          rebounds: Number(e.rebounds) || 0,
          halfLifeMin: Math.round(hl / 60000),
          ttlMin: Math.max(0, Math.round(ttlMs / 60000))
        });
      }
      if (!rows.length) continue;
      rows.sort((a, b) => b.level - a.level);
      out.push({
        qq: String(qq),
        name: nameOf.get(String(qq)) || String(qq),
        lastAgeMin: rec.lastAt ? Math.round((now - Number(rec.lastAt)) / 60000) : null,
        emotions: rows.slice(0, 6)
      });
    }
    const result = out.sort((a, b) => b.emotions[0].level - a.emotions[0].level).slice(0, 10);
    deps.__peerResidualCache = { at: now, data: result };
    return result;
  } catch { return []; } // 读失败不写缓存，下次请求重试
}

// 她观测到的别人心情（peer_emotion 流水），最近 30 条。
function buildPeerObserved(deps) {
  try {
    const ev = deps.peopleEmotion.selfQuery({ action: 'events', type: 'peer_emotion', limit: 30 }).events || [];
    const nameOf = new Map();
    for (const p of listPeople(deps, 100)) nameOf.set(String(p.qq), p.name || '');
    return ev.map((x) => ({
      at: x.at,
      qq: x.qq || '',
      name: nameOf.get(String(x.qq || '')) || String(x.qq || ''),
      // deltas.key 才是 17 类词表 key；cause 存的是中文标签（recordPeerEmotion 的约定）
      key: (x.deltas && x.deltas.key) || x.cause || '',
      intensity: Number(x.deltas && x.deltas.intensity) || 0,
      valence: Number(x.deltas && x.deltas.valence) || 0,
      arousal: Number(x.deltas && x.deltas.arousal) || 0,
      polarity: (x.deltas && x.deltas.polarity) || ''
    }));
  } catch { return []; }
}

const H0 = async (deps, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return;
  try {
    const self = readLegacySelf(deps);
    const now = Date.now();
    const hist = (self.history || []).slice(-14).reverse();
    const outreach = buildOutreach(self, now);
    const emotions = self.emotions || {};
    const sorted = Object.entries(emotions).sort((a, b) => b[1] - a[1]);
    const legacyTop3 = sorted.slice(0, 3).map(([k, v]) => ({ key: k, val: v }));
    const { moodV2Now, moodUpdatedAt, top3, fromMood } = pickTop3(deps, legacyTop3);
    const lastTouch = lastTouchOf(deps);
    const updatedAtOf = moodUpdatedAt || Number(self.updatedAt) || 0;
    const lastEventAt = lastTouch && lastTouch.at ? lastTouch.at : Number(self.lastEventAt) || 0;
    const lastEventType = (lastTouch && lastTouch.type) || self.lastEventType || '';
    const lastCause = (lastTouch && lastTouch.cause) || self.lastCause || '';
    deps.sendJson({
      generatedAt: now,
      emotions,
      sorted,
      top3,
      // 口径标记：mood＝新账（提示词用的那本），legacy＝旧账兜底。前端不显示，排障时看它。
      top3Source: fromMood ? 'mood' : 'legacy',
      updatedAt: updatedAtOf,
      updatedAgeMin: Math.round((now - (updatedAtOf || now)) / 60000),
      lastEventAt: lastEventAt || null,
      lastEventType,
      lastCause,
      lastEventAgeMin: lastEventAt ? Math.round((now - lastEventAt) / 60000) : null,
      circadianAt: self.circadianAt,
      history: hist,
      // 情绪事件语义影子（2026-11-27）：只读统计，供「情绪波动」卡片下方显示
      // 「词表 vs 语义」分歧；影子本身只记录不改账，这里也不触发任何判定。
      shadow: (() => { try { return deps.emotionShadow.stats(); } catch { return null; } })(),
      outreach,
      intimacy: buildIntimacyRows(deps),
      intimacyHistory: buildIntimacyHistory(deps),
      affinity: buildAffinityRows(deps),
      affinityTotal: countAffinityPeople(deps),
      affinityHistory: buildAffinityHistory(deps),
      affinityJudge: buildAffinityJudge(deps),
      // 好感度·多轴（2026-11-26）：五轴快照 + 综合亲近度（Affinity=平均(信任,好感)）+ 阶段闸。
      affinityAxes: (() => { try { return deps.axesStore.snapshot(); } catch { return []; } })(),
      // 关系身份阶梯（2026-11-26）：陌生→网友→熟人→朋友→真心朋友→亲密区→私密区（非管理员止于真心朋友）
      relationTiers: (() => { try { return deps.tierStore.snapshot(); } catch { return []; } })(),
      // 跳级验证（2026-11-26）：Mio 的质量验证链——通过/未通过/冷却/日预算都露出来。
      tierVerify: (() => { try { return deps.tierVerifier.snapshot(); } catch { return null; } })(),
      // 五轴模型自评影子（2026-11-26）：词表管硬信号、模型管软轴；只记录不改账。
      affinityAxisSelfEval: (() => { try { return deps.axisSelfEval.stats(); } catch { return null; } })(),
      affinityAxesMeta: { axes: deps.AXIS_META },
      affinityRecompute: buildAffinityRecompute(deps),
      moodV2: moodV2Now,
      people: listPeople(deps, 50),
      peerResidual: buildPeerResidual(deps, now),
      peerResidualAt: deps.__peerResidualCache.at, // 缓存时间戳，便于核对「数据截至」
      peerObserved: buildPeerObserved(deps)
    });
  } catch (e) {
    deps.sendJson({ error: String((e && e.message) || e) }, 500);
  }
  return;
};

export const __deps = ["AFFINITY_HISTORY_FILE","AXIS_META","EMOTION_FILE","SHARED_EMOTION_KEY","STATE_DIR","__peerResidualCache","affinityShadow","affinityStore","axesStore","axisSelfEval","cfg","composeAttitudeScore","emotionShadow","fs","intimacyCurrentOfV2","intimacyDetailOfV2","legacyBackendReady","legacyDb","path","peopleEmotion","projectPeerEmotion","rankAffinityRows","resolveAffinityConfig","resolveIntimacyEmotionConfig","resolvePeerStateConfig","resolveSemanticConfig","sendJson","socialV2","tierStore","tierVerifier"];