// 心念层 · 存储（2026-12-11 从 mind-lib.js 切出）
//
// 只管「读一次、写一次、有界」：会话念头落盘、200 个会话上限、脏标记。
// 依赖方向：只依赖 mind-signals.js（纯函数），不回头 import 门面。

import fs from 'node:fs';
import path from 'node:path';
import { stripLeadingQuote } from '../roast-lib.js';
import { scrubExternalText, detectInjection } from '../web-content-guard.js';
import { MIND_DEFAULTS, DONE_RE, clamp, dayKeyOf, resolveMindConfig, detectCuriositySignals, extractExplanation, extractConcerns } from './mind-signals.js';

const MAX_CONVERSATIONS = 200;


// ── 存储 ──────────────────────────────────────────────────────────────────

function blankConversation() {
  return {
    thoughts: [],
    curiosity: {
      v: MIND_DEFAULTS.curiosity.baseline,
      at: 0,
      askAt: 0,
      dayKey: '',
      asksToday: 0,
      nudgesToday: 0,
      webDayKey: '',
      webToday: 0
    },
    concerns: [],
    // 未解之谜：[{id, subject, createdAt, tries, lastAskAt, answer, learnedAt}]
    // answer 非空 = 已经搞明白了，之后只用来「想起来」，不再当问题问。
    questions: [],
    seenWords: [],
    updatedAt: 0
  };
}

export function createMindStore(filePath, { log = () => {} } = {}) {
  let cache = null;
  let loaded = false;
  let dirty = false;

  function load() {
    if (loaded) return cache;
    loaded = true;
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.conversations && typeof parsed.conversations === 'object') {
          cache = { version: 1, conversations: parsed.conversations };
          return cache;
        }
      }
    } catch (error) {
      log(`[心念] 状态读取失败，按新状态处理：${error?.message ?? error}`);
    }
    cache = { version: 1, conversations: {} };
    return cache;
  }

  function save() {
    if (!cache || !dirty) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const keys = Object.keys(cache.conversations);
      // 有界：留最近更新的 200 个会话，避免文件无限长。
      if (keys.length > MAX_CONVERSATIONS) {
        keys.sort((a, b) => (Number(cache.conversations[b]?.updatedAt) || 0) - (Number(cache.conversations[a]?.updatedAt) || 0));
        const kept = {};
        for (const k of keys.slice(0, MAX_CONVERSATIONS)) kept[k] = cache.conversations[k];
        cache.conversations = kept;
      }
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
      dirty = false;
    } catch (error) {
      log(`[心念] 状态写入失败：${error?.message ?? error}`);
    }
  }

  function recOf(key, now = Date.now()) {
    const store = load();
    const k = String(key || '?');
    let rec = store.conversations[k];
    if (!rec || typeof rec !== 'object') {
      rec = blankConversation();
      rec.updatedAt = now;
      store.conversations[k] = rec;
      dirty = true;
    }
    return rec;
  }

  /** 念头去重：同样的意思不重复入流（避免「他好冷淡」每轮一条）。 */
  function pushThought(rec, mc, text, kind, now, extra = {}) {
    const t = String(text || '').trim();
    if (!t) return null;
    const dup = rec.thoughts.find((x) => x && x.kind === kind && x.text === t && now - Number(x.at || 0) < mc.thoughts.ttlMs);
    if (dup) {
      dup.at = now;             // 同一件事又发生 → 刷新，不另起一条
      dup.ttlMs = mc.thoughts.ttlMs;
      dirty = true;
      return dup;
    }
    const item = {
      id: `t${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      text: t.slice(0, mc.thoughts.maxChars),
      kind,
      at: now,
      ttlMs: mc.thoughts.ttlMs,
      lastInjectAt: 0,
      ...extra
    };
    rec.thoughts.push(item);
    if (rec.thoughts.length > mc.thoughts.maxItems) {
      rec.thoughts = rec.thoughts.slice(-mc.thoughts.maxItems);
    }
    dirty = true;
    return item;
  }

  /**
   * 观察一条消息。入站/出站共用：出站只用来标记「这条念头说出来了」。
   *
   * @param {string} key 会话 key
   * @param {object} opts { role:'in'|'out', text, sender, isOwner, isGroup, now }
   */
  function observe(key, opts = {}) {
    const mc = opts.mcfg || resolveMindConfig({});
    if (!mc.enabled) return null;
    const now = Number(opts.now) || Date.now();
    const rec = recOf(key, now);
    const role = opts.role === 'out' ? 'out' : 'in';
    // 统一剥段首引用块后再判定：plain 为空退回 textContent 时，引用原文不参与好奇心/答案回收。
    const text = stripLeadingQuote(String(opts.text || ''));
    if (!text) return null;

    if (role === 'out') {
      // 自己说话了：把最像的念头标成「已说」，后面不再提示（否则会反复提同一件事）。
      const hit = rec.thoughts.find((x) => x && !x.saidAt && x.text && text.includes(x.text.slice(0, 6)));
      if (hit) {
        hit.saidAt = now;
        dirty = true;
        save();
      }
      return rec;
    }

    // ── 入站 ──
    const cur = rec.curiosity;
    if (cur.dayKey !== dayKeyOf(now)) {
      cur.dayKey = dayKeyOf(now);
      cur.asksToday = 0;
      cur.nudgesToday = 0;
    }
    const sig = detectCuriositySignals(text);
    if (!Array.isArray(rec.seenWords)) rec.seenWords = [];
    if (!Array.isArray(rec.questions)) rec.questions = [];
    const fresh = [];
    for (const obj of sig.objects) {
      const low = obj.toLowerCase();
      if (rec.seenWords.includes(low)) continue;
      fresh.push(obj);
    }
    if (fresh.length) {
      rec.seenWords.push(...fresh.map((x) => x.toLowerCase()));
      // 只留 200 个，老的先丢（词表只是「见过没有」，不需要长期留存）。
      if (rec.seenWords.length > 200) rec.seenWords = rec.seenWords.slice(-200);
      cur.v = clamp(cur.v + mc.curiosity.noveltyGain * Math.min(2, fresh.length), 0, 100);
      cur.at = now;
      dirty = true;
    }
    // 「好奇」要落到具体对象上，否则只是一个数值在涨。
    // 每个新对象建成一条未解之谜：问过 1 次、还没答案，可再问 maxTries-1 次。
    for (const obj of fresh) {
      const dup = rec.questions.find((q) => q && !q.answer && String(q.subject || '').toLowerCase() === obj.toLowerCase());
      if (dup) continue;
      rec.questions.push({
        id: `q${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`,
        subject: obj.slice(0, 24),
        createdAt: now,
        tries: 0,
        lastAskAt: 0,
        answer: '',
        learnedAt: 0,
        recalledAt: 0,
        webTries: 0,
        webLastAt: 0,
        webAnswer: '',
        webLearnedAt: 0,
        webSource: '',
        webConfidence: ''
      });
      dirty = true;
    }
    // 答题：对方解释了某个未解之谜 → 存下答案，之后从「想问」转成「记得」。
    for (const q of rec.questions) {
      if (!q || q.answer) continue;
      const ans = extractExplanation(text, q.subject, { maxChars: mc.questions.answerMaxChars });
      if (ans) {
        q.answer = ans;
        q.learnedAt = now;
        dirty = true;
      }
    }
    if (rec.questions.length > mc.questions.maxItems) {
      // 留住「最想知道的新问题」，先淘汰已经搞明白的老答案。
      // 顺序：未解优先 → 新的在前；取前 maxItems。
      rec.questions.sort((a, b) => {
        const openA = a.answer ? 0 : 1;
        const openB = b.answer ? 0 : 1;
        if (openA !== openB) return openB - openA;
        return Number(b.createdAt || 0) - Number(a.createdAt || 0);
      });
      rec.questions = rec.questions.slice(0, mc.questions.maxItems);
      dirty = true;
    }
    // 敷衍：对方只回一两个字，且不是在道别 → 想追问。
    const bare = text.replace(/[\s，,。.！!？?~～]/g, '');
    if (bare.length > 0 && bare.length <= 3 && !/晚安|拜拜|再见|走了|睡了|88/.test(bare)) {
      cur.v = clamp(cur.v + mc.curiosity.shortReplyGain, 0, 100);
      cur.at = now;
      dirty = true;
    }
    // 被认真展开：掉下来（但不会掉到 0，好奇心是底色）。
    if (text.length >= 30) {
      cur.v = clamp(cur.v - mc.curiosity.answeredDrop * 0.25, 0, 100);
      cur.at = now;
      dirty = true;
    }
    // 旧写法在这里直接 push 一条「「X」是啥」的念头；现在统一交给 snapshot 从
    // questions 里挑（带追问次数与冷却），否则会出现「念头顶一条 + 问题再问一遍」。
    // 搞明白了的答案，之后对方再提到这个词，她能「想起来」——这才是求知的闭环。
    if (rec.questions.length) {
      const lowText = text.toLowerCase();
      for (const q of rec.questions) {
        const subj = String(q.subject || '');
        if (subj.length < 2 || !lowText.includes(subj.toLowerCase())) continue;
        const ans = q.answer || q.webAnswer;
        if (!ans) continue;
        if (now - Number(q.recalledAt || 0) < mc.thoughts.reinjectCooldownMs) continue;
        // webAnswer 是「自己查来的」，和人答的「我记得是」区分开，更像真求知。
        // 单源没印证的降级成「好像」——外部内容不能装成确定事实（2026-11-27 防污染）。
        const fromWeb = !!q.webAnswer && !q.answer;
        const prefix = fromWeb
          ? (q.webConfidence === 'multi' ? '我查了，大概是' : '我查了下，好像是')
          : '我记得是';
        const hit = pushThought(rec, mc, `「${subj}」${prefix}${ans}`, 'recall', now);
        if (hit) {
          q.recalledAt = now;
          q.usedAt = now;
          dirty = true;
        }
      }
    }

    // 牵挂：只收老大的私聊（群里太杂，会把别人的打算挂在自己身上）。
    if (opts.isOwner && !opts.isGroup) {
      // 先判「他说做完了」——顺序很重要：先销再抽，否则「作业交了」这种话
      // 会先被当成新牵挂抽进来（DONE_RE 挡住了抽，但先销更直观且省一次判断）。
      resolveConcern(key, text, now);
      const items = extractConcerns(text, now);
      for (const it of items) {
        const dup = rec.concerns.find((c) => c && !c.done && c.text === it.text && Math.abs(Number(c.dueAt) - it.dueAt) < 12 * 3600 * 1000);
        if (dup) continue;
        rec.concerns.push({
          id: `c${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`,
          text: it.text,
          dueAt: it.dueAt,
          createdAt: now,
          askedAt: 0,
          done: false
        });
        dirty = true;
      }
      if (rec.concerns.length > mc.concerns.maxItems) {
        rec.concerns = rec.concerns.slice(-mc.concerns.maxItems);
      }
    }

    rec.updatedAt = now;
    save();   // 每条入站一条，量很小（emotion.json 也是这么写的），但能保证崩溃不丢牵挂
    return rec;
  }

  /** 衰减：念头按 ttl 淡掉、好奇按无聊上涨、牵挂过期丢弃。每次都幂等。 */
  function decay(key, mcfg, now = Date.now()) {
    const mc = mcfg || resolveMindConfig({});
    const rec = recOf(key, now);
    const before = JSON.stringify([rec.thoughts.length, rec.concerns.length]);
    rec.thoughts = rec.thoughts.filter((x) => x && now - Number(x.at || 0) < Number(x.ttlMs || mc.thoughts.ttlMs));
    const cur = rec.curiosity;
    if (Number.isFinite(Number(cur.at)) && cur.at > 0) {
      const hours = Math.max(0, (now - Number(cur.at)) / 3600000);
      if (hours > 0.05) {
        cur.v = clamp(Number(cur.v) + mc.curiosity.idleRisePerHour * hours, 0, 100);
        cur.at = now;
        dirty = true;
      }
    } else {
      cur.at = now;
      cur.v = Number.isFinite(Number(cur.v)) ? cur.v : mc.curiosity.baseline;
      dirty = true;
    }
    rec.concerns = rec.concerns.filter((c) => {
      if (!c || c.done) return false;
      const due = Number(c.dueAt) || 0;
      return now - due < mc.concerns.keepAfterDueMs;
    });
    // 未解之谜也有寿命：一周还没搞明白就认了（一直挂着会变成心里的疙瘩）。
    // 已搞明白的答案按 learnedKeepMs 留着，用于「下次听到能想起来」。
    if (Array.isArray(rec.questions) && rec.questions.length) {
      const kept = rec.questions.filter((q) => {
        if (!q || typeof q !== 'object') return false;
        if (q.answer || q.webAnswer) return now - Number(q.learnedAt || q.webLearnedAt || 0) < mc.questions.learnedKeepMs;
        return now - Number(q.createdAt || 0) < mc.questions.ttlMs;
      });
      if (kept.length !== rec.questions.length) {
        rec.questions = kept;
        dirty = true;
      }
    }
    if (before !== JSON.stringify([rec.thoughts.length, rec.concerns.length])) dirty = true;
    return rec;
  }

  /**
   * 出一份「此刻心里在想什么」的快照。
   * 挑念头会写回 lastInjectAt —— 这是「同一句别连着两轮说」的唯一实现点。
   */
  function snapshot(key, mcfg, now = Date.now()) {
    const mc = mcfg || resolveMindConfig({});
    const rec = decay(key, mc, now);
    const cur = rec.curiosity;

    // 到期的牵挂优先占坑（它是真的有事，比「那个词是啥」重要）。
    // 冷却取 askedAt 与 nudgedAt 的较晚者：光看 askedAt 时，只要她没真问，
    // 下一轮就会再提一次——演示里连续两轮都提「交作业」正是这个洞。
    const dueConcerns = rec.concerns.filter((c) => {
      const due = Number(c.dueAt) || 0;
      if (!due || now < due) return false;
      const last = Math.max(Number(c.askedAt || 0), Number(c.nudgedAt || 0));
      if (last && now - last < mc.concerns.askCooldownMs) return false;
      return true;
    });

    // 念头：未说过、且过了再注入冷却。
    const pool = rec.thoughts
      .filter((x) => x && !x.saidAt)
      .filter((x) => now - Number(x.lastInjectAt || 0) >= mc.thoughts.reinjectCooldownMs)
      .sort((a, b) => Number(b.at || 0) - Number(a.at || 0));

    // 未解之谜：还等着答案、没问够次数、冷却已过、而且还没过期。
    // 这比「随机挑个新词问问」更像个人：她记着**自己具体不懂哪件事**。
    const openQuestions = (rec.questions || [])
      .filter((q) => q && !q.answer && !q.webAnswer)
      .filter((q) => Number(q.tries || 0) < mc.questions.maxTries)
      .filter((q) => now - Number(q.createdAt || 0) < mc.questions.ttlMs)
      .filter((q) => {
        const last = Number(q.lastAskAt || 0);
        // 第一次问不设冷却（刚遇到就该能问）；追问才等冷却。
        return !last || now - last >= mc.questions.retryCooldownMs;
      })
      .sort((a, b) => Number(a.tries || 0) - Number(b.tries || 0) || Number(b.createdAt || 0) - Number(a.createdAt || 0));

    const picked = [];
    // 牵挂先占 1 个位置（不占满，留位置给别的念头，否则会像在催债）。
    if (dueConcerns.length) {
      picked.push({
        text: `他说过${dueConcerns[0].text}，不知道成了没`,
        kind: 'concern',
        id: dueConcerns[0].id,
        _concern: dueConcerns[0]
      });
    }
    // 未解之谜最多占 1 个位置：同时抛两个「这是啥」就成了审问。
    // 第一次问用「是啥」；追问换一句口吻（别一字不差重复上一轮）。
    // 只在「真的有点好奇」（到阈值）时才把具体问句摆出来——否则每听一个生词就追问，像审问；
    // 没到阈值时她只是把「不懂 X」记在心里，不追问。
    const curiousEnough = Number(cur.v) >= mc.curiosity.askThreshold;
    if (openQuestions.length && curiousEnough) {
      const q = openQuestions[0];
      const tries = Number(q.tries || 0);
      picked.push({
        text: tries === 0 ? `「${q.subject}」是啥，还没听他说过` : `「${q.subject}」我还没搞明白`,
        kind: 'question',
        id: q.id,
        _question: q
      });
    }
    for (const t of pool) {
      if (picked.length >= mc.thoughts.injectMax) break;
      picked.push({ text: t.text, kind: t.kind, id: t.id, _ref: t });
    }

    // 「允许问」本身也要冷却：注入即算一次提示，不等她真问。
    // 否则她没问的那几轮会被反复催「你可以问一句」，听起来像唠叨。
    const nudgesToday = Number(cur.nudgesToday || 0);
    const wantsToAsk = Number(cur.v) >= mc.curiosity.askThreshold
      && now - Number(cur.askAt || 0) >= mc.curiosity.askCooldownMs
      && nudgesToday < mc.curiosity.maxAsksPerDay;

    return {
      thoughts: picked,
      curiosity: Math.round(Number(cur.v) || 0),
      wantsToAsk,
      dueConcerns: dueConcerns.map((c) => ({ id: c.id, text: c.text, dueAt: c.dueAt })),
      openQuestions: openQuestions.map((q) => ({ id: q.id, subject: q.subject, tries: Number(q.tries || 0) })),
      _rec: rec
    };
  }

  /**
   * 主动求学习题补种（2026-12-03）：用户不在、题库被查空时，从她自己说过的话里
   * 种一道新题，让「没人玩电脑时自己去查感兴趣的东西」有米下锅。
   * 只认不小于 2 字的实词，且与已有题目（含查过的）去重，避免反复查同一个词。
   * @returns {string|null} 种下的题目；null = 没有可种的
   */
  /**
   * 知识词质量闸（2026-12-03）：题库里混着 sorry/wb/kg 这类聊天残渣和
   * 「伪人:异常收容档案」这类被搜索结果污染的标签。这种词查了也别分享、
   * 更别拿来当自生题目——宁可安静，不说垃圾。
   */
  function isKnowledgeSubject(subject) {
    const s = String(subject || '').trim();
    if (s.length < 2 || s.length > 24) return false;
    if (/[:：]/.test(s)) return false;                       // 异常标签/拼接污染
    if (/^\d+$/.test(s)) return false;
    if (/^(哈哈|呵呵|嗯嗯|哦哦|好吧|可以|没有|是的|对对|真的|谢谢|sorry|wb|kg|ok|yes|no|hi|hello|lol|omg|emo|cp|dd|gg|ps|vs|asap|idk|nbcs|xswl|awsl|yy|mm|orz|233|666|888)$/i.test(s)) return false;
    if (/^[a-z]{1,2}$/i.test(s)) return false;               // 两字母缩写
    return /[\u4e00-\u9fa5a-zA-Z]/.test(s);
  }

  function seedStudyQuestion(key, subject, mcfg, now = Date.now()) {
    const mc = mcfg || resolveMindConfig({});
    const raw = String(subject || '').trim();
    if (raw.length < 2 || raw.length > 24) return null;
    if (!isKnowledgeSubject(raw)) return null;
    // 纯数字/单字母/带方位代词的抓不住重点，不种。
    if (/^\d+$/.test(raw)) return null;
    if (/^(这|那|你|他|她|它|我|谁|啥|吗|呢|吧|啊|的|了)$/.test(raw)) return null;
    const rec = recOf(key, now);
    const subj = raw.toLowerCase();
    // 与所有题目（未答/已答/已查）去重，查过的词不再重种。
    if ((rec.questions || []).some((q) => q && String(q.subject || '').toLowerCase() === subj)) return null;
    // 每日自出题封顶（MemDream 2026-12-03 消融结论：做梦 2 轮内有效，20 轮反而退化 12-13 点）。
    // 没人玩电脑时最容易一路自生下去烧配额，这里硬封顶；0 = 不限。
    const day = dayKeyOf(now);
    if (rec.studySeedDay !== day) {
      rec.studySeedDay = day;
      rec.studySeedsToday = 0;
    }
    const capRaw = mc.studySeedMaxPerDay == null ? 2 : Number(mc.studySeedMaxPerDay);
    const cap = Number.isFinite(capRaw) && capRaw >= 0 ? capRaw : 2;
    if (cap > 0 && Number(rec.studySeedsToday || 0) >= cap) return null;
    rec.studySeedsToday = Number(rec.studySeedsToday || 0) + 1;
    rec.questions.push({
      id: `q${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      subject: raw.slice(0, 24),
      createdAt: now,
      tries: 0,
      lastAskAt: 0,
      answer: '',
      learnedAt: 0,
      recalledAt: 0,
      webTries: 0,
      webLastAt: 0,
      webAnswer: '',
      webLearnedAt: 0,
      webSource: '',
      webConfidence: '',
      selfSeeded: true
    });
    dirty = true;
    save();
    return raw.slice(0, 24);
  }

  /** 只记「这轮提示过一次」，不改好奇值、不降分——用于注入时防唠叨。 */
  function noteNudged(key, now = Date.now()) {
    const rec = recOf(key, now);
    const cur = rec.curiosity;
    if (cur.dayKey !== dayKeyOf(now)) {
      cur.dayKey = dayKeyOf(now);
      cur.nudgesToday = 0;
    }
    cur.askAt = now;
    cur.nudgesToday = Number(cur.nudgesToday || 0) + 1;
    cur.at = now;
    dirty = true;
    return cur.nudgesToday;
  }

  /** 记一次「她真的问了」——问完降好奇、进冷却、加日计数。 */
  function noteAsked(key, mcfg, now = Date.now()) {
    const mc = mcfg || resolveMindConfig({});
    const rec = recOf(key, now);
    const cur = rec.curiosity;
    if (cur.dayKey !== dayKeyOf(now)) {
      cur.dayKey = dayKeyOf(now);
      cur.asksToday = 0;
      cur.nudgesToday = 0;
    }
    cur.askAt = now;
    cur.asksToday = Number(cur.asksToday || 0) + 1;
    // 真问过也算一次提示：封顶看的是「今天打扰了几次」，不是「问了几个问题」。
    cur.nudgesToday = Number(cur.nudgesToday || 0) + 1;
    cur.v = clamp(Number(cur.v) - mc.curiosity.answeredDrop, 0, 100);
    cur.at = now;
    for (const c of rec.concerns) {
      const due = Number(c.dueAt) || 0;
      if (!c.done && due && now >= due && !c.askedAt) c.askedAt = now;
    }
    dirty = true;
    save();
    return { curiosity: Math.round(cur.v), asksToday: cur.asksToday };
  }

  /**
   * 标记牵挂已完成（他说弄完了）。
   *
   * 不能用「子串包含」判：牵挂存的是「交计量作业」，对方回的是「作业交了」——
   * 两句话一个字面交集都没有，会被漏掉（自测抓到的第三个真缺陷）。
   * 改成按**单字重合度**判（中文短句用 2-gram 太严，交集常常只有 1 个词）：
   * 同时要求 ① 消息里有明确的完成信号 ② 至少 2 个字重合 ③ 覆盖率 ≥ 0.5。
   * 三条同时成立才销，避免「我交了」这种把「交作业」误销掉。
   */
  function resolveConcern(key, text, now = Date.now()) {
    const rec = recOf(key, now);
    const msg = String(text || '');
    if (!DONE_RE.test(msg)) return 0;
    const msgSet = new Set(msg.replace(/[\s，,。.！!？?]/g, ''));
    let hit = 0;
    for (const c of rec.concerns) {
      if (c.done) continue;
      const a = String(c.text || '').replace(/[\s，,。.！!？?]/g, '');
      if (a.length < 2) continue;
      const chars = [...new Set(a)];
      const overlap = chars.filter((ch) => msgSet.has(ch)).length;
      if (overlap >= 2 && overlap / chars.length >= 0.5) {
        c.done = true;
        hit += 1;
      }
    }
    if (hit) {
      dirty = true;
      save();
    }
    return hit;
  }

  /**
   * 生成注入文本。**必须写明「不一定要说出来」**：
   * 不写这句，模型会把每条念头都当台词念一遍，比不做还糟。
   */
  /**
   * 选一个值得「自己联网去查」的未解之谜。
   *
   * 闸门：webSearch 开启 + 好奇值够高 + 当日额度未用满（maxPerDay<=0 时不设限） + 还有一个「没搞明白、且联网次数没到上限、
   * 且联网冷却已过、且没过期」的问题。命中后**预留一次额度**（记 webLastAt/webTries/webToday），
   * 这样即使这次搜索失败，也不会同一条消息里反复刷搜索；bridge 拿到 subject 再去真正查。
   *
   * dryRun（观测/自检）不预留额度——否则看一眼就把搜索机会用掉了。
   *
   * @returns {string|null} 要查的词；没有返回 null
   */
  function pendingWebSearch(key, mcfg, now = Date.now(), dryRun = false) {
    const mc = mcfg || resolveMindConfig({});
    if (!mc.webSearch.enabled) return null;
    const rec = recOf(key, now);
    const cur = rec.curiosity;
    if (cur.dayKey !== dayKeyOf(now)) {
      cur.dayKey = dayKeyOf(now);
      cur.asksToday = 0;
      cur.nudgesToday = 0;
      cur.webToday = 0;
    }
    if (Number(cur.v) < mc.webSearch.threshold) return null;
    // maxPerDay <= 0 表示「不设限」：只靠冷却与单问题尝试上限防刷，不再按天卡死。
    // 旧写法 webToday(0) >= 0 恒真，会把求知彻底关掉，与「不设限」完全相反。
    if (mc.webSearch.maxPerDay > 0 && Number(cur.webToday || 0) >= mc.webSearch.maxPerDay) return null;
    const cand = (rec.questions || [])
      .filter((q) => q && !q.answer && !q.webAnswer)
      .filter((q) => Number(q.webTries || 0) < mc.webSearch.maxWebTries)
      .filter((q) => now - Number(q.webLastAt || 0) >= mc.webSearch.cooldownMs)
      .filter((q) => now - Number(q.createdAt || 0) < mc.questions.ttlMs)
      .sort((a, b) => Number(a.webTries || 0) - Number(b.webTries || 0) || Number(b.createdAt || 0) - Number(a.createdAt || 0))[0];
    if (!cand) return null;
    if (!dryRun) {
      cand.webLastAt = now;
      cand.webTries = Number(cand.webTries || 0) + 1;
      cur.webToday = Number(cur.webToday || 0) + 1;
      cur.webDayKey = dayKeyOf(now);
      dirty = true;
      save();
    }
    return String(cand.subject || '').slice(0, 24);
  }

  /**
   * 把联网查到的答案存进某条未解之谜（webAnswer），之后它和「对方解释过的 answer」走同一条
   * 「再提到→想起来」的回路。只认还没答案的那条；若已被人答过或已联网答过，直接忽略（不覆盖）。
   *
   * @returns {boolean} 是否成功写入
   */
  function recordWebAnswer(key, subject, answer, mcfg, now = Date.now(), extra = {}) {
    const mc = mcfg || resolveMindConfig({});
    const rec = recOf(key, now);
    const subj = String(subject || '').trim().toLowerCase();
    if (!subj) return false;
    // 防污染第二道（2026-11-27）：不管调用方有没有过滤，这里都不收指令式内容。
    if (detectInjection(answer)) return false;
    const ans = scrubExternalText(answer, mc.webSearch.snippetMaxChars);
    if (!ans) return false;
    const q = (rec.questions || []).find(
      (x) => x && !x.answer && !x.webAnswer && String(x.subject || '').toLowerCase() === subj
    );
    if (!q) return false;
    q.webAnswer = ans;
    q.webLearnedAt = now;
    // 来源与可信度：单源只说「好像」，多源印证才敢说「大概是」。
    q.webSource = String(extra?.source || '').slice(0, 60);
    q.webConfidence = extra?.confidence === 'multi' ? 'multi' : 'single';
    dirty = true;
    save();
    return true;
  }

  function buildLine(key, { mcfg, full = false, now = Date.now(), dryRun = false } = {}) {
    const mc = mcfg || resolveMindConfig({});
    if (!mc.enabled || !mc.includeInPrompt) return '';
    const snap = snapshot(key, mc, now);
    const lines = [];
    if (full) {
      lines.push('【心念】你脑子里会一直挂着几件事，不是每轮重开。它们跟「情绪」不是一回事：情绪是此刻的底色，心念是此刻在想的内容。');
      lines.push('心念**不一定要说出来**：多数时候只是让你说话时带点自己的重心。想到就问一句，想不起来就算了；不要逐条汇报你在想什么，也不要每句都扯回同一件事。');
    }
    if (snap.thoughts.length) {
      // 挑中的念头记一笔「这轮提过」，30 分钟内不再重复（否则每轮同一句）。
      // dryRun（观测接口）不能写：否则看一眼就把冷却消耗掉，真注入时反而没有。
      if (!dryRun) {
        for (const p of snap.thoughts) {
          if (p._ref) p._ref.lastInjectAt = now;
          // 牵挂按自己的 6 小时冷却走，比念头的 30 分钟长得多（催债感要更弱）。
          if (p._concern) p._concern.nudgedAt = now;
          // 问题：注入一次算问了一次。问满 maxTries 就不再提（问到第三次就成了审问）。
          if (p._question) {
            p._question.lastAskAt = now;
            p._question.tries = Number(p._question.tries || 0) + 1;
          }
        }
        dirty = true;
        save();
      }
      const body = snap.thoughts.map((p) => p.text).join('；');
      lines.push(`【心里挂着】${body}。（不用都说，挑顺口的带一句，或者干脆不提）`);
    }
    // 一轮只给一条「主动」的理由：牵挂已经是在关心他、问题已经是在请教，
    // 再叠一句「你可以问一句」就变成催了。所以这两类在场时都不输出「有点想知道」，
    // 也不记提示冷却——留给它们冷却之后再来，节奏才不会挤在一起。
    const showAsk = snap.wantsToAsk
      && !snap.thoughts.some((p) => p.kind === 'concern' || p.kind === 'question');
    if (showAsk) {
      // 提示即计一次：她没问也不会下一轮再被催（90 分钟冷却 / 每日封顶）。
      if (!dryRun) {
        noteNudged(key, now);
        save();
      }
      lines.push('【有点想知道】这会儿你挺想多知道点他的事——可以主动问一句真的好奇的，问完就够，别追问第二遍。');
    }
    // 自己查到的东西（2026-12-03）：这几天她自己联网弄明白的事，聊到相关话题可以顺口分享。
    // 只给没被提起过的（recalledAt=0）、最近 7 天内的，最多 2 条；注入即标记 recalledAt 防唠叨。
    // 这是「唤醒不一定要发消息、但查到的东西能跟人分享」的那半条回路。
    const learnRec = snap._rec || recOf(key, now);
    // 交付判定（ProAct 2026 / Google Proactivity 2026-12-03）：不是查到就说，
    // 而是先算「值不值得提」——证据强度 + 新鲜度 + 跟他的关联度，过线才讲。
    const seen = new Set((learnRec.seenWords || []).slice(-80).map((w) => String(w && (w.word || w.text || w) || '').toLowerCase()));
    const learned = (learnRec.questions || [])
      .filter((q) => q && q.webAnswer && !q.recalledAt && isKnowledgeSubject(q.subject))
      .map((q) => {
        const age = now - Number(q.webLearnedAt || 0);
        if (!Number.isFinite(age) || age < 0 || age > 7 * 24 * 3600_000) return null;
        const evidence = q.webConfidence === 'multi' ? 2 : 0.6;   // 多源印证才可断言，孤证只说「好像」
        const freshness = 1 - age / (7 * 24 * 3600_000);          // 越旧越不提
        const relevance = seen.has(String(q.subject || '').toLowerCase()) ? 1 : 0; // 他最近提过才相关
        return { q, score: evidence + freshness + relevance };
      })
      .filter(Boolean)
      .filter((x) => x.score >= 1.5)                              // 判定阈值：不够格就安静
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .map((x) => x.q);
    if (learned.length) {
      const bits = learned.map((q) => {
        const conf = q.webConfidence === 'multi' ? '查证过' : '好像';
        return `${q.subject}：${conf}${q.webAnswer}`;
      });
      if (!dryRun) {
        for (const q of learned) q.recalledAt = now;
        dirty = true;
        save();
      }
      lines.push(`【自己查到的】你前阵子自己弄明白的事：${bits.join('；')}。聊到相关的可以顺口提一句，别硬塞、别逐条报。`);
    }
    return lines.length ? lines.join('\n') + '\n\n' : '';
  }

  return {
    observe,
    snapshot,
    buildLine,
    pendingWebSearch,
    recordWebAnswer,
    seedStudyQuestion,
    isKnowledgeSubject,
    noteAsked,
    resolveConcern,
    decay,
    raw: () => load(),
    flush: () => save(),
    // 观测用：控制台/接口查「她此刻挂着什么」，不必触发真实唤醒。
    inspect: (key, mcfg, now = Date.now()) => {
      const mc = mcfg || resolveMindConfig({});
      const snap = snapshot(key, mc, now);
      return {
        thoughts: snap.thoughts.map((p) => ({ text: p.text, kind: p.kind })),
        curiosity: snap.curiosity,
        wantsToAsk: snap.wantsToAsk,
        concerns: snap.dueConcerns,
        line: buildLine(key, { mcfg: mc, full: false, now, dryRun: true })
      };
    }
  };
}

