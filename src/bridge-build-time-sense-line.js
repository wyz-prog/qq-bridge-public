// 整函数搬出：buildTimeSenseLine（40 行，原 src/bridge.js L17907~L17946）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildTimeSenseLine(deps) {
  const describeAge = deps.describeAge;
  const localClockText = deps.localClockText;
  const timeSenseCfg = deps.timeSenseCfg;

  function buildTimeSenseLine(st) {
    const now = Date.now();
    const newest = [...(Array.isArray(st.unread) ? st.unread : [])].reverse().find((m) => m && !m.isSelf)
      || [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf)
      || null;
    if (!newest) return '';
    const ageText = describeAge(newest.time, now);
    if (!ageText) return '';
    const { chatMin, silentMin } = timeSenseCfg();
    const sender = String(newest.sender || '未知');
    const ageMin = Math.max(0, Math.floor((now - Number(newest.time)) / 60000));
    const staleNow = ageMin >= chatMin;
    const lines = [
      `【时间感：每条消息有各自的年龄】现在 ${localClockText(now)}；最新一条来自「${sender}」，是 ${ageText} 之前发的（${localClockText(newest.time)}）。`,
      '- 消息里的 at 是本地时间、ago 是距现在多久；**每条按它自己的 ago 判断**，不要用最新一条的年龄去推断更早的消息。',
      `- 单条在 ${chatMin} 分钟以内：正常当实时对话接。`
    ];
    // 中间档只在两档阈值真的分开时才写：silentMin === chatMin 时写「60～60 分钟」是自相矛盾的废话。
    if (silentMin > chatMin) {
      lines.push(`- 单条在 ${chatMin}～${silentMin} 分钟：可以接，但别用"刚""哈哈哈刚看到"这类实时语气；先确认这个话题还在不在、对方还在不在。`);
    }
    // 2026-10-31 改：原来这里**硬性要求**开头带「这条我才看到」。老大的反馈是
    // 「每次桥重启都说什么我刚看到」—— 因为重启后积压的消息 age 一定很大，
    // 必然命中这一档，于是每重启一次就念一遍同一句，像复读机，也像在演。
    // 现在只要求「别用秒回语气」，不指定句式；顺带把「桥接/断线/换本子」这些
    // 内部词直接封掉（实测她会回答「就桥接好了」「刚才断线了挺久的」）。
    lines.push(`- 单条超过 ${silentMin} 分钟：默认不回，看完这一轮就结束；只有当那条明确是找你/提问你、而且回答现在仍然有用时才回。开口别用秒回语气，但也**别每次都念「这条我才看到」**——说多了像复读机。直接接事就行，最多轻轻带一句「隔了会儿才看到」。`);
    // 2026-12-10 改：原来这里是「都不要解释你这边发生了什么……别交代你中间去哪了」，
    // 本意是封内部词（桥接/断线/重连这类漏话），副作用是把「我睡过去了」这种人话也一起封了，
    // 她只剩两个选择：装作一直在，或复读「这条我才看到」。现在只封内部词，
    // 隔了很久要不要说、怎么说，交给下面【你不在的这段时间】那段（absence-note.js）。
    lines.push(`- 不管隔了多久，**都不许提设备、程序、连接、会话、上下文、模型、提示词**：那些不是"我去了哪"，是故障，说出来就出戏。旧消息就是旧消息，不用交代细节。`);
    if (staleNow) {
      // 2026-11-29：原来这里给整个上下文定性「本次属于旧账」，只要最新一条超过 30 分钟，
      // 她就把前面几十分钟刚聊完的内容也当成旧账重来（老大的原话：聊几轮就判旧）。
      // 年龄是**单条消息**的属性，不是整段会话的属性：只约束这一条怎么接，不推翻前文。
      lines.push(`- 最新这条已经隔了 ${ageText}：只影响**这一条**怎么接（别用秒回语气）；这不代表前面聊过的内容作废，也不要把整段对话当旧账重来。`);
    }
    return `${lines.join('\n')}\n\n`;
  }

  return buildTimeSenseLine;
}
