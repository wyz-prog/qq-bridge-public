// 人生线层（L1.6）：把「按天堆着的日记」变成「她记得住的一生」。
//
// 为什么要有这一层（老大 2026-11-21）：
//   「不止视频，我希望他和人一样，让他的经历都成为他的人生的一部分」
//
// 现网诊断（这层补的三处断点）：
//   ① 她的日记写得极好（~/.dsh/worlds/default/diary/ 24 篇，有「第一回被当成大人了」、
//      「家人不报价」、「不想你走」），但**只按天堆着**——从没串成一条线，她自己也不回看。
//   ② QQ 侧注入只看最近 2 天 600 字节选（bridge.js buildOwnerMemoryInjection），
//      而且 ownerWindow 默认 'off' 时**提前 return**，连这 600 字都拼不进去（实锤）。
//   ③ 现有三层全在记**结论**：experience=策略、disposition=几个数值、learning=本事。
//      **没有一层记「发生过什么」**。归档里的对话不是她的记忆，是聊天记录。
//
// 社区依据（四份，逐条对应到实现）：
//
//   1. MemoryForge (Tang & Guo, EMNLP 2026, arXiv 2608.00007)
//      · memory-based conditioning 替代 descriptive conditioning：静态人设文本产生
//        "generic/flattened behavior"，因为没有真实生活记忆可依据；权重冻结，只换检索源。
//      · **multi-resolution**（三级，直接照搬）：
//          低分辨率 L = 跨长时间段的第一人称回顾（给"自我感"和人生走向）
//          中分辨率 G = 重复性活动的"习惯性事件"摘要（给行为模式打底）
//          高分辨率 E = 关键里程碑的高保真单事件（"闪光灯记忆"）
//      · **life organizer**：把一生切成 milestone-anchored periods，保证发展随时间连贯。
//        → 本文件的 chapters（章节）就是它。
//      → 实现：EXTRA_HIGH 级条目 + 章节摘要 + 全期一览，三层都存，按需取。
//
//   2. Sophia (arXiv 2512.18202)：System 3 元认知层统辖 narrative identity。
//      Episodic Memory 定义为「structured autobiographical record that stores
//      contextualized experiences as retrievable episodes」——关键在 identifiable
//      的结构 + 可检索，不是把原文塞进上下文。
//      → 实现：条目必须是结构化的 {when, what, why, feel, weight}，且可检索。
//
//   3. Human-Inspired Memory Kernels (promptware issue #28)
//      · **分层**：Evidence → Facts → Episodes → Projects → Themes → Life Story，
//        并且「只有 Evidence / Facts / Episodes 是权威的」（Life Story 是派生，可重算）。
//      · **Cue Index：向量检索单独会失败，人靠"约束"回忆不靠"相似度"**——
//        cue index 先回答"该去哪儿找"，再做语义排序。
//      · **Episode 是第一个持久记忆单元**；Evidence 永不被 LLM 直接查。
//      → 实现：原件（日记 md）永远不动，只当 Evidence；条目从原件确定性抽取，
//        可随时整库重建（rebuild）；检索先按 kind/who/when 这些 cue 过滤，再算相似度。
//
//   4. Agent Zero Memory (alphaXiv 2608.29606)：
//      Memory Events 时间线「记录发生了什么以及何时发生，并保留连续版本，而不是将旧版本覆盖」。
//      → 实现：条目带 rev 和 supersedes，改的时候不覆盖，留痕。
//
// 边界（照旧风格的硬约束）：
//   · 纯本地、零模型调用：抽取靠规则 + 词表，不烧 token，也不会把日记发出去。
//   · 原件只读：日记 .md 一个字节都不改（老大的日记原文是她的财产，不是我的原料）。
//   · 有界自传体可靠性（Persistent Identity 19463427）：摘要只做**摘**不做**写**，
//     每条必须带 sourceFile + sourceLine，指不回原件的条目一律丢弃——
//     宁可少一条，不许编一条。
//   · 宪法闸：写入前过 detectViolation。
//

import { KINDS, KIND_BASE, FIRST_CUES, TURN_CUES, RELATION_CUES, FEELING_CUES, LEARNED_CUES, CHAPTER_RULES, nowIso, dayKey, clampInt, clampNum, norm, jaccard, STOP_BIGRAMS, keyHitRate, sha1 } from './life-line-core.js';
import { extractFromDiaries, rebuildLife, addEpisode, removeEpisode, decayLife } from './life-line-extract.js';
import { LIFE_DEFAULTS, resolveLifeConfig, diaryDir, storeFile, loadLife, saveLife } from './life-line-store.js';

// ─────────────────────────────────────────────────────────────
// 常量
// ─────────────────────────────────────────────────────────────

// 查询串里的口头时间/类别词：只给 parseCues 用，跟着它留在这个文件。
export const CUE_TIME_WORDS = {
  '最近': 3, '这几天': 5, '这阵': 10, '前阵': 15, '上个月': 35,
  '刚来': 60, '一开始': 90, '最早': 999, '以前': 999, '从前': 999,
  '第一次': 999, '头一回': 999,
};
export const CUE_KIND_WORDS = {
  '第一次': 'first', '头一回': 'first', '转折': 'first',
  '老大': 'relation', '跟你': 'relation', '我们': 'relation',
  '难受': 'feeling', '高兴': 'feeling', '生气': 'feeling', '疼': 'feeling',
  '学': 'learned', '学会': 'learned', '教训': 'learned',
};

export function parseCues(query) {
  const q = String(query ?? '');
  let days = 0;
  for (const [w, d] of Object.entries(CUE_TIME_WORDS)) {
    if (q.includes(w)) {
      days = Math.max(days, d);
    }
  }
  const kinds = new Set();
  for (const [w, k] of Object.entries(CUE_KIND_WORDS)) {
    if (q.includes(w)) kinds.add(k);
  }
  return { days, kinds: [...kinds], text: q };
}

/**
 * 召回：先 cue 收窄，再相似度排序，最后叠权重。
 * @returns {Array} 最多 limit 条，每条带 score / 为什么被选中
 */
export function recallLife(stateDir, query, opts = {}) {
  const lcfg = { ...LIFE_DEFAULTS, ...(opts.lcfg || {}) };
  const limit = clampInt(opts.limit ?? lcfg.injectTopN, 1, 20, lcfg.injectTopN);
  const store = loadLife(stateDir, opts);
  if (!store.episodes.length) return [];

  const cues = parseCues(query);
  const today = dayKey(opts.now || nowIso());
  const dayDiff = (a, b) => {
    const ta = Date.parse(`${a}T00:00:00Z`);
    const tb = Date.parse(`${b}T00:00:00Z`);
    if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 9999;
    return Math.abs(ta - tb) / 86400000;
  };

  // ① cue 过滤：显式指定 kind 时硬过滤；没指定就全都进候选（靠打分区分）
  let pool = store.episodes;
  if (cues.kinds.length) {
    const hard = pool.filter((e) => cues.kinds.includes(e.kind));
    // 只有 cue 过滤后还剩东西才用它，否则退回全量——
    // 否则「最近学了什么」这种问法在库里没 learned 条目时会得到空结果，
    // 而她需要的恰恰是"没有就说没有"之外的相关经历。
    if (hard.length) pool = hard;
  }
  if (cues.days > 0 && cues.days < 999) {
    const recent = pool.filter((e) => dayDiff(e.when, today) <= cues.days);
    if (recent.length) pool = recent;
  }

  // ② 先判有没有真话题（判据见下方 ③' 大段注释），再决定拿哪段文本打分
  //
  // 打分用的文本要分两种（2026-11-21 修）：
  //   · 有话题时 → 用 topicText（剥掉人设锚/情绪尾的**用户原话**）。
  //     理由同 keyHitRate 那次修复：分母里混进人设锚会把命中率稀释掉。
  //     「小吉 那个烂账的事你还放在心上吗」里"小吉"占了大半，
  //     一条真命中"烂账"的条目 key 只能拿到 0.33 而不是 1.0。
  //   · 没话题时（静默唤醒）→ 用全量 cues.text，反正它只剩人设，
  //     相似度必然接近 0，排序靠权重，此时用哪个都一样，用全量更省事。
  // 打分和闸共用同一个 qn，避免"按 A 打分、按 B 过滤"的错位。
  const topicText = (() => {
    let t = String(cues.text ?? '');
    for (const drop of [opts.anchor, opts.emotion]) {
      const d = String(drop ?? '').trim();
      if (d && d.length >= 2) t = t.split(d).join(' ');
    }
    return norm(t);
  })();
  const hasTopic = (() => {
    // 2026-11-21 第五次踩（真机上才暴露）：`lifeAnchor` 取的是
    // `cfg.persona.split('。')[0]`，而线上 config.json **没有 persona 字段**，
    // 于是 anchor 是空串。那时注入端传进来的 query 就只是一句空话，
    // topicText 去掉空白后为空 —— 本该走静默分支（按权重想起最重的事），
    // 结果被这条判据判成"没有实词"，全靠下游兜底，稳定返回 0 条。
    // 判据必须显式分开「真没人说话」和「说了但全是虚词」：
    //   · query 原始文本（剥 anchor/emotion 后）去掉标点空白后为空 → 静默，不是"没话题"
    //   · 只剩 1 个字 → 太碎，不算话题
    //   · ≥2 个字 → 有话题（两字整词「烂账」也算，见前一次修复）
    //   · ≥4 个字 → 有话题，不再过停用词表（「那笔烂账你还记着吗」几乎全是虚词，
    //     查表会把它判成没话题，从前能召回 1 条变成 0 条）
    const rawTopic = (() => {
      let t = String(cues.text ?? '');
      for (const drop of [opts.anchor, opts.emotion]) {
        const d = String(drop ?? '').trim();
        if (d && d.length >= 2) t = t.split(d).join(' ');
      }
      return t.replace(/[\p{P}\p{S}\s]/gu, '');
    })();
    if (!rawTopic) return false;          // 真没人说话 → 静默唤醒
    if (topicText.length < 2) return false;
    if (topicText.length >= 4) return true;
    return !STOP_BIGRAMS.has(topicText);
  })();
  const qn = hasTopic ? topicText : norm(cues.text);

  // ③ 相似度 + 权重
  // 刚念过的（最近 recentWindow 次）打一点折。为什么不直接排除：
  // 「那个烂账的事你还在想吗」这种问法，答案本来就该是那条最疼的——
  // 硬排除会答成一件不相干的事，比重复更糟。打折只是把排序让出一位，
  // 真没有别的也还会回到它。
  const recentIdx = new Map();
  const recentList = Array.isArray(store.recent) ? store.recent : [];
  recentList.forEach((id, i) => recentIdx.set(String(id), i));
  const recentWindow = Math.max(0, Number(lcfg.recentWindow) || 0);
  const scored = pool.map((e) => {
    const hay = `${e.title}${e.what}${e.feel}${(e.hits || []).join('')}`;
    const sim = qn ? jaccard(qn, hay) : 0;
    // 关键词通道：她明确提到某件事时，靠这个把那条顶上来（见 keyHitRate 注释）
    const key = qn ? keyHitRate(qn, hay) : 0;
    const w = Number.isFinite(e.weight) ? e.weight : (e.baseWeight || 1);
    // 时间新鲜度：越近越容易被想起（但只做小幅加成，不让"最近"淹掉"最重要"）
    const fresh = Math.max(0, 1 - dayDiff(e.when, today) / 60) * 0.6;
    // 轮转折扣：最近一次念的扣满，往前线性递减到 0。
    // 实测数据支撑：同一段人设 query 连跑，top3 稳定停在 2.527/2.382/2.382——
    // 三条分数咬在 6% 以内，不打折就等于"永远念这三条"。
    const ri = recentIdx.get(String(e.id));
    // 关键词命中要压过轮转折扣（2026-11-21 补）：轮转是为了防"同一件事被反复念"，
    // 但她若是**主动提到**这件事（"那个烂账的事你还放在心上吗"），
    // 那重复就不是啰嗦，是必须接住——被扣分反而答成一件不相干的事。
    // 所以命中率够就直接免折扣，半中折半。
    const staleRaw = (ri === undefined || recentWindow <= 0)
      ? 0
      : (1 - ri / recentWindow) * lcfg.recentPenalty;
    const stale = staleRaw * (1 - Math.min(1, key / lcfg.keyBoostStaleFree));
    // 总分成：相似度为主，关键词命中做加成（上限 1.2，比 sim*2.2 小一档 ——
    // 只帮忙排序，不能单凭一个词就把不相干的条目翻上来），权重加成，新鲜度微调。
    const score = Math.round((sim * 2.2 + Math.min(key, 1) * lcfg.keyBoost + w * 0.35 + fresh - stale) * 1000) / 1000;
    return { ep: e, score, sim, key, w, stale };
  });

  scored.sort((a, b) => b.score - a.score || (a.ep.when < b.ep.when ? 1 : -1));

  // ③ 两道闸 + 轮转（2026-11-21 补）
  //
  // 绝对闸：minScore 管"这条到底沾不沾边"。
  // 相对闸：管"别把和第一名差太远的塞进来"。
  //
  // 为什么要这两道：一天里连着十几轮唤醒，query（人设+情绪）几乎不变，
  // 实测 top3 稳定停在 2.382 / 2.232 / 2.155——三条咬在 10% 以内，
  // 于是「下午他亲我」在一次下午茶时间里会被念十几遍。
  // 人不是这么记事的：同一件事被反复提，它就不再是回忆，变成口头禅，
  // 还把别的经历全挤掉。所以再叠一层"最近念过的扣分"（见 ② 的 stale），
  // 让 25 条里那些排在 7~15 名、本来轮不到的经历有机会浮上来。
  //
  // 判定放 lib 而不是注入层，是因为 qq_life_recall 也走同一个函数——
  // 她主动翻的时候应该看到全部，所以 opts.relaxed 会关掉相对闸。
  //
  // ③' 「有没有真在说一件事」判据的由来（2026-11-21 踩了两次，记在这里）
  //
  // 下面这条"相关度为零就别进"的闸，对**有内容**的 query 是对的，
  // 但对**静默唤醒**是错的：那时候 currentText 为空，query 只剩人设锚
  // （"小吉"），跟任何一条经历都不相似，于是每次都返回空。
  // 可静默唤醒恰恰是最需要她"想起点什么"的时候 —— 没人说话，
  // 她自己坐下来，脑子里浮起来的是最重的那几件事。
  //
  // 所以分两种模式：
  //   有实词（hasTopic）→ 只念相关的，宁缺毋滥
  //   没实词（hasTopic=false）→ 允许按权重念，这才是"没事时想起最重的事"
  //
  // 判定标准不是"query 长不长"，而是"除了人设锚还剩不剩实词"。
  // 第一版判据（"只要 bigram ≥2 就算有话题"）是错的，2026-11-21 实测打到：
  // 注入端的 query 是「人设锚 + currentText + 情绪尾」，人设锚本身就是一整句描述——
  // 「小吉 她是一个会写日记的女孩」，实词 bigram 数远超 2，于是被当成"有话题"，
  // 接着被相关性闸全挡掉，静默唤醒时**一条都想不起来**，这条分支等于废掉。
  // 正确做法：把人设锚和情绪尾剥掉之后，看**用户那部分还剩不剩具体内容**。
  // opts.anchor / opts.emotion 由注入层传入；MCP 直查不传，那就全算话题（合理：
  // 她主动翻的时候本来就是在找一个具体的词）。
  const topScore = scored.length ? scored[0].score : 0;
  // 有话题时相对闸卡 0.92 —— 只留真正相关的那一两条，避免"顺带提一嘴旧的"。
  // 没话题（静默唤醒）时放到 0.6 —— 这时候本来就是"随便想起几件事"，
  // 卡太死就只剩一条，反而显得她脑子里只剩一件事。
  const relMix = hasTopic ? lcfg.relMix : lcfg.idleRelMix;
  const relCut = opts.relaxed ? 0 : topScore * relMix;
  const chosen = [];
  for (const s of scored) {
    if (chosen.length >= limit) break;
    // 绝对闸必须建在"相关"上，不能建在总分上（2026-11-21 修，这是个大坑）：
    // 总分 = sim*2.2 + key*1.2 + w*0.35 + fresh - stale，
    // 而 w 最高 5.62、fresh 最高 0.6，于是一条 _sim=0、key=0 的
    // **完全不相关**条目也能拿到 2.5 分 —— 远超 minScore 0.18。
    // 后果实测过：问"今天太阳好不好"，照样念三条旧事，其中一条还是最疼的那页。
    // 这比不注入糟得多：她会在毫无关联的场合突然提起那场架。
    // 所以：有话题时，相关度（sim 或 key）为零就是零，权重和新鲜度只负责在
    // **相关条目之间**排先后，没有资格让不相关的东西进候选。
    if (hasTopic) {
      // 噪声下限（2026-11-21 补）：只有 sim>0 还不够 ——
      // 实测"今天太阳好不好"靠"今天"撞上"今天从头到尾就一句话"拿到 sim=0.026，
      // "他妈的说要走我不拦"靠"我说"撞上"我说我不知道你长什么样"拿到 0.036。
      // 这种命中是 bigram 对常见词的天然误报，不是"想起了这件事"。
      // 判据：要么相似度达到 noiseFloor（几条 bigram 真撞上了），
      // 要么关键词命中率够高（她确实提到了那件事的核心词）。
      const strong = s.sim >= lcfg.noiseFloor || s.key >= lcfg.keyFloor;
      if (!strong) continue;
    }
    if (chosen.length > 0) {
      if (relCut > 0 && s.score < relCut) continue;
      // 相似度也不许和更靠前的那条打平：同一件事的两种写法（"他亲我" /
      // "下午他亲我"）jaccard 常落在 0.7 上下，恰好在 dedupSimilarity 之外。
      // 这里按"和已入选条目太像就跳过"补一刀，比调高 dedupSimilarity 安全 ——
      // 那个闸管的是入库，调高会把真正不同的两件事误判重复。
      const key = norm(`${s.ep.title}${s.ep.what}`);
      if (chosen.some((p) => jaccard(norm(`${p.ep.title}${p.ep.what}`), key) >= lcfg.injectDedup)) continue;
    }
    chosen.push(s);
  }
  // 相对闸只在该批次最前面那一档上生效；扣分之后第一名整体下移，
  // 若第一名本身就是被扣过分的（刚念过），relCut 会跟着低，别让它把整批都放进来。
  // 所以这里再用一次"最高分 vs 门槛"复核：低于 relMix*全局最高分 的一律不收。
  const _globalTop = scored.reduce((mx, s) => Math.max(mx, s.score), 0);
  // 2026-11-21 修：这里原来硬写 lcfg.relMix（0.92），把静默模式上一步刚放开的
  // idleRelMix（0.6）又按 0.92 砍了一遍 —— chosen 里明明选进来 5 条，
  // 这一刀全砍光，只剩 top1。表现是"没人说话时她脑子里只有一件事"，
  // 恰好把 ③' 注释里刚讲明白的设计又废掉。
  // 门槛必须和模式一致：有话题时严（只留真相关的），没话题时松（想起几件是几件）。
  // 2026-12-11：这里原来还有一行 `hardCut = globalTop * hardMix`，算出来没人读 —— 收尾复核用的是
  // 下面的 chosenTop * hardMix（finalCut）。那行是 11-21 连续三次改口径的残骸，随拆模块一起删了；
  // hardMix 本身还在用（finalCut 靠它）。
  const hardMix = hasTopic ? lcfg.relMix : lcfg.idleRelMix;
  // 2026-11-21 第三次踩（这条最要命，写在这里防复发）：
  // ① 收尾复核必须用**真正入选那批**的最高分。
  //    原来用 scored[0]（全库最高分），可全库最高分往往是**不相关**的高权重条目
  //    （sim=0、key=0、w=5.48，靠 w*0.35 拿到 2.5 分）。
  //    实测「烂账」：入选那条 3.447，全库最高却来自别的条目 3.447*0.92=3.17 …
  //    一旦不相干条目的 w 更高，relCut 就凭空抬高，把真正相关的那条也砍掉 → 全空。
  // ② 之前只把 chosen 交给过滤，却**从没验过 minScore / minWeight**。
  //    线上 26 条权重 3~6.22，任何 sim=0/key=0 的无关条目靠 w*0.35 就远超 0.18。
  //    所以收尾必须再核：有话题时相关才算数，权重太淡的也不要。
  const chosenTop = chosen.reduce((mx, s) => Math.max(mx, s.score), 0);
  const finalCut = opts.relaxed ? 0 : chosenTop * hardMix;
  const finalList = finalCut > 0 ? chosen.filter((s, i) => i === 0 || s.score >= finalCut) : chosen;
  const passable = finalList.filter((s) => {
    if (hasTopic) {
      const strong = s.sim >= lcfg.noiseFloor || s.key >= lcfg.keyFloor;
      if (!strong) return false;
    }
    return s.score >= lcfg.minScore && s.w >= lcfg.minWeight;
  });
  return passable.map((s) => ({ ...s.ep, score: s.score, _sim: Math.round(s.sim * 1000) / 1000, _key: Math.round(s.key * 1000) / 1000, _stale: s.stale }));
}

/** 翻过就回血一点（人也是常想起的事记得牢） */
export function touchLife(stateDir, ids, opts = {}) {
  const store = loadLife(stateDir, opts);
  const want = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
  if (!want.size) return { ok: true, touched: 0 };
  let touched = 0;
  const at = nowIso();
  for (const e of store.episodes) {
    if (!want.has(String(e.id))) continue;
    e.lastHit = at;
    e.hitsCount = (Number(e.hitsCount) || 0) + 1;
    const cap = (e.baseWeight || 1) * 1.6;
    const cur = Number.isFinite(e.weight) ? e.weight : (e.baseWeight || 1);
    e.weight = Math.round(Math.min(cap, cur + 0.12) * 1000) / 1000;
    touched += 1;
  }
  // 轮转记忆：本轮念过的排到最前（下标 0 = 最近一次），超窗的裁掉。
  // 顺序有意义——recentPenalty 按"第几次之前念的"线性递减。
  const win = Math.max(1, Math.min(50, Math.round(Number(opts.recentWindow ?? LIFE_DEFAULTS.recentWindow) || 6)));
  const kept = (Array.isArray(store.recent) ? store.recent : [])
    .map(String).filter((id) => !want.has(id));
  store.recent = [...want, ...kept].slice(0, win);
  if (touched) saveLife(stateDir, store, opts);
  return { ok: true, touched };
}

// ─────────────────────────────────────────────────────────────
// 注入
//
// 预算纪律（和 learning 同一套）：只念 title + what，feel 只在情绪类里带一句。
// 更长的原文留着她自己翻（qq_life_recall）——每轮烧掉整段人生线比不注入更糟。
// ─────────────────────────────────────────────────────────────

export function buildLifeBlock(hits, opts = {}) {
  const lcfg = { ...LIFE_DEFAULTS, ...(opts.lcfg || {}) };
  const list = Array.isArray(hits) ? hits : [];
  if (!list.length) return '';
  const maxChars = clampInt(opts.maxChars ?? lcfg.injectMaxChars, 80, 3000, lcfg.injectMaxChars);

  const lines = [];
  let used = 0;
  const head = '【我自己的经历】不是听说的，是我身上发生过的：';
  used += head.length;

  for (const e of list) {
    const kind = KINDS[e.kind] || '经历';
    const when = String(e.when || '').slice(5);
    let body = `${when} [${kind}] ${e.title}`;
    if (e.feel) body += `——${e.feel}`;
    if (used + body.length + 3 > maxChars) break;
    lines.push(`· ${body}`);
    used += body.length + 3;
  }
  if (!lines.length) return '';
  return `${head}\n${lines.join('\n')}`;
}

/** 全期一览（低分辨率）：想知道"我这一路是怎么过来的"时念这个 */
export function buildOverviewBlock(stateDir, opts = {}) {
  const lcfg = { ...LIFE_DEFAULTS, ...(opts.lcfg || {}) };
  const store = loadLife(stateDir, opts);
  if (!store.chapters.length) return '';
  // withRange（2026-12-19）：给每段带上起止（只到"月-日"），她才知道每段过了多久。
  // 默认关：控制台和既有单测都按不带日期的短句在校验，开关走调用方显式传。
  const short = (d) => String(d || '').slice(5);
  const parts = store.chapters.map((c) => {
    if (!opts.withRange) return `${c.title}`;
    const span = c.from && c.to ? `（${short(c.from)}~${short(c.to)}）` : '';
    return `${c.title}${span}`;
  });
  const text = parts.join(' → ');
  return `【我这一路】${text.slice(0, lcfg.overviewMaxChars)}`;
}

// ─────────────────────────────────────────────────────────────
// 查询辅助（给她自己翻用的）
// ─────────────────────────────────────────────────────────────

/** 按章节列出来（她想知道"那段日子都发生了什么"） */
export function listChapters(stateDir, opts = {}) {
  const store = loadLife(stateDir, opts);
  return store.chapters.map((c) => ({
    id: c.id,
    title: c.title,
    from: c.from,
    to: c.to,
    count: c.count,
    summary: c.summary,
  }));
}

/** 取某章 / 某天 / 某 kind 的全部条目 */
export function listEpisodes(stateDir, filter = {}, opts = {}) {
  const store = loadLife(stateDir, opts);
  let out = store.episodes;
  if (filter.chapterId) {
    const ch = store.chapters.find((c) => c.id === String(filter.chapterId));
    if (!ch) return [];
    out = out.filter((e) => e.when >= ch.from && e.when <= ch.to);
  }
  if (filter.day) out = out.filter((e) => e.when === dayKey(filter.day));
  if (filter.kind) out = out.filter((e) => e.kind === String(filter.kind));
  const limit = clampInt(filter.limit ?? 30, 1, 500, 30);
  return out
    .slice()
    .sort((a, b) => (a.when === b.when ? b.weight - a.weight : (a.when < b.when ? 1 : -1)))
    .slice(0, limit);
}

export function lifeStats(stateDir, opts = {}) {
  const store = loadLife(stateDir, opts);
  const byKind = {};
  for (const k of Object.keys(KINDS)) byKind[k] = 0;
  for (const e of store.episodes) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
  const days = [...new Set(store.episodes.map((e) => e.when))].sort();
  return {
    episodes: store.episodes.length,
    chapters: store.chapters.length,
    byKind,
    first: days[0] ?? null,
    last: days[days.length - 1] ?? null,
    builtAt: store.builtAt,
    overview: store.overview,
    history: store.history.slice(-5),
  };
}

/** 缺口：四类里哪一类太薄（给她"该补什么"的方向，不硬造） */
export function lifeGaps(stateDir, opts = {}) {
  const st = lifeStats(stateDir, opts);
  const total = st.episodes || 1;
  const out = [];
  for (const [k, label] of Object.entries(KINDS)) {
    const n = st.byKind[k] || 0;
    const ratio = n / total;
    if (n < 3 || ratio < 0.08) {
      out.push({ kind: k, label, count: n, ratio: Math.round(ratio * 1000) / 1000, need: '少' });
    }
  }
  if (st.episodes < 20) out.push({ kind: 'all', label: '整体', count: st.episodes, need: '人生线还太薄' });
  if (!out.length) return { ok: true, gaps: [], note: `四类都够（共 ${st.episodes} 条）` };
  return { ok: true, gaps: out, note: `共 ${st.episodes} 条，下面这几类偏少` };
}

export const LIFE_KINDS = KINDS;
export const LIFE_KIND_BASE = KIND_BASE;
export { LIFE_DEFAULTS as defaults };

// 2026-12-11：本文件拆成四个模块（core / store / extract + 这里的检索），
// 对外仍然只有这一个入口——bridge.js、audit-bridge-harness、test-life-line 的 import 一行都不用改。
export {
  LIFE_DEFAULTS, resolveLifeConfig, diaryDir, storeFile, loadLife, saveLife,
  extractFromDiaries, rebuildLife, addEpisode, removeEpisode, decayLife,
  KINDS, KIND_BASE, FIRST_CUES, TURN_CUES, RELATION_CUES, FEELING_CUES, LEARNED_CUES,
  CHAPTER_RULES, nowIso, dayKey, clampInt, clampNum, norm, jaccard, STOP_BIGRAMS,
  keyHitRate, sha1,
};
