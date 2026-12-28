// 整函数搬出：buildIntentNudgeLine（21 行，原 src/bridge.js L3895~L3915）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';
export function createBuildIntentNudgeLine(deps) {
  const INTENT_LEXICON = deps.INTENT_LEXICON;
  const detectIntent = deps.detectIntent;
  const log = deps.log;
  const cfg = deps.cfg;
  const INTENT_NUDGE_WINDOW_MS = deps.INTENT_NUDGE_WINDOW_MS;

  function buildIntentNudgeLine(key, st) {
    if (cfg.socialV2?.intent?.enabled === false) return '';
    const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf && String(m.sender ?? '') !== '我');
    if (!last) return '';
    if (Date.now() - Number(last.time || 0) > INTENT_NUDGE_WINDOW_MS) return '';
    const text = String(last.plain ?? last.text ?? '');
    if (!text) return '';
    // 老消息没有 intent 字段（11-02 之前入队的不存），这里实时算一次兜底。
    // aim 用存下来的那份：入队时算的那次带了 quoteTargetIsSelf / knownPeerNames，
    // 此刻重算拿不到引用关系，会把"引用她的一句别人对话"误判成没在跟她说话。
    const hit = INTENT_LEXICON.find((x) => x.tag === last.intent)
      || detectIntent(text, { aim: String(last.aim ?? '') });
    if (!hit) return '';
    // 一条入站只提醒一次（2026-12-24）：原来只挡 15 分钟时间窗，同一个本子上
    // 连跑好几轮（换本子前、零发送重投后）就会把同一句动机判断反复灌进去，
    // 她于是围着同一个话题重复回。改成按「这条消息的身份」记账：
    // 同一人同一时刻同首句 = 同一条消息，第二次起不再重复注入。
    const servedFor = `${Number(last.time || 0)}:${String(last.sender ?? '')}:${text.slice(0, 24)}`;
    if (st.intentNudgeServedFor === servedFor) return '';
    st.intentNudgeServedFor = servedFor;
    // 群聊里"谁在探你"直接影响怎么回；私聊就一个人，说了也是废话。
    const who = venueOf(key).isGroup && last.sender
      ? `${String(last.sender).slice(0, 8)}这句像`
      : '对方这句像';
    log(`[意图] ${key} 判为「${hit.tag}」（${text.slice(0, 14)}），注入 nudge`);
    return `【他图什么】${who}${hit.gloss}。心里有数就行，别把动机说出来；真要反问就一句（"你问我这个干嘛"），别连着反问。\n\n`;
  }

  return buildIntentNudgeLine;
}
