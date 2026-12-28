// 心念层 · 信号与纯函数（2026-12-11 从 mind-lib.js 切出）
//
// 这一块**不碰磁盘**：念头反刍、好奇信号、答案回收、牵挂抽取，全是「给一段文本/一段历史，
// 算出几条短句」。好处是能直接单测、也能被别的模块复用，不用先造一个存储。
//
// 依赖方向：本文件不 import 本域任何模块；mind-store.js 单向依赖本文件。

import { numClamped as num } from '../shared-utils.js';

export const MIND_DEFAULTS = Object.freeze({
  enabled: true,
  includeInPrompt: true,
  thoughts: Object.freeze({
    maxItems: 6,
    injectMax: 3,
    ttlMs: 3 * 60 * 60 * 1000,
    reinjectCooldownMs: 30 * 60 * 1000,
    maxChars: 26
  }),
  curiosity: Object.freeze({
    baseline: 35,
    // 没新信息时慢慢涨（无聊）：每小时 +3
    idleRisePerHour: 3,
    // 出现没见过的词/引号里的新东西：+9
    noveltyGain: 9,
    // 对方只回一两个字（敷衍）：+7，想追问
    shortReplyGain: 7,
    // 自己问了、对方认真展开：-20
    answeredDrop: 20,
    // 允许问一句的阈值
    askThreshold: 62,
    // 两次「问」之间至少隔 90 分钟
    askCooldownMs: 90 * 60 * 1000,
    // 每天最多主动问 6 次
    maxAsksPerDay: 6
  }),
  concerns: Object.freeze({
    maxItems: 12,
    // 到期后多久之内还会提醒（过了就认了）
    keepAfterDueMs: 24 * 60 * 60 * 1000,
    // 提醒过一次后再闭嘴这么久
    askCooldownMs: 6 * 60 * 60 * 1000,
    // 每天最多抽 3 条，防误抽堆积
    maxPerDay: 3
  }),
  // 未解之谜：不只有一个「好奇值」，还得记得**自己不懂什么**。
  // 机制参照「好奇 → 问 → 答 → 记住 → 下次能想起来」这条闭环：
  //   1. 遇到没见过的词 → 建成一条 open question（不是随手一句念头，念头 3 小时就淡了）；
  //   2. 问过没答 → 过一阵可以再问一次，但最多 2 次，第三次就认了（不烦人）；
  //   3. 对方解释了 → 抽成 answer 存下来，下次再听到这个词她能「想起来」。
  questions: Object.freeze({
    // 同时挂着的未解之谜上限（太多就成了待办清单，不是好奇心）
    maxItems: 12,
    // 同一个问题最多问几次（含第一次）
    maxTries: 2,
    // 问过一次没答，隔多久可以再问
    retryCooldownMs: 6 * 60 * 60 * 1000,
    // 多久还没搞明白就放弃（好奇心也有寿命，一周后再说就显得怪）
    ttlMs: 7 * 24 * 60 * 60 * 1000,
    // 抽出来的答案最长多少字（太长就不是「搞明白了」，是「背下来了」）
    answerMaxChars: 60,
    // 答对之后答案保留多久（用于「下次听到能想起来」）
    learnedKeepMs: 30 * 24 * 60 * 60 * 1000
  }),
  rumination: Object.freeze({
    windowMs: 40 * 60 * 1000,
    step: 0.33,
    max: 0.99
  }),
  // 主动联网求知：好奇到一定程度，自己用 web_search 去解「未解之谜」，
  // 解了存进 webAnswer，之后对方再提这个词她能「想起来（我查过）」——和「对方解释→answer」是两条平行的求知路。
  // 默认关：避免意外联网/费用；本用户 config 里开。失败时静默降级（绝不连累消息流）。
  webSearch: Object.freeze({
    enabled: false,
    // 好奇值到这以上才值得自己查（太低说明只是随口一听，查了也记不住）
    threshold: 70,
    // 同一个问题两次联网之间至少隔 6 小时（别为同一个词反复刷搜索）
    cooldownMs: 6 * 60 * 60 * 1000,
    // 每天最多自己查几次（控成本 + 控打扰）
    maxPerDay: 3,
    // 同一个问题最多查几次（含第一次）
    maxWebTries: 2,
    // 存进心念的答案最长多少字（太长就不是「搞明白了」，是「背下来了」）
    snippetMaxChars: 80
  })
});




export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function dayKeyOf(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** 合并 config.socialV2.mind；缺省/非法值回落默认。 */
export function resolveMindConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.mind) || {};
  const t = raw.thoughts || {};
  const c = raw.curiosity || {};
  const k = raw.concerns || {};
  const q = raw.questions || {};
  const r = raw.rumination || {};
  const w = raw.webSearch || {};
  const d = MIND_DEFAULTS;
  return {
    enabled: raw.enabled !== false,
    includeInPrompt: raw.includeInPrompt !== false,
    thoughts: {
      maxItems: Math.trunc(num(t.maxItems, d.thoughts.maxItems, 1, 20)),
      injectMax: Math.trunc(num(t.injectMax, d.thoughts.injectMax, 1, 10)),
      ttlMs: num(t.ttlMs, d.thoughts.ttlMs, 5 * 60 * 1000, 48 * 60 * 60 * 1000),
      reinjectCooldownMs: num(t.reinjectCooldownMs, d.thoughts.reinjectCooldownMs, 60 * 1000, 12 * 60 * 60 * 1000),
      maxChars: Math.trunc(num(t.maxChars, d.thoughts.maxChars, 8, 80))
    },
    curiosity: {
      baseline: num(c.baseline, d.curiosity.baseline, 0, 100),
      idleRisePerHour: num(c.idleRisePerHour, d.curiosity.idleRisePerHour, 0, 40),
      noveltyGain: num(c.noveltyGain, d.curiosity.noveltyGain, 0, 60),
      shortReplyGain: num(c.shortReplyGain, d.curiosity.shortReplyGain, 0, 60),
      answeredDrop: num(c.answeredDrop, d.curiosity.answeredDrop, 0, 80),
      askThreshold: num(c.askThreshold, d.curiosity.askThreshold, 0, 100),
      askCooldownMs: num(c.askCooldownMs, d.curiosity.askCooldownMs, 60 * 1000, 24 * 60 * 60 * 1000),
      maxAsksPerDay: Math.trunc(num(c.maxAsksPerDay, d.curiosity.maxAsksPerDay, 0, 50))
    },
    concerns: {
      maxItems: Math.trunc(num(k.maxItems, d.concerns.maxItems, 1, 100)),
      keepAfterDueMs: num(k.keepAfterDueMs, d.concerns.keepAfterDueMs, 60 * 1000, 7 * 24 * 60 * 60 * 1000),
      askCooldownMs: num(k.askCooldownMs, d.concerns.askCooldownMs, 60 * 1000, 7 * 24 * 60 * 60 * 1000),
      maxPerDay: Math.trunc(num(k.maxPerDay, d.concerns.maxPerDay, 0, 20))
    },
    questions: {
      maxItems: Math.trunc(num(q.maxItems, d.questions.maxItems, 1, 50)),
      maxTries: Math.trunc(num(q.maxTries, d.questions.maxTries, 1, 5)),
      retryCooldownMs: num(q.retryCooldownMs, d.questions.retryCooldownMs, 60 * 1000, 7 * 24 * 60 * 60 * 1000),
      ttlMs: num(q.ttlMs, d.questions.ttlMs, 60 * 1000, 90 * 24 * 60 * 60 * 1000),
      answerMaxChars: Math.trunc(num(q.answerMaxChars, d.questions.answerMaxChars, 8, 200)),
      learnedKeepMs: num(q.learnedKeepMs, d.questions.learnedKeepMs, 60 * 1000, 365 * 24 * 60 * 60 * 1000)
    },
    rumination: {
      windowMs: num(r.windowMs, d.rumination.windowMs, 60 * 1000, 6 * 60 * 60 * 1000),
      step: num(r.step, d.rumination.step, 0, 1),
      max: num(r.max, d.rumination.max, 0, 3)
    },
    webSearch: {
      enabled: !!(raw.webSearch && raw.webSearch.enabled === true),
      threshold: num(w.threshold, d.webSearch.threshold, 0, 100),
      cooldownMs: num(w.cooldownMs, d.webSearch.cooldownMs, 60 * 1000, 7 * 24 * 60 * 60 * 1000),
      maxPerDay: Math.trunc(num(w.maxPerDay, d.webSearch.maxPerDay, 0, 50)),
      maxWebTries: Math.trunc(num(w.maxWebTries, d.webSearch.maxWebTries, 1, 5)),
      snippetMaxChars: Math.trunc(num(w.snippetMaxChars, d.webSearch.snippetMaxChars, 8, 200))
    }
  };
}

// ── 纯函数：反刍 ──────────────────────────────────────────────────────────

/**
 * 从 emotion 记录的 history 算「每种情绪该慢多少」。
 *
 * 为什么要慢：真人被同一个人连着伤三次，不是「第三次也没那么痛」，而是「好了不了」。
 * 情绪系统原本的 damp（同类事件边际递减）解决的是「别越骂越怒」，正好相反。
 * 所以这里不改事件强度，只放大该情绪的**半衰期**：
 *   40 分钟内同类事件重复 n 次 → 倍率 1 + step*(n-1)，上限 1 + max。
 * 单次事件倍率恒为 1，等于不干预。
 *
 * @param {Array} history emotion 记录的 history（[{at,type,delta}]）
 * @param {number} now
 * @param {object} [opts] resolveMindConfig(cfg).rumination
 * @returns {Record<string, number>} 仅包含需要放慢的维度，如 { anger: 1.66 }
 */
export function computeRumination(history, now = Date.now(), opts = MIND_DEFAULTS.rumination) {
  const out = {};
  const win = Number(opts.windowMs) || MIND_DEFAULTS.rumination.windowMs;
  const step = Number(opts.step) || 0;
  const max = Number(opts.max) || 0;
  if (!Array.isArray(history) || !step) return out;
  const counts = {};
  for (const h of history) {
    if (!h || !h.delta || typeof h.delta !== 'object') continue;
    const at = Number(h.at);
    if (!Number.isFinite(at) || now - at > win || at > now + 60000) continue;
    for (const key of Object.keys(h.delta)) {
      // 只看「往同一个方向推」的重复：被夸和被骂都动 joy，但方向相反，不该算反刍。
      const sign = Math.sign(Number(h.delta[key]) || 0);
      if (!sign) continue;
      const slot = counts[key] || (counts[key] = {});
      const sk = sign > 0 ? 'up' : 'down';
      slot[sk] = (slot[sk] || 0) + 1;
    }
  }
  for (const [key, slot] of Object.entries(counts)) {
    const n = Math.max(Number(slot.up) || 0, Number(slot.down) || 0);
    if (n < 2) continue;
    out[key] = 1 + Math.min(max, step * (n - 1));
  }
  return out;
}

// ── 纯函数：好奇心信号 ────────────────────────────────────────────────────

/** 太常见的英文词不算「新东西」，否则每句 hi/ok 都在涨好奇。 */
const COMMON_LATIN = new Set([
  'ok', 'okay', 'hi', 'hello', 'hey', 'yes', 'no', 'good', 'nice', 'thanks', 'thx',
  'lol', 'hhh', 'haha', 'the', 'a', 'an', 'and', 'or', 'but', 'to', 'of', 'in', 'on',
  'qq', 'id', 'url', 'http', 'https', 'www', 'com', 'cn', 'png', 'jpg', 'webp'
]);

const QUOTE_RES = [
  /「([^」]{2,24})」/g,
  /“([^”]{2,24})”/g,
  /"([^"]{2,24})"/g,
  /《([^》]{2,24})》/g,
  /『([^』]{2,24})』/g
];

/**
 * 从一条入站文本里抽「可能让她好奇」的对象。
 *
 * 刻意只抽**高置信度**的：引号/书名号里的内容、连续的拉丁词。
 * 不用分词器硬切中文名词——切错比不切更糟（会在提示词里出现半截词）。
 *
 * @returns {{objects: string[], markers: string[]}} objects 是「新东西」，markers 是「她没听懂」的迹象
 */
export function detectCuriositySignals(text) {
  const s = String(text || '');
  const objects = [];
  const seen = new Set();
  const pushObj = (v) => {
    const t = String(v || '').trim();
    if (!t || t.length > 24) return;
    // 纯重复字符（"xxxxxx"、URL 里的长串）不是「新东西」，是噪音。
    // 自测里 24 个 x 一度被当成名词让好奇心乱涨，真实场景对应的是贴了条链接。
    if (/^(.)\1*$/.test(t)) return;
    const low = t.toLowerCase();
    if (COMMON_LATIN.has(low)) return;
    if (seen.has(low)) return;
    seen.add(low);
    objects.push(t);
  };
  for (const re of QUOTE_RES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) pushObj(m[1]);
  }
  const latin = s.match(/[A-Za-z][A-Za-z0-9._+#-]{1,23}/g) || [];
  for (const w of latin) pushObj(w);

  // 「不懂」的迹象：不是她主动不懂，而是对方说了「这个/那个 + 是什么」这类指代。
  const markers = [];
  if (/什么|啥|怎么|为啥|为什么|咋/.test(s)) markers.push('question');
  if (/没听说过|没见过|第一次听说|不懂|不太懂|什么意思/.test(s)) markers.push('unknown');
  return { objects, markers };
}

// ── 纯函数：答案回收 ──────────────────────────────────────────────────────

/**
 * 对方是不是在解释「X 是什么」？是就把那句解释抽出来。
 *
 * 刻意保守：只认「X + 就是/指的是/意思是/是一种/是 + 解释」这种直白句式。
 * 抽错的代价是「她以为自己懂了」，比不懂更糟（下次会拿错的答案去接话），
 * 所以宁可不认：认不出来就继续当未解之谜，下轮还能再问。
 *
 * @param {string} text 对方这条消息
 * @param {string} subject 未解之谜的主体词（如 "RSS"）
 * @param {object} [opts] { maxChars }
 * @returns {string} 抽到的解释；抽不到返回空串
 */
export function extractExplanation(text, subject, { maxChars = 60 } = {}) {
  const s = String(text || '').trim();
  const sub = String(subject || '').trim();
  if (!s || sub.length < 2) return '';
  // 整句是提问（"RSS 是啥？"）不是解释——这种最常见，必须先排掉。
  if (/[？?]\s*$/.test(s)) return '';
  const low = s.toLowerCase();
  const idx = low.indexOf(sub.toLowerCase());
  if (idx < 0) return '';
  // 只看主体词之后的一小段：解释总是跟在「X 是…」后面。
  const after = s.slice(idx + sub.length, idx + sub.length + maxChars + 16);
  const m = after.match(/^\s*(?:就是|指的是|意思是|全称是|全名是|是指|是一种|是一个|是|叫做|叫)\s*([\s\S]+)$/);
  if (!m) return '';
  let ans = m[1].split(/[。；;！!？?\n]/)[0].trim();
  if (!ans || ans.length < 2) return '';
  // 解释里不该有疑问词——有就说明还是在问，不是在答。
  if (/[？?]|吗$|呢$|什么|为啥|为什么|怎么/.test(ans)) return '';
  // 「不是…」「不知道」这类否定句不是解释。
  if (/^(?:不|没|别)/.test(ans)) return '';
  if (ans.length > maxChars) ans = ans.slice(0, maxChars) + '…';
  return ans;
}

// ── 纯函数：牵挂抽取 ──────────────────────────────────────────────────────

const TIME_WORDS = [
  { re: /明天早上|明早/, hours: [9, 0], dayOff: 1 },
  { re: /明天下午/, hours: [15, 0], dayOff: 1 },
  { re: /明天晚上|明晚/, hours: [21, 0], dayOff: 1 },
  { re: /明天/, hours: [20, 0], dayOff: 1 },
  { re: /后天/, hours: [20, 0], dayOff: 2 },
  { re: /今晚|今天晚上/, hours: [23, 0], dayOff: 0 },
  { re: /这周|本周|周末/, hours: [20, 0], dayOff: 0, endOfWeek: true },
  { re: /等会|待会|一会儿|马上|过会/, hours: null, plusMs: 2 * 60 * 60 * 1000 }
];

/**
 * 只有「他自己说要干的事」才值得挂念：光有时间词不够，得是第一人称打算。
 * 中间允许夹时间修饰（「我明天下午要面试」），否则「明天+下午」这种两段式时间
 * 会被「我(明天)要」的严格相邻匹配漏掉——这是自测抓到的第一个真缺陷。
 */
const INTENT_RE = /我[^，。！？!?]{0,6}?(?:要|得|准备|打算|需要|必须|该)/;

/** 完成信号：既用于「抽的时候已做完就不抽」，也用于「事后销牵挂」，同一条词表避免两处漂移。 */
export const DONE_RE = /弄完|做完|搞定|交了|写好|完成了|已经|弄好了/;

/**
 * 从一条消息里抽「悬着的事」。
 *
 * 抽不准的代价是每轮多一句废话，所以门槛设得很硬：
 *   · 必须有时间词 + 第一人称打算（「我今晚要交作业」）；
 *   · 句子 6~60 字（太短没信息，太长多半是转述别人的事）；
 *   · 已经完成的（弄完了/交了/好了）不抽。
 *
 * @returns {Array<{text:string, dueAt:number}>}
 */
export function extractConcerns(text, now = Date.now()) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw || raw.length < 6 || raw.length > 60) return [];
  if (!INTENT_RE.test(raw)) return [];
  if (DONE_RE.test(raw)) return [];
  const hit = TIME_WORDS.find((t) => t.re.test(raw));
  if (!hit) return [];
  let dueAt;
  if (hit.plusMs) {
    dueAt = now + hit.plusMs;
  } else {
    const d = new Date(now);
    let off = Number(hit.dayOff) || 0;
    if (hit.endOfWeek) off = Math.max(0, 7 - (d.getDay() || 7));
    d.setDate(d.getDate() + off);
    d.setHours(hit.hours[0], hit.hours[1], 0, 0);
    dueAt = d.getTime();
    // 已经过了（比如晚上十点说「今晚」）→ 顺延到明天同一时刻，别一存就到期。
    if (dueAt <= now + 5 * 60 * 1000) {
      d.setDate(d.getDate() + 1);
      dueAt = d.getTime();
    }
  }
  // 事由：去掉时间词和「我要/我明天要」这类引导语，留动词短语。
  // 只取第一个分句：整句塞进去会导致事后「作业交了」匹配不上
  // （覆盖率被后半句稀释，演示里正是因此没销掉牵挂）。
  let what = raw
    .replace(new RegExp(TIME_WORDS.map((t) => t.re.source).join('|'), 'g'), ' ')
    .replace(/我[^，。！？!?]{0,6}?(?:要|得|准备|打算|需要|必须|该)/g, ' ')
    .trim()
    .split(/[，,。；;！!？?]/)[0]
    .replace(/^[、\s]+|[、\s]+$/g, '')
    .trim();
  if (what.length > 12) what = what.slice(0, 12);
  if (!what) return [];
  return [{ text: what, dueAt }];
}
