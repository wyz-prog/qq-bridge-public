// 整函数搬出：saveSocialV2State（15 行，原 src/bridge.js L13149~L13163）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSaveSocialV2State(deps) {
  const createConversationStateSerializer = deps.createConversationStateSerializer;
  const seenForwardIds = deps.seenForwardIds;
  const log = deps.log;
  const checkSocialV2SaveCoverage = deps.checkSocialV2SaveCoverage;
  const syncRoomTokenFile = deps.syncRoomTokenFile;
  const socialV2 = deps.socialV2;
  const atomicWriteJson = deps.atomicWriteJson;
  const SOCIAL_V2_FILE = deps.SOCIAL_V2_FILE;

  function saveSocialV2State() {
    try {
      const obj = { paused: socialV2.paused, conversations: Object.create(null) };
      const serializeConversationState = createConversationStateSerializer();
      for (const [key, st] of socialV2.conversations) {
        obj.conversations[key] = serializeConversationState(st, seenForwardIds.get(key) || []);
        checkSocialV2SaveCoverage(key, st, obj.conversations[key]);
      }
      atomicWriteJson(SOCIAL_V2_FILE, obj);
      // 令牌可能刚被轮换（retireSession）或首次生成，房间那份要跟着更新。
      syncRoomTokenFile();
    } catch (error) {
      log('保存 socialV2 状态失败:', error?.message ?? error);
    }
  }

  return saveSocialV2State;
}
