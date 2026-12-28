// 整函数搬出：recoverPromptOverflow（22 行，原 src/bridge.js L7227~L7248）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecoverPromptOverflow(deps) {
  const log = deps.log;
  const dropStickySession = deps.dropStickySession;
  const retireSession = deps.retireSession;
  const promptOverflowAt = deps.promptOverflowAt;
  const PROMPT_OVERFLOW_COOLDOWN_MS = deps.PROMPT_OVERFLOW_COOLDOWN_MS;
  const state = deps.state;

  function recoverPromptOverflow(key) {
    const now = Date.now();
    const last = promptOverflowAt.get(key) ?? 0;
    if (now - last < PROMPT_OVERFLOW_COOLDOWN_MS) {
      log(`⚠️ ${key} 上下文再次超限（1261），但 ${Math.round(PROMPT_OVERFLOW_COOLDOWN_MS / 60000)} 分钟内已自动换过会话 → 停止自动重置，请检查单条消息或角色卡是否过长`);
      return false;
    }
    promptOverflowAt.set(key, now);
    // 延后到当前回合事件处理完之后再退役：此刻正在处理该会话的 turn/end 事件，
    // 立刻 events.forget + 清定时器容易和事件流迭代打架。
    setTimeout(() => {
      try {
        const old = state.sessions[key];
        dropStickySession(key);
        retireSession(key);
        log(`♻️ ${key} 上下文超限（1261）→ 已退役会话 ${old ?? '-'} 并摘除 sticky；下一条消息将用全新会话处理（旧会话数据仍在 DSH，可手动查看）`);
      } catch (error) {
        log(`上下文超限自愈失败 ${key}：${error?.message ?? error}`);
      }
    }, 0);
    return true;
  }

  return recoverPromptOverflow;
}
