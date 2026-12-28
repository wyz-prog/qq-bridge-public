// 整函数搬出：sessionKeyTokenLinesV2（10 行，原 src/bridge.js L14129~L14138）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSessionKeyTokenLinesV2(deps) {
  const getSocialV2State = deps.getSocialV2State;
  const takeVideoJobNotices = deps.takeVideoJobNotices;
  const takeMemeJobNotices = deps.takeMemeJobNotices;

  function sessionKeyTokenLinesV2(key) {
    const st = getSocialV2State(key);
    // 视频任务回执挂在这里：唤醒提示词与收尾提醒提示词共用本函数，两条路都能带出；
    // 消费即清标记，同一轮内第二次调用不会重复出现。
    const notice = takeVideoJobNotices(key) + takeMemeJobNotices(key);
    if (!st?.agentToken) return notice;
    return `【会话 key】${key}（调用 qq_say 时 place 参数原样填 ${key}；不要填「group:群号」这类格式样例）\n`
      + `【会话令牌】${st.agentToken}（内部凭据，绝不要写进回复、也不要发到 QQ）\n\n`
      + notice;
  }

  return sessionKeyTokenLinesV2;
}
