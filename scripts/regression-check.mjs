#!/usr/bin/env node
/**
 * qq-bridge 手动回归检查（2026-11-05 建立）
 *
 * 定位：把「改完靠人工观察 1–2 天」变成一条命令能复现的量化结论。
 * 对应图书馆 QQ微信桥接 项目卡的「最弱两维：可回归 / 可追溯」。
 *
 * 纪律（别改坏它）：
 *   - 手动触发，**不常驻、不写任何文件、不重启、不调写接口**，唯一网络动作是纯读 /api/socialV2/states。
 *   - consoleToken 只在内存里用，绝不打印；任何情况下都不输出密钥内容。
 *   - FAIL 会让退出码变 1，WARN/INFO 不会（桥没起 ≠ 回归失败）。
 *
 * 用法：
 *   node scripts/regression-check.mjs                # 人类可读
 *   node scripts/regression-check.mjs --json          # 机器可读，便于以后接 CI
 *   node scripts/regression-check.mjs --since=2026-11-05T21:35:00+08:00
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
// 只留主文件还在用的：A 段那批判定函数已经跟着搬到 regression-check-replay.mjs 了，
// 留在这里就是「import 了但没人调用」，eslint 会逐条报 unused。
import { looksLikeDrafting, classifyInternalMonologue, stripDispatchNarration, sanitizeOutgoingBubbles, mergeShortBubbles, normalizeFacePlaceholders } from '../src/reply/reply-quality.js';
import { runReplay, makeIsRealMonoLeak } from './regression-check-replay.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();
const JSON_OUT = process.argv.includes('--json');
const sinceArg = process.argv.find((a) => a.startsWith('--since='));
// 号与白名单 key 不写死（2026-13 出口闸）：真值放 config.json（不进 git/镜像）。定义在下方辅助函数之后。
// 桥对群友 / 命令的硬性安全应答，不经过模型；全库 57 次真实触发，不算泄漏。
const DESIGN_REPLY = '管理命令仅管理员可用。';

const results = [];
// J1（harness 注入自检）失败 → 后续由同一根因带出来的红降级为「派生」：仍打印、仍可追溯，
// 但不再重复计入 FAIL 数与退出码（同一次故障只报一次红）。
let j1Failed = false;
const rec = (level, name, detail) => results.push({ level, name, detail });
const check = (name, ok, detail) => {
  if (ok) return rec('PASS', name, detail);
  if (j1Failed) return rec('FAIL_DERIVED', name, '派生（同根因见 J1）：' + detail);
  return rec('FAIL', name, detail);
};
const rel = (p) => path.join(ROOT, p);
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const readJson = (p) => { try { return JSON.parse(read(p)); } catch { return null; } };
const count = (text, re) => (text.match(re) ?? []).length;
// 已摘除的旧号 / 期望的白名单会话 key：真值在 config-tools.json（不进 git 与镜像），
// 兼容旧位置 config.json；缺配置时相关断言自动放行。
const REG_CFG = { ...(readJson(rel('config.json')) || {}), ...(readJson(rel('config-tools.json')) || {}) };
const REMOVED_QQ = String(REG_CFG.removedQQ || process.env.REMOVED_QQ || '');
const ALLOWED_KEYS = Array.isArray(REG_CFG.regressionKeys) ? REG_CFG.regressionKeys : [];
const maxAt = (arr) => arr.reduce((m, x) => Math.max(m, Number(x?.at) || 0), 0);
const fmtMs = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toLocaleString('zh-CN') : '无历史样本');

// 基线推导 + A 段回放已搬到 scripts/regression-check-replay.mjs（2026-12-17，原文件 1548 行撞线）。
// 它返回的 sentEntries 要接着给 D 段（真实已发消息）用，不能只当临时变量扔掉。
const replay = await runReplay({ check, rel, read, readJson, rec, DESIGN_REPLY, sinceArg, maxAt, fmtMs });
const { sentEntries, BASELINE_MS, BACKEND_FIX_MS, LABELED_LEAKS, MIXED_TEXT } = replay;
// D 段（真实已发消息）还要用同一条「是不是真独白泄漏」判定，从 replay 模块拿，别抄第二份。
const isRealMonoLeak = makeIsRealMonoLeak(DESIGN_REPLY);

// ── B · 结构断言：防止后续改动手滑删掉已修的硬闸 ─────────────────────
// 2026-12-16：结构断言改为在「src 全量」合并文本上查——拆大文件后内容散到
// console-routes-* / memory-domain / prompt-templates 等模块，只读 bridge.js 会假红。
const bridge = fs.readdirSync(path.join(ROOT, 'src'))
  .filter((f) => f.endsWith('.js'))
  .map((f) => read(rel(`src/${f}`)) ?? '')
  .join('\n');
const guard = read(rel('scripts/config-guard.mjs')) ?? '';

// A27：落地零未读兜底转发闸 + 收敛「分两次回」（2026-11-08 第二十二轮，老大授权）。
// ① 兜底转发闸：零未读 bootstrap 时模型「只写正文没调工具」几乎必然是内部自述
//    （23:27 私聊内联未读 0/0 写了三段英文自述被兜底直发），零未读 → 不兜底转发。
// ② 分两次回：模型把一句闲聊拆成 2~3 条短气泡（间隔 ~1s）发出，用户感知为「发了两次」；
//    收敛 prompt（MULTI_MSG_HINT 默认一条气泡说完、最多 2 条）+ 工程合并（mergeShortBubbles
//    把相邻短句并成单条，长回复/表情/图片不受影响）。
check('A27a 兜底转发闸：零未读不兜底转发正文',
  bridge.includes('(!Array.isArray(stTurnPre?.unread) || stTurnPre.unread.length > 0)'),
  '兜底 if 加「有未读才转发」；拿不到会话状态时放行（异常路径不吞正常回复）');
check('A27a2 兜底闸不得引用未定义的 st',
  !/&& \(st\.unread\.length > 0\)/.test(bridge),
  '本作用域只有 stTurnPre，写 st 会抛 ReferenceError 打断事件流（00:30:00 已实锤）');
// 注意：合并默认关闭（merge=false），只有 send-message / send-burst / 兜底三条发送路径传 merge:true。
// 所以这里测合并必须显式传 { merge: true }，否则测的是「清洁层默认行为」而非发送行为。
// 2026-11-17 18:55 口径最终版（老大：「还是有短句缝合现象」）：出站**彻底不做短句合并**，
// 模型给几条就发几条；节奏交给条间间隔与提示词。mergeShortBubbles 仍作为纯函数保留
// （离线/显式调用），但 sanitizeOutgoingBubbles 不再自动并。两条一起锁：
// ①出站路径不缝合；②纯函数本身没被删坏（别为了「不缝合」把能力和实现一起删掉）。
check('A27b 出站不再合并短气泡（模型给几条发几条），纯函数保留',
  sanitizeOutgoingBubbles(['喊两遍，怕我不放你走啊', '去躺吧', '碗我收着了，明天热热的分你一口'], { merge: true }).messages.length === 3
    && mergeShortBubbles(['去躺吧', '碗我收着了']).length === 1,
  '2026-11-17 18:55 后 merge 开关不再缝合（旧「三条并一条」断言已作废）；mergeShortBubbles 单测仍须通过');
check('A27c 默认不合并：merge=false 仍是 3 条（不破坏去重类断言）',
  sanitizeOutgoingBubbles(['喊两遍，怕我不放你走啊', '去躺吧', '碗我收着了，明天热热的分你一口']).messages.length === 3,
  '默认关闭，A18/A20 去重断言的前提不被改动');
check('A27d 长回复不与短句合并（避免变墙）',
  sanitizeOutgoingBubbles(['这是一段明显比较长的回复超过二十个字讲完一件事再说下一句', '去躺吧'], { merge: true }).messages.length === 2
    && sanitizeOutgoingBubbles(['第一条较长的回复超过二十个字所以它是长句', '第二条较长的回复也超过二十个字另起一句'], { merge: true }).messages.length === 2,
  '单条 >18 字不参与合并；两条长句不会被拼成一堵墙');
check('A27e 表情/图片/换行不参与合并',
  sanitizeOutgoingBubbles(['[[face:偷笑]]', '你吃饱没', '[[face:微笑]]'], { merge: true }).messages.length === 3
    && sanitizeOutgoingBubbles(['带换行的第一条\n第二行', '短句'], { merge: true }).messages.length === 2,
  '表情标记独立成条、含换行的气泡不被并进相邻短句');
// 2026-11-16 口径二次改：老大要的是「自己说话足够合理和真实」，不是「默认一条」也不是
// 「最多 2 条」—— 条数交给模型按内容判断，桥接不再硬截（maxBubbles* = 0 即不限）。
// 旧断言把「默认一条 / 最多 2 条」写死，改口径后恒 false，属测试钉住过时事实（本轮修复）。
check('A27f 分条 prompt 是「长句短句随内容自然、条数不设上限」',
  bridge.includes('按内容自然来') && bridge.includes('**条数不设上限**'),
  '2026-11-17 文案改成「发消息长句短句都正常，按内容自然来」；「条数不设上限」不变');
check('A27f- 旧「默认一条 / 一次最多 2 条」文案已清除（防止两条口径并存互相抵消）',
  !bridge.includes('发消息默认**一条气泡说完**') && !bridge.includes('**一次最多 2 条**'),
  '并存会让模型收到自相矛盾的指令');
// 2026-12-16：气泡路径已拆到 console-routes-* 与 social-send-gate；这条只在这些发送文件里数，
// 不能拿全量 src（模型链里也有 merge: true，会数成 6）。
const sendSrc = ['bridge.js', 'console-routes-send-unified.js', 'console-routes-social-send-burst.js', 'console-routes-social-send-message.js', 'social/social-send-gate.js']
  .map((f) => read(rel(`src/${f}`)) ?? '').join('\n');
check('A27g 三条批量发送路径都开了 merge，单条路径必须不开',
  (sendSrc.match(/sanitizeOutgoingBubbles\(/g) || []).length === 4
    && (sendSrc.match(/merge: true/g) || []).length === 3
    // 12-02 按关键片段匹配而不再钉死整行/行号（曾因加参数/挪行号误报）。
    && /sanitizeOutgoingBubbles\(\[message\], \{ maxBubbles: 1, maxChars, merge: false[,\s}]/.test(sendSrc),
  '三处批量路径 merge: true；第 4 处 /api/send/* 单条路径 merge: false（单条无需合并，开了会改动去重语义）');
// 2026-11-08 23:5x 现场误伤：「我先睡了」被 classifyInternalMonologue 判 dispatch、
// 整条清空不发（用户视角＝消息凭空消失）。根因是 DISPATCH_PHRASE_RE 里裸收了
// 「先睡了 / 去睡了」——真人天天说的告别句被当成后台调度词。修法是把这两个词移出词表，
// 其余调度词（划走/潜水/收尾/插话…）一个不动。下面两条把口径钉死：
//   A27h 锁「人话放行」；A27i 锁「真调度自述照旧拦」，防止后人为了放行而把整条正则删了。
check('A27h 「我先睡了 / 我去睡了」是正常告别，不得被当内部独白吞掉',
  ['我先睡了', '我去睡了', '我先睡了，碗我收着了', '晚安我先睡了', '我先睡了哦～']
    .every((t) => classifyInternalMonologue(t) === null && sanitizeOutgoingBubbles([t]).messages.length === 1),
  '两词已移出 DISPATCH_PHRASE_RE；含它们的短句原样发出，不被 dropped');
check('A27i 真调度自述仍整段拦下（放行短句没放宽判定口径）',
  ['这会儿没有新消息，老大也没再说话，就这么安静待着吧。',
    '已处理完大叔的旧消息，已标记为已读并保持潜水模式。',
    '这轮聊了几句雪水泡饭的梗——先接了火盆那句，又怼了他吃饱还发饭图，对方一直在重复，没新东西可接了',
  ].every((t) => classifyInternalMonologue(t) === 'dispatch' && sanitizeOutgoingBubbles([t]).messages.length === 0),
  '零未读窗口复盘 / 规则复述 / 现场复盘三类照旧整条清空');
// 2026-11-09 群里「图片怎么又发成字符了」：模型照着入站格式把 `[图片]` 写进 messages 数组，
// 群里连着十几轮「成功 2/2 条」，第二条就是纯文字「[图片]」（11-05 15 条 / 11-08 14 条，
// 全在 group:<group-id>）。清洁层整条丢弃这类占位符；句子里顺嘴提到的不动，避免误吞正常话。
check('A28a 整条只为媒体占位符的气泡不再发出',
  ['[图片]', '[表情]', '[语音]', '[视频]', '[文件]', '[CQ:face,id=1]', '[图片][图片]', '  [图片] ']
    .every((t) => sanitizeOutgoingBubbles([t]).messages.length === 0),
  '29 条历史 [图片] 全拦下，对方不会再看到三个字');
check('A28b 占位符跟在正常文字后 → 只留文字',
  JSON.stringify(sanitizeOutgoingBubbles(['锅沿交给你了', '[图片]']).messages) === JSON.stringify(['锅沿交给你了']),
  '群里「成功 2/2 条」的第 2 条被丢掉，正文照发');
check('A28c 句子中间的占位符不误吞',
  sanitizeOutgoingBubbles(['我发了[图片]给你']).messages.length === 1,
  '只认整条占位符，正文里提到的照样发');
check('A28d prompt 已禁止拿占位符代替发图',
  bridge.includes('这类方括号标记写进 messages 当占位符'),
  '治本在提示层：要发表情走 qq_send_meme，要发图走 generate+send');
// 2026-11-09 00:40 老大：「私聊让他一次读多条再一起回，别老是断开二次回复」。
// 实测连发间隔 17~35 秒，而配置里的私聊防抖窗口是 3000ms —— 等于没开，每句单独唤醒，
// 于是「我说第一句他回一句，说完第二句他又回一句」。窗口调到 20s（与群聊 batchWindowMs 同档）。
// 配置类断言（A29a/A29b）在 C 区，因为 cfg 要等 config.json 读进来才有。
check('A29c 代码默认窗口与配置同档（10s）',
  bridge.includes('privateBatchWindowMs) || 10000'),
  'config 缺失时不能退回旧的 3s 小窗口');
check('A29d 回合结束补发按「消息到达时间」算剩余等待，不重新数满窗口',
  ((read(rel('src/bridge.js')) ?? '') + (read(rel('src/memory/memory-domain.js')) ?? ''))
    .includes('deferMs: Math.max(2000, privateBatchWindowMs() - (now - best.at))'),
  '否则用户在 AI 思考期间发完就停，还要再干等一个整窗口，体感是回完一半又卡住');

// ── A30 · 追本溯源：群聊泄露 / 私聊重复回 / 任务堆积是同一条误判链 ──────
// 现场硬证据（tool-calls.jsonl，session-7f2857da…）：21:02:41 mark_read 被「醒了就要
// 出声」闸门拒 → 21:03:32 带 allowSilent=true 成功（模型显式声明这轮不说话）→
// 21:03:50 桥却把它的场景复盘正文兜底转发 3 条到群里。桥只因「没调发送工具」就
// 判定成「模型忘调工具」，替它发了正文；同一误判还让私聊收尾后 emptyTurn 重投、
// 让 deliveredTurn=true 触发折叠补发，积压后回复错位。文本判定器历史上补了 6 轮
// 仍拦不住「像人话的场景复盘」，所以主防线必须是**回合工具意图 / 能力状态**。
// 2026-12-16：两张 Map 已搬进 src/app-state.js，bridge 里只剩取引用；针跟着改成引用行。
check('A30a 回合工具意图按 sessionId 记账（只计成功调用）',
  bridge.includes('const turnToolIntentNames = APP_STATE.tool.turnToolIntentNames')
    && bridge.includes('const pendingIntentToolCalls = APP_STATE.tool.pendingIntentToolCalls')
    && bridge.includes('if (short && !resultError)')
    && bridge.includes('names.add(short)'),
  '被闸门拒掉的 mark_read 不算「已收尾」；按 key 记会跨回合串味');
const fbIdx = bridge.indexOf('const plainOut = mdToPlain(preprocessPaths(stripUnknownFaceTags(rawTurnText)))');
const fbCond = fbIdx > 0 ? bridge.slice(Math.max(0, fbIdx - 2400), fbIdx) : '';
check('A30b 兜底转发契约：调过任何 QQ 工具的回合一律不代发正文',
  fbCond.includes('&& !turnAnyTool') && fbCond.includes('&& !turnVoided')
    && bridge.includes('const turnAnyTool = turnTools.size > 0'),
  '「模型忘调工具」的可判定边界＝这回合一个工具都没调；调过就是有意图，正文按定义是独白');
check('A30c 模型显式收尾后不纠偏重投',
  bridge.includes('&& !turnClosedByTool;')
    && bridge.includes('const CLOSE_TOOL_RE = /^qq_(mark_read|set_wake_config)$/'),
  '私聊「发完表情本该收尾却又回一次」＝ mark_read 后仍 emptyTurn 重投');
check('A30d 回合作废链路齐全（工具面掉线 / 会话退役）',
  ['voidedTurnSessions', 'markTurnVoided(', "markTurnVoided(sessionId, '会话退役/换本子')",
    '工具面掉线：', '|| !isCurrentSession(key, frame.sessionId)'].every((s) => bridge.includes(s)),
  '作废后跳过兜底转发 / 重投 / 补确认已读 / 回放唤醒原因，掐断 21:00 空转积压');
check('A30e 旧未读已有更晚我方回复 → 直接标读、不重投',
  bridge.includes('const alreadyReplied = newestDeliveredAt > 0')
    && bridge.includes('跳过纠偏重投（防重复回）'),
  '20:46 换本子后旧消息重新内联 9/9 → 20:48 又回一次，靠历史去重堵住');
check('A30f 出站终判只作纵深防御，不把主防线退回文本判定',
  bridge.includes('const mixedDraft = salvageLong && stricter')
    && bridge.includes('靠文本猜不出意图'),
  '现场三条样本 mono=null 且「像人话」，出站复判全部放行，已证明文本判定走到头');

const memScript = read(rel('scripts/build-memory-library.mjs')) ?? '';
const markers = [
  ['出站幕后话硬闸', 'META_NARRATION_LINE_RE'],
  ['每轮文字读写约束', 'TEXT_IO_LINE'],
  ['打草稿判定已引入', 'looksLikeDrafting,'],
  ['兜底路径挂归因判定', 'classifyInternalMonologue(rawTurnText)'],
  ['快照旧账过滤', 'isSelf && looksLikeDrafting'],
  ['wait 出口令牌口径', "tokenCanReadSession(key, req.headers['x-agent-token'])"],
  ['离线队列合并', '[队列合并]'],
  ['加载层白名单准入', 'skippedNotAllowed'],
  ['热重载清理失效会话', '[会话准入]'],
  ['零工具拦截日志带归因', '正文判定为内部独白（'],
  ['归因分类已引入', 'classifyInternalMonologue,'],
  ['出站收口挂归因判定', 'classifyInternalMonologue(joined)'],
  ['出站净化写归因日志', '整段判定为内部独白（'],
  ['同批未读去重（防重复处理）', 'const sameBatch = !!prev && prev.maxSeq === maxSeq'],
  ['已回复巡检补确认已读', '同批未读已回复，巡检补确认已读至 seq'],
  ['混合文本按句摘调度自述', 'stripDispatchNarration(joined)'],
  ['出站摘句写日志', '混合文本按句摘掉'],
  // 2026-11-08 注入侧治本（记忆错乱 / 翻旧账 / 零未读窗口复盘）
  ['换本子尾巴每行带相对时间', 'relativeAgeText(ts, now)'],
  ['尾巴身份词不再用第二人称', "(isMineMessage(m) ? '我方'"],
  ['尾巴包装明写是历史记录', '不是现在有人在找你说话'],
  ['跨私聊注入身份词同口径', "? '我方' : '对方'"],
  ['零未读禁回历史问题硬闸', 'const noNewLine = (unreadCount === 0'],
  // 断言只锁「拼进去了」，不再把后面接什么一起锁死——2026-11-20 加 expressionLine 时
  // 就因为多这一截整条红，而零未读段本身其实好着。
  ['零未读段真的拼进 prompt', '+ noNewLine'],
  ['表达锚点拼在 prompt 最末尾（吃 recency）', 'expressionLine'],
  ['零未读不兜底转发正文（治 23:27 泄漏）', 'st.unread.length > 0)) {'],
  ['进行中话题 24h 过期闸', 'MEMORY_TOPIC_FRESH_MS'],
  ['长期记忆库标相对时间', 'relativeAgeText(newestTs, now)'],
  // 2026-11-08 接话训练：配置里的 hint 必须仍被每轮注入的 witLine 读到，
  // 否则训练段写了也等于没写（哨兵只锁这条链路，不锁具体行号）。
  ['口语段每轮注入且读 hint（训练段生效路径）', 'witCfg.hint'],
];
for (const [name, needle] of markers) check(`B 结构 · ${name}`, bridge.includes(needle), needle);
// 2026-12-18：reply-quality 拆分后，断言源改成「主文件 + 已切出模块」拼接。
// 只认主文件会让搬走的符号假红（本仓的回归是字符串匹配式的，拆分必须同步扩源）。
const replySrc = [read(rel('src/reply/reply-quality.js')), read(rel('src/reply/reply-quality-fold-repeated.js'))].filter(Boolean).join('\n');
// 下列符号在 src/reply-quality.js（不是 bridge.js），单独对 replySrc 做不变量检查。
const replyMarkers = [
  ['强复盘信号正则（场景摘要）', 'DISPATCH_REVIEW_RE'],
  ['段内重复短语折叠', 'foldRepeatedPhrase('],
  ['重叠去重（挡段内循环）', '重叠去重'],
  ['插话负向后顾不误吞正常收尾', '(?<!不)插话了?'],
  ['摘句后残留人话信号判定', 'residualHuman'],
  ['行动预告型打草稿窄正则', 'PLAN_RE'],
  ['发送端点共用清洁层做整段抑制', 'if (classifyInternalMonologue(text))'],
  ['人话信号共用函数（称呼/问句/表情/尾音）', 'function hasHumanSignal('],
  ['纯规则复述/窗口复盘强特征', 'BACKEND_RECAP_RE'],
  ['表情占位标注规范化', 'function normalizeFacePlaceholders('],
  ['旧账复述强特征', 'OLD_ACCOUNT_RE'],
  ['出站清洁接入表情规范化', 'text = normalizeFacePlaceholders(text)'],
  ['零未读窗口复盘语义强特征', 'QUIET_WINDOW_RE'],
  ['零未读复盘不受称呼干扰', 'QUIET_WINDOW_RE.test(s) && !HUMAN_TAIL_RE.test(s)'],
  ['短气泡合并收敛分两次回', 'export function mergeShortBubbles('],
  ['合并只作用于相邻短句不跨长句', 'function mergeShortBubbles('],
];
for (const [name, needle] of replyMarkers) check(`B 结构 · ${name}`, replySrc.includes(needle), needle);
check('B 结构 · 强特征不含桥系统应答', !replySrc.includes("'管理命令仅管理员可用'"),
  '判定器只收模型内部字段，不收桥主动说的话');
check('B 结构 · 守卫不再回写已摘除 QQ', !REMOVED_QQ || (!guard.includes(REMOVED_QQ) && guard.includes('targets: {}')), 'DEFAULT_PROTECT targets 为空');
check('B 结构 · 记忆生成层自带准入', memScript.includes('allowKeys') && (!REMOVED_QQ || !memScript.includes(REMOVED_QQ)), 'allowKeys 在位');
// B · 出站全覆盖（2026-11-06 固本）：所有直连 bot 的文本发送点，
// 前 60 行内必须出现 cleanOutbound —— 防止以后新增发送通道忘了净化。
// 审计结论：全桥 6 处（/api/test-send、sendToQQ、直连分条通道）均已收口，
// 把「已收口」变成不变量，而不是一次性结论。
const bridgeLines = bridge.split(/\r?\n/);
const botTextSends = [];
bridgeLines.forEach((l, i) => { if (/bot\.send(?:Private|Group)Message\(/.test(l)) botTextSends.push(i + 1); });
const uncovered = botTextSends.filter((n) =>
  !bridgeLines.slice(Math.max(0, n - 61), n - 1).some((l) => l.includes('cleanOutbound(')));
check('B 结构 · 直连 bot 发送点全过净化',
  botTextSends.length > 0 && uncovered.length === 0,
  `${botTextSends.length} 处（行 ${botTextSends.join('/')}），未净化 ${uncovered.length} 处`);
check('B 结构 · sendToQQ 内置净化',
// 2026-12-16：sendToQQ 的形参可能跨行，正则原来只认同行 `(...)`，会假红。
  (/function sendToQQ\([\s\S]{0,200}?\)[\s\S]{0,1200}?cleanOutbound\(/).test(bridge), '唯一收口不可裸奔');

// ── C · 配置冻结与残留清零 ─────────────────────────────────────────────
const cfgRaw = read(rel('config.json')) ?? '';
const cfg = readJson(rel('config.json'));
check('C1 性能红线仍冻结',
  cfg?.slang?.autoResearch === false && cfg?.socialV2?.intelligentSession?.monitoring?.intervalMs === 300000,
  `autoResearch=${cfg?.slang?.autoResearch} / intervalMs=${cfg?.socialV2?.intelligentSession?.monitoring?.intervalMs}`);
const allowPriv = (cfg?.allow?.private || []).map(String);
check('C2 私聊白名单', allowPriv.length === 3 && (!REMOVED_QQ || !allowPriv.includes(REMOVED_QQ)) && allowPriv.includes(String(cfg?.ownerQQ)),
  `${allowPriv.length} 个，owner 在位`);
// 2026-11-09 00:0x：「分两次回」的真正主因不在 prompt 常量，而在 config 里这条
// recommendedHint ——它原本写着「一次唤醒可以连发 3~5 条：想说的有几层就发几条，
// 用 messages 数组分开传」，直接把 MULTI_MSG_HINT 的收敛抵消掉。
// 2026-11-16：口径再改一次。老大要的是「自己说话足够合理和真实」——既不要「连发 3~5 条」
// 这种教唆刷屏，也不要「默认一条 / 最多 2 条」这种把几件事硬压成一条的硬截。
// 现在两个 prompt 都写「按内容自然分条、条数不设上限」，上限用 0 表示不限。
// 这条断言锁两件事：不再教连发；不再退回 1~2 条硬截。
const sendHint = String(cfg?.socialV2?.send?.recommendedHint ?? '');
// 2026-11-16 口径：条数不设上限（0 = 不限），交给模型按内容判断。
// 允许「显式设成大值」但绝不允许退回 1~2 条硬截——那会让「几件独立的事」被压成一条。
const capAllowsNatural = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return false;
  return n === 0 || n >= 3;
};
check('C5 发送指引把条数交给模型（不设上限），旧「连发 3~5 条」不再出现',
  sendHint.includes('条数不设上限')
    && !/连发\s*3\s*[~～-]\s*5\s*条/.test(sendHint)
    && !/最多\s*2\s*条/.test(sendHint)
    && capAllowsNatural(cfg?.socialV2?.send?.maxBubblesPrivate)
    && capAllowsNatural(cfg?.socialV2?.send?.maxBubblesGroup),
  `hint 含「条数不设上限」；上限 private=${cfg?.socialV2?.send?.maxBubblesPrivate} / ` +
  `group=${cfg?.socialV2?.send?.maxBubblesGroup}（0 = 不限，>=3 也放行，1~2 视为退回硬截）`);
// 私聊「一次读多条再一起回」：窗口太小（3s）就等于每句各唤醒一次（详见 A29c 上面的现场说明）。
// 口径是防抖——每来一条消息 clearTimeout 重新计时，起点永远是最后一条，所以 10s 足够：连发
// 间隔 <10s 的全部合并，单条静默 10s 就回。断言只拦「退回旧的小窗口 / 关掉防抖」两件事。
check('A29a 私聊防抖窗口不是旧的小窗口（≥8s）',
  Number(cfg?.socialV2?.wake?.privateBatchWindowMs) >= 8000,
  `当前 ${cfg?.socialV2?.wake?.privateBatchWindowMs}ms；低于 8s 时连发仍会被拆成两次回`);
check('A29b 私聊防抖开关默认开启',
  cfg?.socialV2?.wake?.privateDebounce !== false,
  '关掉就等于回到「每句各唤醒一次」');
check('A29e 私聊唤醒是防抖（窗口内再来消息重置计时，见 22482-22492）',
  bridge.includes('私聊合并窗口重置') && bridge.includes('clearTimeout(st.pendingWakeTimer)'),
  '没这道重置就是固定延迟，连发照样被拆两次回');
// config.json 是这些真值的来源（不进 git/镜像），不算"残留"；其余文件里再出现旧号才算脏。
const dirty = [
  'state/social-v2.json', 'state/sessions.json', 'state/ai-sent.json',
  'state/memory-library/by-key.json', 'scripts/config-guard.mjs', 'scripts/build-memory-library.mjs',
].filter((f) => REMOVED_QQ && (read(rel(f)) ?? '').includes(REMOVED_QQ));
check('C3 六处无已摘除 QQ 残留', dirty.length === 0, dirty.length ? dirty.join(', ') : '全 0');
const libKeys = Object.keys(readJson(rel('state/memory-library/by-key.json')) ?? {});
check('C4 记忆分库只含白名单 key', libKeys.length === 4 && (!ALLOWED_KEYS.length || libKeys.every((k) => ALLOWED_KEYS.includes(k))),
  `${libKeys.length} 个 key`);

// ── D · 真实已发消息：修复上线后不许再有打草稿外泄 ─────────────────────
const entries = sentEntries;
const drafts = entries.filter((e) => looksLikeDrafting(String(e?.t ?? '')));
const after = drafts.filter((e) => Number(e?.at) > BASELINE_MS);
check('D1 上线后无新增打草稿外泄', after.length === 0,
  `历史 ${drafts.length} 条（只挡进上下文、未删）/ 基线 ${fmtMs(BASELINE_MS)} 之后新增 ${after.length} 条`);
const lastDraft = drafts.reduce((m, e) => Math.max(m, Number(e?.at) || 0), 0);
rec('INFO', 'D2 最近一次历史泄漏', lastDraft ? new Date(lastDraft).toLocaleString('zh-CN') : '无');
// 11-06 现场：这类泄漏不带打草稿特征，D1 抓不到。单独设一条哨兵，
// 以后只要再漏「整段后台自述」就立刻变红，不必等老大截图。
// 桥对群友 / 命令的设计内应答不算泄漏：即使以后有人把这类词加回词表，
// D3 也不能把正常系统应答误报成「上线后新增外泄」的假红。
const backendLeaks = entries.filter((e) => isRealMonoLeak(e?.t));
const backendAfter = backendLeaks.filter((e) => Number(e?.at) > BACKEND_FIX_MS);
check('D3 内部独白上线后无新增外泄', backendAfter.length === 0,
  `历史真泄漏 ${backendLeaks.length} 条（22:29 / 22:41 / 22:42 三次现场）/ 基线 ${fmtMs(BACKEND_FIX_MS)} 之后新增 ${backendAfter.length} 条`);

// ── E · 日志趋势 ──────────────────────────────────────────────────────
// E0 元断言：统计关键词必须能在 bridge.js 源码里找到。本轮假阴性就是
// 「生产者改了 log 文案、消费者没跟着改」造成的；有了这条，改文案会立刻变红。
const LOG_NEEDLES = [
  ['兜底转发', '已兜底转发'],
  ['零工具回合', '模型只写了正文、没调发送工具'],
  ['内部独白拦截', '正文判定为内部独白（'],
  ['不像人话拦截', '正文不像人话（'],
  ['出站整段拦截', '整段判定为内部独白（'],
];
const staleLogNeedles = LOG_NEEDLES.filter(([, s]) => !bridge.includes(s));
check('E0 日志关键词与源码同步', staleLogNeedles.length === 0,
  `${LOG_NEEDLES.length} 个关键词，源码缺失 ${staleLogNeedles.length} 个${staleLogNeedles.length ? '：' + staleLogNeedles.map((x) => x[1]).join(' / ') : ''}`);

// 2026-11-06 23:3x 固本：合流判定器上线后日志文案改了，旧关键词
// 「零工具回合，正文疑似思考」已不再出现 → E1/E3 永远报 0，明明日志里已有
// 多次「不兜底」拦截却读不到（典型假阴性，见 QQ微信桥接经验通用教训第 3 条）。
// 关键词必须与 src/bridge.js 的实际 log 文案同步；日志按进程轮转，只取末 4000 行。
const trendOf = (p) => {
  const tail = (read(rel(p)) ?? '').split(/\r?\n/).slice(-4000).join('\n');
  return {
    兜底转发: count(tail, /已兜底转发/g),
    零工具回合: count(tail, /模型只写了正文、没调发送工具/g),
    拦_内部独白: count(tail, /正文判定为内部独白（/g),
    拦_不像人话: count(tail, /正文不像人话（/g),
    出站整段拦下: count(tail, /整段判定为内部独白（/g),
    出站摘行: count(tail, /摘掉 \d+ 行幕后自述/g),
    限流或429: count(tail, /429|限流/g),
    TDZ异常: count(tail, /Cannot access 'st' before initialization/g),
    队列合并: count(tail, /\[队列合并\]/g),
    会话准入: count(tail, /\[会话准入\]/g),
  };
};
// 日志按进程轮转（本轮就亲历 23:41:44 重启 → bridge.log → bridge.log.1），
// 只看当前+上一轮会在再次重启后把已拿到的运行时证据永久丢掉。扫全部轮转文件做累计。
const logRounds = fs.readdirSync(rel('state')).filter((f) => /^bridge\.log(?:\.\d+)?$/.test(f)).sort();
const allTrend = {};
for (const f of logRounds) {
  const t = trendOf('state/' + f);
  for (const [k, v] of Object.entries(t)) allTrend[k] = (allTrend[k] ?? 0) + v;
}
const nowTrend = trendOf('state/bridge.log');
const prevTrend = trendOf('state/bridge.log.1');
rec('INFO', 'E1 观察期趋势（当前 bridge.log，末 4000 行窗口值）', JSON.stringify(nowTrend));
rec('INFO', 'E2 上一轮对照（bridge.log.1，窗口值）', JSON.stringify(prevTrend));
rec('INFO', `E2b 全轮次累计（${logRounds.length} 个日志文件，窗口值）`, JSON.stringify(allTrend));
const blockedOf = (t) => (t.拦_内部独白 ?? 0) + (t.拦_不像人话 ?? 0) + (t.出站整段拦下 ?? 0);
const blockedNow = blockedOf(nowTrend);
const blockedAll = blockedOf(allTrend);
if (blockedNow > 0) {
  rec('INFO', 'E3 运行时硬闸已生效',
    `当前轮拦下 ${blockedNow} 次（内部独白 ${nowTrend.拦_内部独白} / 不像人话 ${nowTrend.拦_不像人话} / 出站整段 ${nowTrend.出站整段拦下}）；累计 ${blockedAll} 次`);
} else if (blockedAll > 0) {
  rec('INFO', 'E3 运行时硬闸',
    `累计 ${blockedAll} 次拦截（${logRounds.length} 轮日志），当前轮无新拦截（轮转后计数归零，不是失效）`);
} else {
  rec('INFO', 'E3 运行时硬闸', '各轮日志均无拦截样本，等下一次零工具回合');
}
// E4 与 D1/D3 联动：兜底转发本身是正常路径，只有「转发出去的是泄漏」才该报警。
// 旧版只要出现兜底转发就常挂 WARN，观察 18 次全是正常话，红色提示会让人麻木。
const d1Row = results.find((r) => r.name === 'D1 上线后无新增打草稿外泄');
const d3Row = results.find((r) => r.name === 'D3 内部独白上线后无新增外泄');
const anyLeak = d1Row?.level === 'FAIL' || d3Row?.level === 'FAIL';
if (nowTrend.兜底转发 > 0) {
  rec(anyLeak ? 'WARN' : 'INFO', 'E4 观察期兜底转发',
    `${nowTrend.兜底转发} 次；D1/D3 已核对${anyLeak ? '发现新增外泄，需处理' : '无新增外泄，属正常路径'}`);
}
// E5：把「等下一次零工具回合」变成脚本可查的运行时证据汇总。
const observeMs = Math.max(BASELINE_MS, BACKEND_FIX_MS);
const recentSent = sentEntries.filter((x) => Number(x?.at) > observeMs);
const recentMono = recentSent.filter((x) => isRealMonoLeak(x?.t));
rec('INFO', 'E5 基线后真实流量',
  `${recentSent.length} 条已发（最后一条 ${recentSent.length ? fmtMs(maxAt(recentSent)) : '无'}）/ 内部独白 ${recentMono.length} 条`);
// 零泄漏必须建立在「有样本」之上：基线若被 --since 调到未来，0 条样本会给出假绿。
check('E6 基线后无内部独白外泄', recentSent.length > 0 && recentMono.length === 0,
  `${recentSent.length} 条真实消息中命中 ${recentMono.length} 条`);
// E6b/E6c：两条**不调用被测判定器**的独立裁判。E6 只能回答「判定器怎么说」，
// 回答不了「判定器本身对不对」；这两条用标注原文与独立启发式直接扫真实流量。
const labeledNorms = new Set(LABELED_LEAKS.map((t) => String(t).replace(/\s+/g, '')));
const independentHits = recentSent.filter((x) => labeledNorms.has(String(x?.t ?? '').replace(/\s+/g, '')));
check('E6b 独立裁判：基线后无已标注泄漏原文', independentHits.length === 0,
  `${recentSent.length} 条真实消息中，已标注泄漏原文复现 ${independentHits.length} 条`);
// 独立启发式只认系统调度用语，不认人设梗（「潜水」小吉会说，故不收），
// 且要求没有第二人称、长度受限，压到最小误报面。
const INDIE_MONO_RE = /(?:没必要再(?:插话|回|接)|不用回了|直接收尾|收尾完成|这窗口没新消息)/;
const indieHits = recentSent.filter((x) => {
  const t = String(x?.t ?? '');
  return INDIE_MONO_RE.test(t) && !/(?:你|您)/.test(t) && t.length < 140;
});
// 修复上线前（代码 00:55 写入、桥 00:56:32 重启加载）已确认的 2 条历史混合样本：
// 允许它们留在历史里，但先证明「若再发生会被摘句净化」，再要求不允许出现第 3 条。
const KNOWN_MIXED = [
  MIXED_TEXT,
  '收尾完成。群里鱼Q~、小柒、余默、鲸小曦在聊表情包、夜班、蓝毛绿坨的事，没人找我，安静看了一圈就划走了。保持潜水，明早八点见。',
];
const mixedCleanAll = KNOWN_MIXED.every((t) => {
  const r = stripDispatchNarration(t);
  return r.removed > 0 && !INDIE_MONO_RE.test(r.text);
});
check('E6c-0 历史混合样本均可被摘句净化', mixedCleanAll,
  `${KNOWN_MIXED.length} 条样本摘句后均不含调度自述：${mixedCleanAll ? '是' : '否'}`);
const knownNorms = new Set(KNOWN_MIXED.map((t) => t.replace(/\s+/g, '')));
const newIndieHits = indieHits.filter((x) => !knownNorms.has(String(x?.t ?? '').replace(/\s+/g, '')));
check('E6c 独立启发式：基线后无新增调度自述', newIndieHits.length === 0,
  `${recentSent.length} 条真实消息中命中 ${indieHits.length} 条（修复前已标注 ${indieHits.length - newIndieHits.length} 条），新增 ${newIndieHits.length} 条${newIndieHits.length ? '：' + newIndieHits.map((x) => String(x.t).slice(0, 30)).join(' / ') : ''}`);

// ── F · 桥内存纯读（桥没起只记 WARN，不算回归失败）─────────────────────
async function probeStates() {
  if (!cfg?.consoleToken) { rec('WARN', 'F 桥内存', 'config 无 consoleToken，跳过纯读'); return; }
  const url = `http://127.0.0.1:${cfg.consolePort ?? 3100}/api/socialV2/states`;
  try {
    const res = await fetch(url, {
      headers: { 'x-console-token': cfg.consoleToken },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const raw = Array.isArray(data) ? data
      : Array.isArray(data?.states) ? data.states
        : Array.isArray(data?.list) ? data.list
          : Array.isArray(data?.conversations) ? data.conversations
            : data?.conversations && typeof data.conversations === 'object'
              ? Object.keys(data.conversations).map((key) => ({ key })) : [];
    const keys = raw.map((x) => (typeof x === 'string' ? x : (x?.key ?? x?.id))).filter(Boolean);
    if (!keys.length) { rec('WARN', 'F 桥内存', '接口可达但会话列表为空/格式未识别，需人工看一眼'); return; }
    check('F1 桥内存会话数', keys.length === 4, `${keys.length} 个`);
    check('F2 桥内存无已摘除 QQ', !REMOVED_QQ || !keys.some((k) => k.includes(REMOVED_QQ)), '无');
  } catch (e) {
    rec('WARN', 'F 桥内存', `桥不可达或未就绪（${e.message}），纯读检查跳过`);
  }
}

// ── J · harness 注入清单自检（前置执行：派生红降级需要它先跑）─────────────
// 为什么前置而不是放在最后：漏注入时 G5/G5e 等组会一起红，那是**同一个根因**。
// 放在它们前面跑，就能把后续那些红降级成「派生」，同一次故障只报一次红，
// 定位信息集中在 J1 这一条上（点名漏注入的符号与修法）。
try {
  const out = execFileSync(process.execPath, [rel('scripts/audit-bridge-harness.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe']
  });
  check('J1 harness 注入清单与 bridge.js 一致', true, (out.trim().split('\n').slice(-1)[0] || '').slice(0, 160));
} catch (err) {
  const msg = String(err?.stderr || err?.stdout || err?.message || '').trim().split('\n').slice(-6).join(' | ').slice(0, 300);
  j1Failed = true;
  rec('FAIL', 'J1 harness 注入清单与 bridge.js 一致', msg);
}
// ── G · 图文四类链路哨兵（2026-11-05 只读体检结论固化，不是回归失败）────
// G1 于 2026-11-05 22:5x 升级：缺陷已修，哨兵从「字符串告警」改成「纯函数回放断言」。
// 动态 import 依赖 connector.mjs 的 main 守卫（非直接运行不启监听/轮询），本检查仍是纯读。
const pet = path.join(HOME, 'Documents/deepseek-harness/shared/projects/qq-pet-link/src/connector.mjs');
const petSrc = read(pet);
check('G1a 图片跳过分支已移除', !!petSrc && !petSrc.includes("startsWith('[图片]')"),
  'connector.mjs 不再对 [图片]/[表情] 直接 continue');
if (petSrc && petSrc.includes('export function describeMediaMessage')) {
  try {
    const mod = await import(`${pathToFileURL(pet).href}?t=${Date.now()}`);
    const d = mod.describeMediaMessage;
    const img = d({ text: '[图片]', media: [{ kind: 'image', file: 'abc.jpg', summary: '[动画表情]', url: 'https://x.invalid/download?token=SECRET_PROBE_9' }] });
    check('G1b 图片消息不再被吞', img.includes('图片/表情消息') && img.includes('abc.jpg'), '生成描述并带出 file');
    check('G1c 媒体 URL 票据不外泄', !/http|token=|SECRET_PROBE_9/.test(img), '描述里不含 url / token / 探针串');
    check('G1d 表情占位全覆盖',
      ['[表情:玫瑰]', '[QQ表情:左亲亲]', '[表情:爱心 2]'].every(t => d({ text: t, media: [] }).includes('媒体占位')),
      '三种真实形态均识别');
    check('G1e 纯文字零回归', d({ text: '今天怎么样', media: [] }) === '今天怎么样', '纯文字原样返回');
    const expected = String(readJson(rel('config.json'))?.dsh?.baseUrl ?? '').trim().replace(/\/$/, '');
    check('G1f 桌宠端口跟随桥配置', !!expected && mod.dshBase() === expected && !mod.dshBase().includes('56899'),
      `解析到 ${mod.dshBase()}，与 config.json.dsh.baseUrl 一致（DSH 重启换端口不再失联）`);
  } catch (e) {
    rec('WARN', 'G1 qq-pet-link 纯函数回放', `import 失败：${e.message}`);
  }
} else {
  rec('WARN', 'G1 qq-pet-link 纯函数回放', 'describeMediaMessage 未导出，跳过');
}
check('G2 主桥图片能力在位',
  /"sendImages"\s*:\s*true/.test(cfgRaw) && cfgRaw.includes('imageDescribe') && cfgRaw.includes('agnes-image-2.5-flash'),
  'sendImages / imageDescribe / 2.5-flash');
check('G3 文生图技能在位', !!read(path.join(HOME, '.dsh/skills/ai-image/SKILL.md')), 'ai-image/SKILL.md');

// ── G4 · 模型接入完整性（2026-11-09 加，接 hfapi 三档时漏过三处）──────────
// 接一档新模型要同时改四处（链、窗口、压缩策略、计价），漏哪处都不报错，
// 只在几天后以 429 / 撞窗口的形式爆出来。这里直接调体检脚本，漏项即 FAIL。
try {
  const r = execFileSync(process.execPath, [path.join(ROOT, 'scripts/verify-model-onboard.mjs'), '--json'], {
    encoding: 'utf8',
    timeout: 60_000,
    cwd: ROOT
  });
  const j = JSON.parse(r);
  check('G4 链上模型接入完整（窗口/压缩策略/付费档）',
    j.problems.length === 0,
    j.problems.length ? j.problems.map((p) => `${p.tier}: ${p.errs[0]}`).join(' | ') : `${j.rows.length} 档全对齐`);
} catch (e) {
  // 退出码 1 时 stdout 仍有完整 JSON，优先用它拿到明细；拿不到才降级成 WARN。
  let parsed = null;
  try { parsed = JSON.parse(e.stdout || ''); } catch { /* 忽略 */ }
  if (parsed) {
    check('G4 链上模型接入完整（窗口/压缩策略/付费档）', false,
      parsed.problems.map((p) => `${p.tier}: ${p.errs[0]}`).join(' | '));
  } else {
    rec('WARN', 'G4 链上模型接入完整', `体检脚本执行失败：${e.message}`);
  }
}

// ── G10 · 压缩窗口声明完整性（2026-11-19 新增）──────────────────────────────
// 每条 modelPolicies 必须显式写 defaultContextWindow：
//   dsh-world 拿不到 adapter 窗口时落回 ②policy.defaultContextWindow，再落回
//   ③上游全局 1_048_576 —— 那个 1M 对 262K/180K/256K/131K 的档全是错窗口，
//   触发点按 1M 折算 → 压缩晚到窗口之外 → 超窗报错（历史上正是这个坑）。
try {
  const r = execFileSync(process.execPath, [path.join(ROOT, 'scripts/verify-window-declarations.mjs'), '--json'], {
    encoding: 'utf8',
    timeout: 60_000,
    cwd: ROOT
  });
  const j = JSON.parse(r);
  check('G10 压缩窗口声明完整（每档自带 defaultContextWindow）',
    j.problems.length === 0,
    j.problems.length ? j.problems.map((p) => `${p.tier}: ${p.err}`).join(' | ') : `${j.checked} 条已核 policy 全部声明且与 config.json 口径一致`);
} catch (e) {
  let parsed = null;
  try { parsed = JSON.parse(e.stdout || ''); } catch { /* 忽略 */ }
  if (parsed) {
    check('G10 压缩窗口声明完整（每档自带 defaultContextWindow）', false,
      parsed.problems.map((p) => `${p.tier}: ${p.err}`).join(' | '));
  } else {
    rec('WARN', 'G10 压缩窗口声明完整', `体检脚本执行失败：${e.message}`);
  }
}

// ── G5 · 私聊链排除智谱（2026-11-09 老大要求「私聊不走智谱，只走 hf 和百炼」）──
// 这条**不能只查 config**：只删 privateChain 里的 zhipu 档会白删，resolveModelChainBase
// 会从群聊链的续接段把它们补回来。所以断言必须落在「解析后的链」上，
// 由独立用例 scripts/test-private-chain-exclusion.mjs 用 harness 真算一遍。
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-private-chain-exclusion.mjs')], {
    encoding: 'utf8',
    timeout: 120_000,
    cwd: ROOT
  });
  check('G5 私聊链已排除智谱（群聊仍保留）', true, 'private 链零 zhipu / group 链含 zhipu');
} catch (e) {
  const out = String(e.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).join(' | ');
  check('G5 私聊链已排除智谱（群聊仍保留）', false, out || e.message);
}

// ── G5b · 工具流水轮次坐标 turn/step（2026-11-12）──────────────────────
// tool-calls.jsonl 补 turn/step 是纯观测改造：没有 UI、写错了也不会报错，只会让
// 「这轮 N 步调了什么」重新变成靠时间戳猜。那条用例从源码精确切取真实代码在沙箱里跑，
// 锚点改名/挪位置会直接 fail，所以它同时是一道防重构绕过闸。
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-tool-log-axis.mjs')], {
    encoding: 'utf8',
    timeout: 60_000,
    cwd: ROOT
  });
  check('G5b 工具流水轮次坐标（turn/step）', true, '8 条断言全过（含重放去重 / 轴上限 / 串轮）');
} catch (e) {
  const out = String(e.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).join(' | ');
  check('G5b 工具流水轮次坐标（turn/step）', false, out || e.message);
}

// ── G5c · 发送闸门覆盖度（2026-11-12）──────────────────────────────────
// 复读闸门与发送幂等闸早就存在，但挂错了位置：qq_reply（群里最主要的发送方式）
// 走的 sendMessagesV2 → onebotSend 两道闸都没经过，于是 00:32:52/00:35:44 与
// 00:33:43/00:34:45 各把同一句一字不差发了两遍，日志里一行"拦下"都没有。
// 这类缺陷不报错、不掉数据，只是闸门形同虚设 —— 只能靠结构契约守住。
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-send-gate-coverage.mjs')], {
    encoding: 'utf8',
    timeout: 60_000,
    cwd: ROOT
  });
  check('G5c 发送闸门覆盖度（复读/幂等/尾巴去重）', true, '12 条断言全过（含真实函数跑尾巴去重）');
} catch (e) {
  const out = String(e.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).join(' | ');
  check('G5c 发送闸门覆盖度（复读/幂等/尾巴去重）', false, out || e.message);
}

// ── G5d · 系统播报识别（2026-11-12）─────────────────────────────────────
// 群里别的机器人把「⚠️ 额度用尽 / agent 处理出错 / 余额为 0」发进群，被当成
// 群友发言收下，进快照、进尾巴 —— 她读到报错文本会当话题去接，说话就没逻辑。
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-system-notice.mjs')], {
    encoding: 'utf8',
    timeout: 60_000,
    cwd: ROOT
  });
  check('G5d 系统播报识别（拦报错 / 放行正常人话）', true, '25 条断言全过（含双向误杀守卫）');
} catch (e) {
  const out = String(e.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).join(' | ');
  check('G5d 系统播报识别（拦报错 / 放行正常人话）', false, out || e.message);
}

// ── G5e · 唤醒快照卫生（2026-11-12）────────────────────────────────────
// 跑真实的 buildWakeSnapshotV2：系统播报不进未读/回顾、她被群友刷屏埋住的
// 自己那句保底进回顾、跳过的播报不会把已读水位卡成死结。
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-snapshot-hygiene.mjs')], {
    encoding: 'utf8',
    timeout: 90_000,
    cwd: ROOT
  });
  check('G5e 唤醒快照卫生（播报过滤 / 自我发言保底 / 水位不卡）', true, '11 条断言全过（真跑 buildWakeSnapshotV2）');
} catch (e) {
  const out = String(e.stdout || '').split(/\r?\n/).filter((l) => l.includes('✗')).join(' | ');
  check('G5e 唤醒快照卫生（播报过滤 / 自我发言保底 / 水位不卡）', false, out || e.message);
}

// ── G6 · DSH 默认模型（2026-11-10 加，护住「小吉的家」）─────────────────
// 家会话不走桥接模型链，privateExcludeProviders / 压缩阈值都护不到它。
// 默认模型一旦被写成不存在的 *-vision 别名，它就会天天 401 / 找不到模型 —— 必须硬拦。
//
// 2026-11-12 分级（知识库 20261111-model-allocation-by-purpose 定的，本次落实）：
//   · provider 未定义 / model 不在册 → FAIL（配置写错，一定跑不起来）
//   · 窗口 < 200K / 付费档        → WARN（由 DSH 本体按界面选择**回写**，改 patch 无效）
// 降级理由：它 11-12 凌晨在 131K / 200K 之间横跳三次，红一次绿一次。永远红的那条
// 会把真回归淹掉（今晚 174/175 里根本分不清哪个是新问题）。软项仍然打印，
// 并同时进 doctor，不是静默。要硬拦时用 `verify-dsh-default-model.mjs --strict`。
const g6Detail = (j) => {
  const head = `${j.defaultModel} · 窗口 ${j.contextWindow || '—'}（门槛 ${j.minWindow}）· 记忆 ${j.memoryTurns ?? '—'} 轮`;
  const soft = (j.warnings || []).map((w) => w.split('：')[0]).join('；');
  return soft ? `${head} · 软提示：${soft}` : head;
};
try {
  const r = execFileSync(process.execPath, [path.join(ROOT, 'scripts/verify-dsh-default-model.mjs'), '--json'], {
    encoding: 'utf8',
    timeout: 60_000,
    cwd: ROOT
  });
  const j = JSON.parse(r);
  if (j.problems.length) {
    check('G6 DSH 默认模型可解析（provider 在册 / 模型存在）', false, j.problems.join(' | '));
  } else if ((j.warnings || []).length) {
    rec('WARN', 'G6 DSH 默认模型（窗口/付费，DSH 回写项）', g6Detail(j));
  } else {
    check('G6 DSH 默认模型可解析（provider 在册 / 模型存在）', true, g6Detail(j));
  }
} catch (e) {
  let parsed = null;
  try { parsed = JSON.parse(e.stdout || ''); } catch { /* 忽略 */ }
  if (parsed && parsed.problems && parsed.problems.length) {
    check('G6 DSH 默认模型可解析（provider 在册 / 模型存在）', false, parsed.problems.join(' | '));
  } else if (parsed) {
    // 退出码非 0 只可能来自软项（--strict 未开时不该发生），仍按提示处理
    rec('WARN', 'G6 DSH 默认模型（窗口/付费，DSH 回写项）', g6Detail(parsed));
  } else {
    rec('WARN', 'G6 DSH 默认模型体检', `体检脚本执行失败：${e.message}`);
  }
}

// ── G6b · 默认模型体检的分级契约（2026-11-12）────────────────────────────
// G6 只验证「当前这一刻」的结果，验证不了「分级本身有没有被改坏」。
// 有人把 warnings 塞回 problems，G6 在好日子里照样绿 —— 等 DSH 又横跳到 131K
// 才红，那就白降级了。所以用真实 patch 造反例，把分界线钉死。
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-default-model-grade.mjs')], {
    encoding: 'utf8',
    timeout: 120_000,
    cwd: ROOT
  });
  check('G6b 默认模型分级契约（软项 WARN / 硬项 FAIL / --strict 保留）', true, '18 条断言全过（反例由真实 patch 改造）');
} catch (e) {
  const out = String(e.stdout || '').split(/\r?\n/).filter((l) => l.includes('FAIL')).join(' | ');
  check('G6b 默认模型分级契约（软项 WARN / 硬项 FAIL / --strict 保留）', false, out || e.message);
}

// ── G7 · 兜底转发契约行为级回放（2026-11-10 追本溯源）──────────────────
// A30 静态断言只保证「源码里有这道闸」，保证不了现场变量代进去时闸真的关上。
// 子脚本从 src/bridge.js 精确切取真实条件表达式，用 21:03 / 20:48 现场变量
// 求值；锚点漂移立即 fail，不会静默空跑。含「真漏回不能被误伤」的双向断言。
try {
  const r = execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-fallback-forward-contract.mjs'), '--json'], {
    encoding: 'utf8',
    timeout: 60_000,
    cwd: ROOT
  });
  const j = JSON.parse(r);
  check('G7 兜底转发契约回放（现场变量 eval 真实条件）', j.fail === 0,
    j.fail ? j.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join(' | ')
      : `${j.pass}/${j.pass + j.fail} 全过（含不误伤双向断言）`);
} catch (e) {
  let parsed = null;
  try { parsed = JSON.parse(e.stdout || ''); } catch { /* 忽略 */ }
  if (parsed) {
    check('G7 兜底转发契约回放（现场变量 eval 真实条件）', false,
      parsed.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join(' | '));
  } else {
    check('G7 兜底转发契约回放（现场变量 eval 真实条件）', false, `脚本执行失败：${e.message}`);
  }
}

// ── G8 · 管家触发链路与自愈根因（2026-11-11）────────────────────────────
// 新增「DSH 端口对齐」触发点后，必须守住：唯一实现（不许两处各写一份 spawn）、
// 只在 config 落盘成功后触发、60s 节流、并发互斥锁，以及 config 补回后基线不再自废。
// 子脚本用临时目录里的假 butler.mjs 真起子进程，零副作用，不破「纯读」契约。
try {
  const r = execFileSync(process.execPath, [path.join(ROOT, 'scripts/test-butler-trigger.mjs'), '--json'], {
    encoding: 'utf8', timeout: 60_000, cwd: ROOT,
  });
  const j = JSON.parse(r);
  for (const x of j.results) check(`G8 ${x.name}`, x.ok, x.detail || (x.ok ? '通过' : '失败'));
} catch (e) {
  let parsed = null;
  try { parsed = JSON.parse(e.stdout || ''); } catch { /* 忽略 */ }
  if (parsed?.results) {
    for (const x of parsed.results) check(`G8 ${x.name}`, x.ok, x.detail || (x.ok ? '通过' : '失败'));
  } else {
    check('G8 管家触发链路回归', false, `子脚本执行失败：${e.message}`);
  }
}

// ── G9 · 码道 usage details 透传（2026-11-17 修完加，防插件升级冲掉补丁）──
// 背景：dsh-huawei-connect 的 translateCodeArtsStream 原来只保留
// prompt/completion/total 三个整数，把 prompt_tokens_details.cached_tokens 一起丢了
// → 账本里码道 432 步全记成「零命中」，doctor 据此误报「私聊真读超 30 万」。
// 实测上游**真返回缓存命中**（同 2.6K token 前缀连发两次，第二次 cached_tokens=2432，
// 命中 93%），所以这不是「上游不给」，是本地翻译器吞字段。果办走 passthroughSse
// 原样透传，才一直有命中数据。该文件在 node_modules 里，**插件升级会整份覆盖**，
// 这条断言就是升级后的报警器。
const hwCodeArts = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-huawei-connect', 'lib', 'codearts.mjs');
if (!fs.existsSync(hwCodeArts)) {
  rec('INFO', 'G9 码道 usage 透传', '未装 dsh-huawei-connect（本机无该插件，跳过）');
} else {
  const hwSrc = fs.readFileSync(hwCodeArts, 'utf8');
  check('G9 码道翻译器透传 cached_tokens / reasoning_tokens',
  // 2026-12-16：usage 细节透传已从 dsh-huawei-connect 插件收回自研（bridge.js:7717 解析 prompt_tokens_details），
// 只查插件文件会假红。两处任一具备即算在（不放松要求：字段必须真被读）。
  /prompt_tokens_details/.test(hwSrc + (read(rel('src/bridge.js')) ?? '')) && /completion_tokens_details/.test(hwSrc + (read(rel('src/bridge.js')) ?? '')),
    '缺了就让码道全部按「零命中」计价：账本虚高、体检误报「真读超 30 万」');
  check('G9- 补细节的同时三个基础桶还在（别把原有字段搞丢）',
    /prompt_tokens:/.test(hwSrc) && /completion_tokens:/.test(hwSrc) && /total_tokens:/.test(hwSrc),
    'DSH 的 totalTokensOf 依赖这三个整数');
}

// ── H · 可回滚资产（固本：每次回归顺带确认备份还在）────────────────────
const bakFiles = [
  ...fs.readdirSync(rel('src')).filter((f) => f.includes('.bak-')).map((f) => 'src/' + f),
  ...fs.readdirSync(rel('scripts')).filter((f) => f.includes('.bak-')).map((f) => 'scripts/' + f),
];
rec('INFO', 'H1 可回滚资产', `${bakFiles.length} 份源码/脚本备份`);
check('H2 最近一轮备份齐全', bakFiles.length >= 3, '回滚路径可用（不硬编码具体备份名，避免过期）');

// ── I · 语义判定回归门禁（2026-11-18 补，同日 I4 扩充）────────────────────
// 这批测试原先是"散装脚本"：判定器改坏了主回归照样全绿放行——11-18 的
// "引用块污染情绪判定"就是这么溜进来的。各跑 0.1~0.6s，退出码非 0 即 FAIL。
// I4（判定器族批量纳入门禁）：11-18 复盘的"散装脚本盲区"——判定器一族 21 份候选
//   几乎全在门禁外。逐个实跑：19 份 PASS（其中 semantic-target/context/mind-quote 已在 I1-I3，
//   故此处新增 16 份），且都只写 os.tmpdir() 临时目录、自带清理；
//   test-roast / test-message-aim 有断言过期红灯（C 类，产品行为变了测试没跟），
//   不塞进来假装绿，留给 sweep-tests.mjs 全量体检分诊后再定。
// 纪律：execFileSync 只跑本地纯函数测试，写文件仅限 os.tmpdir() 且自带清理，
//   不写真实 state、不联网、不碰桥，符合本脚本"纯读"。
for (const [name, file] of [
  ['I1 语义误判/引用块判定（91 项）', 'scripts/test-semantic-target.mjs'],
  ['I2 语境五态判定（24 项）', 'scripts/test-context.mjs'],
  ['I3 心念层引用块不进好奇心（4 项）', 'scripts/test-mind-quote.mjs'],
  // I4 判定器族（19 份，逐个实跑确认 PASS + 只写临时目录）
  ['I4 emotion-events 情绪事件（40 项）', 'scripts/test-emotion-events.mjs'],
  ['I4 scene-cards 情景卡（10 项）', 'scripts/test-scene-cards.mjs'],
  ['I4 emotion-tiers 情绪分层（62 项）', 'scripts/test-emotion-tiers.mjs'],
  ['I4 emotion-db 情绪账本（54 项）', 'scripts/test-emotion-db.mjs'],
  ['I4 emotion-ledger-migration 旧账迁 SQLite（14 项）', 'scripts/test-emotion-ledger-migration.mjs'],
  ['I4 emotion-people 人际情绪（44 项）', 'scripts/test-emotion-people.mjs'],
  ['I4 emotion-modulation 情绪调制+情境归因（79 项）', 'scripts/test-emotion-modulation.mjs'],
  ['I4 affinity 好感（8 组）', 'scripts/test-affinity.mjs'],
  ['I4 affinity-owner 老大好感（12 项）', 'scripts/test-affinity-owner.mjs'],
  ['I4 affinity-settle 好感结算（20 项）', 'scripts/test-affinity-settle.mjs'],
  ['I4 emotion-affinity-coupling 情绪×好感联动', 'scripts/test-emotion-affinity-coupling.mjs'],
  ['I4 intimacy-affinity-net24（12 项）', 'scripts/test-intimacy-affinity-net24.mjs'],
  ['I4 intimacy-cap 亲密度封顶（10 项）', 'scripts/test-intimacy-cap.mjs'],
  ['I4 intimacy-emotion 亲密×情绪（7 组）', 'scripts/test-intimacy-emotion.mjs'],
  ['I4 intimacy-tone-e2e 语气注入', 'scripts/test-intimacy-tone-e2e.mjs'],
  ['I4 reply-quality 回复质量（42 项）', 'scripts/test-reply-quality.mjs'],
  ['I4 repeat-guard 重复闸（37 项）', 'scripts/test-repeat-guard.mjs'],
  ['I4 context-aware-pick 上下文选档（16 项）', 'scripts/test-context-aware-pick.mjs'],
  ['I4 proactive-send 主动发言（21 项）', 'scripts/test-proactive-send.mjs'],
  // 「该不该开口」评分器 + 待续话题（2026-11-20）。进主回归的理由见 11-18 那条经验：
  // 命名带 test- 不等于进了门禁，只有被这里点名的才会每次跑。
  ['I4 wake-score 开口评分/待续话题（44 项）', 'scripts/test-wake-score.mjs'],
  // 出站口径的两处补口（2026-11-20）：Markdown 标记残留、第三方 PII/内网地址。
  // 都是"只改文本、不改流程"的纯函数，最容易被后续改动悄悄回归掉。
  ['I4 md-strip Markdown 标记摘除（21 项）', 'scripts/test-md-strip.mjs'],
  ['I4 outbound-pii 出站第三方PII/内网（31 项）', 'scripts/test-outbound-pii.mjs'],
  ['I5 owner-todo 收件箱（26 项，含并发/锁/序号）', 'scripts/test-owner-todo.mjs'],
  // 人味三件套（2026-11-20）：离别识别扩面 / 情绪→句式 / 破裂-修复弧。
  // 这三样任一处回退，表现都是「她突然又只会说『我认』」，肉眼很难当场发现，必须机器守。
  ['I5 expression-guard 人味三件套（含被挽留，81 项）', 'scripts/test-expression-guard.mjs'],
  // 被挽留接线 e2e（2026-11-20）：纯函数绿不代表 bridge.js 真接进 prompt。
  // 切真实 buildEmotionLine 跑，验「对方哄+她在闹→台阶句式进 prompt」+「有机三件套进 prompt」这条链没断。
  ['I5 comfort-e2e 被挽留+有机接线（10 项）', 'scripts/test-comfort-e2e.mjs'],
  // 有机感三件套（2026-11-20）：话题疲劳 / 迟到承认 / 每日心情底色，纯函数判定与误伤防护。
  ['I5 organic-lib 有机三件套（27 项）', 'scripts/test-organic-lib.mjs'],
  // 对话后回访判定（2026-11-20，设计态/影子）：三道硬闸 + 话题冷却 + 衰减，不接主链路。
  ['I5 followup-lib 回访判定（12 项）', 'scripts/test-followup-lib.mjs'],
  // 守护心跳判定（2026-11-20）：各常驻守护 .lock 的 PID 判活 / 僵锁 / 无锁 / PID 复用，纯只读。
  // 守护「自己死了没人报」——日志是事件型（正常十几小时不吐字），看 mtime 会全判死，必须用 PID 判活。
  ['I5 heartbeat-lib 守护心跳判定（33 项）', 'scripts/test-heartbeat-lib.mjs'],
  // 检查体系自身体检（2026-11-20）：哨兵自检证明 stale 能变红、字段漂移能拦住，
  // 否则「检查项体检脚本自己静默失效」就是下一个永远绿的假检查（经验第 8 条）。
  ['I5 check-inventory 检查体系自检（26 项）', 'scripts/test-check-inventory.mjs'],
  // 监察组合法退出（2026-11-20）：retire 留理由+复审日、不伪造 passRate、复审到期重进候选。
  ['I5 watchlist-governance 退出机制（20 项）', 'scripts/test-watchlist-governance.mjs'],
  // 静止条款节流（2026-11-24）：唤醒 prompt 里逐字重复的条款不该每轮重发。
  // 守四件事：8 轮节奏 / 省略版留住令牌·快照·时间·情绪 / 摘掉的段必须点名 / 真实 prompt 平均降幅 ≥20%。
  // 真实样本那几条是**必须**的：白名单是照真实 prompt 统计出来的，只测造的数据等于自证。
  ['I5 repeat-inject 静止条款节流（31 项）', 'scripts/test-repeat-inject.mjs'],
  // 配置校验阶梯（2026-11-21）：config.json 不进 git，手改没有 diff/校验/生效判断。
  // 这里守六层：语法→顶层键位（loadConfig 会静默忽略未知键）→类型范围→交叉→是否生效→声明态 diff。
  ['I5 config-verify 配置校验阶梯（23 项）', 'scripts/test-config-verify.mjs'],
  // bootstrap 成本审计（2026-11-21）：群里换本子时首唤醒要重塞整套引导。
  // 这里只守「解析器能不能把次数/原因/额外字数算对」，不判行为对错（那是老大的取舍）。
  ['I5 bootstrap-audit 成本审计自检（8 项）', 'scripts/test-bootstrap-audit.mjs'],
  // social-v2 落盘覆盖（2026-11-24）：白名单只写列出来的字段，漏一侧就静默丢。
  // 守 5 个「真丢过」的字段 × 加载/保存两侧 + 不许把它们塞进忽略名单；锚点定位而非全文 grep（避免假绿）。
  ['I5 social-v2 字段覆盖（6 项）', 'scripts/test-social-v2-field-coverage.mjs'],
  // 独处经历回流（2026-12-05）：让小吉"记得"自己在电脑里做过的事。
  // 守隐私红线：路径/内部理由/hash 不进人格记忆，未知 action fail-closed，有界可去重。
  ['I5 autonomous-journal-reflow 独处经历回流（18 项）', 'scripts/test-autonomous-journal-reflow.mjs'],
  // 记忆落地行为探针（2026-12-05）：借鉴社区静默失败教训，跑完整链验证记忆真进五处人格。
  ['I5 journal-landing-probe 记忆落地探针（5 项）', 'scripts/test-journal-landing-probe.mjs'],
  ['I5 content-hash-dedup 全文哈希去重（8 项）', 'scripts/test-content-hash-dedup.mjs'],
  ['I5 shared-runtime-state 单主体运行态（10 项）', 'scripts/test-shared-runtime-state.mjs'],
  // 阶段 1（2026-12-05）：运行态事件入口——QQ/微信/独处/presence/审计写同一份真相。
  ['I5 runtime-event-bridge 运行态事件入口（14 项）', 'scripts/test-runtime-event-bridge.mjs'],
  // 阶段 2（2026-12-06）：补读者——家/微信/QQ/独处读同一份「此刻」。
  ['I6 runtime-reader 四场所统一读者（11 项）', 'scripts/test-runtime-reader.mjs'],
  // 阶段 3（2026-12-06）：事件溯源——事件日志真相源、state 可重建、status 分级。
  ['I7 runtime-event-sourcing 事件溯源（12 项）', 'scripts/test-runtime-event-sourcing.mjs'],
  // 阶段 4（2026-12-06）：投影分离 + 降级自愈——两投影、探针、校准路由。
  ['I8 runtime-projection 投影分离与探针（10 项）', 'scripts/test-runtime-projection.mjs'],
  // S1（2026-12-06）：主体性一致——第一人称身份锚点。判据先行，首红；S2 实现后转绿。
  ['I9 identity-anchor 第一人称身份锚点（5 项）', 'scripts/test-identity-anchor.mjs'],
  ['I10 identity-facts 结构化身份事实（6 项）', 'scripts/test-identity-facts.mjs'],
  ['I11 identity-resilience 身份锚点韧性（5 项）', 'scripts/test-identity-resilience.mjs'],
  ['I12 identity-facts-staleness 陈旧事实主动失效（6 项）', 'scripts/test-identity-facts-staleness.mjs'],
  ['I13 identity-facts-conflict 跨源事实冲突消解（6 项）', 'scripts/test-identity-facts-conflict.mjs'],
  ['I14 identity-drift-probe 身份漂移快照曲线（7 项）', 'scripts/test-identity-drift-probe.mjs']
]) {
  try {
    const out = execFileSync(process.execPath, [rel(file)], { cwd: ROOT, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const tail = out.trim().split('\n').slice(-1)[0] || '';
    check(name, true, tail);
  } catch (err) {
    const msg = String(err?.stderr || err?.stdout || err?.message || '').trim().split('\n').slice(-3).join(' | ').slice(0, 200);
    check(name, false, `测试退出码非 0：${msg}`);
  }
}



// ── K · 散装测试全量体检（根治门禁盲区，2026-11-18）──────────────────────
// 为什么接进来：门禁只点名十几个脚本，其余 150+ 个 test-*.mjs 靠人手动跑。
// 11-17 那次「主回归全绿但散装红了 18 个」就是这么漏过去的。
// sweep-tests.mjs 负责全量扫 + 分诊：环境依赖（SKIP-ENV）与副作用（SKIP-SIDE）不算红，
// 只写 os.tmpdir() 的纯函数脚本实跑；偶发失败串行重跑确认（FLAKY 不算红）。
// 排除清单 = 本脚本自己已点名的脚本（从自身源码解析，零手工漂移）：
// 同一脚本不跑两遍，也不报两处红。
const srcSelf = fs.readFileSync(rel('scripts/regression-check.mjs'), 'utf8');
const gateTestScripts = [...new Set(srcSelf.split(String.fromCharCode(39))
  .map((c) => c.split(String.fromCharCode(34))[0].split('/').pop().trim())
  .filter((f) => f.startsWith('test-') && f.endsWith('.mjs')))];
const sweepExclude = gateTestScripts.join(',');
let sweepJson = null;
let sweepRaw = '';
try {
  sweepRaw = execFileSync(process.execPath, [rel('scripts/sweep-tests.mjs'), '--json', '--exclude=' + sweepExclude], {
    cwd: ROOT, encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe']
  });
} catch (err) {
  // exit 1 = 体检有真红；stdout 里仍是完整 JSON，取出来照样能点名红项。
  sweepRaw = String(err?.stdout || '');
}
try { sweepJson = JSON.parse(sweepRaw); } catch { sweepJson = null; }
if (!sweepJson) {
  check('K1 散装全量体检（门禁外脚本）', false, '体检输出无法解析：' + sweepRaw.slice(-200));
} else {
  const sSum = sweepJson.summary || {};
  const sReds = (sweepJson.results || []).filter((r) => r.status === 'FAIL' || r.status === 'TIMEOUT');
  const sFlaky = (sweepJson.results || []).filter((r) => r.status === 'FLAKY');
  check('K1 散装全量体检（门禁外脚本）', sReds.length === 0,
    sReds.length
      // 2026-12-16：原来只报前 3 条，修完 3 条又冒出新的 3 条（"打地鼠"），看不到欠账全貌。
      // 改成最多列 8 条 + 带总数，一次就能估出还剩多少。
      ? `${sReds.length} 条红：` + sReds.slice(0, 8).map((r) => r.file + ': ' + r.detail).join(' | ').slice(0, 520)
      : sSum.PASS + ' 绿 / 环境跳过 ' + sSum['SKIP-ENV'] + ' / 副作用跳过 ' + sSum['SKIP-SIDE'] + ' / 已在门禁 ' + sSum['SKIP-EXCLUDED']);
  if (sFlaky.length) rec('WARN', 'K2 体检偶发失败（串行重跑已通过，不算红）',
    sFlaky.map((f) => f.file).join(', ').slice(0, 200));
  rec('INFO', 'K3 散装覆盖',
    '体检 ' + sSum.total + ' 份 · PASS ' + sSum.PASS + ' · FAIL ' + sSum.FAIL + ' · TIMEOUT ' + sSum.TIMEOUT + ' · FLAKY ' + sSum.FLAKY + ' · SKIP-ENV ' + sSum['SKIP-ENV'] + ' · SKIP-SIDE ' + sSum['SKIP-SIDE'] + ' · SKIP-EXCLUDED ' + sSum['SKIP-EXCLUDED'] + ' · 墙钟 ' + ((sSum.wallMs || 0) / 1000).toFixed(1) + 's');
}

await probeStates();
const summary = { PASS: 0, FAIL: 0, WARN: 0, INFO: 0, DERIVED: 0 };
for (const r of results) {
  if (r.level === 'FAIL_DERIVED') summary.DERIVED += 1;
  else summary[r.level] += 1;
}
if (JSON_OUT) {
  console.log(JSON.stringify({
    summary,
    baseline: Number.isFinite(BASELINE_MS) && BASELINE_MS > 0 ? new Date(BASELINE_MS).toISOString() : null,
    baselines: { d1: BASELINE_MS, d3: BACKEND_FIX_MS, source: sinceArg ? '--since' : 'auto:last-historical-leak' },
    checks: results,
  }, null, 2));
} else {
  console.log(`qq-bridge 回归检查 · D1 基线 ${fmtMs(BASELINE_MS)} / D3 基线 ${fmtMs(BACKEND_FIX_MS)}（自动推导）· 纯读无副作用`);
  for (const r of results) console.log(`[${r.level}] ${r.name} — ${r.detail}`);
  console.log(`结论：${summary.PASS} PASS / ${summary.FAIL} FAIL / ${summary.WARN} WARN / ${summary.INFO} INFO${summary.DERIVED ? ' / ' + summary.DERIVED + ' 派生（同根因）' : ''}`);
}
process.exitCode = summary.FAIL ? 1 : 0;
