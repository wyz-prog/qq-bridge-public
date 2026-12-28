// 整函数搬出：buildProactivePrompt（12 行，原 src/bridge.js L13221~L13232）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildProactivePrompt(deps) {
  const pronounHintFor = deps.pronounHintFor;
  const buildContextBlock = deps.buildContextBlock;
  const SILENT_MARKER = deps.SILENT_MARKER;
  const MULTI_MSG_HINT = deps.MULTI_MSG_HINT;

  function buildProactivePrompt(key, roleHint, topicHint = '') {
    // 群聊专属开话题提示：一对一私聊不产出群聊措辞（调用方已限 group，这里是双保险）。
    if (venueOf(key).isPrivate) return '';
    let p = '';
    if (roleHint) p += roleHint + '\n\n';
    // 「有件没问完的事」比硬开新话题自然得多，但措辞必须防串门：
    // 不能让模型说"我记着你有件事没说"（那是幕后话），得让它直接问那件事本身。
    const hint = topicHint
      ? `\n\n【可以顺着聊】对方之前提过：${String(topicHint).slice(0, 40)}\n如果时机合适，直接问那件事后来怎么样了，比另起一个话题自然。别说什么"我记得你有件事没说完"，就当自己一直惦记着，顺口问一句。`
      : '';
    const ctx = buildContextBlock(key);
    p += `【群聊上下文】\n${ctx}\n\n${pronounHintFor(ctx)}群内已经长时间没人说话了，你打算开启一个新话题。优先结合你的人格/角色设定的兴趣，其次结合群里大家的兴趣，挑一个合适的话题。可以联网搜索一些新鲜话题来聊。如果你觉得现在不适合开口，可以只输出 ${SILENT_MARKER}。${hint}\n${MULTI_MSG_HINT}`;
    return p;
  }

  return buildProactivePrompt;
}
