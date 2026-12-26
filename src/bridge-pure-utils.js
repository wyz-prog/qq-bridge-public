// bridge 纯函数工具集（一/三）：从 src/bridge.js 的 main() 里整段搬出（2026-12-15 第一刀）。
//
// 入选判据（脚本 D:/agent-data/scan-clean-slices.mjs）：函数-状态二部图里自成一片、
// 调用闭包 = 自身、对外部名字依赖数 = 0。共 66 个函数 / 540 行，
// 因 module-gate R2（≤800 行）和 arch-gate 上帝文件线（D≥40 且 L≥400）拆成三份。
// 搬动纪律：只放纯函数 —— 不碰 cfg、不碰 fs/网络、不读 state。发现需要就是误判，退回去。

  export function buildDiaryAuditPrompt(day, diaryText, material) {
    // 2026-12-06：按「拆掉事后语义栏杆」原则，审计不再做归属核验——
    // 归属已在写入时由 checkDiaryQuotes 把关，写反的文本根本存不下来（错误不发生）。
    // 这里只查视角串位和事实，不碰模型语义行为。
    return [
      `【睡前·替她核对今天这页日记】（这是你自己的活，不是对方发来的消息）`,
      ``,
      `这一页是同一个你今晚写的，下面是桥接从当天聊天日档里摘的实况。现在换个身份：只认证据，挑毛病。`,
      ``,
      `只查两类，别的别管（归属由写时核验把关，写反的那页根本存不下来，不用你再查）：`,
      `1. 视角串位：日记只有一本，最容易把群里发生的事写成私聊的、把 QQ 里的事写成在家发生的。发现就点出来。`,
      `2. 事实对不上：人名、时间、数字，跟实况冲突。`,
      ``,
      `有错就用 qq_diary_append 追加一段（不改原文、不整篇覆盖），最多三行，每行：`,
      `- 更正：<对的说法>（原写：<错的说法>）`,
      `没发现错就只回一句「核对过，没问题」，什么都不要写。`,
      ``,
      `**这一轮不要发 QQ 消息**：不要调 qq_say / tell_him，不用标记已读，不改唤醒设置。`,
      ``,
      `【今晚这页日记原文】`,
      diaryText,
      ``,
      material
        ? `【当天实况·桥接从日档摘的】\n${material}`
        : `【当天实况】桥接这边没落下日档，无法核对——那就只查第 2 类（视角串位），查不到就回「没有日档，未核对」。`,
    ].join('\n');
  }

  // ── 促销排除项的形势感知判定（2026-12-04 老大「根修，调配要跟得上形势」）────────
  // 背景：11-29 写的 excludeTiers 是静态名单，果办今晚到期/搭子12-06到期/qoder下架/
  // teleagent隔离——形势全变了，名单却还把促销候选挡回 internal 链，私聊被迫走 flash 病句。
  // 根修：排除项带失效条件，形势变了自动解除，不靠人记着删名单。
  // 纯函数，可单测（harness 暴露）；只判「这一档该不该被排除」，不碰链结构。
  //   exclusions  : promotionPolicyCfg().excludeTiers —— 字符串或 { tier, until, sticky }
  //   tier        : "provider/model"
  //   ctx.usableChainTiers : 当前链可用（健康、有窗口、会调工具）档数
  //   ctx.isPromoCandidate : 该档是不是本轮促销引擎选中的临期富余候选
  // 安全线：链可用档 < 3 算「薄」，此时静态排除自动失效，让促销候选顶上来救场。
  export function promoExclusionDecision(exclusions, tier, ctx = {}) {
    const now = Number(ctx.now) || Date.now();
    const usable = Number.isFinite(ctx.usableChainTiers) ? ctx.usableChainTiers : 8;
    const isCandidate = ctx.isPromoCandidate !== false;
    const THIN_LINE = 3; // 链可用档低于 3 就不再挡促销候选
    const name = String(tier || '');
    const provider = name.split('/')[0];
    const list = Array.isArray(exclusions) ? exclusions : [];
    let lapsed = false; // 本档曾被排除项命中、但条件已随形势失效
    for (const raw of list) {
      const ex = raw && typeof raw === 'object' ? raw : { tier: String(raw || '') };
      const exTier = String(ex.tier || '');
      if (!exTier) continue;
      // 整家写法（裸 provider）或精确档写法都认。
      if (exTier !== name && exTier !== provider) continue;
      // sticky：品性退化档（思考复读等），链再薄也不放行——这是唯一不随形势失效的排除。
      if (ex.sticky === true) return { excluded: true, reason: 'sticky', tier: exTier };
      // until 过期：时间到了，排除理由消失，自动失效。
      const until = Number(ex.until) || 0;
      if (until > 0 && now >= until) { lapsed = true; continue; }
      // 链薄 + 该档是本轮促销候选：排除理由（有别的档顶着）已不成立，放行救场。
      if (usable < THIN_LINE && isCandidate) { lapsed = true; continue; }
      return { excluded: true, reason: until > 0 ? 'until' : 'static', tier: exTier };
    }
    // 名单外，或排除已失效；非促销候选也不该被顶上（没必要占位）。
    return { excluded: false, reason: lapsed ? 'lapsed' : (isCandidate ? 'allowed' : 'not-candidate'), tier: name };
  }

  /**
   * 2026-12-05 P0a：把一次选档决策序列化成可复现的一行。
   *
   * 社区网关评估的硬门槛：「a route decision you cannot reproduce is not governed」——
   * 要求逐次记 eligible set + scores + reason + fallback chain。本机此前只有换档结果日志，
   * 出了「为什么选这个档」只能翻日志猜。此函数是纯函数（不碰 IO），便于测试钉字段；
   * 落盘由调用方 smartRegulate 负责，异常吞掉不影响选档。
   */
  export function serializeRouteDecision({ at, key, chain = [], scores = [], selected = null, cur = -1,
    from = null, reason = '', trigger = 'routine', mode = 'apply', policyVersion = '' } = {}) {
    const tierOf = (t) => (t && t.provider ? `${t.provider}/${t.model ?? ''}` : String(t ?? ''));
    return {
      k: 'route',
      t: Number(at) || Date.now(),
      key: String(key || ''),
      scene: String(key || '').split(':')[0] || '',
      chain: Array.isArray(chain) ? chain.map(tierOf) : [],
      scores: Array.isArray(scores) ? scores.map((s) => ({
        tier: tierOf(s?.tier ?? s), score: Number.isFinite(Number(s?.score)) ? Number(s.score) : null
      })) : [],
      selected: selected ? tierOf(selected) : null,
      cur: Number.isFinite(Number(cur)) ? Number(cur) : -1,
      from: Number.isFinite(Number(from)) ? Number(from) : null,
      reason: String(reason || ''),
      trigger: String(trigger || 'routine'),
      mode: String(mode || 'apply'),
      policyVersion: String(policyVersion || '')
    };
  }

  /**
   * 纯函数①：这一次失败要不要「当场」反应，而不是继续按 capFallbackN 白撞。
   * 判据是双信号：同一档近期（badWindowMs）被真实调用撞过几次 + 本会话连续失败几次。
   * 单信号不够：一次孤立网络抖动不该把链推到付费档（旧版 capFallbackN=3 的用意要保住）；
   * 但如果这一档刚被别的会话撞过两次，第 3 个会话就没必要从 1 开始数。
   */
  export function shouldReactToTierFailure(input) {
    const { enabled = true, badRecent = 0, ownFails = 1, otherKeys = 0,
      badThreshold = 2, ownFailThreshold = 2, capN = 3 } = input || {};
    if (!enabled) return { react: false, effectiveCapN: Math.max(1, Number(capN) || 3), why: '' };
    const bad = Math.max(0, Number(badRecent) || 0);
    const own = Math.max(0, Number(ownFails) || 0);
    const others = Math.max(0, Number(otherKeys) || 0);
    const base = Math.max(1, Math.floor(Number(capN) || 3));
    // 关键区分：**同一个会话**连续重试是它自己的退避，仍按 capN 走（老契约不能破）；
    // 只有「别的会话也在这一档上撞过」才证明是这一档在坏，第 3 个会话没必要从 1 数起。
    // 少了这个判据，单会话连撞 2 次就会被误判成全局故障，变成一有抖动就跳档。
    if (others < 1) return { react: false, effectiveCapN: base, why: '' };
    if (bad >= badThreshold) {
      return { react: true, effectiveCapN: 1, why: `同档近期 ${bad} 次真实失败（涉及 ${others} 个其它会话）` };
    }
    if (own >= ownFailThreshold) {
      return { react: true, effectiveCapN: 1, why: `本会话连续 ${own} 次失败且 ${others} 个其它会话也撞过这一档` };
    }
    return { react: false, effectiveCapN: base, why: '' };
  }

  // 2026-12-08（B-1）：上游给的恢复时间优先于本地阶梯。
  // 搭子的原话是「搭子账号全部在冷却中，约 36 秒后自动恢复」，比我们自己猜的 240s/480s 准；
  // 社区口径（429 / Retry-After）也是「有明确恢复时间就听上游的，没有才指数退避」。
  // 认不出返回 0，调用方退回本地阶梯；只认「毫秒/秒/分钟」，不猜模糊的「稍后」。
  export function upstreamRetryHintMs(why) {
    const s = String(why || '');
    if (!s) return 0;
    const unitMs = (u) => {
      const t = String(u || '').toLowerCase();
      if (/毫秒|ms\b/.test(t)) return 1;
      if (/分钟|min/.test(t)) return 60_000;
      return 1000;
    };
    let m = s.match(/(?:约|大约|预计)?\s*(\d+(?:\.\d+)?)\s*(毫秒|秒|分钟)\s*(?:后|之内|内)?\s*(?:自动)?\s*(?:恢复|重试|可用)/);
    if (!m) {
      m = s.match(/retry[\s_-]*after[:\s]*(\d+(?:\.\d+)?)\s*(ms|s|sec(?:ond)?s?|m|min(?:ute)?s?)?/i)
        || s.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s|sec(?:ond)?s?|m|min(?:ute)?s?)?/i);
    }
    if (!m) return 0;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(n * unitMs(m[2]));
  }

  /**
   * 纯函数②：升档护栏。旧版只看「30 分钟内失败 ≥2 次」，结果 01:06 把 3 个会话
   * 一起升到 01:03 刚撞过 503 的 hfapi/hy3（只有 1 次失败，护栏没拦住），
   * 8 分钟后 01:14 又撞一次。护栏必须加上「近期任何失败」与「目标档并发」两个维度。
   * 不读模块级状态，方便回归用例逐个钉。
   */
  export function upgradeGuardDecision(input) {
    const { enabled = true, quietAfterFailMs = 600_000, lastBadAt = 0, now = Date.now(),
      checkConcurrency = true, tierLoad = 0, tierCap = 0,
      provLoad = 0, provCap = 0 } = input || {};
    if (!enabled) return { allow: true, why: '' };
    const bad = Number(lastBadAt) || 0;
    const quiet = Number(quietAfterFailMs) || 0;
    if (quiet > 0 && bad > 0 && now - bad < quiet) {
      return { allow: false, why: `目标档 ${Math.round((now - bad) / 1000)}s 前刚失败（安静期 ${Math.round(quiet / 60000)} 分钟）` };
    }
    if (checkConcurrency) {
      const cap = Number(tierCap) || 0;
      if (cap > 0 && Number(tierLoad) >= cap) return { allow: false, why: `目标档并发已满 ${tierLoad}/${cap}` };
      const pcap = Number(provCap) || 0;
      if (pcap > 0 && Number(provLoad) >= pcap) return { allow: false, why: `账号并发已满 ${provLoad}/${pcap}` };
    }
    return { allow: true, why: '' };
  }

  /** 从 magpie models.json 建「声明可看图」的模型名索引。纯函数，畸形输入返回空集。 */
  export function buildCatalogImageIndex(models) {
    const out = new Set();
    if (!models || typeof models !== 'object') return out;
    for (const provider of Object.values(models)) {
      const ms = provider && provider.models;
      if (!ms || typeof ms !== 'object') continue;
      for (const [name, m] of Object.entries(ms)) {
        const md = m && (m.modalities && m.modalities.input || m.inputModalities);
        const declared = (Array.isArray(md) && (md.includes('image') || md.includes('vision')))
          || (m && m.attachment === true);
        if (declared) out.add(String(name));
      }
    }
    return out;
  }

  // 是否"直接针对 AI"的提问/挑战：提到 AI 相关词且带疑问/比较，或对"你"开火，或追问催促
  export function isDirectedAtAi(textContent) {
    const lower = String(textContent ?? '').toLowerCase();
    const aiMention = /deepseek|claude|chatgpt|gpt|大肥鱼|小鲸鱼|鲸鱼|d指导|d老师|d师傅|深度求索|\bds\b|ai|人工智障|机器人|模型/.test(lower);
    const challenge = /强|弱|行不行|能不能|会不会|是不是|一半|水平|垃圾|废物|白嫖|菜|不如|厉害|赢|输|比.*强|比.*弱/.test(lower);
    const question = /[?？吗呢吧]|怎么|为什么|哪|谁/.test(lower);
    if (aiMention && (question || challenge)) return true;
    // "你/您" + 疑问/比较/挑战（放宽，避免漏掉"你有claude一半强吗"这类直接问）
    if (/(你|您).{0,10}(吗|呢|？|\?|怎么|是不是|能不能|行不行|有没有|有|没有|比|不如|强|弱|一半|厉害|垃圾|菜|赢|输)/.test(lower)) return true;
    if (/^(你|您)(是不是|行不行|能不能|会不会|觉得|有|没有)/.test(lower)) return true;
    // "你是...还是... / 你是...吗 / 你是...？"（如：你是人类还是ai、你是真人吗）
    if (/(你|您)是[^？?。！!]{0,14}(还是|或者|吗|么|？|\?)/.test(lower)) return true;
    // 追问/催促：AI 没回时的真人式催促
    if (/怎么不说话|人呢|回我|说话啊|理我|别装死|在不在|装死|说话/.test(lower)) return true;
    return false;
  }

  // Only messages actually offered to the model authorize cursor-based acknowledgement.
  // Keep this receipt in memory: after a restart the model must fetch unread again.
  export function readThroughSeqV2(st, additional = []) {
    const seen = new Set(st.modelSeenSeqs || []);
    for (const msg of additional) if (Number.isSafeInteger(msg?.seq) && msg.seq > 0) seen.add(msg.seq);
    const seqs = st.unread.map((m) => m.seq).filter((seq) => Number.isSafeInteger(seq) && seq > 0);
    const lowestBuffered = seqs.length ? Math.min(...seqs) : Infinity;
    const lastUnread = Number.isSafeInteger(st.lastUnreadSeq) ? st.lastUnreadSeq : 0;
    let through = Number.isSafeInteger(st.lastReadThroughSeq) ? st.lastReadThroughSeq : 0;
    // A seq may be reached only when it was offered to the model, or when the buffer
    // no longer holds it at all (evicted by unreadLimit, so it can never be displayed
    // again). Scoping the skip to the real buffer range is what keeps this from ever
    // stepping over a still-pending message.
    const reachable = (seq) => seen.has(seq) || (seq < lowestBuffered && seq <= lastUnread);
    while (through < lastUnread && reachable(through + 1)) through += 1;
    return through;
  }

  export function base64FromMaybe(value) {
    if (typeof value !== 'string') return null;
    const s = value.trim();
    if (!s) return null;
    if (s.startsWith('base64://')) return s.slice('base64://'.length).replace(/\s/g, '');
    if (s.startsWith('data:image/')) {
      const idx = s.indexOf(',');
      if (idx >= 0) return s.slice(idx + 1).replace(/\s/g, '');
    }
    // 纯 base64（允许少量空白）
    if (/^[A-Za-z0-9+/=\s]+$/.test(s)) return s.replace(/\s/g, '');
    return null;
  }

  // 到期时间：ISO / YYYY-MM-DD（按北京时间当天 23:59:59）/ 毫秒或秒级时间戳。
  export function parseExpireAt(v) {
    if (v == null || v === '') return 0;
    if (typeof v === 'number') return v > 1e12 ? v : (v > 1e9 ? v * 1000 : 0);
    const s = String(v).trim();
    if (!s) return 0;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const t = Date.parse(`${s}T23:59:59+08:00`);
      return Number.isFinite(t) ? t : 0;
    }
    if (/^\d+$/.test(s)) return parseExpireAt(Number(s));
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : 0;
  }

  // 一条带 [[face:xx]] 标记的文本 → SDK 消息段数组（text + face）。
  // 与 onebotSend 里的 OneBot 段构造是同一套语义，只是这里要交给 @snowluma/sdk 的
  // text()/face() helper：一代自动转发（sendToQQ）走 SDK，二代工具发送走裸 OneBot HTTP。
  // SDK 的 text() / face() 返回的是 MessageChain（链式构建器），既不是普通数组，
  // 也不能直接当消息段对象用：它没有 type 字段，直接 push 进 segs 会让 SnowLuma
  // 报 "message segment array entries must be objects with a non-empty string type"。
  // 正确做法：用 Array.from() 把它展开成真正的消息段数组，再逐个校验后入列。
  export function pushSdkSegs(segs, made) {
    if (made == null) return;
    let list;
    try {
      list = Array.isArray(made) ? made : Array.from(made);
    } catch {
      list = [];
    }
    for (const seg of list) {
      if (seg && typeof seg === 'object' && typeof seg.type === 'string' && seg.type) segs.push(seg);
    }
  }
