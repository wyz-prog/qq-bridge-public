// 整函数搬出：absorbPendingTopic（18 行，原 src/bridge.js L13064~L13081）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createAbsorbPendingTopic(deps) {
  const extractTopicCandidates = deps.extractTopicCandidates;
  const mergeTopics = deps.mergeTopics;
  const log = deps.log;
  const pendingTopicsConfig = deps.pendingTopicsConfig;
  const flushPendingTopics = deps.flushPendingTopics;
  const getPendingTopics = deps.getPendingTopics;
  const setPendingTopics = deps.setPendingTopics;

  function absorbPendingTopic(key, sender, text) {
    try {
      // 群聊门槛更高：群里的玩笑（「明早揭盖你们自己数」）占了旧表七成，把真事挤出去了。
      // 判据在 pending-topics.js 里，这里只负责把"是不是群聊"传下去。
      const isGroup = venueOf(key).isGroup;
      const cands = extractTopicCandidates(text, { key, sender, isSelf: false, group: isGroup, config: pendingTopicsConfig() });
      if (!cands.length) return;
      const before = getPendingTopics().length;
      setPendingTopics(mergeTopics(getPendingTopics(), cands, { config: pendingTopicsConfig() }));
      if (getPendingTopics().length !== before || cands.length) {
        flushPendingTopics();
        const t = cands[0];
        log(`[待续话题] ${key} 记下「${String(t.topic).slice(0, 20)}」（${t.reason}，权重 ${t.weight}）`);
      }
    } catch (error) {
      log('[待续话题] 抽取失败（忽略本次）:', error?.message ?? error);
    }
  }

  return absorbPendingTopic;
}
