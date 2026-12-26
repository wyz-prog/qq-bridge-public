// #151 旁路直打回执回流记账端点（2026-12-23）。
// 背景：her-qq-send 私聊回退/含图段/群聊直打 OneBot 成功后，原来不回桥接账本——
// aiSent 无 record、recentMessages 缺自己说过的话、lastSentAt 缺，turn-end 兜底已开口判据
// （aiSent.lastSentAt >= turnStartAt）落空，被误判零发送、纠偏重投双发。
// 本端点只做「补记账」：复用 recordSentMessagesV2 / noteSelfSpeech / noteSelfPresence /
// recordServeSuccessFor，不发消息、不预占额度、不做复读拦截、不延迟、不解析引用。
// 鉴权与 send-message 同源：consoleToken 由入口关卡过，端点内再校 agent token 与目标/模式准入；
// 回写不是发送动作，不查 sendMessage 工具开关。

import { parseMessages } from '../send-message-parse.js';
import { pickUnrecorded } from '../social/self-sent-dedupe.js';

export function createSentAckRoute(deps) {
  const {
    readBody, sendJson, cfg, log, getSocialV2State, saveSocialV2State,
    recordSentMessagesV2, recordServeSuccessFor, appendActivity,
    tokenCanSendTo, v2SessionAllowed, currentMode, modeAllowed,
    shouldBlockSilentReply, identityTokenOk,
    noteSelfSpeech, noteSelfPresence,
  } = deps;

  return async function handler(req, url) {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/sent-ack')) return false;
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const agentToken = req.headers['x-agent-token'];
    const isIdentity = Boolean(agentToken) && Boolean(identityTokenOk?.(agentToken));

    if (agentToken && !tokenCanSendTo(key, agentToken)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (agentToken && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    // 模式闸：会话票必须 reserved2；身份票豁免（与 send-message 端点口径一致）。
    if (currentMode !== 'reserved2' && !isIdentity) { sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${currentMode}）` }, 403); return true; }
    if (!agentToken) { sendJson({ ok: false, error: 'reserved2 模式回写必须携带 agent token' }, 403); return true; }

    const m = /^(group|private):(\d+)$/.exec(key);
    if (!m) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
    const kind = m[1];
    const id = Number(m[2]);
    if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, currentMode)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true;
    }
    if (shouldBlockSilentReply(key)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许记账' }, 403); return true; }

    const messages = parseMessages(body.messages);
    if (!key || !messages.length) { sendJson({ ok: false, error: 'key 和 messages 不能为空' }, 400); return true; }

    // 只记账：不落额度、不复读、不延迟、不解析引用。
    // 2026-12-24：这条端点只回文本、body 里没有 message_id，所以同一句补记进来必然是「无 id」那条。
    // 桥接自己发完已经记过一次的，这里直接跳过——否则日档与 recentMessages 里同一句两行
    // （实测 18:04:41 无 id / 18:05:09 同文本带 id），她读到「这句我说了两遍」，复读闸也判不出来。
    const { fresh, skipped } = pickUnrecorded(key, messages);
    if (skipped > 0) log(`[旁路回流] ${key} 跳过 ${skipped} 条已在账本里的同句（不重复记账）`);
    if (!fresh.length) { sendJson({ ok: true, key, recorded: 0, skipped }); return true; }
    recordSentMessagesV2(key, fresh);
    const st = getSocialV2State(key);
    const now = Date.now();
    st.lastAiReplyAt = now;
    st.lastActionAt = now;
    st.wakeConfig.noActionCount = 0;
    saveSocialV2State();
    recordServeSuccessFor(key);
    noteSelfSpeech?.(key);
    noteSelfPresence?.(key);
    appendActivity(`${key} [旁路回流] 直打成功回执已记账：${fresh.length} 条${skipped ? `（跳过重复 ${skipped} 条）` : ''}`);
    log(`[reserved2] 旁路回流记账 ${key}：${fresh.length} 条`);
    sendJson({ ok: true, key, recorded: fresh.length, skipped });
    return true;
  };
}
