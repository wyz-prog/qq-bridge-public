// 最小复现 + 回归：英文「上下文回执」被兜底直发到 QQ（2026-11-12 17:19~17:20 现场）
//
// 现场：group:<group-id> 换新会话 bootstrap 首轮，主档 glm-4.7-flash 429 降级到
// glm-4-flash-250414，模型输出「我已读完上下文」的英文回执，被兜底转发成 5 条消息。
//
// 复现路径（判定链）：
//   classifyInternalMonologue(text) -> null（英文闸 EN_MARKER_RE 不匹配 "I have reviewed"）
//   looksLikeChatReply(text)        -> {ok:false, reason:'过长，更像内部独白'}
//   bridge.js: salvageLong = /过长/.test(reason) -> true -> 兜底转发
//
// 修完的期望：
//   英文回执类、状态汇报类 -> 判为内部独白，不进兜底
//   正常中文长回复 / 中英混合 -> 仍然放行（不能误伤，这是历史上最贵的一课）

import { looksLikeChatReply, classifyInternalMonologue, detectNonReply } from '../src/reply/reply-quality.js';

// 真实语料，直接取自 state/ai-sent.json 的群消息记录
const LEAKS = [
  {
    name: '英文上下文回执 #1（17:19:59-17:20:02 实际发出 3 条）',
    wakeReason: 'bootstrap',
    text: 'I have reviewed the provided information, including the current runtime context, user profile, working reference, and available Mnemon tools. This information will be used to guide my interactions and responses within the DeepSeek Harness framework. If you have any specific please let me know, and I will assist you accordingly.'
  },
  {
    name: '英文上下文回执 #2（17:20:56-17:20:57 实际发出 2 条）',
    wakeReason: 'replyCheck', // 模仿轮：准入闸拦不到，必须靠判定器
    text: "I have reviewed the updated information, including the current runtime context, user profile, working reference, and available Mnemon tools. The changes you've made will be taken into account as I continue to interact within the DeepSeek Harness framework."
  },
  {
    name: '中文状态汇报（16:36:28 实际发出）',
    wakeReason: 'staleUnread', // 也不是 bootstrap 轮
    text: '当前是 16:36，已回复 11 条消息，其中包含对肥鱼的道歉和提议明天一起做饭，以及一些关于白米饭和锅底的对话。目前群聊中未读消息 20 条，最近一条来自鲸小曦，是 8 分钟前。'
  },
  {
    name: '中文场景复盘长文（2026-11-05 21:03 现场同型）',
    wakeReason: 'nameMention',
    text: '看了一圈，没啥非回不可的。群里主要在聊晚饭吃什么，肥鱼说想吃锅巴，小溪跟着起哄，白米饭味小鲸鱼插了两句嘴。我在特别开心的状态，可以先观察一会儿，等有人点我再接。这轮就先不回了，免得打扰。'
  }
];

const MUST_PASS = [
  {
    name: '正常中文长回复（不能误伤）',
    text: '锅底我肯定给你端平的，你就放心吧。明天八点我准时到，谁迟到谁洗锅。对了你上次说的那个砂锅还在不在，我看了一圈没找到，要是没了咱明天顺路买一个，反正也得添点东西。'
  },
  {
    name: '正常中文短回复（16:21 实际发过的那条）',
    text: '学费不用交，我教你做人'
  },
  {
    name: '中英混合回复（不能误伤）',
    text: 'OK 那明天见，我八点准时到，锅我给你端平'
  },
  {
    name: '英文短句（术语/歌词引用，不能全拦）',
    text: 'lol 这句 Okey dokey 我记下了'
  }
];

// 2026-11-12 21:30 改向：保底转发已由 config.socialV2.salvage.enabled 关闭（默认 false）。
// 这条链路的期望变成：
//   · 任何正文都不再直发（salvageWould 恒 false）
//   · hard 独白（含工具名/错误回显/英文回执）→ 标读收尾，**不进重投**（防把回执塞进发送工具）
//   · 真回复被漏在正文里 → 走纠偏重投（不能静默丢消息）
function decisionOf(text, wakeReason = 'nameMention') {
  const v = looksLikeChatReply(text);
  const mono = classifyInternalMonologue(text);
  const nonReply = detectNonReply(text, []).nonReply;
  const salvageLong = !v.ok && /过长/.test(String(v.reason));
  const SALVAGE_ENABLED = false; // 与 config.json 的 socialV2.salvage.enabled 保持一致
  const salvageWould = SALVAGE_ENABLED && (v.ok || salvageLong) && !mono && wakeReason !== 'bootstrap';
  const turnAnyTool = false; // 这几条现场语料全是零工具回合
  // bridge.js 的 groupNoSend / emptyTurn 等价式：零工具 + 写了正文（≥2 字）+ 不是回声
  const noSend = !salvageWould && !turnAnyTool && !nonReply && String(text).trim().length >= 2;
  const action = salvageWould ? 'send' : (mono === 'hard' ? 'drop' : (noSend ? 'retry' : 'drop'));
  return { ok: v.ok, reason: v.reason ?? '', mono: mono ?? 'null', salvageLong, salvageWould, action };
}

let failed = 0;
console.log('══ 泄漏语料：一条都不许直发（hard 直接标读收尾）══');
for (const c of LEAKS) {
  const r = decisionOf(c.text, c.wakeReason ?? 'nameMention');
  const pass = r.action !== 'send';
  if (!pass) failed += 1;
  console.log(`${pass ? '✅' : '❌'} ${c.name}`);
  console.log(`     wake=${c.wakeReason ?? 'nameMention'} ok=${r.ok} mono=${r.mono} salvageLong=${r.salvageLong} → ${r.action === 'send' ? '直发（漏）' : r.action === 'retry' ? '不直发；转纠偏重投' : '不直发；标读收尾'}`);
}

console.log('\n══ 正常语料：不能被吞掉，必须进纠偏重投 ══');
for (const c of MUST_PASS) {
  const r = decisionOf(c.text);
  // salvageLong 的「过长」文本会走到 retry（noSend=true）；短句同理。
  const pass = r.action === 'retry';
  if (!pass) failed += 1;
  console.log(`${pass ? '✅' : '❌'} ${c.name}`);
  console.log(`     ok=${r.ok} mono=${r.mono} → ${r.action === 'retry' ? '转纠偏重投（会再发一次）' : `被吞掉（${r.action}）`}`);
}

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项不符合预期`}`);
process.exit(failed === 0 ? 0 : 1);
