// 整函数搬出：onebotSend（92 行，原 src/bridge.js L13667~L13758）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-16 合并移植：baseline 的 3ad1215 在出口拦截处接了动作失败回执（noteActionFailed），
// 那段在单体 bridge.js 里，拆分后真位置在这里。直接 import，不经 deps 装配（少改一处装配面）。
import { noteActionFailed } from './action-feedback.mjs';
export function createOnebotSend(deps) {
  const log = deps.log;
  const guardEgress = deps.guardEgress;
  const describeHits = deps.describeHits;
  const splitFaceText = deps.splitFaceText;
  const getFaceTable = deps.getFaceTable;
  const stripUnknownFaceTags = deps.stripUnknownFaceTags;
  const buildFaceSegmentData = deps.buildFaceSegmentData;
  const escapeCqText = deps.escapeCqText;
  const muteStatusText = deps.muteStatusText;
  const openRecallWindow = deps.openRecallWindow;
  const assertGroupSpeakable = deps.assertGroupSpeakable;
  const ensureFaceTableReadySync = deps.ensureFaceTableReadySync;
  const refreshGroupMuteV2 = deps.refreshGroupMuteV2;
  const cfg = deps.cfg;
  const FACE_MAX_PER_MSG = deps.FACE_MAX_PER_MSG;
  const FACE_SUPER_MODE = deps.FACE_SUPER_MODE;
  const KNOWN_AGENT_TOKENS = deps.KNOWN_AGENT_TOKENS;
  const STATE_DIR = deps.STATE_DIR;

  async function onebotSend(kind, id, message, replyToMessageId, atUserId = null) {
    // 群禁言预检：命中就直接失败，并把"到几点解禁"说清楚 —— 比让她连撞 3 次
    // result=120 然后自己编理由强。缓存 60s，解禁后最多晚一分钟放行。
    await assertGroupSpeakable(kind, id);
    const segments = [];
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const rid = String(replyToMessageId).trim();
      if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
      segments.push({ type: 'reply', data: { id: rid } });
    }
    if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
      const at = String(atUserId).trim();
      // 只允许正整数 QQ 号，禁止 @all，避免被滥用成 @全体成员
      if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
      segments.push({ type: 'at', data: { qq: at } });
    }
    const rawMessage = String(message ?? '');
    const hasKnownToken = [...KNOWN_AGENT_TOKENS].some((t) => t && rawMessage.includes(t));
    if (hasKnownToken) {
      log(`发送内容包含会话令牌，已阻止发送 (${kind}:${id})`);
      throw new Error('发送内容包含会话令牌，已阻止发送');
    }
    // 2026-12-06 统一出口检查（所有二代文本发送共用）：不通过就不发，打码过的发净化版。
    const egress = guardEgress(STATE_DIR, {
      text: rawMessage,
      who: '小吉',
      target: String(id),
      channel: 'qq',
      action: 'send_message',
      cfg
    });
    if (!egress.ok) {
      log('[出口检查] ' + kind + ':' + id + ' 消息未发送：' + egress.reason + (egress.hits && egress.hits.length ? '（' + describeHits(egress.hits) + '）' : ''));
      // 2026-12-16 合并移植（baseline 3ad1215）：被拦≠没发生。她得知道这句没出去，
      // 不然会一字不改再说一遍。
      try {
        noteActionFailed({ action: '发消息', detail: `出口检查拦截：${String(egress.reason).slice(0, 100)}`, channel: `${kind}:${id}`, key: `${kind}:${id}` });
      } catch { /* 回执失败不影响拦截判定 */ }
      throw new Error('出口检查未通过：' + egress.reason);
    }
    const safeMessage = egress.text;
    // 文本 → [文本段 | face 段 …]：模型写的 [[face:微笑]] 在这里变成真正的 QQ 表情。
    // 段 id 只可能来自表情表（纯数字白名单），所以模型无法借这个口子夹带别的段类型；
    // 文本片段照旧 escapeCqText，防 `[CQ:...]` 注入。
    // 表情表没就绪时先同步读缓存；认不出的名字先抹掉，避免把 `[[face:名字]]` 原样发出去
    // （2026-11-16 截图：对方看到一整串方括号）。
    ensureFaceTableReadySync();
    const faceParts = splitFaceText(getFaceTable(), stripUnknownFaceTags(safeMessage), { maxPerMessage: FACE_MAX_PER_MSG });
    let hasContent = false;
    for (const part of faceParts) {
      if (part.kind === 'face') {
        // 超级表情（isSuper）按 faceEmoji.superMode 补 resultId/large，否则动画会退化成
        // 静态小黄脸；普通表情仍只发 {id}，行为不变。superMode 走配置，验收后改配置即可。
        segments.push({ type: 'face', data: buildFaceSegmentData(part, { superMode: FACE_SUPER_MODE }) });
        hasContent = true;
      } else if (String(part.text ?? '') !== '') {
        segments.push({ type: 'text', data: { text: escapeCqText(part.text) } });
        hasContent = true;
      }
    }
    // 全是空片段（极端情况：原文只有空白）时退回一条空文本段，避免向网关发空消息数组。
    if (!hasContent) segments.push({ type: 'text', data: { text: '' } });
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const res = await fetch(`${httpUrl}/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
      },
      body: JSON.stringify(params),
      // 2026-12-23：15s → 45s。实测 OneBot（snowluma）此刻每次 HTTP 响应要 3~5 秒
      // （连 get_login_info 都 3.1s），发消息更久，15s 直接被掐成 abort → 日志「QQ 发送失败:
      // The operation was aborted due to timeout」，而她那轮已经把正文写出来了 ⇒ 用户侧看到
      // 「她说发了但我没收到」。发送是后台动作，等久一点不会卡住她；给足时间才有可能真送出去。
      signal: AbortSignal.timeout(45000)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
      const wording = String(body.wording || body.retcode || res.status || '');
      // result=120 = 被禁言。先在发送口这里实地复查一次（force 绕过 TTL）：
      // 预检缓存可能刚好在禁言开始前查过一次，结果"没禁言 → 发送 → 被拒"。
      if (kind === 'group' && /result=120|\bretcode["':\s]*120\b/.test(wording)) {
        const mute = await refreshGroupMuteV2(`group:${id}`, { force: true }).catch(() => null);
        const text = muteStatusText(mute);
        if (text) {
          throw new Error(`消息没发出去：本群${text}。这不是工具坏了，是被群管理禁言了；禁言期间不用重试、也别换别的工具硬发，等解禁后自然能说。`);
        }
        throw new Error('消息没发出去：QQ 回了 result=120（发送被拒）。多半是本群禁言或机器人被限制发言，稍后再试，别连发。');
      }
      const hint = res.status === 426 ? '（HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口，请检查 config.json 的 snowluma.httpUrl 是否为 OneBot HTTP API 地址）' : '';
      throw new Error(`OneBot ${action} 失败: ${wording}${hint}`);
    }
    const data = body.data;
    const sentMid = data?.message_id ?? data?.messageId ?? data?.data?.message_id ?? data?.data?.messageId;
    if (sentMid !== undefined && sentMid !== null && sentMid !== '') {
      try { openRecallWindow(STATE_DIR, { messageId: String(sentMid), target: String(id), channel: 'qq', at: Date.now() }, { cfg }); } catch { /* 记账失败不影响发送 */ }
    }
    return data;
  }

  return onebotSend;
}
