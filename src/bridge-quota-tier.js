// bridge-quota-tier.js —— 从 bridge.js main() 工厂化搬出的 2 个函数（probeTierOnce, quarantineTier）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { huaweiCachedCredits, quarantineProvider } from './bridge-islands-peel-1.js';
import { ofmGatewayKey, officeAceEndpoint, readCredential } from './bridge-io-utils.js';
import { ofmGatewayV1Endpoint } from './bridge-islands-peel-2.js';
import { pickKeys as msPickKeys, report as msReport } from './ms-pool.js';
import { isRateOnlyFailure as isRateOnly, DAILY_HARD_RE } from './quota-scope-policy.js';
import { providerOf, isDailyResetFailure, nextMidnightTs, normalizeProviderId } from './bridge-pure-utils-misc.js';
import { tierThrottleStreak, modelTierCooldown, modelTierQuarantine, modelProviderQuarantine, tierQuotaStrikes } from './bridge-state.js';
import { logThrottled, log } from './bridge-log.js';

const REQUIRED_DEPS = ["probeQoderOnce","officeAceLiveCredits","probeLingxiOnce","isTierThrottled","routerV1Endpoint","routerV1Headers","isTierQuotaExhausted","isTierHardFail","QUOTA_PING_ENDPOINTS","coolDownTier","isGatewayChainTier","tiersOfProvider","countOtherUsableTiers","chainPolicy","adaptiveRegulateCfg","resolveQuarantineScope","saveModelChainState","isProtectedProvider","MODEL_SCOPED_QUOTA_RE"];

export function createQuotaTier(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const probeQoderOnce = deps.probeQoderOnce;
  const officeAceLiveCredits = deps.officeAceLiveCredits;
  const probeLingxiOnce = deps.probeLingxiOnce;
  const isTierThrottled = deps.isTierThrottled;
  const routerV1Endpoint = deps.routerV1Endpoint;
  const routerV1Headers = deps.routerV1Headers;
  const isTierQuotaExhausted = deps.isTierQuotaExhausted;
  const isTierHardFail = deps.isTierHardFail;
  const QUOTA_PING_ENDPOINTS = deps.QUOTA_PING_ENDPOINTS;
  const coolDownTier = deps.coolDownTier;
  const isGatewayChainTier = deps.isGatewayChainTier;
  const tiersOfProvider = deps.tiersOfProvider;
  const countOtherUsableTiers = deps.countOtherUsableTiers;
  const chainPolicy = deps.chainPolicy;
  const adaptiveRegulateCfg = deps.adaptiveRegulateCfg;
  const resolveQuarantineScope = deps.resolveQuarantineScope;
  const saveModelChainState = deps.saveModelChainState;
  const isProtectedProvider = deps.isProtectedProvider;
  const MODEL_SCOPED_QUOTA_RE = deps.MODEL_SCOPED_QUOTA_RE;

async function probeTierOnce(target) {
    // 投影名归一到宿主旧名，后续探针分支/端点表/日志统一用旧名。
    target = { ...target, provider: normalizeProviderId(target.provider) };
    // 2026-11-15：qoder 的积分不在任何网络接口上（UB 文档：PAT 打 usage 直接 401 TOKEN_EXPIRE），
    // 但插件把每日签到的积分批次落在本地池文件里 —— 直接读它，既准又不花钱。
    if (target.provider === 'qoder') return probeQoderOnce();
    // 2026-11-15：码道只能读插件缓存；果办优先直连本机客户端（实时），失败回落缓存。
    if (target.provider === 'codearts') return huaweiCachedCredits('codearts');
    if (target.provider === 'officeace') {
      const live = await officeAceLiveCredits();
      return live || huaweiCachedCredits('officeace');
    }
    // 2026-11-15：灵犀（wps-lingxi）是私有协议，没有通用端点可拼，单走三段握手探针。
    if (target.provider === 'wps-lingxi') return probeLingxiOnce(target.model);
    // 2026-11-13：router 组合没有厂商端点，改用 DSH 自己的 v1 打 1-token ping。
    // 不补这一支的话，router 被隔离后探针永远 skip —— 探针是唯一自动恢复通道，
    // 链首一旦降下去就再也升不回来（只能人工 clear）。
    // 2026-11-17：our-free-model 的免费车道走插件自起的 OpenAI 兼容网关（默认 8326），
    // 端点与本机网关凭据都和厂商 key 无关，必须单独拼（模型名还要带 provider 前缀）。
    // 补这一支不是为了救障，而是为了「每日免费额度到底能嫖多少」有自动数据：
    // 1-token ping 一旦撞 429 / OpenCode quota window，就是当天额度耗尽的时间点，
    // 落进 quota-monitor.json 后监察组复查直接看时间戳，不用人工试探。
    if (target.provider === 'our-free-model') {
      const gwKey = ofmGatewayKey();
      if (!gwKey) return { kind: 'skip', detail: '网关 api-key 未配置' };
      try {
        const r = await fetch(ofmGatewayV1Endpoint(), {
          method: 'POST',
          headers: { Authorization: `Bearer ${gwKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: `our-free-model/${target.model}`,
            messages: [{ role: 'user', content: '1' }],
            max_tokens: 1,
            stream: false,
          }),
          signal: AbortSignal.timeout(20000),
        });
        const txt = await r.text();
        if (r.ok) return { kind: 'ok', detail: '可用（免费额度未耗尽）' };
        if (/Free usage limit|free quota|quota window/i.test(txt)) {
          return { kind: 'quota', detail: '当日免费额度已耗尽：' + txt.slice(0, 100) };
        }
        if (r.status === 429 || isTierThrottled(txt)) return { kind: 'throttle', detail: txt.slice(0, 120) };
        return { kind: 'fail', detail: `http=${r.status} ${txt.slice(0, 100)}` };
      } catch (error) {
        return { kind: 'fail', detail: String(error?.message ?? error).slice(0, 100) };
      }
    }
    const isRouter = target.provider === 'router';
    const ep = QUOTA_PING_ENDPOINTS[target.provider];
    // 2026-11-15：officeace 同样没有厂商端点登记，走插件落盘的果办网关（同杂活链）。
    const oa = target.provider === 'officeace' && !ep ? officeAceEndpoint() : null;
    const url = isRouter ? routerV1Endpoint() : (oa?.url || ep?.url);
    if (!url) return { kind: 'skip', detail: `${target.provider} 没有 ping 探针` };
    const key = isRouter || oa ? null : readCredential(ep.keyEnv);
    // 2026-12-18：本地端点（ep.local）本来就不吃厂商 key（如 workbuddy 的 8789 反代）。
    // 旧判据把 readCredential(undefined) 当「未配置」→ 这两档永远 skip「undefined 未配置」，
    // 探针成了摆设；这里放行 local，让本地端点也能拿到 ok/fail 的真实状态。
    if (!isRouter && !oa && !ep?.local && !key) return { kind: 'skip', detail: `${ep.keyEnv} 未配置` };
    // 2026-11-26：魔搭走账号池探针 —— 池里只要有一个号能出 1 个 token 就算这一档可用；
    // 顺手把每个号的结果回写池（额度耗尽的号会被挪到队尾），比人工翻日志可靠。
    let cands = [{ key, poolKey: null }];
    if (target.provider === 'modelscope' && !isRouter && !oa) {
      try {
        const list = msPickKeys().map((c) => ({ key: c.token, poolKey: c.key }));
        if (key && !list.some((c) => c.key === key)) list.push({ key, poolKey: null });
        if (list.length) cands = list;
      } catch { /* 池读不出来就按单 key 探，不让探针本身变成故障点 */ }
    }
    let last = { kind: 'fail', detail: '未尝试任何 key' };
    for (const cand of cands) {
      try {
        const body = {
          model: target.model,
          messages: [{ role: 'user', content: '1' }],
          max_tokens: 1,
          stream: false,
          ...(ep?.extraBody || {}),
        };
        const r = await fetch(url, {
          method: 'POST',
          headers: isRouter
            ? routerV1Headers()
            : { Authorization: oa ? `Basic ${oa.basicAuth}` : `Bearer ${cand.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          // 15s 足够：探针只要 1 个 token。给到 30s 的话，6 个档位串行最坏能占住 3 分钟，
          // 期间额度恢复也感知不到，还把探测窗口拖得比冷却还长。
          signal: AbortSignal.timeout(15000),
        });
        const txt = await r.text();
        if (r.ok) {
          if (cand.poolKey) { try { msReport(cand.poolKey, 'ok'); } catch { /* 池落盘失败不影响探针结论 */ } }
          return { kind: 'ok', detail: cand.poolKey ? `可用（走 ${cand.poolKey}）` : '可用' };
        }
        const kind = isTierQuotaExhausted(txt) ? 'quota'
          : isTierThrottled(txt) ? 'throttle'
            : isTierHardFail(txt) ? 'hard' : 'fail';
        const detail = kind === 'fail' ? `http=${r.status} ${txt.slice(0, 100)}` : txt.slice(0, 120);
        if (cand.poolKey) {
          // 2026-11-28：5xx/未知（hard/fail）只算 transient 停 2 分钟 —— 探针本身超时或上游
          // 抖一下，不该把这个号按「token 失效」停 30 分钟。
          const pk = kind === 'quota' ? 'quota' : kind === 'throttle' ? 'throttle' : 'transient';
          try { msReport(cand.poolKey, pk, `${r.status} ${txt.slice(0, 120)}`); } catch { /* 同上 */ }
          last = { kind: kind === 'hard' ? 'fail' : kind, detail: `${cand.poolKey}: ${detail}` };
          continue; // 换下一个号
        }
        return { kind, detail };
      } catch (error) {
        last = { kind: 'fail', detail: String(error?.message ?? error).slice(0, 100) };
      }
    }
    return last;
  }

function quarantineTier(tier, why, opts = {}) {
    // ⓪ RATE_ONLY（2026-11-11 19:00）：纯限流/过载根本不该进隔离这条路。
    //   1305「该模型当前访问量过大」、rate limit、too many requests 都是分钟级问题，
    //   直接走 coolDownTier（指数退避）就够；一旦落到下面的档位/账号级隔离逻辑，
    //   群聊链（纯智谱）就会被一条限流文案整条封掉。
    if ((opts.rateOnly === true) || isRateOnly(why)) {
      coolDownTier(tier, why);
      return;
    }
    // ⓪.1 聚合网关档（2026-12-11）：同 coolDownTier 里的注释 —— 5xx 只是「网关内部这一轮试完了」，
    // 按单档/账号级隔离会把唯一稳定入口自己封掉，一律降级为短冷却。
    if (isGatewayChainTier(tier)) {
      coolDownTier(tier, why);
      return;
    }
    // ① 受保护 provider：额度能买，绝不长隔离。
    // 老大 2026-11-04 明令「hf 额度那个我可以买，记得别给我隔离」。而且 hfapi 在链尾，
    // 隔离它等于自断最后一条路——真没额度时宁可每 10 分钟试一次，也不要哑掉一个小时。
    if (isProtectedProvider(providerOf(tier))) {
      const strike = (tierThrottleStreak.get(tier) || 0) + 1;
      tierThrottleStreak.set(tier, strike);
      // 2026-11-04 修正：以前一律「2 分钟起步、最长 15 分钟」，把「日额度/日请求数耗尽」
      // 也当成了分钟级限流。可日额度是次日才重置的——结果 19 点打满后一路每隔十几分钟
      // 再撞一次，一晚上白烧近 600 次请求（还被对方按 8 rpm 硬限流回敬）。
      // 现在：日级硬墙 → 冷却到次日 00:05；探针一确认恢复（换 key/充值）立刻放行，
      // 所以「不隔离、能买就马上用」这个承诺没有被破坏。
      const dailyHard = DAILY_HARD_RE.test(String(why || ''));
      // 日级硬墙只压 30 分钟「真实对话冷却」，**不按次日零点算**：
      // 公益站的日切时区不一定是本地（实测 hfapi 的 today 很可能是 UTC），
      // 写死本地 00:05 会在真正的重置点之前空撞 8 小时（昨晚 596 次 429 就是这么来的）。
      // 恢复完全交给探针：/v1/usage 不计入请求数（已实测），探针一通就 releaseTierQuarantine
      // 清冷却，最坏等一个探针周期（降级态 5 分钟）。
      const cap = dailyHard
        ? 30 * 60_000
        : (Number(opts.maxCooldownMs) || 15 * 60_000);
      const delay = dailyHard ? cap : Math.min(cap, 2 * 60_000 * Math.pow(2, Math.min(3, strike - 1)));
      // 额度类（不是限流）是整个账号的：同厂其它档一起冷却，
      // 免得「这档撞完撞下档」，一次额度耗尽烧掉两个真实回合。
      // 但 MODEL_SCOPED_QUOTA_RE 命中的（付费池没钱/模型下线）是模型级，不连坐——
      // 见常量处的注释（2026-11-11 私聊整链判空的根因）。
      // 2026-12-02 16:35 魔搭专属：它的额度是按**模型**计的（每模型约 500 次/天，魔粒另算）。
      // 上游对单模型打满的文案是「当前请求的额度已用尽」，以前没进模型级名单 → 被当成账号级
      // → providerQuarantine.modelscope 封到次日 00:05，连还有额度的 Qwen3.5 一起陪葬；
      // 群聊 5 档里 4 档全哑，表现为「本轮运行失败 · 当前请求的额度已用尽」（老大 16:07 截图）。
      const modelscopeModelScope = providerOf(tier) === 'modelscope'
        && /当前请求的额度已用尽|额度已用尽|免费额度已用尽/i.test(String(why || ''));
      const modelScoped = MODEL_SCOPED_QUOTA_RE.test(String(why || '')) || modelscopeModelScope;
      const quotaish = !modelScoped
        && /quota|额度|余额|usage limit|insufficient|余额不足/i.test(String(why || ''));
      const targets = quotaish ? tiersOfProvider(providerOf(tier)).map((t) => t.tier) : [tier];
      // 2026-11-11 20:20：tiersOfProvider 只读「在用的链」，失败档自己可能已不在任何链上
      // （如 hfapi/hy3 退出群聊后只剩历史引用）——那样连坐集合里就没有它本身，
      // 这一档等于一个 token 都没歇，下一轮立刻再撞。自己永远在集合里。
      const coolSet = new Set([tier, ...targets]);
      for (const t of coolSet) modelTierCooldown.set(t, Date.now() + delay);
      logThrottled(`protect:${tier}`, 10 * 60_000,
        `[modelChain] ${tier} ${dailyHard ? '日额度/日请求数已耗尽（当天不可恢复）' : '额度/限流'}，但它在保护名单（可充值/可购买）里：不隔离，冷却 ${Math.round(delay / 60000)} 分钟${quotaish && targets.length > 1 ? '（同厂同账号，其余档一起歇）' : modelScoped ? '（模型级故障，同厂其它档照常可用）' : ''}；探针一恢复立刻放行（${String(why || '').slice(0, 60)}）`);
      return;
    }
    // 单档保护（2026-12-10）：全局除本档外再无可用档时，不做 24h~30d 天级长隔离，
    // 降级 coolDownTier 短退避带病坚持，探针一通即放行。长隔离唯一档会导致全局空窗一天以上。
    if (countOtherUsableTiers(tier) === 0) {
      logThrottled(`lastguard:${tier}`, 10 * 60_000,
        `[modelChain] ${tier} 是全局唯一可用档，跳过天级长隔离，改短冷却带病坚持（${String(why || '').slice(0, 60)}）`);
      coolDownTier(tier, why);
      return;
    }
    // ② 隔离阶梯是天级的。
    //
    // 背景（老大 00:28 亲自核对）：LongCat 是**一次性资源包用尽**，不是按自然日刷新的日额度。
    // 也就是说它不会自己恢复，只有「充值 / 换钥 / 平台活动补发」才会好。
    // 之前的 2 小时 → 8 小时 → 24 小时阶梯在实测中就是「每天白撞 3 次」——
    // 每次解禁都拿一个真实对话去撞 402，撞完再降级，正是老大说的「一用完就库库报错」。
    //
    // 现在：24 小时 → 3 天 → 7 天 → 30 天（封顶）。
    // 第 1 次仍给一天，是因为万一是临时限流/资源包刚好重置，一天内能自愈；
    // 第二次起就按「大概率真没钱」处理，最长 30 天才复测一次，日志彻底安静。
    // 充值后不用等：跑 `node scripts/model-chain-tiers.mjs clear provider:longcat`
    // 立刻解除隔离并把光标拉回链头（用它的 1M 窗口）。
    // opts.renew：隔离到期前的复测续期。只把 until 往后推一个 span，**不加罚**——
    // 与上面 ①③ 的注释口径一致（「已在隔离中就不要每轮加罚一次」）。
    // 2026-11-08 补「按日刷新的额度」：这类额度零点就回来了，旧版一律 24h 起步
    // （第 1 次）乃至 3/7/30 天（累犯），等于每天白闲一整份免费额度。
    // 只对**明确写了 daily / requests today / 今日请求数**的错误生效；
    // 余额不足、一次性资源包用尽（LongCat 402 Usage limit）仍走下面 24h→30d 阶梯，
    // 否则每天早上白撞一次 402。受保护 provider（hfapi）已在函数开头 return，不受影响。
    const dailyReset = ((typeof isDailyResetFailure === 'function' && isDailyResetFailure(why))
      || chainPolicy().dailyResetProviders.has(providerOf(tier)))
      && typeof adaptiveRegulateCfg === 'function' && adaptiveRegulateCfg().dailyWallAutoRelease;
    // 2026-12-08（B-3）：已在隔离期内的重复触错不重复加罚。
    // 现场：额度撞墙后 DSH 同一个回合会把同一档重试到 5/5，每一次都走到这里 →
    // 一次事故记成 3~5 次 strike，24 小时直接被抬到 7/30 天。
    // 社区口径（LiteLLM allowed_fails / 熔断器 open 态）：一次事故只计一次，
    // 计数随冷却窗口过期；续期必须由 opts.renew 显式声明（探针复测仍不可用）。
    const nowTs = Date.now();
    const alreadyUntil = Number(modelTierQuarantine.get(tier) || 0);
    if (alreadyUntil > nowTs && opts.renew !== true) {
      // 已有隔离可能是「模型级」，这次错误可能升级成「账号级」：范围判定仍补一次，但不加 strike。
      const verdict0 = resolveQuarantineScope(tier, why, { ...opts, rateOnly: opts.rateOnly === true || isRateOnly(why) });
      if (verdict0.promote) {
        const prov = providerOf(tier);
        if (Number(modelProviderQuarantine.get(prov) || 0) <= nowTs) quarantineProvider(prov, alreadyUntil, why);
      }
      // 日级额度零点就回来：把之前更长的隔离缩到零点，同样不加罚。
      if (dailyReset && alreadyUntil > nextMidnightTs()) {
        modelTierQuarantine.set(tier, nextMidnightTs());
        tierQuotaStrikes.set(tier, 1);
        saveModelChainState();
      }
      logThrottled(`requarantine:${tier}`, 60_000,
        `[modelChain] ${tier} 仍在隔离期（到 ${new Date(alreadyUntil).toLocaleString('zh-CN')}），本次是同一次事故的重复触错，不重复计罚（${String(why || '').slice(0, 70)}）`);
      return;
    }
    const strikes = dailyReset ? 1 : (opts.renew === true
      ? Math.max(1, Number(tierQuotaStrikes.get(tier) || 1))
      : (tierQuotaStrikes.get(tier) || 0) + 1);
    tierQuotaStrikes.set(tier, strikes);
    const STEPS = [24 * 3600_000, 3 * 86400_000, 7 * 86400_000, 30 * 86400_000];
    // 2026-12-18（社区口径：magpie-raccoon-auth 0.9.0 / agent2api providers/raccoon）：
    // 小浣熊 200108/200109 是「整号定性」的账号级风控，不是限流——冷却期内每重试一次
    // 都会被记成新的异常调用并延长封禁；实测 200109 为「几小时」（取 4h）、200108 封禁中位 388min（取 12h）。
    // 我们的通用阶梯首档 24h 会把一个 4 小时就能自愈的号白关一整天，故对这两个业务码单列时长。
    const whyStr = String(why || '');
    const raccoonRisk = providerOf(tier) === 'raccoon' && /200108|200109|ACCOUNT_RESTRICTED|账号暂时受限/.test(whyStr);
    const raccoonRiskSpan = /200108/.test(whyStr) ? 12 * 3600_000 : 4 * 3600_000;
    // 2026-12-18：Trae CN 的 `4011 上游配额未恢复` 有官方 Retry-After + 2 小时口径（见 config.json 的
    // _traeLocalRpmNote20261218），套通用阶梯首档 24h 等于白关一天；单列 2h，到期由探针复测。
    const traeRisk = providerOf(tier) === 'trae-local' && /4011|配额未恢复|上游配额/.test(whyStr);
    const span = raccoonRisk
      ? raccoonRiskSpan
      : traeRisk
        ? 2 * 3600_000
        : dailyReset
          ? Math.max(60_000, nextMidnightTs() - Date.now())
          : STEPS[Math.min(strikes - 1, STEPS.length - 1)];
    const until = Date.now() + span;
    modelTierQuarantine.set(tier, until);
    // ③ 连坐范围收窄：只有「账号级」才封整个 provider。
    //    模型级（该模型额度用完 / 单模型限流）只封这一档，同厂备胎继续可用。
    const provider = providerOf(tier);
    // 2026-12-01：改用统一策略表判定（见 resolveQuarantineScope）。原来这里内联三段正则，
    // 与 quarantineTierUntil/硬故障路径各一份，11-30 魔塔误封就是两份口径漂移的产物。
    const verdict = resolveQuarantineScope(tier, why, { ...opts, rateOnly: opts.rateOnly === true || isRateOnly(why) });
    const accountLevel = verdict.promote;
    if (accountLevel) quarantineProvider(provider, until, why);
    saveModelChainState();
    const human = span >= 86400_000 ? `${Math.round(span / 86400_000)} 天` : `${Math.round(span / 3600_000)} 小时`;
    log(`[modelChain] 档位 ${tier} 不可用（连续第 ${strikes} 次），静默 ${human} 后自动复测${accountLevel ? `；${provider} 账号级（${verdict.by}），同厂模型一并隔离` : `；仅此一档（${verdict.scope}/${verdict.by}），同厂其它模型照常可用`}（${String(why || '').slice(0, 70)}）`);
  }

  return { probeTierOnce, quarantineTier };
}
