import { default as path } from 'node:path';
import { createSanitizeMemeSlug } from './bridge-sanitize-meme-slug.js';
import { createTouchCollectedManifest } from './bridge-touch-collected-manifest.js';
import { default as fs } from 'node:fs';
import { log } from './bridge-log.js';
import { createAppendMemeToIndex } from './bridge-append-meme-to-index.js';
import { default as crypto } from 'node:crypto';
import { createScheduleMemeIndexRebuild } from './bridge-schedule-meme-index-rebuild.js';
import { execFile } from 'node:child_process';
import { createPersistMemeBuffer } from './bridge-meme-persist.js';
import { memeExtForMime, mimeFromBuffer } from './bridge-pure-utils-more.js';
// 阶段函数：runStage09（原 D:/qq-bridge-split/src/bridge.js L4650~L5050，共 401 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage09(scope) {
scope.buildMindLineImpl = null;
  // buildMindLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 记仇提示：最近在说话的人好感低于警惕线时注入。与 roast nudge 是两个场景：
  // roast 管"他正在骂"，这里管"他没在骂但账还在"——昨天骂过她的人今天回来
  // 正常聊天，她也该带着点距离说话，这才像记仇。
  // 函数体已搬到 src/bridge-build-affinity-nudge-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildAffinityNudgeLineImpl = null;
  // buildAffinityNudgeLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 对话收尾识别（2026-10-27）────────────────────────────────────────────
  //
  // 她最假的一点：对方每发完一条她必回。真人在"嗯嗯""晚安"后面不会硬接——
  // 收尾的话接新话头、应答后面找话说，是最像客服的两种行为。
  // 这里给唤醒 prompt 注入一个临场判断：最后一条入站是收尾信号时，明确告诉她
  // "这轮可以不回"。只做私聊（群里还一句晚安是礼节不是硬聊）；正被骂时闭嘴
  // （骂战没有收尾，roast 全权接管）；零命中零成本。
  // ── 每轮「他图什么」（2026-11-02）────────────────────────────────────────
  //
  // 老大要的能力：「猜别人的意图，例如问——你问我这个干嘛？」
  //
  // 为什么不能只写在 bootstrap 教学段里：那次读过，长会话（实测 15 小时可堆到
  // 100K+ tokens）会被上下文压缩压掉，风格约束被稀释——witLine / 表情 nudge 踩的是
  // 同一个坑（见上方注释）。而「先猜他想干嘛」不是知识，是**每句话都要做一遍**的
  // 判断动作，所以必须每轮带一行。
  //
  // 成本控制：只在最后一条消息真的命中意图词表时才非空（四类都是明确句法信号），
  // 平铺直叙的对话一个字都不占。窗口 15 分钟——唤醒常由别的原因触发，翻半小时前
  // 那句"你在干嘛"来猜动机属于记错账（同 buildClosingNudgeLine 的教训）。
  scope.INTENT_NUDGE_WINDOW_MS = 15 * 60 * 1000;

  // 函数体已搬到 src/bridge-build-intent-nudge-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildIntentNudgeLineImpl = null;
  // buildIntentNudgeLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 群聊「临时借手」（2026-11-28 老大定）──────────────────────────────────
  //
  // 老大原话：「群聊也可以用吧，不过我是希望他用的时候再挂载，不用一直开着」
  //          「群聊用，也是只听管理员命令」。
  // 做法：群会话挂在 qq-chat-v2-group（白名单 desktopApp: 'lease'）——平时 App 不可用；
  //      老大本人在群里说「打开/启动 XX」时，桥接写一份 10 分钟租约，白名单读到才放行，
  //      到期自动失效。别人发同类指令**不写租约**（只听管理员），所以群里其他人调不动电脑。
  // 租约是全局的（白名单插件在 DSH 里拿不到群号）：A 群开的租约在 10 分钟内对 B 群也有效。
  // 这是有意的取舍——窗口短、又只有老大能开；要更严就得给每个群单独一个 preset，代价太大。
  scope.DESKTOP_INTENT_RE = /(打开|启动|运行|开一下|帮我开|关掉|关一下|退出|点一下)\s*[^\s，。！？]{0,12}/;
  scope.DESKTOP_LEASE_FILE = path.join(scope.STATE_DIR, 'desktop-lease.json');
  scope.desktopLeaseTtlMs = () => Math.max(60000, Number(scope.cfg.socialV2?.desktopLease?.ttlMinutes || 10) * 60000);

  /** 读当前租约（坏文件一律当没有：宁可不给手，也不要给了收不回）。 */
  // readDesktopLease 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 租约是否仍然有效（给 prompt 用；执行期的判定在 qq-tool-restrict 里）。 */


  /** 写一份租约：从现在起 N 分钟，群里可以用 App。 */
  // 函数体已搬到 src/bridge-grant-desktop-lease.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.grantDesktopLeaseImpl = null;
  // grantDesktopLease 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 群里老大发话才挂手。只在 kind=group 且发送者就是 ownerQQ 时生效——
   * 这是「只听管理员命令」的硬约束，跟提示词无关：别人说同样的话，租约根本不会生成。
   */
  // maybeGrantDesktopLease 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 租约还剩多久 → 每轮一行提示；不在租约期内返回空串（零 token）。 */
  // 函数体已搬到 src/bridge-build-desktop-hand-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildDesktopHandLineImpl = null;
  // buildDesktopHandLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 对老大的冲突提示（2026-11-02 立，2026-11-17 A 方案精简）────────────────
  //
  // 老大原本这条提示是「说话软一点」，但 11-17 起亲密度交心档语气已经覆盖了「软」，
  // 两条叠着注入会重复。这里只保留它独有的价值：真起冲突时别追打。
  // 注意：这条跟亲密度无关、任何档位都注入——冲突保护是独立设定，不随关系深浅变。
  // 函数体已搬到 src/bridge-build-soft-for-owner-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildSoftForOwnerLineImpl = null;
  // buildSoftForOwnerLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-build-closing-nudge-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildClosingNudgeLineImpl = null;
  // buildClosingNudgeLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 自己刚道别过，别再重新打招呼（2026-10-31）──────────────────────
  //
  // 实测形态（新增账号 private:10******70）：她发完「大叔晚安」→ 收尾 → 又被别的
  // 唤醒原因（replyCheck / 积压折叠 / 定时）叫醒 → 她把「又醒了一次」当成新一轮开始，
  // **又发了一遍打招呼**。真人不会说完晚安再自我重启一次寒暄，这是最明显的机器人破绽。
  //
  // 这里不拦工具（她真有新消息要回照样能回），只补一句口径：这轮尾巴还没凉，没有
  // 新东西就别重新开场，直接按硬阈值收尾。
  scope.SELF_CLOSING_WINDOW_MS = 30 * 60 * 1000;

  // 函数体已搬到 src/bridge-build-self-closing-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildSelfClosingLineImpl = null;
  // buildSelfClosingLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 跨私聊近况同步（2026-10-25）──────────────────────────────────────────
  //
  // 现状盘点后的结论：长期记忆早就互通了（记事本 diary.db 是单库、mnemon 用户画像
  // USER.md 是全局层），她"不记得"的其实是**最近几个小时**的事——每个私聊是独立的
  // DSH 会话，跟 A 号聊过的内容 B 号会话里一个字都看不到，而记事本要她主动写+主动查，
  // 覆盖不了"我半小时前刚跟另一边说过这话"这种近况。
  //
  // 所以这里做的不是新存储，是把已有的每会话 recentMessages 拉通：唤醒某个私聊时，
  // 把**其他私聊**近一小时内的最后几条对话作为"你在另一边的近况"注入。零 LLM 成本
  // （不提炼不总结，就是原文），也不需要她学新工具。
  //
  // 边界（都有意为之）：
  // - 只在私聊注入：群聊人多嘴杂，把别的窗口的私事带进群里既吵又占群预算；
  // - 不做"提炼摘要"：提炼要花一次 LLM 调用，而原文 40 字截断已经够她想起来；
  // - 身份词用「我方/对方」而不是「你/对方」（2026-11-08）：提示词里「你」会被模型
  //   读成对面那个人，其它窗口的近况就会被当成对方刚发来的话；昵称仍只作辅助识别。
  // 函数体已搬到 src/bridge-build-cross-chat-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildCrossChatLineImpl = null;
  // buildCrossChatLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 【你的窗口】——告诉她「你现在同时在哪些地方活着」，以及怎么走过去。
   *
   * 2026-10-29 加。老大在私聊里说「你去群里看看」，她做不到：不是不想，
   * 是上下文里根本没有群号，工具链也不给跨会话读（原来只有本会话的
   * recent / unread）。现在桥接放开了跨会话只读 + 白名单内跨会话发言，
   * 这里负责把「有哪些地方、怎么去」写进 prompt。
   *
   * 私聊版和群聊版措辞不同（老大要求「注入要区分」）：
   *   · 私聊：完整目录 + 「可以随时过去看/说话」；私聊是老大的地盘，多说两句不吵人。
   *   · 群聊：只说「还有私聊窗口」，不列群号清单——群里人多，报一串窗口既吵又像客服；
   *     群里更需要的是「别把私聊的私事搬进来」。
   */
  // 函数体已搬到 src/bridge-build-chat-directory-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildChatDirectoryLineImpl = null;
  // buildChatDirectoryLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 规则与文案在 social-resident-prompt.js（已单测 + 进变异网）；这里只喂闭包里的状态与工具清单。
  // buildResidentLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 函数体已搬到 src/bridge-send-meme-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendMemeV2Impl = null;
  // sendMemeV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 相册图发送（2026-12-14）：相册图存在 sqlite 里，唯一出口是 her-album 的 export_photo
  // 导出到 state/album-out 白名单目录；这里校验 realpath 后按 base64 发出去。
  // 为什么单独一条通道：generatedImageStore 只认"本会话生成的图"（防外发任意图），
  // 相册图不在里面，直接传相册 id 会报"找不到这张生成图"。
  scope.ALBUM_OUT_DIR = path.join(scope.STATE_DIR, 'album-out');
  // 函数体已搬到 src/bridge-send-photo-file-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendPhotoFileV2Impl = null;
  // sendPhotoFileV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── AI 自己收藏表情（2026-10-25 新增）─────────────────────────────────────
  // 与 qq_collect_sticker 的分工必须说清，否则很容易用错：
  //   qq_collect_sticker → 塞进 **QQ 收藏夹**（有名额上限、要一条条 add_custom_face、
  //                        还依赖 QQ 侧 fetch_custom_face_detail 同步，而本机该接口一直返回 0 个）；
  //   qq_save_meme       → 落到本地 **assets/memes/collected/**，直接成为表情库的一部分。
  // 后者才是「看到喜欢的就留下来」的正确通道：不占 QQ 收藏名额，不依赖 QQ 侧同步，
  // 存完立刻能被 qq_send_meme 检索到并发出去。
  //
  // 安全边界（这条通道会往磁盘写文件，必须收紧）：
  // - 图片只能来自「当前会话 recentMessages 里某条消息」，不接受任何外部 URL / 本机路径；
  // - 字节一律经 fetchOneBotImage（内含 SSRF 校验、本地路径白名单、像素上限、体积上限）；
  // - 落盘路径二次校验必须仍在 MEME_ROOT 内，文件名/分类名过白名单清洗，防路径穿越。
  const COLLECTED_MEME_PACK = 'collected';
  const MEME_COLLECT_STATE_FILE = path.join(scope.STATE_DIR, 'meme-collect.json');
  // 自己造表情的当日计数（与"收藏"分开：见 createMemeV2 里的说明）。
  scope.MEME_CREATE_STATE_FILE = path.join(scope.STATE_DIR, 'meme-create.json');
  const WIN_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  let memeRebuildTimer = null;

  // memeCollectCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 清洗文件名/分类名：挡掉路径分隔符、Windows 非法字符、控制字符、../ 穿越、保留设备名。
  // 函数体已搬到 src/bridge-sanitize-meme-slug.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let sanitizeMemeSlugImpl = null;
  function sanitizeMemeSlug(...args) {
    if (!sanitizeMemeSlugImpl) sanitizeMemeSlugImpl = createSanitizeMemeSlug({ WIN_RESERVED_NAME });
    return sanitizeMemeSlugImpl(...args);
  }


  // collected 包没有社区包的 manifest.json，分类说明全靠这里维护；
  // 不写进去的话，下次跑全量重建索引时这些分类说明就丢了（提示词里也就没了）。
  // 函数体已搬到 src/bridge-touch-collected-manifest.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let touchCollectedManifestImpl = null;
  function touchCollectedManifest(...args) {
    if (!touchCollectedManifestImpl) touchCollectedManifestImpl = createTouchCollectedManifest({ path: path, fs: fs, log: log, COLLECTED_MEME_PACK , MEME_ROOT: scope.MEME_ROOT, readJsonSafe: scope.readJsonSafe});
    return touchCollectedManifestImpl(...args);
  }

  // 增量更新索引：让刚收藏的图**立刻**能发出去（不用等全量重建那几十秒）。
  // 全量重建在后台 debounce 触发，用来纠正增量可能带进来的累计偏差。
  // 函数体已搬到 src/bridge-append-meme-to-index.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let appendMemeToIndexImpl = null;
  function appendMemeToIndex(...args) {
    if (!appendMemeToIndexImpl) appendMemeToIndexImpl = createAppendMemeToIndex({ log: log, crypto: crypto, fs: fs, loadMemeIndex: scope.loadMemeIndex, scheduleMemeIndexRebuild, COLLECTED_MEME_PACK, memeIndexCache: scope.memeIndexCache, memeIndexMtime: scope.memeIndexMtime , MEME_INDEX_FILE: scope.MEME_INDEX_FILE, getMemeIndexCache: () => scope.memeIndexCache, setMemeIndexCache: (v) => { scope.memeIndexCache = v; }, getMemeIndexMtime: () => scope.memeIndexMtime, setMemeIndexMtime: (v) => { scope.memeIndexMtime = v; } });
    return appendMemeToIndexImpl(...args);
  }

  // debounce 全量重建：连续收藏多张只跑一次，且不阻塞请求。
  // 函数体已搬到 src/bridge-schedule-meme-index-rebuild.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let scheduleMemeIndexRebuildImpl = null;
  function scheduleMemeIndexRebuild(...args) {
    if (!scheduleMemeIndexRebuildImpl) scheduleMemeIndexRebuildImpl = createScheduleMemeIndexRebuild({ path: path, execFile: execFile, fs: fs, log: log, setMemeIndexCache: (v) => { scope.memeIndexCache = v; }, setMemeIndexMtime: (v) => { scope.memeIndexMtime = v; }, ROOT: scope.ROOT, getMemeRebuildTimer: () => memeRebuildTimer, setMemeRebuildTimer: (v) => { memeRebuildTimer = v; } });
    return scheduleMemeIndexRebuildImpl(...args);
  }

  // 公共入库：拿到图片**字节**之后的全部处理（体积校验 → 去重 → 落盘 → 增量索引 → 计数）。
  // 两条入口共用：qq_save_meme（会话里出现的图）与 qq_fetch_meme（网上下载的图）。
  // 抽出来是为了让「安全校验」只有一份实现——两处各写一遍迟早会漏。
  // 函数体已搬到 src/bridge-meme-persist.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let persistMemeBufferImpl = null;
  async function persistMemeBuffer(...args) {
    if (!persistMemeBufferImpl) persistMemeBufferImpl = createPersistMemeBuffer({ memeExtForMime: memeExtForMime, mimeFromBuffer: mimeFromBuffer, log: log, readJsonSafe: scope.readJsonSafe, MEME_ROOT: scope.MEME_ROOT, ROOT: scope.ROOT, appendActivity: scope.appendActivity, memeCollectCfg: scope.memeCollectCfg, loadMemeIndex: scope.loadMemeIndex, memePublicView: scope.memePublicView, sanitizeMemeSlug, getMemeRootReal: scope.getMemeRootReal, appendMemeToIndex, touchCollectedManifest, scheduleMemeIndexRebuild, cfg: scope.cfg, MEME_COLLECT_STATE_FILE, COLLECTED_MEME_PACK });
    return persistMemeBufferImpl(...args);
  }
  scope.persistMemeBuffer = persistMemeBuffer;

  // ── 自己造表情包（2026-10-27）────────────────────────────────────────────
  //
  // 「创造」和「收藏」的区别就在这一步：收藏是把现成的图搬进库，造图是**按她的审美生成
  // 一张从来不存在的新图**，然后同样进库 —— 从此它和别的表情一样能反复发、能被检索。
  //
  // 三个关键设计：
  // 1. **风格从 taste.json 来**。她把喜欢的表情投票、写下自己的审美，造图时自动追加上去
  //    （buildMemeCreatePromptSuffix）。不带风格词的话 agnes 会画成精致插画，一眼就是 AI 图。
  // 2. **可以照着一张仿**（refMemeId）。这张库里的表情当参考图做 img2img，等于"学它的画法"，
  //    而不是空口描述——这是"学习他们的数据"里最直接的一环。
  // 3. **造出来默认就入库**。只画不发、画完随手丢掉的话，表情库永远不会长，审美也无从累积。


  // 函数体已搬到 src/bridge-save-meme-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.saveMemeV2Impl = null;
  // saveMemeV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 从网上取表情（qq_fetch_meme）────────────────────────────────────────
  // 补上 AI 联网的最后一环：web_search / web_fetch 只能拿到网页**文本**，
  // 拿不到图片字节，所以「搜到表情包网站也没法存」。这条通道收 URL → 下载 → 校验 → 入库。
  //
  // 图源现实（决定了实现形态）：
  // - 中文表情包站基本没有正规 API，都是静态页 + 防盗链，直链常藏在 data-original 里；
  // - Giphy/Tenor 有官方 API 但库以英文梗为主，中文语境匹配差；
  // - 所以做成「给图片直链就下图片；给网页就从页面里挑图」，
  //   让 AI 用现成的 web_search 找到页面后能一步落地，不必自己解析 HTML。
  //
  // 安全：URL 一律经 safeFetchBuffer / safeFetch（内含 DNS 校验、内网/本机拦截、
  // 重定向逐跳重校验、体积上限）；下载内容必须过 acceptImageBuffer 的魔数与像素校验，
  // 伪装成图片的非图片内容进不来。限频 + 每日上限防止被用成扫描器。
  scope.MEME_FETCH_PAGE_MAX_CHARS = 400000;
  scope.MEME_FETCH_MAX_PER_MIN = 6;
  scope.memeFetchTimes = [];

  // memeFetchCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 页面里挑图：og:image 最可信（通常就是主图），其次 img 标签。
  // src 常常是占位图，所以 data-original / data-src 要先于 src 看。
  scope.MEME_IMG_NOISE_RE = /(logo|favicon|sprite|placeholder|loading|spacer|blank|qrcode|avatar|emoji_sprite)/i;
  scope.MEME_IMG_EXT_RE = /\.(gif|png|jpe?g|webp)(\?|#|$)/i;
  // 函数体已搬到 src/bridge-extract-image-urls-from-html.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.extractImageUrlsFromHtmlImpl = null;
  // extractImageUrlsFromHtml 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 第 82 刀：函数体已搬到 src/bridge-meme-fetch.js。
  // 保留函数声明形态（更早的行可能把它当值传出去），工厂在首次调用时才装配。
  scope.fetchMemeV2Impl = null;
  // fetchMemeV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // saveStickerStoreSafe 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 从 SnowLuma OneBot 拉取 QQ 账号收藏表情（fetch_custom_face_detail），并合并进本地库。
  // ── 读接口的 HTTP 兜底：WS 挂了不等于网关挂了 ──────────────────────────────
  //
  // 为什么要有：`fetch_custom_face_detail` 原来只走 SnowLuma 的 WS action，于是
  // 「WS 正在重连」这段时间里表情库同步必然失败。日志实测 33 次同步里 16 次失败（≈48%），
  // 全是 `SnowLuma WebSocket closed before opening`；表现就是操作者说的
  // 「有时读群友的表情包会失败」——库里没有新收藏 ⇒ qq_get_sticker_image 直接报「找不到表情」。
  //
  // 而**同一个网关的 HTTP 口一直是可用的**（onebotSend 发消息、fetch_ptt_text 转写都直接用它）。
  // 读接口没有理由单点依赖 WS。这里只在 WS 失败时兜底，不改变正常路径的延迟。
  // 函数体已搬到 src/bridge-onebot-http-action.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.onebotHttpActionImpl = null;
  // onebotHttpAction 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // force=true 时忽略 TTL 强制刷新；失败时返回 null（调用方决定是否使用缓存）。
  // 函数体已搬到 src/bridge-sync-sticker-library.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.syncStickerLibraryImpl = null;
  // syncStickerLibrary 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 返回给 AI 的表情列表（带本地认知）。


  // 取单个表情的图片字节（多模态用）。
  // 函数体已搬到 src/bridge-get-sticker-image-data.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.getStickerImageDataImpl = null;
  // getStickerImageData 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 语音发送（把准备好的音频当 QQ 语音条发出） ──────────────────────────────
  //
  // 链路：本地音频文件 → SnowLuma 的 record 段 → 网关自带 SILK 编码 → QQ 语音条。
  // 网关侧事实（v1.14.9 源码确认）：record 段的 file 接受本地路径 / file:// / http(s):// / base64://，
  // 非 SILK 的音频由网关的 native ffmpeg addon 自动转成 NT SILK，所以这里不做预转码。
  //
  // 两条通道，闸门不同（与 /api/send/* 的既有分层一致）：
  //   - agent=true ：QQ 群里的 AI 调用。必须带有效 agent token，且只能发它自己那个会话。
  //   - agent=false：操作者（CLI / 控制台，凭 consoleToken）。跳过会话/模式闸门，
  //                  但仍强制白名单 + 语音限流 + 敏感词审计。
  // 语音发送时间戳（scopeKey → number[]）：与文本发送分开计数，语音额度独立。
  scope.voiceSendTimes = scope.APP_STATE.delivery.voiceSendTimes;

  // 文件发送时间戳（scopeKey → number[]）：与语音额度再分开一份。
  //
  // 为什么文件要单列额度：文件通道存在的**唯一理由**就是"绕开语音条的 SILK 编码"
  // （见 sendFileV2 的注释）。如果和语音共用计数器，发一个大文件就会挤掉语音条额度，
  // 反过来也一样 —— 两者是完全不同的用途，不该互相扣。
  scope.fileSendTimes = scope.APP_STATE.delivery.fileSendTimes;

  /**
   * 出站语音的内容审计：与文本一致，凡是「疑似敏感信息 / 含会话令牌」的**文件名**
   * 都不允许外发（语音的音频内容本身无法审计，但文件名同样会泄露路径与项目信息）。
   */
  // 函数体已搬到 src/bridge-assert-outbound-audit-ok.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.assertOutboundAuditOkImpl = null;

  return false;
}
