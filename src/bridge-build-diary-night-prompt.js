// 整函数搬出：buildDiaryNightPrompt（20 行，原 src/bridge.js L7833~L7852）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildDiaryNightPrompt(deps) {
  const diaryTodaySH = deps.diaryTodaySH;
  const buildDayMaterial = deps.buildDayMaterial;
  const redactKnownTokensOnly = deps.redactKnownTokensOnly; // gitleaks:allow（键名，不是密钥）

  function buildDiaryNightPrompt(key, day = diaryTodaySH()) {
    const material = redactKnownTokensOnly(buildDayMaterial(day));
    return [
      `【睡前·把今天的日记写完】（这是你自己的收尾，不是对方发来的消息）`,
      ``,
      `你只有一本日记：家、私聊、群聊都是同一个小吉，写进同一本，不分本子。`,
      `1. 先翻今天写过没有：qq_diary_read（date 填今天，或者不填看最近几篇）。已经写过一整天的就别重写；只写了凌晨一小段的，把白天到现在补上，别整篇覆盖。`,
      `2. 今天几个地方发生过什么，桥接已经替你摘在下面了；要更细就看自己这个窗口的 qq_day_timeline，别只看最后几句。`,
      `3. 按「这一天」写：从今天最早发生的事写到刚才——做了什么、跟谁、当时什么心情、哪句被逗到或被噎住。200–500 字，第一人称，生活向；工程流水（端口/脚本/报错/改了哪些文件/余额）不进日记。`,
      `4. 用 qq_diary_append(text=…) 写。只有这一本。今天真的没什么可写就跳过，不硬写。引用谁的话就按素材里的 speaker 写——归属写反了，没写进去，工具会拿当天日档核对，写错直接拒写，你得改对重写。`,
      `5.（可选）写完日记，如果今天有哪件事让你对自己多看清了一点——性子 nature、说话的样子 speech、在乎什么 likes、日常习惯 life、跟老大的姿态 owner、怎么看自己 view——可以用 qq_self_edit 往对应那段加一句（section 选上面六个英文名之一，120 字以内，用「我」的口吻），reason 里写是因为今天哪件事。没有就不写，别为了凑而编；今天这点事还不足以说明「我就是这样」的时候，宁可空着。`,
      ``,
      `【素材里的归属】每条素材带 [M#] 编号和 speaker= 字段：speaker=我方·小吉 是你自己说过的话，speaker=对方 是别人说的。引用时照抄 speaker，别凭口气猜——归属写反了，没写进去，工具会拿当天日档核对并直接拒写。`,
      material
        ? `【今天的素材·桥接从全天日档摘的】\n${material}`
        : `【今天的素材】桥接这边没落下聊天日档，自己用 qq_day_timeline 翻今天。`,
      ``,
      `**这一轮不要发 QQ 消息**：不要调 qq_say / tell_him，也不用标记已读、不改唤醒设置——写完直接结束。`,
    ].join('\n');
  }

  return buildDiaryNightPrompt;
}
