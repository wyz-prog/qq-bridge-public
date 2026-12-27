// 整函数搬出：chainPolicy（80 行，原 src/bridge.js L13488~L13567）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createChainPolicy(deps) {
  const logThrottled = deps.logThrottled;
  const MODEL_CHAIN_CAP_FALLBACK_N = deps.MODEL_CHAIN_CAP_FALLBACK_N;
  const MODEL_ALL_FAIL_COOLDOWN_MS = deps.MODEL_ALL_FAIL_COOLDOWN_MS;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getCfg = deps.getCfg;
  const getChainPolicyCache = deps.getChainPolicyCache;
  const setChainPolicyCache = deps.setChainPolicyCache;

  function chainPolicy() {
    const raw = (getCfg().dsh && getCfg().dsh.modelChainPolicy) || {};
    const sig = JSON.stringify(raw);
    if (getChainPolicyCache().sig === sig && getChainPolicyCache().value) return getChainPolicyCache().value;
    const pos = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    const set = (v, d) => new Set((Array.isArray(v) && v.length ? v : d).map((x) => String(x)));
    const value = {
      restoreMs: pos(raw.restoreMs, 10 * 60_000),                 // 无探针佐证时，失败后多久才敢升档
      probeRestoreMs: pos(raw.probeRestoreMs, 3 * 60_000),        // 探针明确可用时，只需安静这么久
      probeMaxQuietMs: pos(raw.probeMaxQuietMs, 60 * 60_000),     // 反复失败后安静期封顶
      capFallbackN: pos(raw.capFallbackN, MODEL_CHAIN_CAP_FALLBACK_N),
      probeIntervalMs: pos(raw.probeIntervalMs, 20 * 60_000),
      // 每日探针请求硬上限（2026-11-29 老大：「模型账号维护好，一天不要发太多次请求」）。
      // 只数真正发出去的探针，skip/延后不算；到顶就停到次日零点，避免免费账号被探死。
      probeDailyLimit: pos(raw.probeDailyLimit, 500),
      demotedProbeIntervalMs: pos(raw.demotedProbeIntervalMs, 5 * 60_000), // 有会话被降级时加密探测
      // ── 低额度档的「慢速探测」（2026-11-11 22:20 新增）──────────────────
      // 事故现场：魔搭挂杂活链头后一直 429，日志写着「链头不可用 → 降级」永不恢复。
      // 根因不是它坏了，是**探针把它探死了**：降级复测定时器只要发现任一会话光标不在链头
      // （群聊撞 1305 时几乎天天如此），就把整轮探针压到 5 分钟一次 → 单档一天被探 288 次。
      // 魔搭这类「每日按次数计费」的免费档，288 次 1-token ping 就把当日额度吃光，
      // 于是它永远探不通、永远降级、探针继续加密——闭环死锁。
      // 解法：列进 slowProbeTiers 的档不参与降级加密，且常规轮也要隔 slowProbeIntervalMs 才探一次。
      slowProbeTiers: set(raw.slowProbeTiers, []),
      slowProbeIntervalMs: pos(raw.slowProbeIntervalMs, 60 * 60_000),
      allFailCooldownMs: pos(raw.allFailCooldownMs, MODEL_ALL_FAIL_COOLDOWN_MS),
      // 受保护 provider：额度能买/能充值，长隔离等于自断后路（老大 2026-11-04 明令 hf 不隔离）。
      protectedProviders: set(raw.protectedProviders, []),
      // 账号级共享额度的 provider：撞额度要连坐同账号其它模型。
      // 智谱免费档是按模型给额度的，连坐会把同厂备胎一起废掉——这正是滑到最低档的元凶之一。
      accountLevelProviders: set(raw.accountLevelProviders, ['bailian']),
      // ── 额度作用域策略的配置覆盖（2026-12-01 老大令「不同档位采取不同策略」）──────
      // 各 provider 的额度计量口径根本不同，一刀切两头错：403 就封厂 → 误伤同厂备胎
      // （11-30 魔塔实锤：GLM-5.2 撞墙把同厂还能出话的 Qwen3.5 一起封了 24h）；
      // 一律不封厂 → 真·账号耗尽后每分钟重撞（qoder code110 / 果办积分 / loomy 每日积分）。
      // 内置默认表见 QUOTA_SCOPE_TABLE；这里按需覆盖，键可以是 provider 名或全档名，
      // 值形如 { "scope": "hybrid|model|account", "providerLevelRe": "总池|余额" }（正则用字符串）。
      quotaScopePolicy: (raw.quotaScopePolicy && typeof raw.quotaScopePolicy === 'object') ? raw.quotaScopePolicy : {},
      // ── 明确「按自然日重置」的 provider（2026-11-11 22:30）────────────────
      // 这类 provider 的免费额度零点就回来了，隔离必须**对齐零点**，不能套 24h→3天→7天 阶梯。
      // 事故现场：魔搭 GLM-5.2 报 "You exceeded your current quota"（文案里没有 daily/today），
      // isDailyResetFailure 认不出来 → 落到一次性资源包专用的天级阶梯 → 累犯判 3 天，
      // 结果它明明零点就恢复，却被锁到 11/14，整整 50 小时用不上一份免费额度，
      // 杂活只能一路降级到 hfapi 把公益站额度烧掉 57%。
      // 注意：只列「确认每日重置」的；LongCat 那种一次性资源包**绝不能**放进来。
      dailyResetProviders: set(raw.dailyResetProviders, ['modelscope']),
      // ── PROBE_GATE ping 放行例外（2026-11-30 老大拍板，见 releaseTierQuarantine）──
      // 只列明确列出的档：credits 读不到真实余额（恒 -1）、却有大量赠送达日清零的 provider
      // 才有必要开这个口子；不列则仍按「长隔离 >2h 不允许 ping 提前放行」处理。
      pingReleaseTiers: set(raw.pingReleaseTiers, []),
      // ── 大上下文切小窗口的保护（老大 2026-11-04 要求）────────────────────
      // preferRatio：降级选档时，优先挑「窗口 ≥ 上下文 × 该比例」的档，别主动跳进装不下的窗口。
      // rotateRatio：实在装不下、且上下文是新窗口的这么多倍时，直接换新会话（压缩比太大，
      //   摘要质量崩、耗时也长），而不是让 DSH 硬压。
      contextPreferRatio: pos(raw.contextPreferRatio, 1.15),
      contextRotateRatio: pos(raw.contextRotateRatio, 2.5),
      // 上下文太小时不值得换本子（小会话换来换去只会让她忘事）。
      contextRotateMinTokens: pos(raw.contextRotateMinTokens, 60_000),
      // 群聊付费天花板（2026-11-04 老大要求）：group 会话绝不落到付费档。
      // 值为 { group: <索引数字 或 "provider/model" 字符串> }；字符串形式取该档（含）之前都算免费段。
      // 缺省 = 不限制（Infinity）。私聊不受影响，保留付费兜底。
      kindCeiling: (raw.kindCeiling && typeof raw.kindCeiling === 'object') ? raw.kindCeiling : {},
      // 付费档名单（供 kindCeiling 的 "before-paid" 定位免费段边界）。链重排也不会失效。
      paidTiers: Array.isArray(raw.paidTiers) ? raw.paidTiers.map((x) => String(x)) : [],
      // 付费 provider 兜底：以后往链里新增任何型号都自动被群聊排除，不用补名单。
      // 只放「整家都收费」的；hfapi 这类混合（hy3 免费 / glm-5.3 付费）必须用 paidTiers 点名。
      paidProviders: Array.isArray(raw.paidProviders) ? raw.paidProviders.map((x) => String(x)) : [],
      // 限免档到期自动撤（2026-11-04 老大：「限免的也先接上，等到付费了再去掉」）。
      // 到期日一到，这些档会从整条链里剔除，群聊/私聊都不再可用 —— 不用靠人记得撤。
      // limitedFreeExpiresAt 用 ISO 日期（如 "2027-11-04"，= 首次领取免费包后 1 年）。
      limitedFreeTiers: Array.isArray(raw.limitedFreeTiers) ? raw.limitedFreeTiers.map((x) => String(x)) : [],
      limitedFreeExpiresAt: (() => {
        const t = Date.parse(String(raw.limitedFreeExpiresAt || ''));
        return Number.isFinite(t) ? t : 0;
      })(),
    };
    setChainPolicyCache({ sig, value });
    if (sig !== '{}') logThrottled('chain-policy', 6 * 3600_000, `[modelChain] 已加载策略：${sig}`);
    return value;
  }

  return chainPolicy;
}
