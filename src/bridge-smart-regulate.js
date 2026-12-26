// bridge-smart-regulate.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（smartRegulate）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { tierHealth, modelTierQuarantine, modelTierCooldown, smartLastSwitchAt, modelChainDemotedAt, modelChainCursor } from './bridge-state.js';
import { tierHealthScore } from './bridge-islands-peel-1.js';
import { promoKindOf } from './bridge-pure-utils-more.js';
import { decideSmartSwitch } from './bridge-pure.js';
import { serializeRouteDecision } from './bridge-pure-utils.js';
import fs from 'node:fs';
import { logThrottled, log } from './bridge-log.js';

const REQUIRED_DEPS = ["smartRegulateCfg","adaptiveRegulateCfg","resolveModelChain","modelChainIndexOf","chainPolicy","currentContextTokens","effectivePromotion","quotaRatioOf","recentBadCount","isTierBlocked","modelWindowOf","tierQuality","ROUTE_DECISIONS_FILE","getModelSelectionEpoch","setModelSelectionEpoch","saveModelChainState"];

export function createSmartRegulate(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const smartRegulateCfg = deps.smartRegulateCfg;
  const adaptiveRegulateCfg = deps.adaptiveRegulateCfg;
  const resolveModelChain = deps.resolveModelChain;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const chainPolicy = deps.chainPolicy;
  const currentContextTokens = deps.currentContextTokens;
  const effectivePromotion = deps.effectivePromotion;
  const quotaRatioOf = deps.quotaRatioOf;
  const recentBadCount = deps.recentBadCount;
  const isTierBlocked = deps.isTierBlocked;
  const modelWindowOf = deps.modelWindowOf;
  const tierQuality = deps.tierQuality;
  const ROUTE_DECISIONS_FILE = deps.ROUTE_DECISIONS_FILE;
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;
  const setModelSelectionEpoch = deps.setModelSelectionEpoch;
  const saveModelChainState = deps.saveModelChainState;

function smartRegulate(key, opts = {}) {
    const sc = smartRegulateCfg();
    if (!sc.enabled || sc.mode === 'off') return null;
    // 失败路径专用（2026-11-08）：常规入口只在探针跑完/成功回复时触发，一次 503 之后
    // 健康分掉了却没人看。reactive 把「当前档刚失败」直接压进决策，并把防抖缩短到
    // reactiveMinDwellMs；typeof 守卫让按源码切段的离线回归仍能跑同一份实现。
    const reactive = opts?.reactive === true
      && typeof adaptiveRegulateCfg === 'function' && adaptiveRegulateCfg().enabled;
    // 2026-12-05 发送前预检（报错前丝滑切换的核心落点）：确保ChatModel 在选档前调
    // smartRegulate(key,{preSend:true})，当前档 EWMA 延迟越过 latencyGuardMs 就提前
    // 让位到更健康的档 —— 不必等它真的超时/报错。只在有真实延迟样本时才触发（ewma>0），
    // 防抖走常规 minDwellMs，避免和 reactive 的短防抖叠加造成来回横跳。
    const preSend = opts?.preSend === true;
    try {
      const chain = resolveModelChain(key); // 群聊禁付费已在这里收口
      const cur = modelChainIndexOf(key);
      if (cur < 0 || cur >= chain.length) return null;
      const policy = chainPolicy();
      const ctx = currentContextTokens(key);
      const need = ctx > 0 ? Math.ceil(ctx * policy.contextPreferRatio) : 0;
      const now = Date.now();
      const scoreOf = (i) => {
        const t = chain[i];
        const tier = `${t.provider}/${t.model}`;
        const s = tierHealth.get(tier) || null;
        return tierHealthScore(s ? {
          ...s,
          blockedUntil: Math.max(Number(modelTierQuarantine.get(tier) || 0), Number(modelTierCooldown.get(tier) || 0)),
        } : null, now, { windowMs: sc.windowMs });
      };
      const curProvider = chain[cur] ? String(chain[cur].provider) : '';
      // 2026-11-16 促销档特权（老大「智能跳档是链条的宏观调控人」）：
      // 促销档的唯一目的就是把临期积分烧掉，所以它不受「额度用满就下移」「绝不选付费档」限制；
      // 只有它真实失败/被隔离时才让位（reactive 分支照旧）。
      const promoKind = promoKindOf(key);
      const promo = promoKind ? effectivePromotion(promoKind) : null;
      const promotedTiers = promo ? promo.tiers.slice() : [];
      const curTierName = chain[cur] ? `${chain[cur].provider}/${chain[cur].model}` : '';
      const curPromoted = promotedTiers.includes(curTierName);
      // 2026-11-16 额度闸门（老大要求「所有链」）：当前档额度已用 ≥ quotaGuardRatio（90%）时，
      // 不管它健康分多高都主动下移。根因：码道这种「链首 + 一直稳」的档健康分恒 100，
      // 智能跳档只在故障时动 → 一个免费档被吃到真撞墙才换，用户看到的是「一直用码道」。
      // 额度是硬证据，和「它此刻是否健康」无关；目标档由 decideSmartSwitch 在同一条
      // quota 护栏下挑（≥90% 的候选档会被扣分排除），不会从这个坑跳进那个坑。
      // 促销档例外：它就是要吃到 90% 以上、吃到快完为止（见上一条注释）。
      const curQuota = (() => { try { return quotaRatioOf(curProvider); } catch { return null; } })();
      const quotaLow = !curPromoted && Number.isFinite(curQuota) && Number(curQuota) >= (Number(sc.quotaGuardRatio) || 0.9);
      // 2026-12-05 发送前延迟闸（报错前切换）：当前档 ewmaMs 越过 latencyGuardMs 时，
      // 即便它还没报错也提前让位。只认真实回合样本（ewma>0），探针弱信号 ewma=0 不触发；
      // 促销档 exempt（它本就该顶着烧临期分，除非真失败）。目标档仍由 decideSmartSwitch
      // 在额度/窗口/付费护栏下挑，不会从这个慢坑跳进另一个坑。
      const curSnap = chain[cur] ? tierHealth.get(`${chain[cur].provider}/${chain[cur].model}`) : null;
      const curEwma = Math.max(0, Number(curSnap?.ewmaMs) || 0);
      const latencyHigh = preSend && !curPromoted && curEwma > (Number(sc.latencyGuardMs) || 30_000);
      const forceDown = reactive || quotaLow || latencyHigh;
      const dec = decideSmartSwitch({
        chain, cur, cfg: sc, scoreOf,
        // reactive：当前档刚失败，强制把它压到 avoidBelow 以下，让「找更健康的档」
        // 这条路径真的被走一遍。常规入口传 null，行为与旧版完全一致。
        // 额度闸门复用同一个手法：把「额度快满」翻译成「这一档现在不该继续占着」。
        curScore: forceDown ? Math.min(scoreOf(cur), sc.avoidBelow - 1) : null,
        // 有没有被真实调用过：没调用过 = 没有失败证据，交给探索分（见 decideSmartSwitch）。
        seenOf: (i) => {
          const t = chain[i];
          return !!t && tierHealth.has(`${t.provider}/${t.model}`);
        },
        // 2026-12-05 P2：档位质量软因子（±6，只排序不越硬约束）。
        qualityOf: (i) => {
          const t = chain[i];
          return t ? tierQuality.scoreOf(`${t.provider}/${t.model}`) : null;
        },
        // 该档所属账号的免费额度已用比例（未知为 null，不参与加减分）。
        quotaOf: (i) => (chain[i] ? quotaRatioOf(chain[i].provider) : null),
        providerOfTier: (i) => (chain[i] ? String(chain[i].provider) : ''),
        // 当前档最近失败 ≥2 次 → 认为「这个账号现在不行」，连它的同厂档一起跳过
        // （智谱 1302 是账户级限速，4.5↔4.7 换来换去换不掉同一个账号）。
        curProviderUnusable: recentBadCount(tierHealth.get(chain[cur] ? `${chain[cur].provider}/${chain[cur].model}` : ''), now, sc.windowMs) >= 2,
        isBlocked: (tier) => isTierBlocked(tier),
        paidTiers: Array.isArray(policy.paidTiers) ? policy.paidTiers : [],
        promotedTiers,
        protectedProviders: Array.from(policy.protectedProviders || []),
        windowOf: (p, m) => modelWindowOf(p, m),
        need,
        // 2026-12-11：把当前上下文体积交给「换档代价闸」用（ctx 越大越不轻易跳档）。
        ctxTokens: (() => { try { return Number(currentContextTokens(key)) || 0; } catch { return 0; } })(),
      });
      // 2026-12-05 P0a：每次评估都落一行决策留痕（含「不换」的决定），
      // 社区要求逐次可复现：候选集 + 各档打分 + 选中 + 理由 + 触发源 + 策略版本。
      // 纯序列化（serializeRouteDecision）在测试切段内可测；这里只做 IO，异常吞掉不影响选档。
      try {
        // 2026-12-05 修正：scoreOf 收的是链索引，不是 tier 对象。传对象会让
        // chain[t] 变 undefined → tierHealthScore 抛 TypeError → 被本块 catch 静默吞掉，
        // 结果决策留痕文件永远不创建（单测只测纯函数 serializeRouteDecision 全绿也抓不到）。
        const scoreRows = (chain || []).map((t, i) => {
          const v = Number(scoreOf(i));
          return { tier: `${t?.provider}/${t?.model ?? ''}`, score: Number.isFinite(v) ? v : null };
        });
        const trigger = latencyHigh ? 'latencyHigh' : quotaLow ? 'quotaLow' : reactive ? 'reactive' : 'routine';
        const row = serializeRouteDecision({
          at: now, key, chain, scores: scoreRows,
          selected: dec ? dec.tier : null, cur,
          from: Number.isFinite(Number(dec?.from)) ? Number(dec.from) : chain[cur] ? scoreOf(cur) : null,
          reason: dec?.reason || '当前档健康或无可换档（保持）',
          trigger, mode: sc.mode, policyVersion: '2026-12-05-p0a'
        });
        fs.appendFileSync(ROUTE_DECISIONS_FILE, `${JSON.stringify(row)}\n`, 'utf8');
      } catch { /* 留痕失败不影响选档 */ }
      if (!dec) {
        // 2026-12-11：换档代价闸的留痕。有候选档本来够格（≥recoverAbove 且差 ≥ 旧门槛），
        // 但差不到「旧门槛 + 缓存代价」，于是这轮攒着不换 —— 等上下文压缩变小再换，
        // 那时重算前缀便宜 3~4 倍。只留痕不改行为，节流 30 分钟，避免刷屏。
        try {
          // 先看上下文：ctx 没到门槛时，闸根本没起作用（costGap=0），不必扫一遍链——
          // 免得每轮都白算 scoreOf。压缩后 ctx<40K 的常态路径上这里是零开销。
          const ctx0 = (() => { try { return Number(currentContextTokens(key)) || 0; } catch { return 0; } })();
          const thr0 = Number(sc.cacheCostCtxThreshold) || 0;
          const pen0 = Number(sc.cacheCostPenalty) || 0;
          if (thr0 && pen0 && ctx0 >= thr0 && !forceDown) {
            const base0 = scoreOf(cur);
            let near = null;
            for (let i = 0; i < chain.length; i += 1) {
              if (i === cur) continue;
              const t = chain[i];
              if (!t || isTierBlocked(t)) continue;
              const s = Number(scoreOf(i));
              if (!Number.isFinite(s) || s < (Number(sc.recoverAbove) || 75)) continue;
              if (s - base0 < (Number(sc.hysteresis) || 0)) continue;
              if (!near || s > near.s) near = { i, s, tier: `${t.provider}/${t.model}` };
            }
            if (near) {
              logThrottled(`smart-cost-hold:${key}`, 30 * 60_000,
                `[smart] ${key} 暂不换档（缓存代价）：${chain[cur].provider}/${chain[cur].model} → ${near.tier} 差 ${near.s - base0} 分，` +
                `上下文 ${Math.round(ctx0 / 1000)}K 让门槛升到 ${(Number(sc.hysteresis) || 0) + pen0}；等压缩后再换`);
            }
          }
        } catch { /* 留痕失败不影响选档 */ }
        return null;
      }
      const dwell = Math.max(Number(smartLastSwitchAt.get(key) || 0), Number(modelChainDemotedAt.get(key) || 0));
      const dwellMs = reactive ? Math.min(sc.minDwellMs, adaptiveRegulateCfg().reactiveMinDwellMs) : sc.minDwellMs;
      if (now - dwell < dwellMs) return null; // 防抖：刚降过级/刚切过就不重复动
      // 额度闸门触发的下移要能在日志里一眼认出（否则只有一句「健康分 65→80」，看不出是为什么）。
      const whyText = latencyHigh && !reactive
        ? `本轮发送前预检：当前档均延迟 ${Math.round(curEwma / 1000)}s（≥${Math.round((Number(sc.latencyGuardMs) || 30_000) / 1000)}s）未报错先让位 · ${dec.reason}`
        : quotaLow && !reactive
          ? `额度已用 ${Math.round(Number(curQuota) * 100)}%（≥${Math.round((Number(sc.quotaGuardRatio) || 0.9) * 100)}%）主动让位 · ${dec.reason}`
          : dec.reason;
      if (sc.mode === 'shadow') {
        logThrottled(`smart-shadow:${key}`, sc.logWindowMs,
          `[smart] ${key} 建议 ${chain[cur].provider}/${chain[cur].model} → ${dec.tier}（${whyText}）｜shadow 模式，未改光标`);
        return null;
      }
      modelChainCursor.set(key, dec.index);
      smartLastSwitchAt.set(key, now);
      modelChainDemotedAt.set(key, now);
      saveModelChainState();
      setModelSelectionEpoch(getModelSelectionEpoch() + 1);
      log(`[smart] ${key} 实时调控：${chain[cur].provider}/${chain[cur].model} → ${dec.tier}（${whyText}）`);
      // 2026-12-11：换档=换缓存，这是要花真钱的动作，所以每换一次都把账摊开写在日志里。
      // 口径：上家（含它的实例）存的前缀缓存下次不再命中，新档要把 ctx 重新算一遍。
      try {
        const ctxNow = Number(currentContextTokens(key)) || 0;
        if (ctxNow > 0) {
          // cacheMiss 1 元/M、cacheHit 0.02 元/M（src/model-prices.js 的默认档位价）
          const waste = (ctxNow / 1_000_000) * (1 - 0.02);
          log(`[smart] ↳ 换档代价：前缀缓存作废，下一轮约重算 ${Math.round(ctxNow / 1000)}K tokens ≈ ¥${waste.toFixed(3)}（命中只需 ¥${((ctxNow / 1_000_000) * 0.02).toFixed(4)}）`);
        }
      } catch { /* 记账失败不影响换档 */ }
      return dec;
    } catch (e) {
      logThrottled('smart-error', 10 * 60_000, `[smart] 调控异常，本轮保持原档：${e?.message ?? e}`);
      return null;
    }
  }

  return { smartRegulate };
}
