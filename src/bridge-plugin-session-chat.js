// 整函数搬出：pluginSessionChat（77 行，原 src/bridge.js L15168~L15244）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { raccoonRiskCheck, raccoonRiskNoteAttempt, raccoonRiskNoteFailure, raccoonRiskTokenCheck, raccoonRiskNoteTokens, estimateTokens } from './raccoon/raccoon-risk-guard.js';
import { raccoonDirectChat, raccoonDirectEnabled } from './raccoon/raccoon-direct-chat.js';
import { dumateDirectChat, dumateDirectEnabled } from './dumate/dumate-direct-chat.js';
import { normalizeProviderId } from './bridge-pure-utils-misc.js';

export function createPluginSessionChat(deps) {
  const pluginProxySessions = deps.pluginProxySessions;
  const unwrap = deps.unwrap;
  const log = deps.log;
  const pluginProxyWaiters = deps.pluginProxyWaiters;
  const flattenPrompt = deps.flattenPrompt;
  const pluginProxyHealthState = deps.pluginProxyHealthState;
  const pluginProxyWorkspace = deps.pluginProxyWorkspace;
  const pluginProxyMarkOk = deps.pluginProxyMarkOk;
  const pluginProxyMarkFail = deps.pluginProxyMarkFail;
  const api = deps.api;
  const cfg = deps.cfg;
  // 2026-12-22：dumate 直连这两个做成「可从 deps 注入」，默认仍是本模块自己的实现。
  // 起因：6acf2d1 新增的直连分支没配测试，覆盖率棘轮报 bridge-plugin-session-chat.js 行覆盖
  // 67.92%→62.43%（CI 红）。ESM 静态 import 无法 patch，不给注入点就只能靠真发网络请求才测得到，
  // 所以留两个可选依赖位——行为零变化（不传就是原来的函数），只让这条分支可被单测驱动。
  const dumateEnabled = deps.dumateDirectEnabled ?? dumateDirectEnabled;
  const dumateChat = deps.dumateDirectChat ?? dumateDirectChat;

  async function pluginSessionChat(provider, model, payload, timeoutMs = 45_000) {
    // 投影名（qqbridge-qoder/qqbridge-lingxi）归一到宿主旧名：健康账/会话键/selectModel/风控比较全用旧名。
    provider = normalizeProviderId(provider);
    const deadline = Date.now() + timeoutMs;
    // 2026-12-18：小浣熊账号级风控闸（200108/200109 撞一次就整号停手 4h/12h，解封后 4h 慢启动；
    // 另有 5 分钟 40 次 / 30 分钟 120 次的次数闸）。被本地拦下的请求不打上游、不计数。
    if (provider === 'raccoon') {
      const gate = raccoonRiskCheck();
      if (!gate.ok) {
        log(`[plugin-proxy] raccoon 本地拒发：${gate.why}（建议等 ${gate.retryAfterSec}s）`);
        return { why: `raccoon 本地风控闸：${gate.why}` };
      }
      raccoonRiskNoteAttempt();
      // token 预算闸：本机单轮上下文能到 30 万 token，光靠「次数」闸挡不住上游眼里的异常调用。
      const estIn = estimateTokens(payload?.messages ?? payload ?? '');
      const tb = raccoonRiskTokenCheck(estIn);
      if (!tb.ok) {
        log(`[plugin-proxy] raccoon token 预算拒发：${tb.why}`);
        return { why: tb.why };
      }
      // 2026-12-18：官方客户端指纹补齐后，chat 可以真直连（毫秒级、不占 DSH 会话）；
      // 开关在 state\raccoon-direct.json，失败（非封禁类）才回落到内部会话，封禁类直接停手。
      if (raccoonDirectEnabled() && Array.isArray(payload?.messages) && payload.messages.length) {
        const d0 = Date.now();
        const direct = await raccoonDirectChat({
          model,
          messages: payload.messages,
          temperature: payload?.temperature,
          maxTokens: payload?.max_tokens,
          timeoutMs: Math.min(timeoutMs, 60_000),
          noteAttempt: false,
        });
        if (direct.ok) {
          pluginProxyMarkOk('raccoon');
          raccoonRiskNoteTokens(estIn + estimateTokens(direct.text));
          log(`[raccoon-direct] ${model} 直连 ${direct.ms}ms（${direct.account || ''}·${payload.messages.length} 条消息）`);
          return { text: direct.text, ms: direct.ms };
        }
        if (direct.banned) {
          log(`[raccoon-risk] 直连命中整号风控 ${direct.code}：停手 ${Math.round((direct.spanMs || 0) / 3600_000)}h`);
          pluginProxyMarkFail('raccoon', direct.why);
          return { why: direct.why };
        }
        log(`[raccoon-direct] 直连未成（${String(direct.why).slice(0, 120)}），回落内部会话 ${Date.now() - d0}ms`);
      }
    }
    // 2026-12-22：搭子直连（cookie→token→SSE），不占 DSH 会话。开关 state/dumate-direct.json，
    // 直连失败回落内部会话。实测旧挂的 deepseek-v41-flash 已被上游撤权（403 model_access_denied），
    // 链档必须换成上游仍开放的模型（model-text / glm-5 / qwen4-max 等），否则直连仍会 403。
    if (provider === 'dumate') {
      if (dumateEnabled() && Array.isArray(payload?.messages) && payload.messages.length) {
        const d0 = Date.now();
        const direct = await dumateChat({
          model,
          messages: payload.messages,
          temperature: payload?.temperature,
          maxTokens: payload?.max_tokens,
          // 2026-12-22：工具定义必须跟着走。不走这层，模型压根不知道有 qq_say 这些工具，
          // 私聊回合只能吐空正文（现场：emptyTurn=true tools=[]）。
          tools: payload?.tools,
          toolChoice: payload?.tool_choice,
          timeoutMs: Math.min(timeoutMs, 60_000),
        });
        if (direct.ok) {
          pluginProxyMarkOk('dumate');
          const viaTool = Array.isArray(direct.toolCalls) && direct.toolCalls.length
            ? `·${direct.toolCalls.length} 个工具调用` : '';
          log(`[dumate-direct] ${model} 直连 ${direct.ms}ms（${direct.account || ''}·${payload.messages.length} 条消息${viaTool}）`);
          return { text: direct.text, toolCalls: direct.toolCalls, finishReason: direct.finishReason, ms: direct.ms };
        }
        log(`[dumate-direct] 直连未成（${direct.code || ''} ${String(direct.why || '').slice(0, 100)}），回落内部会话 ${Date.now() - d0}ms`);
      }
    }
    const demoted = pluginProxyHealthState(provider);
    if (demoted.demotedUntil > Date.now()) {
      const leftMin = Math.ceil((demoted.demotedUntil - Date.now()) / 60_000);
      return { why: `健康标记：连续失败 ${demoted.fails} 次，临时降级还剩 ${leftMin} 分钟` };
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        let entry = pluginProxySessions.get(provider);
        if (!entry) {
          const workspaceId = await pluginProxyWorkspace();
          // 2026-11-29 修复：不传 agentPreset 会落 DSH 默认 standard preset，其 skill-filesystem /
          // tool-skill 依赖未就绪 → session.create 报 agent-preset/invalid → qoder 被误判连续失败降级 20 分钟，
          // 家务链 8 档全挂、压缩连续失败。用 cfg.agentPreset（qq-chat）显式指定即可（实测秒建）。
          const created = unwrap(await api.sessions.create({ workspaceId, agentPreset: cfg.agentPreset }), 'session.create(plugin-proxy)');
          entry = { sessionId: created.sessionId, model: null, lastUsedAt: 0 };
          pluginProxySessions.set(provider, entry);
          // 必须 follow：主泵只把「已 follow 的会话」的帧推过来，不 follow 就永远收不到回话
          // （实测表现：等满 45 秒超时、finished=false）。
          api.events.follow(entry.sessionId);
          log(`[plugin-proxy] 为 ${provider} 建立内部会话 ${entry.sessionId}（保活复用，失败自动重建）`);
        }
        // 事件流不能自己开（见 pluginProxyWaiters 注释），改为把回调挂到主泵上。
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), Math.max(5_000, deadline - Date.now()));
        if (entry.model !== model) {
          unwrap(await api.sessions.selectModel({ sessionId: entry.sessionId, provider, model }), 'selectModel(plugin-proxy)');
          entry.model = model;
        }
        const t0 = Date.now();
        let text = '';
        let finished = false;
        let wake = () => {};
        const finishedPromise = new Promise((resolve) => { wake = resolve; });
        pluginProxyWaiters.set(entry.sessionId, (ev) => {
          if (ev?.type === 'assistant/message') {
            // 只收本次 prompt 之后的正文；reasoning 块跳过（否则把内心独白当回复）。
            const at = Number(ev.data?.time || 0);
            if (at && at < t0 - 2_000) return;
            for (const block of ev.data?.message?.content ?? []) {
              if (block?.type === 'text' && typeof block.text === 'string') text += block.text;
            }
          } else if (ev?.type === 'turn/end') {
            finished = true;
            wake();
          }
        });
        try {
          await api.sessions.prompt({
            sessionId: entry.sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: flattenPrompt(payload) }],
          });
          entry.lastUsedAt = t0;
          await Promise.race([
            finishedPromise,
            new Promise((resolve) => ac.signal.addEventListener('abort', resolve, { once: true })),
          ]);
        } finally {
          clearTimeout(timer);
          pluginProxyWaiters.delete(entry.sessionId);
          ac.abort();
        }
        if (text.trim()) {
          pluginProxyMarkOk(provider);
          // 记账口径：这次调用的输入估算 + 这次拿到的正文估算。输入不能引用外层直连路径的 estIn
          // （那个 const 在另一个函数作用域里），这里按同一 prompt 现算一次。
          if (provider === 'raccoon') raccoonRiskNoteTokens(estimateTokens(flattenPrompt(payload)) + estimateTokens(text));
          return { text, ms: Date.now() - t0 };
        }
        const emptyWhy = `回合结束但无正文（finished=${finished}）`;
        if (attempt === 1) pluginProxyMarkFail(provider, emptyWhy);
        return { why: emptyWhy };
      } catch (error) {
        const why = String(error?.message || error);
        pluginProxySessions.delete(provider);
        // 命中 200108/200109（整号风控）→ 落盘停手，桥接重启也不会再撞
        if (provider === 'raccoon') {
          const ban = raccoonRiskNoteFailure(why);
          if (ban.recorded) {
            log(`[raccoon-risk] 命中账号级风控 ${ban.code}：停手 ${Math.round(ban.span / 3600_000)}h，`
              + `解封后慢启动到 ${new Date(ban.slowUntil).toLocaleString('zh-CN')}`);
            // 关键：封禁期内绝不重试——社区实测每重试一次都会被记成新的异常调用并延长封禁。
            pluginProxyMarkFail(provider, why);
            return { why };
          }
        }
        log(`[plugin-proxy] ${provider}/${model} 第 ${attempt + 1} 次失败：${why.slice(0, 140)}${attempt === 0 ? ' → 重建会话重试' : ''}`);
        if (attempt === 1) { pluginProxyMarkFail(provider, why); return { why }; }
      }
    }
    return { why: '会话代理两次均失败' };
  }

  return pluginSessionChat;
}
