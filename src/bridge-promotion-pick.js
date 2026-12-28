// 整函数搬出：withPromotion（81 行，原 src/bridge.js L14277~L14357）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createWithPromotion(deps) {
  const promoExclusionDecision = deps.promoExclusionDecision;
  const logThrottled = deps.logThrottled;
  const effectivePromotion = deps.effectivePromotion;
  const promotionPolicyCfg = deps.promotionPolicyCfg;
  const usableChainTierCount = deps.usableChainTierCount;
  const currentContextTokens = deps.currentContextTokens;
  const chainPolicy = deps.chainPolicy;
  const modelWindowOf = deps.modelWindowOf;
  const isTierBlocked = deps.isTierBlocked;
  const isChatNoToolTier = deps.isChatNoToolTier;

  function withPromotion(chain, kind, key) {
    const promo = effectivePromotion(kind);
    const promoted = promo ? promo.tiers.slice(0, 3) : [];
    if (!promoted.length) return chain;
    // 老大点名的「别拿它当主档」清单：provider/model 精确档、或裸 provider 整家，两种写法都认。
    // 只挡促销插档，不动 privateChain/internalChain 里手工写死的顺序。
    // 2026-12-04 根修：静态名单升级为形势感知——链可用档跌破安全线时自动失效，
    // 让促销候选顶上私聊链首（否则果办今晚到期后私聊被迫走 flash 出病句）。
    const promoExclusions = promotionPolicyCfg().excludeTiers || [];
    // 链可用档数：叠 isTierBlocked，才跟得上「限流/额度/隔离」的运行时形势。
    const usableChainTiers = usableChainTierCount(chain);
    // 双检（2026-11-24 A+B）：促销插档只认「窗口装得下本轮上下文 + 会调工具」两个硬条件。
    // 旧逻辑只看「登记过窗口」，于是 qoder/qfmodel（180K）被顶到私聊链首、本轮上下文需 223K×1.3
    // 装不进 → 选档跳过 → 落到不会调工具的 particle → 每轮零工具 → 消息发不出去。三件事凑成一次故障。
    const need = Math.ceil((key ? currentContextTokens(key) : 0) * chainPolicy().contextPreferRatio);
    const seen = new Set();
    const out = [];
    for (const t of promoted) {
      // 2026-12-15：provider 取第一段、model 取其余全部（与 L22352 penaltyName 同口径）。
      // 旧写法 `const [provider, model] = t.split('/')` 遇到三段档会把 model 截成中间那一层，
      // 拼出不存在的档名。
      const slashAt = t.indexOf('/');
      if (slashAt <= 0) continue;
      const provider = t.slice(0, slashAt);
      const model = t.slice(slashAt + 1);
      const exclusion = promoExclusionDecision(promoExclusions, t, {
        now: Date.now(), usableChainTiers, isPromoCandidate: true,
      });
      if (exclusion.excluded) {
        logThrottled('promo-skip-excluded', 10 * 60_000,
          `[modelChain] 🎫 促销跳过 ${t}：排除生效（${exclusion.reason}；链可用 ${usableChainTiers} 档）`);
        continue;
      }
      if (exclusion.reason === 'lapsed') {
        logThrottled('promo-exclusion-lapsed', 10 * 60_000,
          `[modelChain] 🎫 排除项 ${t} 随形势失效（链可用 ${usableChainTiers} 档），放行促销顶链首`);
      }
      // 只认登记过窗口的档：写错 provider/model 时宁可忽略，也不能把链指到不存在的档上。
      const win = modelWindowOf(provider, model);
      if (!win) continue;
      // 2026-12-14：冷却/隔离中的档不许被促销顶到链首（现场：dumate 刚 7 连败被临时降级，
      // 促销照样把它顶到私聊链首，下一轮继续撞空正文——链序被覆盖成「越坏越靠前」）。
      if (isTierBlocked(t)) {
        logThrottled(`promo-skip-blocked-${kind}`, 10 * 60_000,
          `[modelChain] 🎫 促销跳过 ${t}：该档正在冷却/隔离中，不顶链首`);
        continue;
      }
      if (isChatNoToolTier(provider, model)) {
        logThrottled('promo-skip-notool', 10 * 60_000,
          `[modelChain] 🎫 促销跳过 ${t}：该档不会调工具，不能当聊天主档（dsh.noToolTiers）`);
        continue;
      }
      if (need > 0 && win < need) {
        logThrottled(`promo-skip-window-${kind}`, 10 * 60_000,
          `[modelChain] 🎫 促销跳过 ${t}：本轮上下文需 ${Math.round(need / 1000)}K，该档窗口只有 ${Math.round(win / 1000)}K`);
        continue;
      }
      // 聊天链的「地板窗口」：重启后 token 账本还没喂热时 need 会是 0，光靠上面那条
      // 窗口判断会被 0 骗过去（2026-11-24 22:02 重启后实测：qfmodel 180K 照样被顶到私聊链首）。
      // 聊天上下文本来就常在 200K+，180K 档不管先验多少都不适合当聊天主档，直接按档位门槛挡。
      // 内部/杂活链不设门槛：那里没有长上下文需求，积分该烧还得烧。
      const floorWin = kind === 'internal' ? 0 : Math.max(0, Number(promotionPolicyCfg().minWindowForChat) || 0);
      if (floorWin > 0 && win < floorWin) {
        logThrottled('promo-skip-floor', 10 * 60_000,
          `[modelChain] 🎫 促销跳过 ${t}：窗口 ${Math.round(win / 1000)}K 低于聊天档地板 ${Math.round(floorWin / 1000)}K（dsh.promotionPolicy.minWindowForChat）`);
        continue;
      }
      seen.add(t);
      out.push({ provider, model });
    }
    if (!out.length) return chain;
    for (const e of chain) {
      const t = `${e.provider}/${e.model}`;
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(e);
    }
    logThrottled('promotion-active', 10 * 60_000,
      `[modelChain] 🎫 促销窗口生效（${kind}·${promo.source === 'manual' ? '人工' : '自动'}）：${promoted.join(' > ')}`);
    return out;
  }

  return withPromotion;
}
