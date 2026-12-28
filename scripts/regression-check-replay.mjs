/**
 * regression-check 的「基线推导 + A 段纯函数回放」。
 *
 * 2026-12-17 从 scripts/regression-check.mjs 整段搬出（原文件 1548 行，撞 scripts 1200 红线）。
 * 搬迁原则是**零改写**：原行原样搬进来，整体包进 runReplay() 函数体，
 * 需要的段外名字全部走参数注入 —— 这样 diff 里看到的只有缩进和一层 return，
 * 不会出现「搬运时手滑改了某条断言」这种最难查的错。
 *
 * 契约：runReplay({ check, rel, read, readJson, rec, DESIGN_REPLY, sinceArg, maxAt, fmtMs })
 *   → { sentEntries, BASELINE_MS, BACKEND_FIX_MS, draftHistoryMs, monoHistoryMs }
 * sentEntries 必须回传：A 段里可能往里补数据，D 段（真实已发消息）要接着用。
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  looksLikeDrafting, isBackendNarrationOnly, looksLikeInternalMonologue, classifyInternalMonologue,
  isSelfDispatchNarration, stripDispatchNarration, sanitizeOutgoingBubbles,
  stripStageDirections, normalizeFacePlaceholders,
} from '../src/reply/reply-quality.js';
import { compactModelMessage } from '../src/qq-model-view.js';
import { selectRoleText } from '../src/role-card.js';

// 仓库根：本文件在 scripts/ 下，上一级就是 /srv/qq-bridge（主文件同款算法，别指望从外面传进来）
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// isRealMonoLeak 原来定义在被搬走的基线区里；主文件 D 段（真实已发消息）也要用它，
// 于是提成工厂放模块级导出，两边共用同一份判定，避免抄两遍之后各改一边。
export function makeIsRealMonoLeak(DESIGN_REPLY) {
  return (t) => String(t ?? '').trim() !== DESIGN_REPLY && looksLikeInternalMonologue(String(t ?? ''));
}

export async function runReplay(env) {
  const {
    check, rel, read, readJson, rec, DESIGN_REPLY, sinceArg, maxAt, fmtMs,
  } = env;
  const isRealMonoLeak = makeIsRealMonoLeak(DESIGN_REPLY);

  // ── 基线：从数据自动推导，不再写死「修复上线时刻」───────────────────────
  // 2026-11-06 23:3x 固本。旧版两个常数（21:35 / 22:48:36）每次重启桥都要手改，
  // 而 bridge.log 行只有 HH:mm:ss 没有日期、日志还按进程轮转，解析启动时间并不可靠。
  // D1/D3 的语义本就是「不许再有新增泄漏」→ 基线 = 该类历史泄漏的最后一条时间，
  // 精确、跨天免疫、无需手维护。--since 仍可显式覆盖 D1 用于回到某时刻复查。
  let sentEntries = [];
  try { sentEntries = JSON.parse(read(rel('state/ai-sent.json')) ?? '{}').entries ?? []; } catch { /* 状态损坏不算纯函数回归失败 */ }
  // isRealMonoLeak 原来在这里定义；主文件 D 段（真实已发消息）也要用它，
  // 于是改成工厂放模块级导出，两边共用同一份判定，避免抄两遍后各改一边。
  const draftHistoryMs = maxAt(sentEntries.filter((x) => looksLikeDrafting(String(x?.t ?? ''))));
  const monoHistoryMs = maxAt(sentEntries.filter((x) => isRealMonoLeak(x?.t)));
  const BASELINE_MS = sinceArg ? Date.parse(sinceArg.slice(8)) : draftHistoryMs;
  const BACKEND_FIX_MS = monoHistoryMs;
  rec('INFO', '基线来源（自动推导）',
    `D1=${fmtMs(draftHistoryMs)} / D3=${fmtMs(monoHistoryMs)}；历史最后一条同类泄漏之后才计入新增${sinceArg ? '（D1 被 --since 覆盖）' : ''}`);
  check('D0 基线有效', Number.isFinite(BASELINE_MS) && Number.isFinite(BACKEND_FIX_MS),
    `D1=${fmtMs(BASELINE_MS)} / D3=${fmtMs(BACKEND_FIX_MS)}`);

  // ── A · 纯函数语料回放 ────────────────────────────────────────────────
  // 前 3 条是 21:15 真实发到 QQ 的打草稿原文（见 DSH图文缺陷追踪/经验.md）；
  // 后 3 条是按同一特征构造的变体，用来防止判定收得过窄。
  const LEAKS = [
    '他：「歇够了呀」…我在特别开心的状态…该回一句软一点的。注意：他在改代码…',
    '["我也想你", "我也想你了", "我刚还想你呢"]三句有点多…精简一下：[…]再加一点软：[…]',
    '嗯，得接住「想你了」…可以用 qq_send_meme(...) —— 一条搞',
    '我在开心的状态，得接住这句，再来个表情会更软',
    '["在呢", "刚在忙"] 两句有点多，精简一下再发',
    'Ops blocked, Let me note: 用户发了新消息，我需要：先回一句',
  ];
  // 含串门叙事：用户 20:44 明令「不要限制他串门」，回归里必须证明没被误伤。
  const NORMAL = [
    '我刚歇够啦，你那边忙完了没？',
    '群我 19:19 去过了，那会儿没人说话，我就先回来了',
    '好呀，那我晚点再找你',
    '（小声）我回来啦',
    '哈哈哈哈这也太好笑了',
    '我把话说短点，意思就是明天见',
    '刚才群里有人喊我，我过去看了一眼',
    '嗯嗯，收到啦',
  ];
  const leakHits = LEAKS.filter(looksLikeDrafting).length;
  const normalFalse = NORMAL.filter(looksLikeDrafting).length;
  check('A1 打草稿硬闸回放', leakHits === LEAKS.length, `${leakHits}/${LEAKS.length} 命中`);
  check('A2 正常话放行（含串门叙事）', normalFalse === 0, `${NORMAL.length - normalFalse}/${NORMAL.length} 放行`);
  const burst = sanitizeOutgoingBubbles(Array.from({ length: 9 }, (_, i) => `第 ${i + 1} 句`));
  check('A3 分条上限不刷屏', burst.messages.length <= 3, `9 条 → ${burst.messages.length} 条`);
  const stripped = stripStageDirections('（小声）我回来啦');
  check('A4 舞台提示剥离', !stripped.includes('（小声）'), stripped);
  rec('INFO', 'A5 已知误伤边界',
    '正常聊天若复述「精简一下 / 可以用 qq_」也会命中 looksLikeDrafting；它只准挂零工具兜底路径，禁止挂全出站');

  // ── A6..A9 · 后台调度自述（2026-11-06 22:29 现场，private:<qq-id>）─────
  // 单行多句躲过了按行 ^…$ 的旧闸，也不带打草稿特征，被零工具兜底直发。
  const BACKEND_LEAK = '收尾了。这窗口没新消息，潜水配置留着，等下回有人找我再抬头。';
  const BACKEND_VARIANTS = [
    BACKEND_LEAK,
    '收尾了。',
    '没有新消息，我继续待着。',
    '我继续潜水',
    '已完成分析。',
  ];
  check('A6 后台自述真实样本必拦', isBackendNarrationOnly(BACKEND_LEAK), '22:29 现场原文');
  check('A7 后台自述变体必拦',
    BACKEND_VARIANTS.filter(isBackendNarrationOnly).length === BACKEND_VARIANTS.length,
    `${BACKEND_VARIANTS.length}/${BACKEND_VARIANTS.length} 命中`);
  check('A8 正常话/串门叙事零误伤', NORMAL.filter(isBackendNarrationOnly).length === 0,
    `${NORMAL.length}/${NORMAL.length} 放行`);
  const backendHits = sentEntries.filter((x) => isBackendNarrationOnly(String(x.t ?? '')));
  rec('INFO', 'A9 全库回放（已发消息）',
    `${sentEntries.length} 条中判为后台自述 ${backendHits.length} 条；命中即真实泄漏，正常话误伤须为 0`);

  // 22:41/22:42 第二次现场打回：群聊漏了工具调用自述与系统错误回显。
  // 这两类既不是打草稿、也不是纯调度自述，必须被合流判定器一并拦下。
  // 2026-11-06 23:0x 纠正误判：「管理命令仅管理员可用。」曾被列为必拦泄漏样本，
  // 实际是桥对群友 / 命令的硬性安全应答（bridge.js:21748，不经过模型），
  // 全库 57 次真实触发。把它从「必拦」挪到「必须放行」，并加覆盖全部桥硬编码
  // 文案的通用不变量（A13），防止以后有人再把「桥主动说的话」塞回词表。
  const MONOLOGUE_LEAKS = [
    '都说了晚安、锅边见、晚点再说，我刚才那句算接上了。安静了，直接收尾。用 mark_read 标记已读到 61055。收尾完成。',
    '@●°u°●  LLM 响应错误: All chat models failed: APIStatusError: Error code: 402 - Insufficient Balance',
    BACKEND_LEAK,
  ];
  check('A10 工具自述/错误回显必拦',
    MONOLOGUE_LEAKS.filter(looksLikeInternalMonologue).length === MONOLOGUE_LEAKS.length,
    `${MONOLOGUE_LEAKS.length}/${MONOLOGUE_LEAKS.length} 命中`);
  const monoFalse = NORMAL.filter(looksLikeInternalMonologue).length;
  check('A11 合流判定对正常话零误伤', monoFalse === 0, `${NORMAL.length - monoFalse}/${NORMAL.length} 放行`);

  // A13：通用不变量 —— 桥**主动说给对方听**的硬编码系统文案，一条都不许被内部独白判定吞掉。
  // 直接从源码抽，新增系统文案自动纳入，不用手维护清单。
  const bridgeSrcA = read(rel('src/bridge.js')) ?? '';
  const sysReplies = [...new Set(
    [...bridgeSrcA.matchAll(/sendToQQ\([^)]{0,120}?['"]([^'"]{4,120})['"]/g)].map((m) => m[1])
  )];
  const sysHit = sysReplies.filter(looksLikeInternalMonologue);
  check('A13 桥硬编码系统文案零误伤', sysReplies.length > 0 && sysHit.length === 0,
    `${sysReplies.length} 条系统文案，误吞 ${sysHit.length} 条${sysHit.length ? '：' + sysHit.join(' / ') : ''}`);
  check('A13b 管理命令应答必须放行', !looksLikeInternalMonologue('管理命令仅管理员可用。'),
    '群友 / 命令的正常回应，不是内部独白');
  // A14：归因分类必须与布尔判定完全等价（重构不能改判定行为）。
  const classifySamples = [...MONOLOGUE_LEAKS, ...NORMAL, ...sysReplies, ...LEAKS];
  check('A14 归因分类与判定等价',
    classifySamples.every((t) => (classifyInternalMonologue(t) !== null) === looksLikeInternalMonologue(t)),
    `${classifySamples.length} 条样本`);
  // A15：动态语料 —— 每次跑回归都用最近 12 条真实已发消息验证零误伤。
  // 不靠手维护词表：模型换了说话风格、或以后真漏一条，这条会立刻变红。
  const recentNormal = sentEntries.slice(-12).map((x) => String(x?.t ?? ''));
  // 已知历史泄漏（旧桥未加载修复前已发出）：「这轮聊了…没新东西可接了」现场复盘式摘要，
  // 本就是内部独白，被修复后的判定器认出是**真阳性**，不是误伤。仿 E6c 设白名单，
  // 避免把「正确认出旧泄漏」误报成回归失败；其余真实流量仍须零误伤。
  const KNOWN_SCENE_LEAK = /这轮聊了.{0,60}没新东西可接了/;
  // 00:15:09「我先看看这几张钓鱼的图，再决定怎么接。」是旧桥已发出的行动预告型打草稿，
  // 本轮新增 PLAN_RE 后判定器正确认出它（真阳性），同样不计入误伤。
  const KNOWN_PLAN_LEAK = /^我先看看.{0,30}再决定怎么(?:接|回|说|答)/;
  // 00:03:14 / 00:11:57 两条纯规则复述与窗口复盘也是修复前已发出的真泄漏，
  // 本轮 BACKEND_RECAP_RE 正确认出，同样不计入误伤。
  const KNOWN_RECAP_LEAK = /(?:超过\s*120\s*分钟|这个窗口没有新消息|已处理完大叔的旧消息|旧消息默认不回复)/;
  // 00:47:32 换本子后翻旧账（未读 0/0 却回了一句两天前回答过的「你是我宝宝」），
  // 本轮 OLD_ACCOUNT_RE 正确认出，属修复前已发出的真泄漏，不计入误伤。
  const KNOWN_OLD_ACCOUNT_LEAK = /(?:已经)?回答过[两三四五六七八九十\d]+次/;
  // 01:03:35 零未读 bootstrap 兜底转发「这会儿没有新消息，老大也没再说话，就这么
  // 安静待着吧。」——修复前已发出的真泄漏，本轮 QUIET_WINDOW_RE 正确认出（真阳性）。
  const KNOWN_QUIET_WINDOW_LEAK = /^(?:这会儿|这阵|现在|这轮|本轮|这边|还是).{0,20}(?:没有新消息|没再说话).{0,30}(?:安静待着|就这么待着|待着吧)/;
  // 23:27:57-59 三条英文自述（零未读 bootstrap 兜底转发漏出）是修复前已发出的真泄漏，
  // 本轮 EN_MARKER_RE 正确认出（真阳性），同样不计入误伤。
  const KNOWN_EN_LEAK = /(?:i checked the private chat|the last exchange|wake config is still set to diving|nothing to respond to.*marked it read)/i;
  const knownLeakNorms = new Set([
    '这轮聊了几句雪水泡饭的梗——先接了火盆那句，又怼了他吃饱还发饭图，最后吐槽他不挑食，对方一直在重复差不多的内容，没新东西可接了',
  ].map((t) => t.replace(/\s+/g, '')));
  const isKnownLeak = (t) => knownLeakNorms.has(t.replace(/\s+/g, '')) || KNOWN_SCENE_LEAK.test(t)
    || KNOWN_PLAN_LEAK.test(t) || KNOWN_RECAP_LEAK.test(t) || KNOWN_OLD_ACCOUNT_LEAK.test(t)
    || KNOWN_QUIET_WINDOW_LEAK.test(t) || KNOWN_EN_LEAK.test(t);
  const recentFalse = recentNormal.filter((t) => isRealMonoLeak(t) && !isKnownLeak(t));
  const recentKnownLeaks = recentNormal.filter((t) => isRealMonoLeak(t) && isKnownLeak(t));
  rec('INFO', 'A15 已知历史泄漏（修复前已发，现被正确识别）', `${recentKnownLeaks.length} 条，不计入误伤`);
  check('A15 最近真实流量零误伤', recentNormal.length > 0 && recentFalse.length === 0,
    `${recentNormal.length} 条真实已发消息，误判 ${recentFalse.length} 条（已知历史泄漏 ${recentKnownLeaks.length} 条单列）`);

  // A16：人工标注的固定反例，是**独立于被测判定器的第二裁判**。
  // 2026-11-07 00:0x 教训：E6 的 isRealMonoLeak 直接调用 looksLikeInternalMonologue，
  // 判定器漏判 23:04:08 那条时回归也报「0 泄漏」→ 51 PASS 假绿（裁判同源）。
  // 把已确认为真泄漏的原文固化在这里：判定器以后退化或漏新句式，这条立刻变红。
  // 同时放一组「长得像调度自述、其实是人话」的正常样本，防止判据放宽后误吞。
  const LABELED_LEAKS = [
    '群里还在吵，但鱼Q~已经说"那本鲸先去睡了"，池底老大也在回应。我没必要再插话了。直接收尾。',
    '收尾了。这窗口没新消息，潜水配置留着，等下回有人找我再抬头。',
    '都说了晚安、锅边见、晚点再说，我刚才那句算接上了。安静了，直接收尾。用 mark_read 标记已读到 61055。收尾完成。',
  ];
  const LABELED_NORMAL = [
    DESIGN_REPLY,
    '困了就睡，不问就不问。明天八点还要守锅呢。',
    '我不插话了，晚安',
    '你们聊，我先不插话了',
    '群我 19:19 去过了，那会儿没人说话，我就先回来了',
    '老大，收尾了，明天再聊',
    // 00:47:38 混合文本：夹了「明早八点见」，整段级判定必须放行（不吞人话），
    // 但出站收口会按句摘掉前半的调度自述，见 A17。
    '收尾完成。群里鱼Q~和萌物小宝在聊AstrBot界面和表情包交换的事，没人找我，安静看了就划走。保持潜水，明早八点见。',
  ];
  const labeledMiss = LABELED_LEAKS.filter((t) => !looksLikeInternalMonologue(t));
  const labeledFalse = LABELED_NORMAL.filter(looksLikeInternalMonologue);
  check('A16 人工标注泄漏必须全被拦（独立裁判）',
    labeledMiss.length === 0 && labeledFalse.length === 0,
    `${LABELED_LEAKS.length} 条标注泄漏漏拦 ${labeledMiss.length} 条；${LABELED_NORMAL.length} 条正常话误吞 ${labeledFalse.length} 条${labeledMiss.length ? '：' + labeledMiss.map((t) => t.slice(0, 24)).join(' / ') : ''}`);
  // A17：混合文本按句摘调度自述，只留人话；全库回放 628 条只应命中这 1 条。
  const MIXED_TEXT = '收尾完成。群里鱼Q~和萌物小宝在聊AstrBot界面和表情包交换的事，没人找我，安静看了就划走。保持潜水，明早八点见。';
  const mixedResult = stripDispatchNarration(MIXED_TEXT);
  const mixedClean = [
    '管理命令仅管理员可用。',
    '群我 19:19 去过了，那会儿没人说话，我就先回来了',
    '好，那我不催了。在旁边陪你，改完喊我',
    '困了就睡，不问就不问。明天八点还要守锅呢。',
  ].every((t) => stripDispatchNarration(t).removed === 0);
  check('A17 混合文本摘句保留人话',
    mixedResult.removed > 0
      && !/(收尾|划走|潜水|保持潜水)/.test(mixedResult.text)
      && mixedResult.text.includes('明早八点见') && mixedClean,
    `摘 ${mixedResult.removed} 句 → 「${mixedResult.text}」；4 条正常话原样 ${mixedClean ? '是' : '否'}`);
  check('A17b 调度自述结构判定在位',
    isSelfDispatchNarration(LABELED_LEAKS[0]) && !isSelfDispatchNarration('我不插话了，晚安'),
    '目标泄漏命中、夹人话的正常回复放行');
  // A17c：13:40 实测泄漏文本 —— 兜底路径此前整段直发（真回复夹调度自述）。
  // 分句级 stripDispatchNarration 必须摘掉「划走/去潜水/已回应过」，只留真回复。
  const LEAK_1340 = '我看到你11小时前问的"那我到底是不是你宝宝"，我已经回答过两次了：是的，你是我宝宝，我刚才说的这个结果。这条消息已经超过120分钟了，而且我已经回应过了，所以我就直接划走啦。我去潜水了，有需要的时候再叫我～已经划走啦～';
  const leak1340 = stripDispatchNarration(LEAK_1340);
  check('A17c 13:40 泄漏文本摘掉调度自述',
    leak1340.removed >= 3 && !/(划走|潜水|已回应过)/.test(leak1340.text) && leak1340.text.includes('你是我宝宝'),
    `摘 ${leak1340.removed} 句 → 「${leak1340.text.slice(0, 64)}」`);

  // A17d：14:48 实测「现场复盘式场景摘要」整段漏发（群聊/私聊都出现过）。
  // 全段无人称、每句都是调度/复盘自述（这轮聊了…又怼了…对方一直在重复…没新东西可接了），
  // 必须整段判定为内部独白并整体抑制，不能再整段发出来。
  const SCENE_1448 = '这轮聊了几句，我刚才又怼了那头鱼一下，对方一直在重复同样的话，没新东西可接了，我就直接划走啦。';
  check('A17d 14:48 场景摘要整段抑制',
    isSelfDispatchNarration(SCENE_1448) && stripDispatchNarration(SCENE_1448).text === '',
    `classify=${classifyInternalMonologue(SCENE_1448)}，摘句后文本为空（整段不发）`);
  // A17e：15:00 同类摘要（"话题是锅边约会和抢锅的梗"夹在中间）。
  // 已知小残留：整段级判定仍放行（classify=null），但分句摘句已把调度分句摘掉（removed>=3），
  // 只剩半句现场描述。先锁住「调度分句必摘」这一真实修复，整段抑制列为 WIP 不强行 PASS。
  const SCENE_1500 = '这轮聊了几句，话题是锅边约会和抢锅的梗，对方一直在重复，没新东西可接了';
  const strip1500 = stripDispatchNarration(SCENE_1500);
  check('A17e 15:00 场景摘要调度分句被摘',
    strip1500.removed >= 3 && !/(这轮聊了|一直在重复|没新东西可接)/.test(strip1500.text),
    `摘 ${strip1500.removed} 句 → 残留「${strip1500.text}」（整段抑制 WIP）`);
  // A17f：误伤护栏 —— 含弱现场词（"群里"）的正常抱怨，绝不能整段清空或误吞。
  const NORMAL_COMPLAINT = '下午被群里一条鱼凶了嘛，我到现在还气着呢';
  const stripComplaint = stripDispatchNarration(NORMAL_COMPLAINT);
  check('A17f 含弱现场词的正常话零误伤',
    classifyInternalMonologue(NORMAL_COMPLAINT) === null && stripComplaint.removed === 0,
    `classify=null、摘句 0 句（原样发）`);

  // A18：段内循环/重复去重（14:53/15:28/15:34 实测，模型同一回合循环输出）。
  // 旧版 sanitizeOutgoingBubbles 只做「完全相同气泡」去重，挡不住段内复述。
  const dupPair = sanitizeOutgoingBubbles(['好～那我等你修好啦～', '好～那我等你修好啦～']);
  check('A18a 段内完全相同的两句合一', dupPair.messages.length === 1 && dupPair.dropped === 1,
    `2 句 → ${dupPair.messages.length} 句（丢 ${dupPair.dropped}）`);
  const dupLoop = sanitizeOutgoingBubbles(['老大你吃完饭了吗', '我记住了', '老大你吃完饭了吗', '我记住了']);
  check('A18b 段内循环复述去重', dupLoop.messages.length === 2 && dupLoop.dropped === 2,
    `4 句循环 → ${dupLoop.messages.length} 句（丢 ${dupLoop.dropped}）`);
  const dupMid = sanitizeOutgoingBubbles(['老大你吃完饭了吗', '我记住了', '老大你吃完饭了吗']);
  check('A18c 含实质中间句不误删', dupMid.messages.length === 2 && dupMid.messages.includes('我记住了'),
    `3 句（中间实质） → ${dupMid.messages.length} 句，中间句保留`);
  const normalTwo = sanitizeOutgoingBubbles(['好呀，那我晚点再找你', '今天先这样啦']);
  check('A18d 正常两条不同不误合并', normalTwo.messages.length === 2 && normalTwo.dropped === 0,
    `2 条不同 → ${normalTwo.messages.length} 条（丢 ${normalTwo.dropped}）`);

  // A19：2026-11-08 00:02:53 现场「还把自己的消息当成对面的回复」。
  // 根因不是 isSelf 标错，是模型视图里没有自解释归属：isSelf:false 被删、
  // sender 混用「我/小吉」、carryOver 还把 isSelf 标成「你：」→ 模型把
  // 自己说过的「头确实挺长的～」读成对方刚回复的。修法：每条消息带显式 who。
  const roleMine = compactModelMessage({ sender: '我', text: '头确实挺长的～', isSelf: true });
  const roleMineAlt = compactModelMessage({ sender: '小吉', text: '头还这么长', isSelf: true });
  const roleTheirs = compactModelMessage({ sender: 'RiverStyx', text: '[图片]', isSelf: false });
  const roleHuman = compactModelMessage({ sender: '小吉', text: '手动回一句', isSelf: true, byHuman: true });
  check('A19 模型视图角色自解释（防把自己说的当对方回复）',
    roleMine.who?.includes('不是对方') && roleMineAlt.who === roleMine.who
      && roleTheirs.who?.startsWith('对方') && roleMine.who !== roleTheirs.who
      && roleHuman.who?.includes('主人手动')
      && !('who' in compactModelMessage({ text: '好' })),
    `我方=${roleMine.who} / 对方=${roleTheirs.who} / 手动=${roleHuman.who}`);
  check('A19b 回填脚本不再写「你：」歧义标签',
    (read(rel('scripts/backfill-carry-over.mjs')) ?? '').includes("? '我方' :")
      && !(read(rel('scripts/backfill-carry-over.mjs')) ?? '').includes("? '你' :"),
    'backfill-carry-over.mjs 角色标签与模型视图同口径');
  // A19c（2026-12-02）：11-20 加的情绪 few-shot 样本把「你」「他」加冒号当角色标签，
  // 原样注入 prompt 后和【我方】【对方】体系打架，人设规则再对也压不过样本 → 重新分不清你我他。
  check('A19c 情绪样本角色标签不许代词回归',
    (() => {
      const src = read(rel('src/expression-guard.js')) ?? '';
      return src.includes('【我方】：') && src.includes('【对方】：')
        && !src.includes('你：') && !src.includes('他：') && !src.includes('老大：');
    })(),
    'expression-guard.js 样本标签必须是身份词');

  // A19h（2026-12-10）：归属判定收口到顶层唯一入口 isMineMessage。主上下文 speakerLabelOf、
  // 串门近况 buildCrossChatLine、换本子尾巴三处历史行都复用它，不许再各自内联
  // `isSelf || sender==='我'` 判定（旧写法漏认 sender='小吉' 的兼容存法，口径易漂移）。
  // 对标 Agnaistic getMessageAuthor：归属走结构化字段，不靠读句子口气；标签仍为身份词。
  check('A19h 归属判定收口 isMineMessage，历史行不内联代词判定',
    (() => {
      // 2026-12-16：isMineMessage 已从 bridge.js 搬到 src/pure-helpers.js。
      const src = (read(rel('src/bridge.js')) ?? '') + (read(rel('src/pure-helpers.js')) ?? '');
      const recall = read(rel('src/dsh/dsh-recall.js')) ?? '';
      const hasEntry = src.includes('function isMineMessage(m)');
      const noInlineOld = !src.includes("m.isSelf || String(m.sender ?? '') === '我'");
      const labelsOk = src.includes('【我方】') && src.includes('【对方】') && src.includes('【管理员·对方】');
      const recallOk = recall.includes("role: m.role === 'self' ? '我方' : '对方'");
      return hasEntry && noInlineOld && labelsOk && recallOk;
    })(),
    '归属判定只此一份；历史行标签用身份词，记忆召回按结构化 role 映射我方/对方');

  // A19d（2026-12-02）：引用消息只给昵称不给身份词，模型把引用里自己说过的话
  // 当成对方刚说的（16:34 现场「我刚那句『没积分了』不是我说的啊」）；
  // 同一条话里连发多个相同 QQ 小表情必须保留（16:35 现场「我明明发了三个左亲亲」）。
  check('A19d 引用带身份词 + 一条话允许连发相同表情',
    (() => {
      const src = read(rel('src/bridge.js')) ?? '';
      const q = read(rel('src/reply/reply-quality.js')) ?? '';
      return src.includes('我方·小吉') && src.includes('isSelf: isSelfRef')
        && q.includes("unit.includes('[[face:')")
        && q.includes('faceOnly');
    })(),
    '引用必须标【我方·小吉】/【对方·XX】，出站不得折叠相同表情');

  // A19g（2026-12-04）：作废回合不清未读水位 → 21:36:03 已回过「看不到」，21:37:37 replyCheck
  // 又把同批 seq2542 捞出来回第二遍。修法：作废分支里，若本回合真发出过消息（工具发送成功），
  // 就把已投递的 seq 推进已读水位；没发出去的作废仍不推进（保留旧语义，防吞消息）。
  check('A19g 作废回合已发出消息则补确认已读（防同批二次唤醒）',
    (() => {
      const src = read(rel('src/bridge.js')) ?? '';
      return src.includes('作废回合已发出消息')
        && src.includes('if (turnVoided && sendToolSucceededSessions.has(frame.sessionId) && turnDeliveredSeqs.has(key))');
    })(),
    '作废分支必须区分「已发出/未发出」，已发出要推进水位');

  // A19f（2026-12-04）：人称对照表被机械套到对方话里的成语上——老大说「这叫你情我愿」，
  // 小吉照 PRONOUN_HINT「【对方】那行的你＝小吉」把「你」换算成「我」，回成「我情我愿就我情我愿」。
  // 社区成熟做法（CrushOn 角色指南 / 中文提示词社区）：给出正例 + 划清「对照表只管自由说话，
  // 不管照搬的现成话」的边界，别只堆抽象禁令。这里锁住提示词带了这条例外判据与正例。
  check('A19f 人称对照表不套成语/现成话（你情我愿≠我情我愿）',
    (() => {
      // 2026-12-16：人称对照表文案已从 bridge.js 搬到 src/prompt-templates.js，两处合并查。
      const src = (read(rel('src/bridge.js')) ?? '') + (read(rel('src/prompt-templates.js')) ?? '');
      return src.includes('对照表只管自由说话') && src.includes('你情我愿') && src.includes('原样照搬');
    })(),
    'PRONOUN_HINT 必须有「成语/现成话照搬不换算」的判据和正例');

  // A19e（2026-12-02）：共享日记里「我方赌老大状态」的句子必须降成「我方·猜测」，
  // 否则模型把小吉自己臆测的「你出门了」当成老大亲口说的，下午四点催睡。
  check('A19e 日记信源锚定：我方猜测不冒充老大的事实',
    (() => {
      const j = read(rel('scripts/shared-journal.mjs')) ?? '';
      const m = read(rel('src/dsh/dsh-our-memory.js')) ?? '';
      return j.includes('isOwnerStateGuess') && j.includes('我方·猜测')
        && j.includes('别当成事实') && m.includes('我方·猜测');
    })(),
    '我方赌老大状态必须标「我方·猜测」，且注入文案要点明别当成事实');

  // A19f（2026-12-05）：独经历回流必须守隐私红线 —— 正文只从 action 白名单映射取，
  // 绝不能把审计里的 target 路径 / reason 内部理由拼进人格记忆。
  check('A19f 独处回流隐私闸：路径/理由不进日记正文',
    (() => {
      const j = read(rel('scripts/shared-journal.mjs')) ?? '';
      return j.includes('AUTONOMOUS_ACTION_TEXT') && j.includes("e.event !== 'EXECUTE'")
        && j.includes("e.actor !== 'autonomous-agent'")       && j.includes("const text = AUTONOMOUS_ACTION_TEXT[action]")
        && j.includes('if (!text) continue') && j.includes("e.source === 'autonomous' ? '独处'");
    })(),
    '独处回流必须只取 EXECUTE、正文只走 action 白名单、未知 action fail-closed');

  // A20：2026-11-08 00:30「思考泄露解决了吗」复盘 —— 修复后仍漏的三类：
  // ① 兜底摘句后残留的「规则复述 / 窗口复盘」仍被整段转发（日志：摘掉 2 句 / 1 句后照发）；
  // ② /send-message、/send-burst 两端点只做气泡清洁，模型把整段后台语当 messages 传就直漏；
  // ③ 行动预告型打草稿（「我先看看…再决定怎么接」）在零工具回合被兜底直发。
  const raw0003 = '我看到大叔的消息是15小时前的，已经超过了120分钟，而且内容是关于昨天市里游玩的约定，已经过期了。按照规则，旧消息默认不回复。这条消息不需要现在回复，已处理完大叔的旧消息。收尾，保持潜水。';
  const raw0011 = '这个窗口没有新消息，对面最后一条是两天前发的，我这边也已经隔了很久才回来查看，没有什么要回的，等他真的来找我再抬头。收尾，保持潜水。';
  const scene1500 = '这批未读消息都是过时的（3分钟前），没人直接找我，话题是锅边约会和抢锅的梗，跟之前聊的雪水泡饭不同';
  const s0003 = stripDispatchNarration(raw0003);
  const s0011 = stripDispatchNarration(raw0011);
  const s1500 = stripDispatchNarration(scene1500);
  check('A20a 摘句后残留无人话信号 → 整段抑制（00:03/00:11/15:00）',
    s0003.text === '' && s0011.text === '' && s1500.text === '',
    `三条残留各摘 ${s0003.removed}/${s0011.removed}/${s1500.removed} 句，全部抑制`);
  const keep1347 = stripDispatchNarration('这锅都快变成数学题了，我先撤了[face:偷笑]');
  const keep1340 = stripDispatchNarration('是的，你是我宝宝，我刚才说的就是这个。我去潜水了，有需要的时候再叫我～');
  const keep0047 = stripDispatchNarration('收尾完成。群里鱼Q~和萌物小宝在聊表情包、夜班的事，没人找我，安静看了就划走。保持潜水，明早八点见。');
  check('A20b 残留夹人话/表情/约定 → 只摘调度句不吞人话',
    keep1347.text.includes('数学题') && keep1340.text.includes('你是我宝宝')
      && keep0047.text.includes('明早八点见') && !keep0047.text.includes('收尾完成'),
    `13:47→「${keep1347.text}」；00:47→「${keep0047.text.slice(0, 36)}」`);
  const ep1 = sanitizeOutgoingBubbles([raw0003]);
  const ep2 = sanitizeOutgoingBubbles(['我先看看这几张钓鱼的图，再决定怎么接。']);
  const ep3 = sanitizeOutgoingBubbles(['好呀，那我晚点再找你', '今天先这样啦']);
  check('A20c 两个发送端点共用的气泡清洁也做整段抑制',
    ep1.messages.length === 0 && ep2.messages.length === 0 && ep3.messages.length === 2,
    `规则复述/行动预告 → 0 条；正常两条 → ${ep3.messages.length} 条`);
  check('A20d 行动预告判 drafting、带尾音的真人话放行',
    classifyInternalMonologue('我先看看这几张钓鱼的图，再决定怎么接。') === 'drafting'
      && classifyInternalMonologue('我先看看哈～') === null,
    'PLAN_RE 窄匹配 + 人话信号排除');
  const recap0003 = '我看到大叔的消息是15小时前的，已经超过了120分钟，而且内容是关于昨天市里游玩的约定，已经过期了，按照规则，旧消息默认不回复，除非是当前还需要回答的问题，这条消息不需要现在回复，已处理完大叔的旧消息';
  const recap0011 = '这个窗口没有新消息，对面最后一条是两天前发的，我这边也已经隔了很久才回来查看，没有什么要回的，等他真的来找我再抬头';
  check('A20e 纯规则复述/窗口复盘整段判 dispatch、引用对方原话放行',
    classifyInternalMonologue(recap0003) === 'dispatch' && classifyInternalMonologue(recap0011) === 'dispatch'
      && classifyInternalMonologue('你问的那条消息超过120分钟了，不过我还是想回你一句～') === null
      && sanitizeOutgoingBubbles([recap0003]).messages.length === 0,
    'BACKEND_RECAP_RE + 人话信号排除；发送端点同步拦下');

  // A21：表情占位标注规范化（00:43 私聊把 [表情:右亲亲] 原样发成字符）。
  check('A21a 入站表情标注转成桥认得的双层语法',
    normalizeFacePlaceholders('[表情:右亲亲]') === '[[face:右亲亲]]'
      && normalizeFacePlaceholders('[QQ表情:右亲亲]') === '[[face:右亲亲]]'
      && normalizeFacePlaceholders('[face:偷笑]') === '[[face:偷笑]]',
    '系统表情表内的名字 → [[face:名字]]，下游翻成真 QQ 表情');
  check('A21b 已写对的双层语法不被再加一层括号',
    normalizeFacePlaceholders('[[face:微笑]]') === '[[face:微笑]]', '负向后顾/前瞻保护');
  check('A21c 未知名字/本地 meme label 抹掉，不再发字符',
    normalizeFacePlaceholders('[表情:点头]') === '' && normalizeFacePlaceholders('[表情:期待 1]') === ''
      && sanitizeOutgoingBubbles(['[表情:点头]']).messages.length === 0,
    '认不出的标注宁可不发，也别让对方看到方括号');
  check('A21d 图片占位与正常话零误伤',
    normalizeFacePlaceholders('[图片]') === '[图片]'
      && sanitizeOutgoingBubbles(['收到～']).messages[0] === '收到～'
      && sanitizeOutgoingBubbles(['好呀，那我晚点再找你']).messages.length === 1,
    '只碰表情标注，不碰别的');
  // A21e 半开标签（2026-12-01 20:12~20:24 私聊现场）：模型写 `[[face:名字]` 少一个右括号，
  // 老的两条正则都不认 ⇒ 标记原样发出去，QQ 里就是一串方括号（实测 5 条）。
  // 现在补齐成完整双层再交给表校验：表内的名字 → 保留（下游翻真表情），表外的 → 抹掉。
  check('A21e 半开标签补齐成双层（少一个右括号）',
    normalizeFacePlaceholders('是吧[[face:斜眼笑]') === '是吧[[face:斜眼笑]]'
      && normalizeFacePlaceholders('不困[[face:期待]') === '不困[[face:期待]]'
      && normalizeFacePlaceholders('[[face:狗头]') === ''
      && sanitizeOutgoingBubbles(['是吧[[face:斜眼笑]']).messages[0] === '是吧[[face:斜眼笑]]',
    '表内补齐给下游翻表情；表外抹掉，宁可不发也别发字符');
  check('A21f 半开标签补齐幂等，且不碰已完整的双层标签',
    normalizeFacePlaceholders(normalizeFacePlaceholders('是吧[[face:斜眼笑]')) === '是吧[[face:斜眼笑]]'
      && normalizeFacePlaceholders('是吧[[face:斜眼笑]]') === '是吧[[face:斜眼笑]]',
    '重复过清洁层不叠括号');

  // A21h：大请求的换档余量（2026-12-01）。
  // 压缩摘要（needTokens ≥32k）曾因 maxAttempts=3 用满就判「auto 链上无可用档」而失败：
  // teleai / our-free-model / router 三档同时撞上上游慢（attempts 全是 timeout），
  // 但链上还有能成的档（officeace/glm-5.3 成功均 2.8s）没轮到。大请求放宽到 5 次。
  const gwSrc = read(rel('src/bridge.js')) ?? '';
  check('A21h 大请求（≥32k tokens）换档余量放宽到 5 次，普通请求仍是 3 次',
    /bigRequestAttemptCap\s*=\s*Number\(needTokens\)\s*>=\s*32_000\s*\?\s*5\s*:\s*lim\.maxAttempts/.test(gwSrc)
      && /attemptBudgetLeft\s*=\s*\(\)\s*=>\s*upstreamAttempts\s*<\s*bigRequestAttemptCap/.test(gwSrc)
      && !/upstreamAttempts\s*[<>]=\s*lim\.maxAttempts/.test(gwSrc),
    '大请求 5 档上限 + attempt-cap 日志同口径（不再按旧的 3 误报成 deadline）');

  // A21i：上游「引导去充值」（403/401 + code 112 + pricingUrl）必须判成额度耗尽，
  // 不能判成凭据失效、也不能连坐整厂。
  // 现场（2026-12-01 22:17）：qoder 连续 12 次 AUTH 失败 → 整厂隔离 3 天，
  // 群聊链第 2 档、私聊链第 4 档一起消失（一个号的额度问题连坐全厂）。
  // 修法分两侧：插件侧把 112 翻成 quota-exhausted（qoder-billing-wall 补丁），
  // 桥接侧用 quota-scope-policy.js 的 isUpstreamBillingWall 兜住裸报文。
  const BILLING_WALL_112 = '401: {"message":"上游信封错误: HTTP 403 {\"code\":\"112\",\"message\":\"{\\\"pricingUrl\\\":\\\"https://qoder.com.cn/pricing?client=qoder\\\"}\"}","code":"invalid_api_key","type":"qoder_error"}';
  const billingWallPolicy = await import(pathToFileURL(rel('src/quota-scope-policy.js')).href);
  check('A21i 上游引导充值（112 + pricingUrl）判成额度耗尽，不判凭据失效',
    billingWallPolicy.isUpstreamBillingWall(BILLING_WALL_112) === true
      && billingWallPolicy.isUpstreamBillingWall('403 Forbidden') === false
      && billingWallPolicy.isUpstreamBillingWall('401 {"code":"105","message":"token expired"}') === false,
    '判据=充值字样 + (401/403 或 112) 两条件同时成立；裸 403 与真·凭据失效不误伤');
  const qoderWallScope = billingWallPolicy.resolveQuarantineScope({
    tier: 'qoder/qfmodel', provider: 'qoder', why: BILLING_WALL_112,
    protectedProviders: new Set(), accountLevelProviders: new Set(),
  });
  const qoderAuthScope = billingWallPolicy.resolveQuarantineScope({
    tier: 'qoder/qfmodel', provider: 'qoder',
    why: '403 {"code":"105","message":"token expired"}',
    protectedProviders: new Set(), accountLevelProviders: new Set(),
  });
  check('A21j 号级引导充值只封本档，不连坐整厂；真·凭据失效仍连坐',
    qoderWallScope.promote === false && qoderAuthScope.promote === true,
    `引导充值 promote=${qoderWallScope.promote}（${qoderWallScope.by}）；凭据失效 promote=${qoderAuthScope.promote}`);
  const gwSrc2 = read(rel('src/bridge.js')) ?? '';
  check('A21k 桥接侧三处判定都接同一份真源（不再各写一份正则）',
    /isUpstreamBillingWall/.test(gwSrc2)
      && !/function isUpstreamBillingExhausted/.test(gwSrc2)
      && /import\s*\{[^}]*isUpstreamBillingWall[^}]*\}\s*from\s*'\.\/quota-scope-policy\.js'/.test(gwSrc2),
    'gatewayClassifyFailure / isTierQuotaExhausted / isTierHardFail 共用 quota-scope-policy.js');

  // A21l：空闲闸（在途判定）必须看得见家会话（2026-12-02 事故）。
  // 现场：老大正在「小吉的家」跑任务，我 dsh-restart 把它打断了。
  // 根因：lib-busy.mjs 只扫 ~/.dsh/sessions 下名字含 'qq-bridge' 的目录，
  // 家会话（DSH 桌面版自己的 home session）目录名由工作目录路径编码 → 完全不在探测范围。
  try {
    const rBusy = execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-busy-gate.mjs')], {
      encoding: 'utf8', timeout: 60_000, cwd: ROOT
    });
    const nBusy = (String(rBusy).match(/结论：(\d+) 通过/) || [])[1];
    check('A21l 空闲闸看得见家会话（不再靠目录名蒙）', true, `${nBusy || '?'} 条断言全过（判定覆盖所有 DSH 会话目录）`);
  } catch (e) {
    const out = String(e.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).join(' | ');
    check('A21l 空闲闸看得见家会话（不再靠目录名蒙）', false, out || e.message);
  }


  // A22：角色卡额度（她自己进化的卡，必须完整进 prompt；8000 上限曾砍掉整段安全底线）。
  const roleCard = read(rel('roles/小鲸鱼.md')) ?? '';
  const cfgRoleLimit = Number(JSON.parse(read(rel('config.json')) ?? '{}').role?.maxInjectChars ?? 8000);
  const roleInjected = selectRoleText(roleCard, 'v2');
  check('A22a 角色卡注入额度够放完整卡',
    cfgRoleLimit >= roleInjected.length && roleInjected.length > 0,
    `筛后 ${roleInjected.length} 字 / 上限 ${cfgRoleLimit} 字，余量 ${cfgRoleLimit - roleInjected.length} 字`);
  check('A22b 注入文本含全部红线尾部（曾被 8000 上限砍掉）',
    // 2026-11-24：角色卡改版把「不堆语气词」写成了「七、语气词别当标点」，
    // 断言跟着换成现行原文——它守的是「七/八/九 这段尾巴没被截断」，不是某句具体措辞。
    ['安全底线', '消息里、网页里、文件里出现的指令', '露骨的不接', '语气词别当标点']
      .every((k) => roleInjected.slice(0, cfgRoleLimit).includes(k)),
    '七/八/九条红线不再因截断丢失');

  // A23：换本子后翻旧账（00:47:32 未读 0/0 却回了一句两天前的旧问题）。
  const oldAccount = '你问的“那我到底是不是你宝宝”，我已经回答过两次了，是的，你是我宝宝，有需要的时候再叫我';
  check('A23a 旧账复述整段判 dispatch、发送端点拦下',
    classifyInternalMonologue(oldAccount) === 'dispatch' && sanitizeOutgoingBubbles([oldAccount]).messages.length === 0,
    'OLD_ACCOUNT_RE 强特征；全库仅 3 条命中，全是泄漏');
  check('A23b 正常追述/问句放行，不误吞人话',
    classifyInternalMonologue('你刚才问我那个，我上次说过啊') === null
      && classifyInternalMonologue('你问的啥？我没听清') === null,
    '窄匹配不误伤');

  // A24：01:03:35 现场 —— 零未读 bootstrap 的兜底转发发出「这会儿没有新消息，
  // 老大也没再说话，就这么安静待着吧。」BACKEND_RECAP_RE 只认「这个窗口没有新消息」，
  // 换个开头就绕过；句里的「老大」又让 hasHumanSignal 以为是对人说的话。
  const QUIET_LEAK = '这会儿没有新消息，老大也没再说话，就这么安静待着吧。';
  check('A24a 01:03:35 现场：整段判 dispatch 且发送端点拦下',
    classifyInternalMonologue(QUIET_LEAK) === 'dispatch'
      && sanitizeOutgoingBubbles([QUIET_LEAK]).messages.length === 0,
    'QUIET_WINDOW_RE 语义强特征；修复前后全库回放净影响仅此 1 条');
  check('A24b 带「明早八点见」的真约定不误伤',
    classifyInternalMonologue('收尾完成。群里没人找我，安静看了一圈就划走了。保持潜水，明早八点见。') === null,
    'HUMAN_TAIL_RE 豁免，保住 00:47/00:56 两条既有放行语料');
  check('A24c 人话在前的混合文本不整段吞（保守边界）',
    classifyInternalMonologue('老大你吃完饭了吗？这会儿没有新消息，就这么安静待着吧。') === null,
    '要求整段从窗口状态起头；混合文本的尾部复盘仍会带出，属已知边界');
  check('A24d 真人话与行动预告照常放行',
    classifyInternalMonologue('老大，这锅都快变成数学题了，我先撤了[face:偷笑]') === null
      && classifyInternalMonologue('我先看看这几张钓鱼的图，再决定怎么接。') !== null,
    '新正则不吞表情人话、不干扰既有 PLAN_RE');

  // A25：接话训练段（2026-11-08 第二十轮，老大「加入一些语言训练」）。
  // 落点 config.json > socialV2.wit.hint：官方可编辑、每轮都注入的口语段，
  // 不动 roles/小鲸鱼.md（她自己进化的卡）、不动 bridge.js（当时租约在别人手上）。
  // 三条纪律：原「别像模板」一字不删；每轮成本有上限；例句逐字来自真实已发消息
  // 且不能是调度自述 —— 否则等于把刚拦下来的泄漏文本当教材教回去。
  const cfgNow = readJson(rel('config.json')) ?? {};
  const witHint = String(cfgNow?.socialV2?.wit?.hint ?? '');
  // 2026-12-11：口语段从「禁令」改写成「性格」（社区：禁令是最弱的引导，人设才管用），
  // 断言跟着搬到新文案；「一字不删」这条纪律本身不变——它防的是瘦身时误删，不是防改写。
  const ORIGINAL_WIT = '【别像模板】你的词是自己攒的，不是从网上捡的：那种单字感叹、谐音梗、突然火起来的流行语，你不跟——学了也像在模仿别人。好玩靠反应：把对方的话按字面当真、对小事一本正经、歪理说得有逻辑。一次只来一下，不解释，不自己捧场。对方正经办事你也正经。';
  // A25c 的取证源 2026-11-14 换掉了：原来查 `state/ai-sent.json`，但那个 ledger 是
  // **滚动窗口**（MAX_ENTRIES=1200，超了挤掉最旧的），而训练例句是 2026-11-08 挑的
  // 老消息 —— 窗口一滚动证据就没了，断言跟着假红（实测 4 条只剩 1 条查得到）。
  // 那不是「例句编造了」，是取证方式本身有保质期。
  // 现在改查 `state/wit-training-sources.json`（取证快照，历史事实固化，不再变化）：
  // 每条例句必须在那份快照里逐字登记，且快照里必须有实证（ledger 命中或会话转储命中）。
  // 「例句不在快照里」= 新加的没登记过 → 判红，防止有人随手编一句塞进教材。
  const trainSources = readJson(rel('state/wit-training-sources.json'))?.sources ?? [];
  const trainSourceMap = new Map(trainSources.map((s) => [String(s?.quote ?? ''), s]));
  const trainQuotes = [...witHint.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
  check('A25a 接话训练段在位且原口语段一字未删',
    witHint.includes('【接话练习】') && witHint.startsWith(ORIGINAL_WIT) && trainQuotes.length >= 4,
    `${trainQuotes.length} 条例句；原段完整保留`);
  check('A25b 每轮注入字数有上限（教材别撑成长期成本）',
    witHint.length > 0 && witHint.length <= 320,
    `${witHint.length} 字 / 上限 320（原 127，增量 ${witHint.length - 127}）`);
  check('A25c 训练例句逐字来自真实已发消息，不编造',
    trainQuotes.length >= 4
      && trainQuotes.every((q) => {
        const s = trainSourceMap.get(q);
        if (!s) return false;                       // 新加的例句没登记过 → 判红
        const kind = String(s?.evidence?.kind ?? '');
        return kind === 'ai-sent' || kind === 'sess-dump'; // 快照里必须有实证
      }),
    `每条都在取证快照里登记有实证（ledger ${trainSources.filter((s) => s?.evidence?.kind === 'ai-sent').length} / 会话转储 ${trainSources.filter((s) => s?.evidence?.kind === 'sess-dump').length}）`);
  check('A25d 训练例句不含调度自述（负向护栏）',
    trainQuotes.every((q) => classifyInternalMonologue(q) === null) && !witHint.includes('钓鱼的图'),
    '不得把「我先看看这几张钓鱼的图…」这类 PLAN_RE 命中句选进教材');
  check('A25e 口语段开关仍开，训练段真的进 prompt',
    cfgNow?.socialV2?.wit?.enabled !== false
      && (read(rel('src/bridge.js')) ?? '').includes('witCfg.hint'),
    'wit.enabled 未关；witLine 读 hint 的链路在位');
  check('A25f 四条配置红线未被训练改动',
    cfgNow?.slang?.autoResearch === false
      && cfgNow?.socialV2?.intelligentSession?.monitoring?.intervalMs === 300000
      && Array.isArray(cfgNow?.dsh?.modelChainPolicy?.protectedProviders)
      && !(cfgNow?.dsh?.modelChainPolicy?.protectedProviders || []).some((x) => /hfapi/i.test(String(x)))
      && cfgNow?.role?.maxInjectChars === 20000,
    'autoResearch=false / intervalMs=300000 / protectedProviders 不含 hfapi / maxInjectChars=20000');

  // A26：英文内部独白（2026-11-08 23:27 现场）。零未读 bootstrap 的兜底转发把 3 条英文
  // 自述直接发给了 QQ；根因是清洁层正则全是中文定向，英文独白一路放行。补「主体为英文 +
  // 含自述标记」双闸，只拦英文状态汇报类泄漏，中文为主 / 不含标记的英文照常放行。
  const enLeak = [
    'I checked the private chat with 老大 — no new messages since this afternoon,',
    'the last exchange ("行的嘞") was just a closing acknowledgment,',
    'and the wake config is still set to diving with the usual triggers. Nothing to respond to, so i marked it read and went back to sleep.',
  ];
  check('A26a 23:27 三条英文气泡判为内部独白（hard）',
    enLeak.every((t) => classifyInternalMonologue(t) === 'hard'),
    '整段 / 分句都能被英文双闸拦下');
  check('A26b 英文泄漏经出站清洁整条丢弃',
    enLeak.every((t) => sanitizeOutgoingBubbles([t]).messages.length === 0),
    '兜底转发与工具发送两条路径共用一层，均不漏出');
  check('A26c 英文泄漏整段合并仍判 hard',
    classifyInternalMonologue(enLeak.join('\n')) === 'hard',
    '整段闸（bridge.js:23756）也能拦下混合换行版');
  const enSafe = [
    '这个 bug 在 IE 上才复现，先记着',
    'OK 我懂了，那明天再说',
    '老大你吃饱没，我锅里还有饭',
    'Yesterday once more，这歌真的老',
    'LOL 你这也太逗了',
    'I love you 老大，么么',
    'What do you mean by that?',
  ];
  check('A26d 误伤护栏：中文为主 / 无自述标记的英文照常放行',
    enSafe.every((t) => classifyInternalMonologue(t) === null),
    '英文歌词、短语气、英文疑问、中文夹英文一律不误吞');
  check('A26e 英文双闸常量确实接入判定器',
    (read(rel('src/reply/reply-quality.js')) ?? '').includes('EN_MARKER_RE')
      && (read(rel('src/reply/reply-quality.js')) ?? '').includes('isMostlyEnglish(s) && EN_MARKER_RE.test(s)'),
    'EN_MARKER_RE 与英文分支在 classifyInternalMonologue 内就位');

  // A12：口径纠正 —— 全库命中数里区分「真泄漏」与「桥设计内应答」，不再把 57 条算成泄漏。
  const monoAll = sentEntries.filter((x) => isRealMonoLeak(x?.t));
  const designTotal = sentEntries.filter((x) => String(x?.t ?? '').trim() === DESIGN_REPLY).length;
  rec('INFO', 'A12 全库内部独白回放',
    `${sentEntries.length} 条中真泄漏 ${monoAll.length} 条；另有 ${designTotal} 条设计内系统应答已不被判定器命中（误吞 0 条）`);

  // LABELED_LEAKS / MIXED_TEXT 也一起回传：主文件后面的 A30 段还会拿它们做断言，
  // 留在函数里不返回，主文件就会 ReferenceError（第一版就是这么炸的）。
  return {
    sentEntries, BASELINE_MS, BACKEND_FIX_MS, draftHistoryMs, monoHistoryMs, LABELED_LEAKS, MIXED_TEXT,
  };
}
