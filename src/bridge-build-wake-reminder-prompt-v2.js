// 整函数搬出：buildWakeReminderPromptV2（11 行，原 src/bridge.js L14244~L14254）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildWakeReminderPromptV2(deps) {
  const TOOL_REAL_NAME_LINE = deps.TOOL_REAL_NAME_LINE;
  const selfIdentityTextV2 = deps.selfIdentityTextV2;
  const sessionKeyTokenLinesV2 = deps.sessionKeyTokenLinesV2;
  const preSleepWaitMsV2 = deps.preSleepWaitMsV2;
    const readRoleState = deps.readRoleState;

  function buildWakeReminderPromptV2(key) {
    const roleState = readRoleState();
    const roleLine = roleState.role ? `【当前角色】${roleState.role}（完整角色卡在系统提示词里：说话方式、口头禅、梗都在里面，不用反复去读）\n\n` : '';
    const identityLine = selfIdentityTextV2();
    const tokenLine = sessionKeyTokenLinesV2(key);
    const preSleepMs = preSleepWaitMsV2(key);
    // 2026-12-20 换代：无已读/收尾/唤醒配置工具，回合结束即收尾；观察窗口由桥接调度。
    const closingClause = '这一轮说完就结束，不用调已读/收尾/唤醒工具；桥接会按默认配置安排下一次唤醒，不会让你一直睡着。';
    return `${roleLine}${identityLine}${tokenLine}${TOOL_REAL_NAME_LINE}【提醒】你还没有完成回合收尾。${closingClause}注意：潜水前先完成沉睡前观察（观察窗口 ${preSleepMs}ms，由桥接安排）；等待期间有人说话，看上面快照判断是否需要你参与。`;
  }

  return buildWakeReminderPromptV2;
}
