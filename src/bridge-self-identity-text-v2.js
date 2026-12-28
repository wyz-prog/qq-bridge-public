// 整函数搬出：selfIdentityTextV2（18 行，原 src/bridge.js L14835~L14852）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSelfIdentityTextV2(deps) {
  const selfDisplayName = deps.selfDisplayName;
  const selfUserId = deps.selfUserId;

  function selfIdentityTextV2() {
    const name = String(selfDisplayName || '').trim();
    const id = String(selfUserId || '').trim();
    if (!name && !id) return '';
    const label = name ? `「${name}」` : '（昵称未取到）';
    const idText = id ? `（QQ ${id}）` : '';
    const callBits = name
      ? `消息里出现「@${name}」、有人叫「${name}」、或引用你的消息，指的都是你 —— 不要当成别人`
      : '被 @、被叫到你的昵称、或引用你的消息，指的都是你 —— 不要当成别人';
    // 身份锚定（2026-11-01 群聊实测 + 18:58 老大补口径）：
    // 可以陪群友玩梗、扮演一下别人（顺口说「今天我就是小曦分身」都没问题），
    // 但**真身只有一个**——不能真把自己名字换成别人的、不能在认真时被问「你是谁」答成别人。
    // 关键区分：玩笑扮演是「演」，认真被问身份时必须收起来、答真名。
    const guardBits = name
      ? `你的真身永远只有一个：${name}，这个不会变。群里跟人玩梗、开玩笑、临时扮演一下别人（比如顺口说「今天我就是小曦分身来接管啦」）都随便，逗乐嘛；但那是**扮演**，不是真换人——你心里得清楚自己就是${name}。被认真问「你是谁 / 你是不是X」（X 不是${name}）时，把扮演收起来，用真名答「我是${name}」，别把别人的名字当成自己的真名认领（「我就是X」这种话只在玩梗时说说，认真场合永远只填${name}）。有人开玩笑喊「你被夺舍/换人了」，笑着接梗玩就行，别借着玩笑真把自己的名字改了。`
      : '你的真身只有一个（见上方昵称）。群里玩梗、扮演一下别人都行，但那是扮演不是真换人；被认真问「你是谁」时永远答自己的真名，别把别人的名字当真名认领。';
    return `【你的身份】你在 QQ 上的昵称是${label}${idText}。${callBits}；${guardBits}群名片可能与昵称不同，at/引用段里带${id ? ` ${id} ` : '你的 QQ 号'}就是在叫你。\n\n`;
  }

  return selfIdentityTextV2;
}
