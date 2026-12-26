// 控制台「会话运维」三端点：states / thoughts / wake（2026-12-13 从 bridge.js 搬出，第二十五刀）
//
// 为什么这三个是一族：它们共享同一条判断链——
//   key 格式 → 模式准入 → 是否首轮 → 首轮升级成 bootstrap → 落盘 → 异步唤醒
// 单看每条都只有几行，但「首轮必须走 bootstrap」只有在这一族里才能一处改对：
// 一旦用手动唤醒的 admin 文案顶掉首轮引导，这个会话永远拿不到初始提示词（bootstrapSent 已置真）。
//
// 依赖全部由调用方注入。currentMode / cfg 必须是 **getter**：它们会被热改（控制台切模式、
// config 重载），直接传值等于把搬出那一刻的快照钉死，切模式后仍按旧模式判准入——
// 静默错：日志干净、接口 200、行为不对。
//
/**
 * @param {object} d
 * @param {(body:any,status?:number)=>void} d.sendJson
 * @param {object} d.socialV2
 * @param {(key:string)=>object} d.getSocialV2State
 * @param {(st:object)=>any[]} d.harvestThoughtsFromMemoryV2
 * @param {(key:string,st:object)=>number} d.emotionProactiveFactorV2
 * @param {()=>string} d.getCurrentMode
 * @param {()=>object} d.getCfg
 * @param {(key:string,kind:string,id:number,cfg:object,mode:string)=>boolean} d.modeAllowed
 * @param {()=>void} d.saveSocialV2State
 * @param {(key:string,reason:string)=>Promise<any>} d.sendWakePromptV2
 * @param {(...a:any[])=>void} d.log
 * @param {()=>Promise<any>} d.readBody
 * @param {()=>number} [d.now] 仅测试用：注入时钟，让「正好过期」的边界可复现
 * @returns {Record<string, { method: "GET"|"POST", run: (ctx:{req?:object,url?:URL})=>Promise<void> }>}
 */
import { requireSendTarget } from '../social/social-send-gate.js';

export function createSocialWakeRoutes(d) {
  const routes = {};

  routes['/api/socialV2/states'] = { method: 'GET', run: async () => {
    const list = [];
    for (const [key, st] of d.socialV2.conversations) {
      list.push({
        key,
        wakeConfig: st.wakeConfig,
        unreadCount: st.unread.length,
        // 2026-11-30：给 wake-guard 的正确判据提供锚点。
        // 「还在等待」的起点必须是这批未读最早到达的时间，而不是上次回复时间；
        // 否则「刚回过 + 又来新消息」会被永远判成仍在处理中。
        firstUnreadAt: (() => {
          let t = 0;
          for (const m of (Array.isArray(st.unread) ? st.unread : [])) {
            const mt = Number(m?.time) || 0;
            if (mt > 0 && (!t || mt < t)) t = mt;
          }
          return t;
        })(),
        lastIncomingAt: Number(st.lastIncomingAt) || 0,
        recentCount: st.recentMessages.length,
        lastWakeReason: st.lastWakeReason,
        lastAiReplyAt: st.lastAiReplyAt,
        noActionCount: st.wakeConfig.noActionCount || 0
      });
    }
    d.sendJson({ ok: true, conversations: list });
    return;
  } };

  routes['/api/socialV2/thoughts'] = { method: 'GET', run: async ({ url }) => {
    // 只读预览（2026-11-16）：看「从共同记忆里能捡出哪些心念」，不写状态、不唤醒。
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (!/^(group|private):\d+$/.test(key)) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
    const st = d.getSocialV2State(key);
    const now = d.now ? d.now() : Date.now();
    const live = (Array.isArray(st.pendingThoughts) ? st.pendingThoughts : [])
      .filter((t) => t && (!t.expiresAt || now < Number(t.expiresAt)))
      .map((t) => ({ text: t.text, motivation: t.motivation, createdAt: t.createdAt, expiresAt: t.expiresAt }));
    d.sendJson({ ok: true, key, pending: live, preview: d.harvestThoughtsFromMemoryV2(st), emotion: d.emotionProactiveFactorV2(key, st) });
    return;
  } };

  routes['/api/socialV2/wake'] = { method: 'POST', run: async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const reason = String(body.reason ?? 'admin').trim() || 'admin';
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403); return; }
    const target = requireSendTarget(d, key);
    if (!target) return;
    const st = d.getSocialV2State(key);
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    // 第一次唤醒必须走 bootstrap：那条 prompt 里带着「二代协议说明 + 操作者为这个会话
    // 预写的初始提示词（群环境/氛围）」。若用手动唤醒的 admin 文案顶掉它，这个会话就
    // 永远拿不到引导 —— 而 bootstrapSent 一旦置真，后续再也不会补发。
    const firstWake = !st.bootstrapSent;
    if (firstWake) st.bootstrapSent = true;
    const effectiveReason = firstWake ? 'bootstrap' : reason;
    d.saveSocialV2State();
    // 和其它唤醒入口保持一致：sendWakePromptV2 是异步的，这里不 await（不能让 HTTP 回复
    // 等一个可能卡几十秒的模型回合），但必须挂 catch。裸调用一旦 reject 就是
    // unhandledRejection：Node 会打警告甚至按配置退出进程，而 HTTP 那边已经回了 {ok:true}，
    // 表面上"唤醒成功"，实际上谁也不知道它失败了。
    void d.sendWakePromptV2(key, effectiveReason).catch((error) => d.log(`[reserved2] 手动唤醒异常 ${key}:`, error?.message ?? error));
    d.log(`控制台：手动唤醒 ${key}（${effectiveReason}${firstWake && reason !== effectiveReason ? `，首次唤醒，请求原因 ${reason} 已升级为 bootstrap` : ''}）`);
    d.sendJson({ ok: true, key, reason: effectiveReason, requestedReason: reason, firstWake });
    return;
  } };

  return routes;
}
