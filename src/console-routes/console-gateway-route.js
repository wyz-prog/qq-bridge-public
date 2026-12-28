// 段落搬出：createConsoleGatewayRoute（原 src/bridge.js L7962~L8549，共 588 行）
// 整段顺序逻辑原样搬出，块外闭包依赖全部显式注入；行为不变。
//
// 2026-12-18 增：所有档位统一「失败即短闸」（见 src/tier/tier-fail-breaker.js）。
// 起因：DSH 内核自己重试不看桥接隔离表，同一档被连撞（近 26h 256 条 src=dsh 失败事件）。
// 现在每档失败就进闸（跨会话生效），闸内的档连试都不试；整条链都在闸内时直接回
// 429 + Retry-After，让内核当场退避而不是继续压上来。
import { noteTierFailure, tierFailBlockedFor, tierFailChainWait } from '../tier/tier-fail-breaker.js';
import { callLoomy } from '../loomy-direct.js';
import { rankGatewayChain } from '../gateway/gateway-routing.js';
import { DIRECT_TEXT_PROVIDERS, staticNoToolSet } from '../tier/tier-capability.js';
import { createToolSlimmer } from '../gateway/tool-slimmer.js';
import { createToolScoper } from '../gateway/tool-scoper.js';
import { normalizeProviderId } from '../bridge-pure-utils-misc.js';

export function createConsoleGatewayRoute(deps) {
  const gatewayClassifyFailure = deps.gatewayClassifyFailure;
  // 工具 description 瘦身（2026-12-26）：只换白名单里的 description，parameters 不动。
  // 表在 config/tool-description-overrides.json，改 mtime 即热生效；任何异常都 fail-open。
  const slimTools = createToolSlimmer({ log: deps.logThrottled ?? (() => {}) });
  // 工具面按需检索（2026-12-26，任务 #128）：一轮只下发「常驻 + BM25 相关」，其余按需捞回。
  // 不删任何工具、不按会话分化（工具是主体的手脚，见 外部主体统一工具面 文档）；
  // 表在 config/tool-scope-rules.json，改 mtime 即热生效；任何异常都 fail-open 全发。
  // logThrottled 的签名是 (sig, windowMs, ...args)，这里包一层签名，别直接把单参 msg 怼进去。
  const scopeTools = createToolScoper({
    log: (msg) => (deps.logThrottled ?? (() => {}))('tool-scoper-warn', 60_000, msg),
  });
  const msClassifyFailure = deps.msClassifyFailure;
  const msReport = deps.msReport;
  const coolDownTier = deps.coolDownTier;
  const hasMessageContent = deps.hasMessageContent;
  const gatewayBodyError = deps.gatewayBodyError;
  const withRepetitionPenalty = deps.withRepetitionPenalty;
  const routerV1Headers = deps.routerV1Headers;
  const gatewayAcquire = deps.gatewayAcquire;
  const readCredential = deps.readCredential;
  const msPickKeys = deps.msPickKeys;
  const workbuddyPortCursor = deps.workbuddyPortCursor;
  const SECURITY_HEADERS = deps.SECURITY_HEADERS;
  const GATEWAY_ALIASES = deps.GATEWAY_ALIASES;
  const PLUGIN_PROXY_PROVIDERS = deps.PLUGIN_PROXY_PROVIDERS;
  const QUOTA_PING_ENDPOINTS = deps.QUOTA_PING_ENDPOINTS;
  const cfg = deps.cfg;
  const chainRate = deps.chainRate;
  const clearThrottleStreak = deps.clearThrottleStreak;
  const deepAiLocalEndpoint = deps.deepAiLocalEndpoint;
  const effectivePromotion = deps.effectivePromotion;
  const gatewayAuth = deps.gatewayAuth;
  const gatewayBudgetAllows = deps.gatewayBudgetAllows;
  const gatewayChainOf = deps.gatewayChainOf;
  const gatewayDecisions = deps.gatewayDecisions;
  const gatewayEstimateTokens = deps.gatewayEstimateTokens;
  const gatewayHasImage = deps.gatewayHasImage;
  const gatewayLimits = deps.gatewayLimits;
  const gatewayPinDrop = deps.gatewayPinDrop;
  const gatewayPinGet = deps.gatewayPinGet;
  const gatewayPinSet = deps.gatewayPinSet;
  const gatewayRetryAllowed = deps.gatewayRetryAllowed;
  const gatewayRetryNote = deps.gatewayRetryNote;
  const gatewaySessionKeyOf = deps.gatewaySessionKeyOf;
  const gatewayStickyCfg = deps.gatewayStickyCfg;
  const gatewayUsageBump = deps.gatewayUsageBump;
  const gatewayVisionTiers = deps.gatewayVisionTiers;
  const isTierBlocked = deps.isTierBlocked;
  const logThrottled = deps.logThrottled;
  const modelWindowOf = deps.modelWindowOf;
  const officeAceEndpoint = deps.officeAceEndpoint;
  const ofmGatewayKey = deps.ofmGatewayKey;
  const ofmGatewayV1Endpoint = deps.ofmGatewayV1Endpoint;
  const pluginSessionChat = deps.pluginSessionChat;
  const quarantineTier = deps.quarantineTier;
  const quarantineTierUntil = deps.quarantineTierUntil;
  const quotaAtLimit = deps.quotaAtLimit;
  const readBody = deps.readBody;
  const recentBadCount = deps.recentBadCount;
  const recordTierOutcome = deps.recordTierOutcome;
  // 统一闸：健康账照记，同时按 kind 给这一档上「短闸」（ok 清闸、client/content 不计）。
  const noteOutcome = (tier, kind, ms, n) => {
    try { recordTierOutcome(tier, kind, ms, n); } catch { /* 健康账失败不影响拦截 */ }
    try { noteTierFailure(tier, kind); } catch { /* 闸失败不影响主流程 */ }
  };
  const rejectGatewayBodyError = deps.rejectGatewayBodyError;
  const routerV1Endpoint = deps.routerV1Endpoint;
  const tierHealth = deps.tierHealth;
  const workbuddyProxyPorts = deps.workbuddyProxyPorts;

  return async function consoleGatewayRoute({ req, res, url, sendJson }) {
        const auth = gatewayAuth(req);
        if (!auth.ok) {
          sendJson({ error: { message: `gateway: ${auth.message}`, type: 'invalid_request_error' } }, auth.status);
          return;
        }
        if (req.method === 'GET' && url.pathname === '/v1/models') {
          sendJson({
            object: 'list',
            data: GATEWAY_ALIASES.map((id) => ({ id, object: 'model', created: 0, owned_by: 'qq-bridge-gateway' })),
          });
          return;
        }
        let payload = {};
        try {
          payload = await readBody(8_000_000);
        } catch (e) {
          sendJson({ error: { message: `gateway: ${String(e?.message ?? '请求体读取失败')}`, type: 'invalid_request_error' } }, 400);
          return;
        }
        // 别名 = 调用方 model 字段填的用途。不是别名就明确 404，绝不按 auto 兜底。
        const requested = String(payload?.model || '');
        const alias = GATEWAY_ALIASES.includes(requested) ? requested : '';
        if (!alias) {
          sendJson({
            error: { message: `gateway: 未知模型 "${requested}"，可用：${GATEWAY_ALIASES.join(' / ')}`, type: 'invalid_request_error' },
          }, 404);
          return;
        }
        if (!auth.aliases.includes(alias)) {
          sendJson({
            error: { message: `gateway: key "${auth.keyName}" 无权使用 ${alias}`, type: 'invalid_request_error' },
          }, 403);
          return;
        }
        const budget = gatewayBudgetAllows(auth);
        if (!budget.ok) {
          const label = budget.kind === 'tokens' ? '今日 token' : '今日请求数';
          sendJson({
            error: { message: `gateway: key "${auth.keyName}" ${label} ${budget.used}/${budget.limit} 已到上限`, type: 'rate_limit_error' },
          }, 429);
          return;
        }
        const startedAt = Date.now();
        // ① 先按需检索收窄工具面（191 → 约 40–55），决定这一轮铺哪几个；
        // ② 再对留下的做 description 瘦身（表里没有的原样放行）。
        // 顺序讲究：先筛后瘦，瘦身只处理留下来的，省掉对已筛掉工具的无谓处理。
        // 两步都是 fail-open：任何异常都退回上一步的形态，绝不影响聊天。
        const scope = scopeTools(payload);
        // 注意 logThrottled 的签名是 (sig, windowMs, ...args)：只传一个字符串的话，
        // windowMs 变成 undefined、args 为空，等于打一条空行，日志会静默消失（这个坑踩过）。
        if (scope) {
          logThrottled('tool-scope', 60_000,
            `[tool-scope] 工具面 ${scope.before} → ${scope.after} 个（省 ${Math.round((1 - scope.after / scope.before) * 100)}% 工具定义）`);
        } else if (Array.isArray(payload?.tools) && payload.tools.length) {
          // 有工具但没动：规则文件缺失/关闭、低于下限、或筛完没变少。打出来才知道卡在哪一步。
          logThrottled('tool-scope-none', 60_000, `[tool-scope] 本轮未收窄（请求带 ${payload.tools.length} 个工具）`);
        } else {
          // 连 tools 字段都没有：说明请求体结构和预期不同，先看清键名再谈收窄。
          logThrottled('tool-scope-notools', 60_000,
            `[tool-scope] 请求体没有 tools 数组（顶层键：${Object.keys(payload || {}).join(',') || '空'}）`);
        }
        const slim = slimTools(payload);
        if (slim) {
          logThrottled('tool-slim', 60_000,
            `[tool-slim] ${slim.hit.length} 个工具描述已瘦身：${slim.before} → ${slim.after} 字，省 ${slim.saved} 字（≈${Math.round(slim.saved / 4)} token）`);
        }
        const gwSession = gatewaySessionKeyOf(payload, req);
        const needTokens = gatewayEstimateTokens(payload);
        const hasImage = gatewayHasImage(payload);
        // 带图请求自动改走直连视觉链；显式 model=vision 也走同一链。
        const effectiveAlias = (hasImage && alias !== 'vision') ? 'vision' : alias;
        const attempts = [];
        // ① 能力前置过滤：图片只给实测能读图的档；② 窗口装不下的档不试。
        // 这两步是「不等失败才纠正」，对应 LiteLLM 的 pre-call checks。
        const baseChain = gatewayChainOf(effectiveAlias);
        let hkChain = baseChain.filter((e) => {
          if (!e?.provider || !e?.model) return false;
          const tier = `${e.provider}/${e.model}`;
          if (hasImage && !gatewayVisionTiers().has(tier)) {
            attempts.push({ tier, skip: 'no-vision' });
            return false;
          }
          const win = (() => { try { return modelWindowOf(e.provider, e.model); } catch { return 0; } })();
          if (win > 0 && needTokens > 0 && win < needTokens) {
            attempts.push({ tier, skip: 'window', win });
            return false;
          }
          return true;
        });
        if (!hkChain.length) {
          const why = hasImage
            ? '该链没有实测可读图的档（visionCapable 白名单）'
            : `上下文约 ${needTokens} tokens 超过该链所有档的窗口`;
          logThrottled(`gw-empty:${effectiveAlias}`, 60_000, `[gateway] ${effectiveAlias} 前置过滤后无候选：${why}`);
          sendJson({ error: { message: `gateway: ${why}`, type: 'invalid_request_error', attempts } }, hasImage ? 400 : 413);
          return;
        }
        const tried = [];
        // 200+错误包体的处置（两处调用点共用）：台账/罚档细节在 src/gateway/gateway-body-error.js。
        const rejectBodyError = (tier, bodyErr) => rejectGatewayBodyError({
          tier, bodyErr, tried, attempts, recordTierOutcome: noteOutcome, quarantineTierUntil, quarantineTier, logThrottled
        });
        // 2026-12-08（A-P2 影子模式）：网关也带一套「健康排序」，先只记录、不生效。
        // 判据与会话层共用同一个信号（近窗真实失败次数 recentBadCount），不另造规则；
        // mode=shadow 只写决策日志，mode=on 才真的改顺序，off 完全不动（配置热重载即可切）。
        const smartOrderMode = String(cfg?.dsh?.gateway?.smartOrder || 'shadow');
        const sticky = gatewayStickyCfg();
        let shadowPick = '';
        // 会话粘性：上一轮这个会话赢的档，除非已被剔出候选（前置过滤/隔离），否则提回队首。
        // 钉住的档不在链上就直接解钉 —— 说明它已经不再可用，静默换人，不留残缺钉子。
        const gwPin = gatewayPinGet(gwSession.key, effectiveAlias);
        let pinTier = gwPin ? String(gwPin.tier) : '';
        let pinHit = false;
        if (pinTier) {
          const inChain = hkChain.some((e) => `${e.provider}/${e.model}` === pinTier);
          if (!inChain) { gatewayPinDrop(gwSession.key, effectiveAlias, pinTier); pinTier = ''; }
        }
        if (smartOrderMode !== 'off') {
          const badOf = (e) => {
            try { return recentBadCount(tierHealth.get(`${e.provider}/${e.model}`)); } catch { return 0; }
          };
          // 纯文本通道档（不传 tools/不解析 tool_calls）：健康排序不许把它从兜底位捞回队首。
          // 静态名单 + 直连旁路 provider 级声明，口径与 stage-04 / 对账闸一致（tier-capability）。
          const noToolSet = staticNoToolSet(cfg?.dsh?.noToolTiers);
          const noToolProviders = DIRECT_TEXT_PROVIDERS;
          // 2026-12-08 老大要求：促销档冻结链首。健康分只排「非促销档」，
          // 否则到期积分会被健康排序挪走，跟「快过期的先用」冲突。
          let promoHead = 0;
          try {
            const promo = effectivePromotion(effectiveAlias);
            const promoTiers = new Set(promo ? promo.tiers.slice(0, 3) : []);
            while (promoHead < hkChain.length) {
              const e = hkChain[promoHead];
              if (!promoTiers.has(`${e.provider}/${e.model}`)) break;
              promoHead++;
            }
          } catch { promoHead = 0; }
          const finalized = rankGatewayChain(hkChain, { promoHead, badOf, noToolTiers: noToolSet, noToolProviders });
          shadowPick = finalized.slice(0, 3).map((e) => `${e.provider}/${e.model}`).join(' > ');
          // 促销档永远不动（它就是要烧临期分）；粘性只排「促销段之后」的那段。
          // 钉到纯文本通道档也不提回：它上一轮能赢是兜底路径，不该被粘性抬成主档。
          const pinProvider = pinTier.split('/')[0];
          const pinNoTool = noToolSet.has(pinTier) || noToolProviders.has(pinProvider);
          if (pinTier && smartOrderMode === 'on' && promoHead < finalized.length && !pinNoTool) {
            const pinned = finalized.find((e, i) => i >= promoHead && `${e.provider}/${e.model}` === pinTier);
            if (pinned) {
              const head = finalized.slice(0, promoHead);
              const tail = finalized.slice(promoHead);
              hkChain = head.concat([pinned, ...tail.filter((e) => e !== pinned)]);
              pinHit = true;
            }
          } else if (smartOrderMode === 'on') {
            hkChain = finalized;
          }
          if (smartOrderMode === 'on' && !pinHit) hkChain = finalized;
        }
        const lim = gatewayLimits();
        // 2026-12-11：90s 总预算对大上下文聊天太紧。实测私聊 needTokens 40k~220k，
        // 一个慢档吃 20~35s，后面的档常常只剩几秒；12-10 09:43:32 那条
        // 「attempts=1 + *:deadline」就是这么来的——只真正试了一档就 504，DSH 只能断这轮。
        // 口径：32k 以内维持 90s；每多 1k tokens 加 0.8s，总上限 240s。
        const deadlineMs = Number(lim.deadlineMs) || 90_000;
        const budgetExtraMs = Math.min(150_000, Math.max(0, Math.round(((Number(needTokens) || 0) - 32_000) / 1000 * 800)));
        const deadlineAt = startedAt + deadlineMs + budgetExtraMs;
        let upstreamAttempts = 0;
        const attemptedProviders = new Set();
        // 2026-12-01：大请求（DSH 压缩摘要，needTokens ≥32k）放宽尝试次数到 5。
    // 现场：23:02:55 / 23:04:03 / 23:26:16 三次压缩失败，attempts 全是
    // 「The operation was aborted due to timeout」——teleai / our-free-model / router 三档
    // **同时**撞上上游慢（12-01 已用时间切片修掉「一档吃光 90s」，现在每档只吃 20~35s），
    // 但 maxAttempts=3 用满就判「auto 链上无可用档」→ 压缩失败、上下文只涨不减。
    // 同一批 48k 请求里 officeace/glm-5.3 成功均耗时 2.8s、teleai 成功均 5.8s，
    // 说明链上确实还有能成的档，只是没轮到它。多给 2 次换档余量即可覆盖这种尾部抖动。
    // 代价：大请求最坏耗时从 3 档 ×20s=60s 涨到 5 档 ×20s=100s，仍受 deadlineMs(90s) 封顶，
    // 不会无限拖；普通请求仍是 3 次，不受影响。
    const bigRequestAttemptCap = Number(needTokens) >= 32_000 ? 5 : lim.maxAttempts;
    const attemptBudgetLeft = () => upstreamAttempts < bigRequestAttemptCap && Date.now() < deadlineAt;
        // 2026-11-15：静默跳过是最大的盲区。02:40 排查 qoder 时，router 档既没成功也没留任何日志，
        // 只能靠「每轮白等 8~17 秒」反推它在试什么。凡是跳过都要留一行（同样走 60 秒节流）。
        const skipTier = (t, why) => {
          tried.push(`${t}:${why}`);
          logThrottled(`hk-skip:${t}`, 60_000, `[housekeeping] ${t} 跳过（${why}）`);
        };
        let delivered = false;
        // 2026-11-16（老大要求「额度闸门作用到所有链」）：额度已用 ≥90% 的档先跳过，
        // 别把最后一个免费档吃到撞墙。但杂活链是 DSH 压缩摘要的唯一通道——
        // 如果所有档都到线，宁可照旧按原链序用（"可能撞额度" 也好过 "无档可用、压缩失败"）。
        const hkOrder = [];
        for (const e of hkChain) {
          if (!e?.provider || !e?.model) { hkOrder.push(e); continue; }
          const t = `${e.provider}/${e.model}`;
          if (quotaAtLimit(String(e.provider))) { skipTier(t, '额度已用 ≥90%'); continue; }
          hkOrder.push(e);
        }
        if (!hkOrder.length) {
          logThrottled('hk-quota-all', 10 * 60_000,
            '[housekeeping] 所有档额度都 ≥90%，暂按原链序使用（避免压缩通道无档可用）');
          hkOrder.push(...hkChain);
        }
        for (let hi = 0; hi < hkOrder.length; hi += 1) {
          const entry = hkOrder[hi];
          if (!entry?.provider || !entry?.model) continue;
          if (!attemptBudgetLeft()) {
            skipTier('*', upstreamAttempts >= bigRequestAttemptCap ? 'attempt-cap' : 'deadline');
            break;
          }
          const tier = `${entry.provider}/${entry.model}`;
          // 2026-12-01（压缩失败根因修复）：每档时间切片，提到档位层算一次，
          // 插件会话代理（pluginSessionChat）与直连 fetch 共用同一份预算，
          // 否则「代理 45s / 直连 20s」两套口径会把整条链的 90s 预算切碎。
          //
          // 切片按**请求体量**给，不能一刀切：
          //   · 大请求（≥32k tokens，典型是 DSH 压缩摘要）：慢档必超时（officeace/openpangu
          //     在 49k 摘要上实测 43/43 全超时），给 20s 早换档。
          //   · 小请求（任务级，~1k tokens）：officeace 正常要 14~27s，给 35s 才不会砍掉健康档。
          const remainingAtTier = Math.max(0, deadlineAt - Date.now());
          const tiersLeftAtTier = hkOrder.length - hi;
          const reserveAtTier = Math.min(lim.reserveMs, Math.floor(remainingAtTier / 2));
          const sliceCapAtTier = needTokens >= 32_000 ? lim.bigRequestTierTimeoutMs : lim.tierTimeoutMs;
          const tierSliceMs = tiersLeftAtTier > 1
            ? Math.min(sliceCapAtTier, Math.max(5_000, remainingAtTier - reserveAtTier))
            : Math.max(5_000, remainingAtTier);
          const tierTimeoutMs = Math.max(1_000, Math.min(180_000, Math.min(remainingAtTier || tierSliceMs, tierSliceMs)));
          const isRetry = attemptedProviders.has(entry.provider);
          if (!gatewayRetryAllowed(entry.provider, isRetry)) { skipTier(tier, 'retry-budget'); continue; }
          attemptedProviders.add(entry.provider);
          gatewayRetryNote(entry.provider, isRetry);
          if (typeof isTierBlocked === 'function' && isTierBlocked(tier)) { skipTier(tier, 'blocked'); continue; }
          // 2026-12-18：统一短闸（跨会话/跨来源）。刚失败过的档连端点都不查，直接跳。
          const tierGateLeftMs = tierFailBlockedFor(tier);
          if (tierGateLeftMs > 0) { skipTier(tier, `闸:${Math.ceil(tierGateLeftMs / 1000)}s`); continue; }
          // ── loomy-direct：Loomy 官方端点直连（三号池内部串行/轮换/429 退避）──────────
          // 为什么不走 DSH：0.3 之后 API 端口对 POST /v1/chat/completions 回 405（实测 64141）。
          if (entry.provider === 'loomy-direct') {
            const t0l = Date.now();
            const outL = await callLoomy({ messages: payload?.messages || [], maxTokens: payload?.max_tokens, timeoutMs: Math.min(90_000, Math.max(45_000, tierTimeoutMs)) });
            const msL = Date.now() - t0l;
            if (!outL.ok) {
              const kindL = outL.status === 429 || outL.status === 503 ? 'throttle' : 'hard';
              tried.push(`${tier}:${outL.status}:${kindL}`);
              attempts.push({ tier, status: outL.status, kind: kindL, err: String(outL.why || '').slice(0, 200) });
              noteOutcome(tier, kindL);
              coolDownTier(tier, String(outL.why || '').slice(0, 80));
              logThrottled(`loomy-fail:${outL.status}`, 60_000,
                `[modelChain] ${tier} 直连失败（${outL.status} ${String(outL.why || '').slice(0, 90)}）→ 降档继续`);
              continue;
            }
            noteOutcome(tier, 'ok', msL);
            const modelNameOut = String(payload?.model || entry.model);
            const id = `chatcmpl-loomy-${Date.now().toString(36)}`;
            if (payload?.stream === true) {
              // 上游必须流式，但调用方要流式时这里合成 SSE：一个正文块 + finish + [DONE]
              res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
              const chunk = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: modelNameOut, choices: [{ index: 0, delta: { role: 'assistant', content: outL.content }, finish_reason: 'stop' }] };
              res.write(`data: ${JSON.stringify(chunk)}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              sendJson({
                id,
                object: 'chat.completion',
                created: Math.floor(Date.now() / 1000),
                model: modelNameOut,
                choices: [{ index: 0, message: { role: 'assistant', content: outL.content }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 0, completion_tokens: Number(outL.usage?.completion_tokens || 0), total_tokens: Number(outL.usage?.total_tokens || 0) },
              }, 200);
            }
            attempts.push({ tier, status: 200, kind: 'ok', ms: msL });
            logThrottled(`loomy-ok:${tier}`, 5 * 60_000,
              `[housekeeping] 杂活走 ${tier}（loomy 直连 ${outL.account}，${msL}ms）`);
            delivered = true;
            break;
          }
          // 端点表复用探针那张（含 extraBody，如智谱要关思考）；hfapi、router 单独补。
          let ep = null;
          try { ep = QUOTA_PING_ENDPOINTS[entry.provider] ? { ...QUOTA_PING_ENDPOINTS[entry.provider] } : null; } catch { ep = null; }
          if (!ep && entry.provider === 'hfapi') ep = { keyEnv: 'HFAPI_API_KEY', url: 'https://hfapi.cloud/v1/chat/completions' };
          // 2026-12-14（老大令「把 workbuddy 的那个接给私聊链用」）：WorkBuddy 走本机
          // /srv/WorkBuddy2API（codebuddy 反代，一账号一端口 8787/8788/8789…），OpenAI 兼容、
          // 接受任意 Bearer，实测 8789 号 3.9s 出话（8787/8788 也给 200，但 max_tokens 太小
          // 时正文会被思考吃光、finish=length）。窗口 context_window=168000、effective 95%。
          // 换号/换端口只改这里，不动链。
          if (!ep && entry.provider === 'workbuddy') {
            // 8789 号实测无 Authorization 也 200，故 local:true 免凭据（readCredential 读不到 key 就不会被 skip）。
            ep = { local: true, url: 'http://127.0.0.1:8789/v1/chat/completions' };
          }
          // 2026-11-13：router 组合（loomy-spark / loomy-glm）没有厂商端点，
          // 转发到 DSH 自己的 v1；baseUrl 换端口时会自更新，不需要重启 DSH。
          if (!ep && entry.provider === 'router') {
            const url = routerV1Endpoint();
            if (!url) { skipTier(tier, 'no-dsh-baseUrl'); continue; }
            ep = { url, router: true };
          }
          // 2026-11-13：订阅来的免费车道（Kilo / OpenCode / 原生免费道）统一由 DSH 网关出口，
          // 凭据是网关自己的 api-key（不是厂商 key），模型名必须带 `our-free-model/` 前缀。
          if (!ep && entry.provider === 'our-free-model') {
            const gwKey = ofmGatewayKey();
            if (!gwKey) { skipTier(tier, 'no-gateway-key'); continue; }
            ep = { url: ofmGatewayV1Endpoint(), gatewayKey: gwKey, modelPrefix: 'our-free-model/' };
          }
          // 2026-11-15：果办（officeace）没有独立 key 环境变量，Basic 凭据从插件落盘的
          // accounts.json 取（见 officeAceEndpoint 注释）。
          if (!ep && entry.provider === 'officeace') {
            const oa = officeAceEndpoint();
            if (!oa) { skipTier(tier, 'no-officeace-gateway'); continue; }
            ep = { url: oa.url, basicAuth: oa.basicAuth };
          }
          if (!ep && PLUGIN_PROXY_PROVIDERS.has(normalizeProviderId(entry.provider))) {
            if (!attemptBudgetLeft()) { skipTier(tier, Date.now() >= deadlineAt ? 'deadline' : 'attempt-cap'); break; }
            upstreamAttempts += 1;
            // 插件式 provider 没有可直连的端点，只能借 DSH 会话跑一轮（见 pluginSessionChat）。
            // 2026-12-01：名单从「只有 qoder」放宽到 qoder/raccoon/teleagent/dumate —— 后三家
            // 此前在链上每轮被判 no-endpoint 白跳，杂活链 11 档里只有 6 档真能连。
            const t0 = Date.now();
            // 超时与直连档同预算口径：至少 30s（会话代理多一层 DSH 会话开销），
            // 但绝不越过整条链的 deadline，避免又出现「一档吃光预算」。
            // 2026-12-11：插件代理档（raccoon/qoder/dumate）实测常回「回合结束但无正文」，
            // 每档 30s 起，三个就能把 90s 预算吃光，真正能出话的档连 1 秒都轮不到
            // （12-10 09:43:32 的 attempts=1 + *:deadline）。改成按剩余档数均分，且不再抬高到 30s 起。
            const proxyLeftTiers = Math.max(1, hkOrder.length - hi);
            const proxyBudgetLeftMs = Math.max(0, deadlineAt - Date.now());
            const proxyShareMs = Math.max(8_000, Math.floor(proxyBudgetLeftMs / proxyLeftTiers));
            const proxyTimeoutMs = Math.min(Math.max(20_000, tierTimeoutMs), proxyShareMs, Math.max(5_000, proxyBudgetLeftMs));
            // 2026-12-08 老大要求：本地限额预判。社区口径同 LiteLLM 的 rpm 字段——
            // 不等 429 再换，发之前先看滑动窗口：满额就跳过，下一分钟窗口滑过去自然又能用。
            const rlProxy = chainRate.allows({ tier, provider: normalizeProviderId(entry.provider), cfg });
            if (!rlProxy.ok) { skipTier(tier, 'rpm'); continue; }
            chainRate.record({ tier, provider: normalizeProviderId(entry.provider), cfg });
            const out = await pluginSessionChat(normalizeProviderId(entry.provider), entry.model, payload, proxyTimeoutMs);
            // 2026-12-22：「只调工具不说话」是正常回合。旧判据只认 out.text，会把带
            // tool_calls 的响应当失败跳过，还会把已经花掉的额度白扔一次。
            const proxyToolCalls = Array.isArray(out?.toolCalls) ? out.toolCalls : [];
            if (!out?.text && !proxyToolCalls.length) { skipTier(tier, out?.why || 'session-proxy-failed'); continue; }
            const ms = Date.now() - t0;
            attempts.push({ tier, status: 200, kind: 'ok', ms, via: 'session' });
            noteOutcome(tier, 'ok', ms);
            clearThrottleStreak(tier);
            const proxyBrief = proxyToolCalls.length
              ? `调了 ${proxyToolCalls.map((c) => c?.function?.name || '?').join(',')}`
              : String(out.text || '').replace(/\s+/g, ' ').slice(0, 24);
            logThrottled(`hk-ok:${tier}`, 10 * 60_000,
              `[housekeeping] 杂活走 ${tier}（链第 ${hkChain.indexOf(entry) + 1} 档，会话代理 ${ms}ms，「${proxyBrief}」）`);
            // 2026-12-01：调用方要 SSE 时必须回 SSE。旧写法一律回 application/json，
            // 而 DSH 压缩摘要走的是 stream=true → 客户端按 SSE 解析 JSON 就会报
            // 「malformed server-sent event JSON」（这类失败在 compactions.jsonl 里留过痕）。
            if (payload?.stream === true) {
              res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', ...SECURITY_HEADERS });
              const chunkId = `chatcmpl-proxy-${Date.now()}`;
              const chunkAt = Math.floor(Date.now() / 1000);
              if (out.text) {
                res.write(`data: ${JSON.stringify({ id: chunkId, object: 'chat.completion.chunk', created: chunkAt, model: entry.model, choices: [{ index: 0, delta: { role: 'assistant', content: out.text }, finish_reason: null }] })}\n\n`);
              }
              // 工具调用按 index 逐片发，与 OpenAI 流式口径一致（每片带完整 function，
              // 客户端按 index 覆盖即可，不必自己拼 arguments 分片）。
              proxyToolCalls.forEach((call, i) => {
                res.write(`data: ${JSON.stringify({ id: chunkId, object: 'chat.completion.chunk', created: chunkAt, model: entry.model, choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: call.id, type: 'function', function: call.function }] }, finish_reason: null }] })}\n\n`);
              });
              res.write(`data: ${JSON.stringify({ id: chunkId, object: 'chat.completion.chunk', created: chunkAt, model: entry.model, choices: [{ index: 0, delta: {}, finish_reason: proxyToolCalls.length ? 'tool_calls' : 'stop' }] })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
              const message = { role: 'assistant', content: out.text || null };
              if (proxyToolCalls.length) message.tool_calls = proxyToolCalls;
              res.end(JSON.stringify({
                id: `chatcmpl-proxy-${Date.now()}`,
                object: 'chat.completion',
                created: Math.floor(Date.now() / 1000),
                model: entry.model,
                choices: [{ index: 0, message, finish_reason: proxyToolCalls.length ? 'tool_calls' : 'stop' }],
              }));
            }
            delivered = true;
            break;
          }
          // 2026-12-01：deepai 走本机 DeepAICode2API（OpenAI 兼容口、无需 key）。
          // 此前它在桥接侧没有端点 → 每轮 no-endpoint 白跳；接上后它是杂活链的「小请求兜底档」。
          if (!ep && entry.provider === 'deepai') {
            const local = deepAiLocalEndpoint();
            if (!local) { skipTier(tier, 'no-deepai-endpoint'); continue; }
            ep = { url: local, local: true };
          }
          // 2026-12-15：WorkBuddy 四号本地代理（一账号一端口，workbuddy-proxy-guard 托管）。
          // 社区口径照 LiteLLM 的 order=1..N 分级重试：按号顺序试，某号连不上/非 200/无正文
          // 就落到下一个号；四号全挂才跳过整档。不 quarantine、不冷却 —— 四个号是不同账户，
          // 一个挂不代表别的挂（LiteLLM 也是 deployment 级冷却，不是 model 级）。
          // 这里自包含交付（像插件代理档那样），不走后面的单端点通用路径。
          if (!ep && entry.provider === 'workbuddy') {
            const wbPorts = workbuddyProxyPorts();
            if (!wbPorts.length) { skipTier(tier, 'no-workbuddy-endpoint'); continue; }
            // 号序轮转 + 单号 30s 预算（实测热号 11-20s 出话，给 15s 会误杀）
            const wbStart = workbuddyPortCursor % wbPorts.length;
            workbuddyPortCursor += 1;
            const wbOrder = wbPorts.slice(wbStart).concat(wbPorts.slice(0, wbStart));
            let wbOut = null;
            for (const wbPort of wbOrder) {
              if (!attemptBudgetLeft()) break;
              upstreamAttempts += 1;
              const wbUrl = `http://127.0.0.1:${wbPort}/v1/chat/completions`;
              const wbLeft = Math.max(5_000, deadlineAt - Date.now());
              const wbShare = Math.min(30_000, Math.max(12_000, Math.floor(wbLeft / wbOrder.length)));
              const wbT0 = Date.now();
              try {
                const wbRes = await fetch(wbUrl, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ ...payload, stream: false }),
                  signal: AbortSignal.timeout(Math.min(wbShare, wbLeft)),
                });
                if (wbRes.ok) {
                  const wbText = await wbRes.text();
                  let wbBody = '';
                  try { wbBody = JSON.parse(wbText)?.choices?.[0]?.message?.content || ''; } catch { /* 上游返回非 JSON → 按空串处理，交由端口循环换下一个，不算本轮模型错误 */ }
                  if (wbBody) { wbOut = { text: wbBody, ms: Date.now() - wbT0, port: wbPort }; break; }
                }
              } catch { /* 该端口连不上/超时/读失败 → 继续试下一个端口；端口探测失败不算本轮模型错误 */ }
            }
            if (!wbOut?.text) { skipTier(tier, 'workbuddy-all-ports-failed'); continue; }
            attempts.push({ tier, status: 200, kind: 'ok', ms: wbOut.ms, via: `wb:${wbOut.port}` });
            noteOutcome(tier, 'ok', wbOut.ms);
            clearThrottleStreak(tier);
            logThrottled(`hk-ok:${tier}`, 10 * 60_000,
              `[housekeeping] 杂活走 ${tier}（WorkBuddy 号 ${wbOut.port}，${wbOut.ms}ms，「${wbOut.text.replace(/\s+/g, ' ').slice(0, 24)}」）`);
            if (payload?.stream === true) {
              res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', ...SECURITY_HEADERS });
              res.write(`data: ${JSON.stringify({ id: `chatcmpl-proxy-${Date.now()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: entry.model, choices: [{ index: 0, delta: { role: 'assistant', content: wbOut.text }, finish_reason: null }] })}\n\n`);
              res.write(`data: ${JSON.stringify({ id: `chatcmpl-proxy-${Date.now()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: entry.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
              res.end(JSON.stringify({
                id: `chatcmpl-proxy-${Date.now()}`,
                object: 'chat.completion',
                created: Math.floor(Date.now() / 1000),
                model: entry.model,
                choices: [{ index: 0, message: { role: 'assistant', content: wbOut.text }, finish_reason: 'stop' }],
              }));
            }
            delivered = true;
            break;
          }
          if (!ep?.url) { skipTier(tier, 'no-endpoint'); continue; }
          // 2026-11-26：魔搭多号账号池（老大原话：几个号融成一个池，一个用完另一个丝滑切换）。
          // 原来一个 provider 只有一把静态 key，号1 当日额度吃满整档就废了，还得人工改
          // .credentials.yaml 再重启。现在按池内顺序逐号试：某个号 402/429 只记到号上，
          // 立刻落到下一个号，档位本身不算失败（不 quarantine、不冷却），调用方无感。
          const poolTier = entry.provider === 'modelscope' && !ep.router && !ep.basicAuth && ep.gatewayKey === undefined;
          let candidates = null;
          if (poolTier) {
            try {
              const list = msPickKeys().map((c) => ({ key: c.token, poolKey: c.key }));
              // 兜底：.credentials.yaml 里那把「官方」key 排最后。池里令牌全过期/全冷却时
              // 仍有改动前的老路径可走，保证「接进池」不会变成新的单点。
              const solo = readCredential(ep.keyEnv);
              if (solo && !list.some((c) => c.key === solo)) list.push({ key: solo, poolKey: null });
              candidates = list;
            } catch (err) {
              logThrottled(`hk-pool:${tier}`, 60_000,
                `[housekeeping] 魔搭池读取失败（${String(err?.message || err).slice(0, 80)}）→ 退回单 key`);
            }
          }
          if (!candidates?.length) {
            const key = ep.router || ep.basicAuth || ep.local ? null : (ep.gatewayKey !== undefined ? ep.gatewayKey : readCredential(ep.keyEnv));
            if (!ep.router && !ep.basicAuth && !ep.local && !key) { skipTier(tier, 'no-key'); continue; }
            candidates = [{ key, poolKey: null }];
          }
          // 2026-12-08 老大要求：本地限额预判（社区 LiteLLM rpm 口径）。
          // dumate 实测 6 次/分：第 7 次不再等 429，直接换下一档；一分钟窗口滑过后自动又能用。
          const rl = chainRate.allows({ tier, provider: entry.provider, cfg });
          if (!rl.ok) { skipTier(tier, 'rpm'); continue; }
          chainRate.record({ tier, provider: entry.provider, cfg });
          const lease = gatewayAcquire(entry.provider);
          if (!lease.ok) { skipTier(tier, lease.why); continue; }
          const t0 = Date.now();
          try {
            for (let ci = 0; ci < candidates.length; ci += 1) {
              if (!attemptBudgetLeft()) { skipTier(tier, Date.now() >= deadlineAt ? 'deadline' : 'attempt-cap'); break; }
              const cand = candidates[ci];
              const hasNext = ci < candidates.length - 1;
              upstreamAttempts += 1;
              // 2026-12-01（压缩失败根因修复）：signal 用「本档切片」而不是「整条链的剩余预算」。
              // 旧版一档超时就把 90s 吃光 → 后面每档只剩 1s → 整条链判死（504/503「链上无可用档」）。
              // 切片值已在档位层算好（见上方 tierTimeoutMs），插件代理与直连共用同一口径。
              const upstream = await fetch(ep.url, {
                method: 'POST',
                headers: ep.router
                  ? routerV1Headers()
                  : ep.local
                    ? { 'content-type': 'application/json' }
                    : { Authorization: ep.basicAuth ? `Basic ${ep.basicAuth}` : `Bearer ${cand.key}`, 'content-type': 'application/json' },
                body: JSON.stringify({ ...withRepetitionPenalty(payload, effectiveAlias), model: `${ep.modelPrefix || ''}${entry.model}`, ...(ep.extraBody || {}) }),
                signal: AbortSignal.timeout(tierTimeoutMs),
              });
              if (upstream.ok) {
                const ms = Date.now() - t0;
                if (payload?.stream === true) {
                  // 2026-12-01（压缩失败根因修复，DSH「Stream ended without finish_reason」）：
                  // 旧写法一收到上游 200 就 writeHead，之后上游中途断（officeace 摘要必超时），
                  // 响应头已经发出 → 换不了档 → DSH 收到半截流 → 报「Stream ended without
                  // finish_reason」→ 压缩失败（近 3 天 143 次，全落家会话）。
                  // 现在先把上游 SSE 收完（8MB 上限），收成功才写头写内容；中途断 →
                  // 一个字节都没发给调用方 → 可以换下一档重试。
                  // 代价：调用方拿不到「逐字」流。本网关的流式调用方只有 DSH 内部摘要/任务
                  // （实测 gateway-decisions 中 stream=true 的请求 needTokens 全部 ≥42k），
                  // 摘要本就是一次性交付，缓冲不影响正确性；确需实时流时把
                  // cfg.dsh.gateway.bufferStreams 置 false 即可退回旧行为。
                  if (lim.bufferStreams) {
                    const buf = [];
                    let bytes = 0;
                    for await (const chunk of upstream.body) {
                      bytes += chunk.length;
                      if (bytes > 8 * 1024 * 1024) throw new Error('上游流超过 8MB 上限');
                      buf.push(chunk);
                    }
                    // 2026-12-11：流收全了先验一下是不是「200 + 错误包体」，是就当这一档失败换下一档，
                    // 绝不能让错误包体带着 200 的壳交出去（否则 DSH 报错、pin 还钉在这档上）。
                    const bodyErr = gatewayBodyError(Buffer.concat(buf).toString('utf8'));
                    if (bodyErr) { rejectBodyError(tier, bodyErr); break; }
                    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
                    for (const chunk of buf) {
                      if (!res.write(chunk)) await new Promise((done) => res.once('drain', done));
                    }
                    res.end();
                  } else {
                    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
                    for await (const chunk of upstream.body) {
                      if (!res.write(chunk)) await new Promise((done) => res.once('drain', done));
                    }
                    res.end();
                  }
                } else {
                  const txt = await upstream.text();
                  // 2026-12-11：非流式同样要认「200 + 错误包体」（同上）。放在 router 空正文判定之前，
                  // 因为错误包体本来也没有 content，先判错误能拿到真实原因而不是笼统的「空正文」。
                  const jsonErr = gatewayBodyError(txt);
                  if (jsonErr) { rejectBodyError(tier, jsonErr); break; }
                  // 2026-11-13：spark 等推理型档偶发「只吐 reasoning、正文空」（实测 max_tokens=32
                  // 复现）。HTTP 200 会让 DSH 拿到空摘要却不降档 → 压缩静默失败。只对 router 档
                  // 启用，避免误伤原有魔搭/hf 两档的返回格式。
                  if (ep.router && !hasMessageContent(txt)) {
                    tried.push(`${tier}:empty-content`);
                    noteOutcome(tier, 'hard');
                    coolDownTier(tier, '上游返回空正文');
                    logThrottled(`hk-empty:${tier}`, 60_000,
                      `[housekeeping] ${tier} 返回空正文 → 降档继续`);
                    break; // 原本是 continue：套了候选循环后，break 才是「放弃这一档」
                  }
                  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
                  res.end(txt);
                }
                attempts.push({ tier, status: upstream.status, kind: 'ok', ms });
                clearThrottleStreak(tier);
                noteOutcome(tier, 'ok', ms);
                if (cand.poolKey) { try { msReport(cand.poolKey, 'ok'); } catch { /* 池落盘失败不影响转发 */ } }
                logThrottled(`hk-ok:${tier}`, 10 * 60_000,
                  `[housekeeping] 杂活走 ${tier}（链第 ${hkChain.indexOf(entry) + 1} 档${cand.poolKey ? `，${cand.poolKey}` : ''}，${ms}ms）`);
                delivered = true;
                break;
              }
              const txt = await upstream.text();
              const brief = `${upstream.status} ${txt.slice(0, 160)}`;
              // 池内换号：额度/限流是「这个号」的事，不是这一档的事，记到号上继续换。
              if (cand.poolKey) {
                const kind = msClassifyFailure(upstream.status, txt);
                try { msReport(cand.poolKey, kind, brief); } catch { /* 同上 */ }
                logThrottled(`hk-swap:${tier}:${cand.poolKey}`, 60_000,
                  `[housekeeping] ${tier} 的 ${cand.poolKey} 不可用（${brief.slice(0, 100)}）${hasNext ? '→ 换池内下一个号' : '→ 池内已无可用号'}`);
                if (hasNext) continue;
              }
              const failureKind = gatewayClassifyFailure(upstream.status, txt);
              tried.push(`${tier}:${upstream.status}:${failureKind}`);
              attempts.push({ tier, status: upstream.status, kind: failureKind, err: brief.slice(0, 240) });
              noteOutcome(tier,
                failureKind === 'quota' ? 'quota'
                  : failureKind === 'throttle' ? 'throttle'
                    : failureKind === 'content' ? 'other' : 'hard');
              if (failureKind === 'content') {
                // 内容拒答 = 这家答不了这个题，不是档坏了：只换档，不罚档。
                // 旧版会走 coolDownTier，等于一个被拒的提问能罚掉一个健康 provider。
                logThrottled(`hk-refuse:${tier}`, 60_000,
                  `[housekeeping] ${tier} 内容拒答（${brief.slice(0, 100)}）→ 换档，不冷却`);
              } else if (failureKind === 'banned') {
                // 账号级封禁/风控预警：走长隔离，停止自动试探；解封以官方客户端为准，
                // 不按「密钥失效」去换号/重登。健康账记 hard（不可用）。
                quarantineTier(tier, brief);
                logThrottled(`hk-banned:${tier}`, 60_000,
                  `[housekeeping] ${tier} 账号被风控封禁（40105/40109）→ 长隔离，不再自动试探；解封以官方客户端为准`);
              } else if (failureKind === 'quota' || failureKind === 'auth' || failureKind === 'server') {
                quarantineTier(tier, brief);
              } else if (failureKind === 'client') {
                // 400/404/422 多半是「这个档吃不下这个参数」（如 reasoningEffort）：换档不罚档。
                logThrottled(`hk-client:${tier}`, 60_000,
                  `[housekeeping] ${tier} 拒绝请求（${brief.slice(0, 100)}）→ 换档，不罚档`);
              } else {
                coolDownTier(tier, brief);
              }
              logThrottled(`hk-fail:${tier}`, 60_000, `[housekeeping] ${tier} 失败（${brief}）→ 降档继续`);
              break;
            }
            if (delivered) break;
          } catch (err) {
            const why = String(err?.message || err);
            tried.push(`${tier}:err`);
            // 2026-12-01：异常也要进 attempts —— 旧版只进 tried，决策台账里 attempts=[]，
            // 「这一档到底发生了什么」在台账上完全看不到（近 3 天 198 次空 attempts，
            // 只能靠日志里的「就地收尾」反推）。
            attempts.push({ tier, status: 0, kind: 'hard', err: why.slice(0, 240) });
            noteOutcome(tier, 'hard');
            coolDownTier(tier, why);
            // 2026-11-20：响应头已经发给调用方（流式档写到一半断了）时，**不能**再往下一档
            // 重试 —— 第二次 writeHead 会抛 "Cannot write headers after they are sent to the client"，
            // 这个本地错误又会被记到下一档头上，于是整条链挨个连坐：
            // 实测 19:24:31~36 officeace(超时) → router(写头失败) → modelscope(写头失败) → 无可用档，
            // 压缩通道直接被自己掐断。上游流中断不是「下一档能救」的场景，就地收尾。
            //
            // 2026-12-01 更新：这段现在是**兜底**，不再是常规路径 —— 流式改成「先缓冲上游、
            // 收成功才写头」之后，上游中断时响应头还没发出去，能正常换下一档。
            // 只有 cfg.dsh.gateway.bufferStreams=false（退回逐字流）时才会走到这里。
            if (res.headersSent) {
              logThrottled(`hk-broken:${tier}`, 60_000,
                `[housekeeping] ${tier} 流中断（${why.slice(0, 80)}）→ 响应头已发，无法换档，就地收尾`);
              try { res.end(); } catch { /* 客户端已断，忽略 */ }
              return;
            }
            logThrottled(`hk-err:${tier}`, 60_000, `[housekeeping] ${tier} 异常（${why.slice(0, 80)}）→ 降档继续`);
          } finally {
            lease.release();
          }
        }
        if (!delivered) {
          // 整条链都没交出去时把逐档原因打出来：只回 503 给调用方的话，日志里什么都留不下。
          logThrottled('hk-none', 60_000,
            `[housekeeping] 链上无可用档：${tried.join(' | ') || 'housekeepingChain 为空'}`);
          const timedOut = Date.now() >= deadlineAt;
          // 2026-12-18：整条链都停在短闸里时，回 429 + Retry-After，而不是 503。
          // 理由：503 对 DSH 内核等于「这次没成，赶紧再试」；429 带明确的 retry-after 才是
          // 「别现在来」。近 26h 256 条 src=dsh 失败事件就是这种当场重试堆出来的。
          const gateWaitMs = tierFailChainWait(hkOrder.map((e) => `${e?.provider || ''}/${e?.model || ''}`));
          if (!timedOut && gateWaitMs > 0) {
            const sec = Math.max(1, Math.ceil(gateWaitMs / 1000));
            try { res.setHeader('Retry-After', String(sec)); } catch { /* 头已发就交给 sendJson */ }
            logThrottled('hk-gate-429', 60_000,
              `[housekeeping] ${effectiveAlias} 全链在短闸内 → 429 + Retry-After ${sec}s（不让内核当场重试）`);
            sendJson({
              error: {
                message: `gateway: ${effectiveAlias} 所有档刚失败过，${sec}s 后再来（不重复撞上行）`,
                type: 'rate_limit_error',
                retryAfterMs: gateWaitMs,
                attempts,
              },
            }, 429);
          } else {
            sendJson({
              error: {
                message: `gateway: ${effectiveAlias} 链上无可用档（${tried.join(', ') || '链为空'}）`,
                type: timedOut ? 'timeout_error' : 'api_error',
                attempts,
              },
            }, timedOut ? 504 : 503);
          }
        }
        // 2026-12-10（A-3）：成功交出去 → 把这一轮实际赢的档钉住（下一轮同会话优先还用它，
        // 省一次全量重算）；整条链都没交出去 → 解掉旧钉子，别让下一轮又先去撞同一个坏档。
        if (delivered) {
          const okAttempt = [...attempts].reverse().find((a) => a && a.status === 200 && a.tier);
          if (okAttempt) gatewayPinSet(gwSession.key, effectiveAlias, String(okAttempt.tier));
        } else if (pinTier) {
          gatewayPinDrop(gwSession.key, effectiveAlias, pinTier);
        }
        gatewayDecisions({
          at: new Date().toISOString(),
          alias: effectiveAlias,
          requested: alias,
          key: auth.keyName,
          // 2026-12-08（A-P0）：先只观测“能不能认出会话”，不改任何选档行为。
          // 跑一段后看 sessionKind：header/user 可用就走钉档协议，只有 fingerprint 就走搬判据方案。
          session: String(gwSession.key).slice(0, 24),
          sessionKind: gwSession.kind,
          smart: String(cfg?.dsh?.gateway?.smartOrder || 'shadow'),
          shadowPick,
          // 2026-12-10（A-3）：粘性留痕。pin=这一轮钉住的档（空=没钉），pinHit=钉子是否真的提到队首。
          sticky: sticky.on,
          pin: pinTier || '',
          pinHit,
          stream: payload?.stream === true,
          image: hasImage,
          needTokens,
          attempts,
          skips: tried,
          upstreamAttempts,
          deadlineMs: deadlineMs + budgetExtraMs,
          tierTimeoutMs: lim.tierTimeoutMs,
          buffered: payload?.stream === true && !!lim.bufferStreams,
          delivered,
          ms: Date.now() - startedAt,
        });
        if (delivered) gatewayUsageBump(auth, needTokens);
        return;
  };
}
