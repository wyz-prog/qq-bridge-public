// 整函数搬出：buildCarryOverLine（29 行，原 src/bridge.js L7583~L7611）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildCarryOverLine(deps) {
  const CARRY_OVER_TTL_MS = deps.CARRY_OVER_TTL_MS;

  function buildCarryOverLine(carryOver, now = Date.now()) {
    try {
      const c = carryOver;
      if (!c || typeof c !== 'object' || !c.text) return '';
      const at = Number(c.at) || 0;
      const age = now - at;
      // at=0 / 未来时间戳 / 过期，一律当没有：宁可少一段记忆，也不要把几天前的旧话塞进当下。
      if (!(at > 0) || !(age >= 0) || age > CARRY_OVER_TTL_MS) return '';
      // 播报次数上限（2026-10-31）：这条尾巴是「换脑子那一刻」的交接说明，不是长期记忆。
      // 以前没有计数，只要没超过 12 小时 TTL，**每一轮唤醒都会重播一次**——
      // 她于是反复把旧话题当新话接，正是「前言不搭后语」的另一个来源。
      // 留 2 次是为了容忍「构建了但没投出去」（会话忙/断流）的那一次重试。
      const injected = Number(c.injected) || 0;
      if (injected >= 2) return '';
      const mins = Math.max(1, Math.round(age / 60000));
      const when = mins >= 120 ? `${Math.round(mins / 60)} 小时前` : `${mins} 分钟前`;
      // 私聊没有「群聊快照」这回事，收尾那句必须换掉，否则她会去找一个不存在的快照。
      const tailHint = c.scope === 'private'
        ? '这些是**过去**的事，别当成刚刚发生；接着往下聊就行，别把旧话当新话重说一遍。'
        : '这些是**过去**的事，别当成刚刚发生；接话前先看这一轮的群聊快照，别把旧话当新话回。';
      const tierHint = '更早的对话已按天收成滚动摘要，不在这段尾巴里展开原文；需要细节按日期查归档，不要凭印象补。';
      // 2026-11-08：原包装用「你的上下文太长」，这里的「你」在对话里天然被模型
      // 读成对面的那个人，整段尾巴就变成了「对方刚说过的话」。改成不带人称的说法，
      // 并把「这是历史、不是现在找你说话」和身份词释义写在最前面。
      return `【上一次会话的尾巴】${when}上一段会话的上下文太长，换了新本子（旧对话本身不再带在身上）。下面是**历史记录，不是现在有人在找你说话**；每行开头括号里是这条消息距今多久，「我方」=你自己以前发的（不是对方消息），「主人手动」=老大借你的号打的字，「对方·XX」=别人发来的。旧→新：\n${c.text}\n${tailHint}\n${tierHint}\n本轮没有新消息时，不要回答这里面的旧问题、不要复述旧结论，也不要说「我已经回答过 N 次」。\n\n`;
    } catch {
      return '';
    }
  }

  return buildCarryOverLine;
}
