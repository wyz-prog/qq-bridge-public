// 整函数搬出：groupBudgetSendError（29 行，原 src/bridge.js L6826~L6854）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGroupBudgetSendError(deps) {
  const begLicenseActive = deps.begLicenseActive;
  const log = deps.log;
  const groupBudgetOf = deps.groupBudgetOf;
  const saveSocialV2State = deps.saveSocialV2State;
  const socialV2 = deps.socialV2;

  function groupBudgetSendError(key) {
    const b = groupBudgetOf(key);
    if (!b || b.tier !== 'stop') return null;
    // 两种耗尽原因，文案必须分开：日额度是"明天零点自动恢复"，余额不足是"充值后恢复"——
    // 骗它"明天恢复"会让它第二天继续尝试发言、继续被拒，白烧每一次被拦住前的上下文。
    if (b.stopReason === 'balance') {
      return `DSH 账本余额已不足（剩 ¥${b.balanceYuan.toFixed(2)}，低于熔断线 ¥${b.balanceThresholdYuan.toFixed(2)}），今天不在群里发言，等老大充值后自动恢复。现在安静看着就好，不用重试，也不用问为什么。`;
    }
    // 讨饭许可：stop 档唯一允许说话的出口。
    // 为什么必须留这个口子：讨饭的语义是"没钱了所以开口"，如果 stop 档一律哑掉，
    // 就永远讨不到饭——机制自相矛盾。许可由唤醒闸门在冷却允许时打开，只能放行一条。
    const st = socialV2.conversations.get(key);
    if (st && begLicenseActive({ license: st.begLicense, now: Date.now() })) {
      st.begLicense.used = (Number(st.begLicense.used) || 0) + 1;
      st.begLicense.consumedAt = Date.now();
      saveSocialV2State();
      log(`[food] ${key} 额度已尽，用讨饭许可放行一条群发言`);
      return null;
    }
    // 道谢许可：红包那一次的「谢谢 + 请转给我老大」，不占讨饭冷却/次数。
    if (st && begLicenseActive({ license: st.feedLicense, now: Date.now() })) {
      st.feedLicense.used = (Number(st.feedLicense.used) || 0) + 1;
      st.feedLicense.consumedAt = Date.now();
      saveSocialV2State();
      log(`[food] ${key} 额度已尽，用道谢许可放行一条群发言（红包道谢）`);
      return null;
    }
    return `今日群聊额度已用完（已花 ¥${b.spentYuan.toFixed(2)} / ¥${b.dailyYuan.toFixed(2)}），被按住的是紧接着要发的这一条，现在安静看着就好，不用重试；刚才已经发出去的那句不算失败，别把它再重说一遍。想吃上饭就按提示词里的【讨饭】来——讨饭有冷却，冷却没到之前说话都会被拒。`;
  }

  return groupBudgetSendError;
}
