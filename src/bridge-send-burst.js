// 整函数搬出：sendBurstToQQ（83 行，原 src/bridge.js L12160~L12242）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-16 合并移植：baseline 的 3ad1215 / 6dcdf4b 在这条发送链上接了动作失败/销账回执。
// 2026-12-20 拆两层（函数体量棘轮 ≥100 行）：时长解析 → parseBurstTiming；
// 逐条入队 → queueBurst。行为不变，纯搬运，注释跟着各自那段走。
import { noteActionFailed, noteActionSucceeded } from './action-feedback.mjs';

function parseBurstTiming(cfgOrMin, maybeMax) {
  if (typeof cfgOrMin === 'object' && cfgOrMin !== null) {
    const cfg = cfgOrMin;
    const min = Math.max(0, Number(cfg.burstIntervalMinMs) || 1000);
    const max = Math.max(min, Number(cfg.burstIntervalMaxMs) || min);
    const longMin = Math.max(0, Number(cfg.longGapMinMs) || 8000);
    return {
      min,
      max,
      longProb: Math.min(1, Math.max(0, Number(cfg.longGapProbability) || 0)),
      longMin,
      longMax: Math.max(longMin, Number(cfg.longGapMaxMs) || longMin)
    };
  }
  const min = Math.max(0, Number(cfgOrMin) || 0);
  return { min, max: Math.max(min, Number(maybeMax) || min), longProb: 0, longMin: 0, longMax: 0 };
}

// 逐条入队。ctx 里带齐 createSendBurstToQQ 捕获的全部依赖 + 本批的输出数组。
function queueBurst(ctx, messages, timing, dupWindowMs) {
  const {
    key, id, kind, cfg, cleanOutbound, redactKnownTokensOnly, guardEgress, STATE_DIR,
    isDuplicateSend, recentSendLedger, log, appendActivity, buildSdkOutSegments,
    withTimeout, SEND_TIMEOUT_MS, bot, openRecallWindow, sent, burstIds,
    saveSendLedgerSoon, lastSendFailed, getSendChain, setSendChain, assertSendAllowed,
    randInt, sleep
  } = ctx;
  for (let i = 0; i < messages.length; i++) {
    // 这条通道直连 bot、不走 sendToQQ，所以净化必须在这里再做一次
    // （调用方通常已净化，重复一遍只是兜底，且对已打码文本是幂等的）。
    const prepared = cleanOutbound(key, redactKnownTokensOnly(messages[i]));
    if (!prepared.ok) continue;       // 净化不掉的单条直接不发，不连累其余几条
    const burstGuard = guardEgress(STATE_DIR, {
      text: prepared.text,
      who: '小吉',
      target: String(id),
      channel: 'qq',
      action: 'send_message',
      cfg
    });
    if (!burstGuard.ok) continue;     // 出口检查拦下的单条也不发，不连累其余几条
    const msg = burstGuard.text;
    const isLast = i === messages.length - 1;
    setSendChain(getSendChain()
      .then(async () => {
        assertSendAllowed();
        // 发送幂等判重（与 sendToQQ / sendMessagesV2 同账本同口径）：前一条真发完后才判下一条，
        // 避免兜底转发、主动连发把同一句重复灌进 QQ。命中则整条跳过，不发、不记账。
        if (typeof isDuplicateSend === 'function') {
          const ledger = recentSendLedger.get(key) ?? [];
          if (isDuplicateSend(ledger, msg, Date.now(), dupWindowMs)) {
            log(`[reserved2] 发送幂等闸拦下 ${key} 的重复文本（burst 通道）：「${String(msg).slice(0, 30)}」（近期已发过同句：≥12 字长句看 90 分钟，短句看 ${Math.round(dupWindowMs / 1000)}s，未再发）`);
            try { appendActivity?.(`${key} [reserved2] 发送幂等闸拦下 1 句重复文本（burst 通道，未发出）`); } catch { /* 活动记账失败不挡发送 */ }
            return;
          }
        }
        // 复用 sendToQQ 同款 segment 构造：[[face:xx]] → 真 QQ 表情段，文本照常转义。
        // 原先这里直接 text(escapeCqText(msg)) 发纯文本段，导致走 qq_send_burst / 主动发送
        // 时 [[face:右哼哼]] 之类被当字符直发（截图那个 bug）。
        const burstSegs = buildSdkOutSegments(msg);
        const burstRes = kind === 'private'
          ? await withTimeout(bot.sendPrivateMessage(Number(id), burstSegs), SEND_TIMEOUT_MS, 'QQ发送 ' + kind + ':' + id)
          : await withTimeout(bot.sendGroupMessage(Number(id), burstSegs), SEND_TIMEOUT_MS, 'QQ发送 ' + kind + ':' + id);
        const burstMid = burstRes?.message_id ?? burstRes?.data?.message_id ?? burstRes?.messageId ?? burstRes?.data?.messageId;
        if (burstMid !== undefined && burstMid !== null && burstMid !== '') {
          try { openRecallWindow(STATE_DIR, { messageId: String(burstMid), target: String(id), channel: 'qq', at: Date.now() }, { cfg }); } catch { /* 记账失败不影响发送 */ }
        }
        sent.push(msg);
        burstIds.push(burstMid == null ? null : String(burstMid));
        // 2026-12-08：这条通道以前不写发送幂等账本，于是「文字 + 表情」里的文字
        // 绕过复读闸——01:02 与 01:04 同一句「忍心，困了就得睡…」连发两遍，
        // 本地还各记一条（一条没 id），上下文里同一句出现两次。
        try {
          const ledger = recentSendLedger.get(key) ?? [];
          recentSendLedger.set(key, [...ledger, { text: msg, ts: Date.now(), time: Date.now() }].slice(-50));
          saveSendLedgerSoon();
        } catch { /* 账本写失败不挡发送 */ }
        // 2026-12-16 合并移植（baseline 6dcdf4b）：真送出去了就销掉「没办成的那笔账」。
        // 只有先失败过的会话才记（action-feedback 内部判），不然每句都写一条会灌满事件流。
        try { noteActionSucceeded({ channel: key, key }); } catch { /* 销账失败不影响发送 */ }
      })
      .catch((error) => {
        log(`QQ 发送失败 (${key}):`, error?.message ?? error);
        // 与 sendToQQ 同样的失败记账。少了这一步，调用方 `lastSendSucceeded(key)`
        // 会把「一条都没发出去」当成「我已经说过话了」：刷新 lastActiveMessageAt /
        // lastAiReplyAt 并抑制后续接话，而群里什么都没收到 —— 静默丢回复。
        lastSendFailed.set(key, true);
        // 2026-12-16 合并移植（baseline 3ad1215）：她的话没送出去，她得知道
        //（否则按「我已经说了」继续往下走）。
        try {
          noteActionFailed({ action: '发消息', detail: `QQ 发送失败：${String(error?.message ?? error).slice(0, 100)}`, channel: key, key });
        } catch { /* 回执失败不挡后续 */ }
      }));
    if (!isLast) {
      const useLong = timing.longProb > 0 && Math.random() < timing.longProb;
      const delay = useLong ? randInt(timing.longMin, timing.longMax) : randInt(timing.min, timing.max);
      setSendChain(getSendChain().then(() => sleep(delay)));
    }
  }
}

export function createSendBurstToQQ(deps) {
  const guardEgress = deps.guardEgress;
  const openRecallWindow = deps.openRecallWindow;
  const recentSendLedger = deps.recentSendLedger;
  const log = deps.log;
  const lastSendFailed = deps.lastSendFailed;
  const randInt = deps.randInt;
  const captureSendGuard = deps.captureSendGuard;
  const cleanOutbound = deps.cleanOutbound;
  const redactKnownTokensOnly = deps.redactKnownTokensOnly;
  const buildSdkOutSegments = deps.buildSdkOutSegments;
  const saveSendLedgerSoon = deps.saveSendLedgerSoon;
  const bot = deps.bot;
  const cfg = deps.cfg;
  // 发送幂等判重与 sendToQQ / sendMessagesV2 同一套；这条通道以前只记账不判重，
  // 兜底转发/主动连发的同一句会绕过复读闸直接发出去（15:48~15:50 私聊同句连发 3~4 遍）。
  const isDuplicateSend = deps.isDuplicateSend;
  const appendActivity = deps.appendActivity;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getSendChain = deps.getSendChain;
  const setSendChain = deps.setSendChain;
  const STATE_DIR = deps.STATE_DIR;
  const withTimeout = deps.withTimeout;
  const SEND_TIMEOUT_MS = deps.SEND_TIMEOUT_MS;
  const sleep = deps.sleep;

  function sendBurstToQQ(key, messages, socialCfgOrMin, maybeMax) {
    const [kind, id] = key.split(':');
    const sent = [];
    // 与 sent 平行：第 i 个成功发出的消息对应的平台 message_id（取不到为 null）。
    // 2026-12-08：调用方要把这批消息记账（recentMessages / aiSent），没有 id 就退化成
    // 「本地有这句、QQ 那边对不上号」——引用解析会去问网关，问回来的可能不是这一句。
    const burstIds = [];
    // 与 sendToQQ 同口径的幂等判窗（长句长窗在 isDuplicateSend 内部另算）。
    const dupWindowMs = Math.max(10000, Number(cfg.socialV2?.send?.dupWindowMs) || 90000);
    queueBurst({
      key, id, kind, cfg, cleanOutbound, redactKnownTokensOnly, guardEgress, STATE_DIR,
      isDuplicateSend, recentSendLedger, log, appendActivity, buildSdkOutSegments,
      withTimeout, SEND_TIMEOUT_MS, bot, openRecallWindow, sent, burstIds,
      saveSendLedgerSoon, lastSendFailed, getSendChain, setSendChain,
      assertSendAllowed: captureSendGuard(key), randInt, sleep
    }, messages, parseBurstTiming(socialCfgOrMin, maybeMax), dupWindowMs);
    return getSendChain().then(() => {
      // 与 sendMessagesV2 同形：ids 挂成不可枚举属性，JSON 序列化和 for..of 都不受影响。
      try {
        Object.defineProperty(sent, 'ids', { value: burstIds.slice(), enumerable: false, configurable: true, writable: true });
      } catch { /* 冻结数组等极端情况：没挂上就退回 null，不影响发送结果 */ }
      return sent;
    });
  }

  return sendBurstToQQ;
}
