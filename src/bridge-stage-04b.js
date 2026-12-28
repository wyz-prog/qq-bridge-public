import { createResolveQuarantineScope } from './bridge-resolve-quarantine-scope.js';
import { resolveQuarantineScope as resolveQuotaScopePolicy, isRateOnlyFailure as isRateOnly } from './quota-scope-policy.js';
import { providerOf, nextLocalMidnight } from './bridge-pure-utils-misc.js';
import { default as path } from 'node:path';
import { createOfficeAceSessionValue } from './bridge-office-ace-session-value.js';
import { default as os } from 'node:os';
import { default as fs } from 'node:fs';
import { createOfficeAceLiveCredits } from './bridge-office-ace-live-credits.js';
import { officeAceLocalGet } from './bridge-io-utils.js';
import { huaweiCachedCredits } from './bridge-islands-peel-1.js';
import { createLingxiCheckin } from './checkin-orchestrator.js';
import { log, logThrottled } from './bridge-log.js';
import { createCheckinDomains } from './checkin-domains.js';
import { execFile } from 'node:child_process';
import { decide, stampSaysDone, utc8DayKey, notaskBeforeWindow, msUntilNextDailyWindow, BOOT_DELAY_MS, CHECKIN_TICK_MS } from './teleagent-checkin-schedule.mjs';
import { decide as doubaoDecide, classifyFailure as doubaoClassifyFailure, stampSaysDone as doubaoStampSaysDone, utc8DayKey as doubaoUtc8DayKey, isVisitBlocked as doubaoIsVisitBlocked, msUntilNextDailyWindow as doubaoMsUntilNextDailyWindow, BOOT_DELAY_MS as DOUBAO_BOOT_DELAY_MS, PATROL_MS as DOUBAO_PATROL_MS } from './doubao-checkin-schedule.mjs';
import { createApplyPinnedChain } from './bridge-apply-pinned-chain.js';
import { createTightenChainRate } from './bridge-tighten-chain-rate.js';
import { createTightenProviderConcurrency } from './bridge-tighten-provider-concurrency.js';
import { providerCapPenalty, tierCapPenalty, sessionModelCache, recentTierFailKeys, allFailStreak, modelFailureCooldown, allFailTimers, modelChainCursor, rateMovedAt, concurrencyMovedAt, sessionModelReadCache } from './bridge-state.js';
import { createTightenTierConcurrency } from './bridge-tighten-tier-concurrency.js';
import { createResolveSessionModel } from './bridge-session-model.js';
import { createDetectManualModelChange } from './bridge-detect-manual-model-change.js';
import { readAppliedBaseline } from './bridge-islands-peel-2.js';
import { createReconcileDynamicTier } from './bridge-reconcile-dynamic-tier.js';
import { createAdaptiveRegulateCfg } from './bridge-adaptive-regulate-cfg.js';
import { createNoteReactiveFailure } from './bridge-note-reactive-failure.js';
import { createOtherFailureKeysOf } from './bridge-other-failure-keys-of.js';
import { createAttributeFailureTier } from './bridge-attribute-failure-tier.js';
import { createParkOnAllFailed } from './bridge-park-on-all-failed.js';
import { createTierConcurrencyLimit } from './bridge-tier-concurrency-limit.js';
import { createProviderConcurrencyLimit } from './bridge-provider-concurrency-limit.js';
import { createProviderLoadSnapshot } from './bridge-provider-load-snapshot.js';
import { createTierLoadSnapshot } from './bridge-tier-load-snapshot.js';
import { createSmartRegulateCfg } from './bridge-smart-regulate-cfg.js';
import { SMART_REGULATE_DEFAULTS } from './bridge-pure.js';
import { createQuotaRatioOf } from './bridge-quota-ratio-of.js';
import { createDesktopPickerStatus } from './bridge-desktop-picker-status.js';
import { createChainIndexForContext } from './bridge-chain-index-for-context.js';
import { createAvoidRateLimitedTier } from './bridge-avoid-rate-limited-tier.js';
import { createAvoidSaturatedTier } from './bridge-avoid-saturated-tier.js';
import { createLoadManualPins } from './bridge-load-manual-pins.js';
import { createSetManualPin } from './bridge-set-manual-pin.js';
import { createReadSessionModel } from './bridge-read-session-model.js';
import { createDynamicCatalogGroups } from './bridge-dynamic-catalog-groups.js';
import { unwrap } from './dsh/dsh-client.js';
import { createRaccoonOfficialModels } from './bridge-raccoon-official-models.js';
import { createLoadQuotaMonitorState } from './bridge-load-quota-monitor-state.js';
import { createReadRaccoonCredential } from './bridge-read-raccoon-credential.js';
import { default as yaml } from 'js-yaml';
// 阶段函数：runStage04b（原 D:/qq-bridge-split/src/bridge-stage-04.js L600~L1120，共 521 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage04b(__ctx) {
  const { scope } = __ctx;
function isModelSideReject(text) {
    const s = String(text ?? '');
    return scope.isTierQuotaExhausted(s) || scope.isTierThrottled(s) || scope.isTierHardFail(s) || scope.isAccountGatedTier(s)
      || scope.isTransportFailure(s)
      || scope.isCapacityErrorMsg(s) || scope.isModelRouteErrorMsg(s);
  }
  scope.isModelSideReject = isModelSideReject;
  // 函数体已搬到 src/bridge-is-tier-quarantined.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.isTierQuarantinedImpl = null;
  // isTierQuarantined 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 链上「这一档现在能不能用」的唯一判据，别在别处各写一套。
  // isTierBlocked 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 「明确的账号级」故障文本：余额没了 / 欠费 / 密钥失效。
  // 只有这几类才允许把整个 provider 一起隔离；「该模型额度用完」「访问量过大」都是模型级，
  // 连坐会把同厂还能用的备胎一起废掉（2026-11-04 实测：一次 4.7 耗尽 → 整个智谱被关一天
  // → 光标直接滑到链尾）。
  // 「日级硬墙」：当天不可恢复，只有次日重置（或换 key / 充值）才会好。
  // 和「分钟级限流」分开处理是 11-04 最大的省额度改动——旧版把 700/700 也当限流，
  // 2 分钟后就放行，一小时撞几十次，一晚上白撞近 600 次。
  // 2026-11-20 补 qoder：`429 ... code 110 "Billing daily count exceeded"` 是**日计数硬墙**
  // （不是分钟级限流），但旧判据只认 daily request(s)，于是被 RATE_ONLY 的 `\b429\b` 拦成
  // 60s 短冷却 → 每分钟重撞、探针一 ping 通过就解禁回链首 → 群聊整段「本轮运行失败」。
  // DAILY_HARD_RE 已移入 src/quota-scope-policy.js（与 RATE_ONLY 同处，供审计脚本共用）。
  // 账号级文案正则已移入 src/quota-scope-policy.js（与策略表同处，供审计脚本共用）。
  // ── 额度作用域判定（2026-12-01）────────────────────────────────────────────
  // 规则本体在 src/quota-scope-policy.js（纯函数，审计脚本共用同一份，杜绝三处漂移）。
  // 这里只做上下文注入：档位→provider、config 覆盖、保护名单、限流/模型级文案判断。
  // 事实口径与各 provider 的作用域声明见该文件头部注释（含 12-01 查证结论）。
  // 函数体已搬到 src/bridge-resolve-quarantine-scope.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let resolveQuarantineScopeImpl = null;
  function resolveQuarantineScope(...args) {
    if (!resolveQuarantineScopeImpl) resolveQuarantineScopeImpl = createResolveQuarantineScope({ resolveQuotaScopePolicy: resolveQuotaScopePolicy, providerOf: providerOf, isRateOnly: isRateOnly, chainPolicy: scope.chainPolicy, MODEL_SCOPED_QUOTA_RE: scope.MODEL_SCOPED_QUOTA_RE });
    return resolveQuarantineScopeImpl(...args);
  }
  scope.resolveQuarantineScope = resolveQuarantineScope;
  // ── MODEL_SCOPED_QUOTA（2026-11-11 18:30，私聊「不理人」的根因）─────────────
  // 「额度类错误按同账号连坐」只对**账号级**额度成立。上游按单模型报的错只说明这一档不能用：
  //   · paid_pool_insufficient —— 这个模型的付费池没钱（同厂别的模型可能还有额度）；
  //   · model_not_found / is not available on this endpoint —— 这个模型的下游别名挂了。
  // 现场 2026-11-11 18:14：hfapi/qwen3.8-flash 402（paid_pool_insufficient）被当成账号级，
  // 连坐把 hfapi/hy3、hy4、glm-5.3-flash 一起冷却 15 分钟；而私聊链另外三档都在隔离期
  // → advanceModelChain 判「往后无可用档」→ park 5 分钟 → 老大看到的就是「私聊报错/不理人」。
  // 修：模型级额度/下线错误只冷却它自己，不做同厂连坐（同厂备胎的可用性交给探针）。
  scope.MODEL_SCOPED_QUOTA_RE = /paid_pool_insufficient|model_not_found|is not available on this endpoint|no provider supported|model.?not.?(found|available)|模型不存在|不支持该模型/i;
  // ── RATE_ONLY（2026-11-11 19:00，群聊「纯智谱」上线后踩到）──────────────────
  // 智谱 1305「该模型当前访问量过大，请您稍后再试」是**模型级过载/限流**，不是额度耗尽。
  // 它该走 coolDownTier（分钟级退避），绝不该变成 provider 级长隔离 ——
  // 现场：群聊链收敛成纯智谱后，1305 让 providerQuarantine.zhipu 被封到 23:47，
  // 整条群聊链（4 档全是智谱）瞬间全哑，等于「一撞限流就全员停摆」。
  // 同理适用于 rate limit / too many requests / 429 的纯限流文案。
  // 2026-12-01 补 1302：智谱 1302「您当前并发数过高」是**账号级限速**，不是额度耗尽。
  // 它也不该封厂 24h——封了整家等于把同厂所有还能用的档一起停掉；正确动作是
  // coolDownTier + tightenProviderConcurrency（压账号并发），放行后自然恢复。
  // RATE_ONLY_RE 与 isRateOnly 已移入 src/quota-scope-policy.js（与额度策略同处，
  // 审计脚本用同一份判定，避免「脚本说该封、线上却没封」这种漂移）。


  // 限流：指数退避后自动放行。连续被限流的档位退避越来越长，避免对着一个
  // 「每分钟 8 次」的硬限流死磕——这正是 hfapi 与智谱免费档的常态。
  // 2026-12-11（A 方案缺口补丁）：把「聚合网关档」和「单模型档」分开罚。
  // gwchat/private 是一条多档链的别名，网关内部自己换档、自己重试。
  // 它回 5xx 的真实含义是「这一轮把链上各档都试完了」，不是「这一档本身坏了」。
  // 按单档故障去隔离 / 指数冷却，等于把唯一稳定入口封 5 分钟；会话随即被推到链上裸档，
  // 裸档（ofm kilo 聚合）一超时就是「全链回绕仍无可用档」→ 本轮直接中断。
  // 现场：12-11 00:41:37 private 中断，00:46:38 才「冷却结束，回到 gwchat/private」。
  const GATEWAY_TIER_PROVIDERS = new Set(
    (Array.isArray(scope.cfg?.dsh?.gatewayTiers) ? scope.cfg.dsh.gatewayTiers : ['gwchat']).map(String)
  );
  scope.GATEWAY_TIER_COOLDOWN_MS = 30_000;
  function isGatewayChainTier(tier) {
    const p = String(tier || '').split('/')[0];
    return !!p && GATEWAY_TIER_PROVIDERS.has(p);
  }
  scope.isGatewayChainTier = isGatewayChainTier;

  // 函数体已搬到 src/bridge-cool-down-tier.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.coolDownTierImpl = null;
  // coolDownTier 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // ══════════ 额度主动监测（2026-11-04，老大要求「检测 token 剩余量，没余量就自动隔离」）══════════
  //
  // 为什么不能只在失败后降级：那样每次都要**拿一个真实对话去撞墙**——用户看到的是
  // 「说话没人回」+ 日志一串 402，正是老大说的「一用完就库库报错」。
  // 主动监测把探测成本压到 1 个 token，并且能在余额见底前就把档位摘掉。
  //
  // 各家余额能力是逐个探过的（别凭印象改）：
  //   hfapi   → GET /v1/usage 返回 limits.daily_tokens_limit + today.tokens，能精确算 ✅
  //   longcat → /v1/{usage,quota,balance,dashboard/billing/*} 全 404，key 查不到余额
  //   zhipu   → /v4/usage 404，余额只在 web 后台（要登录 cookie）
  //   bailian → /api/v1/{usage,quota} 404，余额只在阿里云控制台
  // 网页后台能看数字，但不适合当长期信号源：会话会过期、页面会改版、浏览器一关就瞎。
  // 所以只拿它做人工核对，实时判定靠下面两条：
  //
  //   ① usage 档（hfapi）：真读数字。日额度用掉 98% → 隔离到次日 00:05（日额度按天重置）；
  //      90%~98% 只告警不隔离——留缓冲，别刚过 90% 就把主力掐了。
  //   ② ping 档（其余三家）：发 `max_tokens=1`、内容 "1" 的极廉请求，只判「还能不能用」。
  //      额度类 → 立刻隔离；**成功 → 自动解除隔离 + 清零撞墙计数 + 光标拉回链头**，
  //      所以充完值最多一小时自动复活，不用手动清状态文件。
  //
  // 成本：每小时 1 请求/provider、1 个 token，比拿对话撞墙便宜几个数量级。
  scope.QUOTA_MONITOR_PATH = path.join(scope.STATE_DIR, 'quota-monitor.json');
  // usage 型：能精确读到日额度用量的（目前只有 hfapi）
  scope.QUOTA_USAGE_PROBES = [
    { provider: 'hfapi', keyEnv: 'HFAPI_API_KEY', url: 'https://hfapi.cloud/v1/usage' },
  ];
  scope.QUOTA_USAGE_WARN_RATIO = 0.9; // 用掉九成 → 告警
  scope.QUOTA_USAGE_BLOCK_RATIO = 0.98; // 用掉 98% → 降级（受保护 provider 只冷却不隔离）
  /**
   * 2026-11-04 新增「池兜底」判定。
   *
   * 事故现场：hfapi 的 /v1/usage 返回 daily_tokens_limit=1800万、today.tokens=5020万，
   * 比例 279% → 探针判 quota → 把 hfapi 三档全隔离、踢出链头。
   * 但用户看板写着「今日额度用完后自动从这里扣，不会过期」，累计池还剩 2325 万 token，
   * 而且接口 HTTP 200、请求照样成功。也就是说：**日额度用完 ≠ 不能用**，
   * 只是超出部分改从累计池扣。把它判死等于凭空废掉一个还能用的免费源。
   *
   * 所以对这类「日额度 + 累计池」双轨计费的 provider，超额只标 pool（降速使用），
   * 不隔离、不降级；真没池了会表现为 402/余额不足，那时候才由 quota 分支接管。
   */
  // 2026-12-05 清理：原写死 ['hfapi']。hfapi 已从 DSH 链摘除，改为从 config 声明式读取，
  // 默认空集（没有任何 provider 享受累计池豁免）；要恢复该语义须在 config 显式列出。
  scope.QUOTA_POOL_BACKED_PROVIDERS = new Set(
    (Array.isArray(scope.cfg.dsh?.modelChainPolicy?.quotaPoolBackedProviders)
      ? scope.cfg.dsh.modelChainPolicy.quotaPoolBackedProviders : []).map(String)
  );
  // 2026-11-13：累计池豁免必须有绝对上限。
  // 11-09 给 hfapi 开豁免的依据是「当天 107.9%（755/700）时 1-token 实测仍返回 200」，
  // 那只证明「轻微超额不阻断」，不等于「可以无限超额」。今天 22:07 已到 241.7%
  // （1692/700），站点开始连续回 402（「付费池、签到池与累计池均为空」）——
  // 超额额度是会被吃空的，只是不提前报错而已。超过 1.5 倍一律按硬墙冷却，
  // 否则一天白打上千次请求，把当天额度提前烧光，群里反而没人回得上话。
  scope.QUOTA_REQ_HARDCAP_RATIO = 1.5;
  // ping 型：发 1 个 token 只判「还能不能用」。按 provider 给端点，按**档位**发请求。
  // 2026-11-04 深度优化：旧版一个 provider 只探第一个模型，于是「智谱 4.7 用完但 4.5 还有」
  // 会被判成整个智谱没了——升档评估随之保守，光标沉在链尾上不来。改成逐档探、逐档恢复。
  // 2026-12-01：插件型 provider 名单（与 scripts/verify-model-onboard.mjs 的 PLUGIN_PROVIDER_PLUGINS 同口径）。
  // 这些 provider 由 DSH 插件在运行期注册，桥接侧没有可直连的厂商端点 → 只能借 DSH 会话跑一轮
  // （见 pluginSessionChat）。原来只有 qoder 走这条路，raccoon / teleagent / dumate 每轮被判
  // no-endpoint 白跳一次，杂活链 11 档里实际只有 6 档能用。
  // 2026-12-18：补 wps-lingxi。体检表 PLUGIN_PROVIDER_PLUGINS 早把它当插件代理档（dsh-connect-lingxi），
  // 运行时名单却漏收 → 网关走通用端点兜底恒判 no-endpoint。灵犀真实对话走宿主适配器的 WS 事件协议，
  // 桥接侧不重写直连，复用宿主适配器出话。若会话 modelCatalog 选不到该模型，清回本名单即回滚。
  scope.PLUGIN_PROXY_PROVIDERS = new Set(['qoder', 'raccoon', 'teleagent', 'dumate', 'wps-lingxi']);


  // 2026-12-15：WorkBuddy 四号本地代理端口表（/srv/WorkBuddy2API，一账号一端口，
  // 由 scripts/workbuddy-proxy-guard.mjs 托管 + 预热）。可用 WORKBUDDY_PROXY_PORTS 覆盖。
  // 目的：让链里的 workbuddy 档真能连上——此前它既没有桥接端点（no-endpoint），
  // DSH 侧也没有 workbuddy provider（只有签到插件，probe 报 model-unavailable），
  // 两条路都不通，挂进链等于挂死档、一分积分也消耗不掉。
  // workbuddyProxyPorts 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 号序轮转游标：不能每次都从 8787 起——实测 8787/8788 常处于冷启动或令牌过期，
  // 固定从 1 号起会让好号（8789/8790）永远排在两个坏号后面，白白吃掉整段预算（15:1x 一次 503 用了 62s）。
  scope.workbuddyPortCursor = 0;

  // 2026-11-13 04:25：router 组合是 DSH 自己的动态供应商，没有厂商网址/密钥。
  // 杂活链网关与 1-token 探针共用这两个 helper：每次动态取 cfg.dsh.baseUrl
  //（DSH 重启换端口时 mux 会就地回写），绝不缓存，否则压缩会全打在旧端口上。
  // routerV1Endpoint 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-router-v1-headers.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.routerV1HeadersImpl = null;
  // routerV1Headers 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 健康标记（2026-11-15）：连续失败 3 次就临时降级 20 分钟，别再每次白等 45 秒。
  // 必须落盘：桥接重启后如果标记丢了，等于每次重启都要重新撞满 3 次失败。
  scope.PLUGIN_PROXY_HEALTH_FILE = path.join(scope.STATE_DIR, 'plugin-proxy-health.json');
  scope.PLUGIN_PROXY_FAILS_TO_DEMOTE = 3;
  scope.PLUGIN_PROXY_DEMOTE_MS = 20 * 60_000;
  scope.pluginProxyHealth = null;

  // 函数体已搬到 src/bridge-plugin-proxy-health-load.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pluginProxyHealthLoadImpl = null;
  // pluginProxyHealthLoad 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-plugin-proxy-health-save.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pluginProxyHealthSaveImpl = null;
  // pluginProxyHealthSave 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // pluginProxyHealthState 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-plugin-proxy-mark-ok.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pluginProxyMarkOkImpl = null;
  // pluginProxyMarkOk 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-plugin-proxy-mark-fail.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pluginProxyMarkFailImpl = null;
  // pluginProxyMarkFail 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.pluginProxyWorkspaceId = null;

  // 函数体已搬到 src/bridge-plugin-proxy-workspace.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pluginProxyWorkspaceImpl = null;
  // pluginProxyWorkspace 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 函数体已搬到 src/bridge-plugin-session-chat.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pluginSessionChatImpl = null;
  // pluginSessionChat 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ══ 码道 / 果办 的积分缓存（2026-11-15）════════════════════════════════════
  // 两家都没有公开余额接口，但 dsh-huawei-connect 插件会定期把读数落到
  // `~/.dsh/.huawei-connect/{codearts,officeace}-credits-cache.json`：
  //   · 码道：插件用华为云凭据查云 API（缓存 5 分钟内刷新）；
  //   · 果办：插件走**本机客户端控制面**（https://127.0.0.1:3004 / 3003 + oc_sid cookie），
  //     客户端没开就只能读到旧缓存 —— 这正是「插件面板显示不可用」的根因。
  // 这里只读缓存报数字，kind 仍是 skip：缓存证明不了链路活着，不能拿它解隔离。

  // ── 果办实时积分：直接读本机客户端（2026-11-15 老大要求「读本地」）──
  // 客户端控制面：https://127.0.0.1:3004（或 3003），cookie `oc_sid=<会话值>`。
  // 会话值由 `~/.office-claw/session.cookie` 里 DPAPI(CurrentUser) 加密的 JSON 提供，
  // 只能靠 PowerShell 调 ProtectedData 解 —— 和插件 dsh-huawei-connect 的做法一致。
  // 客户端没开时这一步必然失败，调用方回落读插件缓存。
  const OA_SESSION_MARKER = 'OC-DPAPI-1';
  const OA_DECRYPT_B64 = Buffer.from(`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$path = $env:DSH_HUAWEI_COOKIE_FILE
if ([string]::IsNullOrEmpty($path) -or -not (Test-Path -LiteralPath $path)) { 'MISSING'; exit }
$lines = @(Get-Content -LiteralPath $path)
$payload = ''
foreach ($line in $lines) {
  $trimmed = $line.Trim()
  if ($trimmed -eq '' -or $trimmed -eq 'OC-DPAPI-1') { continue }
  $payload = $trimmed
  break
}
if ([string]::IsNullOrEmpty($payload)) { 'MISSING'; exit }
$bytes = [Convert]::FromBase64String($payload)
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')
[Convert]::ToBase64String($plain)
`, 'utf16le').toString('base64');
  let oaSessionCache = { value: '', expiresAt: 0 };
  // 函数体已搬到 src/bridge-office-ace-session-value.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let officeAceSessionValueImpl = null;
  async function officeAceSessionValue(...args) {
    if (!officeAceSessionValueImpl) officeAceSessionValueImpl = createOfficeAceSessionValue({ path: path, os: os, fs: fs, OA_SESSION_MARKER, OA_DECRYPT_B64, getOaSessionCache: () => oaSessionCache, setOaSessionCache: (v) => { oaSessionCache = v; } });
    return officeAceSessionValueImpl(...args);
  }
  // 函数体已搬到 src/bridge-office-ace-live-credits.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let officeAceLiveCreditsImpl = null;
  async function officeAceLiveCredits(...args) {
    if (!officeAceLiveCreditsImpl) officeAceLiveCreditsImpl = createOfficeAceLiveCredits({ officeAceLocalGet: officeAceLocalGet, huaweiCachedCredits: huaweiCachedCredits, officeAceSessionValue });
    return officeAceLiveCreditsImpl(...args);
  }
  scope.officeAceLiveCredits = officeAceLiveCredits;
  // ══ 灵犀插件动作（2026-11-19）════════════════════════════════════════════
  // 插件 v0.0.15 的自动签到藏在「有界面在读」的轮询里（retain() 全包没有调用方），
  // 所以 DSH 面板不开时它压根不跑 —— 用户看到的就是「自动签到老是失败/没签」。
  // 桥接侧自己补一个每日兜底：先 refresh 看登录态与今日状态，未签才发 claim（幂等）。
  // claim-checkin 对「今日已签」不会重复写上游，只回 done，因此定时重试是安全的。
  // 精简批次 A-2：这三个是共享底层能力（面板 14154/14163/14186、手动签到 14845/14859
  // 都在用），函数声明提升保证前面的调用点可用；只把定时编排壳外移，底层留在原地。
  scope.LINGXI_AUTO_FILE = path.join(scope.STATE_DIR, 'lingxi-auto-checkin.json');
  // 函数体已搬到 src/bridge-lingxi-plugin-action.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.lingxiPluginActionImpl = null;
  // lingxiPluginAction 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // readLingxiAuto 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // writeLingxiAuto 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 精简批次 A-2（2026-12-10）：灵犀签到域编排实现外移到 checkin-orchestrator.js。
  // 绞杀者模式 Asset Capture——这里保留入口薄包装，外部调用点零改动；
  // 依赖显式注入，getBaseUrl 用 getter 以跟住 config.json 热重载。
  const lingxiCheckin = createLingxiCheckin({
    dirname: scope.__dirname, readJsonSafe: scope.readJsonSafe, log: log, logThrottled: logThrottled,
    pluginAction: scope.lingxiPluginAction, readLingxiAuto: scope.readLingxiAuto, writeLingxiAuto: scope.writeLingxiAuto,
  });

  function scheduleLingxiAutoCheckin() { return lingxiCheckin.schedule(); }
  scope.scheduleLingxiAutoCheckin = scheduleLingxiAutoCheckin;

  // ══ 精简批次 A-2b（2026-12-10）：5 个签到域编排壳外移 → checkin-domains.js ══
  // 绞杀者模式 Asset Capture：实现搬到工厂，下面只留同名薄包装（调度调用点零改动）。
  // 辅助函数（teleagent-checkin-schedule.mjs / doubao-checkin-schedule.mjs）已在顶部 import，这里注入。
  scope.checkinDomains = createCheckinDomains({
    readJsonSafe: scope.readJsonSafe, log: log, logThrottled: logThrottled, execFile: execFile,
    decide: decide, stampSaysDone: stampSaysDone, utc8DayKey: utc8DayKey, notaskBeforeWindow: notaskBeforeWindow,
    msUntilNextDailyWindow: msUntilNextDailyWindow, BOOT_DELAY_MS: BOOT_DELAY_MS, CHECKIN_TICK_MS: CHECKIN_TICK_MS,
    doubaoDecide: doubaoDecide, doubaoClassifyFailure: doubaoClassifyFailure, doubaoStampSaysDone: doubaoStampSaysDone, doubaoUtc8DayKey: doubaoUtc8DayKey,
    doubaoIsVisitBlocked: doubaoIsVisitBlocked, doubaoMsUntilNextDailyWindow: doubaoMsUntilNextDailyWindow, DOUBAO_BOOT_DELAY_MS: DOUBAO_BOOT_DELAY_MS, DOUBAO_PATROL_MS: DOUBAO_PATROL_MS,
    teleagentBanned: () => (scope.cfg?.dsh?.modelChainPolicy?.bannedTiers || [])
      .some((b) => b && b.provider === 'teleagent'),
  });

  function scheduleTeleagentAutoCheckin() { return scope.checkinDomains.teleagent.schedule(); }
  scope.scheduleTeleagentAutoCheckin = scheduleTeleagentAutoCheckin;

  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
function applyPinnedChain(...args) {
    if (!scope.applyPinnedChainImpl) scope.applyPinnedChainImpl = createApplyPinnedChain({ manualPinOf: scope.manualPinOf, cfg: scope.cfg });
    return scope.applyPinnedChainImpl(...args);
  }
  scope.applyPinnedChain = applyPinnedChain;
function tightenChainRate(...args) {
    if (!scope.tightenChainRateImpl) scope.tightenChainRateImpl = createTightenChainRate({ providerOf: providerOf, logThrottled: logThrottled, chainRate: scope.chainRate, cfg: scope.cfg });
    return scope.tightenChainRateImpl(...args);
  }
  scope.tightenChainRate = tightenChainRate;
function tightenProviderConcurrency(...args) {
    if (!scope.tightenProviderConcurrencyImpl) scope.tightenProviderConcurrencyImpl = createTightenProviderConcurrency({ providerCapPenalty: providerCapPenalty, logThrottled: logThrottled, providerConcurrencyLimit: scope.providerConcurrencyLimit, tightenedConcurrencyLimit: scope.tightenedConcurrencyLimit, TIER_CONCURRENCY_PENALTY_MS: scope.TIER_CONCURRENCY_PENALTY_MS });
    return scope.tightenProviderConcurrencyImpl(...args);
  }
  scope.tightenProviderConcurrency = tightenProviderConcurrency;
function tightenTierConcurrency(...args) {
    if (!scope.tightenTierConcurrencyImpl) scope.tightenTierConcurrencyImpl = createTightenTierConcurrency({ tierCapPenalty: tierCapPenalty, logThrottled: logThrottled, tierConcurrencyLimit: scope.tierConcurrencyLimit, tightenedConcurrencyLimit: scope.tightenedConcurrencyLimit, TIER_CONCURRENCY_PENALTY_MS: scope.TIER_CONCURRENCY_PENALTY_MS });
    return scope.tightenTierConcurrencyImpl(...args);
  }
  scope.tightenTierConcurrency = tightenTierConcurrency;
function resolveSessionModel(...args) {
    if (!scope.resolveSessionModelImpl) scope.resolveSessionModelImpl = createResolveSessionModel({ log: log, resolveModelChain: scope.resolveModelChain, chainIndexForContext: scope.chainIndexForContext, avoidSaturatedTier: scope.avoidSaturatedTier, avoidRateLimitedTier: scope.avoidRateLimitedTier, isGatewayChainTier: scope.isGatewayChainTier, cfg: scope.cfg , REASONING_EFFORT_DEFAULT: scope.REASONING_EFFORT_DEFAULT, normalizeReasoningEffort: scope.normalizeReasoningEffort});
    return scope.resolveSessionModelImpl(...args);
  }
  scope.resolveSessionModel = resolveSessionModel;
function manualPinOf(key) {
    if (!key) return null;
    const pin = scope.loadManualPins()[key];
    if (!pin || !pin.provider || !pin.model) return null;
    return Number(pin.until) > Date.now() ? pin : null;
  }
  scope.manualPinOf = manualPinOf;
async function detectManualModelChange(...args) {
    if (!scope.detectManualModelChangeImpl) scope.detectManualModelChangeImpl = createDetectManualModelChange({ readAppliedBaseline: readAppliedBaseline, sessionModelCache: sessionModelCache, readSessionModel: scope.readSessionModel, manualPinOf: scope.manualPinOf, setManualPin: scope.setManualPin });
    return scope.detectManualModelChangeImpl(...args);
  }
  scope.detectManualModelChange = detectManualModelChange;
async function reconcileDynamicTier(...args) {
    if (!scope.reconcileDynamicTierImpl) scope.reconcileDynamicTierImpl = createReconcileDynamicTier({ logThrottled: logThrottled, dynamicCatalogGroups: scope.dynamicCatalogGroups, raccoonOfficialModels: scope.raccoonOfficialModels, DYNAMIC_CATALOG_PROVIDERS: scope.DYNAMIC_CATALOG_PROVIDERS , withTimeout: scope.withTimeout});
    return scope.reconcileDynamicTierImpl(...args);
  }
  scope.reconcileDynamicTier = reconcileDynamicTier;
function adaptiveRegulateCfg(...args) {
    if (!scope.adaptiveRegulateCfgImpl) scope.adaptiveRegulateCfgImpl = createAdaptiveRegulateCfg({ cfg: scope.cfg, ADAPTIVE_REGULATE_DEFAULTS: scope.ADAPTIVE_REGULATE_DEFAULTS });
    return scope.adaptiveRegulateCfgImpl(...args);
  }
  scope.adaptiveRegulateCfg = adaptiveRegulateCfg;
function noteReactiveFailure(...args) {
    if (!scope.noteReactiveFailureImpl) scope.noteReactiveFailureImpl = createNoteReactiveFailure({ recentTierFailKeys: recentTierFailKeys, adaptiveRegulateCfg: scope.adaptiveRegulateCfg });
    return scope.noteReactiveFailureImpl(...args);
  }
  scope.noteReactiveFailure = noteReactiveFailure;
function otherFailureKeysOf(...args) {
    if (!scope.otherFailureKeysOfImpl) scope.otherFailureKeysOfImpl = createOtherFailureKeysOf({ recentTierFailKeys: recentTierFailKeys, adaptiveRegulateCfg: scope.adaptiveRegulateCfg });
    return scope.otherFailureKeysOfImpl(...args);
  }
  scope.otherFailureKeysOf = otherFailureKeysOf;
function attributeFailureTier(...args) {
    if (!scope.attributeFailureTierImpl) scope.attributeFailureTierImpl = createAttributeFailureTier({ fingerprintProviderOf: scope.fingerprintProviderOf });
    return scope.attributeFailureTierImpl(...args);
  }
  scope.attributeFailureTier = attributeFailureTier;
function parkOnAllFailed(...args) {
    if (!scope.parkOnAllFailedImpl) scope.parkOnAllFailedImpl = createParkOnAllFailed({ allFailStreak: allFailStreak, modelFailureCooldown: modelFailureCooldown, logThrottled: logThrottled, allFailTimers: allFailTimers, modelChainCursor: modelChainCursor, log: log, chainPolicy: scope.chainPolicy, resolveModelChain: scope.resolveModelChain, isTierBlocked: scope.isTierBlocked , saveModelChainState: scope.saveModelChainState, modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; } });
    return scope.parkOnAllFailedImpl(...args);
  }
  scope.parkOnAllFailed = parkOnAllFailed;
function tierConcurrencyLimit(...args) {
    if (!scope.tierConcurrencyLimitImpl) scope.tierConcurrencyLimitImpl = createTierConcurrencyLimit({ tierCapPenalty: tierCapPenalty, cfg: scope.cfg, TIER_CONCURRENCY_DEFAULT: scope.TIER_CONCURRENCY_DEFAULT });
    return scope.tierConcurrencyLimitImpl(...args);
  }
  scope.tierConcurrencyLimit = tierConcurrencyLimit;
function providerConcurrencyLimit(...args) {
    if (!scope.providerConcurrencyLimitImpl) scope.providerConcurrencyLimitImpl = createProviderConcurrencyLimit({ providerCapPenalty: providerCapPenalty, cfg: scope.cfg });
    return scope.providerConcurrencyLimitImpl(...args);
  }
  scope.providerConcurrencyLimit = providerConcurrencyLimit;
function providerLoadSnapshot(...args) {
    if (!scope.providerLoadSnapshotImpl) scope.providerLoadSnapshotImpl = createProviderLoadSnapshot({ tierLoadSnapshot: scope.tierLoadSnapshot });
    return scope.providerLoadSnapshotImpl(...args);
  }
  scope.providerLoadSnapshot = providerLoadSnapshot;
function tierLoadSnapshot(...args) {
    if (!scope.tierLoadSnapshotImpl) scope.tierLoadSnapshotImpl = createTierLoadSnapshot({ modelChainCursor: modelChainCursor, resolveModelChain: scope.resolveModelChain, turnLastEventAt: scope.turnLastEventAt, TIER_CONCURRENCY_ACTIVE_MS: scope.TIER_CONCURRENCY_ACTIVE_MS , state: scope.state});
    return scope.tierLoadSnapshotImpl(...args);
  }
  scope.tierLoadSnapshot = tierLoadSnapshot;
function smartRegulateCfg(...args) {
    if (!scope.smartRegulateCfgImpl) scope.smartRegulateCfgImpl = createSmartRegulateCfg({ SMART_REGULATE_DEFAULTS: SMART_REGULATE_DEFAULTS, cfg: scope.cfg });
    return scope.smartRegulateCfgImpl(...args);
  }
  scope.smartRegulateCfg = smartRegulateCfg;
function quotaRatioOf(...args) {
    if (!scope.quotaRatioOfImpl) scope.quotaRatioOfImpl = createQuotaRatioOf({ loadQuotaMonitorState: scope.loadQuotaMonitorState, quotaMonitorState: scope.quotaMonitorState });
    return scope.quotaRatioOfImpl(...args);
  }
  scope.quotaRatioOf = quotaRatioOf;
function desktopPickerStatus(...args) {
    if (!scope.desktopPickerStatusImpl) scope.desktopPickerStatusImpl = createDesktopPickerStatus({ DESKTOP_PICKER_STATUS_PATH: scope.DESKTOP_PICKER_STATUS_PATH, DESKTOP_PICKER_FRESH_MS: scope.DESKTOP_PICKER_FRESH_MS , readJsonSafe: scope.readJsonSafe});
    return scope.desktopPickerStatusImpl(...args);
  }
  scope.desktopPickerStatus = desktopPickerStatus;
function scheduleTierHealthSave() {
    const now = Date.now();
    if (now - scope.tierHealthSavedAt < 30_000) return;
    scope.tierHealthSavedAt = now;
    scope.saveModelChainState();
  }
  scope.scheduleTierHealthSave = scheduleTierHealthSave;
function chainIndexForContext(...args) {
    if (!scope.chainIndexForContextImpl) scope.chainIndexForContextImpl = createChainIndexForContext({ modelChainCursor: modelChainCursor, log: log, resolveModelChain: scope.resolveModelChain, modelChainIndexOf: scope.modelChainIndexOf, currentContextTokens: scope.currentContextTokens, chainPolicy: scope.chainPolicy, modelWindowOf: scope.modelWindowOf, isTierBlocked: scope.isTierBlocked, isChatNoToolTier: scope.isChatNoToolTier , saveModelChainState: scope.saveModelChainState});
    return scope.chainIndexForContextImpl(...args);
  }
  scope.chainIndexForContext = chainIndexForContext;
function avoidRateLimitedTier(...args) {
    if (!scope.avoidRateLimitedTierImpl) scope.avoidRateLimitedTierImpl = createAvoidRateLimitedTier({ rateMovedAt: rateMovedAt, modelChainCursor: modelChainCursor, logThrottled: logThrottled, currentContextTokens: scope.currentContextTokens, chainPolicy: scope.chainPolicy, isTierBlocked: scope.isTierBlocked, modelWindowOf: scope.modelWindowOf, chainRate: scope.chainRate, cfg: scope.cfg, RATE_MOVE_DWELL_MS: scope.RATE_MOVE_DWELL_MS , saveModelChainState: scope.saveModelChainState});
    return scope.avoidRateLimitedTierImpl(...args);
  }
  scope.avoidRateLimitedTier = avoidRateLimitedTier;
function avoidSaturatedTier(...args) {
    if (!scope.avoidSaturatedTierImpl) scope.avoidSaturatedTierImpl = createAvoidSaturatedTier({ concurrencyMovedAt: concurrencyMovedAt, modelChainCursor: modelChainCursor, logThrottled: logThrottled, tierLoadSnapshot: scope.tierLoadSnapshot, providerLoadSnapshot: scope.providerLoadSnapshot, providerConcurrencyLimit: scope.providerConcurrencyLimit, tierConcurrencyLimit: scope.tierConcurrencyLimit, currentContextTokens: scope.currentContextTokens, chainPolicy: scope.chainPolicy, isTierBlocked: scope.isTierBlocked, modelWindowOf: scope.modelWindowOf, CONCURRENCY_MOVE_DWELL_MS: scope.CONCURRENCY_MOVE_DWELL_MS, concurrencyMoveLog: scope.concurrencyMoveLog, CONCURRENCY_MOVE_MAX_PER_MIN: scope.CONCURRENCY_MOVE_MAX_PER_MIN, saveModelChainState: scope.saveModelChainState });
    return scope.avoidSaturatedTierImpl(...args);
  }
  scope.avoidSaturatedTier = avoidSaturatedTier;
function loadManualPins(...args) {
    if (!scope.loadManualPinsImpl) scope.loadManualPinsImpl = createLoadManualPins({ readJsonSafe: scope.readJsonSafe, MANUAL_PIN_FILE: scope.MANUAL_PIN_FILE, atomicWriteJson: scope.atomicWriteJson, getManualPinsCache: () => scope.manualPinsCache, setManualPinsCache: (v) => { scope.manualPinsCache = v; }});
    return scope.loadManualPinsImpl(...args);
  }
  scope.loadManualPins = loadManualPins;
function setManualPin(...args) {
    if (!scope.setManualPinImpl) scope.setManualPinImpl = createSetManualPin({ nextLocalMidnight: nextLocalMidnight, log: log, loadManualPins: scope.loadManualPins , atomicWriteJson: scope.atomicWriteJson, MANUAL_PIN_FILE: scope.MANUAL_PIN_FILE, setManualPinsCache: (v) => { scope.manualPinsCache = v; }});
    return scope.setManualPinImpl(...args);
  }
  scope.setManualPin = setManualPin;
async function readSessionModel(...args) {
    if (!scope.readSessionModelImpl) scope.readSessionModelImpl = createReadSessionModel({ sessionModelReadCache: sessionModelReadCache, SESSION_MODEL_READ_TTL_MS: scope.SESSION_MODEL_READ_TTL_MS, api: scope.api , withTimeout: scope.withTimeout});
    return scope.readSessionModelImpl(...args);
  }
  scope.readSessionModel = readSessionModel;
async function dynamicCatalogGroups(...args) {
    if (!scope.dynamicCatalogGroupsImpl) scope.dynamicCatalogGroupsImpl = createDynamicCatalogGroups({ unwrap: unwrap, fetchModelCatalog: scope.fetchModelCatalog, dynamicTierCatalog: scope.dynamicTierCatalog , withTimeout: scope.withTimeout});
    return scope.dynamicCatalogGroupsImpl(...args);
  }
  scope.dynamicCatalogGroups = dynamicCatalogGroups;
async function raccoonOfficialModels(...args) {
    if (!scope.raccoonOfficialModelsImpl) scope.raccoonOfficialModelsImpl = createRaccoonOfficialModels({ readRaccoonCredential: scope.readRaccoonCredential, raccoonOfficialCache: scope.raccoonOfficialCache });
    return scope.raccoonOfficialModelsImpl(...args);
  }
  scope.raccoonOfficialModels = raccoonOfficialModels;
function fingerprintProviderOf(msg) {
    const s = String(msg ?? '');
    for (const [p, re] of scope.TIER_FINGERPRINTS) if (re.test(s)) return p;
    return scope.providerFromErrorType(s);
  }
  scope.fingerprintProviderOf = fingerprintProviderOf;
function loadQuotaMonitorState(...args) {
    if (!scope.loadQuotaMonitorStateImpl) scope.loadQuotaMonitorStateImpl = createLoadQuotaMonitorState({ fs: fs, QUOTA_MONITOR_PATH: scope.QUOTA_MONITOR_PATH, quotaMonitorState: scope.quotaMonitorState });
    return scope.loadQuotaMonitorStateImpl(...args);
  }
  scope.loadQuotaMonitorState = loadQuotaMonitorState;
function readRaccoonCredential(...args) {
    if (!scope.readRaccoonCredentialImpl) scope.readRaccoonCredentialImpl = createReadRaccoonCredential({ path: path, os: os, fs: fs, yaml: yaml });
    return scope.readRaccoonCredentialImpl(...args);
  }
  scope.readRaccoonCredential = readRaccoonCredential;

  return false;
}
