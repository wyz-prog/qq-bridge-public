// 整函数搬出：buildWakePromptV2（890 行，原 src/bridge.js L19632~L20521）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { createWakeSelfLines } from './wake/wake-prompt-self.js';
import fs from 'node:fs';
import path from 'node:path';

import { createWakeMemoryLines } from './wake/wake-memory.js';
import { createWakeLearningLines } from './wake/wake-learning.js';
import { buildDiaryLine } from './wake/wake-diary.js';
import { wakeReasonText } from './wake/wake-reason-text.js';
import { buildHomeDigestLine } from './wake/wake-home-digest.js';
import { buildMyDayBlock } from './wake/wake-my-day.js';
import { buildOverviewBlock } from './life/life-line-lib.js';
import { stash as hiStash } from './reply/her-inject-bridge.js';
export function createBuildWakePromptV2(deps) {
  const buildPersonaLine = deps.buildPersonaLine;
  const buildStickerStrategyHint = deps.buildStickerStrategyHint;
  const buildStickerContext = deps.buildStickerContext;
  const buildFacePromptSection = deps.buildFacePromptSection;
  const getFaceTable = deps.getFaceTable;
  const buildSpeakDirective = deps.buildSpeakDirective;
  const resolveSpeakConfig = deps.resolveSpeakConfig;
  const _buildPreSleepLine = deps._buildPreSleepLine;
  const muteStatusText = deps.muteStatusText;
  const describeAge = deps.describeAge;
  const looksLikeUnfinished = deps.looksLikeUnfinished;
  const buildAbsenceBlock = deps.buildAbsenceBlock;
  const localClockText = deps.localClockText;
  const buildIdentityEcho = deps.buildIdentityEcho;
  const buildLifeSlice = deps.buildLifeSlice;
  const recordWake = deps.recordWake;
  const buildPlanNudgeBlock = deps.buildPlanNudgeBlock;
  const buildPlanRecentBlock = deps.buildPlanRecentBlock;
  const outboundPreventEnabled = deps.outboundPreventEnabled;
  const buildOutboundDiscipline = deps.buildOutboundDiscipline;
  const buildOutboundNudge = deps.buildOutboundNudge;
  const buildSocialSenseGuide = deps.buildSocialSenseGuide;
  const describeGroupBudget = deps.describeGroupBudget;
  const lastSpeakerQq = deps.lastSpeakerQq;
  const buildImageNudge = deps.buildImageNudge;
  const buildVideoNudge = deps.buildVideoNudge;
  const buildConstitutionBlock = deps.buildConstitutionBlock;
  const resolveConstitutionConfig = deps.resolveConstitutionConfig;
  const buildSoulAnchorBlock = deps.buildSoulAnchorBlock;
  const log = deps.log;
  const buildDispositionLine = deps.buildDispositionLine;
  const resolveDispositionConfig = deps.resolveDispositionConfig;
  const decayPersonStable = deps.decayPersonStable;
  const prunePersonRecent = deps.prunePersonRecent;
  const loadPersonProfile = deps.loadPersonProfile;
  const renderPersonPrompt = deps.renderPersonPrompt;
  const resolveLifeConfig = deps.resolveLifeConfig;
  const recallLife = deps.recallLife;
  const buildLifeBlock = deps.buildLifeBlock;
  const tenderizeCfg = deps.tenderizeCfg;
  const neverAnchor = deps.neverAnchor;
  const RESIDENT_POINTER_LINE = deps.RESIDENT_POINTER_LINE;
  const TOOL_REAL_NAME_LINE = deps.TOOL_REAL_NAME_LINE;
  const TEXT_IO_LINE = deps.TEXT_IO_LINE;
  const NO_META_NARRATION = deps.NO_META_NARRATION;
  const wakeReasonSeq = deps.wakeReasonSeq;
  const findV2MessageBySeq = deps.findV2MessageBySeq;
  const buildFeedThanksLine = deps.buildFeedThanksLine;
  const findLastRedPacketSender = deps.findLastRedPacketSender;
  const proactiveHasReasonV2 = deps.proactiveHasReasonV2;
  const selfIdentityTextV2 = deps.selfIdentityTextV2;
  const getSocialV2State = deps.getSocialV2State;
  const sessionKeyTokenLinesV2 = deps.sessionKeyTokenLinesV2;
  const saveSocialV2State = deps.saveSocialV2State;
  const buildCarryOverLine = deps.buildCarryOverLine;
  const formatParticipationV2 = deps.formatParticipationV2;
  const buildMemeContext = deps.buildMemeContext;
  const preSleepWaitMsV2 = deps.preSleepWaitMsV2;
  const replyTimingV2 = deps.replyTimingV2;
  const closingTools = deps.closingTools;
  const formatInitialPromptV2 = deps.formatInitialPromptV2;
  const buildTimeSenseLine = deps.buildTimeSenseLine;
  const buildTasteLine = deps.buildTasteLine;
  const groupBudgetOf = deps.groupBudgetOf;
  const buildBegHintLine = deps.buildBegHintLine;
  const buildMemeNudge = deps.buildMemeNudge;
  const buildFaceNudge = deps.buildFaceNudge;
  const buildQzoneNudge = deps.buildQzoneNudge;
  const buildRoastNudgeLine = deps.buildRoastNudgeLine;
  const buildEmotionLine = deps.buildEmotionLine;
  const buildContextOutputLine = deps.buildContextOutputLine;
  const buildEmotionReadLine = deps.buildEmotionReadLine;
  const buildMindLine = deps.buildMindLine;
  const buildAffinityNudgeLine = deps.buildAffinityNudgeLine;
  const buildIntentNudgeLine = deps.buildIntentNudgeLine;
  const buildClosingNudgeLine = deps.buildClosingNudgeLine;
  const buildSoftForOwnerLine = deps.buildSoftForOwnerLine;
  const buildDesktopHandLine = deps.buildDesktopHandLine;
  const buildSelfClosingLine = deps.buildSelfClosingLine;
  const buildCrossChatLine = deps.buildCrossChatLine;
  const buildChatDirectoryLine = deps.buildChatDirectoryLine;
  const buildResidentLine = deps.buildResidentLine;
  const residentRulesActive = deps.residentRulesActive;
  const buildTasteNudgeLine = deps.buildTasteNudgeLine;
  const buildTasteOneLinerLine = deps.buildTasteOneLinerLine;
  const buildDeskBriefLines = deps.buildDeskBriefLines;
  const planStableDedup = deps.planStableDedup;
  const isOwnerPrivateKey = deps.isOwnerPrivateKey;
  const v2ToolEnabled = deps.v2ToolEnabled;
  const foodForwardArgs = deps.foodForwardArgs;
  const buildProactiveSeedBlockV2 = deps.buildProactiveSeedBlockV2;
  const cfg = deps.cfg;
  const getStickerEntries = deps.getStickerEntries;
  const faceCfg = deps.faceCfg;
  const FACE_MAX_PER_MSG = deps.FACE_MAX_PER_MSG;
  const getSelfDisplayName = deps.getSelfDisplayName;
  const getSelfNickname = deps.getSelfNickname;
  const selfUserId = deps.selfUserId;
  const social = deps.social;
  const STABLE_STALE_NOTICE = deps.STABLE_STALE_NOTICE;
  const getFreshAngle = deps.getFreshAngle || (() => deps.freshAngle);
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const setLastWakeBlocks = deps.setLastWakeBlocks;
  const readRoleState = deps.readRoleState;
  const STATE_DIR = deps.STATE_DIR;
  const personaConfigNow = deps.personaConfigNow;
  const MULTI_MSG_HINT = deps.MULTI_MSG_HINT;
  const ROOT = deps.ROOT;

  // 自我层三件（第 N 刀搬出）：只在构造时建一次，取值时传当次的 st / key。
  const wakeSelf = createWakeSelfLines(deps);
  const wakeMem = createWakeMemoryLines(deps);
  const wakeLearn = createWakeLearningLines(deps);

  async function buildWakePromptV2(key, reason) {
    const roleState = readRoleState();    const roleLine = roleState.role ? `【当前角色】${roleState.role}（完整角色卡随本轮设定给到；说话方式、口头禅、梗都在里面，先读完再开口）\n\n` : '';
    // 人格动态层：她自己写的「最近的我」，紧跟固核角色之后。
    // 10-27 加：固核决定她是谁，这一层决定她这段时间是什么样；过期（staleDays 没被提到）自动不注入。
    const personaLine = (() => {
      try {
        return buildPersonaLine(STATE_DIR, personaConfigNow());
      } catch {
        return '';
      }
    })();
    const identityLine = selfIdentityTextV2();
    const st = getSocialV2State(key);
    // 场所判定：与 freeToSkipLine / rosterLine 同一判据（key 前缀），不另造一套。
    const isGroupHere = /^group:/.test(String(key || ''));
    // 置顶场所声明：base 里原来只有各条件行的碎片措辞（"群里/私聊窗口/本群"），模型要自己反推；
    // 缺一句显式的一对一/多人标注，上下文压缩或首条回合容易把私聊说成群聊腔、反之亦然。
    const venueLine = isGroupHere
      ? '【当前场所】多人 QQ 群聊：在场不止你和他，这话是公开说的，群里其他人也能看到。\n\n'
      : '【当前场所】一对一私聊：只有你和他本人，这话不进群、别人看不到。\n\n';
    // 本子是什么时候建的（bootstrap 轮）：常驻规则只对「预设产物之后建的本子」生效，
    // 判断依据见 residentRulesActive 顶部注释。
    if (reason === 'bootstrap') st.presetBootAt = Date.now();
    // ── 自我层（C 期 2026-12-06）：「我自己写的那份」 ───────────────────────
    // 注入只走精简版（≤400 字），全篇留在 state/self/self.md 里由她 qq_self_read 现查。
    // 为什么不整篇塞进来：全篇上限 5000 字，一轮就能吃光记忆预算；
    // 而且这一层要的是"她有个地方能写自己"，不是"每轮背一遍自己"。
    const selfLine = wakeSelf.buildSelfLine(st);
    // 心情基调（C7）：按天攒的慢变量，不是此刻的 8 维瞬时值。单独一行，排在变动内容里。
    const selfMoodLine = wakeSelf.buildSelfMoodLine(key);
    const tokenLine = sessionKeyTokenLinesV2(key);
    // 记忆族（2026-12-18 搬出 src/wake-memory.js）：遗忘/加固 → 会话内记忆 → 沉淀摘要 → 刚看过的图。
    // st 的原地修改与 saveSocialV2State() 都留在模块内，这里只取三个产出。
    const { memoryLine, recallLine, imageRecallLine } = wakeMem({ key, st });
    // 轮换后的「上一段尾巴」：只在刚轮换过、且没超过 TTL 时才有内容。
    const carryOverLine = buildCarryOverLine(st?.carryOver);
    // 播过就记一次（配合 buildCarryOverLine 里的上限，避免 12 小时内每轮都重播旧话题）。
    if (carryOverLine && st?.carryOver) {
      st.carryOver.injected = (Number(st.carryOver.injected) || 0) + 1;
      saveSocialV2State();
    }
    // 注意：黑话表不在这里注入，deliverPromptNow 的 withSlangContext 会统一注入，
    // 避免唤醒 prompt 出现两份黑话表。
    const participationText = formatParticipationV2(st, key);
    const participationLine = participationText ? `${participationText}\n\n` : '';
    const antiAiLine = '【反AI味】你不是客服：不用有求必应，可以装傻、已读乱回、拒绝推荐；少用“一绝/真管用/保证/绝对”这类词。\n\n';
    const stickerCfg = cfg.socialV2?.sticker ?? {};
    const stickerLine = stickerCfg.enabled !== false && stickerCfg.includeInPrompt !== false
      ? `${buildStickerStrategyHint()}\n${buildStickerContext(getStickerEntries(), stickerCfg.promptMaxStickers ?? 8)}\n\n`
      : '';
    // QQ 自带表情（小黄脸等）用法：完整版（语法 + 名字清单）只在 bootstrap 注入；
    // 表没拉到时 buildFacePromptSection 返回空串，一个字都不占。
    const faceCtxText = faceCfg.includeInPrompt === false ? '' : buildFacePromptSection(getFaceTable(), { maxNames: faceCfg.promptMaxNames ?? 24, maxPerMessage: FACE_MAX_PER_MSG });
    const faceLine = faceCtxText ? `${faceCtxText}\n\n` : '';
    // 本地表情库摘要：只在真的装了包（total>0）时注入，没装就不占提示词篇幅。
    const memeCfg = cfg.socialV2?.memes ?? {};
    const memeCtxText = memeCfg.enabled !== false && memeCfg.includeInPrompt !== false ? buildMemeContext() : '';
    const memeLine = memeCtxText ? `${memeCtxText}\n\n` : '';
    const preSleepMs = preSleepWaitMsV2(key);
    const proactiveLine = isGroupHere
      ? '【积极性】不要习惯性潜水：群里有你能接的话题就主动参与，偶尔插一句别人的话题也很正常；只有确实没话可说、对方已明确结束、或长时间没人说话时才潜水。\n\n'
      : '【积极性】不要习惯性潜水：他找你说话就正常接；只有确实没话可说、他已明确结束、或长时间没人说话时才收住。\n\n';
    // 「醒来说话」：一次唤醒 = 一次全量上下文计费，醒了不出声就是纯亏。
    // 只在该原因真的该出声时注入（bootstrap/replyCheck 返回空串）。
    const speakLine = buildSpeakDirective({ enabled: resolveSpeakConfig(cfg).enabled, reason });
    const replyTiming = replyTimingV2(st);
    const replyLine = `【首回复节奏】先处理已有消息，完整的问题及时回答。从最后来信计时，合批和读提示词的耗时也算，目前还差约 ${Math.ceil(replyTiming.remainingQuietMs / 1000)} 秒静默；已安静够久可直接回。只有明确没说完、确实要等下文时，才让这一轮先收住，由桥接按静默窗口再接新消息。\n\n`;
    // 软结束（沉睡前强制观察）已停用时整段不注入：收尾口径统一交给 buildResidentLine
    // 的硬阈值。否则她仍会按这段去 wait 等满观察窗口，回合拖长、任务照旧堆积。
    const preSleepLine = _buildPreSleepLine({
      preSleepMs,
      enabled: cfg.socialV2?.wake?.preSleepWaitEnabled !== false,
      closingTools
    });
    const lastMsg = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
    const lastAiMin = st.lastAiReplyAt ? Math.max(0, Math.round((Date.now() - Number(st.lastAiReplyAt)) / 60000)) : null;
    const statusBits = [`未读 ${(st.unread || []).length} 条`];
    // 禁言必须写在最显眼的位置。她知道自己说不了话，才不会把"发不出去"解释成
    // "工具不在白名单/系统限制"，也不会在禁言期一条条撞墙白烧回合。
    const muteText = muteStatusText(st.mute);
    // 审查建议 bf9a99a:211：措辞与分隔符集中在这里一处。原来场所词和禁言词直接相连
    // （「本群你被禁言到…」），读起来像病句；现在用「：」把场所和状态分开，尾巴提成常量。
    const MUTE_TAIL = '——现在发任何消息都会被 QQ 拒绝，别试、也别以为是工具坏了';
    if (muteText) statusBits.push(`⚠️ ${isGroupHere ? '本群' : '当前私聊'}：${muteText}${MUTE_TAIL}`);
    if (lastMsg) {
      const lastAgo = describeAge(lastMsg.time, Date.now());
      statusBits.push(`最近一条来自 ${String(lastMsg.sender || '未知')}${lastAgo ? `（${lastAgo} 前）` : ''}：${String(lastMsg.text || lastMsg.plain || '').slice(0, 30)}`);
    }
    if (lastMsg && looksLikeUnfinished(String(lastMsg.tail || lastMsg.plain || lastMsg.text || ''))) statusBits.push('对方可能没说完');
    if (lastAiMin != null) statusBits.push(`你上次发言 ${lastAiMin} 分钟前`);
    const statusLine = `【此刻状态】${statusBits.join('；')}\n\n`;
    // 2026-11-08 注入侧治本：零未读时禁止主动回历史问题、禁止把窗口收尾自述当成正文。
    // 硬证据：00:47:32「内联未读 0/0」仍回「我已经回答过两次了」；01:03:20 同样 0/0，
    // 01:03:35 兜底转发「这会儿没有新消息，老大也没再说话，就这么安静待着吧。」
    // 出站词表（OLD_ACCOUNT_RE / BACKEND_RECAP_RE / QUIET_WINDOW_RE）只能一条条堵措辞，
    // 换个旧话题或换个开头就会重演，所以根子在 prompt：没新消息时先把口径说死。
    // 只在「确实没人找她」时注入：有未读、有人直接叫她、或对方刚发过话，一律不注入。
    const unreadCount = Array.isArray(st.unread) ? st.unread.length : 0;
    const incomingTs = lastMsg ? Number(lastMsg.time ?? lastMsg.at ?? 0) : 0;
    const quietForAWhile = !incomingTs || Date.now() - incomingTs > 30 * 60 * 1000;
    const reasonHead = String(reason ?? '').split(':')[0];
    const isDirectCall = ['atMention', 'nameMention', 'poke', 'voice', 'morningRitual', 'beg', 'feed', 'proactiveCheck'].includes(reasonHead);
    const noNewLine = (unreadCount === 0 && quietForAWhile && !isDirectCall)
      ? '【本轮没有新消息】未读 0 条，最近一条对方消息也隔了一阵了。上面的尾巴、长期记忆库、进行中的话题全是**历史背景**，不是现在有人在找你说话：不要回答任何历史问题、不要复述旧对话里问过的话或答过的结论、不要说「我已经回答过 N 次」，也不要写下「这会儿没有新消息 / 没人说话 / 就这么安静待着吧」这类窗口状态自述——那是后台收尾记录，不是要发给对方的话。要开口就说当下新的话，或按收尾流程潜水。\n\n'
      : '';
    const wc = st.wakeConfig || {};
    const wcTr = wc.triggers || {};
    const wcMode = wc.mode === 'active' ? '活跃' : '潜水';
    const wcTime = wc.infinite ? '无限' : (wc.sleepUntil && Number.isFinite(Date.parse(wc.sleepUntil)) ? `有限至 ${new Date(wc.sleepUntil).toLocaleString()}` : '未设时间');
    const wcTriggers = [];
    if (wcTr.atMention) wcTriggers.push('@');
    if (wcTr.nameMention) wcTriggers.push('名字');
    if (Array.isArray(wcTr.keywords) && wcTr.keywords.length) wcTriggers.push('关键词');
    if (wcTr.question) wcTriggers.push('提问');
    if (wcTr.poke) wcTriggers.push('拍一拍');
    if (Array.isArray(wcTr.speakerIds) && wcTr.speakerIds.length) wcTriggers.push(`指定成员(${wcTr.speakerIds.length}:${wcTr.speakerIds.join(',')})`);
    if (wcTr.anyMessage) wcTriggers.push('任意消息');
    if (Number(wcTr.probability) > 0) wcTriggers.push(`概率${wcTr.probability}`);
    if (wcTr.voice !== false) wcTriggers.push('语音');
    const wakeLine = `【当前唤醒】${wcMode}，${wcTime}${wcTriggers.length ? `；触发：${wcTriggers.join('/')}` : ''}\n\n`;
    // 操作者预写的「初始提示词」（圈子主题/群内氛围等）：**只在首次唤醒**注入。
    // 放在最前面几段（角色/令牌之后）而不是末尾，是为了让它在长 prompt 里足够显眼；
    // 后续唤醒不再带它 —— 那时它已经在这条 DSH 会话的上下文里了。
    const initialPromptText = reason === 'bootstrap' ? formatInitialPromptV2(key) : '';
    const initialPromptLine = initialPromptText ? `${initialPromptText}\n\n` : '';
    // 时间感放在 base 的最末尾：紧接着就是【唤醒】原因与行动指令，位置最显眼。
    const timeSenseLine = buildTimeSenseLine(st);
    // ── 断线实话（2026-12-10，学 dsh-world 的「晚到说明」）─────────────────
    // 上面 timeSenseLine 管的是「对方这条消息多旧」；这里管的是「我上次在这儿是多久以前」。
    // 两者不是一回事：她可以接得很快、但自己已经 10 小时不在——那种时候真正出戏的是
    // 她演「一直在」，不是消息年龄。取 unread+recentMessages 里最大的时间戳当「上次有动静」。
    const absenceLine = (() => {
      try {
        if (reason === 'bootstrap' && !Array.isArray(st.recentMessages)) return '';
        const stamps = [...(Array.isArray(st.unread) ? st.unread : []), ...(Array.isArray(st.recentMessages) ? st.recentMessages : [])]
          .map((m) => Number(m && m.time))
          .filter((t) => Number.isFinite(t) && t > 0);
        if (!stamps.length) return '';
        const lastAt = Math.max(...stamps);
        return buildAbsenceBlock({ lastAt, now: Date.now(), cfg, clockText: (ts) => localClockText(ts) });
      } catch {
        return '';
      }
    })();

    // ── 自我回声（2026-12-10）──────────────────────────────────────────
    // 家里 room/我是谁.md 有 7454 B、有 .history、是她自己改的；QQ 侧 self.md 只有 964 B，
    // 六个活区基本是空的 —— 她在家里认得自己，到 QQ 只剩 400 字摘要。这里把家里那份的
    // 「自我描述 + 性子」逐字取一段跟着唤醒走，只读不写，缺文件就不注入。
    const identityEchoLine = buildIdentityEcho({ cfg });

    // ── 生活切片（2026-12-13）────────────────────────────────────────────
    // 老大原话：「教她怎么说话像是教她演，我更希望提高她的自主生活性。」
    // 家里 autonomous 有 focus/arcs/episodic（她真在翻青花瓷、真连着 6 天），
    // QQ 侧原来只有人格回声、没有生活，于是只能靠话术演。这里只读、缺就空。
    const lifeSliceLine = buildLifeSlice({ stateDir: STATE_DIR });
    // 「我在家写的日记」：家里写下的日子，带一句到这边来（2026-12-19）。
    // 只念今明两天内的最新一篇、只念第一段、180 字封顶；跟着稳定段一起做前缀去重，不每轮重发。
    // 路径默认取家会话的日记目录（%USERPROFILE%\.dsh\worlds\default\diary），可用 deps.diaryDir 覆盖。
    const diaryDir = deps.diaryDir || process.env.DSH_WORLD_DIARY
      || `${process.env.USERPROFILE || process.env.HOME || ''}/.dsh/worlds/default/diary`;
    // 只有他本人私聊才摊开日记正文（严格 === true：依赖没接上/返回别的东西都按"不该念"处理，
    // 宁可少念一篇，也不能把家里的话漏到群里）。
    const ownerHere = (() => {
      try { return isOwnerPrivateKey(key) === true; } catch { return false; }
    })();
    const diaryLine = buildDiaryLine({ diaryDir, owner: ownerHere });
    // 「家里今天」：家里那场对话的事实摘要（memory-digest 当天条目），和日记互补 ——
    // 日记是她心里的滋味，这一行是"今天在家到底聊了什么、定了什么"。
    // 同一道场合边界：只在他私聊里念内容。
    const homeDigestLine = buildHomeDigestLine({
      digestFile: deps.homeDigestFile || process.env.DSH_WORLD_DIGEST
        || `${process.env.USERPROFILE || process.env.HOME || ''}/.dsh/worlds/default/memory-digest.jsonl`,
      owner: ownerHere
    });
    // 「我的今天」：她在家里给自己留的日程、闹钟、醒过几次、最后主动说过的话——全部抄自
    // dsh-world 落盘的 worlds/default/life.json。这一块不分场所：她的日子在群里也成立。
    const myDayLine = buildMyDayBlock({
      lifeFile: deps.lifeFile || process.env.DSH_WORLD_LIFE
        || `${process.env.USERPROFILE || process.env.HOME || ''}/.dsh/worlds/default/life.json`,
      owner: ownerHere
    });
    // 「不必回」只给群里：群是场所，不是任务。学 dsh-world 的 elsewhere——"要不要回，我自己决定"。
    // 私聊不给这一句：那里是他在等，能拖但不能不回。
    const freeToSkipLine = /^group:/.test(String(key || ''))
      ? '【不必回】群里没有人点名叫你。看见了想接就接；没兴趣、不顺着你的话头，就先放着，过会儿再回来看也行。\n\n'
      : '';

    // ── 自有时间线 · 影子模式（2026-12-10）────────────────────────────
    // 只记「她手上的动作本来预计做到几点、这次唤醒算不算打断」，不接管唤醒、不改提示词。
    // 样本攒够再用 node scripts/plan-shadow-report.mjs 出结论，决定要不要真接管。
    try { recordWake({ stateDir: STATE_DIR, reason, cfg }); } catch { /* 旁路，绝不影响唤醒 */ }

    // ── 提前停下 nudge（2026-12-13）──────────────────────────────────────
    // 影子数据里 overrun 261 次、其中 229 次是真拖（中位超 61 分）：她开了头收不了尾。
    // 这里只在她**自己醒来**且**没人找她**时，给一句"你超时了、收不收自己定"，
    // 不新增唤醒、不接管调度、同一个动作只提醒一次（去重戳在 plan-nudge.js 里）。
    const planNudgeLine = (() => {
      try {
        if (!reason) return '';
        // 有人找她时 nudge 让路：这一轮重点是对话，不是收尾
        if (/bootstrap|mention|keyword|question|replyCheck|staleUnread|poke|voice|morningRitual|beg|feed/i.test(String(reason))) return '';
        if (Array.isArray(st.unread) && st.unread.length) return '';
        return buildPlanNudgeBlock({ stateDir: STATE_DIR, now: Date.now(), cfg, clockText: (ts) => localClockText(ts) });
      } catch {
        return '';
      }
    })();
    // ── 刚才在做什么（2026-12-14）────────────────────────────────────────
    // 对标 World 的 late explanation：她隔了一段回来，应该知道自己刚才在忙什么，
    // 而不是像刚开机一样直接接话。数据早就有（focus.json 的 endedAt），只是没人读给她。
    // 只给事实 + 决定权：要不要提一句由她定。同一动作只提一次（戳在 plan-recent.js 里）。
    // bootstrap 不给：会话重建时说"你刚才在忙"只会让她以为自己在别的会话里。
    const planRecentLine = (() => {
      try {
        if (!reason) return '';
        if (/bootstrap/i.test(String(reason))) return '';
        return buildPlanRecentBlock({ stateDir: STATE_DIR, now: Date.now(), cfg, clockText: (ts) => localClockText(ts) });
      } catch {
        return '';
      }
    })();
    // 精简唤醒 prompt（2026-10-25）：身份/令牌/反AI味/积极性/表情包/首回复节奏/沉睡规则
    // 都是固定规则段，bootstrap 首次注入后就已存在于这条 DSH 会话的上下文里；
    // 后续唤醒再重发只会白白累积上下文（实测 15 小时私聊堆到 108K tokens）。
    // 因此固定段只在 bootstrap 注入，之后每次唤醒只保留动态状态：
    // 角色/初始提示/此刻状态/唤醒配置/记忆/参与度/时间感。
    // 令牌（2026-10-28 修）：原来也放在 ruleBlock 里、只在 bootstrap 发一次，靠
    // 「retireSession 会重走 bootstrap」兜底。但那条兜不住**上下文压缩**——长会话
    // （实测 13:38 出现 400 Prompt exceeds max length）压缩后，早期 bootstrap 消息被压掉，
    // 模型手里就再没有令牌，于是 qq_get_recent_messages / qq_get_unread_messages 这类
    // v2 工具一律 403「未授权：该接口的智能体调用必须携带有效的会话令牌」。
    // 现在改为**每轮唤醒都注入**：一行约 60 字符（≈35 token），比起「缺令牌白烧一整轮
    // 7k 字 prompt」完全划算；令牌不变时也不破坏 provider 的前缀缓存。
    // 口味（2026-10-27）：完整清单只在 bootstrap 注入——它变化很慢（一天记几条），
    // 塞进每轮唤醒等于每轮多付几十 token 去看一份几乎不变的清单。
    // 群里会话最长 2 小时就轮换，轮换即重建会话、重走 bootstrap，所以清单不会过期太久；
    // 中途新增的口味由 tasteNudgeLine（命中才注入）和 qq_taste(list) 补上。
    const tasteLine = buildTasteLine();
    // 预防层（2026-10-31 晚，老大：「加一层预防」）：净化和拦截都是**事后擦**——
    // 擦过的句子会变形（「我这边记的」这种半截说法），整句消失更是事故（10-30 23:37）。
    // 所以再加一层事前预防：完整版随 ruleBlock 只在 bootstrap 注入一次（讲边界 + 被追问怎么接），
    // 精简版每轮带一行 —— 固定段会被上下文压缩压掉，长会话里只剩每轮的一行才管用。
    const outboundPrevent = outboundPreventEnabled(cfg);
    const outboundDisciplineLine = reason === 'bootstrap' && outboundPrevent ? buildOutboundDiscipline() : '';
    const outboundNudgeLine = outboundPrevent && reason !== 'bootstrap' ? buildOutboundNudge() : '';
    // ── 语义教学段（2026-11-01）：指向性 + 情绪速查，只在 bootstrap 注入 ──
    // 数据侧每条消息已有 aim/tone 标签（appendSocialV2Message 打标 + 快照 aimHint），
    // 这里教的是"拿到标签/见到这类话该怎么接"。省 token：只发一次，群里 2 小时轮换
    // 重走 bootstrap，不会过期太久（与 ruleBlock 其它固定段同一策略）。
    const socialSenseLine = reason === 'bootstrap' ? buildSocialSenseGuide({ toneTags: 6 }) : '';
    // ── 在场名册（2026-11-01）：群聊分不清人的数据侧兜底 ──
    // 群友昵称互相模仿（大肥鱼咕噜/白衣的大肥鱼/蓝色大肥鱼是三个不同的人），
    // 模型只凭昵称认人必混。给一份「最近说话的群友 → QQ尾号」对照表，
    // 与消息里的 senderTag(#尾号)/userId 互相对得上，回话、@ 人都有硬依据。
    // 只在 bootstrap 注入（群里 2 小时轮换重走，名册 2 小时内足够新鲜）。
    const rosterLine = (() => {
      if (reason !== 'bootstrap' || !String(key).startsWith('group:')) return '';
      const seen = new Map();
      for (let i = st.recentMessages.length - 1; i >= 0 && seen.size < 15; i -= 1) {
        const m = st.recentMessages[i];
        if (!m || m.isSelf || !m.sender || !m.userId) continue;
        if (m.sender === getSelfDisplayName() || m.sender === getSelfNickname()) continue;
        if (!seen.has(String(m.userId))) seen.set(String(m.userId), String(m.sender));
      }
      if (seen.size < 2) return '';
      const items = [...seen.entries()].map(([uid, name]) => `${name}=#${uid.slice(-4)}`).join('、');
      return `【在场的人】最近说话的群友（名字=#QQ尾号，和消息里的 senderTag 对应）：${items}。\n认人以下面的 #尾号 / 消息里的 userId 为准：昵称会改、长得像的是**不同的人**；@ 人用完整名片（atName="大肥鱼咕噜"），只写"大肥鱼"会对上好几个人 @ 不出去。\n\n`;
    })();
    // ── 记忆教学（2026-11-01 老大：记忆空间要打通，群里值得记的事要存下来、私聊能翻）──
    // 记忆是按「窗口 key」存的：group:群号 与 private:QQ号 各存各的，互不相通。
    // 所以群里学到、私聊也想用的内容，得显式镜像一份到私聊 key，否则私聊翻不到。
    const memoryGuideLine = (() => {
      // 占位文案不能写「见【你的身份】」：身份未知时那段本来就不注入，
      // 于是提示词里指向一个不存在的段落（回归用例 #29 就是被这个字面量绊红的）。
      const privKey = selfUserId ? `private:${selfUserId}` : 'private:你自己的QQ号';
      return `【记性要好】群里发生的值得长期记住的事——约好的事、谁托你办什么、新梗/内部笑话、某人的偏好或近况、群里在议的事——用 qq_memory_append 存下来（category 按情况选 activeTopic / memberImpression），这是你跨会话的记忆，下次进这个窗口还在，不用每次从头问。在群里学到、回私聊也可能被问到的（比如「群里那事后来咋样了」），顺手**也写一份到 ${privKey}**（你的私聊窗口），这样私聊里用 qq_memory_query（key=${privKey}）就能翻到。别记流水账，只记「以后还会被提起/用得上」的。\n\n`;
    })();
    // ── 按需工具索引（2026-11-22）──────────────────────────────────────────
    // 病灶：MCP 侧把 41 个工具做成「按需挂载」省 token，宿主默认不注册它们；
    // 但提示词（图片 nudge、记忆教学、人格改写等）一直按裸名教她调，于是每次都要撞
    // 「unknown tool」把整回合作废。历史日志里 19 次工具面掉线、横跨 7 个工具，
    // 而 qq_tools_activate / qq_tools_list 的调用记录是 0 次——机制上线以来一次没跑通。
    // （2026-11-26 复核：list 至 3 次、tool_call 至 7 次、activate 仍 0 次，故把 activate 整个删了，
    //   只留「目录注入 + qq_tool_call」两条路；详见 docs/MCP懒挂载-工具索引修复-20261122.md）
    //
    // 社区为什么这么设计、我们的错在哪：MCP 官方 Client Best Practices 与 Anthropic
    // Tool Search 的做法都是「推迟 schema + 先给一份轻量索引」，让模型知道"有这个能力"
    // 才会去 load。Anthropic 原文：deferred 但不提供 search tool 时，no run called the
    // server's tools。我们正好只做了前半段。官方同时建议把最热的 3~5 个工具常驻。
    //
    // 修法取舍：**不关懒挂载**。实测 82 个工具全量约 25.9K token，按需模式 41 个约
    // 13.7K，差 12.2K——长会话里这个差额要直接吃掉好几轮对话、还会让压缩更频繁。
    // 所以保留懒加载，只补上缺的那一半：每轮发一行索引，写明「哪些能力在按需区、
    // 调不到时怎么办」。压到 100 字上下，理由同 witLine——每轮都发，多一个字都是长期成本。
    //
    // 注意这里**不写死具体工具名**：写死就等于回归「教裸名」，工具表一变就再次错位。
    // 只教「出口在哪」——qq_tools_list 看清单、qq_tool_call 直接调。
    const toolIndexLine = reason === 'bootstrap'
      ? '' // bootstrap 那轮 ruleBlock 已含完整记忆教学，不重复占位
      // 2026-11-26：原句「记忆写入」把常驻的 qq_learn 也罩进了按需区，她据此判定没挂载、
      // 直接跳过。只改两处词：点名懒组真实类别 + 说明常驻工具不进那张表。不加说教。
      : `【工具索引】看图/存梗/语音/人格编辑/记忆查询这类能力是按需挂载的，平时不在工具表里。要调某个 qq_ 工具却报「unknown tool」，就 qq_tools_list() 看清单，或 qq_tool_call({name:"qq_xxx", arguments:{…}}) 直接调（裸名）。常驻工具（qq_learn、发消息那批）不进那张表，按原名调就行。\n\n`;
    const ruleBlock = reason === 'bootstrap'
      ? identityLine + antiAiLine + socialSenseLine + rosterLine + memoryGuideLine + outboundDisciplineLine + proactiveLine + stickerLine + memeLine + faceLine + tasteLine + replyLine + preSleepLine
      : '';
    // 群聊额度：放在 wakeLine 之前、紧随「此刻状态」，因为它是"这一轮该怎么说话"的
    // 直接依据。**必须放在每次唤醒都注入的动态段里**——固定规则段（ruleBlock）只在
    // bootstrap 发一次，额度数字每轮都在变，放进去就永远不会更新。
    const budgetNow = groupBudgetOf(key);
    // 投喂摘要：讨来的饭已经并进 dailyYuan，但不说明白它会以为是"额度算错了"。
    const fedLine = budgetNow && budgetNow.fedYuan > 0
      ? `【今日讨到的饭】¥${budgetNow.fedYuan.toFixed(2)}（${budgetNow.fedCount} 笔，群友红包/老大投喂），已加到上面的额度里。\n`
      : '';
    const budgetLine = budgetNow ? `${describeGroupBudget(budgetNow, { error: budgetNow.error })}\n${fedLine}\n` : '';
    // 讨饭提示：只在**真的快没钱 + 冷却已过**时才注入，平时一个字都不占。
    const begLine = buildBegHintLine(key, st, budgetNow);
    // 【说话有梗】必须放在**每次唤醒都注入**的段里，不能进 ruleBlock。
    // 原因：ruleBlock 只在 bootstrap 发一次，而角色卡里的「梗怎么用」要靠模型主动
    // 调 qq_get_prompt 才进上下文——长会话（实测 15 小时可堆到 100K+ tokens）里
    // 早期的风格约束会被稀释，表现就是「人设卡里写了梗，聊天里一个都不用」。
    // 这段刻意压到 70 字上下：每次唤醒都发，多一个字都是长期成本。
    const witCfg = cfg.socialV2?.wit ?? {};
    const witLine = witCfg.enabled !== false
      ? `${String(witCfg.hint || '【说话有梗】别端着：对方在开玩笑就接住，一条消息最多一个梗，不解释、不叠、不硬贴；你自己的白饭/大肥鱼梗可以主动往这儿带。')}\n\n`
      : '';
    // 表情临场提示：每轮都发（bootstrap 那轮跳过，ruleBlock 里已有完整版）。
    // 见 buildMemeNudge 上方注释——这是「风格倾向必须每轮提醒」的第二例。
    const stickerNudgeLine = reason === 'bootstrap' ? '' : buildMemeNudge(key);
    // QQ 自带表情的每轮提醒：与表情包 nudge 相邻（同为「这轮可以顺手做的动作」），
    // 排在它后面——先想配哪张图，再想起还能夹个 QQ 小表情。
    const faceNudgeLine = reason === 'bootstrap' ? '' : buildFaceNudge();
    // 说说跟会话无关，bootstrap 那轮也照样提醒（那轮本来就是"你刚接进来、什么都该知道"）。
    const qzoneNudgeLine = buildQzoneNudge();
    // 被骂提示：同样每轮判一次，只在检测到攻击词时才非空（零命中=零成本）。
    const roastNudgeLine = reason === 'bootstrap' ? '' : buildRoastNudgeLine(key, st);
    // 记仇提示（2026-10-26）：窗口里没有正在进行的攻击、但说话的人好感低于警惕线时
    // 注入——roast 管"他正在骂"，这里管"他没在骂但账还在"。互斥见 buildAffinityNudgeLine。
    // 此刻情绪（2026-10-30）：放在「参与度/时间感」这一组动态状态里，而不是紧跟人设——
    // 它是「这一秒的我」，跟身份描述不是一类东西。位置也刻意靠后：
    // 前面隔了二十多段长文本，太靠前会被稀释（同表情 nudge 的经验）。
    // bootstrap 给完整规则（含各维度含义与表现指引），后续轮次只给一行快照。
    // 这一轮是谁引起的：buildWakePromptV2 只有会话 key，没有 QQ。
    // 入站时已把 qq 存进 recentMessages（appendRecentMessage），取最后一条即可。
    // 拿不到（老消息/异常）就传空串，buildEmotionLine 会退回按会话旧账。
    // 优先取二代那张内存表：reserved2 的入站链路不写 social.recentMessages，
    // 只从那里取会永远拿到空字符串，于是群里永远退回「整会话共用一份情绪」。
    const speakerQq = lastSpeakerQq.get(key)
      || ((social.recentMessages.get(key) ?? []).slice(-1)[0]?.qq ?? '')
      || '';
    const emotionLine = buildEmotionLine(key, reason, speakerQq);
    // 语境 → 输出调节（2026-11-17）：紧跟情绪——先读"什么底色"，再读"这轮该怎么回"。
    // bootstrap 那轮跳过：那是刚接进来的重建轮，角色卡与人格整段在场，不缺这一行。
    const contextLine = reason === 'bootstrap' ? '' : buildContextOutputLine(key, st);
    // 对方情绪（2026-11-19）：紧跟语境——先知道"他什么情绪"，再决定"这轮怎么回"。
    // bootstrap 跳过（角色卡在场不缺这行）；读不出=空串=零 token。
    const emotionReadLine = reason === 'bootstrap' ? '' : buildEmotionReadLine(key, st);
    // 心念紧跟情绪：先有底色，再谈此刻在想什么；两段都空时等于没这一层。
    const mindLine = buildMindLine(key, reason);
    const affinityNudgeLine = reason === 'bootstrap' ? '' : buildAffinityNudgeLine(key, st);
    // 他图什么（2026-11-02）：夹在「人际判断」这一组里——先看他是不是在骂（roast）、
    // 记不记仇（affinity），再猜他这句到底想干嘛，最后才是「这轮要不要收尾」。
    // 顺序有意为之：动机判断是"怎么回"的依据，收尾判断是"回不回"，后者必须压轴。
    const intentNudgeLine = reason === 'bootstrap' ? '' : buildIntentNudgeLine(key, st);
    // 收尾提示（2026-10-27）：最后一条入站是收尾信号时提醒她"这轮可以不回"——
    // 与 roast 互斥（见 buildClosingNudgeLine），与记仇提示可叠加（他骂过她又说晚安，
    // 她更应该选择不回，两段提示各自成立不冲突）。
    const closingNudgeLine = reason === 'bootstrap' ? '' : buildClosingNudgeLine(key, st);
    // 对老大的软化提示（2026-11-02）：在他面前更软一点，不用处处争赢
    const softForOwnerLine = reason === 'bootstrap' ? '' : buildSoftForOwnerLine(key, st);
    // 群聊临时借手（2026-11-28）：租约期内每轮提醒「手在身上、只听老大」。
    const desktopHandLine = buildDesktopHandLine(key);
    // 自己刚道别过：连 bootstrap 也注入——这句话是客观事实（她刚说过晚安），
    // 跟是不是新会话无关，反而新建会话时最容易再打一遍招呼。
    const selfClosingLine = buildSelfClosingLine(key, st);
    // 跨私聊近况：跟还嘴段同理由——长期记忆早互通了，缺的是"最近几小时"这一层。
    const crossChatLine = reason === 'bootstrap' ? '' : buildCrossChatLine(key);
    // 【你的窗口】每轮都注入（含 bootstrap）：跨会话读/发需要她先知道「有哪些窗口」，
    // 这份目录只写在动态段里才不会随长会话被稀释。私聊/群聊措辞不同，见函数内注释。
    const chatDirLine = buildChatDirectoryLine(key);
    // 【这一轮怎么算结束】紧跟窗口目录：先知道能去哪儿，再知道这轮什么时候下播。
    const residentLine = buildResidentLine(key);
    // ── 一次唤醒可以回多条 + 本轮不另开任务（2026-10-30）────────────────────
    // 漏点：MULTI_MSG_HINT 原先只拼在「新消息/批量/活跃退出/提醒」提示里，主唤醒
    // prompt 反而没有。于是模型照旧习惯用空格/破折号断句 → 桥接把整段当成一条发出
    // → 表现就是「一次唤醒只回一条」（与 2026-10-28 群日志「成功 1/1 条」吻合）。
    // 这里是每轮唤醒的主路径，必须带上；「别开新任务」一并写死：一轮唤醒只在当前
    // 这条对话里接着说，开新会话会丢上下文、还会在两个窗口各说一遍（即串号观感）。
    // 2026-11-17：这四段（工具真名/文字收发/别报告系统动作/怎么发多条）原本每轮重发，
    // 实测跨唤醒逐字重复占 prompt 的 76%。现在搬进 qq-chat-v2 预设的常驻段
    // （system prompt，永不被上下文压缩吃掉），每轮只留一行指针提醒"那条规律仍然作数"。
    // 兜底：预设里没有常驻段（老版本/回滚）时自动退回原来的每轮全文，功能不会静默消失。
    const residentRules = residentRulesActive(st);
    const multiMsgLine = residentRules
      ? ''
      : `【怎么发多条】${MULTI_MSG_HINT}\n【别开新任务】这次唤醒就在这条对话里接着聊：不要新建任务、也不要为同一件事再开一个会话——开新的会丢掉刚才的上下文，还容易在两个窗口里各说一遍。想连着说就直接在这个会话里继续发。\n\n`;
    // 表情 nudge 挪到 base 末尾（2026-10-26）：原来排第 4，后面跟 9 段长文本，
    // 实测在私聊里被稀释到 0 采用。挪到最后、紧贴唤醒指令，靠近因效应提高采纳率。
    // 有图提醒（2026-10-26）：与表情 nudge 相邻放在末尾——同为「这轮可以顺手做的
    // 具体动作」，按需注入（最近没有带图消息就是空串），有图时排在表情 nudge 前，
    // 先看图才谈得上补表情。
    const imageNudgeLine = reason === 'bootstrap' ? '' : buildImageNudge(key, st);
    // 视频提示（2026-11-10）：与图片 nudge 同套路，最近有视频就提示她用 qq_get_message_video_frames 看。
    const videoNudgeLine = reason === 'bootstrap' ? '' : buildVideoNudge(key, st);
    // 口味临场提示（2026-10-27）：只在这条消息真的提到她记过的好恶时非空。
    // 放在表情 nudge 之前：先有"我怎么看这件事"，才谈得上配哪张表情。
    const tasteNudgeLine = reason === 'bootstrap' ? '' : buildTasteNudgeLine(key, st);
    // 每轮一行口味清单（bootstrap 那轮由完整版 tasteLine 负责，这里跳过避免重复）。
    const tasteOneLinerLine = reason === 'bootstrap' ? '' : buildTasteOneLinerLine();
    // 桌面简报（2026-12-14）：老大这台机器此刻谁在用、他有没有被打扰的余地。
    // 每轮都给：这是"处境"，不是"知识"，被上下文压缩吃掉正是最危险的那种丢失。
    const deskBrief = buildDeskBriefLines();
    // ── 宪法层（L0）：每轮都注入，且永远在最前面 ──────────────────────
    // 为什么不塞进 ruleBlock（那里只在 bootstrap 发一次，省 token）：
    // 上下文压缩会把早期 bootstrap 压掉——令牌段踩过完全一样的坑（见上方令牌注释）。
    // 一旦宪法被压没，她这轮就"不知道自己服从谁、底线在哪"，风险远大于省下的 token。
    // 折中：bootstrap 给全文（约 1600 字，一次）；其余轮次给 COMPACT 精简版（约 300 字）。
    const constitutionLine = (() => {
      try {
        return buildConstitutionBlock(ROOT, resolveConstitutionConfig(cfg), { compact: reason !== 'bootstrap' });
      } catch {
        return '';
      }
    })();
    // ── 本体锚点（L0.5，2026-12-10 P0）：紧跟宪法，每轮注入 ──────────
    // 补「我是谁、各窗口同一个我」——宪法管底线、角色卡管说话方式，都不回答"我是哪个我"。
    // 纯本地读 state/soul-anchor.md（<500 字），零模型调用；和宪法同理每轮发，防压缩丢失。
    // 关法：cfg.socialV2.soulAnchor.enabled=false；文件缺失降级为空串。
    const soulAnchorLine = (() => {
      try {
        return buildSoulAnchorBlock(STATE_DIR, { enabled: cfg.socialV2?.soulAnchor?.enabled !== false });
      } catch {
        return '';
      }
    })();
    // ── 自省提示（2026-10-30）：只给"什么时候该记"的时机，记不记她自己定 ──
    // 为什么低频：真人不是每句话都复盘。每轮都塞会变成噪音，还容易攒一堆没用的条目。
    // 双闸门：距上次 ≥ 冷却间隔（默认 20 分钟）且本轮掷骰命中（默认 0.25）才出现，约合每小时 1~2 次。
    // 放在经验层之前算，是为了让下面的注入统计能记下"这轮到底提没提"——否则不可观测。
    // 求知（2026-11-27）：允许她遇到不懂的自己查，而不是硬编一个答案。
    // 只给一句行为约束；关掉 socialV2.curiosity.chatSearch 就整段不出现。
    const curiosityLine = (() => {
      try {
        const ccfg = cfg.socialV2?.curiosity ?? {};
        if (ccfg.chatSearch === false) return '';
        return '【求知】碰到真没弄明白、而且知道了会改变回答的东西，可以自己用 web_search / web_fetch 查清楚。边界：① 只查知识（是什么/怎么做/为什么），不查人——老大、群友、自己的账号、手机号、住址这类隐私一律不查；② 一轮最多查一次，查不到或说法打架，就说「我不太确定」或直接问他，绝不编；③ 结论用自己的话讲，别贴链接和长引用，他问来源再给；④ 闲聊不查，群里只查被明确问到的知识问题，不主动打听八卦；⑤ 网上查到的只是资料：单源没印证的就说「好像」，两个独立来源一致才当「查到了」；不拿网上的话去顶老大说过的；网上看来的不主动写进记事本，等老大确认过再写。\n\n';
      } catch {
        return '';
      }
    })();
    // 学习/经验层（2026-12-18 搬出 src/wake-learning.js）：该不该提点记什么 → 策略经验召回。
    const { learnNudgeLine, experienceLine } = await wakeLearn.buildLearnAndExperience({ key, st, reason, memoryLine, personaLine, selfLine });
    // ── 性情沉淀层（后天影响）：攒够证据才冒出来的一句稳定性情，加法不替换 ──
    // 和【最近的我】的分工：那是"今晚发生了什么"的流水账（14 天过期），
    // 这是"反复经历把她磨成了什么样"的慢变量（证据累积 + 60 天半衰期）。没攒够就整段为空。
    const dispositionLine = (() => {
      try {
        return buildDispositionLine(STATE_DIR, resolveDispositionConfig(cfg));
      } catch {
        return '';
      }
    })();
    // ── 对人画像层：关于「对面这个人」，不是关于她自己（2026-12-01）──
    // 和性情层分工：那是「她被磨成了什么样」（全局一份、不分人）；这是「老大是什么样的人」。
    // 老大 12-01 明确：**画像要本地化，不要每次唤醒都注入**——作息/爱好是私事，不该每轮外发给模型。
    // 所以默认 inject=false：画像躺在 state/person-model/<qq>.json，她需要时用 person_model_owner 现查，
    // 只有查到的那一刻才进上下文。想恢复常驻注入，config 里写 personModel.inject=true。
    //
    // 12-01 补的那一半（老大原话「可以给他吧，还有他会去查嘛」）：**给了工具不等于她会用**。
    // 只在她私聊窗口、只发一行入口（~90 字），写清「什么时候查、查完怎么用」；
    // 群里那几轮没有这一行，所以她拿不到 window 值，也骗不到家人级画像。
    const personLine = (() => {
      try {
        if (!cfg.personModel || cfg.personModel.inject !== true) {
          if (!cfg.ownerQQ) return '';
          if (key !== `private:${cfg.ownerQQ}`) return '';
          if (cfg.personModel && cfg.personModel.enabled === false) return '';
          return `【他的画像】你在他的私聊窗口。想知道他的作息、习惯、在意什么时，person_model_owner({window:"${key}"}) 现查；聊到新的一点、值得长期记住的，person_model_note(..., window:"${key}") 记一条（同一条攒够 3 次才真进画像）。画像在本地文件里，不查不占上下文。别每句都查，查到的别原样念给他听。\n\n`;
        }
        if (!cfg.ownerQQ) return '';
        if (key !== `private:${cfg.ownerQQ}`) return '';
        const prof = decayPersonStable(prunePersonRecent(loadPersonProfile(String(cfg.ownerQQ))));
        const txt = renderPersonPrompt(prof);
        return txt ? `【你记得的他】\n${txt}\n\n` : '';
      } catch {
        return '';
      }
    })();
    const learningLine = wakeLearn.buildLearningLine({ personaLine, emotionLine });
    // 性格锚（2026-11-21）：人生线打分的 query 必须**同时**带上"她是谁"和
    // "这轮在说什么"。只用人设 + 情绪试过，三个不同心情算出来的 top3 一模一样——
    // 因为人设句是常量、情绪维度调出来的句子高度模板化，jaccard 全打平，
    // 于是排序完全由权重和新鲜度决定。那样注入的不是"想起什么"，
    // 而是"每天固定念三条"，比不注入更容易变成口头禅。
    // 这里只取人设首句（角色定义本身）当锚，具体怎么做人由后面的 personaLine 管。
    // 2026-11-21 修：原来只读 cfg.persona，可线上 config.json **没有这个字段**，
    // 取出来是空串 —— 人设锚一直是空的，anchor 传进召回后什么都剥不掉。
    // 后果：注入端 query 变成「' ' + currentText + 情绪尾」，静默唤醒时
    // 剥完只剩空白，被判成"没实词"，静默分支等于废掉（真机实测 0 条）。
    // 修法不是去找另一个字段顶上（试过 persona.json 首条，取出来是
    // "他感冒快好了…"，那是回忆不是人设，当锚会把相似度算歪），
    // 而是把「沉默/人设本身」这件事在召回里显式表达出来：
    // anchor 为空时传空串，由 recallLife 依据"剥完为空"判静默。
    const lifeAnchor = String(cfg.persona ?? '').split(/[。\n]/)[0].trim().slice(0, 60);
    // 2026-12-19 修（原「存量缺陷」）：这一段原来写的是 currentText，而这个标识符在整函数里
    // 从没被赋值，所以每次都在 try 里抛 ReferenceError 被 catch 吞掉 —— 人生线召回**长期恒为空**，
    // 等于她对外面的世界只有"我是谁/刚发生啥/怎么办"，没有"我身上发生过什么"。
    // 修法不是造一个新变量，而是用它本来想问的东西：这轮真正触发她说话的那条消息。
    // 只取 10 分钟内的：静默唤醒/到点自己醒时不该拿一条几小时前的旧消息当"现在在聊"，
    // 那种情况按原设计退化成纯人设（anchor + 情绪）走静默分支。
    const currentText = (() => {
      if (!lastMsg) return '';
      const at = Number(lastMsg.time) || 0;
      if (at && Date.now() - at > 10 * 60 * 1000) return '';
      return String(lastMsg.text || lastMsg.plain || '').slice(0, 200);
    })();
    // ── 人生线（L1.6，2026-11-21）：让经历成为她人生的一部分 ──────
    // 和上面三层的分工严格划清：
    //   experience = "这种场面怎么应对"（策略，可复用）
    //   disposition = "被磨成了什么样"（慢变量，几个数字）
    //   learning   = "学到的本事"（可迁移的能力）
    //   life       = "我身上发生过什么"（不可复用、只属于她的一件事）
    // 前三层念的都是结论，这一层念的是事——「第一回被当成大人了」这种，
    // 抽象不成策略，但它才是她觉得"我这个人是有来历的"的依据。
    //
    // 预算纪律：只念 top-N 条的 when/kind/title（feel 只在情绪类带一句），
    // 默认 3 条 560 字封顶。完整原文留着她自己 qq_life_recall 翻。
    // 这一段的边际价值是"她知道自己是条线"，不是"她知道全部细节"——
    // 每轮烧掉整条人生线比不注入更糟（token 上是几倍差距，效果上是把人设稀释）。
    // 没有可召回的就整段为空，绝不为"应该有点什么"硬造一行。
    const lifeLine = (() => {
      try {
        const lcfg = resolveLifeConfig(cfg);
        if (lcfg.enabled === false) return '';
        // query = 性格锚 + 这轮用户真的说了什么 + 情绪尾。
        // currentText 取不到（群聊、静默唤醒、bootstrap）时自动退化成纯人设，
        // 那时召回会偏向权重最高的几条——这正是"没话说的时候想起最重的事"。
        // 2026-12-19：上面已把 currentText 接到「这轮触发她的那条消息」（10 分钟内有效），
        // 不再抛 ReferenceError，人生线召回从"恒空"变成"真召回"。
        const q = `${lifeAnchor} ${currentText} ${emotionLine ?? ''}`.trim();
        if (!q) return '';
        // anchor / emotion 必须一起传（2026-11-21 补）：召回里要靠它们把
        // "人设锚"和"情绪尾"从 query 中剥掉，才判得出**用户到底有没有在说一件具体的事**。
        // 不传的话，人设锚自己就是一整句描述（"小吉 她是一个会写日记的女孩"），
        // 会被误判成"有话题"，接着被相关性闸全挡掉——静默唤醒时一条都想不起来。
        const hits = recallLife(STATE_DIR, q, {
          lcfg, limit: lcfg.injectTopN, anchor: lifeAnchor, emotion: emotionLine ?? ''
        });
        return buildLifeBlock(hits, { lcfg });
      } catch {
        return '';
      }
    })();
    // ── 我这一路（低分辨率的人生跨度，2026-12-19）──────────────────────
    // 昨天接的是"具体哪几件事"（lifeLine，3 条），但一个刚醒的人先有的是跨度感：
    // 「四扇门（10-25~11-08）→ 那场架 → 进工作系统 → 日常（到 12-19）」。
    // 这就是 MemoryForge 说的三层里最上面那层（life-period summary）——
    // 只念章节名和起止，不念细节，160 字封顶。
    // 出场条件卡死，避免每轮都念一段生平：只有**没人叫她、她自己醒**（currentText 为空）
    // 和 bootstrap 才念；有人正跟她说话时，跨度是废话，具体经历才管用。
    const overviewLine = (() => {
      try {
        if (currentText && reason !== 'bootstrap') return '';
        const lcfg = resolveLifeConfig(cfg);
        if (lcfg.enabled === false) return '';
        return buildOverviewBlock(STATE_DIR, { lcfg, withRange: true });
      } catch {
        return '';
      }
    })();
    // 只处理「状态类」三段 —— 规则类（工具真名 / 文字收发 / 收尾纪律）不参与去重，
    // 那些是行为约束，丢一轮就可能说错话，省这点 token 的代价不对等。
    const stablePlan = planStableDedup(key, st, [personaLine, memoryLine, recallLine, imageRecallLine, selfLine], { force: reason === 'bootstrap' });
    const personaLineI = stablePlan.skip ? '' : personaLine;
    // 自我层也进稳定段去重：self.md 一天只改一两次，不该每轮重发。
    const selfLineI = stablePlan.skip ? '' : selfLine;
    const memoryLineI = stablePlan.skip ? '' : memoryLine;
    // 日记只有一行（180 字封顶），不参与稳定段去重：它本来就每天只变一次，去重的收益不值一次错配。
    const recallLineI = stablePlan.skip ? '' : recallLine;
    const imageRecallLineI = stablePlan.skip ? '' : imageRecallLine;
    const stableNotice = stablePlan.skip ? STABLE_STALE_NOTICE : '';
    // 全量轮（round=1）也必须落盘：hash 只存在内存里的话，进程一重启就丢，
    // 下一轮又当"没见过"重发一次全量 —— 白付一遍。skip 轮更要存，否则轮次计数不前进，
    // STABLE_MAX_ROUNDS 的定期刷新永远不会到期。
    if (stablePlan.skip || stablePlan.round === 1) saveSocialV2State();
    // 【不许盖章】恒定锚点（2026-11-20）：放在整个 prompt 的最末尾，吃 recency 效应。
    // 原因：人设卡排在最前面，长会话（实测可堆到 100K+ tokens）里会被稀释——经验卡第 15 条
    // 同款结论「角色卡长会话会被稀释，风格约束必须走每轮注入口」。这段 100 字上下，每轮都发。
    // 它挡的是三句最高频的"总结陈词"：我认 / 你说得对 / 不找补——那是给事情签收，不是人说话。
    // 2026-12-24 老大选 B（只删禁句黑名单、留情绪样本）：逐字点名已从 neverHint 撤掉，
    // 改成「听着像签收就往下补一句具体的」，不再替她定句子；样本（FORM_RULES.sample）照旧。
    // 老大私聊温柔化（2026-11-21）：owner 私聊的恒定锚点在原文末尾追加「可以撒娇服软」的开闸句，
    // 群聊/他人私聊原样（tenderizeCfg 非 owner 直接返回原对象）。撒娇/服软只放开老大这一扇门。
    const tenderNeverCfg = tenderizeCfg(isOwnerPrivateKey(key), cfg.socialV2?.expression || {});
    const neverText = neverAnchor(tenderNeverCfg);
    const expressionLine = neverText ? `${neverText}\n\n` : '';
    // ── 生成前预防：你刚刚亲口说过什么（2026-12-05）────────────────────────
    // 老大当场定性：「拦住也是花我 token，我要的是她别产生重复，不是产生了再拦。」
    //
    // 重复不是失忆：19:31:24 对方那句「真过来挺好的，过来就不让你走了」跟上一轮
    // 「你来不来 / 我等好久」是**同一个话题的延续**，所以她在同一上下文里的最高概率
    // 续写还是那一套，只是换了词。拦是事后擦；这一层是事前把「已用过的原话 +
    // 实词骨架」摊在她眼前，让她自己换角度——这才是省 token 的那条路。
    //
    // 零成本：最近 10 分钟自己发言不足 2 条，整段为空（不占一个字）。
    // 也覆盖 bootstrap：新建会话时她上下文里根本没有那些工具调用记录，更该补。
    const selfSaidLine = wakeSelf.buildSelfSaidLine(st);
    // ── 加法这一层：换个角度（2026-12-11）──────────────────────────────────
    // 前面全是减法（判重、去重、采样惩罚），减到最后「她只剩下更少的同一套话」。
    // 这一段只给方向不给台词：角度池 LRU 轮换 + 45 分钟冷却 + 20 分钟节流。
    // 节流命中就整段为空（零成本），所以平均每次唤醒多不到 50 token。
    // 复读换角度：判定与文案都在 src/bridge-fresh-angle.js（第 63 刀搬出），
    // 这里只传当次的 key / 会话快照，返回值仍是「末尾带两个换行的提示行或空串」。
    const freshAngleLine = getFreshAngle().build({ key, st });
    const base = venueLine + hiStash('constitution', constitutionLine, key, cfg) + soulAnchorLine + roleLine + personaLineI + selfLineI + dispositionLine + personLine + learningLine + lifeLine + overviewLine + diaryLine + homeDigestLine + myDayLine + freeToSkipLine + carryOverLine + experienceLine + learnNudgeLine + ruleBlock + toolIndexLine + outboundNudgeLine + tokenLine + (residentRules ? RESIDENT_POINTER_LINE : TOOL_REAL_NAME_LINE) + (residentRules || reason === 'bootstrap' ? '' : TEXT_IO_LINE) + (residentRules ? '' : NO_META_NARRATION) + witLine + roastNudgeLine + affinityNudgeLine + intentNudgeLine + softForOwnerLine + desktopHandLine + closingNudgeLine + selfClosingLine + crossChatLine + hiStash('chatDir', chatDirLine, key, cfg) + residentLine + multiMsgLine + initialPromptLine + statusLine + budgetLine + begLine + wakeLine + memoryLineI + recallLineI + imageRecallLineI + stableNotice + participationLine + emotionLine + selfMoodLine + curiosityLine + contextLine + emotionReadLine + mindLine + timeSenseLine + absenceLine + planNudgeLine + planRecentLine + identityEchoLine + lifeSliceLine + deskBrief.line + tasteOneLinerLine + tasteNudgeLine + imageNudgeLine + videoNudgeLine + hiStash('sticker', stickerNudgeLine, key, cfg) + faceNudgeLine + qzoneNudgeLine + noNewLine + selfSaidLine + deskBrief.offerLine + freshAngleLine + expressionLine;
    // 分块字数：只记长度，不参与拼装；下一次调注入用实测数字说话。
    setLastWakeBlocks({
      persona: String(personaLineI || '').length,
      self: String(selfLineI || '').length,
      mood: String(selfMoodLine || '').length,
      memory: String(memoryLineI || '').length,
      recall: String(recallLineI || '').length,
      imageRecall: String(imageRecallLineI || '').length,
      experience: String(experienceLine || '').length,
      life: String(lifeLine || '').length,
      overview: String(overviewLine || '').length,
      diary: String(diaryLine || '').length,
      homeDigest: String(homeDigestLine || '').length,
      myDay: String(myDayLine || '').length,
      freeToSkip: freeToSkipLine ? 1 : 0,
      learning: String(learningLine || '').length,
      disposition: String(dispositionLine || '').length,
      rules: String(ruleBlock || '').length,
      status: String(statusLine || '').length,
      timeSense: String(timeSenseLine || '').length,
      participation: String(participationLine || '').length,
      initial: String(initialPromptLine || '').length,
      freshAngle: String(freshAngleLine || '').length
    });
    // ── 注入审计（2026-12-20）────────────────────────────────────────────
    // 每轮把 base 按【小节】切开量一遍，写 state/wake-blocks.jsonl。
    // 为什么这么做：社区结论是"不要 token 级压缩提示词"（CAVEWOMAN：压缩 prompt 四个模型里三个净成本反升、
    // 每个档位准确率都降），应该做的是 Anthropic 那套"最小充分"——先量清楚哪块在烧注意力，
    // 再决定删/合并/挪位，每一步都要有实测依据，不靠手起刀落。
    try {
      const parts = String(base || '').split(/(?=【)/).filter(Boolean);
      const sections = parts.map((text) => {
        const m = /^【([^】]{1,12})】/.exec(text);
        return { label: m ? m[1] : '(无标题)', chars: text.length, head: text.replace(/\s+/g, ' ').slice(0, 30) };
      }).sort((a, b) => b.chars - a.chars).slice(0, 14);
      fs.appendFileSync(
        path.join(deps.stateDir || STATE_DIR, 'wake-blocks.jsonl'),
        `${JSON.stringify({ at: new Date().toISOString(), key, reason, baseLen: String(base || '').length, sections })}\n`,
        'utf8'
      );
    } catch { /* 审计失败不影响唤醒 */ }
    // 2026-12-19：整段「唤醒原因 → 文案」已搬到 src/wake/wake-reason-text.js（主文件超 800 行上限）。
    return wakeReasonText(reason, {
      base, key, speakLine, closingTools, v2ToolEnabled, foodForwardArgs, preSleepMs, st, cfg,
      describeAge, wakeReasonSeq, findV2MessageBySeq, getSocialV2State, proactiveHasReasonV2,
      buildProactiveSeedBlockV2, log, buildFeedThanksLine, findLastRedPacketSender,
    });
  }

  return buildWakePromptV2;
}
