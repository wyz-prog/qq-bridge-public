// 整函数搬出：mediaHintFor（12 行，原 src/bridge.js L10318~L10329）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMediaHintFor(deps) {
  const currentMode = deps.currentMode;

  function mediaHintFor(key, messageRef, mediaList) {
    if (!Array.isArray(mediaList) || mediaList.length === 0 || !messageRef) return '';
    if (currentMode === 'reserved2') {
      // 2026-11-28 22:25：不再教模型裸调 qq_get_message_images —— 该工具是懒挂载组里的，
      // 不在工具表里时裸调会拿 unknown tool，整回合作废（22:12:29/22:12:40 实测连废两次，
      // 一次带图私聊拖 1 分钟以上）。图默认已内联进本轮，直接看；真没内联才走 qq_tool_call。
      return `\n【图片/表情】本条消息包含 ${mediaList.length} 个图片/表情（消息ID=${messageRef}）。图片已随本条消息直接内联，直接看即可，不要调用 qq_get_message_images；确实没内联时再用 qq_tool_call({name:"qq_get_message_images", arguments:{key:"${key}", messageId:"${messageRef}"}}) 取图。` +
        `\n【看图要求】图片已经内联在本条消息里，你自己直接看就行，不要再去调任何识图工具重复识别（多调一轮只会让回复更慢）。如果图里有两个及以上人物，先报总人数，再按人编号逐个说清「第1人/第2人…」的外貌、衣着、姿态、在画面中的相对位置和他们之间的关系；只写你确实看见的，看不清的部位直接说看不清，不要靠常识补全。图里有文字时，如果本条消息带了【本地文字识别】结果，就照那份结果念，别自己猜字形。不要报幕：不许用「看清了 / 看到了 / 图收到了 / 这张我看过了」开场，直接把图里的内容或你的反应说出来；同一张图或同一批图你之前已经看过的，别再复述一遍（2026-12-11 私聊连发三遍「那张看清了…」就是这么来的）。` +
        `\n【回答要求】一次说清就行，不要重复清点、也不要把同一段话换个说法再讲一遍。`;
    }
    return `\n【图片/表情】本条消息包含 ${mediaList.length} 个图片/表情（消息ID=${messageRef}）。`;
  }

  return mediaHintFor;
}
