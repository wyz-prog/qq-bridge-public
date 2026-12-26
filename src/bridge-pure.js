// bridge.js 的纯函数层（2026-12-12 第一刀）
//
// 为什么单独开一个文件：`bridge.js` 里 94% 的行在 main() 内部，788 个函数全挂在同一个闭包上，
// 想降体量只能按"它到底依赖什么"一块块搬。这里先收**零依赖**的：搬走之后调用方零改动，
// 也不用传 ctx，是最安全的一刀，用来把"AST 定位 → 剪切 → 自动补 import"这条流水线跑通。
//
// 收什么：只收不读闭包状态、不写外部变量的函数。依赖 ≥1 的别往这儿放，
// 要么留在 bridge（等 ctx 那一步），要么先进 ctx 型模块。
// 判据：`node scripts/bridge-map.mjs --leaves` 应只列出这里的函数。

export function getImageDimensions(buf) {
    if (!buf || buf.length < 24) return null;
    try {
      if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      }
      if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') {
        return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
      }
      if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        let offset = 2;
        while (offset + 9 < buf.length) {
          if (buf[offset] !== 0xff) { offset += 1; continue; }
          const marker = buf[offset + 1];
          if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
          const len = buf.readUInt16BE(offset + 2);
          if (len < 2) return null;
          // SOF0-SOF15（排除 DHT C4、DAC CC、DNL DC、DRI DD）
          if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
          }
          offset += 2 + len;
        }
      }
      // WebP：解析 VP8X / VP8L / VP8 三种容器，避免“图片炸弹”绕过像素上限。
      if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
        const fourcc = buf.toString('ascii', 12, 16);
        if (fourcc === 'VP8X' && buf.length >= 30) {
          const width = 1 + buf[24] + (buf[25] << 8) + (buf[26] << 16);
          const height = 1 + buf[27] + (buf[28] << 8) + (buf[29] << 16);
          return { width, height };
        }
        if (fourcc === 'VP8L' && buf.length >= 25) {
          const bits = [buf[21], buf[22], buf[23], buf[24]];
          const width = 1 + (((bits[1] & 0x3f) << 8) | bits[0]);
          const height = 1 + (((bits[3] & 0x0f) << 10) | (bits[2] << 2) | ((bits[1] & 0xc0) >> 6));
          return { width, height };
        }
        if (fourcc === 'VP8 ' && buf.length >= 30) {
          const width = buf.readUInt16LE(26) & 0x3fff;
          const height = buf.readUInt16LE(28) & 0x3fff;
          return { width, height };
        }
      }
    } catch {}
    return null;
  }


  export function decideSmartSwitch(input) {
    const { chain = [], cur = 0, scoreOf = () => 70, isBlocked = () => false,
      paidTiers = [], protectedProviders = [], windowOf = () => 0, need = 0,
      // 2026-11-07：seenOf —— 这一档有没有被真实调用过；quotaOf —— 该档所属
      // 账号的免费额度已用比例（0~1，未知传 null）。两个都有默认值，
      // 不传时行为与旧版完全一致（纯函数，便于回归用例逐个钉）。
      seenOf = () => true, quotaOf = () => null,
      // 2026-12-05 P2：qualityOf —— 档位质量分（0~100，null=无数据）。软因子：只在既有
      // 硬约束（隔离/付费/保护名单/窗口/账号）过滤完之后，对候选做小幅±6的偏好调整。
      // 社区「quality changes must promote through reviewed policy versions」→ 绝不靠它
      // 把档踢出链或越过护栏，只在同一梯队的健康档之间做细粒度排序。
      qualityOf = () => null,
      // 2026-11-07：当前档刚失败 ≥2 次时，别再往**同一个 provider**的另一个档跳 ——
      // 智谱 1302 是账户级限速，从 4.5 换到 4.7 换不掉同一个账号的限速，只是多烧一轮。
      providerOfTier = () => '', curProviderUnusable = false,
      // 2026-11-16：promotedTiers —— 当前生效的临期积分促销档。促销是链条的宏观调控，
      // 优先级高于 neverPaid（否则「调去销」刚顶上去就被自己的护栏拦下）。
      promotedTiers = [],
      // 2026-12-11 换档缓存代价（社区 session affinity 口径）：provider 侧前缀缓存是
      // 按「模型 + 实例」存的，换一档就等于换一份缓存，下一轮全量重算一遍上下文。
      // ctxTokens 由调用方传当前上下文；上下文越大，越不该为了十几分健康差就跳档。
      // 只在「非强制」路径生效（forceDown 已经在 curScore 里压过 current 档，必须让路）。
      ctxTokens = 0,
      cfg: sc = SMART_REGULATE_DEFAULTS, curScore = null } = input || {};
    if (!sc.enabled || sc.mode === 'off') return null;
    if (!chain.length || cur < 0 || cur >= chain.length) return null;
    const base = Number.isFinite(curScore) ? curScore : scoreOf(cur);
    if (base >= sc.avoidBelow) return null; // 当前档还健康 → 不动，避免无谓跳档
    const paid = new Set(paidTiers.map(String));
    const prot = new Set(protectedProviders.map(String));
    const promo = new Set(promotedTiers.map(String));
    // 换档缓存代价：非强制路径（curScore 为 null，即没有故障/额度/延迟逼着换）时，
    // 大上下文下把「健康分差」门槛抬高，避免为了十几分白烧一整份前缀。
    // forceDown 路径（curScore 已被压到 avoidBelow 以下）不受影响，故障该换还得换。
    const costGap = (() => {
      if (curScore != null) return 0;
      const thr = Number(sc.cacheCostCtxThreshold) || 0;
      const pen = Number(sc.cacheCostPenalty) || 0;
      if (!thr || !pen) return 0;
      return Number(ctxTokens) >= thr ? pen : 0;
    })();
    const needGap = (Number(sc.hysteresis) || 0) + costGap;
    let best = null;
    for (let i = 0; i < chain.length; i += 1) {
      if (i === cur) continue;
      const t = chain[i];
      if (!t || !t.provider) continue;
      const tier = `${t.provider}/${t.model}`;
      if (isBlocked(tier)) continue;
      if (sc.neverPaid && paid.has(tier) && !promo.has(tier)) continue;  // 绝不主动选付费档（促销档除外）
      if (sc.respectProtected && prot.has(String(t.provider))) continue; // hf 保护名单不掺和
      if (curProviderUnusable && providerOfTier(i) === providerOfTier(cur)) continue; // 同账号已证明不行，别原地换档
      if (need > 0) { const w = windowOf(t.provider, t.model); if (w > 0 && w < need) continue; }
      const seen = seenOf(i) !== false;
      const q = quotaOf(i);
      const qKnown = Number.isFinite(q);
      let s;
      let explored = false;
      if (!seen) {
        // 从没被真实调用过 = 没有任何失败证据。按「中性偏乐观」给探索分，
        // 而不是用 tierHealthScore 的 70 分把它挡在门外——那等于永久放弃这份额度。
        explored = true;
        s = Number(sc.exploreScore) || 78;
        // 2026-11-15：探索也要看额度。码道/果办这类档探针只给缓存积分（kind=skip），
        // 旧写法只在「已观测」分支扣分 → 积分已经花光的档照样按探索分跳过去。
        // 积分/额度是硬证据，和有没有被调用过无关，两个分支用同一把尺。
        if (qKnown && q >= (Number(sc.quotaGuardRatio) || 0.9)) s -= Number(sc.quotaPenalty) || 0;
        else if (qKnown && q <= 0.5) s += Number(sc.quotaBonus) || 0;
        // P2 质量软因子：50 中性，每 ±10 分加/减 1，封顶 ±6。
        const qQuality = qualityOf(i);
        if (qQuality != null && Number.isFinite(Number(qQuality))) {
          s += Math.max(-6, Math.min(6, (Number(qQuality) - 50) / 10));
        }
      } else {
        s = scoreOf(i);
        // 额度护栏：这一档所属账号的免费额度快打满 → 压分，别把剩下的请求也砸进去；
        // 用得很省 → 小加分，优先把闲着的额度用起来。
        if (qKnown && q >= (Number(sc.quotaGuardRatio) || 0.9)) s -= Number(sc.quotaPenalty) || 0;
        else if (qKnown && q <= 0.5) s += Number(sc.quotaBonus) || 0;
        // P2 质量软因子（同上，幅度小、只排序不越护栏）
        const qQuality = qualityOf(i);
        if (qQuality != null && Number.isFinite(Number(qQuality))) {
          s += Math.max(-6, Math.min(6, (Number(qQuality) - 50) / 10));
        }
      }
      s = Math.max(0, Math.min(100, Math.round(s)));
      if (s < sc.recoverAbove || s - base < needGap) continue;
      const reason = explored
        ? `未试过（探索分 ${s}，额度已用 ${qKnown ? `${Math.round(q * 100)}%` : '未知'}）`
        : `健康分 ${base}→${s}（差 ${s - base} ≥ ${needGap}${costGap ? `，含换档缓存代价 +${costGap}` : ''}）`;
      if (!best || s > best.to || (s === best.to && i < best.index)) {
        best = { index: i, tier, from: base, to: s, explored, reason };
      }
    }
    return best;
  }

// ── 实时健康层 + 智能调控（2026-11-06，用户要求「加强指针敏感度 / 实时监控」）──────
  // 「更实时」不是把探针轮询调密：探针自己也要占 8 次/分钟的额度（日志里
  // 「zhipu 探针被限流」「longcat 探针异常」就是证据），本区还踩过一晚 596 次 429。
  // 这里改成**事件驱动**：每一次真实调用的结果立刻入账，探针只作为补充佐证。
  // 两个纯函数不读任何模块级状态，便于按本区惯例从源码切段跑线上同一份实现。
export const SMART_REGULATE_DEFAULTS = Object.freeze({
    enabled: true, mode: 'apply', minDwellMs: 120_000,
    hysteresis: 15, avoidBelow: 60, recoverAbove: 75,
    neverPaid: true, respectProtected: true, windowMs: 3_600_000, logWindowMs: 600_000,
    // 2026-11-07 补：未观测档的探索分 + 额度利用率护栏。
    // 旧版 decideSmartSwitch 只认「有观测记录的档」，而没观测过的一律 70 分，
    // 低于 recoverAbove(75) → 永远进不了候选。结果就是链上明明还有几档当天一次
    // 都没用过（额度全闲），当前档一直报错时它却「无档可换」。用户原话：
    // 「一边是模型报错无模型可用，一边是免费额度没吃完」——这就是那个洞。
    exploreScore: 78, quotaGuardRatio: 0.9, quotaPenalty: 24, quotaBonus: 5,
    // 2026-12-05「报错前丝滑切换」：社区网关通用做法是 health_score 把 P95 延迟
    // 折算进去（score -= p95/1000*8），在错误攒够之前就摘流。本机 tierHealth 早就在
    // 记 ewmaMs 却没进分 —— 慢档不报错时健康分照样高、没人提前让位。补两个参数：
    //   · latencyGuardMs：发送前预检的慢档线（默认 30s，可配）；
    //   · latencyPenaltyMax：延迟在健康分里最多扣多少（默认 20，封顶防抖动）。
    latencyGuardMs: 30_000, latencyPenaltyMax: 20,
    // 2026-12-11 换档缓存代价闸：provider 前缀缓存按「模型+实例」存，换一档等于换一份缓存，
    // 下一轮上下文全量重算（实测一本 10 万 token 的本子 ≈ 一次 miss 10 万）。
    // 上下文 ≥ cacheCostCtxThreshold 时，把非强制跳档的健康分门槛从 hysteresis 抬到
    // hysteresis + cacheCostPenalty（15 → 35），让「差十几分就跳」变成「差三十几分才跳」。
    // 故障/额度/延迟三条强制路径不受影响（curScore 已被压到 avoidBelow 以下）。
    cacheCostCtxThreshold: 40_000, cacheCostPenalty: 20,
  });
