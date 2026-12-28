import { default as path } from 'node:path';
import { createSaveSendLedgerSoon } from './bridge-save-send-ledger-soon.js';
import { recentSendLedger, inboundShield, modelTierQuarantine, tierQuotaStrikes, modelTierFailAt, modelProviderQuarantine } from './bridge-state.js';
import { default as fs } from 'node:fs';
import { log } from './bridge-log.js';
import { buildOutboundOptions, describeHits } from './outbound/outbound-guard.js';
import { createShieldInboundPrompt } from './bridge-shield-inbound-prompt.js';
import { isInboundRedactEnabled, shieldIfEnabled, mergePlaceholders } from './pii-shield.js';
import { createNotifyOwnerOutboundBlocked } from './bridge-notify-owner-outbound-blocked.js';
import { createCaptureTasteFromSelfText } from './bridge-capture-taste-from-self-text.js';
import { captureTasteFromText } from './taste/taste-lib.js';
import { createConsumeAppraisalTag } from './bridge-consume-appraisal-tag.js';
import { parseAppraisalTag } from './emotion/emotion-appraisal.js';
import { resolveDispositionConfig, applyEmotionEvents } from './disposition-lib.js';
import { createQueryGroupMuteV2 } from './bridge-query-group-mute-v2.js';
import { createOnebotDeleteMessage } from './bridge-onebot-delete-message.js';
import { createPromotionPolicyCfg } from './bridge-promotion-policy-cfg.js';
import { createReadPoolLedger } from './bridge-read-pool-ledger.js';
import { createComputePromotionCandidates } from './bridge-compute-promotion-candidates.js';
import { parseExpireAt } from './bridge-pure-utils.js';
import { noteBalanceSample, observedBurnPerDay, applyLedgerSpend, applyLedgerTopUp } from './bridge-islands-peel-1.js';
import { createPromotionTierOf } from './bridge-promotion-tier-of.js';
import { createMaintainPoolLedger } from './bridge-maintain-pool-ledger.js';
import { createIsSafeLocalMediaPath, createIsSafeSelfMediaPath } from './bridge-is-safe-local-media-path.js';
import { createIsTierQuarantined } from './bridge-is-tier-quarantined.js';
import { providerOf } from './bridge-pure-utils-misc.js';
import { normalizePromoTiers } from './bridge-pure-utils-more.js';
import { createPluginProxyMarkOk } from './bridge-plugin-proxy-mark-ok.js';
import { createPluginProxyMarkFail } from './bridge-plugin-proxy-mark-fail.js';
import { createPluginProxyWorkspace } from './bridge-plugin-proxy-workspace.js';
import { unwrap } from './dsh/dsh-client.js';
import { createLiveCreditOf } from './bridge-live-credit-of.js';
import { readDumateCredits } from './dumate-credits.mjs';
import { createPromotionSurplusOf } from './bridge-promotion-surplus-of.js';
import { createProviderFullyUncallable } from './bridge-provider-fully-uncallable.js';
import { createPluginProxyHealthLoad } from './bridge-plugin-proxy-health-load.js';
import { createPluginProxyHealthSave } from './bridge-plugin-proxy-health-save.js';
// 阶段函数：runStage05（原 D:/qq-bridge-split/src/bridge.js L7914~L8851，共 938 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage05(scope) {
scope.sessionEpoch = 0;


  // QQ 发送队列（顺序发送 + 间隔，避免触发频率限制）
  scope.sendChain = Promise.resolve();

  /**
   * 路径预处理：在Markdown转换前处理路径，避免路径逃脱检测
   * @param {string} text 原始文本
   * @returns {string} 预处理后的文本
   */


  // redactKnownTokensOnly 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 判重账本落盘（2026-12-11，抄作业：Telegram random_id / Temporal 幂等键）──
  // 为什么：这张账本以前只在内存里，**进程一重启就清零**。今天重启了 5 次，每次之后
  // 前 90 分钟说过的长句、前 90 秒说过的短句全都可以再发一遍——「重启后马上又来一遍」
  // 一直是这套判重的隐形漏洞，而且它和技术上"她爱重复"长得一模一样，很难从日志分辨。
  // 做法刻意选最轻的一版（不是全量 outbox）：
  //   · 账本本来就是在真正调用发送**之前**写进去的（22989 / 24534 两处），所以落盘之后，
  //     "发出去但没收到回执/进程被杀"这一档自动变成「按已发处理」——正是保守幂等要的语义；
  //   · 启动时读回，只保留 95 分钟内的条目（比最长判重窗 90 分钟多留 5 分钟余量）；
  //   · 写入延迟 1.5 秒合并：消息再密也只多一次小文件写，不会每条消息都落盘。
  // 没做的：跨进程的 pending/confirm 状态机与补发（那需要能向 QQ 查证某条是否送达，
  // 网关没给这个接口，硬做只能靠猜，反而会造出新的重复）。
  const SEND_LEDGER_FILE = path.join(scope.STATE_DIR, 'send-ledger.json');
  const SEND_LEDGER_KEEP_MS = 95 * 60 * 1000;
  let sendLedgerTimer = null;
  // 函数体已搬到 src/bridge-save-send-ledger-soon.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let saveSendLedgerSoonImpl = null;
  function saveSendLedgerSoon(...args) {
    if (!saveSendLedgerSoonImpl) saveSendLedgerSoonImpl = createSaveSendLedgerSoon({ recentSendLedger: recentSendLedger, fs: fs, SEND_LEDGER_FILE, getSendLedgerTimer: () => sendLedgerTimer, setSendLedgerTimer: (v) => { sendLedgerTimer = v; }});
    return saveSendLedgerSoonImpl(...args);
  }
  scope.saveSendLedgerSoon = saveSendLedgerSoon;
  (function loadSendLedger() {
    try {
      const raw = JSON.parse(fs.readFileSync(SEND_LEDGER_FILE, 'utf8'));
      const floor = Date.now() - SEND_LEDGER_KEEP_MS;
      let restored = 0;
      for (const [k, list] of Object.entries(raw?.ledger ?? {})) {
        if (!Array.isArray(list)) continue;
        const alive = list.filter((e) => e && (Number(e.time ?? e.ts) || 0) >= floor);
        if (alive.length) { recentSendLedger.set(k, alive); restored += alive.length; }
      }
      if (restored) log(`[reserved2] 判重账本已从磁盘恢复 ${restored} 条（跨重启判重生效）`);
    } catch { /* 首次运行没有文件，正常 */ }
  })();


  /**
   * 抹掉「表情名写错」的 `[[face:xxx]]` 标记（出站发送前统一收口）。
   *
   * splitFaceText 对未知表情名的策略是"保留原文"，好让模型下一轮自己看到"这个没发出去"；
   * 但出站是拿模型正文**原文直发**的，原样保留就等于让对方看到一串方括号
   * （实测 hy3 写的 `[[face:憨笑]]` 就不在表情表里）。
   * 所以这里只做一件事：认得出的留着（下游 splitFaceText 会翻成真表情段），认不出的直接抹掉。
   * 2026-11-16：上限从 20 放宽到 40，与 qq-face-lib 的 FACE_TAG_RE 对齐 ——
   * 名字 21~40 字的长标记原先既不转换也不抹除，会原样发到 QQ。
   */


  /**
   * 表情表是 main() 里异步拉的：进程刚起来那几秒 getFaceTable() 还是空表，
   * 这段时间发出的 `[[face:x]]` 会被 splitFaceText 当未知名原样保留 → 对方看到方括号。
   * 发送前若表为空，同步读一次落盘缓存（本地文件，毫秒级），把这段窗口堵上。
   * 缓存也读不到时保持空表：此时 stripUnknownFaceTags 会把标记全抹掉，
   * 最坏是少一个表情，绝不会把 `[[face:…]]` 字样发给对方。
   */
  // 函数体已搬到 src/bridge-ensure-face-table-ready-sync.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.ensureFaceTableReadySyncImpl = null;
  // ensureFaceTableReadySync 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-build-sdk-out-segments.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildSdkOutSegmentsImpl = null;
  // buildSdkOutSegments 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 出站净化收口（2026-10-31 晚）────────────────────────────────────────────
  //
  // 口径变了，别按旧逻辑理解：以前是「SENSITIVE_RE 命中 → 整条回复丢掉，给对方发一句
  // ⚠️ 被安全策略拦截」。2026-10-30 23:37 私聊 2210609682 就是这么被误伤的 ——
  // 她觉得“我只回了个『完了』”，对面只收到一句像系统告警的东西，而且原文不留档、
  // 事后查不出命中哪条规则。
  //
  // 现在：**路径改写、凭据/老大信息打码，话照说**；只有净化完仍疑似敏感的才不发，
  // 而且只通知老大，不再吓唬对话里的人。实现见 src/outbound/outbound-guard.js。
  //
  // 为什么放在这一层：所有出站文本（自动回复、时间线分段、MCP 工具发送、系统提示）
  // 最后都会过 sendToQQ 或某个 /api/send* 端点，收口在这里就不怕新增路径忘了审计。
  let outboundOptsCache = { cfg: null, opts: null };
  function outboundOptions() {
    // 按 cfg 对象身份缓存：config.json 热重载会换掉 cfg，这里跟着重建。
    if (outboundOptsCache.cfg !== scope.cfg) outboundOptsCache = { cfg: scope.cfg, opts: buildOutboundOptions(scope.cfg) };
    return outboundOptsCache.opts;
  }
  scope.outboundOptions = outboundOptions;

  scope.INBOUND_SHIELD_TTL_MS = 2 * 60 * 60 * 1000;

  // 函数体已搬到 src/bridge-shield-inbound-prompt.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let shieldInboundPromptImpl = null;
  function shieldInboundPrompt(...args) {
    if (!shieldInboundPromptImpl) shieldInboundPromptImpl = createShieldInboundPrompt({ isInboundRedactEnabled: isInboundRedactEnabled, shieldIfEnabled: shieldIfEnabled, inboundShield: inboundShield, mergePlaceholders: mergePlaceholders, log: log, cfg: scope.cfg });
    return shieldInboundPromptImpl(...args);
  }
  scope.shieldInboundPrompt = shieldInboundPrompt;

  // restoreInboundText 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 审计留痕：只写类别与形状（路径:盘符 / 凭据:token / 老大信息:QQ号），**不写原文**。 */


  /**
   * 净化一条出站文本。返回 { ok:true, text } 或 { ok:false, error }（后者不发）。
   * 所有需要"先净化再发送"的地方都走这里，别再各写一遍 SENSITIVE_RE.test。
   */
  /** 按行摘掉纯幕后话；整条只剩这些时不发。用 charCode 拼换行，避免转义歧义。 */


  // 函数体已搬到 src/bridge-clean-outbound.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.cleanOutboundImpl = null;
  // cleanOutbound 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 净化后仍被拦下时：只告诉老大，不再给对方发系统告警。 */
  // 函数体已搬到 src/bridge-notify-owner-outbound-blocked.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let notifyOwnerOutboundBlockedImpl = null;
  async function notifyOwnerOutboundBlocked(...args) {
    if (!notifyOwnerOutboundBlockedImpl) notifyOwnerOutboundBlockedImpl = createNotifyOwnerOutboundBlocked({ describeHits: describeHits, log: log, sendToQQ: scope.sendToQQ, cfg: scope.cfg });
    return notifyOwnerOutboundBlockedImpl(...args);
  }
  scope.notifyOwnerOutboundBlocked = notifyOwnerOutboundBlocked;

  /**
   * 好恶自动抓取（2026-11-27）：从她自己发出的正文里认"我最近在玩X / 我最喜欢X"这类
   * 第一人称明确表态，落进 taste 账本（source=auto）。显式 qq_taste 仍优先，方向冲突时不覆盖。
   * 纯本地正则、零 token；抓错顶多多一条可删的口味，不会影响消息发送。
   */
  // 函数体已搬到 src/bridge-capture-taste-from-self-text.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let captureTasteFromSelfTextImpl = null;
  function captureTasteFromSelfText(...args) {
    if (!captureTasteFromSelfTextImpl) captureTasteFromSelfTextImpl = createCaptureTasteFromSelfText({ captureTasteFromText: captureTasteFromText, log: log, tasteEnabled: scope.tasteEnabled, tasteCfg: scope.tasteCfg, tasteStore: scope.tasteStore });
    return captureTasteFromSelfTextImpl(...args);
  }

  /**
   * 情绪自评收口（2026-11-27）：抽出 [[feel:...]] 并落账，返回剥干净的正文。
   * 所有出站文本（SDK 直发 sendToQQ / 二代 qq_send_message → onebotSend）都要过这一道，
   * 否则标记会跟着消息发到 QQ。
   */
  // 函数体已搬到 src/bridge-consume-appraisal-tag.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let consumeAppraisalTagImpl = null;
  function consumeAppraisalTag(...args) {
    if (!consumeAppraisalTagImpl) consumeAppraisalTagImpl = createConsumeAppraisalTag({ parseAppraisalTag: parseAppraisalTag, log: log, resolveDispositionConfig: resolveDispositionConfig, applyEmotionEvents: applyEmotionEvents, captureTasteFromSelfText, peopleEmotion: scope.peopleEmotion, cfg: scope.cfg , STATE_DIR: scope.STATE_DIR});
    return consumeAppraisalTagImpl(...args);
  }
  scope.consumeAppraisalTag = consumeAppraisalTag;

  // 函数体已搬到 src/bridge-send-text.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendToQQImpl = null;
  // sendToQQ 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 上一批发往该会话的消息是否全部成功。 */



  // 超长段落：先按次要标点拆，再按字符硬拆，保证不丢内容、不退回单条长消息。
  // URL 会被当作不可拆分的原子，避免把 https://... 这种整条网页地址拆断。
  // 新分句逻辑：分句权交给 AI。
  // AI 用空格表示“这里要分成下一条消息”，桥接按空格拆条；
  // 不想分条时用标点连接、不加空格即可。单条消息只做 maxReplyChars（默认 500 字）安全硬拆。


  // 分条发送：与 sendToQQ 共用同一 sendChain，严格顺序；条间随机间隔，
  // 有概率使用长间隔（错落感）；最后一条后不再 sleep。
  // 函数体已搬到 src/bridge-send-burst.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendBurstToQQImpl = null;
  // sendBurstToQQ 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // ── 群禁言识别（2026-10-29）──────────────────────────────────────────────
  //
  // 背景：机器人被群管禁言后，QQ 对**每一条** send_group_msg 都回 result=120，
  // 网关给回来的只有一行 `send group message rejected: result=120 err=`。
  // 桥接原来把这句原样当成"发送失败"抛给模型，模型拿不到任何可用信息，就自己
  // 编了个理由：「我目前无法参与QQ群聊，因为系统限制我只能使用特定的QQ MCP工具，
  // 而这些工具当前不在我的可用范围内」——工具明明好着（实测 14:24~14:48 反复这么说，
  // 期间她在私聊里一切正常）。
  //
  // 这套函数补三件事：
  //   1. 查：问网关要 shut_up_timestamp（单禁言）与 group_all_shut（全员禁言）；
  //   2. 记：落到会话态 st.mute，重启后仍知道；写进每次唤醒的【此刻状态】；
  //   3. 拦：发送前直接拒绝并说明"你被禁言到几点"，不让她在禁言期反复撞墙。
  scope.MUTE_QUERY_TTL_MS = 60 * 1000;

  /** 问网关要一个群对机器人的禁言状态。查不到返回 null（不影响发送）。 */
  // 函数体已搬到 src/bridge-query-group-mute-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let queryGroupMuteV2Impl = null;
  async function queryGroupMuteV2(...args) {
    if (!queryGroupMuteV2Impl) queryGroupMuteV2Impl = createQueryGroupMuteV2({ cfg: scope.cfg, selfUserId: scope.selfUserId });
    return queryGroupMuteV2Impl(...args);
  }
  scope.queryGroupMuteV2 = queryGroupMuteV2;

  /** 刷新并缓存某群的禁言状态（TTL 内不重复问网关）。返回 st.mute。 */
  // 函数体已搬到 src/bridge-refresh-group-mute-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.refreshGroupMuteV2Impl = null;
  // refreshGroupMuteV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /**
   * 发言前统一预检：群会话被禁言时直接抛错，并写清"禁言到几点"。
   *
   * 为什么要在**每一类**出站动作前都调：文本走 onebotSend，贴纸/图片/语音/梗图
   * 各自直连网关的 send_group_msg（不经过 onebotSend）。只在文本口拦，她禁言时
   * 换个工具发图照样撞 result=120，然后继续编理由。
   */
  // 函数体已搬到 src/bridge-assert-group-speakable.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.assertGroupSpeakableImpl = null;
  // assertGroupSpeakable 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-onebot-send.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.onebotSendImpl = null;
  // onebotSend 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 撤回：OneBot v11 delete_msg。message_id 可能是数字或 4 字节哈希，两种都按原样传。
  // 函数体已搬到 src/bridge-onebot-delete-message.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let onebotDeleteMessageImpl = null;
  async function onebotDeleteMessage(...args) {
    if (!onebotDeleteMessageImpl) onebotDeleteMessageImpl = createOnebotDeleteMessage({ cfg: scope.cfg });
    return onebotDeleteMessageImpl(...args);
  }
  scope.onebotDeleteMessage = onebotDeleteMessage;


  // 解析常见图片宽高（PNG/JPEG/GIF；WebP 暂不解析返回 null）。
  // 用于限制“图片炸弹”的解码像素量。



  // 媒体上限（config.json 可调，但必须收敛到安全区间）：
  //   maxBytes  —— 单条消息里图片/表情的总字节上限。8MB 能覆盖绝大多数动图表情；
  //                太大会让 base64 常驻内存（×1.33）并拖慢 DSH 上传。
  //   maxPixels —— 单张图解码像素上限（防图片炸弹），与 DSH 的 64MP 默认一致。
  //   maxCount  —— 单条消息最多处理几张（防止一次 @ 带 20 张图把模型上下文撑爆）。
  const maxMediaBytesLimit = (() => {
    const n = Number(scope.cfg.socialV2?.media?.maxBytes);
    return Number.isFinite(n) && n > 0 ? Math.min(20 * 1024 * 1024, Math.max(256 * 1024, Math.round(n))) : 8 * 1024 * 1024;
  })();
  scope.MAX_MEDIA_COUNT = (() => {
    const n = Number(scope.cfg.socialV2?.media?.maxCount);
    return Number.isFinite(n) && n > 0 ? Math.min(8, Math.max(1, Math.round(n))) : 5;
  })();
  scope.MAX_MEDIA_BYTES = maxMediaBytesLimit; // 单条消息图片总字节上限
  // 2026-10-27：是否真的把图片字节塞进模型请求。纯文本模型（glm-4.5-flash）收到 image part 会 1210，
  // 关掉后仍保留 [图片1]/[表情:x] 之类的文字标签，模型知道"这有个图"但看不见。
  scope.SEND_IMAGES = scope.cfg.socialV2?.media?.sendImages !== false;
  scope.MAX_MEDIA_PIXELS = (() => {
    const n = Number(scope.cfg.socialV2?.media?.maxPixels);
    return Number.isFinite(n) && n > 0 ? Math.min(64_000_000, Math.max(1_000_000, Math.round(n))) : 64_000_000;
  })(); // 单张图片像素上限，防止“图片炸弹”解码拖垮 DSH
  scope.MAX_MEDIA_STORE_PER_KEY = 500; // 每个会话最多缓存多少条消息的媒体元数据，防止无限增长

  // ── 喂给模型的那一份：体积与动图形态归一化 ────────────────────────────────
  //
  // 为什么必须在这里动手（而不是"让 DSH 自己处理"）：
  //   ① DSH 的 MCP 图片入口用正则校验 base64，实测量级 ≥4,474,880 字符（原始字节 ≥3.20 MiB）
  //      必抛 RangeError: Maximum call stack size exceeded，工具结果被降级成
  //      `[image unavailable: image/gif; Maximum call stack size exceeded; …]` —— 模型只看到一行错误。
  //      而下面的 MAX_MEDIA_BYTES 是**抓取**上限（默认 8 MiB），故意留着不动：
  //      得先把大图抓下来，才有机会压小它。
  //   ② DSH 对 image/gif 一律归一化成单帧，模型永远只看第一帧，且不知道那是动图。
  //      动图在桥接侧抽帧拼图后，信息量反而更高（实测 4.83MB/200 帧 → 92KB/269ms）。
  //
  // 上限默认值见 media-normalize.js 的 MEDIA_DEFAULTS；config.json 的 socialV2.media 可覆盖。
  // ⚠️ 只用于**喂模型**的出口。collectStickerV2 走 fetchOneBotImage 的原始字节，不能经过这里，
  //    否则收藏下来的表情会变成拼图/降采样版本。
  scope.modelMediaLimits = (() => {
    const m = scope.cfg.socialV2?.media ?? {};
    const v = m.video ?? {};
    return {
      enabled: m.normalize !== false,
      maxModelBytes: m.maxModelBytes,
      maxLongEdge: m.maxLongEdge,
      gifFrames: m.gifFrames,
      gifTile: m.gifTile,
      timeoutMs: m.normalizeTimeoutMs,
      ffmpegPath: process.env.FFMPEG_PATH || scope.cfg.socialV2?.voice?.ffmpegPath || null,
      // 动图→MP4 转码参数（见 media-normalize.js 的 VIDEO_DEFAULTS）。只影响「送进
      // video_url 的那一份」，不改变任何落盘原件。
      maxWidth: v.maxWidth,
      fps: v.fps,
      maxSeconds: v.maxSeconds,
      transcodeTimeoutMs: v.transcodeTimeoutMs
    };
  })();

  // ── 归一化图片落盘缓存（2026-11-14）────────────────────────────────────
  // 为什么需要这一层：DSH 在把 tool/result 交给模型之前，会按「这条 route 是否声明
  // 图片输入」做内容投影。router-vision 是 dsh-vision-router 的运行期别名，静态模型
  // 目录（llm-pi-ai.providers）里没有它的条目，于是 tool/result 里的 image block 在
  // 投影时被换成 "not readable by this text-only model" 占位符 —— 像素根本没到模型，
  // 模型只能对用户说"我看不清"。桥接侧一切正常（图取到了、attachmentId 也在结构体里），
  // 断点在投影层，且 DVR 的 rewriteImages 闸门只管历史消息、管不到这一步。
  //
  // 对策不是去和投影层对抗，而是给模型第二条确定性通道：把「模型本该看到的同一份字节」
  // 落盘，并把绝对路径写进工具的文本部分；模型据此调 vision_describe(paths=[...]) 就能
  // 真正读到像素。目录必须放在 state/agents 下 —— 那正是 QQ 会话的 DSH 工作目录(cwd)，
  // 插件的 fs.resolve() 读它不会越界。
  scope.MEDIA_CACHE_DIR = path.join(scope.STATE_DIR, 'agents', 'media-cache');
  scope.MEDIA_CACHE_MAX_FILES = 600;
  scope.MEDIA_CACHE_KEEP_FILES = 300;
  scope.MEDIA_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  scope.mediaCachePruneAt = 0;


  /** 内容寻址落盘：同一张图反复看只占一份，返回绝对路径；失败只记日志不影响内联返回。 */
  // 函数体已搬到 src/bridge-cache-model-media.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.cacheModelMediaImpl = null;
  // cacheModelMedia 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 清过期 + 超量时按 mtime 留新的；10 分钟最多跑一次，别让每次看图都扫目录。 */
  // 函数体已搬到 src/bridge-prune-media-cache.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pruneMediaCacheImpl = null;
  // pruneMediaCache 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 把一张已抓到的图片整理成模型可安全消费的形态。
   * @returns {Promise<{ok:boolean, buffer?:Buffer, mimeType?:string, note?:string, error?:string, localPath?:string}>}
   *          ok=false 表示"压不到可用体积"——调用方必须把它变成一句可读的失败原因，
   *          绝不发注定被 DSH 丢掉的字节（那样模型只会看到看不懂的英文错误）。
   *          localPath 是归一化后那份字节的绝对路径，供模型在图片被投影成占位符时
   *          用 vision_describe 直接读取（见上面 MEDIA_CACHE_DIR 的说明）。
   */
  // 函数体已搬到 src/bridge-to-model-media.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
function promotionPolicyCfg(...args) {
    if (!scope.promotionPolicyCfgImpl) scope.promotionPolicyCfgImpl = createPromotionPolicyCfg({ PROMOTION_DEFAULTS: scope.PROMOTION_DEFAULTS, cfg: scope.cfg });
    return scope.promotionPolicyCfgImpl(...args);
  }
  scope.promotionPolicyCfg = promotionPolicyCfg;
function readPoolLedger(...args) {
    if (!scope.readPoolLedgerImpl) scope.readPoolLedgerImpl = createReadPoolLedger({ fs: fs, POOL_LEDGER_FILE: scope.POOL_LEDGER_FILE, poolLedgerCache: scope.poolLedgerCache, getPoolLedgerCache: () => scope.poolLedgerCache, setPoolLedgerCache: (v) => { scope.poolLedgerCache = v; }});
    return scope.readPoolLedgerImpl(...args);
  }
  scope.readPoolLedger = readPoolLedger;
function computePromotionCandidates(...args) {
    if (!scope.computePromotionCandidatesImpl) scope.computePromotionCandidatesImpl = createComputePromotionCandidates({ parseExpireAt: parseExpireAt, noteBalanceSample: noteBalanceSample, observedBurnPerDay: observedBurnPerDay, liveCreditOf: scope.liveCreditOf, providerFullyUncallable: scope.providerFullyUncallable, promotionSurplusOf: scope.promotionSurplusOf, PROMOTION_DEFAULTS: scope.PROMOTION_DEFAULTS, quotaMonitorState: scope.quotaMonitorState });
    return scope.computePromotionCandidatesImpl(...args);
  }
  scope.computePromotionCandidates = computePromotionCandidates;
function promotionTierOf(...args) {
    if (!scope.promotionTierOfImpl) scope.promotionTierOfImpl = createPromotionTierOf({ modelWindowOf: scope.modelWindowOf, cfg: scope.cfg });
    return scope.promotionTierOfImpl(...args);
  }
  scope.promotionTierOf = promotionTierOf;
function maintainPoolLedger(...args) {
    if (!scope.maintainPoolLedgerImpl) scope.maintainPoolLedgerImpl = createMaintainPoolLedger({ parseExpireAt: parseExpireAt, applyLedgerSpend: applyLedgerSpend, applyLedgerTopUp: applyLedgerTopUp, fs: fs, log: log, liveCreditOf: scope.liveCreditOf, POOL_LEDGER_FILE: scope.POOL_LEDGER_FILE, poolLedgerCache: scope.poolLedgerCache , atomicWriteJson: scope.atomicWriteJson, setPoolLedgerCache: (v) => { scope.poolLedgerCache = v; } });
    return scope.maintainPoolLedgerImpl(...args);
  }
  scope.maintainPoolLedger = maintainPoolLedger;
function persistAutoPromotion(plan) {
    try {
      scope.atomicWriteJson(scope.PROMOTION_AUTO_FILE, plan || { at: Date.now(), tiers: [], _note: '当前无临期待销积分' });
    } catch { /* 落盘失败只影响观测，不影响调度 */ }
  }
  scope.persistAutoPromotion = persistAutoPromotion;
function isSafeLocalMediaPath(...args) {
    if (!scope.isSafeLocalMediaPathImpl) scope.isSafeLocalMediaPathImpl = createIsSafeLocalMediaPath({ fs: fs, path: path, cfg: scope.cfg });
    return scope.isSafeLocalMediaPathImpl(...args);
  }
  scope.isSafeLocalMediaPath = isSafeLocalMediaPath;
// 2026-12-24：她自己发出去的图（state/generated 下的生成图、state/album-out 下的相册图）
// 的取回白名单。与上面那个入站缓存白名单刻意分开，见 bridge-is-safe-local-media-path.js 注释。
function isSafeSelfMediaPath(...args) {
    if (!scope.isSafeSelfMediaPathImpl) {
      scope.isSafeSelfMediaPathImpl = createIsSafeSelfMediaPath({
        fs: fs, path: path,
        // 2026-12-25 老大选 A 案：把她的 playground 一起放进「能发出去的图」。
        // 起因是她拍的主桌面截图落在 <root>/playground/shot-*.png，不在这里 → qq_send_image 直接拒。
        // 风险老大已知并接受：白名单按**目录**算，这个目录里还有她自己写的 note-/windows-/her-day-*.md，
        // 等于她整个 playground 都成了可外发区。收窄不了就别假装收窄——真出事只能靠出口闸再拦一次。
        roots: [
          path.join(scope.STATE_DIR, 'generated'),
          path.join(scope.STATE_DIR, 'album-out'),
          path.join(scope.ROOT, 'playground'),
        ],
        // 叠一层后缀闸：playground 里还有 29 个她自己的 .md（便签/日志），那些绝不外发。
        // 只认她拍/画的图；视频与音频走别的口，不在这里顺手放开。
        allowExt: '\\.(png|jpe?g|gif|webp|bmp)$',
      });
    }
    return scope.isSafeSelfMediaPathImpl(...args);
  }
  scope.isSafeSelfMediaPath = isSafeSelfMediaPath;
function isTierQuarantined(...args) {
    if (!scope.isTierQuarantinedImpl) scope.isTierQuarantinedImpl = createIsTierQuarantined({ modelTierQuarantine: modelTierQuarantine, tierQuotaStrikes: tierQuotaStrikes, modelTierFailAt: modelTierFailAt, log: log, providerOf: providerOf, modelProviderQuarantine: modelProviderQuarantine , modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; } });
    return scope.isTierQuarantinedImpl(...args);
  }
  scope.isTierQuarantined = isTierQuarantined;
function manualPromotion(kind) {
    const raw = scope.cfg?.dsh?.promotion?.[kind];
    if (!raw || !Array.isArray(raw.tiers)) return null;
    const until = Number(raw.until || 0);
    if (!(Date.now() < until)) return null;
    const tiers = normalizePromoTiers(raw.tiers);
    return tiers.length ? { tiers, until, source: 'manual' } : null;
  }
  scope.manualPromotion = manualPromotion;
function autoPromotion(kind) {
    const raw = scope.autoPromotionPlan?.[kind];
    if (!raw || !Array.isArray(raw.tiers)) return null;
    const until = Number(raw.until || 0);
    if (!(Date.now() < until)) return null;
    const tiers = normalizePromoTiers(raw.tiers);
    return tiers.length ? { tiers, until, source: 'auto' } : null;
  }
  scope.autoPromotion = autoPromotion;
function pluginProxyHealthState(provider) {
    const state = scope.pluginProxyHealthLoad()[provider];
    return { fails: Number(state?.fails) || 0, demotedUntil: Number(state?.demotedUntil) || 0 };
  }
  scope.pluginProxyHealthState = pluginProxyHealthState;
function pluginProxyMarkOk(...args) {
    if (!scope.pluginProxyMarkOkImpl) scope.pluginProxyMarkOkImpl = createPluginProxyMarkOk({ log: log, pluginProxyHealthLoad: scope.pluginProxyHealthLoad, pluginProxyHealthState: scope.pluginProxyHealthState, pluginProxyHealthSave: scope.pluginProxyHealthSave });
    return scope.pluginProxyMarkOkImpl(...args);
  }
  scope.pluginProxyMarkOk = pluginProxyMarkOk;
function pluginProxyMarkFail(...args) {
    if (!scope.pluginProxyMarkFailImpl) scope.pluginProxyMarkFailImpl = createPluginProxyMarkFail({ log: log, pluginProxyHealthLoad: scope.pluginProxyHealthLoad, pluginProxyHealthState: scope.pluginProxyHealthState, pluginProxyHealthSave: scope.pluginProxyHealthSave, PLUGIN_PROXY_FAILS_TO_DEMOTE: scope.PLUGIN_PROXY_FAILS_TO_DEMOTE, PLUGIN_PROXY_DEMOTE_MS: scope.PLUGIN_PROXY_DEMOTE_MS });
    return scope.pluginProxyMarkFailImpl(...args);
  }
  scope.pluginProxyMarkFail = pluginProxyMarkFail;
async function pluginProxyWorkspace(...args) {
    if (!scope.pluginProxyWorkspaceImpl) scope.pluginProxyWorkspaceImpl = createPluginProxyWorkspace({ path: path, fs: fs, unwrap: unwrap, api: scope.api , STATE_DIR: scope.STATE_DIR, getPluginProxyWorkspaceId: () => scope.pluginProxyWorkspaceId, setPluginProxyWorkspaceId: (v) => { scope.pluginProxyWorkspaceId = v; }});
    return scope.pluginProxyWorkspaceImpl(...args);
  }
  scope.pluginProxyWorkspace = pluginProxyWorkspace;
function liveCreditOf(...args) {
    if (!scope.liveCreditOfImpl) scope.liveCreditOfImpl = createLiveCreditOf({ readDumateCredits: readDumateCredits, quotaMonitorState: scope.quotaMonitorState });
    return scope.liveCreditOfImpl(...args);
  }
  scope.liveCreditOf = liveCreditOf;
function promotionSurplusOf(...args) {
    if (!scope.promotionSurplusOfImpl) scope.promotionSurplusOfImpl = createPromotionSurplusOf({ parseExpireAt: parseExpireAt, PROMOTION_DEFAULTS: scope.PROMOTION_DEFAULTS });
    return scope.promotionSurplusOfImpl(...args);
  }
  scope.promotionSurplusOf = promotionSurplusOf;
function providerFullyUncallable(...args) {
    if (!scope.providerFullyUncallableImpl) scope.providerFullyUncallableImpl = createProviderFullyUncallable({ cfg: scope.cfg });
    return scope.providerFullyUncallableImpl(...args);
  }
  scope.providerFullyUncallable = providerFullyUncallable;
function pluginProxyHealthLoad(...args) {
    if (!scope.pluginProxyHealthLoadImpl) scope.pluginProxyHealthLoadImpl = createPluginProxyHealthLoad({ fs: fs, PLUGIN_PROXY_HEALTH_FILE: scope.PLUGIN_PROXY_HEALTH_FILE, getPluginProxyHealth: () => scope.pluginProxyHealth, setPluginProxyHealth: (v) => { scope.pluginProxyHealth = v; }});
    return scope.pluginProxyHealthLoadImpl(...args);
  }
  scope.pluginProxyHealthLoad = pluginProxyHealthLoad;
function pluginProxyHealthSave(...args) {
    if (!scope.pluginProxyHealthSaveImpl) scope.pluginProxyHealthSaveImpl = createPluginProxyHealthSave({ fs: fs, log: log, PLUGIN_PROXY_HEALTH_FILE: scope.PLUGIN_PROXY_HEALTH_FILE, pluginProxyHealth: scope.pluginProxyHealth , STATE_DIR: scope.STATE_DIR});
    return scope.pluginProxyHealthSaveImpl(...args);
  }
  scope.pluginProxyHealthSave = pluginProxyHealthSave;

  return false;
}
