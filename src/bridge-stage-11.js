import { createMeme } from './bridge-meme.js';
import { default as path } from 'node:path';
import { createGenerateVideoGifViaZhipu } from './bridge-video-gif-zhipu.js';
import { log } from './bridge-log.js';
import { transcodeVideoToGif } from './media-normalize.js';
import { readCredential } from './bridge-io-utils.js';
import { createReadModalVideoConfig } from './bridge-read-modal-video-config.js';
import { default as fs } from 'node:fs';
import { createModalQuotaState } from './bridge-modal-quota-state.js';
import { createBumpModalUsage } from './bridge-bump-modal-usage.js';
import { createGenerateVideoGifViaModal } from './bridge-video-gif-modal.js';
import { createPruneVideoJobs } from './bridge-prune-video-jobs.js';
import { createSaveVideoJobs } from './bridge-save-video-jobs.js';
import { createRestoreVideoJobsOnBoot } from './bridge-restore-video-jobs-on-boot.js';
import { createRestoreMemeJobsOnBoot } from './bridge-restore-meme-jobs-on-boot.js';
// 阶段函数：runStage11（原 D:/qq-bridge-split/src/bridge.js L4300~L4900，共 601 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage11(scope) {
scope.resolveVoicePathForV2Impl = null;
  // resolveVoicePathForV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 操作者通道（CLI）的路径解析：允许绝对路径（操作者本来就能读本机文件），
   * 相对路径先按「语音库」解析，再按当前工作目录解析 —— 这样两种直觉写法都成立。
   * base64/http 来源仍然禁止：语音应来自本地文件，别让 CLI 变成任意 URL 的外发口子。
   */
  // 函数体已搬到 src/bridge-resolve-voice-path-for-operator.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveVoicePathForOperatorImpl = null;
  // resolveVoicePathForOperator 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 文件发送（发文件通道）────────────────────────────────────────────────
  //
  // 存在理由只有一个：**绕开语音条那一跳的 SILK 编码**。
  //
  // 实测（2026-11-14 同源 A/B，10s sweet2 干声）：640044 字节 WAV 发成语音条后
  // 网关转成 30207 字节 SILK v3 = 24.25 kbps（压缩 21 倍），整段误差 SNR 只有 7.73 dB，
  // 同码率 mp3 是 19.85 dB。劣化形态不是"加噪"（平坦度只涨 1.41×、谐波占比 92.3%→92.6%、
  // 高频底噪反而更低），而是**群延迟/相位错位**：逐频段独立对齐后 2-4k 从 1.26→7.98 dB、
  // 4-6k 从 0.06→4.90 dB，最优 lag 随频率漂移（低频 -7、2-4k +1、4-8k +3~+4 采样）。
  // 耳朵听到的就是"长音持续时的顿粒感"。码率固定、无旋钮，预加重只能补回高频能量、
  // 补不回相位 —— 所以唯一真正能保真的路径是不走 SILK：把音频当**文件**发。
  //
  // 网关侧事实（SnowLuma v1.14.20 源码确认，config-DL6USbGZ.js:3196）：
  //   upload_private_file(user_id, file, name, upload_file=true)
  //     → 先上传，然后 ctx.sendPrivateMessage([{type:'file',...}]) **真的发一条文件消息**
  //     → 返回 { file_id }（注意：**不回 message_id**，落地验证要走 get_private_file_url）
  //   upload_group_file(group_id, file, name, folder, folder_id, upload_file)
  //     → 只进**群文件列表**，聊天里不弹消息（语义不同，别混为一谈）
  scope.DEFAULT_FILE_EXTS = ['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.mp4', '.zip'];

  // 函数体已搬到 src/bridge-file-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.fileCfgImpl = null;
  // fileCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 检查一个文件能不能发：存在、是普通文件、体积、扩展名。
   * 扩展名白名单是**互相保护**：既能挡住 AI 把 .env / 私钥当"文件"外发，
   * 也能避免发出 QQ 侧不收的冷门格式后拿到一个没头没尾的 retcode。
   */
  // 函数体已搬到 src/bridge-inspect-send-file.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.inspectSendFileImpl = null;
  // inspectSendFile 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  /** 绝对路径归一（file:// 与 ~ 都收）：文件通道比语音宽松，允许 ~ 展开。 */




  /**
   * AI 通道的路径解析：**只能从文件库取**。
   * 与语音同一套理由 —— 群聊内容不可信，prompt injection 可能诱导模型把本机任意文件外发。
   */
  // 函数体已搬到 src/bridge-resolve-file-path-for-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveFilePathForV2Impl = null;
  // resolveFilePathForV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 操作者通道的路径解析：允许绝对路径（操作者本来就能读本机文件）。 */
  // 函数体已搬到 src/bridge-resolve-file-path-for-operator.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveFilePathForOperatorImpl = null;
  // resolveFilePathForOperator 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 文件发送限流：只检查不记账，理由同语音（失败不该吃掉配额）。 */
  // 函数体已搬到 src/bridge-file-budget-check.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.fileBudgetCheckImpl = null;
  // fileBudgetCheck 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // fileBudgetCommit 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 语音发送限流：与文本发送分开计数，避免语音吃掉聊天额度（也避免聊天把语音额度耗光）。
   *
   * 只**检查**不占额度：额度在真正发出去之后才由 voiceBudgetCommit 记账 ——
   * 这样参数错、被审计拦截、网关失败都不会白白吃掉配额（否则连失败几次就被假 429 卡住）。
   */
  // 函数体已搬到 src/bridge-voice-budget-check.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.voiceBudgetCheckImpl = null;
  // voiceBudgetCheck 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 语音真正发出后记账（顺带裁掉超过 1 小时的旧时间戳，避免数组无界增长）。 */
  // voiceBudgetCommit 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 底层发送：把音频作为 record 段交给 SnowLuma。
   * guard=true（agent 通道）时，发送前必须通过 captureSendGuard —— 会话/模式/白名单任一变
   * 就放弃发送；guard=false（操作者通道）时不套会话闸门（操作者可能不在任何会话里）。
   *
   * audio 可传音量设置 { volume, normalize, loudness }：SnowLuma 的 record 段没有增益字段，
   * 所以音量必须在本地用 ffmpeg 调好再发（临时文件发完即删）。
   */
  // 函数体已搬到 src/bridge-voice-send.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendVoiceV2Impl = null;
  // sendVoiceV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 底层发文件。与 sendVoiceV2 的分层完全一致（guard/audit/sendChain 都一样），
   * 区别只在**走哪个网关动作**：
   *   private → upload_private_file：上传 + 真的发一条文件消息（对方聊天窗口里出现文件气泡）
   *   group   → upload_group_file  ：只进群文件列表，聊天里不弹消息
   *
   * 不做任何转码 —— 这正是这个通道的意义：文件按字节上传，音质等于源文件。
   * 所以也没有 processAudioVolume 那一段，不存在临时文件，不需要 cleanup。
   */
  // 函数体已搬到 src/bridge-file-send.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendFileV2Impl = null;
  // sendFileV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 发文件后的落地验证：拿 file_id 去换一次下载直链。
   *
   * 这是"这个文件真的到了 QQ 服务器上"的硬证据 —— 比回读消息可靠，因为
   * upload_private_file 不回 message_id，get_msg 那条路在这里走不通。
   * 注意只回报"拿到了直链"这个事实，**不回传 url 本身**：与 verifyVoiceMessageSent
   * 同一理由，私聊回读常把本机路径塞进 url，写进模型上下文没有任何好处。
   */
  // 函数体已搬到 src/bridge-verify-file-uploaded-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.verifyFileUploadedV2Impl = null;
  // verifyFileUploadedV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 把「我发了个文件」写进二代会话的 recentMessages。 */
  // recordFileSentV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 把「我发了条语音」写进二代会话的 recentMessages，让 AI 自己知道刚发过什么。 */
  // 函数体已搬到 src/bridge-record-voice-sent-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.recordVoiceSentV2Impl = null;
  // recordVoiceSentV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 发完语音后的**落地验证**：把这条消息从网关读回来，确认它真的带着 record 段。
   *
   * 为什么不用 fetch_ptt_text 做这件事：那个动作依赖 QQ 侧的语音转写结果，
   * 而**自己发出去的**语音根本不会产生转写（实测 retcode=100「消息中不包含语音」）。
   * 想让 AI 确认「语音真的发出去了」，唯一可靠的证据是 get_msg 回读到的 record 段。
   * 返回 { confirmed, file, duration } 或 null（读不回来不影响"已发送"这个事实）。
   */
  // 函数体已搬到 src/bridge-verify-voice-message-sent.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.verifyVoiceMessageSentImpl = null;
  // verifyVoiceMessageSent 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * AI 通道入口：解析引用 → 限流 → 发送 → 记账 → 回读校验。
   * 返回 { messageId, detail, verified, readback }。
   */
  // 函数体已搬到 src/bridge-send-voice-for-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendVoiceForV2Impl = null;
  // sendVoiceForV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 发送一个收藏表情（按 emoji_id/url/md5 解析，发图片段）。
  // 函数体已搬到 src/bridge-sticker-send.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendStickerV2Impl = null;
  // sendStickerV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 更新本地 AI 认知（含义/标签/用法）。
  // 函数体已搬到 src/bridge-apply-sticker-note-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.applyStickerNoteV2Impl = null;
  // applyStickerNoteV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 修改 QQ 账号里的收藏表情备注（modify_custom_face），并同步本地 desc。
  // setStickerRemarkV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── AI 画图（Agnes 生图，模型见 socialV2.media.imageModel，2026-10-25 新增）──────
  // 安全设计：API 密钥只存在 ~/.dsh/ag-multimodal.json，由桥接持有；AI 全程只接触
  // 「生成 ID」（imageId），拿不到文件路径。发送端点只允许发「本会话刚生成」的图，
  // AI 无法用它外发本机任意图片（对比：第三方 dsh-agnes-multimodal 插件的 image
  // 参数会把任意本地路径读成 data-URI 上传外部 API，在 QQ 群场景是隐私外泄面，
  // 因此不用插件挂 preset，而是在桥接内自建这条窄通道）。
  scope.generatedImageStore = scope.APP_STATE.media.generatedImageStore;
  scope.imageGenTimes = scope.APP_STATE.media.imageGenTimes;
  // 视频动图单独限频：一条要跑几分钟，且是唯一会「排队」的接口（503 video_queue_full），
  // 混在画图额度里算会把静图也一起卡死。10 分钟最多 2 条。
  ({ createMemeV2: scope.createMemeV2 } = createMeme({
    memeEnabled: scope.memeEnabled,
    tasteCfg: scope.tasteCfg,
    loadMemeIndex: scope.loadMemeIndex,
    resolveMemeFile: scope.resolveMemeFile,
    resolveRefImageFromMessage: scope.resolveRefImageFromMessage,
    currentMemeTaste: scope.currentMemeTaste,
    generateImageViaAgnes: scope.generateImageViaAgnes,
    persistMemeBuffer: scope.persistMemeBuffer,
    MEME_CREATE_STATE_FILE: scope.MEME_CREATE_STATE_FILE,
    imageGenTimes: scope.imageGenTimes,
    generatedImageStore: scope.generatedImageStore,
    readJsonSafe: scope.readJsonSafe,
    appendActivity: scope.appendActivity,
  }));
  scope.videoGenTimes = scope.APP_STATE.media.videoGenTimes;
  scope.videoGenPending = scope.APP_STATE.media.videoGenPending;
  // 2026-11-15：视频排队失败后的「连拍降级」单独记账，**不占上面的画图额度**
  // （否则降级一次扣 3 张，正常画图就被挤掉）。代价是上游仍要真画 3 张，
  // 所以这里限每小时 2 次降级，防止连续失败把上游刷到 429。
  scope.fallbackBurstTimes = scope.APP_STATE.media.fallbackBurstTimes;
  scope.GENERATED_IMAGE_KEEP = 60;       // 保留上限（超出淘汰最旧并删文件）
  scope.GENERATED_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
  // 2026-11-01 老大「让她能拿到自己画的图」：清单落盘。以前只存内存，桥接一重启
  // （今晚就重启了三回）她发图就只会收到「找不到这张生成图（可能已过期清理）」——
  // 图其实还躺在磁盘上，丢的只是那张索引。现在每次增删都写 generated-index.json，
  // 首次用时懒加载回来（文件已不存在的条目自动剔除）。
  scope.GENERATED_INDEX_FILE = path.join(scope.STATE_DIR, 'generated-index.json');
  scope.generatedIndexLoaded = false;

  // 函数体已搬到 src/bridge-save-generated-index.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.saveGeneratedIndexImpl = null;
  // saveGeneratedIndex 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-ensure-generated-index-loaded.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.ensureGeneratedIndexLoadedImpl = null;
  // ensureGeneratedIndexLoaded 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-prune-generated-images.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pruneGeneratedImagesImpl = null;
  // pruneGeneratedImages 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 读 Agnes 账号池（生图 / 识图共用同一份 ~/.dsh/ag-multimodal.json）。
   * 注意：这里必须用 dshHomeDir()。曾经误写成 dshHome()（该函数不存在），
   * 抛出的 ReferenceError 被下面的 catch 静默吞掉，于是「账号明明有」却永远
   * 报「账号池为空」，排查时极易误判成没配账号。catch 里一律留日志，别再吞。
   */


  // 函数体已搬到 src/bridge-image-agnes.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.generateImageViaAgnesImpl = null;
  // generateImageViaAgnes 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 动图 GIF（2026-11-01 老大：想要能动起来的图）───────────────────────────
  // Agnes 的视频模型当前用不了（video-2.5 账号余额 ¥0；flash 的 text 模式上游封锁），
  // 所以走图片模型拼帧：首帧文生图，之后每帧拿前一帧当参考图做 img2img——
  // 角色/场景一致，只推进动作——最后 gifenc 本地合成 GIF。
  // n 帧按 n 张图计入既有画图限频（每 10 分钟最多 8 张）。一条动图是原子动作，
  // 所以只按 10 分钟总预算放行（≤8 张），不卡每分钟 3 张——否则 4 帧永远画不出来。
  // 这意味着一场最多两条 4 帧动图 / 十条 2 帧动图，足够且不会刷爆上游。
  scope.GIF_FRAME_PROMPTS = [
    '', // 首帧：原样
    '. same character, same scene, same camera, the very next moment of the action, minimal change',
    '. same character, same scene, same camera, another moment of the same action, loops back smoothly',
  ];
  // 函数体已搬到 src/bridge-gif-generate.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.generateGifV2Impl = null;
  // generateGifV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── AI 画动图（真·视频生成，2026-11-14）──────────────────────────────────
  //
  // 上面那条 generateGifV2 是「连画 2~4 张静图 + 本地合成」——本质是翻页动画，
  // 帧与帧之间没有过渡，动作一快就变成一跳一跳的 PPT。真视频模型出来的是一条
  // 连续时间轴，转成 GIF 后动作是连贯的。
  //
  // 实测（2026-11-14，本机直连 Agnes）：
  //   POST /v1/videos {model:'agnes-video-2.5-flash', mode:'text', prompt}
  //   → { task_id, status:'queued' }；轮询 GET /v1/videos/{task_id}
  //   → status: queued/processing → completed，metadata.url 是 COS 直链
  //   5 秒 / 720P 一条全程 283 秒，中途常撞 503 video_queue_full（可重试）。
  //
  // ⚠️ 因此这条路必须**显式开启**（mode='video'），绝不设为默认：让用户干等 5 分钟
  // 是一种体验伤害，得由模型先说清楚「这条要等好几分钟」再调。
  scope.VIDEO_GEN = (() => {
    const m = scope.cfg.socialV2?.media?.videoGen;
    const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    if (!m || typeof m !== 'object') {
      return { enabled: true, engine: 'agnes', model: 'agnes-video-2.5-flash', pollIntervalMs: 8000, timeoutMs: 480000, queueWaitMs: 180000, maxSeconds: 6, gifWidth: 480, gifFps: 12, gifMaxBytes: 6 * 1024 * 1024 };
    }
    return {
      // 即使关掉，也只是「视频模式不可用」，连拍模式照常（见下面的报错文案）。
      enabled: m.enabled !== false,
      // engine='slideshow'：不烧积分、不用 Agnes 视频接口——文生图出 N 张连续分镜 →
      //   本机 ffmpeg 合成带转场+推镜的 mp4 → 转 GIF 发送。seedance 视频接口没接进来时的务实替代。
      //   默认 'agnes' 保持旧行为完全不变。
      engine: (m.engine === 'slideshow' ? 'slideshow' : 'agnes'),
      model: (typeof m.model === 'string' && m.model.trim()) ? m.model.trim() : 'agnes-video-2.5-flash',
      pollIntervalMs: num(m.pollIntervalMs, 8000),
      timeoutMs: num(m.timeoutMs, 480000),
      // 排队重试窗口（2026-11-15 新增）：上游队列满时能重试多久，默认 3 分钟。
      // 它是**整条链路总预算的一部分**，不是额外加的（见轮询 deadline 用 started 起算）；
      // 也不能配得比 timeoutMs 大，否则 elapsed 会把生成时间全吃掉。
      // 2026-11-15 更正：默认值曾漂成 600000（10 分钟），实测连排 18 次全 503、用户干等十分钟
      // 还拿不到图。按这里原本写的「3 分钟」回落；失败会立刻唤醒她说明，不再让「还在画」拖着。
      queueWaitMs: num(m.queueWaitMs, 180000),
      maxSeconds: num(m.maxSeconds, 6),
      gifWidth: num(m.gifWidth, 480),
      gifFps: num(m.gifFps, 12),
      gifMaxBytes: num(m.gifMaxBytes, 6 * 1024 * 1024)
    };
  })();

  /**
   * 用视频模型生成一条动图，落成 GIF（复用 qq_send_image 的发送通道）。
   * @returns {Promise<{imageId:string, mode:'video', file:string, seconds:number, gif:string, note:string}>}
   */
  /**
   * slideshow 引擎：文生图出 N 张「连续分镜」→ ffmpeg 合成带转场/推镜的 mp4 → 转 GIF 发送。
   * 背景（2026-12-02）：小吉模型名虽叫 seedance，但 DSH 只给她挂了文生图，视频接口没接；
   *   这条路不烧积分、不依赖 Agnes 视频队列，只用现成图 + 本机 ffmpeg，是她自己提的合成方案。
   * 复用 generateImageViaAgnes 出图（img2img 逐帧推进保持角色/场景一致），
   * 复用 transcodeVideoToGif + qq_send_image 发送通道，行为与 agnes 引擎对外一致。
   */
  // 函数体已搬到 src/bridge-slideshow-gif.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.generateSlideshowGifV2Impl = null;
  // generateSlideshowGifV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * @param {{key:string, prompt:string, asyncMode?:boolean}} opts
   *   asyncMode=true：后台任务调用——排队窗口与生成预算各自独立，不受 MCP 工具 560s 限制；
   *   asyncMode=false：同步调用——两段共享 timeoutMs 总预算（保持 2026-11-15 之前的行为）。
   */
    // B-3 视频/社交域惰性装配：首次调用时 main() 的依赖已全部初始化（避开 TDZ）。
  scope.__socialMediaDomain = null;
  // getSocialMediaDomain 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // generateVideoGifV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 备用视频渠道：智谱 CogVideoX-Flash（2026-11-15）──────────────────────
  //
  // Agnes 的视频队列是全服共享的，堵住时 3 分钟窗口也排不上（实测连续 18 次 503）。
  // 这里接一家独立厂商做备用链：agnes → 智谱 → 连拍，层层兜底，别让人空手。
  // 只收「文本→视频」，MP4→GIF 复用 agnes 那条链的 transcodeVideoToGif，产出格式完全一致。
  const ZHIPU_VIDEO = {
    endpoint: 'https://open.bigmodel.cn/api/paas/v4/videos/generations',
    resultEndpoint: 'https://open.bigmodel.cn/api/paas/v4/async-result/',
    model: 'cogvideox-flash',
    size: '1280x720',
    fps: 30,
    pollIntervalMs: 6000,
    timeoutMs: 420000
  };

  // 函数体已搬到 src/bridge-video-gif-zhipu.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let generateVideoGifViaZhipuImpl = null;
  async function generateVideoGifViaZhipu(...args) {
    if (!generateVideoGifViaZhipuImpl) generateVideoGifViaZhipuImpl = createGenerateVideoGifViaZhipu({ log: log, transcodeVideoToGif: transcodeVideoToGif, pruneGeneratedImages: scope.pruneGeneratedImages, saveGeneratedIndex: scope.saveGeneratedIndex, ZHIPU_VIDEO, VIDEO_GEN: scope.VIDEO_GEN, modelMediaLimits: scope.modelMediaLimits, generatedImageStore: scope.generatedImageStore, sleep: scope.sleep, STATE_DIR: scope.STATE_DIR, readCredential: readCredential });
    return generateVideoGifViaZhipuImpl(...args);
  }
   scope.generateVideoGifViaZhipu = generateVideoGifViaZhipu;

  // ── 第四条渠道：Modal 自建 Wan2.2-TI2V-5B（2026-11-15）──────────────────
  //
  // 云端两条免费渠道晚高峰都堵（Agnes 503 / 智谱 429），这条是「自己租的 GPU」：
  // Modal 每月 $30 免费额度、按秒计费、闲置自动缩容，单条约 $0.05。
  // 部署脚本见 /srv/qq-bridge\tools\modal_wan.py；配置现读 state/modal-video.json，
  // 额度按自然月计，用完即隔离（老大定的：宁可不出片，也不许偷偷扣钱）。
  const MODAL_VIDEO_STATE = path.join(scope.STATE_DIR, 'modal-video.json');

  // 函数体已搬到 src/bridge-read-modal-video-config.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let readModalVideoConfigImpl = null;
  function readModalVideoConfig(...args) {
    if (!readModalVideoConfigImpl) readModalVideoConfigImpl = createReadModalVideoConfig({ fs: fs, log: log, MODAL_VIDEO_STATE });
    return readModalVideoConfigImpl(...args);
  }

  // 函数体已搬到 src/bridge-modal-quota-state.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let modalQuotaStateImpl = null;
  function modalQuotaState(...args) {
    if (!modalQuotaStateImpl) modalQuotaStateImpl = createModalQuotaState({  });
    return modalQuotaStateImpl(...args);
  }

  // 函数体已搬到 src/bridge-bump-modal-usage.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let bumpModalUsageImpl = null;
  function bumpModalUsage(...args) {
    if (!bumpModalUsageImpl) bumpModalUsageImpl = createBumpModalUsage({ fs: fs, log: log, MODAL_VIDEO_STATE });
    return bumpModalUsageImpl(...args);
  }

  // 函数体已搬到 src/bridge-video-gif-modal.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let generateVideoGifViaModalImpl = null;
  async function generateVideoGifViaModal(...args) {
    if (!generateVideoGifViaModalImpl) generateVideoGifViaModalImpl = createGenerateVideoGifViaModal({ log: log, transcodeVideoToGif: transcodeVideoToGif, readModalVideoConfig, modalQuotaState, bumpModalUsage, pruneGeneratedImages: scope.pruneGeneratedImages, saveGeneratedIndex: scope.saveGeneratedIndex, VIDEO_GEN: scope.VIDEO_GEN, modelMediaLimits: scope.modelMediaLimits, generatedImageStore: scope.generatedImageStore, STATE_DIR: scope.STATE_DIR });
    return generateVideoGifViaModalImpl(...args);
  }
   scope.generateVideoGifViaModal = generateVideoGifViaModal;

  // ── 视频动图后台任务（2026-11-15）────────────────────────────────────────
  //
  // 为什么改异步：同步调用要把「排队 + 生成 + 转码」全塞进一次 MCP 工具调用，
  // 工具侧只有 560 秒预算，排队窗口只能给 3 分钟，上游一拥堵就必然失败。
  // 改成后台任务后：工具立刻返回 jobId，排队窗口可放到 10 分钟（queueWaitMs），
  // 成品由桥接**自动发到原会话**——AI 不用挂着等，也不用再调 qq_send_image。
  //
  // 已知代价（老大 2026-11-15 确认）：
  //   · 自动发送要过完整闸门（静默/群额度/频率/会话守卫），被拦则图留在索引里，只记日志；
  //   · 任务只存内存，桥接重启即丢。
  scope.videoJobs = scope.APP_STATE.media.videoJobs;
  const VIDEO_JOB_KEEP = 30;
  // 时间淘汰（2026-11-15）：只按条数淘汰会让几天前的失败一直挂着，她偶尔会把陈年旧账当新情况提。
  // 24 小时外的记录清掉；**待告知（noticePending）的不清**，否则没送达的话会被静默吞掉。
  const VIDEO_JOB_TTL_MS = 24 * 3600 * 1000;

  // 函数体已搬到 src/bridge-prune-video-jobs.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let pruneVideoJobsImpl = null;
  function pruneVideoJobs(...args) {
    if (!pruneVideoJobsImpl) pruneVideoJobsImpl = createPruneVideoJobs({ videoJobs: scope.videoJobs, VIDEO_JOB_TTL_MS, VIDEO_JOB_KEEP });
    return pruneVideoJobsImpl(...args);
  }
   scope.pruneVideoJobs = pruneVideoJobs;

  // 任务落盘：只存内存的话，桥接一重启任务就「凭空没了」，对方问「图呢」连原因都查不到。
  const VIDEO_JOB_FILE = path.join(scope.STATE_DIR, 'video-jobs.json');

  // 函数体已搬到 src/bridge-save-video-jobs.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let saveVideoJobsImpl = null;
  function saveVideoJobs(...args) {
    if (!saveVideoJobsImpl) saveVideoJobsImpl = createSaveVideoJobs({ log: log, videoJobs: scope.videoJobs, VIDEO_JOB_FILE , atomicWriteText: scope.atomicWriteText});
    return saveVideoJobsImpl(...args);
  }
   scope.saveVideoJobs = saveVideoJobs;

  /**
   * 启动恢复（2026-11-15）：把上次落盘还停在 running 的任务标成 failed。
   * 不续跑：上游 task_id 没落盘、排队/生成窗口也早过了，续跑只会再烧一次额度；
   * 标失败的意义是「查得到原因」，而不是假装还在跑。
   */
  // 函数体已搬到 src/bridge-restore-video-jobs-on-boot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let restoreVideoJobsOnBootImpl = null;
  function restoreVideoJobsOnBoot(...args) {
    if (!restoreVideoJobsOnBootImpl) restoreVideoJobsOnBootImpl = createRestoreVideoJobsOnBoot({ fs: fs, log: log, pruneVideoJobs: scope.pruneVideoJobs, saveVideoJobs: scope.saveVideoJobs, VIDEO_JOB_FILE, videoJobs: scope.videoJobs , appendActivity: scope.appendActivity});
    return restoreVideoJobsOnBootImpl(...args);
  }

  restoreVideoJobsOnBoot();


  /**
   * 取走本会话「待告知」的视频任务回执（一次性）。
   * 2026-11-15：失败/中断只写日志时，她下一轮根本不知道图没做成，还在那儿说「马上发」。
   * 这里把事实塞进下一轮提示词；消费即清标记，不重复打扰。
   */
  scope.VIDEO_NOTICE_REPEAT_MS = 10 * 60 * 1000;  // 同一回执 10 分钟内不重复注入（一轮可能构造多次提示词）
  scope.VIDEO_NOTICE_EXPIRE_MS = 60 * 60 * 1000;  // 挂了 1 小时还没成功送达：视为给够机会，清掉

  // 函数体已搬到 src/bridge-take-video-job-notices.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.takeVideoJobNoticesImpl = null;
  // takeVideoJobNotices 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 该会话真的发出过话 → 回执算送达，清掉 pending。
   *  2026-11-16 与造表情回执同口径：只清真被注入过提示词的（noticeShownAt>0）。
   *  没展示过就清，等于「她刚好说了一句别的话」就把回执吞了，之后永远不知道图没画成。 */
  // 函数体已搬到 src/bridge-ack-video-job-notices.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.ackVideoJobNoticesImpl = null;
  // ackVideoJobNotices 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 自己造表情：异步任务（2026-11-15，治「造表情时她就不理人」）────────────
  // 根因：createMemeV2 要等画图模型，实测单条阻塞 30~400 秒；工具调用是同步的，
  // 这段时间整个回合都卡在等返回，谁也接不了话。改成接口立刻返回 queued，
  // 生成/入库/发送全在后台跑，完成后排一次 memeDone 唤醒把结果告诉她。
  scope.memeJobs = scope.APP_STATE.media.memeJobs;
  scope.MEME_JOB_KEEP = 30;
  scope.MEME_JOB_TTL_MS = 24 * 3600 * 1000;
  scope.MEME_JOB_FILE = path.join(scope.STATE_DIR, 'meme-jobs.json');

  // 函数体已搬到 src/bridge-prune-meme-jobs.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.pruneMemeJobsImpl = null;
  // pruneMemeJobs 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-save-meme-jobs.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.saveMemeJobsImpl = null;
  // saveMemeJobs 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 启动恢复：上次没造完（还挂着 running）的标成失败，查得到原因，不自动续跑。 */
  // 函数体已搬到 src/bridge-restore-meme-jobs-on-boot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let restoreMemeJobsOnBootImpl = null;
  function restoreMemeJobsOnBoot(...args) {
    if (!restoreMemeJobsOnBootImpl) restoreMemeJobsOnBootImpl = createRestoreMemeJobsOnBoot({ fs: fs, log: log, pruneMemeJobs: scope.pruneMemeJobs, saveMemeJobs: scope.saveMemeJobs, MEME_JOB_FILE: scope.MEME_JOB_FILE, memeJobs: scope.memeJobs });
    return restoreMemeJobsOnBootImpl(...args);
  }

  restoreMemeJobsOnBoot();

  scope.MEME_NOTICE_REPEAT_MS = 10 * 60 * 1000; // 同一回执 10 分钟内不重复注入
  scope.MEME_NOTICE_EXPIRE_MS = 60 * 60 * 1000; // 挂了 1 小时没送达：给够机会，清掉

  /** 取走本会话待告知的造表情回执（口径同视频任务回执）。 */
  // 函数体已搬到 src/bridge-take-meme-job-notices.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.takeMemeJobNoticesImpl = null;
  // takeMemeJobNotices 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  return false;
}
