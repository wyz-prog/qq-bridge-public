// 整函数搬出：buildBatchPrompt（12 行，原 src/bridge.js L13187~L13198）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildBatchPrompt(deps) {
  const speakerLabelOf = deps.speakerLabelOf;
  const pronounHintFor = deps.pronounHintFor;
  const mediaHintFor = deps.mediaHintFor;
  const DIRECTION_HINT = deps.DIRECTION_HINT;
  const MULTI_MSG_HINT = deps.MULTI_MSG_HINT;
  const SILENT_MARKER = deps.SILENT_MARKER;

  function buildBatchPrompt(key, newMsgs, allowSilent = true) {
    const lines = newMsgs.map((m) => `${speakerLabelOf(m)}：${m.text}${mediaHintFor(key, m.messageId, m.media)}`).join('\n');
    const directionHint = lines.includes('[引用') ? `${DIRECTION_HINT}\n` : '';
    // 人称对照条随新消息一起给：只在**出现多个说话人**时才展开成完整对照表，
    // 一对一私聊只给一行"【我方】是你自己"的短提示 —— 小模型对长提示的
    // 边际注意力递减，段落给多了反而稀释重点。
    const pronounHint = pronounHintFor(lines);
    if (!allowSilent) {
      return `【新消息】\n${lines}\n\n${pronounHint}${directionHint}请回复消息。\n${MULTI_MSG_HINT}`;
    }
    return `【新消息】\n${lines}\n\n${pronounHint}${directionHint}请根据情况决定是否回复。如果不需要回应、想潜水/不接话，请只输出 ${SILENT_MARKER}；否则正常回复。\n${MULTI_MSG_HINT}`;
  }

  return buildBatchPrompt;
}
