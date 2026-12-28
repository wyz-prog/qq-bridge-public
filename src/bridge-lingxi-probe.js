// 整函数搬出：probeLingxiWithCookie（95 行，原 src/bridge.js L16556~L16650）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import crypto from 'node:crypto';
import os from 'node:os';

export function createProbeLingxiWithCookie(deps) {
  const lingxiBasicHeaders = deps.lingxiBasicHeaders;
  const isTierQuotaExhausted = deps.isTierQuotaExhausted;
  const isTierThrottled = deps.isTierThrottled;
  const LINGXI_BASE = deps.LINGXI_BASE;
  const lingxiDeviceId = deps.lingxiDeviceId;
  const lingxiRegion = deps.lingxiRegion;

  async function probeLingxiWithCookie(cookie, model) {
    const base = LINGXI_BASE;
    const jsonHeaders = { ...lingxiBasicHeaders(cookie, base), 'Content-Type': 'application/json' };
    try {
      const sess = await fetch(`${base}/api/aioffice/v1/cowork/sessions`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          session_type: 'cowork_client',
          agent_version: 2,
          env: { device_id: lingxiDeviceId(cookie), device_name: 'qq-bridge', work_space_dir: os.tmpdir() },
        }),
        signal: AbortSignal.timeout(20000),
      });
      const sessTxt = await sess.text();
      if (!sess.ok) {
        if (sess.status === 401 || sess.status === 403) return { kind: 'hard', detail: `灵犀登录态失效 http=${sess.status}` };
        return { kind: 'fail', detail: `建会话 http=${sess.status} ${sessTxt.slice(0, 100)}` };
      }
      let sessionId = '';
      try { sessionId = String(JSON.parse(sessTxt)?.data?.session_id || ''); } catch { /* 下面统一判空 */ }
      if (!sessionId) return { kind: 'fail', detail: '灵犀未返回 session_id' };
      const run = await fetch(`${base}/api/public/v1/credits/runs`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          client_request_id: `${Date.now()}`,
          session_id: sessionId,
          model_provider: 'lingxi',
          model_id: model,
          agent_input: {
            text: '1', files: [], file_ids: [], expect_model: model, refs: [],
            permission_mode: 'default', current_mode: 'agent', browser_plugin_enabled: false,
          },
        }),
        signal: AbortSignal.timeout(20000),
      });
      const runTxt = await run.text();
      if (!run.ok) return { kind: isTierQuotaExhausted(runTxt) ? 'quota' : 'fail', detail: `领 run http=${run.status} ${runTxt.slice(0, 100)}` };
      let runId = '';
      try { runId = String(JSON.parse(runTxt)?.data?.run_id || ''); } catch { /* 同上 */ }
      if (!runId) return { kind: 'fail', detail: '灵犀未返回 run_id' };
      const region = lingxiRegion(cookie);
      const chat = await fetch(`${base}/api/public/v1/agent-runtime/chat/completions`, {
        method: 'POST',
        headers: {
          ...jsonHeaders,
          'X-Client-Type': 'lingxi_claw',
          'X-Client-Lang': 'zh-CN',
          'X-Cc-Agent-Type': 'lingxi_claw',
          'X-Request-Id': crypto.randomUUID(),
          'X-Cc-Session-ID': sessionId,
          'X-Cc-Run-ID': runId,
          ...(region ? { 'X-Cc-Region': region } : {}),
        },
        body: JSON.stringify({ stream: false, model, messages: [{ role: 'user', content: '1' }], base_llm_arguments: { max_tokens: 1 } }),
        signal: AbortSignal.timeout(30000),
      });
      const chatTxt = await chat.text();
      if (chat.ok) {
        // 顺手读一次积分余额（同一份 cookie，只读）：控制台要显示「积分余额 900」，
        // 而不是笼统的「可用」。余额读不到不影响「可用」这个结论。
        let balance = null;
        let balanceExpireAt = '';
        try {
          const bal = await fetch(`${base}/api/public/v1/credits/balance`, {
            headers: lingxiBasicHeaders(cookie, base),
            signal: AbortSignal.timeout(15000),
          });
          if (bal.ok) {
            const bj = JSON.parse(await bal.text())?.data || {};
            const total = Number(bj.total_balance);
            if (Number.isFinite(total)) {
              balance = total;
              balanceExpireAt = (bj.bonus_credits || [])
                .map((x) => String(x?.expire_time || ''))
                .filter(Boolean).sort()[0] || '';
            }
          }
        } catch { /* 余额接口失败就当没有，不改变档位可用性 */ }
        const expTxt = balanceExpireAt ? `${balanceExpireAt.slice(5, 7)}-${balanceExpireAt.slice(8, 10)} 到期` : '';
        return {
          kind: 'ok',
          detail: balance == null ? '可用（灵犀 1 token）' : `积分余额 ${balance}${expTxt ? `（${expTxt}）` : ''}`,
          ...(balance == null ? {} : { balance, balanceUnit: '积分', balanceExpireAt }),
        };
      }
      if (chat.status === 401 || chat.status === 403) return { kind: 'hard', detail: `灵犀登录态失效 http=${chat.status}` };
      if (isTierQuotaExhausted(chatTxt)) return { kind: 'quota', detail: chatTxt.slice(0, 120) };
      if (isTierThrottled(chatTxt)) return { kind: 'throttle', detail: chatTxt.slice(0, 120) };
      return { kind: 'fail', detail: `灵犀对话 http=${chat.status} ${chatTxt.slice(0, 100)}` };
    } catch (error) {
      return { kind: 'fail', detail: String(error?.message ?? error).slice(0, 100) };
    }
  }

  return probeLingxiWithCookie;
}
