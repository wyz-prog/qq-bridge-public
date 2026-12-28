// 整函数搬出：sendToQQ（92 行，原 src/bridge.js L12139~L12230）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-16 合并移植：baseline 的 3ad1215 / 6dcdf4b 在主发送链上接了动作失败回执与销账。
// 这三处（路径拦截 / 出口检查 / 发送失败）原本只写 lastSendFailed，她本人并不知道没发出去。
import { noteActionFailed, noteActionSucceeded } from './action-feedback.mjs';

/**
 * 这一句该不该重发（2026-12-23）。
 *
 * 只在「连接层确定没送达」时重发一次：OneBot 没连上、连接被重置、socket 掉了。
 * 刻意排除超时：超时那一刻消息可能已经在路上了，重发就是老大收到两遍。
 */
export function isRetriableSendError(message) {
  // 1006 必须是独立数字 token（前后词边界）：避免 group:100600、时间戳/端口里的 1006 子串被误判成断连而重发
  return /ECONNREFUSED|ECONNRESET|socket hang up|fetch failed|network|\b1006\b|未连接|is not open/i
    .test(String(message ?? ''));
}

export function createSendToQQ(deps) {
  const stripQuotedEcho = deps.stripQuotedEcho;
  const shapeOutbound = deps.shapeOutbound;
  const lastSendFailed = deps.lastSendFailed;
  const log = deps.log;
  const guardEgress = deps.guardEgress;
  const describeHits = deps.describeHits;
  const protectFaceTags = deps.protectFaceTags;
  const splitForQQ = deps.splitForQQ;
  const restoreFaceTags = deps.restoreFaceTags;
  const recentSendLedger = deps.recentSendLedger;
  const isDuplicateSend = deps.isDuplicateSend;
  const openRecallWindow = deps.openRecallWindow;
  const captureSendGuard = deps.captureSendGuard;
  const consumeAppraisalTag = deps.consumeAppraisalTag;
  const redactKnownTokensOnly = deps.redactKnownTokensOnly;
  const restoreInboundText = deps.restoreInboundText;
  const cleanOutbound = deps.cleanOutbound;
  const saveSendLedgerSoon = deps.saveSendLedgerSoon;
  const buildSdkOutSegments = deps.buildSdkOutSegments;
  const cfg = deps.cfg;
  const bot = deps.bot;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getSendChain = deps.getSendChain;
  const setSendChain = deps.setSendChain;
  const appendActivity = deps.appendActivity;
  const STATE_DIR = deps.STATE_DIR;
  const withTimeout = deps.withTimeout;
  const SEND_TIMEOUT_MS = deps.SEND_TIMEOUT_MS;
  // 审查 81fae96 的建议（照做）：重发前那次等待原来写死 sleep(1500)，日志里也手写「1.5s」——
  // 两处各改一次才同步，改漏一处日志就开始撒谎。抽成常量，既给 sleep 也给日志用。
  const SEND_RETRY_DELAY_MS = 1500;
  const aiSent = deps.aiSent;
  const sleep = deps.sleep;

  function sendToQQ(key, msg) {
    const assertSendAllowed = captureSendGuard(key);
    const outMsg = consumeAppraisalTag(key, msg);
    // 令牌先抹（它们可能长得像路径片段），再过一遍净化：路径改写、凭据/老大信息打码。
    // 引用防注入：剥掉模型把召回/引用回显出来的行；剥空就当没话说，不发空消息。
    const unquoted = stripQuotedEcho(redactKnownTokensOnly(restoreInboundText(key, outMsg)));
    // 出站整形（试点）：剥工具标记 + 校验分段。试点期只取首段语义判断，
    // 不把一条消息拆成多条发送（那会改变发送计数/回执语义），待反例集跑够再开拆段。
    const shapedSegments = shapeOutbound(unquoted);
    if (shapedSegments.length === 0) {
      lastSendFailed.set(key, true);
      log('[出站整形] ' + key + ' 整形后为空，不发送');
      return Promise.resolve(false);
    }
    if (!String(unquoted).trim()) {
      lastSendFailed.set(key, true);
      log('[引用防注入] ' + key + ' 内容全是引用回显，不发送空消息');
      return Promise.resolve(false);
    }
    const prepared = cleanOutbound(key, unquoted);
    if (!prepared.ok) {
      // 记账成"这次没发出去"：否则调用方看 lastSendSucceeded()=true，
      // 会以为已经说过话而去刷新 lastAiReplyAt，实际对方什么也没收到。
      lastSendFailed.set(key, true);
      // 添加更详细的错误信息到日志
      const errorMsg = prepared.error || '未知拦截原因';
      log(`[路径拦截] ${key} 消息被拦截：${errorMsg}`);
      // 2026-12-16 合并移植（baseline 3ad1215）：被拦≠没发生，她得知道这句没出去。
      try {
        noteActionFailed({ action: '发消息', detail: `被路径拦截：${String(errorMsg).slice(0, 100)}`, channel: key, key });
      } catch { /* 回执失败不影响拦截判定 */ }
      appendActivity(`${key} 消息被拦截：${errorMsg}`);
      return Promise.resolve(false);
    }
    const [kind, id] = key.split(':');
    // 2026-12-06 统一出口检查：凭据/路径/聊天记录原文/地址/账号，命中就改或拦；
    // 审计落到 state/egress/audit.jsonl。这里只是内容闸，发不发得出去仍看平台与会话状态。
    const egress = guardEgress(STATE_DIR, {
      text: prepared.text,
      who: '小吉',
      target: String(id),
      channel: 'qq',
      action: 'send_message',
      cfg
    });
    if (!egress.ok) {
      lastSendFailed.set(key, true);
      log('[出口检查] ' + key + ' 消息未发送：' + egress.reason + (egress.hits && egress.hits.length ? '（' + describeHits(egress.hits) + '）' : ''));
      try {
        noteActionFailed({ action: '发消息', detail: `出口检查拦截：${String(egress.reason).slice(0, 100)}`, channel: key, key });
      } catch { /* ignore */ }
      appendActivity(key + ' 出口检查拦截：' + egress.reason);
      return Promise.resolve(false);
    }
    const safeMsg = egress.text;
    // 发送幂等闸（2026-11-01，isDuplicateSend @ repeat-guard.js）：同一会话同一文本
    // 90 秒内只发一次。病例：「什么游戏」「什么三角洲」「那玩别的吧」都在一分钟内
    // 被原样发了两遍（两次独立工具调用，复读闸门只拦同一次调用数组内的重复）。
    // 判重在发送串行链里逐条做（getSendChain() 保证顺序），重复的条目静默丢弃。
    const dupWindowMs = Math.max(10000, Number(cfg.socialV2?.send?.dupWindowMs) || 90000);
    // 分条发送（splitForQQ）会按标点/长度硬拆长文本，可能把 `[[face:微笑]]` 拦腰截断。
    // 先把表情标记压成不可拆的占位 token，拆完再还原 —— 否则用户会看到半截方括号。
    const guarded = protectFaceTags(safeMsg);
    const parts = splitForQQ(guarded.text).map((p) => restoreFaceTags(p, guarded.tags));
    lastSendFailed.delete(key);
    for (const part of parts) {
      setSendChain(getSendChain()
        .then(async () => {
          assertSendAllowed();
          // 幂等判重放在链内：前一个 part 真发完后才判下一个，顺序才可靠。
          // 2026-11-23：不再按 90s 预过滤——长句复读要看 90 分钟，判窗统一收进 isDuplicateSend。
          const ledger = recentSendLedger.get(key) ?? [];
          if (isDuplicateSend(ledger, part, Date.now(), dupWindowMs)) {
            log(`[reserved2] 发送幂等闸拦下 ${key} 的重复文本：「${part.slice(0, 30)}」（近期已发过同句：≥12 字长句看 90 分钟，短句看 ${Math.round(dupWindowMs / 1000)}s，未再发）`);
            appendActivity(`${key} [reserved2] 发送幂等闸拦下 1 句重复文本（未发出）`);
            return;
          }
          // 2026-12-27：账本推迟到发送成功之后写（见下方「真发出去了才记账」处）。
          // 原写法在 await 之前落账，重发一次仍失败时账本已占位——
          // 此后任何路径的重试都会被幂等闸拦成「近期已发过同句」，永久发不出去。
          // 与 onebotSend 同一套语法：[[face:微笑]] → 真的 QQ 表情段。
          const segs = buildSdkOutSegments(part);
          const sendOnce = () => (kind === 'private'
            ? withTimeout(bot.sendPrivateMessage(Number(id), segs), SEND_TIMEOUT_MS, 'QQ发送 ' + kind + ':' + id)
            : withTimeout(bot.sendGroupMessage(Number(id), segs), SEND_TIMEOUT_MS, 'QQ发送 ' + kind + ':' + id));
          let sentRes;
          try {
            sentRes = await sendOnce();
          } catch (error) {
            // 2026-12-23：只对「连接层确定没送达」的错误重发一次。
            // 现场：她说「递过去了」，实际 action-failed 里挂着 QQ 发送失败；根子是 OneBot 连接一断，
            // 这一句既没发出去也没人再试，而她只在上文里看到自己"打算发"。
            // 刻意**不**重试超时类（可能已送达，重发=老大收到两遍）。
            const m = String(error?.message ?? error);
            if (!isRetriableSendError(m)) throw error;
            log(`[发送重试] ${key} 连接层断（${m.slice(0, 60)}），${SEND_RETRY_DELAY_MS / 1000}s 后重发一次同一句`);
            await sleep(SEND_RETRY_DELAY_MS);
            sentRes = await sendOnce();
          }
          const sentMid = sentRes?.message_id ?? sentRes?.data?.message_id ?? sentRes?.messageId ?? sentRes?.data?.messageId;
          if (sentMid !== undefined && sentMid !== null && sentMid !== '') {
            try { openRecallWindow(STATE_DIR, { messageId: String(sentMid), target: String(id), channel: 'qq', at: Date.now() }, { cfg }); } catch { /* 记账失败不影响发送 */ }
          }
          // 2026-12-27：发送幂等账本也挪到这里（与上方删除的写入点配套）。
          // 原位置在 await 之前，失败时账本已占位，重试会被幂等闸永久拦下。
          // 重新 get 而不是复用发送前的 ledger 快照：链上可能已有别的分片写过。
          recentSendLedger.set(key, [...(recentSendLedger.get(key) ?? []), { text: part, ts: Date.now(), time: Date.now() }].slice(-50));
          saveSendLedgerSoon();
          // 真发出去了才记账：这句以后在 QQ 历史里出现时，能认出「是她说的」。
          aiSent.record(key, part);
          // 2026-12-16 合并移植（baseline 6dcdf4b）：真送出去了就销掉「没办成的那笔账」。
          try { noteActionSucceeded({ channel: key, key }); } catch { /* 销账失败不影响发送 */ }
        })
        .catch((error) => {
          lastSendFailed.set(key, true);
          log(`QQ 发送失败 (${key}):`, error?.message ?? error);
          // 2026-12-16 合并移植（baseline 3ad1215）：她的话没送出去，她得知道。
          try {
            noteActionFailed({ action: '发消息', detail: `QQ 发送失败：${String(error?.message ?? error).slice(0, 100)}`, channel: key, key });
          } catch { /* 回执失败不挡后续 */ }
        })
        .then(() => sleep(cfg.sendDelayMs)));
    }
    return getSendChain();
  }

  return sendToQQ;
}
