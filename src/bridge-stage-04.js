import * as stageNS04b from './bridge-stage-04b.js';
import { createScheduleCapacityRetry } from './bridge-schedule-capacity-retry.js';
import { capacityRetryState, modelFailureCooldown } from './bridge-state.js';
import { log, logThrottled } from './bridge-log.js';
import { createPersonHintFor } from './bridge-person-hint-for.js';
import { createTextHintFor } from './bridge-text-hint-for.js';
import { createResolveMediaList } from './bridge-media-list.js';
import { stickerLabel } from './message-segments.js';
import { kindOfKey, ceilingWarn } from './bridge-islands-peel-2.js';
import { createMediaHintFor } from './bridge-media-hint-for.js';
import { createSendFinalizer } from './bridge-send-finalizer.js';
import { createOutreachGate } from './bridge-outreach-gate.js';
import { resolveEmotionConfig } from './emotion/emotion-lib.js';
import { createAuditAndSend } from './bridge-audit-and-send.js';
import { sanitizeOutbound, describeHits } from './outbound/outbound-guard.js';
import { createUsableChainTierCount } from './bridge-usable-chain-tier-count.js';
import { createCountOtherUsableTiers } from './bridge-count-other-usable-tiers.js';
import { createWithPromotion } from './bridge-promotion-pick.js';
import { promoExclusionDecision } from './bridge-pure-utils.js';
import { isNoToolTier, staticNoToolSet, ledgerTextOnlySet } from './tier/tier-capability.js';
import { default as path } from 'node:path';
import { createKindCeilingOf } from './bridge-kind-ceiling-of.js';
import { createClampKindCeiling } from './bridge-clamp-kind-ceiling.js';
import { default as fs } from 'node:fs';
import { createIsModelPaused } from './bridge-is-model-paused.js';
import { createPauseModelUntilTomorrow } from './bridge-pause-model-until-tomorrow.js';
import { createProviderFromErrorType } from './bridge-provider-from-error-type.js';
// 阶段函数：runStage04（原 D:/qq-bridge-split/src/bridge.js L8283~L9781，共 1499 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage04(scope) {
scope.toModelMediaImpl = null;
  // toModelMedia 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-is-safe-local-media-path.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.isSafeLocalMediaPathImpl = null;
  // isSafeLocalMediaPath 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /** 校验一张图片字节：格式、大小（调用方已限）、像素上限；不通过返回 null。 */
  // 函数体已搬到 src/bridge-accept-image-buffer.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.acceptImageBufferImpl = null;
  // acceptImageBuffer 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-onebot-image.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.fetchOneBotImageImpl = null;
  // fetchOneBotImage 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // QQ 系统表情的图片有两处来源，**都不是直链图片**，这就是「她看不了表情」的根因：
  //   ① 经典小黄脸：imgcache 的 qzone 表情图，按 id 直接拼（实测 14/268/318 均 200），最省事；
  //   ② 超级表情：网关 fetch_face_entity 给的 url 指向一个 **zip**（内含 `<sid>/png/<sid>.png`），
  //      老代码把它当图片下载 → 魔数校验必然失败 → 永远只能退化成文字 `[表情#489]`。
  // 这里补上 zip 解包（只取第一张图，不建全量解压器）。


  // 函数体已搬到 src/bridge-fetch-face-media.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.fetchFaceMediaImpl = null;
  // fetchFaceMedia 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 表情真图进「读消息」通道（2026-11-16，老大要求「让她真的看到小表情」）──
  // 以前她读未读/最近消息只拿到 `[QQ表情:微笑]` 这一行字：那张脸长什么样、是什么语气，
  // 全靠名字猜。这里按需把图取回来随消息返回，MCP 侧再转成 image content part。
  // 口径（老大定）：一次调用最多 3 张；base64 总量封顶 1.2MB，防一次翻页把返回体撑爆。
  // ⚠️ 必须返回**浅拷贝**：直接往 st.unread 的消息对象上挂 base64 会把它写进状态文件。
  scope.FACE_IMG_MAX_PER_CALL = 3;
  scope.FACE_IMG_BUDGET_BYTES = 1200 * 1000;

  // 函数体已搬到 src/bridge-with-face-images.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.withFaceImagesImpl = null;
  // withFaceImages 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 模型容量不足的退避重试（2026-10-29）──────────────────────────────────
  //
  // 症状：模型服务端返回 503 `capacity_full` 时，桥接把整段 JSON 当消息发进 QQ，
  // 用户看到的是「⚠️ agent 处理出错：503: {"message":"服务器资源已被占满"...}」，
  // 而且连发三条——看起来像桥接崩了，其实只是上游排队。
  // 处理：识别成"临时容量问题"，什么都不发，静默退避（15s→30s→60s→120s→300s）
  // 后用同一个会话重新唤醒；未读水位不动，所以重试时消息还在。
  scope.CAPACITY_ERROR_RE = /capacity_full|服务器资源已被占满|rate.?limit|too many requests|overloaded|\b429\b|\b503\b/i;
  // 2026-11-15：码道（华为云）账号级「3 个并发会话」硬上限。
  // 报文形如 {"error_code":"TM.00001041","error_msg":"并发会话数已达上限(3个)，请关闭部分会话后重试。"}
  // 它既不是额度耗尽也不是限流：停止生成不减免、约 60 秒自己释放，所以**等一会儿重试同一档**就会好。
  // 旧代码没认它 → 落进「其它错误→静默吞掉」分支，既不重试也不换档，用户看到的是「换到某个模型就用不了」。
  scope.CODEARTS_CONCURRENCY_RE = /TM\.00001041|并发会话数已达上限/i;

  function isCodeArtsConcurrency(message) {
    return scope.CODEARTS_CONCURRENCY_RE.test(String(message ?? ''));
  }
  scope.isCodeArtsConcurrency = isCodeArtsConcurrency;
  // 比容量错误更硬的失败：密钥失效、没有权限、模型下线/路由不存在。这类重试一百次也不会好，
  // 必须换供应商 —— 否则一个失效的公益站 key 就能把整条链卡死。
  // 2026-10-30：余额不足与「密钥失效」是同一性质——重试一百次也不会好，必须换供应商。
  // 原先它既不在 CAPACITY_ERROR_RE 也不在这里，模型链根本不会降级，
  // 于是会话卡在那个没钱的模型上反复报 `Insufficient Balance`（群里能看到一串报错），
  // 而链后面的候选一个都没被用到。这里补上，让它立刻沿链换下一家。
  const MODEL_ROUTE_ERROR_RE = /invalid.?api.?key|incorrect api key|unauthorized|authentication.?fail|no such model|model.?not.?found|unknown model|does not exist|\b401\b|\b402\b|\b403\b|insufficient.?balance|insufficient.?quota|quota.?exceeded|balance.?not.?enough|余额不足|账户余额|欠费|arrears|unknown variant|does not support (?:image|vision)|unsupported (?:image|vision|content)|image_url.*not/i;

  // ── 「这一档物理上不收图片」≠「这一档坏了」（2026-11-17）────────────────────
  // 病灶：`does not support image input` 同时命中上面的 MODEL_ROUTE_ERROR_RE，
  // 于是落进 ③ 硬故障分支 → quarantineTier 把这一档**封到次日零点**。
  // 一次发图就能按这个逻辑把链上「声明了孪生、上游却硬拒」的档逐个打死
  // （zhipu 三档 + officeace + codearts 全在 wrappedProviders 里），
  // 第二天整条链已无可选档 —— 用户只会看到「又运行失败」，而且不知道为什么。
  //
  // 事实：这类档对**纯文本完全健康**，它只是不肯收图。所以处置必须反过来：
  //   · 不罚档（不隔离、不冷却、不记健康分）—— 它没坏；
  //   · 但把「它看不见图」这件事**记成实证**（进 VISION_BLIND_TIERS），
  //     之后同一档再遇图一律走像素网格，不再浪费一次整轮失败；
  //   · 本回合沿链换一档继续（换档才有机会真看到图）。
  // 顺序上必须排在「额度耗尽」之后、「硬故障」之前：额度话术偶尔也带 image 字样，
  // 而真正的密钥失效/模型下线要照旧走隔离，不能因为句子里有个 image 就放过。
  const IMAGE_MODALITY_RE = /does\s+not\s+support\s+(?:image|vision|multimodal)|(?:image|vision)\s+(?:input\s+)?(?:is\s+)?not\s+supported|unsupported\s+(?:image|vision|modality)|attachment-invalid|invalid\s+content\s+type.*image|image_url.*not\s+support|不支持(?:图片|图像|视觉|多模态)|无法(?:识别|处理)(?:图片|图像)/i;
  function isImageModalityReject(message) {
    const s = String(message ?? '');
    if (scope.TIER_TRANSPORT_RE.test(s)) return false;
    if (scope.TIER_QUOTA_RE.test(s)) return false;
    return IMAGE_MODALITY_RE.test(s);
  }
  scope.isImageModalityReject = isImageModalityReject;
// 2026-12-14：软失败计数（灵犀 AI服务异常这类 200-but-empty），第二次就换档，别同档反复撞。
  scope.softFailStreak = new Map();

  // isCapacityErrorMsg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  function isModelRouteErrorMsg(message) {
    return MODEL_ROUTE_ERROR_RE.test(String(message ?? ''));
  }
  scope.isModelRouteErrorMsg = isModelRouteErrorMsg;

  // 2026-11-11 21:20：网络层/传输层失败（provider 回 finish_reason: network_error，
  // 或连接重置/超时/上游 502/504 等）。这类不是限流也不是密钥问题，是上游基础设施抽风，
  // 退避后重试大概率能好。旧代码不认它，落进「其它错误→静默吞掉」分支，群聊一轮白白丢、
  // 还被「连续没开口」冷却逻辑放大闷住。这里单独认出来，让它走自动重试通道。
  const NETWORK_ERROR_RE = /network_error|finish_reason:\s*network|connection reset|connection error|econnreset|etimedout|socket hang up|network timeout|upstream connect error|bad gateway|\b502\b|\b504\b|fetch failed|connect timeout|und_err_connect_timeout|econnrefused|enotfound|eai_again/i;

  function isNetworkErrorMsg(message) {
    return NETWORK_ERROR_RE.test(String(message ?? ''));
  }
  scope.isNetworkErrorMsg = isNetworkErrorMsg;

  // 2026-11-21：上游网关的软失败（灵犀回 {"code":"AIError","message":"AI服务异常"}，其它厂商的 5xx 业务错误）。
  // 以前不认它 → 落进「其它错误」被静默吞掉，既不重试也不换档：18:05~18:06 私聊整轮零回复就是这么来的
  // （particle 连接超时 + 灵犀两次 AI服务异常，链尾三档健康的 zhipu 一次都没轮到）。
  // 不并进 NETWORK_ERROR_RE：语义是「这一档上游此刻抽风」，走容量/退避通道（capN 次后才换档）更合适，
  // 也避免别处把它当纯网络抖动放宽判断。
  const UPSTREAM_SOFT_FAIL_RE = /AI服务异常|"code"\s*:\s*"AIError"/i;
  function isUpstreamSoftFailMsg(message) {
    return UPSTREAM_SOFT_FAIL_RE.test(String(message ?? ''));
  }
  scope.isUpstreamSoftFailMsg = isUpstreamSoftFailMsg;

  // 2026-11-22：上游**连通性**失败（连不到那一家的网关），不是本端网络抖动。
  // 现场样本（DSH 原样）：
  //   502: {"message":"无法连接 WPS 灵犀：fetch failed","type":"upstream_error"}
  // 为什么必须与 NETWORK_ERROR_RE 分开：
  //   NETWORK_ERROR_RE 里既有「本端抖动」（econnreset / etimedout / eai_again），
  //   也吞进了 \b502\b 与 fetch failed —— 于是「网关连不上」被判成「抖动，原地重试」，
  //   capN=3 次 × 15/30/60s 全打在同一个死档上，链尾健康的智谱一次都没轮到
  //   （老大截图「已重试模型请求 (5/5)」后直接「本轮运行失败」）。
  //   DSH 自己那句 「无法连接 XXX：fetch failed」就是最准的信号：它明说了是连不上某一家。
  // 判据只认「明确指向某家网关/连接层」的形态，不含 429/额度/鉴权（那些各有专门分支）。
  // 2026-12-09 补「组合级整体不可用」：DSH router 的 combo 自己已经判定「内部所有供应商都不健康」，
  //   原文 `503 combo "loomy-glm": all models unavailable` + `code: no_healthy_supplier`。
  //   旧版落进 ④ 容量类 → 同档退避重试 3 次才降级，而这条文案本身就说明重试同一组合必挂；
  //   群聊实测 18:44:29/49/50 连撞三次才换档。归到这里＝一次就短冷却 + 立刻换档。
  const UPSTREAM_CONN_FAIL_RE = new RegExp([
    'all models unavailable',         // DSH 组合内所有模型都不可用
    'no_healthy_supplier',            // 同上，DSH 侧错误码
    '无法连接',                       // DSH 对上游网关连不上的中文原话
    'upstream_error',
    'upstream connect error',
    'bad gateway',
    '\\b502\\b',
    '\\b504\\b',
    'gateway time-?out',
    'fetch failed',
    'und_err_connect_timeout',
    'econnrefused',
    'enotfound',
    'eai_again',
    'socket hang up',
  ].join('|'), 'i');
  function isUpstreamConnFailure(message) {
    const s = String(message ?? '');
    if (!UPSTREAM_CONN_FAIL_RE.test(s)) return false;
    // 额度/限流/鉴权有专门分支且优先级更高，这里不抢它们的活。
    if (scope.isTierQuotaExhausted(s) || scope.isTierThrottled(s) || scope.isTierHardFail(s)) return false;
    return true;
  }
  scope.isUpstreamConnFailure = isUpstreamConnFailure;

  // 函数体已搬到 src/bridge-schedule-capacity-retry.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let scheduleCapacityRetryImpl = null;
  function scheduleCapacityRetry(...args) {
    if (!scheduleCapacityRetryImpl) scheduleCapacityRetryImpl = createScheduleCapacityRetry({ capacityRetryState: capacityRetryState, modelFailureCooldown: modelFailureCooldown, log: log, sendWakePromptV2: scope.sendWakePromptV2 });
    return scheduleCapacityRetryImpl(...args);
  }
  scope.scheduleCapacityRetry = scheduleCapacityRetry;

  // 人物检测旁注（2026-11-29）：多人图靠模型自己数，免费小档普遍数不对。
  // 本地跑 YOLOv10n 检出人数与位置，把结构化结果当文本旁注跟图一起喂。
  // 懒加载 + 失败静默：模型/依赖任何一环缺失都只是少一段旁注，不影响看图。
  const PERSON_DETECT_ENABLED = scope.cfg.socialV2?.media?.personDetect !== false;
  let personDetectMod = null;
  // 函数体已搬到 src/bridge-person-hint-for.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let personHintForImpl = null;
  async function personHintFor(...args) {
    if (!personHintForImpl) personHintForImpl = createPersonHintFor({ logThrottled: logThrottled, PERSON_DETECT_ENABLED, personDetectMod });
    return personHintForImpl(...args);
  }

  // 本地文字识别（2026-11-29）：小字交给专用 OCR，而不是指望通用视觉档「仔细看」。
  // 开关 socialV2.media.ocr（缺省开）。失败一律静默跳过，不影响看图。
  const OCR_ENABLED = scope.cfg.socialV2?.media?.ocr !== false;
  let ocrMod = null;
  // 函数体已搬到 src/bridge-text-hint-for.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let textHintForImpl = null;
  async function textHintFor(...args) {
    if (!textHintForImpl) textHintForImpl = createTextHintFor({ logThrottled: logThrottled, OCR_ENABLED, ocrMod });
    return textHintForImpl(...args);
  }

  // 函数体已搬到 src/bridge-media-list.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let resolveMediaListImpl = null;
  async function resolveMediaList(...args) {
    if (!resolveMediaListImpl) resolveMediaListImpl = createResolveMediaList({ fetchFaceMedia: scope.fetchFaceMedia, toModelMedia: scope.toModelMedia, fetchOneBotImage: scope.fetchOneBotImage, personHintFor, textHintFor, resolveSessionModel: scope.resolveSessionModel, MAX_MEDIA_COUNT: scope.MAX_MEDIA_COUNT, MAX_MEDIA_BYTES: scope.MAX_MEDIA_BYTES, SEND_IMAGES: scope.SEND_IMAGES, convertImagesToText: scope.convertImagesToText, stickerLabel: stickerLabel, kindOfKey: kindOfKey, log: log });
    return resolveMediaListImpl(...args);
  }
  scope.resolveMediaList = resolveMediaList;

  // 函数体已搬到 src/bridge-media-fetch.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.fetchMediaDataImpl = null;
  // fetchMediaData 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-media-hint-for.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let mediaHintForImpl = null;
  function mediaHintFor(...args) {
    if (!mediaHintForImpl) mediaHintForImpl = createMediaHintFor({ currentMode: scope.currentMode });
    return mediaHintForImpl(...args);
  }
  scope.mediaHintFor = mediaHintFor;

  // 函数体已搬到 src/bridge-find-message-media.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.findMessageMediaImpl = null;
  // findMessageMedia 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 读后延迟：模拟「看到消息 → 想一想 → 再回」，避免机器式秒回。
  // 未配置 / 配 0 时完全不延迟，行为与旧版一致（可随时在 config 关掉）。




  scope.finalizeSend = createSendFinalizer();

  scope.checkOutreach = createOutreachGate({ resolveEmotionConfig: resolveEmotionConfig, evaluateOutreachGate: scope.evaluateOutreachGate, emotionStore: scope.emotionStore, log: log });

  // 第 81 刀：sendMessagesV2 的函数体已搬到 src/bridge-send-messages.js。
  // 这里必须保留「函数声明」形态：控制台路由装配（更早的行）就把它当值传进 createSendBurstRoute /
  // createSendMessageRoute，改成 const 会让那几处落进 TDZ（ReferenceError: Cannot access before initialization）。
  // 所以工厂延迟到首次真正发送时才装配，装配后固定复用同一个实例。
  scope.sendMessagesV2Impl = null;
  // sendMessagesV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 审计范围：closed-agent 仅对 owner 私聊跳过；其余模式/会话一律审计
  // shouldAuditKey 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 入队校验无法约束排队等待期间的权限变化，每条消息临近实际发送时再次校验。
  // 函数体已搬到 src/bridge-capture-send-guard.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.captureSendGuardImpl = null;
  // captureSendGuard 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 静默模式：除 owner 私聊外，不发送任何在途 AI 回复。
  // shouldBlockSilentReply 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 统一出站消息：先净化（路径改写/凭据打码），净化不掉的不发。返回是否真的发出。
  // 2026-10-31 晚改口径：不再「命中就整条丢 + 给对方发系统告警」，见 outboundOptions 注释。
  // 函数体已搬到 src/bridge-audit-and-send.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let auditAndSendImpl = null;
  async function auditAndSend(...args) {
    if (!auditAndSendImpl) auditAndSendImpl = createAuditAndSend({ sanitizeOutbound: sanitizeOutbound, log: log, describeHits: describeHits, outboundOptions: scope.outboundOptions, shouldAuditKey: scope.shouldAuditKey, notifyOwnerOutboundBlocked: scope.notifyOwnerOutboundBlocked, sendToQQ: scope.sendToQQ , appendActivity: scope.appendActivity});
    return auditAndSendImpl(...args);
  }
  scope.auditAndSend = auditAndSend;

  // 会话模型记录的保鲜期：超过这个时间就不再拿它做失败归因（见 handleModelFailure）。
  scope.SESSION_MODEL_CACHE_TTL_MS = 15 * 60_000;

  // ── 模型链策略（2026-11-04 深度优化）──────────────────────────────────────
  // 所有旋钮集中在一处，改 config.json > dsh.modelChainPolicy 即时生效（JSON 指纹缓存，
  // 热重载后自动重建）。为什么必须集中：上一版把「30 分钟才许升档」「容量错 3 次才降级」
  // 分别写死在两个函数里，改一个忘一个，最后就是「降级即时、升档永不发生」——
  // 光标沉到链尾再也上不来，正是老大问的「为什么一直自动跳到最低那档」。
  scope.chainPolicyCache = { sig: '', value: null };
  // 函数体已搬到 src/bridge-chain-policy.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.chainPolicyImpl = null;
  // chainPolicy 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.isProtectedProvider = (p) => scope.chainPolicy().protectedProviders.has(String(p));


  // 链可用档数：有登记窗口 + 会调工具 + 非整家不可用 + 没在冷却/隔离中，才算一档真能顶的档。
  // 2026-12-04 关键：只看静态窗口会算出 8 档全可用（果办/搭子/灵犀/teleagent 其实早被
  // 限流/额度/隔离挡掉），安全线永远不触发——必须叠 isTierBlocked 才跟得上运行时形势。
  // 纯函数，harness 暴露，回归可造「隔离 N 档后链变薄」的形势验证排除自动失效。
  // 函数体已搬到 src/bridge-usable-chain-tier-count.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let usableChainTierCountImpl = null;
  function usableChainTierCount(...args) {
    if (!usableChainTierCountImpl) usableChainTierCountImpl = createUsableChainTierCount({ modelWindowOf: scope.modelWindowOf, isChatNoToolTier: scope.isChatNoToolTier, providerFullyUncallable: scope.providerFullyUncallable, isTierBlocked: scope.isTierBlocked });
    return usableChainTierCountImpl(...args);
  }
  // 2026-12-16：挂到 scope（同 countOtherUsableTiers 等其他档位计数）。函数注释里写着"harness 暴露"，
  // 但拆分后只留在函数作用域，白盒拿不到（症状：`h.usableChainTierCount is not a function`）。
  scope.usableChainTierCount = usableChainTierCount;

  // 单档保护（2026-12-10）：除 excludeTier 外，遍历所有配置链，数一下还有几个
  // 「有窗口、会调工具、未被整家除名、未被封锁」的档。quarantineTier 据此判断
  // 「这是不是全局最后一条路」：全局只剩这一档时不做 24h~30d 天级长隔离，
  // 降级 coolDownTier 短退避带病坚持，避免把唯一可用档封死导致全局空窗（探针恢复）。
  // 口径偏保守：只有真的无路可走（计数为 0）才豁免，不误伤正常的长隔离。
  // 函数体已搬到 src/bridge-count-other-usable-tiers.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let countOtherUsableTiersImpl = null;
  function countOtherUsableTiers(...args) {
    if (!countOtherUsableTiersImpl) countOtherUsableTiersImpl = createCountOtherUsableTiers({ modelWindowOf: scope.modelWindowOf, isChatNoToolTier: scope.isChatNoToolTier, providerFullyUncallable: scope.providerFullyUncallable, isTierBlocked: scope.isTierBlocked, cfg: scope.cfg });
    return countOtherUsableTiersImpl(...args);
  }
  scope.countOtherUsableTiers = countOtherUsableTiers;


  // 原始链（未截断）：kindCeilingOf / beforePaidChain 必须用它，否则会与 resolveModelChain 互相递归。
  function rawChain(key) {
    return scope.applyPinnedChain(scope.resolveModelChainBase(key), key);
  }
  scope.rawChain = rawChain;

  // ── 临期积分促销（2026-11-16 老大定：智能跳档是链条的宏观调控人）──────────────
  // 老大口径：日常私聊走 loomy 免费额；果办/码道这些池平日只做备用。哪家积分临期、
  // 内部+杂活消化不完，就把它顶到聊天链首去销；积分不临期/销完了自动撤。
  // 两路来源：
  //   ① 人工窗口 config.dsh.promotion（ops promote/demote 写）—— 显式指令，优先级最高；
  //   ② 自动计划（下方 refreshAutoPromotion 算）—— 读 state/model-pools.json 台账 + 探针
  //      实时积分，按「到期日 / 日均消耗 / 保底留存」算临期富余，积分一变就重算。
  // 促销档在窗口内不受 neverPaid / 群聊禁付费 / 额度闸门限制（见 smartRegulate），
  // 否则「调去销」会被它自己的护栏拦下。
  scope.autoPromotionPlan = null; // { at, reason, until, tiers[], pools[], private:{until,tiers}, group:{...} }
  // autoPromotion 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 人工 > 自动：人工窗口是显式指令，自动计划只在没有人工窗口时接管。
  // effectivePromotion 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-promotion-pick.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let withPromotionImpl = null;
  function withPromotion(...args) {
    if (!withPromotionImpl) withPromotionImpl = createWithPromotion({ promoExclusionDecision: promoExclusionDecision, logThrottled: logThrottled, effectivePromotion: scope.effectivePromotion, promotionPolicyCfg: scope.promotionPolicyCfg, usableChainTierCount, currentContextTokens: scope.currentContextTokens, chainPolicy: scope.chainPolicy, modelWindowOf: scope.modelWindowOf, isTierBlocked: scope.isTierBlocked, isChatNoToolTier: scope.isChatNoToolTier });
    return withPromotionImpl(...args);
  }
  scope.withPromotion = withPromotion;
  // 窗口到期时不会有任何配置变更事件，光靠「读的时候判断 until」不够：
  // 会话已经 selectModel 到促销档，链变短也不会自己退回来。这里按 until 定一个定时器，
  // 到点清掉应用记录、抬 epoch，让下一条消息重新选档（过期即停花积分）。
  scope.promotionTimer = null;
  // 函数体已搬到 src/bridge-schedule-promotion-expiry.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.schedulePromotionExpiryImpl = null;
  // schedulePromotionExpiry 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // ── 自动促销计划（智能跳档的宏观调度）────────────────────────────────────
  // 目标：不再靠人工 ops promote。台账/探针积分一变，这里自动算出「谁临期、烧不完多少」，
  // 把该池的档顶到私聊+群聊链首；销完或到期自动解除。
  scope.PROMOTION_DEFAULTS = Object.freeze({
    enabled: true,
    horizonDays: 21,        // 到期 ≤21 天算「临期」
    reserveRatio: 0.25,     // 至少给内部/杂活留 25%，不把池掏空
    minSurplus: 120,        // 临期富余低于这个数不值得占链首
    dailyMinSurplus: 10,    // 24 小时内就到期的「每日签到/日额度」门槛放低：几十点也值得当天销掉
    maxTiers: 2,            // 同时最多顶 2 档（再多就不是「销临期」而是改主链了）
    maxWindowDays: 30,      // 单次窗口上限，到期前重算自动续
    refreshMs: 10 * 60_000, // 重算周期；探针出结果时也会立刻重算
    minWindowForChat: 262144, // 聊天链促销地板：180K 档（qoder/qfmodel）不许顶私聊/群聊链首
    // 2026-11-19 老大「放到任何一个花积分的地方」：内部任务链也参与促销，不再只限聊天。
    kinds: ['private', 'group', 'internal'],
  });
  // 「会说话但不会调工具」的档（config.dsh.noToolTiers）：装在链尾兜底/识图可以，
  // 但绝不能当聊天主档——它每轮零工具调用，正文会被 classifyInternalMonologue 判内部独白丢掉，
  // 纠偏重投 2 次后放弃，用户那边就是「一条都没收到」且日志无报错。
  // 2026-11-24 21:30~21:41 实例：私聊链首被写成 particle-1:free（1M 窗口装得下 223K 上下文），
  // 连续两拨消息发不出去。名单改完重启桥生效；5 秒缓存兼容配置热重载。
  let noToolCache = { at: 0, set: new Set() };
  function chatNoToolTiers() {
    const now = Date.now();
    if (now - noToolCache.at < 5000) return noToolCache.set;
    const list = Array.isArray(scope.cfg?.dsh?.noToolTiers) ? scope.cfg.dsh.noToolTiers : [];
    noToolCache = { at: now, set: staticNoToolSet(list) };
    return noToolCache.set;
  }
  scope.chatNoToolTiers = chatNoToolTiers;

  // 台账第三源：实测 text-only 档（时效内、非网关别名），与静态名单/直连通道同口径沉尾。
  // 台账读失败 → 空集 fail-open，不阻断选档；5 秒缓存，避免每回合读盘。
  let ledgerCache = { at: 0, set: new Set() };
  function chatLedgerTextOnly() {
    const now = Date.now();
    if (now - ledgerCache.at < 5000) return ledgerCache.set;
    let set = new Set();
    try {
      const file = path.join(scope.STATE_DIR, "tool-calling-verdicts.json");
      if (fs.existsSync(file)) {
        const ledger = JSON.parse(fs.readFileSync(file, "utf8")).tiers || {};
        set = ledgerTextOnlySet(ledger, { now });
      }
    } catch { set = new Set(); }
    ledgerCache = { at: now, set };
    return set;
  }
  scope.chatLedgerTextOnly = chatLedgerTextOnly;
  // 能力判据收口到 tier-capability 单一真相源：直连纯文本通道（provider 级）+ 静态名单，
  // 不再只认 config 里的名单，避免代码层通道声明与静态名单各写一份、口径漂移。
  function isChatNoToolTier(provider, model) {
    return isNoToolTier(provider, model, { staticNoTool: scope.chatNoToolTiers(), ledgerTextOnly: scope.chatLedgerTextOnly() });
  }
  scope.isChatNoToolTier = isChatNoToolTier;
  // 函数体已搬到 src/bridge-promotion-policy-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.promotionPolicyCfgImpl = null;
  // promotionPolicyCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.POOL_LEDGER_FILE = path.join(scope.STATE_DIR, 'model-pools.json');
  scope.PROMOTION_AUTO_FILE = path.join(scope.STATE_DIR, 'promotion-auto.json');
  scope.poolLedgerCache = { mtime: 0, data: null };
  // 函数体已搬到 src/bridge-read-pool-ledger.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.readPoolLedgerImpl = null;
  // readPoolLedger 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 探针落盘的实时积分：优先 balanceLive（果办本机/码道云接口直读），缓存记录只认 6 小时内。
  // 宁可回落到台账，也不拿两天前的数字决定「这池是不是快过期了」。
  // 函数体已搬到 src/bridge-live-credit-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.liveCreditOfImpl = null;
  // liveCreditOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /**
   * 纯函数：这个池「到期前能不能靠内部+杂活烧完」，返回烧不完的部分。
   * 有 batches 时按批次各算各的：一天内到期的 600 分和三个月后到期的 4000 分不是一件事。
   */
  // 函数体已搬到 src/bridge-promotion-surplus-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.promotionSurplusOfImpl = null;
  // promotionSurplusOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /** 纯函数：按台账挑出所有「临期且烧不完」的池，按富余从大到小。 */
  // 2026-12-02 17:00：促销只认余额，会把「配了也跑不起来」的池顶到聊天链首
  // （现场：dumate 是 DSH 未注册的 provider，却被顶到私聊链首，每轮先撞一次失败）。
  // 名单与轮换共用 rotationGuard.uncallableTiers —— 一处维护，两处生效。
  // 函数体已搬到 src/bridge-provider-fully-uncallable.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.providerFullyUncallableImpl = null;
  // providerFullyUncallable 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-compute-promotion-candidates.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.computePromotionCandidatesImpl = null;
  // computePromotionCandidates 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 用配置里已经存在的档去销：优先私聊/内部/杂活链（质量已验证），再全局链、per-key 链。
  // 2026-11-19 老大定「智能跳档权限最大，就算链上没有也行」：
  // 台账里有、任何链都没配的池（如只在杂活链的 qoder），也从已登记过窗口的档里挑一档去销，
  // 不再「宁可不促销，也不凭空造档」——积分过期作废才是真损失，路由失败自有降级链兜底。
  // 函数体已搬到 src/bridge-promotion-tier-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.promotionTierOfImpl = null;
  // promotionTierOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // ── 台账自我维护（2026-11-16 老大：智能跳档要自动统筹，不许留人手尾）────────────
  // 旧做法：batches 过期/销完要人工删行，否则 ops pools 里全是脏数据。现在每轮重算前先对账：
  //   ① 过期批次自动核销（到期日已过的不是「待销」，是历史）；
  //   ② 探针拿到实时余额就回写 balance（果办可直读，码道读缓存）；
  //   ③ 余额比上轮少了 = 真花了 → 从最临期的批次里扣，扣到 0 自动删行。
  // 只改台账、不碰 config；写盘失败沿用内存，绝不影响促销决策。
  /** 纯函数：把「这轮少了 N 分」从最临期的批次里扣掉，返回被销完的批次到期日。 */

  /**
   * 纯函数：余额涨了 = 新积分到账。自动登记成一个批次（到期日先按池级），
   * 这样「新到账」也不用人工补行；只有到账日与池级到期日不同时才需要人改这一行。
   */

  // 函数体已搬到 src/bridge-maintain-pool-ledger.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.maintainPoolLedgerImpl = null;
  // maintainPoolLedger 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // persistAutoPromotion 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  scope.promotionRefreshTimer = null;
  scope.promotionBootTimer = null;
  /**
   * 重算自动促销方案。方案变了才动会话（光标回链首 + 抬 epoch），
   * 没变只刷新观测记录 —— 否则每 10 分钟就把所有会话重选一遍档。
   */
  // 函数体已搬到 src/bridge-auto-promotion.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.refreshAutoPromotionImpl = null;
  // refreshAutoPromotion 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-schedule-auto-promotion.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.scheduleAutoPromotionImpl = null;
  // scheduleAutoPromotion 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // "before-paid" 模式：直接把付费档**全部剔除**，与链的顺序无关。
  // 用「第一个付费档之前」那种前缀截断，一旦以后链重排把付费档挪前面就会失效——
  // 这里按名单过滤，重排也不影响，免费档自动重新编号成连续下标。
  // 返回 null 表示该 kind 没启用此模式（或名单/链本身有问题，已告警）。
  // 函数体已搬到 src/bridge-before-paid-chain.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.beforePaidChainImpl = null;
  // beforePaidChain 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-kind-ceiling-of.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let kindCeilingOfImpl = null;
  function kindCeilingOf(...args) {
    if (!kindCeilingOfImpl) kindCeilingOfImpl = createKindCeilingOf({ kindOfKey: kindOfKey, ceilingWarn: ceilingWarn, beforePaidChain: scope.beforePaidChain, chainPolicy: scope.chainPolicy, rawChain: scope.rawChain });
    return kindCeilingOfImpl(...args);
  }
  scope.kindCeilingOf = kindCeilingOf;
  // 把任意候选档位夹回「群聊免费段」：越过天花板时，在免费段内退而求其次取窗口最大的可用档；
  // 免费段全不可用就停在天花板那道免费档（宁可不回话也不付费）。
  // 函数体已搬到 src/bridge-clamp-kind-ceiling.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let clampKindCeilingImpl = null;
  function clampKindCeiling(...args) {
    if (!clampKindCeilingImpl) clampKindCeilingImpl = createClampKindCeiling({ kindCeilingOf: scope.kindCeilingOf, resolveModelChain: scope.resolveModelChain, isTierBlocked: scope.isTierBlocked, modelWindowOf: scope.modelWindowOf });
    return clampKindCeilingImpl(...args);
  }
  scope.clampKindCeiling = clampKindCeiling;

  scope.MODEL_CHAIN_RESTORE_MS = 30 * 60_000;
  // 容量类错误（503/429/过载）连续失败达此次数，才沿降级链换下一家。
  // 在这之前一律停在「当前模型」上退避重试，避免瞬时过载被误判为「这家不行」而滑向付费账号。
  scope.MODEL_CHAIN_CAP_FALLBACK_N = 3;
  // ── 模型侧全局熔断（2026-11-02）────────────────────────────────────────────
  // 事故：中转站日配额 700 次打满后（18:56），唤醒调度仍每 2 秒重排一次 replyCheck，
  // 把 scheduleCapacityRetry 的 15s→30s→60s… 指数退避完全架空，19:24-19:34 白打 502 次 429。
  // 退避只管「同一个 key 的下一次重试」，管不住「别的唤醒入口重新发起的回合」，
  // 所以必须在**唤醒入口**加一道全局闸门：日配额类错误 → 熔断到次日零点。
  const MODEL_PAUSE_STATE = path.join(scope.ROOT, 'state', 'model-pause.json');
  scope.modelPausedUntil = 0;      // 时间戳；0 = 未熔断
  scope.modelPauseReason = '';
  scope.pauseLogAt = 0;            // 熔断期日志节流（唤醒每 2s 一次，不节流会刷屏）
  scope.cooldownLogAt = 0;
  // 全链皆败（已到链尾仍失败）时的冷却：这时候再试是纯空转，给一个更长的静默期。
  scope.MODEL_ALL_FAIL_COOLDOWN_MS = 5 * 60_000;
  try {
    const raw = JSON.parse(fs.readFileSync(MODEL_PAUSE_STATE, 'utf8'));
    if (Number(raw?.until) > Date.now()) {
      scope.modelPausedUntil = Number(raw.until);
      scope.modelPauseReason = String(raw.reason || '');
    }
  } catch { /* 无文件或损坏：当作未熔断 */ }
  function saveModelPause() {
    try {
      fs.writeFileSync(MODEL_PAUSE_STATE, JSON.stringify({ until: scope.modelPausedUntil, reason: scope.modelPauseReason, savedAt: Date.now() }, null, 2));
    } catch (e) { log(`[modelPause] 落盘失败：${e?.message ?? e}`); }
  }
  scope.saveModelPause = saveModelPause;
  // 函数体已搬到 src/bridge-is-model-paused.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let isModelPausedImpl = null;
  function isModelPaused(...args) {
    if (!isModelPausedImpl) isModelPausedImpl = createIsModelPaused({ log: log, saveModelPause: scope.saveModelPause, getModelPausedUntil: () => scope.modelPausedUntil, setModelPausedUntil: (v) => { scope.modelPausedUntil = v; }, getModelPauseReason: () => scope.modelPauseReason, setModelPauseReason: (v) => { scope.modelPauseReason = v; }});
    return isModelPausedImpl(...args);
  }
  scope.isModelPaused = isModelPaused;
  // 函数体已搬到 src/bridge-pause-model-until-tomorrow.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let pauseModelUntilTomorrowImpl = null;
  function pauseModelUntilTomorrow(...args) {
    if (!pauseModelUntilTomorrowImpl) pauseModelUntilTomorrowImpl = createPauseModelUntilTomorrow({ log: log, saveModelPause: scope.saveModelPause, getModelPausedUntil: () => scope.modelPausedUntil, setModelPausedUntil: (v) => { scope.modelPausedUntil = v; }, getModelPauseReason: () => scope.modelPauseReason, setModelPauseReason: (v) => { scope.modelPauseReason = v; }});
    return pauseModelUntilTomorrowImpl(...args);
  }
  scope.pauseModelUntilTomorrow = pauseModelUntilTomorrow;

  // ── 失败分类（2026-11-04 深度重构，「额度一用完就别再刷屏」）────────────────
  // 旧版只有「额度耗尽 / 其它」两种判定，实测有两类高频失败掉进黑洞：
  //   ① 智谱 1305「该模型当前访问量过大」——既不在容量表也不在路由表，被当成未知错误
  //      静默丢弃：不重试、不降级，体感就是「卡住不动」。
  //   ② hfapi「rate limit exceeded: 8 requests per minute」——它的窗口只有一分钟，
  //      却要连撞 3 次才降级，探得比恢复还快，纯白烧请求。
  // 现在按「多久能恢复」分三类，处置方式完全不同：
  //   quota   账号级额度，自然日恢复 → 隔离整个 provider 到次日 00:05，不摘链
  //   throttle 秒~分钟级限流/过载 → 短冷却（60s 起指数退避，封顶 10 分钟）后自动放行
  //   hard    键失效/模型下线 → 重试无用，隔离 provider 到次日，等人工换钥
  scope.TIER_QUOTA_RE = /usage limit reached|insufficient.?(quota|balance)|quota.?(exceeded|exhausted)|balance.?not.?enough|余额不足|余额已用尽|额度(已)?(用尽|耗尽|不足)|免费额度|欠费|arrears|daily[_\s-]?requests?\s+quota|\b1113\b|账号暂时受限|ACCOUNT_RESTRICTED|\b200109\b|配额未恢复|上游配额|\b4011\b|exceed(?:ed)?\s+(?:your|the)\s+(?:current\s+)?quota/i;
  // 2026-11-04 二次校正：把「硬限流」和「瞬时过载」重新拆开。
  //   硬限流（per minute / rate limit / 访问量过大 / 1302~1305）：等的成本高于换档，立刻换。
  //   瞬时过载（503 / capacity_full / overloaded / 裸 429）：对方只是忙一下，
  //     必须留在原档退避重试，连续 3 次才降——否则高峰一次抖动就把链路推到付费兜底。
  //   这两个桶混在一起，是 11-04 早先版本最贵的一次退化（回归测试直接红 10 条）。
  // 同日再补：原来只认 1305，漏了 1302（速率限制）、1303（访问量过大）、1304（并发数过高）
  //   与英文 Throttling。实测日志里 `429 code 1302 "您的账户已达到速率限制"` 被当成
  //   「容量不足」，白烧 3 个真实回合才降级——正是「一用完就库库报错」的同款。
  scope.TIER_THROTTLE_RE = /per\s*(?:min|sec)(?:ute|ond)?|retry.?after|rate.?limit|throttl|速率限制|访问量过大|并发数?过高|请求过于频繁|请求频繁|系统繁忙|服务繁忙|当前繁忙|繁忙|排队中|\b130[2-5]\b/i;
  scope.TIER_HARD_RE = /invalid.?api.?key|incorrect api key|unauthorized|authentication.?fail|no such model|model.?not.?found|unknown model|does not exist|\b(401|403)\b/i;
  // ── 内容拒答（CONTENT_REFUSAL，2026-11-15 01:13 实录）─────────────────────────
  // 华为云 ModelArts 把「内容审核拒绝」也做成 403，文案是：
  //   InferHub.ModelArts.81011.403 抱歉，我无法提供关于您提问内容的建议。作为 AI 编程助手…
  // 于是它被上面 TIER_HARD_RE 里的 `\b403\b` 抓成「键失效/鉴权失败」，codearts 整个
  // provider 被隔离 24 小时 —— 私聊链仅有的两档（codearts、router/loomy-glm）全灭，
  // 回落到群聊链的 zhipu，正好撞回「私聊与群聊抢智谱账户级 2 路并发」那个老问题，
  // 而私聊链存在的唯一理由就是躲开它。事实是这家好好的：同一时段 01:21:18 的探针
  // 就是 ok。换一条提问、换一档就正常，重试同一档也不会好。
  // 所以内容拒答既不是额度也不是硬故障：不隔离、不冷却、不记健康分，只在本回合降档。
  // 判据必须带「审核」语义（不能只看 403）：真鉴权的 403（403 Forbidden /
  // invalid api key）仍然要按硬故障整家隔离，否则 key 废了会每轮白撞。
  scope.TIER_CONTENT_REFUSAL_RE = /ModelArts\.\d+\.403|content[_\s-]?(?:policy|filter|moderation)|内容(?:审核|安全|合规)|安全审核|涉嫌违规|敏感(?:内容|信息)|responsible.?ai|safety.?system|\bflagged\b|unable to (?:comply|respond)|无法提供关于(?:您)?提问/i;

  // ── 通道类失败（TRANSPORT，2026-11-15 二次重构）──────────────────────────────
  // 这一桶专门装「不是上游给的错，而是**本机依赖**没就位」：
  //   · router 组合（loomy-glm / loomy-spark）靠本机 Loomy 客户端登录态（auth-session.json）；
  //     客户端被关掉、换了账号、登录态过期，就会回 401 / session_dead。
  //   · 这类错误重试同一档没用，但**这一档和它的额度都没坏**。
  // 现场（2026-11-14 17:54:44，bridge-stdout 131898~131901）：
  //   ⚠️ agent 处理出错：401 {"message":"未配置 Qoder PAT…","type":"qoder_error"}
  //   provider router 整体隔离到 2026/11/15 17:54:44   ← qoder 的错，记到了 router 头上
  //   档位 router/loomy-glm 不可用（连续第 1 次），静默 1 天
  // 后果链：router 被封 24h → 私聊链唯一兜底档没了 → 01:13 codearts 撞一次内容拒答
  //   → 两档全灭 → 「整条链仍在隔离期，继续静默」→ 私聊彻底不唤醒。
  // 所以判断顺序必须是 transport 先于 quota：日志里同一条 401 往往同时带「余额/额度」
  // 字样（客户端没登录时上游会把话术写成额度不足），先被 quota 吃掉就又成了一天。
  scope.TIER_TRANSPORT_RE = /loomy\s*客户端|Loomy\s*(?:client|exe)?\s*未|未找到\s*Loomy|auth-session\.json|登录态(?:失效|过期|无效|已过)|客户端(?:未|没有|不在)(?:运行|启动|在线|连接)|请(?:先)?(?:启动|打开|登录)\s*Loomy|session_dead/i;

  scope.GW_DEFAULT_CONCURRENCY = { zhipu: 2 };
  scope.GW_DEFAULT_RPM = {};
  // 函数体已搬到 src/bridge-gateway-limits.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.gatewayLimitsImpl = null;
  // gatewayLimits 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-gateway-acquire.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.gatewayAcquireImpl = null;
  // gatewayAcquire 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 重试预算：同一 provider 的重试不超过该厂 60s 窗口内请求量的 10%（至少放行 1 次）。
  // 目的是「provider 已经不稳时，不要把网关变成放大器」。


  scope.TIER_THROTTLE_BASE_MS = 60_000;
  scope.TIER_THROTTLE_MAX_MS = 10 * 60_000;

  // 判定顺序有讲究：LongCat 的响应同时含 code=too_many_requests 和 message=Usage limit reached，
  // 必须先看额度再看限流，否则会被误判成「一分钟限流」而反复重试一整天。
  // 2026-11-15：transport 必须排在最前（见 TIER_TRANSPORT_RE 处注释）——
  // 客户端没登录时上游话术会同时命中「余额/额度」，晚一步判就是一天隔离。
  function isTransportFailure(msg) {
    return scope.TIER_TRANSPORT_RE.test(String(msg ?? ''));
  }
  scope.isTransportFailure = isTransportFailure;
  // 函数体已搬到 src/bridge-is-tier-quota-exhausted.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.isTierQuotaExhaustedImpl = null;
  // isTierQuotaExhausted 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // isTierThrottled 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-is-tier-hard-fail.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.isTierHardFailImpl = null;
  // isTierHardFail 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  /** 这次失败是不是「上游内容审核拒绝」（换档能答，重试同一档不能）。 */
  // isContentRefusal 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // ── 账号未开通（ACCOUNT_GATE，2026-11-20 实录）─────────────────────────────────
  // 黑话学习会话被顺延到 our-free-model/amd/DeepSeek-V4.1-Flash 后，turn 直接报：
  //   「需要 GitHub 授权并 star 仓库后使用 EAC 模型」
  // 这不是限流、不是额度耗尽、也不是 key 失效——是**这一档没开通**。重试同一档
  // 永远不会好，但它只涉及该档（同 provider 的其它模型未必要求授权），所以只隔离
  // 这一档 6 小时、不连坐整个 provider，然后沿链换下一档。
  scope.TIER_ACCOUNT_GATE_RE = /需要\s*GitHub\s*授权|star\s*(?:仓库|repo).{0,8}(?:后|to)\s*使用|使用\s*EAC\s*模型/i;
  // isAccountGatedTier 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 「这次失败是模型侧的问题」的统一判据。
  // 用途：模型侧故障一律不要转成聊天里的「⚠️ 消息未被接受：…」——
  // 那等于把 402/429 原文贴给群友看，模型一挂就是满屏报错（2026-11-04 修）。
      // 活视图：给 bridge-stage-04b.js 用的 main 作用域
      let runStage04bView = null;
      const getRunStage04bView = () => {
        if (!runStage04bView) {
          runStage04bView = Object.defineProperties(scope, Object.getOwnPropertyDescriptors({
          }));
        }
        return runStage04bView;
      };
      if (await stageNS04b.runStage04b({ scope: getRunStage04bView() })) return;
function providerFromErrorType(...args) {
    if (!scope.providerFromErrorTypeImpl) scope.providerFromErrorTypeImpl = createProviderFromErrorType({ GENERIC_ERROR_TYPES: scope.GENERIC_ERROR_TYPES });
    return scope.providerFromErrorTypeImpl(...args);
  }
  scope.providerFromErrorType = providerFromErrorType;

  return false;
}
