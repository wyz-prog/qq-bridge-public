// 整函数搬出：buildCrossChatLine（38 行，原 src/bridge.js L4174~L4211）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildCrossChatLine(deps) {
  const isMineMessage = deps.isMineMessage;
  const log = deps.log;
  const isOwnPrivateKey = deps.isOwnPrivateKey; // gitleaks:allow（函数名/键名，不是密钥）
  const cfg = deps.cfg;
  const socialV2 = deps.socialV2;

  function buildCrossChatLine(key) {
    if (cfg.socialV2?.crossChat?.enabled === false) return '';
    if (!isOwnPrivateKey(key)) return ''; // 只在老大自己的窗口注入跨私聊近况
    const ccfg = cfg.socialV2?.crossChat ?? {};
    const windowMs = Math.max(5, Number(ccfg.windowMinutes) || 60) * 60000;
    const perSide = Math.max(1, Math.min(5, Number(ccfg.perSide) || 2));
    const maxTotal = Math.max(1, Math.min(8, Number(ccfg.maxTotal) || 4));
    const maxChars = 40;
    const now = Date.now();
    const candidates = [];
    for (const [k, other] of socialV2.conversations) {
      // 只拉取「自己窗口」的近况；第三方私聊（真人）绝不混入老大上下文（防串号）。
      if (k === key || !isOwnPrivateKey(k)) continue;
      // 出站消息的时间字段不统一：多数写 time，sendVoiceV2 那条写 at——两个都兜。
      const msgs = (Array.isArray(other.recentMessages) ? other.recentMessages : [])
        .map((m) => ({ m, ts: Number(m?.time ?? m?.at ?? 0) }))
        .filter(({ m, ts }) => ts > now - windowMs
          && String(m?.text || m?.plain || '').trim()
          && !String(m?.text || '').startsWith('[表情'));
      if (!msgs.length) continue;
      const tailId = String(k.split(':')[1] || '').slice(-4);
      for (const { m, ts } of msgs.slice(-perSide)) {
        // 与 qq-model-view.js 的 who 同口径：'我方' 是小吉自己以前发的，不是对面刚说的。
        // 判定走顶层 isMineMessage，与主上下文 speakerLabelOf 同一入口（含「小吉」存法）。
        const who = isMineMessage(m) ? '我方' : '对方';
        candidates.push({
          ts,
          line: `- （私聊 …${tailId}，${Math.max(1, Math.round((now - ts) / 60000))} 分钟前）${who}：${String(m.text || m.plain || '').slice(0, maxChars)}`
        });
      }
    }
    if (!candidates.length) return '';
    candidates.sort((a, b) => a.ts - b.ts);
    const picked = candidates.slice(-maxTotal);
    const text = `【另一边的私聊】你同时在几个私聊窗口在线，下面是那些窗口**过去**的近况，不是现在有人在这个窗口找你说话：「我方」=你自己以前发的，「对方」=别人发来的。\n${picked.map((c) => c.line).join('\n')}\n\n`;
    log(`[跨私聊] ${key} 带入其他私聊近况 ${picked.length} 条（窗口 ${Math.round(windowMs / 60000)} 分钟）`);
    return text;
  }

  return buildCrossChatLine;
}
