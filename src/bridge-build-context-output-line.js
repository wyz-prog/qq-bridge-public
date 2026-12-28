// 整函数搬出：buildContextOutputLine（49 行，原 src/bridge.js L3887~L3935）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildContextOutputLine(deps) {
  const resolveContextConfig = deps.resolveContextConfig;
  const detectEmotionEvents = deps.detectEmotionEvents;
  const classifyMessage = deps.classifyMessage;
  const detectRoast = deps.detectRoast;
  const pickRoastProbe = deps.pickRoastProbe;
  const detectContext = deps.detectContext;
  const buildContextLine = deps.buildContextLine;
  const log = deps.log;
  const cfg = deps.cfg;
  const social = deps.social;
  const ROAST_TARGET_WORDS = deps.ROAST_TARGET_WORDS;
  const ROAST_TARGET_RE = deps.ROAST_TARGET_RE;

  function buildContextOutputLine(key, st) {
    try {
      const ccfg = resolveContextConfig(cfg);
      if (!ccfg.enabled) return '';
      const isGroup = venueOf(key).isGroup;
      const msgs = Array.isArray(st?.recentMessages) ? st.recentMessages : (social.recentMessages.get(key) ?? []);
      const last = [...msgs].filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我').pop();
      if (!last) return '';
      // 语境判定只吃当前正文：text 含 `[引用 某人：原文]`，引用里的旧情绪词
      // （"压力/委屈"）不该决定这一轮的回复策略。plain 空则退回 text，库内仍会剥引用。
      const text = String(last.plain || last.text || '');
      if (!text) return '';
      // 群聊里"点名她"才算冲她说的，与还嘴提示共用同一套指向词——两处口径必须一致，
      // 否则会出现"还嘴提示认为在骂她、语境行却认为是群友闲聊"的自相矛盾。
      const raw = text.toLowerCase();
      const directedAtSelf = !isGroup
        || ROAST_TARGET_WORDS.some((w) => raw.includes(w))
        || ROAST_TARGET_RE.test(raw);
      const events = detectEmotionEvents(text, {
        sender: String(last.sender || ''),
        isOwner: !!last.isOwner,
        isGroup,
        directedAtSelf
      });
      const verdict = classifyMessage(text);
      const roast = detectRoast(text);
      // 连击数从回看窗口取（而不是只数这一条）：三条连着骂和偶尔一句，回法不一样——
      // 前者要收住、后者还一句嘴就够。pickRoastProbe 只在窗口里真有攻击时才非空。
      const probe = pickRoastProbe(msgs, { lookback: Math.max(1, Math.min(30, Number(cfg.socialV2?.roast?.lookback) || 8)) });
      const ctx = detectContext({
        text,
        events,
        attack: !!verdict.attack,
        playful: !!roast.playful,
        attackCount: probe?.attackCount ?? 1,
        isGroup,
        directedAtSelf
      });
      const line = buildContextLine(ctx.kind, ccfg);
      if (!line) return '';
      // 打日志是为了能验证"到底判成什么"：表现不对时要能分清是判错了、还是模型没照做。
      log(`[语境] ${key} ${ctx.kind}（${ctx.reason}）`);
      return line;
    } catch (error) {
      // 注入失败绝不影响发消息：这一层是锦上添花，不能变成新的故障点。
      log(`[语境] 判定失败，跳过本轮：${error?.message ?? error}`);
      return '';
    }
  }

  return buildContextOutputLine;
}
