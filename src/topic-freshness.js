// 话题新鲜度引擎（2026-12-11）
// 背景：复读已经用三层堵过——同图去重（画面指纹）、文本判重（bigram）、采样惩罚（frequency/presence）。
// 但老三样都在「不让她说同一个说法」，属于减法。真正让对话卡死的是**没有新东西可说**：
// 她的可用素材就那几段（今天的图、上一轮的话题、几个口头禅），减完只剩更少的同一套。
//
// 这一层做加法，且只加「方向」不加「内容」：
// - 不生成话术，避免把她的语气写死（那是人设该管的）；
// - 只给一个角度：今天的小事 / 追问细节 / 二选一 / 此刻场景 ……
// - 角度按 LRU 轮换 + 冷却，同一角度 45 分钟内不重复，最近三次里不重样；
// - 注入频率有节流（默认 20 分钟一次），不会每条消息都塞 coaching，不然她会像照着稿子念。
//
// 成本：每次注入 ~70 字（≈50 token），20 分钟一次，可忽略；不调用任何模型。
import fs from 'node:fs';

// 角度池：写成「做什么」，不写成「说什么」。
export const DEFAULT_ANGLES = [
  { id: 'day-snippet', tag: '日常', tip: '说一件今天真发生的小事，具体到一个细节（吃到什么、看到谁、哪句话让你笑了）' },
  { id: 'ask-detail', tag: '追问', tip: '抓对方那句话里最具体的一个点追问下去（几点、在哪、当时什么感觉），别泛泛地关心' },
  { id: 'plan', tag: '计划', tip: '说一件你这两天打算做的事，顺口问对方的安排' },
  { id: 'small-grudge', tag: '吐槽', tip: '吐槽一件很小的具体麻烦（排队、外卖、找不到东西），别升华成大道理' },
  { id: 'either-or', tag: '二选一', tip: '抛一个二选一让对方选（吃什么、先睡还是先聊），别问开放题' },
  { id: 'memory', tag: '回忆', tip: '提一件你们俩之前真发生过的小事，只讲细节不讲结论' },
  { id: 'worry', tag: '关心', tip: '关心对方身上一个具体的东西（手、胃、那趟车、明天几点起），别说「注意身体」' },
  { id: 'thought', tag: '念头', tip: '说一个刚刚冒出来的小念头或联想，说完停住，等对方接' },
  { id: 'here-now', tag: '此刻', tip: '说你此刻眼前的场景（屋里什么声音、屏幕上什么颜色），拿它当开场' }
];

const DEFAULT_COOLDOWN_MS = 45 * 60 * 1000;
const DEFAULT_GAP_MS = 20 * 60 * 1000;
const MAX_RECENT_PICKS = 3;

function bigrams(text) {
  const s = String(text || '').replace(/[\s\p{P}\p{S}]/gu, '');
  const out = new Set();
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function readLedger(ledgerPath) {
  try {
    const j = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    return {
      uses: j && typeof j.uses === 'object' && j.uses ? j.uses : {},
      recentPicks: Array.isArray(j?.recentPicks) ? j.recentPicks.slice(-MAX_RECENT_PICKS) : [],
      lastPickAt: Number(j?.lastPickAt) || 0
    };
  } catch {
    return { uses: {}, recentPicks: [], lastPickAt: 0 };
  }
}

function writeLedger(ledgerPath, ledger) {
  try {
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf8');
  } catch { /* 记账失败不影响生成 */ }
}

// 她的近况里反复出现在讲哪些角度：用来给「已经聊腻」的方向降权。
// 只做弱信号：某角度 tip 的关键词在她最近发言里出现得越多，越往后排。
const ANGLE_KEYWORDS = {
  'day-snippet': ['吃', '看到', '今天', '刚才'],
  'ask-detail': ['几点', '在哪', '怎么', '为什么', '是不是'],
  plan: ['明天', '打算', '准备', '计划'],
  'small-grudge': ['烦', '累', '排队', '外卖', '讨厌'],
  'either-or': ['还是', '要不要', '选'],
  memory: ['记得', '上次', '以前', '那时候'],
  worry: ['注意', '别熬', '早点睡', '身体'],
  thought: ['突然想', '感觉', '好像'],
  'here-now': ['这边', '屋里', '窗外', '现在']
};

function keywordLoad(angle, recentTexts) {
  const kws = ANGLE_KEYWORDS[angle.id] || [];
  if (!kws.length || !recentTexts.length) return 0;
  const joined = recentTexts.join('\n');
  let hits = 0;
  for (const k of kws) if (joined.includes(k)) hits += 1;
  return hits / kws.length;
}

// 她最近是不是已经在连着问问题：是的话别再推追问/二选一，不然像审问。
function askedLately(recentTexts) {
  return recentTexts.slice(-3).filter((t) => /[？?]|吗$|呢$/.test(String(t))).length >= 2;
}

export function listAngles(angles = DEFAULT_ANGLES) {
  return angles.map((a) => ({ ...a }));
}

// 选一个角度：冷却没到的、最近三次用过的、和近况太贴的，全部靠后。
// 返回 { angle, text } 或 null（该静默时就静默）。
export function pickFreshAngle({
  recentTexts = [],
  incoming = '',
  ledgerPath = '',
  now = Date.now(),
  gapMs = DEFAULT_GAP_MS,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  angles = DEFAULT_ANGLES,
  force = false
} = {}) {
  const ledger = ledgerPath ? readLedger(ledgerPath) : { uses: {}, recentPicks: [], lastPickAt: 0 };
  if (!force && ledger.lastPickAt && now - ledger.lastPickAt < gapMs) return null;

  const texts = recentTexts.map((t) => String(t || '')).filter(Boolean);
  const incomingGrams = bigrams(incoming);
  const noQuestion = askedLately(texts);

  const scored = angles
    .filter((a) => {
      if (noQuestion && (a.id === 'ask-detail' || a.id === 'either-or')) return false;
      return true;
    })
    .map((a) => {
      const lastUsed = Number(ledger.uses[a.id]) || 0;
      const cooling = lastUsed && now - lastUsed < cooldownMs;
      const inRecent = ledger.recentPicks.includes(a.id);
      // 和对方刚发来的那句有没有关系：完全无关的角度更能把话题带走，但也不能每句都硬拐。
      const related = jaccard(bigrams(a.tip), incomingGrams) > 0.25;
      let score = 0;
      if (cooling) score -= 1000;
      if (inRecent) score -= 100;
      score -= keywordLoad(a, texts) * 40;
      if (related) score += 5;
      // LRU：越久没用越优先
      score += Math.min(20, (now - lastUsed) / (60 * 60 * 1000));
      return { angle: a, score };
    })
    .sort((x, y) => y.score - x.score);

  const best = scored[0];
  if (!best || best.score <= -900) return null;

  const nextLedger = {
    uses: { ...ledger.uses, [best.angle.id]: now },
    recentPicks: [...ledger.recentPicks, best.angle.id].slice(-MAX_RECENT_PICKS),
    lastPickAt: now
  };
  if (ledgerPath) writeLedger(ledgerPath, nextLedger);

  return {
    angle: best.angle,
    text: `【想换个角度】${best.angle.tip}。（照自己的语气说，别解释为什么要换）`
  };
}

// 生活线素材（2026-12-11 第二步）：不再让她「随便说件小事」——那最容易说出空话。
// 她自己的 life-line 里就有 40+ 条真实旧事（what/when/weight），挑一条最近没被提过的，
// 比任何泛泛的「说点日常」都自然：有细节、有时间、是她自己说过的。
export function pickLifeSeed({
  stateDir = '',
  recentTexts = [],
  minWeight = 2,
  maxAgeDays = 180,
  loadLife = null
} = {}) {
  if (!stateDir || typeof loadLife !== 'function') return null;
  let episodes = [];
  try {
    const store = loadLife(stateDir, {});
    episodes = Array.isArray(store?.episodes) ? store.episodes : [];
  } catch {
    return null;
  }
  if (!episodes.length) return null;

  const recent = new Set();
  for (const t of recentTexts) for (const g of bigrams(t)) recent.add(g);
  const nowMs = Date.now();
  const candidates = [];
  for (const ep of episodes) {
    const what = String(ep?.what || '').trim();
    if (what.length < 8) continue;
    if ((Number(ep?.weight) || 0) < minWeight) continue;
    const when = ep?.when ? Date.parse(`${ep.when}T00:00:00Z`) : NaN;
    if (Number.isFinite(when) && nowMs - when > maxAgeDays * 24 * 3600 * 1000) continue;
    const lastHit = ep?.lastHit ? Date.parse(ep.lastHit) : NaN;
    const fresh = !Number.isFinite(lastHit) || nowMs - lastHit > 3 * 24 * 3600 * 1000;
    if (!fresh) continue;
    // 她最近自己说过什么：比重叠高的那条就别再挑（等于又让她复述一遍）
    const grams = bigrams(what);
    let overlap = 0;
    for (const g of grams) if (recent.has(g)) overlap += 1;
    const ratio = grams.size ? overlap / grams.size : 0;
    if (ratio > 0.35) continue;
    candidates.push({ ep, what, when, ratio, weight: Number(ep.weight) || 0 });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => (b.weight - a.weight) || (a.ratio - b.ratio));
  const pick = candidates[Math.floor(Math.random() * Math.min(3, candidates.length))];
  const day = pick.when ? String(pick.ep.when) : '';
  return {
    id: pick.ep.id,
    what: pick.what,
    when: day,
    text: `【想起来了】你自己以前真有这么一回事${day ? `（${day}）` : ''}：${pick.what.slice(0, 60)}。想说就用自己的话提一句，别整段复述，也别假装是今天刚发生的。`
  };
}

// 埋点用：只读账本，不写。
export function readTopicLedger(ledgerPath) {
  return readLedger(ledgerPath);
}